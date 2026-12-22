/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import type { PermissionRequest, PermissionReplyInput as PermissionReply } from "@opencode/client"
import { withFacts } from "@opencode/schema/personalize/permission-policy"
import { ConfigProvider } from "../src/config"
import { ClientProvider } from "../src/context/client"
import { DataProvider, useData } from "../src/context/data"
import { Keymap } from "../src/context/keymap"
import { LocationProvider } from "../src/context/location"
import { TuiAppProvider } from "../src/context/runtime"
import { StorageProvider } from "../src/context/storage"
import { ThemeProvider } from "../src/context/theme"
import { ToastProvider } from "../src/ui/toast"
import { PermissionPrompt } from "../src/routes/session/permission"
import { RunPermissionBody } from "../src/mini/footer.permission"
import { RUN_THEME_FALLBACK } from "../src/mini/theme"
import { emptyThemeSource, tmpdir } from "./fixture/fixture"
import { createApi, createFetch, directory } from "./fixture/tui-client"
import { TestTuiContexts } from "./fixture/tui-environment"
import { createTuiResolvedConfig } from "./fixture/tui-runtime"

const request = (id = "per_render"): PermissionRequest => ({
  id, sessionID: "ses_render", action: "shell", resources: ["runner"],
  metadata: { filesystemEffects: "unknown", unknownCommand: "runner", unknownCwd: "C:/work", unknownShell: "powershell.exe" },
})
type Surface = "full" | "mini"

async function mount(surface: Surface, state: string, pair?: PermissionRequest[]) {
  const [current, replace] = createSignal(pair?.[0] ?? request())
  const sent: PermissionReply[] = []
  const pending: ReturnType<typeof Promise.withResolvers<void>>[] = []
  const send = (reply: PermissionReply) => {
    sent.push(reply)
    const wait = Promise.withResolvers<void>()
    pending.push(wait)
    return wait.promise
  }
  // Full TUI exercises the real Data/SDK adapter; only the network boundary is
  // controlled. Mini uses its production onReply boundary, not a fake controller.
  const network = createFetch(async (url, req) => {
    if (pair && url.pathname === `/api/session/${pair[0]!.sessionID}/permission`)
      return Response.json({ data: pair })
    const match = /^\/api\/session\/([^/]+)\/permission\/([^/]+)\/reply$/.exec(url.pathname)
    if (!match) return
    const body = await req.json() as Pick<PermissionReply, "decision" | "message">
    await send({ ...body, sessionID: match[1]!, requestID: match[2]! })
    return new Response(null, { status: 204 })
  })
  let hydrated: Promise<unknown> | undefined
  function Hydrate() {
    if (pair) hydrated = useData().session.permission.sync(pair[0]!.sessionID)
    return null
  }
  const app = await testRender(() => (
    <TestTuiContexts paths={{ state }}>
      <TuiAppProvider value={{ name: "test", version: "test", channel: "test" }}>
        <StorageProvider>
          <ConfigProvider config={createTuiResolvedConfig()}>
            <Keymap.Provider>
              <ToastProvider>
                <ClientProvider api={createApi(network.fetch)}>
                  <DataProvider directory={directory}>
                    <Hydrate />
                    <LocationProvider>
                      <ThemeProvider mode="dark" source={emptyThemeSource}>
                        {surface === "full" ? <PermissionPrompt request={current()} /> :
                          <RunPermissionBody request={current()} theme={RUN_THEME_FALLBACK.footer}
                            block={RUN_THEME_FALLBACK.block} onReply={send} />}
                      </ThemeProvider>
                    </LocationProvider>
                  </DataProvider>
                </ClientProvider>
              </ToastProvider>
            </Keymap.Provider>
          </ConfigProvider>
        </StorageProvider>
      </TuiAppProvider>
    </TestTuiContexts>
  ), { width: 112, height: 30, kittyKeyboard: true })
  await hydrated
  const frame = async () => { await app.renderOnce(); return app.captureCharFrame() }
  const buttonColor = (label: string) => {
    const span = app.captureSpans().lines.flatMap((line) => line.spans).find((span) => span.text.trim() === label)
    if (!span) throw new Error(`Button not visible: ${label}`)
    return span.bg.toInts()
  }
  const enter = async () => { app.mockInput.pressEnter(); await app.renderOnce() }
  const policy = async () => {
    app.mockInput.pressArrow("right") // Custom
    await enter()
    expect(await frame()).toContain("Unknown=1")
  }
  const type = async (text: string) => {
    await app.mockInput.typeText(text)
    await app.renderOnce()
  }
  return { app, sent, pending, replace, frame, buttonColor, enter, policy, type, close() {
    app.renderer.currentFocusedRenderable?.blur()
    app.renderer.currentFocusedEditor?.blur()
    app.renderer.destroy()
  } }
}

test("full: multiline external patch keeps the heading, both decisions and controls outside the diff", async () => {
  await using state = await tmpdir()
  const parentDir = "D:\\fixture\\outside\\project\\library\\utilities\\package"
  const filepath = parentDir + "\\__init__.py"
  const patch = [`Index: ${filepath}`, "=".repeat(67), `--- ${filepath}`, `+++ ${filepath}`, "@@ -0,0 +1,16 @@",
    ...Array.from({ length: 16 }, (_, i) => `+item_${i + 1} = ${i + 1}`)]
  const metadata = { patchPair: "multiline", patchFolderApproval: true, parentDir, filepath, diff: patch.join("\n"),
    "opencode.permission.v1": { paths: [filepath], directories: [parentDir], operations: ["create"] } }
  const base = { sessionID: "ses_preview", metadata }
  const view = await mount("full", state.path, [
    { ...base, id: "per_dir", action: "external_directory", resources: [parentDir+"/*"], save: [parentDir+"/*"] },
    { ...base, id: "per_file", action: "edit", resources: [filepath], save: [filepath] },
  ])
  try {
    const check = async (marker: string) => {
      const screen = await view.frame()
      const rows = screen.split("\n")
      const positions = ["Proposed create outside workspace", "Outside access:", "create: ", "[1] Allow both once", marker, "Deny"]
        .map(label => rows.findIndex(row => row.includes(label)))
      expect(positions.every((y, i) => y >= 0 && (!i || y > positions[i - 1]!)), screen).toBe(true)
      for (const [y, row] of rows.entries()) {
        if (/Index:|={10}|--- |\+\+\+ |@@ |\+item_/.test(row))
          expect(y > positions[3]! && y < positions[5]!, screen).toBe(true)
      }
      return positions[4]!
    }
    const y = await check("Index:")
    expect(await view.frame()).toContain("Always create in folder")
    for (let i = 0; i < 24; i++) await view.app.mockMouse.scroll(10, y, "down")
    await check("+item_16 = 16")
    view.app.resize(72, 24)
    await view.frame()
    view.app.mockInput.pressArrow("down")
    const narrow = await check("Index:")
    for (let i = 0; i < 32; i++) await view.app.mockMouse.scroll(10, narrow, "down")
    await check("+item_16 = 16")
    view.app.resize(112, 30)
    await view.frame()
    view.app.mockInput.pressArrow("up")
    await check("Index:")
    expect(view.sent).toEqual([])
  } finally { view.close() }
})

for (const mode of ["both", "access-remembered", "required"] as const) {
  test(`full: folder Always for a paired create (${mode})`, async () => {
    await using state = await tmpdir()
    const parentDir = "D:\\fixture\\package\\tests"
    const filepath = parentDir + "\\core.rs"
    const metadata = { patchPair: `folder-${mode}`, patchFolderApproval: true, filepath, parentDir, diff: "+fn example() {}",
      "opencode.permission.v1": { paths: [filepath], directories: [parentDir], operations: ["create"] } }
    const sessionID = "ses_folder"
    const outside = { sessionID, metadata, id: "per_dir", action: "external_directory", resources: [parentDir+"/*"], save: [parentDir+"/*"] }
    const file = { sessionID, metadata: { ...metadata, required: mode === "required" }, id: "per_file",
      action: "edit", resources: [filepath], save: [filepath] }
    const view = await mount("full", state.path, mode === "access-remembered" ? [file] : [outside, file])
    try {
      const screen = await view.frame()
      if (mode === "required") {
        expect(screen).not.toContain("Always create in folder")
        expect(view.sent).toEqual([])
        return
      }
      expect(screen).toContain("Always create in folder")
      view.app.mockInput.pressArrow("right")
      await view.frame()
      expect(view.sent).toEqual([])
      await view.enter()
      expect(view.sent.map(r => [r.requestID, r.decision])).toEqual([["per_file", mode === "both"
        ? { scope: "patch", outsideID: "per_dir", outside: "always", file: "always_folder" } : "always_folder"]])
      view.pending[0]!.resolve()
      await view.frame()
      expect(view.sent).toHaveLength(1)
    } finally {
      for (const p of view.pending) p.resolve()
      await view.frame()
      view.close()
    }
  })
}

for (const mode of ["shortcut", "mixed", "cancel", "custom", "file-only"] as const) {
  test(`full: external patch ${mode} uses independent real reply IDs`, async () => {
    await using state = await tmpdir()
    const file = "/outside/note.txt"
    const base = { metadata: { patchPair: "pair-render", filepath: file, parentDir: "/outside", diff: "+hello",
      "opencode.permission.v1": { paths: [file], directories: ["/outside"], operations: ["create"] } } }
    const outside = { ...base, sessionID: "ses_pair", id: "per_outside", action: "external_directory", resources: ["/outside/*"], save: ["/outside/*"] }
    const edit = { ...base, sessionID: "ses_pair", id: "per_edit", action: "edit", resources: [file], save: [file] }
    const view = await mount("full", state.path, mode === "file-only" ? [edit] : [outside, edit])
    try {
      const screen = await view.frame()
      expect(screen).toContain("+hello")
      if (mode === "file-only") {
        expect(screen).not.toContain("Allow both once")
        expect(screen).toContain("Custom CRUD")
        await view.enter()
        expect(view.sent.map(r => [r.requestID, r.decision])).toEqual([["per_edit", "once"]])
        return
      }
      expect(screen).toContain("[1] Allow both once")
      if (mode === "shortcut") {
        view.app.mockInput.pressKey("1")
        await view.frame()
      } else {
        view.app.mockInput.pressArrow("right")
        await view.enter()
        expect(view.sent).toEqual([])
        expect(await view.frame()).toContain("Custom CRUD")
        if (mode === "cancel") {
          view.app.mockInput.pressEscape()
          await view.frame()
          expect(view.sent.map(r => r.decision)).toEqual(["reject"])
          return
        }
        if (mode === "custom") {
          view.app.mockInput.pressArrow("right")
          await view.enter()
          expect(await view.frame()).toContain("Session CRUD policy")
          await view.type("C=S")
        }
        await view.enter()
      }
      expect(view.sent.map(r => [r.requestID, r.decision])).toEqual([["per_edit", {
        scope: "patch", outsideID: "per_outside", outside: mode === "shortcut" ? "once" : "always",
        file: mode === "custom" ? { scope: "session", policy: "C=S" } : "once",
      }]])
      view.pending[0]!.resolve()
      await view.frame()
      expect(view.sent).toHaveLength(1)
    } finally {
      for (const p of view.pending) p.resolve()
      await view.frame(); view.close()
    }
  })
}

for (const surface of ["full", "mini"] as const) {
  test(`${surface}: click Custom, leave blanks unchanged, or fill just Whole=`, async () => {
    await using state = await tmpdir()
    const view = await mount(surface, state.path)
    const clickText = async (text: string, offset: number) => {
      const rows = (await view.frame()).split("\n")
      const y = rows.findIndex((row) => row.includes(text))
      expect(y).toBeGreaterThanOrEqual(0)
      await view.app.mockMouse.click(rows[y]!.indexOf(text) + offset, y)
      await view.frame()
    }
    try {
      const initial = "Unknown= Whole="
      await clickText("Custom", 2)
      expect(await view.frame()).toContain(initial)
      expect(view.app.renderer.currentFocusedEditor?.plainText).toBe(initial)
      expect(view.app.renderer.currentFocusedEditor?.cursorOffset).toBe("Unknown=".length)
      await view.enter()
      expect(view.sent).toEqual([])
      expect(await view.frame()).toContain("=Deny")
      await clickText("Custom", 2)
      await clickText(initial, initial.length)
      await view.type("EAS")
      expect(view.app.renderer.currentFocusedEditor?.plainText).toBe("Unknown= Whole=EAS")
      await view.enter()
      await view.app.waitFor(() => view.sent.length === 1)
      expect(view.sent[0]!.decision).toEqual({ scope: "session", policy: "Whole=SEA" })
      view.pending[0]!.resolve()
    } finally { view.close() }
  })

  test(`${surface}: arrows move the visible highlight; Enter sends the selected dotnet decision`, async () => {
    await using state = await tmpdir()
    const view = await mount(surface, state.path)
    const script = [
      "$env:DOTNET_SKIP_FIRST_TIME_EXPERIENCE='1'",
      "$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH='false'",
      "$env:DOTNET_GENERATE_ASPNET_CERTIFICATE='false'",
      "dotnet run --project tests\\Part48Scale --no-restore",
    ].join("\n")
    try {
      for (const [id, direction, label, decision] of [
        ["per_exact", "right", "Custom", { scope: "session", policy: "Unknown=S" }],
        ["per_all", "right", "Custom", { scope: "session", policy: "Unknown=All" }],
        ["per_whole", "right", "Custom", { scope: "session", policy: "Whole=SEA" }],
        ["per_deny", "left", "=Deny", "reject"],
      ] as const) {
        const shell = request(id)
        view.replace({ ...shell, resources: [script], metadata: { ...shell.metadata, unknownCommand: script } })
        const initial = await view.frame()
        expect(initial).toContain("Unknown command policy")
        expect(initial).toContain("Unknown effects may bypass filesystem denies.")
        expect(initial).not.toMatch(/CRUD|Allow \(SE/)
        expect(initial).toMatch(/=1\s+Custom\s+=Deny/)
        expect(initial).not.toMatch(/S=Session & Exact|\s=S\s/)
        expect(initial).not.toContain("Whole=SEA")
        expect(initial).toContain("dotnet run --project tests\\Part48Scale --no-restore")
        expect(initial).toContain("3 environment settings")
        expect(initial).not.toContain("DOTNET_SKIP_FIRST_TIME_EXPERIENCE")
        view.app.mockInput.pressKey("v")
        const expanded = await view.frame()
        expect(expanded).toContain(script.split("\n")[0]!)
        expect(expanded).toContain(script.split("\n").at(-1)!)
        view.app.mockInput.pressKey("v")
        expect(await view.frame()).not.toContain("DOTNET_SKIP_FIRST_TIME_EXPERIENCE")
        const focused = view.buttonColor("=1")
        expect(view.buttonColor(label)).not.toEqual(focused)
        const before = view.sent.length
        view.app.mockInput.pressArrow(direction)
        await view.frame()
        expect(view.buttonColor(label)).toEqual(focused)
        expect(view.buttonColor("=1")).not.toEqual(focused)
        expect(view.sent.length).toBe(before)
        await view.enter()
        if (id === "per_exact" || id === "per_all") {
          await view.type(id === "per_all" ? "All" : "S")
          await view.enter()
        } else if (id === "per_whole") {
          view.app.mockInput.pressArrow("left")
          view.app.mockInput.pressArrow("right")
          view.app.mockInput.pressArrow("left")
          await view.frame()
          expect(view.app.renderer.currentFocusedEditor?.plainText).toBe("Unknown= Whole=SEA")
          expect(view.sent.length).toBe(before)
          await view.enter()
        }
        await view.app.waitFor(() => view.sent.length === before + 1)
        expect(view.sent[before]).toMatchObject({ requestID: id, decision })
        view.pending[before]!.resolve()
        await view.frame()
      }
    } finally { view.close() }
  })

  test(`${surface}: v11 left/right opens CRUD first and accepts CRUD on shell prompts`, async () => {
    await using state = await tmpdir()
    const view = await mount(surface, state.path)
    try {
      const encoded = withFacts({ ...request("per_crud"), action: "read", metadata: {}, resources: ["C:/work/file"] }, {
        operations: ["read"], paths: ["C:/work/file"], directories: ["C:/work"],
      })
      view.replace({ ...encoded, metadata: JSON.parse(JSON.stringify(encoded.metadata)) })
      expect(await view.frame()).toMatch(/=1\s+Custom\s+only read recursive\s+=Deny/)
      view.app.mockInput.pressArrow("right")
      view.app.mockInput.pressArrow("left")
      view.app.mockInput.pressArrow("right")
      await view.enter()
      expect(await view.frame()).toContain("Session CRUD policy")
      await view.type("RU=S* CD=D*")
      await view.enter()
      await view.app.waitFor(() => view.sent.length === 1)
      expect(view.sent[0]!.decision).toEqual({ scope: "session", policy: "RU=S* CD=D*" })
      view.pending[0]!.resolve()
      await view.frame()
      const dotnet = "$env:DOTNET_SKIP_FIRST_TIME_EXPERIENCE='1'\ndotnet run --project tests\\WindowsProcessEvidence"
      const shell = request("per_shell_crud")
      view.replace({ ...shell, resources: [dotnet], metadata: { ...shell.metadata, unknownCommand: dotnet } })
      await view.frame()
      await view.policy()
      const policyFrame = await view.frame()
      expect(policyFrame).toContain("C:/work")
      expect(policyFrame).toContain("Unknown=S")
      expect(policyFrame).not.toMatch(/CRUD|RU=S\*|Unknown=SE/)
      view.app.mockInput.pressKey("a", { super: true }) // replace the command template with a directory rule
      await view.type("RU=S* CD=D*")
      await view.enter()
      await view.app.waitFor(() => view.sent.length === 2)
      expect(view.sent[1]!.decision).toEqual({ scope: "session", policy: "RU=S* CD=D*" })
      view.pending[1]!.resolve()
    } finally { view.close() }
  })

  test(`${surface}: classified file writes open CRUD without command approvals`, async () => {
    await using state = await tmpdir()
    const view = await mount(surface, state.path)
    try {
      for (const [operation, rule] of [["create", "C=S*"], ["update", "U=S*"]] as const) {
        const encoded = withFacts({ ...request(`per_${operation}`), action: "edit", metadata: {}, resources: ["C:/work/file"] }, {
          operations: [operation], paths: ["C:/work/file"], directories: ["C:/work"],
        })
        view.replace({ ...encoded, metadata: JSON.parse(JSON.stringify(encoded.metadata)) })
        const initial = await view.frame()
        expect(initial).toMatch(/=1\s+Custom\s+=Deny/)
        expect(initial).not.toMatch(/Unknown=|Unknown command policy|Whole=SEA/)
        view.app.mockInput.pressArrow("right")
        await view.enter()
        const editor = await view.frame()
        expect(editor).toContain("Session CRUD policy")
        expect(editor).not.toMatch(/Unknown=|Whole=SEA/)
        const before = view.sent.length
        await view.type(rule)
        await view.enter()
        await view.app.waitFor(() => view.sent.length === before + 1)
        expect(view.sent[before]!.decision).toEqual({ scope: "session", policy: rule })
        view.pending[before]!.resolve()
        await view.frame()
      }
    } finally { view.close() }
  })

  test(`${surface}: rendered policy failure stays open and retries only on explicit input`, async () => {
    await using state = await tmpdir()
    const view = await mount(surface, state.path)
    try {
      const initial = await view.frame()
      for (const label of ["=1", "Custom", "=Deny", "Unknown command policy"]) expect(initial).toContain(label)
      expect(initial).not.toContain("CRUD")
      expect(initial).not.toContain("Always allow")
      await view.policy()
      expect(await view.frame()).toContain("Unknown effects may bypass filesystem denies.")
      await view.type("S")
      const field = view.app.renderer.currentFocusedEditor!
      view.app.mockInput.pressArrow("left")
      expect(field.cursorOffset).toBe("Unknown=".length)
      view.app.mockInput.pressArrow("right")
      expect(field.plainText).toBe("Unknown=S Whole=")
      await view.enter()
      await view.app.waitFor(() => view.sent.length === 1)
      expect(view.sent[0]).toMatchObject({ requestID: "per_render", decision: { scope: "session", policy: "Unknown=S" } })
      await view.enter()
      expect(view.sent.length).toBe(1)
      view.pending[0]!.reject(new Error("settlement refused"))
      await view.app.waitFor(async () => (await view.frame()).includes("settlement refused"))
      expect(await view.frame()).toContain("Unknown command policy")
      expect(await view.frame()).toContain("Unknown=S")
      expect(view.sent.length).toBe(1)
      await view.enter()
      await view.app.waitFor(() => view.sent.length === 2)
      expect(view.sent[1]).toEqual(view.sent[0])
      view.pending[1]!.resolve()
      await view.app.waitFor(async () => (await view.frame()).includes("=Deny"))
      expect(view.sent.length).toBe(2)
    } finally { view.close() }
  })

  test(`${surface}: request replacement clears the editor and ignores late failure without resubmission`, async () => {
    await using state = await tmpdir()
    const view = await mount(surface, state.path)
    try {
      await view.frame()
      await view.policy()
      await view.type("1")
      await view.enter()
      await view.app.waitFor(() => view.sent.length === 1)
      view.replace(request("per_renewed"))
      expect(await view.frame()).toContain("=Deny")
      expect(await view.frame()).not.toContain("Unknown=1")
      view.pending[0]!.reject(new Error("stale settlement refused"))
      await view.frame()
      await view.frame()
      expect(await view.frame()).not.toContain("stale settlement refused")
      expect(view.sent.length).toBe(1)
      await view.enter()
      await view.app.waitFor(() => view.sent.length === 2)
      expect(view.sent[1]).toMatchObject({ requestID: "per_renewed", decision: "once" })
      view.pending[1]!.resolve()
      await view.frame()
      await view.enter()
      expect(view.sent.length).toBe(2) // transport success is not a new approval
    } finally { view.close() }
  })

  test(`${surface}: wildcard policy is rejected locally and escape returns without approving`, async () => {
    await using state = await tmpdir()
    const view = await mount(surface, state.path)
    try {
      await view.frame()
      await view.policy()
      await view.type("S*")
      await view.enter()
      expect(view.sent).toEqual([])
      expect(await view.frame()).toContain("Unknown command policy")
      view.app.mockInput.pressEscape()
      expect(await view.frame()).toContain("=Deny")
      expect(view.sent).toEqual([])
      view.app.mockInput.pressEscape()
      await view.app.waitFor(() => view.sent.length === 1)
      expect(view.sent[0]!.decision).toBe("reject")
      view.pending[0]!.resolve()
    } finally { view.close() }
  })
}
