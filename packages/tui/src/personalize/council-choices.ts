import { councilFields, councilModes, councilStrategies, strategyAliases } from "@opencode/util/personalize-council"

export type Choice = { label: string; detail: string; insert: string; keys: string[] }

// Complete only the leading option words. A question, including a multiline
// question or a mention, belongs to the normal editor, not the picker.
export function councilChoices(text: string) {
  const match = /^\/council[ \t]+([^\r\n]*)$/.exec(text)
  if (!match) return
  const tokens = match[1].toLowerCase().split(/[ \t]+/)
  const query = tokens.pop() ?? ""
  let mode = "", strategy = ""
  const used = new Set<string>()
  for (const token of tokens) {
    if (Object.hasOwn(councilModes, token) && !mode) mode = token
    else if (strategyAliases.has(token) && !strategy) strategy = strategyAliases.get(token)!
    else {
      const field = /^(\w+)=(.+)$/.exec(token)
      if (!field || !Object.hasOwn(councilFields, field[1])) return
      used.add(field[1])
    }
  }
  const options: Choice[] = []
  function add(label: string, detail: string, insert = label + " ", alias = "") {
    const keys = [label, alias].filter(Boolean)
    if (keys.some(key => key.startsWith(query))) options.push({ label, detail, insert, keys })
  }
  if (!mode) for (const [name, detail] of Object.entries(councilModes)) {
    if (name !== "independent" || strategy !== "consensus") add(name, detail)
  }
  if (!strategy) for (const { name, alias, detail } of councilStrategies) {
    if (name === "consensus" && mode === "independent") continue
    add(name, `${alias ? `(${alias}) ` : ""}${detail}`, name === "consensus" && !mode ? "collaborative consensus " : name + " ", alias)
  }
  if (!tokens.length) add("modes", "Show the complete council catalog on submit.", "modes ", "help")
  for (const [name, field] of Object.entries(councilFields)) {
    if (used.has(name) || (name === "rounds" && strategy && strategy !== "debate")) continue
    if (name.startsWith("judge") && strategy &&
      !(["council", "moa", "debate"].includes(strategy) || (name === "judge" && strategy === "router"))) continue
    // A selected field leaves the cursor directly after '=' for its value.
    if (query.endsWith("=")) continue
    add(name + "=", field.description, name + "=")
  }
  if (options.length) return { query, options }
}
