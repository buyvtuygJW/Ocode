import path from "node:path"
import { statfsSync } from "node:fs"
import { Cause, Context, Effect, Exit, Layer, Scope } from "effect"
import { Global } from "@opencode/util/global"
import { makeGlobalNode } from "@opencode/util/effect/app-node"
import { sqliteBusy, updateBoot, withBootLock } from "@opencode/util/personalize-boot"
import { storageDiagnostic } from "@opencode/util/personalize-storage-diagnostic"
import { guardSessionSchema } from "./schema-guard"

function availableBytes(file: string) {
  try {
    const { bavail, bsize } = statfsSync(path.dirname(file))
    return bavail * bsize
  } catch { return undefined }
}

export function decorate(stock: typeof import("../database/database")) {
  const layer: typeof stock.layer = (options = { path: ":memory:" }) => {
    const filename = options.path ?? ":memory:"
    if (filename === ":memory:") return stock.layer(options)
    return Layer.effectContext(Effect.gen(function* () {
      const global = yield* Global.Service
      const file = path.isAbsolute(filename) ? filename : path.join(global.data, filename)
      const parent = yield* Scope.Scope
      return yield* withBootLock(
        "database-bootstrap:" + (process.platform === "win32" ? path.resolve(file).toLowerCase() : path.resolve(file)),
        () => Effect.gen(function* () {
          for (let attempt = 0; ; attempt++) {
            const scope = yield* Scope.make()
            yield* Scope.addFinalizerExit(parent, (exit) => Scope.close(scope, exit))
            const exit = yield* Effect.exit(Layer.buildWithScope(stock.layer({ ...options, path: file }), scope))
            if (Exit.isSuccess(exit)) {
              // Connection-local. SQLite reclaims excess WAL on a safe reset;
              // never delete a sidecar, force a checkpoint, or evict a reader.
              const { db } = Context.get(exit.value, stock.Service)
              yield* db.run("PRAGMA journal_size_limit = 16777216").pipe(
                Effect.catch(() => Effect.logWarning("Could not set SQLite journal retention limit")),
              )
              // Schema drift guard: runs after migrations settle; never throws (see schema-guard.ts).
              guardSessionSchema(file)
              return exit.value
            }
            yield* Scope.close(scope, exit)
            const diagnostic = storageDiagnostic(exit.cause)
            // Only a failed connection configuration, before migrations or
            // application writes, gets two fresh opens after closing the scope.
            const truncate = diagnostic.phase === "configure" && diagnostic.sqliteExtendedCode === 1546 &&
              diagnostic.sqliteCode === "SQLITE_IOERR_TRUNCATE"
            const fields = { databasePath: file, attempt: attempt + 1, availableBytes: availableBytes(file), ...diagnostic }
            if (truncate ? attempt >= 2 : attempt >= 6 || !sqliteBusy(Cause.pretty(exit.cause))) {
              yield* Effect.logError("database bootstrap failed", fields)
              return yield* Effect.failCause(exit.cause)
            }
            if (truncate) yield* Effect.logWarning("retrying SQLite connection configuration", fields)
            yield* updateBoot("retry")
            yield* Effect.sleep((attempt + 1) * 200)
          }
        }),
        // All openers of this database share state even when their TEMP differs.
        { directory: path.join(global.state, "personalize-boot-locks-v2") },
      )
    }))
  }
  const configured: typeof stock.configured = (options) =>
    makeGlobalNode({ service: stock.Service, layer: layer(options), deps: [Global.node] })
  return { layer, configured, node: configured({ path: ":memory:" }) }
}
