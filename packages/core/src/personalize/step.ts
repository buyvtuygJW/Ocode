import { AI, AIError } from "@opencode/ai/effect"
import { Context, Effect, Exit, Stream } from "effect"
import { StepFailedError } from "../session/error"
import { OutputGate } from "./output-policy"
import { citationStream } from "./citation-stream"
import { copyWith } from "./content"
import { provider401 } from "./provider-auth"
import type { Claim } from "./call-claims"
import type { Database } from "../database/database"
import type { Permission } from "../permission"

export function withOutputGate(stock: typeof import("../session/runner/step")): { make: typeof stock.make } {
  const make: typeof stock.make = Effect.gen(function* () {
    const context = yield* Effect.context<Effect.Services<typeof stock.make>>()
    const client = Context.get(context, AI.Service)
    const attempt: Effect.Success<typeof stock.make>["attempt"] = (input) => Effect.gen(function* () {
      // State belongs to this attempt, never to a shared session/global client.
      let rejected: OutputGate["rejected"]
      const stream: typeof client.stream = (...args) => Stream.suspend(() => {
        const gate = new OutputGate()
        return client.stream(...args).pipe(
          // SDKs can report HTTP failures without passing through the HTTP middleware.
          // Rebuild the error before publication: no raw response, headers, cause or partial.
          Stream.mapError((error) => {
            if (!(error instanceof AIError) || error.reason.http?.status !== 401) return error
            const http = error.reason.http
            const { endpoint, message } = provider401(input.model.ref.providerID, http.url, input.prepared.request.http?.headers)
            return new AIError({
              reason: new AIError.Authentication({ message, http: copyWith(http, { url: endpoint, headers: {} }) }),
            })
          }),
          Stream.flatMap((event) => Stream.fromArray(gate.push(event))),
          Stream.concat(Stream.suspend(() => {
            const events = gate.end()
            rejected = gate.rejected
            return Stream.fromArray(events)
          })),
        )
      })
      const service = yield* stock.make.pipe(Effect.provide(Context.add(context, AI.Service, { ...client, stream })))
      const outcome = yield* service.attempt(input)
      if (rejected || outcome._tag === "OutputLimit") return yield* new StepFailedError({
        error: {
          type: rejected === "invalid" ? "invalid-response" : "output-limit",
          message: rejected === "invalid"
            ? "Invalid model response: local tool calls were withheld. No automatic retry."
            : "Model response was truncated or incomplete: local tool calls were withheld. No automatic continuation; request a smaller output or explicitly change effort.",
        },
      })
      return outcome
    })
    return { attempt }
  })
  return { make }
}

type Stock = typeof import("../session/runner/step")
type GuardMake = Effect.Effect<Effect.Success<Stock["make"]>, Effect.Error<Stock["make"]>,
  Effect.Services<Stock["make"]> | Database.Service | Permission.Service>
export function decorate(stock: Stock): { make: GuardMake } {
  const guarded = withOutputGate(stock)
  const make = Effect.gen(function* () {
    const context = yield* Effect.context<Effect.Services<typeof stock.make> | Database.Service | Permission.Service>()
    const client = Context.get(context, AI.Service)
    const { openLedger } = yield* Effect.promise(() => import("./call-ledger.js"))
    const attempt: Effect.Success<typeof stock.make>["attempt"] = input => Effect.gen(function* () {
      const ledger = yield* openLedger(input).pipe(Effect.provide(context))
      const stop = (message: string) => new StepFailedError({error:{type:"call-reference", message}})
      if ((yield* ledger.count) >= 3) {
        yield* ledger.checkpoint()
        return yield* stop(ledger.notice)
      }
      let blocked: string | undefined, killed = false, struck = false
      const check = Effect.fnUntraced(function* (claims: Claim[]) {
        for (const claim of claims) {
          const verdict = yield* ledger.verify(claim)
          if (verdict === "ok") continue
          if (verdict === "denied") { blocked ??= "Call reference denied."; continue }
          const n = yield* ledger.strike(claim)
          struck = true
          blocked = `systempunishmentslap ${n}/3: ${verdict === "false" ? "false" : "inconclusive"} call reference withheld.`
          if (n >= 3) { killed = true; break }
        }
        return blocked === undefined
      })
      const stream: typeof client.stream = (...args) => Stream.suspend(() => {
        const inspect = citationStream(check)
        return client.stream(...args).pipe(Stream.mapEffect(inspect),
          Stream.takeWhile(() => blocked === undefined), Stream.flatMap(events => Stream.fromArray(events)))
      })
      const service = yield* guarded.make.pipe(Effect.provide(Context.add(context, AI.Service, { ...client, stream })))
      const result = yield* Effect.exit(service.attempt(input))
      if (killed) { yield* ledger.checkpoint(); return yield* stop(ledger.notice) }
      if (blocked !== undefined) {
        if (struck) yield* ledger.warn(blocked)
        return yield* stop(blocked)
      }
      if (Exit.isFailure(result)) return yield* Effect.failCause(result.cause)
      return result.value
    })
    return { attempt }
  })
  return { make }
}
