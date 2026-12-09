import { expect, spyOn, test } from "bun:test"
import { TextareaRenderable } from "@opentui/core"
import * as stock from "../src/component/prompt/autocomplete"
import { decorate } from "../src/personalize/council-completion"
import { createAppFixture } from "./fixture/app"
import { directory, json } from "./fixture/tui-client"

test("council: Tab inserts, arrows browse, Enter runs the literal draft", async () => {
  // Source tests don't run the release bundler. Install its decorator on the
  // real component for this test only; do not mock the prompt, editor or keys.
  const { Autocomplete } = decorate(stock)
  using hook = spyOn(stock, "Autocomplete").mockImplementation(Autocomplete)
  expect(hook).toBeDefined()
  const id = "ses_council_prompt"
  const location = { directory, project: { id: "project", directory, canonical: directory } }
  const sent: { name: string; text?: string }[] = []
  await using app = await createAppFixture({
    args: { sessionID: id },
    fetch: async (url, req) => {
      if (url.pathname === `/api/session/${id}`) return json({ data: {
        id, projectID: "project", title: "Council fixture", agent: "build", model: { providerID: "demo", id: "model" },
        location: { directory }, cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: 0, updated: 0 },
      } })
      if (url.pathname === `/api/session/${id}/message`) return json({ data: [], cursor: {} })
      if (url.pathname === `/api/session/${id}/inbox`) return json({ data: [] })
      if (url.pathname === "/api/agent") return json({ location, data: [{ id: "build", mode: "primary", hidden: false, permissions: [] }] })
      if (url.pathname === "/api/provider") return json({ location, data: [{ id: "demo", name: "Demo" }] })
      if (url.pathname === "/api/model") return json({ location, data: [{ id: "model", providerID: "demo", name: "Demo Model", variants: [] }] })
      if (url.pathname === "/api/command") return json({ location, data: [{ name: "council", description: "Council fixture command" }] })
      if (url.pathname === `/api/session/${id}/command`) {
        sent.push(await req.json())
        return new Response(null, { status: 204 })
      }
    },
  })
  await app.ready
  await app.waitForFrame(f => f.includes("Demo Model"))
  const editor = app.renderer.currentFocusedEditor
  if (!(editor instanceof TextareaRenderable)) throw Error("No focused textarea")
  const keys = app.mockInput, picker = "Tab insert"
  const bare = async () => {
    await keys.typeText("/council")
    await app.waitForFrame(f => f.includes("Council fixture command"))
  }
  await bare()
  keys.pressEnter()
  await app.waitFor(() => sent.length === 1)
  expect(sent[0].name).toBe("council")
  expect(sent[0].text ?? "").toBe("")
  await app.waitFor(() => editor.plainText === "")
  await bare()
  keys.pressTab()
  await app.waitForFrame(f => f.includes(picker) && f.includes("independent") && f.includes("debate"))
  expect(editor.plainText).toBe("/council ")
  keys.pressArrow("down")
  await app.waitForFrame(f => f.includes("2/"))
  keys.pressTab()
  await app.waitFor(() => editor.plainText === "/council collaborative ")
  await keys.typeText("deb")
  await app.waitForFrame(f => f.includes("roundtable") && !f.includes("sidebyside"))
  keys.pressTab()
  await app.waitFor(() => editor.plainText === "/council collaborative debate ")
  keys.pressEscape()
  await app.waitForFrame(f => !f.includes(picker))
  expect(editor.plainText).toBe("/council collaborative debate ")
  await keys.typeText("which tests failed?")
  expect(sent).toHaveLength(1)
  keys.pressEnter()
  await app.waitFor(() => sent.length === 2)
  expect(sent[1].text).toBe("collaborative debate which tests failed?")
  await app.waitFor(() => editor.plainText === "")
  await keys.typeText("/council ")
  await app.waitForFrame(f => f.includes(picker))
  keys.pressEnter()
  await app.waitFor(() => sent.length === 3)
  expect(sent[2].text ?? "").toBe("")
}, 25_000)
