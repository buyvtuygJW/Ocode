import type { StreamEvent } from "@opencode/ai/effect"
import { Effect } from "effect"
import { argumentClaims, textClaims, type Claim } from "./call-claims.js"

// Ordinary text remains live. Hold a possible citation prefix across deltas;
// after its start, wait for the definitive text-end (which may replace deltas).
// Local tool input previews aren't authority: release them only with a checked call.
export function citationStream(check: (claims: Claim[]) => Effect.Effect<boolean>): (e: StreamEvent) => Effect.Effect<StreamEvent[]> {
  const text = new Map<string,{ all: string; sent: number; held: boolean }>()
  const pending = new Map<string, StreamEvent[]>()
  const starts = ["callid","call id","call-id","call_id","toolcall","tool call","tool-call","tool_call","toolu_","sh_","shellid","shell id","shell-id","shell_id","[[","```","~~~"]
  const safe = (value: string) => {
    const at = value.search(/\b(?:call(?:_|[ _-]?id)|tool(?:u_|[ _-]?call)|sh_|shell[ _-]?id)|\[\[|```|~~~/i)
    if (at >= 0) return { len: at, held: true }
    for (let n=Math.min(value.length,9); n>0; n--) {
      const end = value.slice(-n).toLowerCase()
      if (starts.some(prefix => prefix.startsWith(end)) || /^(?:call|tool)[ _-]?$/.test(end)) return {len:value.length-n,held:false}
    }
    return { len:value.length, held:false }
  }
  return Effect.fnUntraced(function* (e: StreamEvent): Effect.fn.Return<StreamEvent[]> {
    if (e.type === "text-start") text.set(e.id, { all:"", sent:0, held:false })
    if (e.type === "text-delta") {
      const block = text.get(e.id)
      if (!block) return [e] // stock handles invalid provider sequencing
      block.all += e.text
      if (block.held) return []
      const rest = block.all.slice(block.sent), cut = safe(rest)
      block.held = cut.held
      block.sent += cut.len
      return cut.len ? [{ ...e, text:rest.slice(0,cut.len) }] : []
    }
    if (e.type === "text-end") {
      const block = text.get(e.id)
      text.delete(e.id)
      const value = e.text ?? block?.all ?? ""
      if (!(yield* check(textClaims(value)))) return []
      return [{ ...e, text:value }]
    }
    if (e.type === "tool-input-start" && !e.providerExecuted) { pending.set(e.id, [e]); return [] }
    if (e.type === "tool-input-delta" || e.type === "tool-input-end" || e.type === "tool-input-error") {
      const buffer = pending.get(e.id)
      if (buffer) {
        buffer.push(e)
        if (e.type !== "tool-input-error") return []
        pending.delete(e.id)
        return buffer
      }
    }
    if (e.type === "tool-call" && !e.providerExecuted) {
      const buffer = pending.get(e.id) ?? []
      pending.delete(e.id)
      if (!(yield* check(argumentClaims(e.input)))) return []
      return [...buffer,e]
    }
    if (e.type === "finish" || e.type === "step-finish") {
      const flush: StreamEvent[] = []
      for (const [id,block] of text) {
        if (!(yield* check(textClaims(block.all)))) return []
        if (block.all.length > block.sent) flush.push({ type:"text-delta", id, text:block.all.slice(block.sent) })
        block.sent = block.all.length
      }
      // An unfinished input still goes through stock's malformed-input settlement.
      for (const buffer of pending.values()) flush.push(...buffer)
      pending.clear()
      return [...flush,e]
    }
    return [e]
  })
}
