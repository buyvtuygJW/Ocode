import path from "node:path"
import { createHash } from "node:crypto"
import { Effect } from "effect"
import type { ShellCreateBefore } from "@opencode/plugin/effect/shell"
import { FileAccess } from "../file-access.js"
import { Permission } from "../permission.js"
import { unknownZipRead } from "@opencode/schema/personalize/permission-policy"
import { filesystemMetadata, optionalStat } from "./filesystem-permission.js"

// Only simple built-in queries and literal output in system Windows PowerShell
// without profiles are known not to touch the filesystem. Parsing alone is not
// proof: redirects are not effect-free, and other scripts can remain unknown.
function systemPowerShell(shell: string, platform: string, systemRoot: string | undefined) {
  if (platform !== "win32" || !systemRoot || !path.win32.isAbsolute(systemRoot)) return false
  const expected = path.win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  return path.win32.normalize(shell).toLowerCase() === expected.toLowerCase()
}

export function hasNoFilesystemEffects(
  command: string,
  shell: string,
  platform: string = process.platform,
  systemRoot = process.env.SystemRoot,
): boolean {
  if (!systemPowerShell(shell, platform, systemRoot)) return false
  if (/[\r\n]/.test(command)) return false
  const output = /^[ \t]*(?:Write-Output|Write-Host|echo)(?:[ \t]+(?:[A-Za-z0-9_.:,!?/-]+|'[A-Za-z0-9 ._,:!?/-]*'|"[A-Za-z0-9 ._,:!?/-]*"))+[ \t]*$/i
  const date = /^[ \t]*Get-Date(?:[ \t]+-Format[ \t]+(?:[A-Za-z0-9_.:/-]+|'[A-Za-z0-9 ._,:/-]+'|"[A-Za-z0-9 ._,:/-]+"))?[ \t]*$/i
  const query = /^[ \t]*(?:Get-Location|pwd|Get-Host|Get-Culture|Get-UICulture|Get-Random)[ \t]*$/i
  return output.test(command) || date.test(command) || query.test(command)
}

/** A whole literal command, not a guess based on an executable name or script fragment. */
export function directFileWrite(
  command: string,
  shell: string,
  platform: string = process.platform,
  systemRoot = process.env.SystemRoot,
): string | undefined {
  if (!systemPowerShell(shell, platform, systemRoot) ||
    /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2018-\u201f\u2028\u2029]/u.test(command)) return
  const redirect = /^[ \t]*(?:echo|Write-Output)(?:[ \t]+(?:[A-Za-z0-9_.:,!?/-]+|'[A-Za-z0-9 ._,:!?/-]*'|"[A-Za-z0-9 ._,:!?/-]*"))+[ \t]*(?:>>|>)[ \t]*(?:'([^']+)'|"([^"$`]+)"|([A-Za-z0-9_./\\:-]+))[ \t]*$/i.exec(command)
  const method = /^[ \t]*\[(?:System\.)?IO\.File\]::(?:WriteAllText|AppendAllText)\([ \t]*'([^']+)'[ \t]*,[ \t]*'(?:[^']|'')*'[ \t]*\)[ \t]*$/i.exec(command)
  const content = /^[ \t]*(?:Set-Content|Add-Content)[ \t]+-LiteralPath[ \t]+'([^']+)'[ \t]+-Value[ \t]+'(?:[^']|'')*'[ \t]*$/i.exec(command)
  const file = redirect?.[1] ?? redirect?.[2] ?? redirect?.[3] ?? method?.[1] ?? content?.[1]
  if (!file || file.startsWith("~") || /^[\\/]/.test(file) || /^[a-z]:(?![\\/])/i.test(file)) return
  const rest = file.replace(/^[a-z]:[\\/]/i, "")
  const components = rest.split(/[\\/]/)
  if (components.some((part) => !part || part === "." || part === ".." || /[. ]$|[<>:"|?*\u0000-\u001f]/u.test(part) ||
    /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) return
  return file
}

/** A symlink in the target or its parents makes the eventual file ambiguous. */
function directWriteOperation(target: FileAccess.Target) {
  return Effect.gen(function* () {
    const rules = target.environment.path ?? path
    let current: string = target.absolute
    let operation: "create" | "update" | undefined
    while (true) {
      const stat = yield* optionalStat(target.environment.files, current)
      if (current === target.absolute) {
        if (stat && stat.type !== "file") return
        operation = stat ? "update" : "create"
      } else if (!stat || stat.type !== "directory") return
      const parent = rules.dirname(current)
      if (parent === current) return operation
      current = parent
    }
  })
}

/** Stock resolves the final target and scans denies; add unknown-effect policy
 * to its requests without replacing machine routing or pre-spawn validation. */
export const authorizeShellRequests = Effect.fnUntraced(function* (deps: {
  readonly invocation: ShellCreateBefore
  readonly target: FileAccess.Target
  readonly context: FileAccess.Invocation
  readonly permission: Pick<Permission.Interface, "assert" | "assertNotDenied">
  readonly access: Pick<FileAccess.Interface, "resolve" | "authorizeExternal">
  readonly requests: readonly Pick<Permission.AssertInput, "action" | "resources" | "save" | "metadata">[]
}) {
  const { invocation, target, context } = deps
  const unknown = target.machine !== undefined || !hasNoFilesystemEffects(invocation.command, invocation.shell)
  yield* deps.permission.assertNotDenied({
    action: "shell", resources: [invocation.command], ...Permission.invocation(context),
  })
  const direct = target.machine === undefined && target.environment.local
    ? directFileWrite(invocation.command, invocation.shell) : undefined
  if (direct) {
    const file = yield* deps.access.resolve({ path: direct, kind: "file", base: target })
    let operation = yield* directWriteOperation(file)
    if (operation) {
      for (const request of deps.requests) {
        if (request.action === "shell")
          yield* deps.permission.assertNotDenied({ ...request, ...Permission.invocation(context) })
        else yield* deps.permission.assert({ ...request, ...Permission.invocation(context) })
      }
      for (let attempt = 0; attempt < 3; attempt++) {
        const metadata = filesystemMetadata([file], [operation], undefined, { filepath: file.absolute })
        yield* deps.access.authorizeExternal([file], context, metadata)
        yield* deps.permission.assert({
          action: "edit", resources: [file.resource], save: [FileAccess.always(file)], metadata,
          ...Permission.invocation(context),
        })
        const current = yield* directWriteOperation(file)
        if (current === operation) return
        if (!current) return yield* Effect.fail(new Error("File path changed while awaiting permission; retry the write."))
        operation = current
      }
      return yield* Effect.fail(new Error("File changed repeatedly while awaiting permission; retry the write."))
    }
  }
  const requests = unknown && !deps.requests.some((request) => request.action === "shell")
    ? [...deps.requests, { action: "shell", resources: [invocation.command] }] : deps.requests
  for (const request of requests) yield* deps.permission.assert({
    ...request,
    ...Permission.invocation(context),
    metadata: request.action === "shell" && unknown ? {
      ...request.metadata, filesystemEffects: "unknown",
      unknownCommand: invocation.command, unknownCwd: target.absolute, unknownShell: invocation.shell,
      // PATH/other environment changes must not silently reuse a named-command
      // grant. Hash the final shell environment; never publish its secret values.
      unknownLookup: createHash("sha256").update(JSON.stringify(
        Object.entries(invocation.env).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0),
      )).digest("hex"),
      ...(target.machine === undefined ? {} : { unknownMachine: target.machine }),
    } : request.metadata,
  })
  // A reusable shell recipe grants the operation, not its data. Resolve the
  // actual literal on the invocation's machine and check it before every spawn,
  // including when shell approval was saved or the path changed while queued.
  const zip = unknownZipRead({ action: "shell", metadata: {
    filesystemEffects: "unknown", unknownCommand: invocation.command, unknownShell: invocation.shell, unknownCwd: target.absolute,
  } })
  if (zip) {
    const file = yield* deps.access.resolve({ path: zip.archive, kind: "file", base: target })
    const metadata = filesystemMetadata([file], ["read"], "content")
    yield* deps.access.authorizeExternal([file], context, metadata)
    yield* deps.permission.assert({
      action: "read", resources: [file.resource], save: [FileAccess.always(file)], metadata,
      ...Permission.invocation(context),
    })
  }
})
