import { and, asc, desc, eq, gt, lt, sql } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database.js"
import { SessionHistory } from "../session/history.js"
import type { SessionMessage } from "../session/message.js"
import type { SessionSchema } from "../session/schema.js"
import { SessionMessageTable as row } from "../session/sql.js"

// Only project ordinary requests. Native windows, summary writers and the
// threshold estimator retain their own history semantics.
export const ordinaryHistory = Effect.fn("SessionRunner.ordinaryHistory")(function* (
  db: Database.Interface["db"], sessionID: SessionSchema.ID, messages: readonly SessionMessage.Info[],
) {
  const checkpoint = messages[0]
  if (checkpoint?.type !== "compaction" || checkpoint.status !== "completed" ||
      SessionHistory.isNativeCompaction(checkpoint)) return messages
  const { recent: _recent, ...metadata } = checkpoint.metadata ?? {}
  // Use session sequence, not keepID: the anchor of a background summary can
  // be an answered turn, and a summary with zero retention has no anchor.
  const same = eq(row.session_id, sessionID)
  const boundary = db.select({ seq: row.seq }).from(row).where(and(same, eq(row.id, checkpoint.id)))
  const answered = db.select({ seq: row.seq }).from(row).where(and(
    same, eq(row.type, "assistant"), lt(row.seq, boundary),
    sql`json_extract(${row.data}, '$.finish') in ('stop', 'content-filter')`,
  )).orderBy(desc(row.seq)).limit(1)
  const rows = yield* db.select().from(row).where(and(
    same, eq(row.type, "user"), lt(row.seq, boundary), gt(row.seq, sql`coalesce((${answered}), -1)`),
  )).orderBy(asc(row.seq)).all().pipe(Effect.orDie)
  const pending = yield* SessionHistory.decodeMessageRows(db, rows)
  return [{ ...checkpoint, metadata }, ...pending, ...messages.slice(1)]
})
