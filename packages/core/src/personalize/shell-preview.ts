import { Context, Effect, Layer } from "effect"
import { shellPreviewEnabled } from "@opencode/util/personalize-lifetime-store"
import { CleanPreview } from "./shell-preview-text.js"

// This string can become a durable job result AND a synthetic session message.
// Bound both the recording and decoded/redacted text before joining any pages.
const inlineBytes = 1024 * 1024

export function decorate(stock: typeof import("../shell.js")) {
  const node = stock.node.mapLayer(layer => Layer.flatMap(layer, ctx => {
    const shell = Context.get(ctx, stock.Service)
    const result: typeof shell.result = (started, opts) => Effect.gen(function* () {
      const original = yield* shell.result(started, opts)
      const { capture, info } = original
      if (!capture || info.status === "running" || !shellPreviewEnabled()) return original
      const failed = info.exit !== 0 || info.signal !== undefined || !!capture.killed
      const stopped = capture.output.includes(`[output file ${info.file} stopped early:`)
      const oversized = () => {
        // Use only stock's already redacted ends; never read the raw file here.
        const notice = stopped ? "recording stopped early; partial output at" :
          "over 1 MiB; preview only, diagnostics may be omitted; full output saved to"
        if (CleanPreview.fits(capture.output))
          return { ...original, capture: { ...capture, truncated: true, output: `${capture.output}\n[${notice} ${info.file}]` } }
        const ends = new CleanPreview()
        ends.push(capture.output.slice(0, 4096))
        ends.push(capture.output.slice(-4096))
        return { ...original, capture: { ...capture, truncated: true, output: ends.preview(info.file, notice) } }
      }
      if (Buffer.byteLength(capture.output) > inlineBytes) return oversized()
      // Short and failed intact results already contain every byte.
      if (!capture.truncated && (failed || CleanPreview.fits(capture.output))) return original
      // Stock's warning is out-of-band: never replace it with a read that looks complete.
      if (stopped) return original
      const scan = new CleanPreview()
      if (!capture.truncated) {
        scan.push(capture.output)
        if (scan.diagnostic) return original
      } else {
        const parts: string[] = []
        let cursor = 0, bytes = 0, size: number | undefined
        do {
          const page = yield* shell.output(info.id, { cursor, limit: 64 * 1024 }).pipe(
            Effect.catchTag("Shell.NotFoundError", () => Effect.succeed(undefined)),
          )
          if (!page || (size !== undefined && page.size !== size) || !Number.isSafeInteger(page.size) ||
            !Number.isSafeInteger(page.cursor) || page.cursor <= cursor || page.cursor > page.size) {
            return { ...original, capture: { ...capture,
              output: `${capture.output}\n[Could not retrieve the complete recording; do not treat this preview as the full log: ${info.file}]` } }
          }
          size ??= page.size
          bytes += Buffer.byteLength(page.output)
          if (size > inlineBytes || bytes > inlineBytes) return oversized()
          if (!failed && !scan.diagnostic) scan.push(page.output)
          parts.push(page.output)
          cursor = page.cursor
        } while (cursor < size)
        if (failed || scan.diagnostic)
          return { ...original, capture: { ...capture, truncated: false, output: parts.join("") } }
        if (CleanPreview.fits(capture.output)) return original
      }
      return { ...original, capture: { ...capture, truncated: true, output: scan.preview(info.file) } }
    })
    return Layer.succeed(stock.Service, { ...shell, result })
  }))
  return { node }
}
