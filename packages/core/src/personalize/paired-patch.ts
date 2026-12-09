import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { Environment } from "../environment/index.js"
import type { FileAccess } from "../file-access.js"
import type { Patch } from "@opencode/util/patch"
import { fileDiff } from "../tool/plugin/file-diff.js"

// Proposed, not verified. Building this preview must not read outside the workspace.
export function proposedPatch(file: string, hunk: Extract<Patch.Hunk, { type: "add" | "update" }>) {
  if (hunk.type === "add") return fileDiff(file, "", hunk.contents, "added")
  const patch = hunk.chunks.map(c => [
    `@@ ${c.changeContext ?? ""}`,
    ...c.oldLines.map(s => "-" + s), ...c.newLines.map(s => "+" + s),
  ].join("\n")).join("\n")
  return { file, status: "modified" as const, patch,
    additions: hunk.chunks.reduce((n, c) => n + c.newLines.length, 0),
    deletions: hunk.chunks.reduce((n, c) => n + c.oldLines.length, 0) }
}

// Only used for the actual native local Files implementation. A stat followed
// by normal write() could overwrite a file that appeared during the dialog.
export function exclusiveCreateTarget(target: FileAccess.Target): FileAccess.Target {
  const files = target.environment.files
  let created = false
  return { ...target, environment: { ...target.environment, files: { ...files,
    write: (file, bytes) => created ? files.write(file, bytes) : Effect.tryPromise({
      try: async () => {
        if (file !== target.absolute) throw Error("Create approval path changed")
        await mkdir(path.dirname(file), { recursive: true })
        await writeFile(file, bytes, { flag: "wx" })
        created = true
      },
      catch: cause => new Environment.Failed({ path: file, cause }),
    }),
  } } }
}
