export * as PersonalizeHooks from "./hooks"

import { Context, Effect, Layer } from "effect"
import { canonicalMessages, copyWith } from "./content"
import { personalizeSystem } from "./model-request"

const guardsMessages = (domain: PropertyKey, name: PropertyKey) =>
  domain === "session" && (name === "context" || name === "compaction" || name === "generate")

export function decorate(stock: typeof import("../plugin/hooks")) {
  return { node: stock.node.mapLayer((layer) => Layer.effectContext(Effect.map(Layer.build(layer), (context) => {
    const original = Context.get(context, stock.Service)
    const register: typeof original.register = (domain, name, callback, options) => {
      if (!guardsMessages(domain, name)) return original.register(domain, name, callback, options)
      return original.register(domain, name, (event) => Effect.suspend(() => {
        const value = event as { messages?: unknown }
        const before = canonicalMessages(value.messages)
        // Stock converts message metadata between callbacks. Repair a malformed
        // plugin result before that conversion, not just after the whole dispatch.
        return callback(event).pipe(Effect.tap(() => Effect.sync(() => {
          value.messages = Array.isArray(value.messages) ? canonicalMessages(value.messages) : before
        })))
      }), options)
    }
    const trigger: typeof original.trigger = (domain, name, event) => Effect.suspend(() => {
      // This must run after dispatch, including hooks registered after activation.
      // An ordinary last-registered plugin callback cannot guarantee that boundary.
      if (!guardsMessages(domain, name)) {
        return original.trigger(domain, name, event)
      }
      const before = event as unknown as { system?: unknown; messages?: unknown }
      const system = Array.isArray(before.system) ? [...before.system] : []
      const messages = canonicalMessages(before.messages)
      return original.trigger(domain, name, event).pipe(Effect.map((result) => {
        const value = result as unknown as { system?: unknown; messages?: unknown; result?: unknown }
        const shaped = copyWith(value, {
          system: personalizeSystem(Array.isArray(value.system) ? value.system : system),
          messages: canonicalMessages(Array.isArray(value.messages) ? value.messages : messages),
        })
        return shaped as typeof result
      }))
    })
    return Context.add(context, stock.Service, { ...original, register, trigger })
  }))) }
}
