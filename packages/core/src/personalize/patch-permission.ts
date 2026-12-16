import { ToolFailure } from "@opencode/ai/effect"
import { PatchApproval } from "./permission-hook"
import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { Environment } from "../environment/index.js"
import { exclusiveCreateTarget, proposedPatch } from "./paired-patch.js"
import type { FileDiff } from "@opencode/schema/file-diff"
import type { Operation } from "@opencode/schema/personalize/permission-contract"
import type { Patch } from "@opencode/util/patch"
import { FileAccess } from "../file-access.js"
import { Permission } from "../permission.js"
import { filesystemMetadata, optionalStat } from "./filesystem-permission.js"

/** Per-invocation authorization ledger; patch parsing, previews and writes stay stock. */
export function makePatchPermissions(deps: {
  access: Pick<FileAccess.Interface, "resolve" | "authorizeExternal">
  permission: Pick<Permission.Interface, "assert" | "assertNotDenied">
  context: FileAccess.Invocation
  updates: ReadonlyMap<string, { target: FileAccess.Target; content: string | null }>
}) {
  const needs: { target: FileAccess.Target; operation: Operation }[] = []
  const recheck: Permission.AssertInput[] = []
  // No timer around writes. Only authorization before the first mutation may expire.
  const approval = <A, E, R>(target: FileAccess.Target, operation: Operation, wait: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const scope: { requestID?: Permission.ID } = {}
      return wait.pipe(Effect.provideService(PatchApproval, scope), Effect.timeoutOrElse({
        duration: "2 minutes",
        orElse: () => Effect.logWarning("patch approval deadline expired", {
          sessionID: deps.context.sessionID, callID: deps.context.id, requestID: scope.requestID, operation,
        }).pipe(Effect.andThen(Effect.fail(new ToolFailure({ message:
          `Patch ${operation} approval expired after 120s: ${target.resource}` +
          (scope.requestID ? ` (${scope.requestID})` : "") + ". No files were written.",
        })))),
      }))
    })
  const authorizeTarget = Effect.fnUntraced(function* (target: FileAccess.Target, operation?: Operation) {
    const key = FileAccess.key(target)
    const exists = deps.updates.has(key) ? deps.updates.get(key)!.content !== null
      : !!(yield* optionalStat(target.environment.files, target.absolute))
    const actual = operation ?? (exists ? "update" : "create")
    needs.push({ target, operation: actual })
    if (target.externalDirectory) {
      yield* approval(target, actual, deps.access.authorizeExternal([target], deps.context, filesystemMetadata([target], [actual], undefined, {
        filepath: target.absolute,
        parentDir: target.externalDirectory.directory,
      })))
    }
    return target
  })
  const prepare = Effect.fnUntraced(function* (hunk: Patch.Hunk) {
    const target = yield* deps.access.resolve({ path: hunk.path, kind: "file" })
    const move = hunk.type === "update" && hunk.movePath
      ? yield* deps.access.resolve({ path: hunk.movePath, kind: "file" }) : undefined
    const moves = move && FileAccess.key(move) !== FileAccess.key(target)
    // Keep machine/cold resolution, moves and dependent hunks on the stock path.
    // Both independent waiters must settle before PatchTool reads for an update.
    const ext = target.externalDirectory
    if (ext?.save && !target.machine && target.environment.files === Environment.localFiles &&
      !move && hunk.type !== "delete" && !deps.updates.has(FileAccess.key(target))) {
      const exists = !!(yield* optionalStat(target.environment.files, target.absolute))
      if (hunk.type === "update" || !exists) {
        const op = hunk.type === "add" ? "create" : "update"
        const preview = proposedPatch(target.resource, hunk)
        const literal = !/[*?[\]{}]/.test(target.resource)
        const meta = filesystemMetadata([target], [op], undefined, {
          patchPair: randomUUID(), filepath: target.absolute, parentDir: ext.directory,
          patchFolderApproval: literal,
          files: [preview], diff: preview.patch,
        })
        const common = { ...Permission.invocation(deps.context), metadata: meta }
        const boundary = { ...common, action: "external_directory", resources: [ext.resource],
          save: literal ? [ext.resource] : undefined }
        const mutation = { ...common, action: "edit", resources: [target.resource],
          save: literal ? [target.resource] : undefined }
        const checks = [boundary, mutation]
        for (const check of checks) yield* deps.permission.assertNotDenied(check)
        yield* Effect.all(checks.map(check => approval(target, op, deps.permission.assert(check))), { concurrency: 2 })
        recheck.push(...checks)
        return { target: op === "create" ? exclusiveCreateTarget(target) : target, resolveTarget: () => Effect.succeed(target) }
      }
    }
    yield* authorizeTarget(target, hunk.type === "delete" ? "delete"
      : hunk.type === "update" ? (moves ? "delete" : "update") : undefined)
    // Stock still resolves a syntactically present move. A move back to the
    // same normalized path is an update, not a delete/create pair.
    const resolveTarget = (_value: string) => moves ? authorizeTarget(move) : Effect.succeed(target)
    return { target, resolveTarget }
  })
  const assert = Effect.fnUntraced(function* (targets: readonly FileAccess.Target[], files: readonly FileDiff.Info[]) {
    for (const need of needs) yield* approval(need.target, need.operation, deps.permission.assert({
      action: "edit", resources: [need.target.resource], save: [FileAccess.always(need.target)],
      metadata: filesystemMetadata([need.target], [need.operation], undefined, {
        filepath: targets.map((target) => target.resource).join(", "),
        diff: files.map((file) => `${file.patch}\n`).join(""),
        files,
      }),
      ...Permission.invocation(deps.context),
    }))
    for (const check of recheck) yield* deps.permission.assertNotDenied(check)
  })
  return { prepare, assert }
}
