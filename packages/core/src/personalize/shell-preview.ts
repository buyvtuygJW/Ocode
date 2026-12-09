import { Context, Effect, Layer } from "effect"
import { shellPreviewEnabled } from "@opencode/util/personalize-lifetime-store"
import { CleanPreview } from "./shell-preview-text.js"

export function decorate(stock: typeof import("../shell.js")) {
  const node = stock.node.mapLayer(layer => Layer.flatMap(layer, ctx => {
    const shell = Context.get(ctx, stock.Service)
    const result: typeof shell.result = (started, opts) => Effect.gen(function* () {
      const original = yield* shell.result(started, opts)
      const { capture, info } = original
      if (!capture || info.status === "running" || !shellPreviewEnabled()) return original
      const failed = info.exit !== 0 || info.signal !== undefined || !!capture.killed
      // Short and failed intact results already contain every byte.
      if (!capture.truncated && (failed || CleanPreview.fits(capture.output))) return original
      // Stock's warning is out-of-band: never replace it with a read that looks complete.
      if (capture.output.includes(`[output file ${info.file} stopped early:`)) return original
      const scan = new CleanPreview()
      if (!capture.truncated) {
        scan.push(capture.output)
        if (scan.diagnostic) return original
      }
      const readPages = (visit: (text: string) => boolean) => Effect.gen(function* () {
        let cursor = 0, size: number | undefined
        do {
          const page = yield* shell.output(info.id, { cursor, limit: 64 * 1024 })
          size ??= page.size
          if (page.size !== size || page.cursor <= cursor) return false
          cursor = page.cursor
          if (!visit(page.output)) return true
        } while (cursor < size)
        return true
      }).pipe(Effect.catchTag("Shell.NotFoundError", () => Effect.succeed(false)))
      const incomplete = () => ({ ...original, capture: { ...capture,
        output: `${capture.output}\n[Could not retrieve the complete recording; do not treat this preview as the full log: ${info.file}]` } })
      if (capture.truncated && !failed) {
        if (!(yield* readPages(text => { scan.push(text); return !scan.diagnostic }))) return incomplete()
      }
      if (failed || scan.diagnostic) {
        // Includes unlabelled continuations, repeated errors and long lines. No diagnostic quota.
        const parts: string[] = []
        if (!(yield* readPages(text => { parts.push(text); return true }))) return incomplete()
        return { ...original, capture: { ...capture, truncated: false, output: parts.join("") } }
      }
      if (capture.truncated && CleanPreview.fits(capture.output)) return original
      return { ...original, capture: { ...capture, truncated: true, output: scan.preview(info.file) } }
    })
    return Layer.succeed(stock.Service, { ...shell, result })
  }))
  return { node }
}
