/** @jsxImportSource @opentui/solid */
import { createMemo, createSignal, For, Index, Show, type JSX } from "solid-js"
import type { PermissionRequest } from "@opencode/client"
import type { PermissionReply } from "@opencode/schema/personalize/permission-controller"
import type { PatchDecision } from "@opencode/schema/personalize/permission-contract"
import { choices, policyError, readFacts } from "@opencode/schema/personalize/permission-policy"
import { Keymap } from "../context/keymap"
import { useTheme } from "../context/theme"
import type { SessionQuestion } from "../routes/session/permission"

type Row = "outside" | "file"
type Decision = Exclude<PermissionReply["decision"], "session_read">
type PatchReply = Omit<PermissionReply, "decision"> & { decision: Decision | "always_folder" | PatchDecision }
// Settlement events can remount the prompt before the HTTP response arrives.
const [sending, setSending] = createSignal<ReadonlySet<string>>(new Set())

export function PairedPatchQuestion(props: {
  request: PermissionRequest
  pending: () => readonly PermissionRequest[]
  send: (reply: PatchReply) => Promise<unknown>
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
  const lines = createMemo(() => String(props.request.metadata?.diff ?? "").split(/\r?\n/))
  const req = () => rows()[current()]!
  const both = () => !!(rows().outside && rows().file)
  const canRememberFolder = () => {
    const { outside, file } = rows()
    return !!file && (!outside || current() === "outside") &&
      file.metadata?.patchFolderApproval === true && choices(file).includes("always") &&
      (!outside || choices(outside).includes("always")) && !selected().file && !selected().outside
  }
  const opts = () => {
    const options: Record<string, string> = {}
    for (const key of choices(req())) {
      options[key] = key === "policy" ? (canRememberFolder() ? "Custom" : "Custom CRUD…")
        : key === "always" ? (current() === "outside" ? "Remember access only" : "Always file")
        : key === "reject" ? "Deny" : "Once"
      if (key === "once" && canRememberFolder()) options.always_folder = `Always ${operation()} in folder`
    }
    return options
  }
  const describe = (row: Row) => {
    const pick = selected()[row]
    return pick?.id === rows()[row]?.id && pick ? `✓ ${typeof pick.decision === "object" ? pick.decision.policy : pick.decision}` : ""
  }

  async function send(request: PermissionRequest, decision: PatchReply["decision"]) {
    if (busy()) return
    const t = token()
    setSending(old => new Set([...old, t]))
    try {
      setError("")
      await props.send({ sessionID: request.sessionID, requestID: request.id, decision })
    } catch (cause) {
      setSelected({})
      setError("Permission reply failed. Review the pending decisions.")
      props.report(cause)
    } finally {
      setSending(old => { const next = new Set(old); next.delete(t); return next })
    }
  }
  function sendPair(file: PatchDecision["file"], outside: PatchDecision["outside"]) {
    const pair = rows()
    if (pair.file && pair.outside)
      void send(pair.file, { scope: "patch", outsideID: pair.outside.id, outside, file })
  }
  function pick(decision: Decision) {
    if (busy()) return
    const row = current(), r = req()
    if (decision === "reject" || !both()) return void send(r, decision)
    const other = row === "outside" ? "file" : "outside"
    const next = { ...selected(), [row]: { id: r.id, decision } }
    setSelected(next)
    if (rows()[other] && next[other]?.id !== rows()[other]!.id) { setFocus(other); return }
    const file = next.file?.decision, outside = next.outside?.decision
    if (file && file !== "reject" && (outside === "once" || outside === "always")) sendPair(file, outside)
  }
  function once() {
    if (!both() || busy() || policy()) return
    sendPair("once", "once")
  }
  function rememberFolder() {
    if (!canRememberFolder() || busy() || policy()) return
    const { file, outside } = rows()
    if (!file) return
    if (outside) sendPair("always_folder", "always")
    else void send(file, "always_folder")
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
        header={<box flexDirection="column" flexShrink={0}>
          <text fg={theme.text.feedback.warning.base}>Proposed {operation()} outside workspace</text>
          <For each={["outside", "file"] as const}>{row => <Show when={rows()[row]}>
            <text flexShrink={0} wrapMode="char" fg={current() === row ? theme.text.base : theme.text.muted} onMouseUp={() => setFocus(row)}>
              {current() === row ? "› " : "  "}{row === "outside" ? "Outside access: " + props.request.metadata?.parentDir
                : operation() + ": " + props.request.metadata?.filepath}{describe(row) ? " " + describe(row) : ""}
            </text>
          </Show>}</For>
          <Show when={both()}><text fg={theme.text.base} onMouseUp={once}>[1] Allow both once   ↑↓ row · ←→ option · Enter pick</text></Show>
          <Show when={error()}><text fg={theme.text.feedback.error.base}>{error()}</text></Show>
        </box>}
        body={<box flexGrow={1} flexShrink={1} minHeight={0} overflow="hidden">
          <scrollbox flexGrow={1} flexShrink={1} minHeight={0} scrollX={false}>
            <Index each={lines()}>{line =>
              <text flexShrink={0} minHeight={1} wrapMode="char" fg={theme.text.base}>{line() || " "}</text>
            }</Index>
          </scrollbox>
        </box>}
        onSelect={key => {
          if (busy()) return
          if (key === "always_folder") rememberFolder()
          else if (key === "policy") setPolicy(true)
          else if (key === "once" || key === "always" || key === "reject") pick(key)
        }} />
    }</Show>
  </Show>
}
