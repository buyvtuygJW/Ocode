// Shared by the optional council tool, its help text and the prompt picker.
export const councilModes = {
  independent: "Blind reviewers; no peer transcript or parent history. A fresh judge receives anonymized slots.",
  collaborative: "Reviewers may exchange answers or vote. The default text chair retains the invoking session context.",
}

export const councilStrategies = [
  { name: "council", alias: "synth", detail: "Reviewers → judge synthesis." },
  { name: "compare", alias: "sidebyside", detail: "Show answers side by side; no judge." },
  { name: "debate", alias: "roundtable", detail: "1–5 rounds → judge. Private self-review or collaborative rebuttals." },
  { name: "moa", alias: "map", detail: "Reviewers → judge aggregation." },
  { name: "router", alias: "route", detail: "Select one reviewer before answering; no final judge/tester." },
  { name: "consensus", alias: "vote", detail: "Collaborative only: reviewers vote; invalid/tied ballots get one correction." },
  { name: "arena", alias: "", detail: "Show answers for you to choose; no judge." },
]

export const strategyAliases = new Map(councilStrategies.flatMap(({ name, alias }) =>
  (alias ? [name, alias] : [name]).map((key): [string, string] => [key, name])))

export const councilFields = {
  members: { type: "array", items: { type: "string" }, description: 'Ordered provider/model slots; overrides council.json.' },
  rounds: { type: "number", description: "Debate rounds (1–5, default 2)." },
  judge: { type: "string", description: "Separate provider/model (router: selector only); defaults to the invoking model." },
  reviewer_agent: { type: "string", description: "Tool-enabled reviewer profile; omit for text-only reviews." },
  reviewer_tools: { type: "array", items: { type: "string" }, description: "Required reviewer tools, default [read] with reviewer_agent; checked before spawning." },
  judge_agent: { type: "string", description: "Final judge/tester profile for council, moa or debate; router rejects this." },
  judge_tools: { type: "array", items: { type: "string" }, description: "Required final agent tools, e.g. [shell] for executing tests; checked before spawning." },
}
