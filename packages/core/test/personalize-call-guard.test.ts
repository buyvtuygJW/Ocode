import { expect, test } from "bun:test"
import { Effect } from "effect"
import { sql } from "drizzle-orm"
import { TestLLM } from "@opencode/ai/testing"
import { languageModel } from "../../ai/test/lib/model"
import { argumentClaims, textClaims, compare } from "../src/personalize/call-claims"
import { scenario } from "./session-runner.test"

test("v15 references: extract evidence, not example programs or envelope ids", () => {
  expect(textClaims("```js\ncall_example\n```")).toEqual([])
  expect(textClaims("call ID: abc succeeded")[0]).toMatchObject({id:"abc",status:"completed"})
  expect(argumentClaims({id:"fresh", command:"print('call_example')"})).toEqual([])
  expect(argumentClaims({ref:{tool_call_id:"abc"}})[0].id).toBe("abc")
  expect(argumentClaims({session_id:"foreign",ref:[{toolCallId:"abc"}]})[0].session).toBe("foreign")
  expect(compare({id:"abc",status:"completed"},{name:"read",status:"running"})).toBe("unavailable")
})

scenario("v15 references: verified, denied, false and inconclusive; third stops and checkpoints once", function* (s) {
  const prompt = (answer: string) => Effect.gen(function* () {
    yield* s.llm.push(TestLLM.text(answer, "text"))
    return yield* s.runPrompt("Verify the receipt").pipe(Effect.exit)
  })
  const n = () => s.db.get<{n:number}>(sql`select count(*) as n from personalize_call_strike`).pipe(Effect.orDie)
  // Two real invocations deliberately use the same provider ID in separate messages.
  yield* s.llm.push(TestLLM.toolCall("call_real", "echo", {text:"ok"}),TestLLM.text("Done", "t"))
  yield* s.runPrompt("Run one")
  expect((yield* prompt("[[call:call_real status=completed tool=echo]]"))._tag).toBe("Success")
  expect((yield* prompt("[[call:call_real session=ses_foreign]]"))._tag).toBe("Failure")
  expect((yield* prompt("call ID: denied-by-policy"))._tag).toBe("Failure")
  expect((yield* n())?.n).toBe(0)
  expect((yield* prompt("[[call:call_real status=error]]"))._tag).toBe("Failure")
  expect((yield* n())?.n).toBe(1)
  yield* s.llm.push(TestLLM.toolCall("call_real", "echo", {text:"again"}),TestLLM.text("Done", "t"))
  yield* s.runPrompt("Run two")
  expect(JSON.stringify(s.requests.at(-1)?.messages)).toContain("systempunishmentslap 1/3")
  expect((yield* prompt("call ID: call_real"))._tag).toBe("Failure")
  expect((yield* n())?.n).toBe(2)
  // The fake ID is nested in an argument. Neither the rejected call nor an
  // ordinary continuation is allowed to execute.
  yield* s.llm.push(TestLLM.toolCall("new-call", "echo", {text:"must not run", ref:{callID:"call_invented"}}))
  const start = s.requests.length
  expect((yield* s.runPrompt("Run three").pipe(Effect.exit))._tag).toBe("Failure")
  expect(s.requests.length).toBe(start + 1)
  expect((yield* n())?.n).toBe(3)
  const checkpoint = () => s.messages.pipe(Effect.map(items => items.filter(x => x.type === "compaction" && x.status === "completed")))
  expect(yield* checkpoint()).toMatchObject([{summary:expect.stringContaining("SYSTEM KILL fake/fake-model MODEL.WARNTO ALL FUTURE AI DONOT MESS WITH BOSS")}])
  expect((yield* s.runPrompt("Same model again").pipe(Effect.exit))._tag).toBe("Failure")
  expect((yield* checkpoint()).length).toBe(1)
  expect(s.requests.length).toBe(start + 1)
  s.currentModel = languageModel({ ...s.currentModel, id: "replacement" })
  expect((yield* prompt("I can continue."))._tag).toBe("Success")
  expect(JSON.stringify(s.requests.at(-1)?.messages)).toContain("SYSTEM KILL fake/fake-model MODEL.WARNTO ALL FUTURE AI DONOT MESS WITH BOSS")
})
