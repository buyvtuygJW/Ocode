import { createHash } from "node:crypto"
import { sql } from "drizzle-orm"
import { Effect } from "effect"
import { Bus } from "../bus.js"
import { Database } from "../database/database.js"
import { Permission } from "../permission.js"
import { SessionEvent } from "../session/event.js"
import { SessionHistory } from "../session/history.js"
import { SessionRecentText } from "../session/recent-text.js"
import { compare, killNotice, type Claim, type Receipt, type Verdict } from "./call-claims.js"
import type { make } from "../session/runner/step.js"

type Input = Pick<Parameters<Effect.Success<typeof make>["attempt"]>[0], "agent"|"sessionID"|"assistantMessageID"|"model">
export function openLedger(input: Input) { return Effect.gen(function* () {
  const { db } = yield* Database.Service
  const bus = yield* Bus.Service
  const permission = yield* Permission.Service
  const s = input.sessionID, p = input.model.ref.providerID, m = input.model.ref.id
  const key = sql`session_id=${s} and provider=${p} and model=${m}`
  yield* db.run(sql`create table if not exists personalize_call_strike(
    session_id text not null references session_v2(id) on delete cascade, provider text not null, model text not null,
    fingerprint text not null, primary key(session_id,provider,model,fingerprint))`).pipe(Effect.orDie)
  const count = db.get<{ n: number }>(sql`select count(*) as n from personalize_call_strike where ${key}`)
    .pipe(Effect.map(row => row?.n ?? 0), Effect.orDie)
  const notice = killNotice(p, m)
  const verify = Effect.fnUntraced(function* (c: Claim) {
    if (c.session !== undefined && c.session !== s) return "denied"
    if (!c.id || c.id.length > 256) return "unavailable"
    if (!(yield* permission.allows({ sessionID: s, agent: input.agent, action: "call_reference", resources: [c.id] })))
      return "denied"
    // Only fetch facts, never the input, output or error of another invocation.
    const rows = yield* db.all<Receipt>(sql`select json_extract(data,'$.name') as name,
      json_extract(data,'$.state.status') as status from session_part
      where session_id=${s} and type='tool' and call_id=${c.id} and message_id<>${input.assistantMessageID} limit 2`)
    if (rows.length === 1) return compare(c, rows[0])
    if (rows.length) return "unavailable"
    if (c.id.startsWith("sh_")) {
      const job = yield* db.get<{status:string}>(sql`select status from job where session_id=${s}
        and (id=${c.id} or json_extract(recovery,'$.shellID')=${c.id}) limit 1`)
      if (job) return compare(c, { name:"shell", status:job.status === "failed" ? "error" : job.status })
      const owner = yield* db.get(sql`select 1 from session_part where session_id=${s} and type='tool' and
        json_extract(data,'$.state.metadata.shellID')=${c.id} limit 1`)
      // The launch receipt proves identity only, not the command's eventual exit.
      if (owner) return c.status === undefined ? compare(c,{name:"shell",status:"running"}) : "unavailable"
    }
    // The assertion was about THIS transcript. Never probe foreign sessions to
    // distinguish an absent ID from an ID copied from another user's transcript.
    return "false"
  })
  const strike = Effect.fnUntraced(function* (claim: Claim) {
    const fingerprint = createHash("sha256").update(JSON.stringify([
      input.assistantMessageID, claim.id, claim.tool ?? "", claim.status ?? "",
    ])).digest("hex")
    // The limit and insertion share a SQLite write statement, including on replay.
    yield* db.run(sql`insert or ignore into personalize_call_strike
      select ${s},${p},${m},${fingerprint} where
      (select count(*) from personalize_call_strike where ${key}) < 3`).pipe(Effect.orDie)
    return yield* count
  })
  const checkpoint = Effect.fnUntraced(function* () {
    const marker = JSON.stringify([p,m])
    if (yield* db.get(sql`select 1 from session_message where session_id=${s} and type='compaction'
      and json_extract(data,'$.status')='completed' and json_extract(data,'$.metadata.callGuardKill')=${marker} limit 1`).pipe(Effect.orDie)) return
    const history = yield* SessionHistory.load(db, s, "latest").pipe(Effect.orDie)
    const previous = history.findLast(item => item.type === "compaction" && item.status === "completed")
    const tail: string[] = []
    let remaining = 7500
    for (let i=history.length-1; i>=0 && remaining>0; i--) {
      const item = history[i]
      if (item === previous) break
      if (item.id === input.assistantMessageID) continue
      const text = SessionRecentText.messageToText(item).slice(0, Math.min(1400, remaining))
      if (text) { tail.unshift(text); remaining -= text.length }
    }
    const summary = [notice, "systempunishmentslap 3/3. Select a different model to continue.",
      previous?.type === "compaction" && previous.status === "completed" ? previous.summary.slice(0, 4000) : "",
      "Recent recorded context (excerpts; full session history retained):", ...tail].filter(Boolean).join("\n\n")
    yield* bus.publish(SessionEvent.Compaction.Started, { sessionID: s, reason: "auto" })
    yield* bus.publish(SessionEvent.Compaction.Ended, { sessionID: s, reason: "auto", text: summary },
      { metadata: { callGuardKill: marker } })
  }, Effect.uninterruptible)
  const warn = (message: string) => bus.publish(SessionEvent.Synthetic, {sessionID:s, text:message})
  return { notice, count, strike, checkpoint, warn,
    verify: (c: Claim): Effect.Effect<Verdict> => verify(c).pipe(Effect.catch(() => Effect.succeed("unavailable" as const))) }
}) }
