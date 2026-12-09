/** @jsxImportSource @opentui/solid */
import type { ColorInput, ScrollBoxRenderable } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { createMemo, createSignal, Show, type JSX } from "solid-js"
import type { RequestLike } from "@opencode/schema/personalize/permission-policy"

function preview(request: RequestLike) {
  const command = request.metadata?.unknownCommand
  const shell = request.metadata?.unknownShell
  if (request.action !== "shell" || typeof command !== "string" || typeof shell !== "string" ||
    !/(?:^|[\\/])(?:powershell|pwsh)(?:\.exe)?$/i.test(shell)) return
  const lines = command.split(/\r?\n/)
  // Fold only complete literal assignments. Never remove a pipeline, expansion,
  // second statement or redirection on the strength of an "$env:" prefix.
  const literal = /^[ \t]*\$env:[a-z_][a-z0-9_]*[ \t]*=[ \t]*(?:'[a-z0-9 ._/-]*'|"[a-z0-9 ._/-]*"|\d+)[ \t]*$/i
  const count = lines.findIndex((line) => !literal.test(line))
  if (count < 1) return
  const body = lines.slice(count).join("\n")
  if (body.trim()) return { command, body, count }
}

export function CommandPreview(props: { request: RequestLike; fg: ColorInput; muted: ColorInput; children: JSX.Element }) {
  const summary = createMemo(() => preview(props.request))
  return <Show when={summary()} keyed fallback={props.children}>{(item) => {
    const [expanded, setExpanded] = createSignal(false)
    let scroll: ScrollBoxRenderable | undefined
    const toggle = () => {
      setExpanded((value) => !value)
      scroll?.scrollTo(0)
    }
    useKeyboard((event) => {
      if (event.ctrl || event.meta || event.shift) return
      if (event.name === "v") toggle()
      else if (event.name === "pageup" || event.name === "pagedown")
        scroll?.scrollBy(event.name === "pageup" ? -1 : 1, "viewport")
      else return
      event.preventDefault()
    })
    return <box flexDirection="column" flexGrow={1} minHeight={0} paddingLeft={1}>
      <scrollbox ref={(value) => { scroll = value }} flexGrow={1} minHeight={0}>
        <text fg={props.fg} wrapMode="word">{expanded() ? item.command : item.body}</text>
      </scrollbox>
      <text fg={props.muted} flexShrink={0} onMouseUp={toggle}>
        {`${item.count} environment ${item.count === 1 ? "setting" : "settings"} · v: ${expanded() ? "command preview" : "full script"}`}
      </text>
    </box>
  }}</Show>
}
