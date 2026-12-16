export * as SessionGrant from "./session-grant.js"

import path from "node:path"
import type { Permission } from "@opencode/schema/permission"
import type { Operation, Reply, Selection } from "@opencode/schema/personalize/permission-contract"
import { parsePolicy, readFacts, type RequestLike } from "@opencode/schema/personalize/permission-policy"

/** Stored only in the root Session.permissions. Ordinary action matching must ignore this action. */
export const action = "__opencode_filesystem_session_v1"
export interface Grant extends Selection {
  readonly mutationOnly?: true
  readonly directory: string
  readonly machine?: string
}
type Input = Pick<RequestLike, "action" | "operations" | "paths" | "access" | "metadata">

export function selections(reply: Reply): readonly Selection[] | undefined {
  if (typeof reply === "object") {
    if (reply.scope === "patch") throw new Error("Paired decisions require two pending patch requests.")
    if ("rules" in reply) return validate(reply.rules)
    if ("policy" in reply) {
      const parsed = parsePolicy(reply.policy, false)
      if (parsed.kind !== "filesystem") throw new Error("Expected filesystem policy")
      return validate(parsed.rules)
    }
    return validate((["read", "create", "update", "delete"] as const).flatMap((operation) =>
      reply[operation] === "ask" ? [] : [{
        operation, effect: reply[operation], lifetime: "session" as const,
        recursive: reply.recursive?.includes(operation) ?? true, scope: "selected" as const,
      }]))
  }
  const operations: readonly Operation[] | undefined = reply === "session_read" ? ["read"]
    : reply === "session_create" ? ["create"] : reply === "session_update" ? ["update"]
    : reply === "session_delete" ? ["delete"] : reply === "session_crud" ? ["read", "create", "update", "delete"] : undefined
  return operations?.map((operation) => ({
    operation, effect: "allow", lifetime: "session", recursive: true, scope: "selected",
  }))
}

export function validate(rules: readonly Selection[]) {
  if (!rules.length) throw new Error("Select at least one filesystem operation.")
  const seen = new Set<Operation>()
  for (const rule of rules) {
    if (!["read", "create", "update", "delete"].includes(rule.operation) ||
      !["allow", "deny", "ask"].includes(rule.effect) ||
      !["once", "session"].includes(rule.lifetime) || typeof rule.recursive !== "boolean" ||
      !["selected", "parent-list"].includes(rule.scope))
      throw new Error("Invalid filesystem selection.")
    if (seen.has(rule.operation)) throw new Error(`Duplicate or contradictory policy for ${rule.operation}.`)
    seen.add(rule.operation)
    if (rule.scope === "parent-list" && (rule.operation !== "read" || rule.recursive || rule.effect !== "allow"))
      throw new Error("Parent-list scope is valid only for nonrecursive read allows.")
  }
  return rules
}

function normalize(value: string) {
  const windows = /^[a-z]:[\\/]/i.test(value) || value.startsWith("\\\\") || value.startsWith("//")
  const normalized = (windows ? path.win32.normalize(value) : path.posix.normalize(value)).replaceAll("\\", "/")
  return (windows ? normalized.toLowerCase() : normalized).replace(/\/+$/, "")
}
export function contains(directory: string, target: string) {
  const root = normalize(directory)
  const file = normalize(target)
  return file === root || file.startsWith(`${root}/`)
}
export function parent(directory: string) {
  return (/^[a-z]:[\\/]/i.test(directory) || directory.startsWith("\\\\") || directory.startsWith("//")
    ? path.win32.dirname(directory) : path.posix.dirname(directory)).replaceAll("\\", "/")
}
function filesystemFacts(input: Input) {
  if (!["external_directory", "read", "edit", "glob", "grep", "list"].includes(input.action)) return
  const facts = readFacts(input)
  if (facts && (input.action === "external_directory" || input.action === "edit" ||
    facts.operations.every((operation) => operation === "read"))) return facts
}
export function needs(input: Input) {
  return filesystemFacts(input) !== undefined
}
/** A legacy local read is unambiguous. Legacy "edit" cannot distinguish C/U/D. */
export function projectAction(input: Input, legacyFolder = false) {
  const facts = filesystemFacts(input)
  if (!facts) return
  if (input.action === "external_directory" && typeof input.metadata?.patchPair === "string" && facts.directories?.length === 1) {
    const raw = facts.directories[0]!
    const directory = legacyFolder || facts.machine ? raw : normalize(raw) || "/"
    return `__opencode_patch_folder_v1:${Buffer.from(JSON.stringify([facts.machine ?? null, directory])).toString("base64url")}`
  }
  if (input.action === "read" && !facts.machine) return "read"
  return `__opencode_crud_always_v1:${JSON.stringify([input.action, facts.machine ?? null, [...facts.operations].sort()])}`
}
// Save an exact parent, not a glob: the stock wildcard also matches path separators.
// The server derives both the operation and the folder from its pending patch.
export function patchFolderRule(input: RequestLike) {
  if (input.action !== "edit" || input.metadata?.patchFolderApproval !== true ||
    typeof input.metadata.patchPair !== "string" || input.metadata.required ||
    input.resources.length !== 1 || input.save?.length !== 1 || input.save[0] !== input.resources[0]) return
  const facts = filesystemFacts(input)
  if (!facts || facts.machine !== undefined || facts.paths.length !== 1 ||
    facts.directories?.length !== 1 || facts.operations.length !== 1) return
  const operation = facts.operations[0]
  if (operation !== "create" && operation !== "update") return
  const file = facts.paths[0]!, directory = facts.directories[0]!
  if (input.metadata.filepath !== file || input.metadata.parentDir !== directory ||
    /[\0\r\n*?[\]{}]/.test(file) || !(path.posix.isAbsolute(file) || path.win32.isAbsolute(file)) ||
    normalize(input.resources[0]!) !== normalize(file) || normalize(parent(file)) !== normalize(directory)) return
  return { action: `__opencode_patch_files_v1:${operation}`, resources: [normalize(directory) || "/"] as const }
}
function matches(grant: Grant, target: string, recursiveRead: boolean, listing: boolean) {
  if (grant.scope === "parent-list")
    return !recursiveRead && listing && normalize(target) === normalize(parent(grant.directory))
  // Search leaves inspect descendants, not just their root. Narrow allows cannot
  // authorize that traversal, and nested denies/asks still constrain it.
  if (recursiveRead) {
    if (grant.effect === "allow") return grant.recursive && contains(grant.directory, target)
    if (contains(target, grant.directory)) return true
  }
  return grant.recursive ? contains(grant.directory, target) : normalize(grant.directory) === normalize(target) ||
    normalize(parent(target)) === normalize(grant.directory)
}
export function coverage(grants: readonly Grant[], input: Input): Permission.Effect | "uncovered" | undefined {
  const facts = filesystemFacts(input)
  if (!facts) return
  if (!grants.length) return "uncovered"
  const recursiveRead = input.metadata?.filesystemReadScope === "recursive"
  let result: Permission.Effect | "uncovered" = "allow"
  for (const operation of facts.operations) {
    for (const target of facts.paths) {
      let covered = false
      for (const grant of grants) {
        if (input.action === "external_directory" && grant.mutationOnly && grant.effect === "allow") continue
        if (grant.operation !== operation || grant.machine !== facts.machine ||
          !matches(grant, target, recursiveRead, facts.access === "listing")) continue
        if (grant.effect === "deny") return "deny"
        if (grant.effect === "ask") result = "ask"
        covered = true
      }
      if (!covered && result === "allow") result = "uncovered"
    }
  }
  return result
}
export function decision(grants: readonly Grant[], input: Input): Permission.Effect | undefined {
  const result = coverage(grants, input)
  return result === "uncovered" ? undefined : result
}
export function unknownEffectsDenied(grants: readonly Grant[], input: Input) {
  return input.metadata?.filesystemEffects === "unknown" && grants.some((grant) => grant.effect === "deny")
}
/** Selected resources are precisely the displayed directories, never save patterns. */
export function directories(input: RequestLike): string[] | undefined {
  const facts = filesystemFacts(input)
  if (!facts) return
  if (!facts.directories && (input.action !== "external_directory" || !input.resources.length ||
    !input.resources.every((resource) => resource.endsWith("/*")))) return
  const result = facts.directories ? [...facts.directories] : input.resources.map((resource) => resource.slice(0, -2))
  if (!result.length || result.some((directory) => !path.posix.isAbsolute(directory) && !path.win32.isAbsolute(directory))) return
  if (result.some((directory) => /[*?]/.test(directory))) return
  if (!facts.paths.every((target) => result.some((directory) => contains(directory, target)))) return
  return result
}
export function encode(grant: Grant): Permission.Rule {
  return { action, resource: JSON.stringify(grant), effect: grant.effect }
}
/** Invalid reserved records fail closed rather than silently granting filesystem access. */
export function decode(rules: Permission.Ruleset): Grant[] {
  return rules.filter((rule) => rule.action === action).map((rule): Grant => {
    const value: unknown = JSON.parse(rule.resource)
    if (!value || typeof value !== "object" || !("directory" in value) || typeof value.directory !== "string" ||
      !("operation" in value) || !["read", "create", "update", "delete"].includes(String(value.operation)) ||
      !("effect" in value) || !["allow", "deny", "ask"].includes(String(value.effect)) ||
      !("lifetime" in value) || value.lifetime !== "session" ||
      !("recursive" in value) || typeof value.recursive !== "boolean" ||
      !("scope" in value) || !["selected", "parent-list"].includes(String(value.scope)))
      throw new Error("Invalid stored conversation filesystem policy. Revoke it using session permissions.")
    const operation = value.operation
    const effect = value.effect
    const scope = value.scope
    if ((operation !== "read" && operation !== "create" && operation !== "update" && operation !== "delete") ||
      (effect !== "allow" && effect !== "deny" && effect !== "ask") ||
      (scope !== "selected" && scope !== "parent-list")) throw new Error("Invalid stored filesystem policy.")
    if (effect !== rule.effect) throw new Error("Stored filesystem policy effect disagrees with its permission rule.")
    const machine = "machine" in value ? value.machine : undefined
    if (machine !== undefined && (typeof machine !== "string" || !machine || /[\0\r\n]/.test(machine)))
      throw new Error("Invalid stored filesystem machine.")
    const grant: Grant = { operation, effect, scope, lifetime: "session", recursive: value.recursive,
      directory: value.directory, ...(machine === undefined ? {} : { machine }),
      ...("mutationOnly" in value ? { mutationOnly: true as const } : {}) }
    validate([grant])
    if ((!path.posix.isAbsolute(grant.directory) && !path.win32.isAbsolute(grant.directory)) || /[*?]/.test(grant.directory))
      throw new Error("Invalid stored filesystem directory.")
    return grant
  })
}
