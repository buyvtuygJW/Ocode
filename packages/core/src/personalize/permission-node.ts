import type { Config } from "../config.js"
import type { Environment } from "../environment/index.js"
import type { Machines } from "../machine/machines.js"
import { Context, Effect, Layer } from "effect"
import type { makeLocationNode } from "@opencode/util/effect/app-node"
import type { Permission } from "../permission.js"
import { Bus } from "../bus.js"
import { Location } from "../location.js"
import type { Agent } from "../agent.js"
import type { SessionStore } from "../session/store.js"
import { PermissionSaved } from "../permission/saved.js"
import { ProjectApprovalAction } from "./permission-hook.js"
import type { PluginHooks } from "../plugin/hooks.js"
import { Database } from "../database/database.js"

type Services = Config.Service | Environment.Service | Machines.Service | Bus.Service | Location.Service | Agent.Service | SessionStore.Service |
  PermissionSaved.Service | PluginHooks.Service
type Binding = {
  db: Database.Interface["db"]
  bus: Bus.Interface
  publish?: Bus.Interface["publish"]
  saveProject: (rule: Omit<PermissionSaved.AddInput, "projectID">) => Effect.Effect<void>
  connect?: (original: Permission.Interface) => Effect.Effect<Permission.Interface, never, import("effect").Scope.Scope>
}

// Each layer construction gets its own binding. A missing factory is an error,
// never an unpersonalized permission service or a process-wide singleton.
export const PermissionBinding = Context.Reference<Binding | undefined>("Personalize.PermissionBinding", {
  defaultValue: () => undefined,
})

/** Permission-specific extension of the ordinary location-node factory. */
export function permissionNode(stockNode: typeof makeLocationNode, input: {
  service: typeof Permission.Service
  layer: Layer.Layer<Permission.Service, never, Services>
  deps: readonly [
    typeof Bus.node, typeof Config.node, typeof Environment.node, typeof Location.node, typeof Machines.node, typeof Agent.node,
    typeof SessionStore.node, typeof PermissionSaved.node, typeof PluginHooks.node,
  ]
}) {
  const layer = Layer.unwrap(Effect.gen(function* () {
    const { db } = yield* Database.Service
    const saved = yield* PermissionSaved.Service
    const location = yield* Location.Service
    const binding: Binding = {
      db,
      bus: yield* Bus.Service,
      saveProject: rule => saved.add({ ...rule, projectID: location.project.id }),
    }
    return input.layer.pipe(
      // Only the stock permission layer uses this adapter. Other publishers
      // (including our own renewed prompts) keep the original Bus.
      Layer.provide(Layer.succeed(Bus.Service, {
        ...binding.bus,
        publish: (event, data, options) => binding.publish
          ? binding.publish(event, data, options)
          : binding.bus.publish(event, data, options),
      })),
      Layer.provide(Layer.succeed(PermissionSaved.Service, {
        ...saved,
        add: (value) => Effect.flatMap(ProjectApprovalAction, (approval) =>
          saved.add(approval === undefined ? value :
            typeof approval === "string" ? { ...value, action: approval } : { ...value, ...approval })),
      })),
      Layer.provide(Layer.succeed(PermissionBinding, binding)),
      Layer.flatMap((context) => Layer.effect(input.service, Effect.suspend(() => {
        if (!binding.connect || !binding.publish) return Effect.die(new Error("Permission runtime was not connected"))
        return binding.connect(Context.get(context, input.service))
      }))),
    )
  }))
  // Projection belongs to the global application graph, not each location.
  // Adding it here registers duplicate projectors on an externally supplied Bus
  // and can leave that Bus pointing at a location's already-closed database.
  return stockNode({ ...input, layer, deps: [...input.deps, Database.node] })
}
