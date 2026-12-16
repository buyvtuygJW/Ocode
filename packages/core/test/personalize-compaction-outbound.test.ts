import { expect } from "bun:test"
import { TestLLM } from "@opencode/ai/testing"
import { SessionCompaction } from "@opencode/core/session/compaction"
import { Deferred, Effect, Stream } from "effect"
import { scenario, sessionID } from "./session-runner.test"

for (const background of [false, true]) {
  const path = background ? "usePrecomputed" : "summarize"
  scenario(`${path} -> runStep.ordinaryHistory: first primary request after compaction`, function* (s) {
    const compaction = yield* SessionCompaction.Service
    yield* compaction.transform((editor) => editor.configure({ background, buffer: 100_000 }))
    const old = `RAW_ANSWER_${path}`
    const pending = `PENDING_USER_${path}`
    const summary = `## Objective\n- CHECKPOINT_${path}`
    const previous = `RETIRED_CHECKPOINT_${path}`
    yield* s.llm.push(TestLLM.text("Ancient answer", "ancient"), TestLLM.text(`## Objective\n- ${previous}`, "retired"))
    yield* s.runPrompt("Ancient raw prompt")
    yield* s.session.compact({ sessionID })
    yield* s.resume
    s.requests.length = 0
    const written = yield* Deferred.make<void>()
    const writer = Stream.fromIterable(TestLLM.text(summary, "summary")).pipe(
      Stream.ensuring(Deferred.succeed(written, undefined)),
    )
    yield* s.llm.push(TestLLM.textWithUsage(old, "old-answer", 101_000), writer)
    yield* s.runPrompt("Answered earlier")
    // If the held summary is discarded, a second writer will consume the ordinary
    // response and change the request count. Do not let a foreground fallback pass.
    if (background) yield* Deferred.await(written).pipe(Effect.timeout("5 seconds"))
    expect(s.requests.length).toBe(background ? 2 : 1)
    yield* s.llm.push(TestLLM.text("Answered now", "new-answer"))
    const user = yield* s.runPrompt(pending)
    expect(s.requests.length).toBe(3)
    const [, writerRequest, ordinary] = s.requests
    expect(JSON.stringify(writerRequest.messages)).toContain("## Objective")
    expect(JSON.stringify(writerRequest.messages).includes(pending)).toBe(!background)
    const wire = JSON.stringify(ordinary.messages)
    expect(wire).toContain(`CHECKPOINT_${path}`)
    expect(wire).not.toContain(previous)
    expect(wire).not.toContain(old)
    expect(wire).not.toContain("<recent-context>")
    expect(wire.split(pending).length - 1).toBe(1)
    expect(ordinary.messages.filter((m) => m.id === user.id)).toMatchObject([
      { role: "user", content: [{ type: "text", text: pending }] },
    ])
    yield* compaction.transform((editor) => editor.configure({ auto: false }))
    yield* s.llm.push(TestLLM.text("Follow-up answered", "followup"))
    const followup = yield* s.runPrompt("Legitimate later turn")
    expect(s.requests[3].messages.filter((m) => m.id === followup.id)).toMatchObject([
      { role: "user", content: [{ type: "text", text: "Legitimate later turn" }] },
    ])
    expect(JSON.stringify(s.requests[3].messages)).toContain("Answered now")
  })
}
