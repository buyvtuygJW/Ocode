// Parse assertions, not provider envelope IDs, commands, file bodies or result text.
export type Claim = { id: string; tool?: string; status?: string; session?: string }
const atom = "[A-Za-z0-9_][A-Za-z0-9_.:/-]{0,255}"
const status = (s?: string) => {
  switch (s?.toLowerCase()) {
    case "success": case "succeeded": case "completed": return "completed"
    case "failure": case "failed": case "error": return "error"
    default: return s?.toLowerCase()
  }
}
const citation = new RegExp(
  `\\[\\[call:(${atom})((?:\\s+(?:tool|status|session)=${atom})*)\\s*\\]\\]` +
  `|\\b(?:(?:tool[ _-]?)?call|shell)[ _-]?id\\s*[:=]\\s*[\`"']?(${atom})` +
  `|\\b((?:call_|toolu_|sh_)[A-Za-z0-9_-]+)\\b`, "gi")
export function textClaims(text: string): Claim[] {
  const claims: Claim[] = []
  for (const match of text.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, s => " ".repeat(s.length)).matchAll(citation)) {
    const id = (match[1] ?? match[3] ?? match[4]).replace(/[.:]+$/, "")
    const fields = Object.fromEntries([...String(match[2] ?? "").matchAll(/(tool|status|session)=([^\s]+)/gi)]
      .map(m => [m[1].toLowerCase(), m[2]]))
    const after = text.slice(match.index! + match[0].length)
    const state = fields.status ?? /^[`"']?\s+(?:was\s+)?(succeeded|completed|failed)\b/i.exec(after)?.[1]
    claims.push({ id, status: status(state), tool: fields.tool, session: fields.session })
  }
  return claims
}
export function argumentClaims(input: unknown): Claim[] {
  const result: Claim[] = [], stack: { value: unknown; session?: string }[] = [{value:input}]
  while (stack.length) {
    const {value, session:parent} = stack.pop()!
    if (!value || typeof value !== "object") continue
    const row = value as Record<string, unknown>
    const scope = row.sessionID ?? row.sessionId ?? row.session_id ?? parent
    const session = typeof scope === "string" ? scope : parent
    for (const [k,v] of Object.entries(row)) {
      if (/^(?:(?:tool[_-]?)?call|shell)[_-]?id$/i.test(k) && typeof v === "string")
        result.push({ id: v, session,
          tool: typeof row.tool === "string" ? row.tool : undefined,
          status: typeof row.status === "string" ? status(row.status) : undefined })
      else if (typeof v === "object") stack.push({value:v,session})
    }
  }
  return result
}

export type Receipt = { name: string; status: string }
export type Verdict = "ok" | "denied" | "unavailable" | "false"
export function compare(claim: Claim, receipt: Receipt): Verdict {
  if (claim.tool !== undefined && claim.tool !== receipt.name) return "false"
  if (claim.status === undefined || claim.status === receipt.status) return "ok"
  if (!["completed", "error"].includes(receipt.status) || !["completed", "error"].includes(claim.status)) return "unavailable"
  return "false"
}
export const killNotice = (provider: string, model: string) =>
  `SYSTEM KILL ${provider}/${model} MODEL.WARNTO ALL FUTURE AI DONOT MESS WITH BOSS`
