import type { Info } from "../service"
import type { LocalService } from "../service-probe"
// The stock Promise client has no util/Effect dependency. This owned helper is
// Node-only and dependency-free; use its source without adding util's runtime.
import { isStarting } from "../../../util/src/personalize-startup-state"

// Preserve the exact responding generation for managed ensure. Never attach
// the registration (which includes a credential) to a loggable Error.
export const failedOwner = new WeakMap<Error, Info>()
// Only the managed Effect resolver can confirm failures and coordinate a
// reset. Do not change the independent Promise client's replacement policy.
export const managedFailedBootFirst = Symbol("managed-failed-boot-first")

export function decorate(stock: typeof import("../service-probe")) {
  const decide: typeof stock.decide = (service, options) => {
    const state: unknown = service && typeof service === "object" ? Reflect.get(service, "state") : undefined
    if (state === "waiting" || state === "retrying") return { _tag: "wait" }
    // A managed cold start asks for the current binary version, unlike a TUI
    // reconnect. Don't let version mismatch turn a terminal 500 into immediate
    // stop() (which would read the registration again, possibly a successor).
    const guardedFailure = state === "failed" && service.compatible && managedFailedBootFirst in options
    const decision = stock.decide(service, guardedFailure ? {} : options)
    if (state === "failed" && service.compatible && decision._tag === "fail")
      failedOwner.set(decision.error, service.info)
    return decision
  }
  const probeResult = async (info: Info, timeout?: number): Promise<{
    service: LocalService | undefined
    timedOut: boolean
  }> => {
    const result = await stock.probeResult(info, timeout)
    if (result.timedOut && isStarting(info)) {
      // Explicit local startup state only; never report ready or return an
      // endpoint from ensure/discover until the real health request succeeds.
      return { timedOut: false, service: { info, endpoint: {
        url: info.url, auth: info.password === undefined ? undefined : {
          type: "basic" as const, username: "opencode", password: info.password,
        },
      }, version: info.version, state: "waiting" as const, compatible: true } }
    }
    if (result.service || result.timedOut) return result
    // A registered owner must not be killed merely because the published version
    // changes while that same PID is starting. All other stock health rules stay intact.
    const endpoint = { url: info.url, auth: info.password === undefined ? undefined : {
      type: "basic" as const, username: "opencode", password: info.password,
    } }
    try {
      const response = await fetch(new URL("/api/info", info.url), {
        headers: stock.headers(endpoint), signal: AbortSignal.timeout(timeout ?? 1000),
      })
      if (response.status !== 503) return result
      const body: unknown = await response.json()
      if (!body || typeof body !== "object" || !("pid" in body) || body.pid !== info.pid ||
          !("version" in body) || typeof body.version !== "string") return result
      return { timedOut: false, service: { info, endpoint, version: body.version,
        state: "waiting" as const, compatible: true } }
    } catch { return result }
  }
  return { decide, probeResult }
}
