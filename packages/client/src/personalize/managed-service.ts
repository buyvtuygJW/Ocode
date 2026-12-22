import { Effect } from "effect"
import { fallback } from "../service-probe"
import { ensureTiming, withEnsureTiming } from "../service-timing"
import { failedOwner, managedFailedBootFirst } from "./service-probe"
import { recoverFailedOwner } from "./recover-failed-owner"

export function decorate(stock: typeof import("../effect/service")) {
  // Both initial managed resolution and an existing TUI's reconnect call this
  // ensure. Explicit remote connections, discovery and standalone do not.
  const ensure: typeof stock.ensure = (input = {}) => {
    // Keep the original version gate on the replacement, and keep test timing
    // overrides (keyed by options identity). Never mark caller-owned options.
    const options = input.version === undefined ? input :
      withEnsureTiming({ ...input, [managedFailedBootFirst]: true }, ensureTiming(input))
    return stock.ensure(options).pipe(
      Effect.catch((error) => {
        const owner = error instanceof Error ? failedOwner.get(error) : undefined
        if (!owner) return Effect.fail(error)
        return Effect.tryPromise({
          try: (signal) => recoverFailedOwner(options.file ?? fallback(), owner, signal),
          catch: (cause) => cause instanceof Error ? cause : new Error("Failed service recovery", { cause }),
        }).pipe(Effect.flatMap((retry) => retry ? stock.ensure(options) : Effect.fail(error)))
      }),
    )
  }
  return { ensure, Service: { ...stock.Service, ensure } }
}
