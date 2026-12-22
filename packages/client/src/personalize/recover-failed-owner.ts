import { readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import type { Info } from "../service"
import { acquireBootLock } from "../../../util/src/personalize-boot-lock"

const cooldownMs = 60_000

// A fresh ensure after this function gets a fresh contender pool, command,
// environment and endpoint resolution, exactly as at window startup.
export async function recoverFailedOwner(file: string, owner: Info, signal: AbortSignal) {
  const url = new URL(owner.url)
  if (url.protocol !== "http:" || !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) ||
      !owner.password || !owner.id || !owner.version || !Number.isSafeInteger(owner.pid) ||
      owner.pid <= 1 || owner.pid === process.pid) return false
  const stillRegistered = () => {
    try {
      const r = JSON.parse(readFileSync(file, "utf8"))
      return r.id === owner.id && r.pid === owner.pid && r.url === owner.url &&
        r.version === owner.version && r.password === owner.password
    } catch { return false }
  }
  const confirmed = async () => {
    if (!stillRegistered()) return false
    try {
      const response = await fetch(new URL("/api/info", url), {
        headers: { authorization: "Basic " + Buffer.from("opencode:" + owner.password).toString("base64") },
        redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]),
      })
      if (response.status !== 500) { await response.body?.cancel(); return false }
      const body = await response.json()
      return body?.pid === owner.pid && body.version === owner.version && stillRegistered()
    } catch { signal.throwIfAborted(); return false }
  }
  // The caller saw failure #1. Neither a timeout, a 503, nor a successor
  // inherits that strike. In those cases restart discovery, not the process.
  await sleep(1000, undefined, { signal })
  if (!await confirmed()) return true
  await sleep(1000, undefined, { signal })
  const directory = file + ".recovery"
  const lock = await acquireBootLock("reset", { directory, signal, timeoutMs: 10_000 })
  try {
    if (!await confirmed()) return true
    // Shared across windows AND launcher process exits. Do not keep killing
    // successive generations if the backing store itself is still unavailable.
    const stamp = join(directory, "last-reset")
    let last = 0
    try { last = Number(readFileSync(stamp, "utf8")) }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e }
    const now = Date.now()
    if (last <= now && now - last < cooldownMs) return false
    writeFileSync(stamp + ".tmp", String(now), { mode: 0o600 })
    renameSync(stamp + ".tmp", stamp)
    signal.throwIfAborted()
    if (!stillRegistered()) return true
    try { process.kill(owner.pid, "SIGTERM") }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e }
    console.warn(`Reset failed background service PID ${owner.pid} after three confirmed boot failures; relaunching`)
    // Sending SIGTERM is not a completed handoff. A second resolver (or the
    // fresh ensure below) can still see this owner's terminal HTTP 500 while
    // it drains. Keep resetters serialized for a bounded, cancellable grace
    // period. A changed registration needs no wait. Signal 0 only checks
    // liveness; never escalate against a PID observed before a wait.
    const deadline = performance.now() + 5000
    while (stillRegistered() && performance.now() < deadline) {
      try { process.kill(owner.pid, 0) }
      catch { break }
      await sleep(75, undefined, { signal })
    }
    return true
  } finally { lock.release() }
}
