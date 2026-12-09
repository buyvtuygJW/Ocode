/** @jsxImportSource @opentui/solid */
import { createMemo, createSignal, For, Show, type JSX } from "solid-js"
import type { PermissionRequest } from "@opencode/client"
import type { PermissionReply } from "@opencode/schema/personalize/permission-controller"
import { choices, policyError, readFacts } from "@opencode/schema/personalize/permission-policy"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import type { SessionQuestion } from "../routes/session/permission"

type Row = "outside" | "file"
type Decision = PermissionReply["decision"]
// The first reply can unmount this prompt before the second HTTP call returns.
// Keep duplicate-submit protection across that handoff, keyed by invocation.
const [sending, setSending] = createSignal<ReadonlySet<string>>(new Set())

export function PairedPatchQuestion(props: {
  request: PermissionRequest
  pending: () => readonly PermissionRequest[]
  send: (reply: PermissionReply) => Promise<unknown>
  report: (error: unknown) => void
  Question: typeof SessionQuestion
  PolicyInput: (props: { request: PermissionRequest; busy: boolean; onConfirm: (s: string) => void; onCancel: () => void }) => JSX.Element
}) {
  const theme = useTheme()
  const token = () => String(props.request.metadata?.patchPair)
  const rows = createMemo(() => {
    const result: Partial<Record<Row, PermissionRequest>> = {}
    for (const r of [props.request, ...props.pending()]) {
      if (r.sessionID !== props.request.sessionID || r.metadata?.patchPair !== token()) continue
      if (r.action === "edit") result.file = r
      if (r.action === "external_directory") result.outside = r
    }
    return result
  })
  const [focus, setFocus] = createSignal<Row>("outside")
  const current = () => rows()[focus()] ? focus() : rows().outside ? "outside" : "file"
  const [selected, setSelected] = createSignal<Partial<Record<Row, { id: string; decision: Decision }>>>({})
  const [policy, setPolicy] = createSignal(false)
  const [error, setError] = createSignal("")
  const busy = () => sending().has(token())
  const operation = () => readFacts(props.request)?.operations[0] ?? "edit"
  const req = () => rows()[current()]!
  const both = () => !!(rows().outside && rows().file)
  const opts = () => Object.fromEntries(choices(req()).map(key => [key, key === "policy" ? "Custom CRUD…"
    : key === "always" ? `Always · ${current() === "outside" ? "folder" : "file"} / project`
    : key === "reject" ? "Deny" : "Once"]))
  const describe = (row: Row) => {
    const pick = selected()[row]
    return pick?.id === rows()[row]?.id && pick ? `✓ ${typeof pick.decision === "object" ? pick.decision.policy : pick.decision}` : ""
  }

  async function send(items: readonly [PermissionRequest, Decision][]) {
    if (busy()) return
    const t = token()
    setSending(old => new Set([...old, t]))
    try {
      for (const [r, decision] of items)
        await props.send({ sessionID: r.sessionID, requestID: r.id, decision })
    } catch (cause) {
      setError("Permission reply failed. Review the remaining request.")
      props.report(cause)
    } finally {
      setSending(old => { const next = new Set(old); next.delete(t); return next })
    }
  }
  function pick(decision: Decision) {
    if (busy()) return
    const row = current(), r = req()
    if (decision === "reject") return void send([[r, "reject"]])
    const other = row === "outside" ? "file" : "outside"
    const next = { ...selected(), [row]: { id: r.id, decision } }
    setSelected(next)
    if (rows()[other] && next[other]?.id !== rows()[other]!.id) { setFocus(other); return }
    // Capture both IDs before sending. A pending choice is never sent on Esc,
    // decline, a renewed request ID, or just moving the highlight.
    void send((["file", "outside"] as const).flatMap(k => {
      const request = rows()[k], chosen = next[k]
      return request && chosen?.id === request.id ? [[request, chosen.decision] as [PermissionRequest, Decision]] : []
    }))
  }
  function once() {
    if (!both() || busy() || policy()) return
    void send([[rows().file!, "once"], [rows().outside!, "once"]])
  }
  const switchRow = () => { if (both() && !busy()) setFocus(current() === "outside" ? "file" : "outside") }
  Keymap.createLayer(() => ({ mode: "base", enabled: !policy() && both() && !busy(), commands: [
    { bind: "1", title: "Allow both once", run: once },
    { bind: "up,down", title: "Change permission row", run: switchRow },
  ] }))
  return <Show when={!policy()} fallback={<box>
    <Show when={error()}><text fg={theme.text.feedback.error.base}>{error()}</text></Show>
    <props.PolicyInput request={req()} busy={busy()} onCancel={() => { setError(""); setPolicy(false) }}
      onConfirm={text => {
        if (!text.trim()) { setPolicy(false); return }
        const problem = policyError(text, false, req())
        if (problem) { setError(problem); return }
        setError(""); setPolicy(false); pick({ scope: "session", policy: text.trim() })
      }} />
  </box>}>
    <Show when={current() + ":" + Object.keys(opts()).join(",")} keyed>{(_row) =>
      <props.Question title="External patch permission" instance={props.request.id} options={opts()} escapeKey="reject" fullscreen
        header={<box>
          <text fg={theme.text.feedback.warning.base}>Proposed {operation()} outside workspace</text>
          <For each={["outside", "file"] as const}>{row => <Show when={rows()[row]}>
            <text fg={current() === row ? theme.text.base : theme.text.muted} onMouseUp={() => setFocus(row)}>
              {current() === row ? "› " : "  "}{row === "outside" ? "Outside access: " + props.request.metadata?.parentDir
                : operation() + ": " + props.request.metadata?.filepath} {describe(row)}
            </text>
          </Show>}</For>
          <Show when={both()}><text fg={theme.text.base} onMouseUp={once}>[1] Allow both once   ↑↓ row · ←→ option · Enter pick</text></Show>
          <Show when={error()}><text fg={theme.text.feedback.error.base}>{error()}</text></Show>
        </box>}
        body={<scrollbox flexGrow={1}><text fg={theme.text.base}>{String(props.request.metadata?.diff ?? "")}</text></scrollbox>}
        onSelect={key => {
          if (busy()) return
          if (key === "policy") setPolicy(true)
          else if (key === "once" || key === "always" || key === "reject") pick(key)
        }} />
    }</Show>
  </Show>
}
