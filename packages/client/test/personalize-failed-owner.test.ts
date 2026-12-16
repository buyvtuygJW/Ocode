import { expect, test } from "bun:test"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { recoverFailedOwner } from "../src/personalize/recover-failed-owner"
import * as stock from "../src/service-probe"
import { decorate, failedOwner, managedFailedBootFirst } from "../src/personalize/service-probe"
import type { Info } from "../src/service"

test("version-checked managed startup guards failed owners, not ready upgrades or ordinary clients", () => {
  const info = { id:"test", pid:123, url:"http://127.0.0.1:1", version:"older" }
  const failed = { info, endpoint:{url:info.url}, version:info.version, state:"failed" as const, compatible:true }
  const version = { version:"new" }, managed = { ...version, [managedFailedBootFirst]:true }
  const { decide } = decorate(stock)
  const guarded = decide(failed,managed)
  if (guarded._tag !== "fail") throw new Error("failed upgrade bypassed confirmation")
  expect(failedOwner.get(guarded.error)).toBe(info)
  expect(decide(failed,version)).toEqual(stock.decide(failed,version))
  expect(decide({...failed,state:"ready"},managed)).toEqual({_tag:"replace",pty:"handoff"})
  expect(decide({...failed,state:"waiting"},managed)).toEqual({_tag:"wait"})
})

for (const transition of ["starting", "ready", "replaced", ...(process.platform === "win32" ? [] : ["draining"])]) {
  const draining = transition === "draining"
  test(draining ? "reset waits for a signalled failed owner to release its listener" :
    `failed-owner reset is withdrawn if generation is ${transition} at the third probe`, async () => {
    const root = await mkdtemp(join(tmpdir(), "failed-owner-"))
    const file = join(root, "service.json")
    // A throwaway process owns both the loopback listener and the PID; test
    // failures can never send a signal to a service outside this fixture.
    const child = Bun.spawn([process.execPath, "-e", `
      const { writeFileSync } = require("node:fs")
      const file = process.env.FILE
      let count = 0, reg
      if (process.env.TRANSITION === "draining") process.once("SIGTERM", () => setTimeout(() => process.exit(0), 600))
      const publish = () => writeFileSync(file, JSON.stringify(reg))
      const server = Bun.serve({ hostname:"127.0.0.1", port:0, fetch(req) {
        if (req.headers.get("authorization") !== "Basic "+Buffer.from("opencode:"+reg.password).toString("base64"))
          return new Response(null, {status:401})
        const last = ++count === 3
        if (last && process.env.TRANSITION === "replaced") { reg.id = crypto.randomUUID(); publish() }
        return Response.json({pid:reg.pid,version:reg.version},{status:
          last && process.env.TRANSITION === "ready" ? 200 :
          last && process.env.TRANSITION === "starting" ? 503 : 500})
      }})
      reg = {pid:process.pid,version:"test",url:server.url.origin,id:crypto.randomUUID(),password:crypto.randomUUID()}
      publish()
    `], { env: { ...process.env, FILE: file, TRANSITION: transition }, stdout: "ignore", stderr: "ignore" })
    try {
      let owner: Info | undefined
      for (let i = 0; !owner && i < 100; i++) {
        owner = await readFile(file,"utf8").then(x => JSON.parse(x)).catch(() => undefined)
        if (!owner) await sleep(20)
      }
      if (!owner) throw new Error("fixture did not register")
      expect(owner.pid).toBe(child.pid)
      const { service } = await stock.probeResult(owner)
      if (!service) throw new Error("fixture did not answer")
      const decision = decorate(stock).decide(service, {})
      if (decision._tag !== "fail") throw new Error("expected failed boot")
      expect(failedOwner.get(decision.error)).toBe(owner)
      expect(await recoverFailedOwner(file, owner, new AbortController().signal)).toBe(true)
      if (draining) {
        // A new stock.ensure here would otherwise immediately rediscover the
        // old PID and fail against it, even though SIGTERM was successful.
        expect((await stock.probeResult(owner)).service?.state).not.toBe("failed")
      } else expect(child.exitCode).toBe(null)
      expect(await Bun.file(join(file + ".recovery", "last-reset")).exists()).toBe(draining)
    } finally {
      if (child.exitCode === null) child.kill("SIGKILL")
      await child.exited
      await rm(root, { recursive: true, force: true })
    }
  }, 10000)
}
