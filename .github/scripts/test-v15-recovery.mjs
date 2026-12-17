// Windows: node .github/scripts/test-v15-recovery.mjs <ocode.exe>
// One ocode build under test; Node supplies the older-version health fixture.
// No installed launcher, old binary, Bun runtime or production DB required.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

assert.equal(process.platform, "win32", "Use native Windows Node")
assert.equal(process.argv.length, 3, "Usage: node test-v15-recovery.mjs PATH_TO_OCODE.EXE")
const exe = await fs.realpath(process.argv[2])
const hash = createHash("sha256")
for await (const chunk of createReadStream(exe)) hash.update(chunk)
console.log(JSON.stringify({ binary: exe, sha256: hash.digest("hex"), node: process.version }))

async function until(label, check, ms = 45000) {
  const end = Date.now() + ms
  do {
    const result = await check()
    if (result) return result
    await sleep(100)
  } while (Date.now() < end)
  throw new Error("Timed out: " + label)
}

async function health(reg) {
  const u = new URL(reg.url)
  assert(u.protocol === "http:" && u.hostname === "127.0.0.1" && +u.port > 0 && +u.port !== 28894)
  const res = await fetch(new URL("/api/info", u), { redirect: "error", signal: AbortSignal.timeout(1500),
    headers: { authorization: "Basic " + Buffer.from("opencode:" + reg.password).toString("base64") } })
  assert.equal((await res.json()).pid, reg.pid)
  return res.status
}

async function exercise(scenario) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "v15-recovery-"))
  const work = path.join(root, "work"), bad = path.join(root, "invalid.db")
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    /^(SystemRoot|ComSpec|SystemDrive|PATH|PATHEXT|WINDIR|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS)$/i.test(k)))
  Object.assign(env, {
    HOME:root, USERPROFILE:root, TMP:root, TEMP:root, TMPDIR:root, OPENCODE_TEST_HOME:root,
    APPDATA:path.join(root,"appdata"), LOCALAPPDATA:path.join(root,"local"),
    XDG_CONFIG_HOME:path.join(root,"config"), XDG_DATA_HOME:path.join(root,"data"),
    XDG_STATE_HOME:path.join(root,"state"), XDG_CACHE_HOME:path.join(root,"cache"),
    OPENCODE_DB:path.join(root,"healthy.db"), OPENCODE_DISABLE_MODELS_FETCH:"true",
    OPENCODE_DISABLE_AUTOUPDATE:"true", OPENCODE_CONFIG_CONTENT:'{"update":"disable","plugins":[]}',
  })
  const file = path.join(env.XDG_STATE_HOME,"opencode/service.json")
  const config = path.join(env.XDG_CONFIG_HOME,"opencode/service.json")
  const log = () => fs.readFile(path.join(env.XDG_DATA_HOME,"opencode/log/opencode.log"),"utf8").catch(()=>"")
  const registration = () => fs.readFile(file,"utf8").then(JSON.parse).catch(()=>null)
  const children = []
  function run(args, extra = {}, program = exe) {
    const p = spawn(program, args, {cwd:work, env:{...env,...extra}, windowsHide:true,
      stdio:["ignore","pipe","pipe"], timeout:120000})
    let out = "", err = ""
    p.stdout.setEncoding("utf8").on("data", s=>{ out=(out+s).slice(-16384) })
    p.stderr.setEncoding("utf8").on("data", s=>{ err=(err+s).slice(-16384) })
    const done = new Promise((resolve,reject)=>{
      p.once("error",reject)
      p.once("close",(code,signal)=>resolve({code,signal,out,err}))
    })
    const c = {pid:p.pid, done, alive:()=>p.exitCode===null && p.signalCode===null, kill:()=>p.kill()}
    children.push(c)
    return c
  }
  async function owner(db, status) {
    const c = run(["serve","--service","--hostname","127.0.0.1","--port","0"],{OPENCODE_DB:db})
    const reg = await until("owner HTTP "+status, async()=>{
      assert(c.alive(),"private service exited prematurely")
      const r = await registration()
      if (r?.pid===c.pid && await health(r).catch(()=>0)===status) return r
    })
    return {c,reg}
  }
  // Present an older compatible health protocol without requiring a second
  // binary. Only the real TUI issues requests after the fixture is published.
  async function olderFailedOwner() {
    await fs.mkdir(path.dirname(file),{recursive:true})
    const hits = path.join(root,"old-owner-health")
    const c = run(["-e",`
      const fs = require("node:fs"), {randomUUID} = require("node:crypto")
      const reg = {pid:process.pid,id:randomUUID(),version:"0.0.1-test",password:randomUUID()}
      const server = require("node:http").createServer((req,res)=>{
        if (req.url!=="/api/info" || req.headers.authorization!=="Basic "+Buffer.from("opencode:"+reg.password).toString("base64")) {
          res.writeHead(401).end(); return
        }
        fs.appendFileSync(process.env.HITS,"1")
        res.writeHead(500,{"content-type":"application/json"}).end(JSON.stringify({pid:reg.pid,version:reg.version}))
      }).listen(0,"127.0.0.1",()=>{
        reg.url = "http://127.0.0.1:"+server.address().port
        fs.writeFileSync(process.env.REG,JSON.stringify(reg))
      })
    `],{REG:file,HITS:hits},process.execPath)
    const reg = await until("older failed owner",async()=>{
      assert(c.alive(),"private version fixture exited")
      const r = await registration()
      if(r?.pid===c.pid) return r
    })
    return {c,reg,hits}
  }
  let url, terminal
  try {
    await fs.mkdir(work)
    await fs.mkdir(path.dirname(config),{recursive:true})
    await fs.writeFile(bad,"not a database\n".repeat(400))
    const upgrade = scenario==="new-window-after-upgrade"
    const tui = scenario==="open-window" || upgrade
    const original = upgrade ? await olderFailedOwner() : await owner(tui?env.OPENCODE_DB:bad,tui?200:500)
    url = original.reg.url
    assert(new URL(url).hostname==="127.0.0.1" && Number(new URL(url).port)>0 && Number(new URL(url).port)!==28894)
    await fs.writeFile(config,JSON.stringify({hostname:"127.0.0.1",port:+new URL(url).port}))
    if (!tui) {
      const persistent = scenario==="persistent-failure"
      const start = () => run(["service","start"],{OPENCODE_DB:persistent?bad:env.OPENCODE_DB}).done
      const clients = await Promise.all([start(),start()])
      const resets = clients.reduce((n,c)=>n+(c.err.match(/after three confirmed boot failures/g)||[]).length,0)
      assert.equal(resets,1,"two independent clients must perform one reset")
      const next = await registration()
      assert(next && next.id!==original.reg.id && next.pid!==original.c.pid && next.url===url)
      assert(!original.c.alive(),"failed owner still running")
      const status = await health(next)
      assert.equal(status,persistent?500:200)
      if (persistent) {
        assert(clients.every(c=>c.code!==null && c.code!==0))
        const again = await start()
        assert(again.code!==null && again.code!==0 && !again.err.includes("after three confirmed boot failures"))
        assert.equal((await registration())?.id,next.id,"fresh client bypassed shared cooldown")
      } else assert(clients.every(c=>c.code===0 && c.out.trim()===url),"clients did not converge")
      console.log(JSON.stringify({scenario,failed:original.c.pid,replacement:next.pid,status,resets}))
      return
    }

    // A real Windows console. The helper retains its process handle so cleanup
    // never needs a name-based kill. No launcher loop can mask a TUI exit.
    const pidfile = path.join(root,"tui.pid")
    terminal = run(["-NoLogo","-NoProfile","-NonInteractive","-Command",`
      $ErrorActionPreference='Stop'
      $p=Start-Process -FilePath $env:PROBE_EXE -WorkingDirectory $env:PROBE_CWD -WindowStyle Hidden -PassThru
      try {
        [IO.File]::WriteAllText($env:PROBE_PID,[string]$p.Id)
        $end=[datetime]::UtcNow.AddSeconds(100)
        while(!$p.WaitForExit(200) -and !(Test-Path -LiteralPath $env:PROBE_FINISH) -and [datetime]::UtcNow -lt $end){}
      } finally { if(!$p.HasExited){$p.Kill(); $p.WaitForExit()} }
    `], {PROBE_EXE:exe,PROBE_CWD:work,PROBE_PID:pidfile,PROBE_FINISH:path.join(root,"finish")},
    path.join(process.env.SystemRoot,"System32/WindowsPowerShell/v1.0/powershell.exe"))
    const tuiPid = await until("TUI PID",()=>fs.readFile(pidfile,"utf8").then(Number).catch(()=>0))
    const runId = l=>/(?:^| )run=([^ ]+)/.exec(l)?.[1]
    const connected = 'message="event stream connected"'
    const clientRun = await until("first TUI subscription",async()=>{
      assert(terminal.alive(),"TUI exited before connecting")
      return runId((await log()).split("\n").find(l=>l.includes(connected)) ?? "")
    })
    if (upgrade) {
      const probes = (await fs.readFile(original.hits,"utf8")).length
      assert(probes>=3,`version change bypassed failed-boot confirmation: ${probes} probe(s)`)
      await fs.access(path.join(file+".recovery","last-reset"))
      const r = await registration()
      assert(r && r.id!==original.reg.id && r.url===url && !original.c.alive())
      assert.equal(await health(r),200)
      console.log(JSON.stringify({scenario,probes,tuiPid,replacement:r.pid,status:200}))
      return
    }
    const before = (await log()).length
    assert.equal((await registration())?.id,original.reg.id)
    const failed = await owner(bad,500)
    // Registration takeover causes the first owner to release the original
    // port. Only this open TUI can have requested a new boot and subscription.
    const next = await until("same TUI reconnect to healthy replacement",async()=>{
      assert(terminal.alive(),"TUI exited instead of reconnecting")
      const r = await registration()
      if (!r || r.url!==url || [original.reg.id,failed.reg.id].includes(r.id)) return
      if (await health(r).catch(()=>0)!==200) return
      const rows = (await log()).slice(before).split("\n").filter(l=>runId(l)===clientRun)
      const lost = rows.findIndex(l=>l.includes('message="event stream disconnected"'))
      if (lost>=0 && rows.slice(lost+1).some(l=>l.includes(connected))) return r
    })
    await fs.access(path.join(file+".recovery","last-reset"))
    assert(!failed.c.alive())
    process.kill(tuiPid,0)
    console.log(JSON.stringify({scenario,tuiPid,failed:failed.c.pid,replacement:next.pid,status:200,sameWindow:true}))
  } finally {
    try {
      if (terminal) { await fs.writeFile(path.join(root,"finish"),""); await terminal.done }
      const r = await registration()
      if (r && url && r.url===url && await health(r).catch(()=>0))
        assert.equal((await run(["service","stop"]).done).code,0,"private replacement did not stop")
    } finally {
      for (const c of children) { if(c.alive()) c.kill(); await c.done }
      await fs.rm(root,{recursive:true,force:true,maxRetries:15,retryDelay:150})
    }
  }
}

for (const scenario of ["new-window-after-upgrade","racing-clients","persistent-failure","open-window"]) await exercise(scenario)
