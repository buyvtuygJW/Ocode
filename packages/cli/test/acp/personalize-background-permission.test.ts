import type { PromptResponse } from "@agentclientprotocol/sdk"
import { expect, test } from "bun:test"
import { Schema } from "effect"
import path from "node:path"
import { createAcpFixture, expectOk, initialize, newSession, toolCallStream } from "./subprocess"

// Our policy requires approval even for background launches. Test the actual
// ACP boundary, not the filenames, message IDs or timing of upstream's tests.
test("background shells require their own explicit approval and the session resumes", async () => {
  const windows = process.platform === "win32"
  const commands = {
    slow: windows ? "while (!(Test-Path release)) { Start-Sleep -Milliseconds 50 }; 'slow marker'"
      : "while [ ! -f release ]; do sleep 0.05; done; echo slow marker",
    fast: windows ? "& { 'fast marker' }" : "printf '%s\\n' 'fast marker'",
  }
  const decode = Schema.decodeUnknownSync(Schema.Struct({ messages: Schema.Array(Schema.Unknown) }))
  await using fixture = await createAcpFixture({
    respond(request) {
      const last = JSON.stringify(decode(request).messages.at(-1))
      for (const which of ["slow", "fast"] as const) {
        if (last?.includes("background-result") && last.includes(`${which} marker`)) return `${which} finished`
        if (last?.includes(`launch ${which}`))
          return toolCallStream(`call_${which}`, "shell", { command: commands[which], description: which, background: true })
      }
      return last?.includes("follow up") ? "still usable" : "launched"
    },
  })
  const acp = fixture.spawn()
  await initialize(acp)
  const { sessionId } = await newSession(acp, fixture.home)
  const prompt = (text: string) => acp.request<PromptResponse>("session/prompt", {
    sessionId, prompt: [{ type: "text", text }],
  }).then(expectOk)
  for (const which of ["slow", "fast"] as const) {
    const turn = prompt(`launch ${which}`)
    const ask = await acp.waitForMessage(m => m.method === "session/request_permission", `${which} approval`)
    expect(ask.params).toMatchObject({
      sessionId,
      toolCall: { rawInput: { command: commands[which] } },
      options: expect.arrayContaining([expect.objectContaining({ optionId: "once", kind: "allow_once" })]),
    })
    if (typeof ask.id !== "number") throw Error("Missing approval request ID")
    await acp.respond(ask.id, { outcome: { outcome: "selected", optionId: "once" } })
    expect((await turn).stopReason).toBe("end_turn")
    if (which === "slow") await Bun.write(path.join(fixture.home, "release"), "")
    await acp.waitForMessage(m => m.method === "session/update" &&
      JSON.stringify(m.params).includes(`${which} finished`), `${which} reaction`)
  }
  expect((await prompt("follow up")).stopReason).toBe("end_turn")
  await acp.waitForMessage(m => m.method === "session/update" && JSON.stringify(m.params).includes("still usable"), "follow-up")
}, 60_000)
