/** @jsxImportSource @opentui/solid */
import { useTerminalDimensions } from "@opentui/solid"
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import type { AutocompleteRef } from "../component/prompt/autocomplete"
import { useData } from "../context/data"
import { Keymap } from "../context/keymap"
import { useLocation } from "../context/location"
import { useTheme } from "../context/theme"
import { createFooterMenuState } from "../mini/footer.menu"
import { deleteCells } from "../prompt/content"
import { councilChoices } from "./council-choices"

// Keep upstream in charge of completing the command name, references and /cd.
// The optional R module owns only the inline /council argument menu.
export function decorate(stock: typeof import("../component/prompt/autocomplete")) {
  const Stock = stock.Autocomplete
  return { Autocomplete(props: Parameters<typeof Stock>[0]) {
    const data = useData(), location = useLocation(), keys = Keymap.use(), theme = useTheme()
    const size = useTerminalDimensions()
    const [atEnd, setAtEnd] = createSignal(false)
    const [dismissed, dismiss] = createSignal<string>()
    const available = () => data.location.command.list(location.current)?.some(cmd => cmd.name === "council") === true
    const choice = createMemo(() => {
      if (!atEnd() || dismissed() === props.value) return
      const result = councilChoices(props.value)
      if (result && available()) return result
    })
    const [tick, layout] = createSignal(0)
    const pos = createMemo(() => {
      if (!choice()) return { top: 0, left: 0, width: 0, limit: 1 }
      size(); tick()
      const a = props.anchor()
      return { top: a.y - (a.parent?.y ?? 0), left: a.x - (a.parent?.x ?? 0), width: a.width, limit: Math.max(1, Math.min(9, a.y - 1)) }
    })
    const menu = createFooterMenuState({ count: () => choice()?.options.length ?? 0, limit: () => pos().limit })
    createEffect(() => { choice(); menu.reset() })
    const visible = createMemo(() => !!choice())
    createEffect(() => {
      if (!visible()) return
      const pop = keys.mode.push("autocomplete")
      const timer = setInterval(() => layout(n => n + 1), 100)
      onCleanup(() => { clearInterval(timer); pop() })
    })
    const close = () => dismiss(props.value)
    function select(index = menu.selected()) {
      const result = choice(), option = result?.options[index], input = props.input()
      if (!result || !option || input.plainText !== props.value || input.getTextRange(0, input.cursorOffset) !== props.value) {
        close()
        return
      }
      // Matching fragments are ASCII; do not rebuild the rest of the draft or its extmarks.
      deleteCells(input, input.cursorOffset - result.query.length, input.cursorOffset)
      input.insertText(option.insert)
    }
    Keymap.createLayer(() => ({
      mode: "autocomplete", target: props.input, enabled: visible,
      commands: [
        { id: "prompt.autocomplete.prev", run: () => menu.move(-1) },
        { id: "prompt.autocomplete.next", run: () => menu.move(1) },
        { id: "prompt.autocomplete.hide", run: close },
        { id: "prompt.clear", run: close },
        { id: "prompt.autocomplete.complete", run: () => select() },
        { id: "prompt.autocomplete.select", run: () => { close(); keys.dispatch("prompt.submit") } },
      ],
    }))
    // At the exact command name Tab still belongs to stock (it adds the space).
    // Enter submits the literal draft, not the highlighted command or first mode.
    Keymap.createLayer(() => ({
      mode: "autocomplete", priority: 2, target: props.input,
      enabled: () => props.value === "/council" && atEnd() && available(),
      commands: [{ id: "prompt.autocomplete.select", run: () => {
        keys.dispatch("prompt.autocomplete.hide")
        keys.dispatch("prompt.submit")
      } }],
    }))
    function attach(ref: AutocompleteRef) {
      props.ref({
        get visible() { return visible() ? "command" : ref.visible },
        onInput(value) {
          ref.onInput(value)
          dismiss(undefined)
          const input = props.input()
          setAtEnd(input.getTextRange(0, input.cursorOffset) === value)
        },
        completeQueueableCommand: () => !visible() && ref.completeQueueableCommand(),
      })
    }
    return <>
      <Stock {...props} ref={attach} />
      <Show when={choice()}>{result =>
        <box position="absolute" top={pos().top - menu.rows() - 1} left={pos().left} width={pos().width}
          zIndex={101} backgroundColor={theme.background.raised.high} paddingLeft={1}>
          <text fg={theme.text.muted} wrapMode="none">Council · ↑↓ browse · Tab insert · Enter run · Esc close · {menu.selected()+1}/{result().options.length}</text>
          <For each={result().options.slice(menu.offset(), menu.offset() + menu.rows())}>{(option, row) => {
            const index = () => menu.offset() + row(), active = () => menu.selected() === index()
            return <box backgroundColor={active() ? theme.background.action.primary.focused : undefined}
              onMouseMove={() => menu.reveal(index())} onMouseUp={() => select(index())}>
              <text fg={active() ? theme.text.action.primary.focused : theme.text.base} wrapMode="none">
                {option.label + "  " + option.detail}
              </text>
            </box>
          }}</For>
        </box>
      }</Show>
    </>
  } }
}
