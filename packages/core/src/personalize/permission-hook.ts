import { Context } from "effect"
import type { Permission } from "../permission.js"

export interface Invocation {
  readonly input: Permission.AssertInput
  readonly consume: boolean
}

/** Scoped to an individual stock call, never shared between concurrent fibers. */
export const CurrentPermission = Context.Reference<Invocation | undefined>("@personalize/PermissionInvocation", {
  defaultValue: () => undefined,
})

type ProjectApproval = string | { readonly action: string; readonly resources: readonly string[] }
export const ProjectApprovalAction = Context.Reference<ProjectApproval | undefined>("@personalize/ProjectApprovalAction", {
  defaultValue: () => undefined,
})

// Only patch approval calls install this scope. Track the wire ID in case a
// failed policy commit renews the request while the original waiter is alive.
export const PatchApproval = Context.Reference<{ requestID?: Permission.ID } | undefined>(
  "@personalize/PatchApproval", { defaultValue: () => undefined },
)
