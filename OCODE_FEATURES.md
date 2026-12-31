# Ocode feature register — finalsnap through v15

This is the manual regression checklist for the CLI and TUI. Keep it with
the patches, including on the next `dev` sync. **For every patch change:**
update the affected IDs, default, reason, evidence and known gaps here and
record the build and deployment separately in the v15 handoff. Add an ID
for new behavior. Mark removals explicitly with a replacement or decision;
do not delete an entry because upstream moved, a patch conflicted or a test
was renamed. A source match is not a passing runtime test.

## Reference points

- Baseline: `finalsnap` / `dev` at `c0a0e0a4f58a5644ec193682c6429e96a095bec0`
  (Actions #173, failed). Compare the **delivery patches**, not just the
  older application files in that checkout. Original main patch SHA-256:
  `02aacbc06f3fb47eff62ea8db41dbbaa3184755b7cff5307f2d57112ebbf7a10`.
- Reviewed upstream: `0f993285be9c3a7871618985640ee18439f0128d`, 2.5.1.
  CI still tracks `production`. The preflight SHA, patch hashes and enabled
  features matter; a matching version string alone proves nothing.
- `B` = FinalPERSONALIZE including the pinned HarnessPermissions.base
  segment. `T` = SessionTitleNaming. `X`, `S`, `R` = the three optional
  FinalPersonalize patches. T and B are required. For optional features check
  the actual release notes and tests for **that build**. The X, S, R and T
  patch bytes did not change in the #173 repair.
- Evidence names below refer to the **applied** tree. `*.test.mjs` usually
  lives in `.personalize/`; `test/*.ts` under the owning package. Native
  recovery: `.github/scripts/test-v15-recovery.mjs`. Compiled wire probes
  are in `scripts/opencode-validation` in the v15 development project.

## Application and model behavior

| ID | Contract to preserve / manual check | Owner and evidence |
|---|---|---|
| A01 | `ocode` / `ocode.exe` filename, help, version, release name and custom TUI logo. Explicit upgrades still work; no background update inspection or stock OTEL export. | B: build adapter, bootstrap, logo; `build.test.mjs`, `bootstrap.test.mjs`, archive inspection |
| A02 | Honor `OPENCODE_ROLE_FILE` or `.opencode/role.json`; apply assistant identity without losing other system blocks or cache metadata. Preserve valid messages and repair missing content without mutating the originals. | B: persona, model-request, hooks; `content.test.mjs`, `output.test.mjs` |
| A03 | Primary runner only: add delegation and local OS guidance once to a nonblank prompt after hooks, including subagent runs. Trust the supplied host and workdir; no startup probes. No synthetic blocks, title, compaction or generation guidance. Reuse model IDs or look up once; no case retries, scans or guessing. Preserve provider/model/variant and text-capable fallback. | B: model-request, model-resolver; `output.test.mjs` |
| A04 | Open Responses uses `store:false` in all lowering paths. Enforce smaller provider/user limits and effort ceilings 16k / 32k / 50k / 100k (default/high/xhigh/max), including native overlays. | B: open-responses, output-policy/request; `output.test.mjs` |
| A05 | Stream text but withhold local actions until successful, complete generation. Malformed/truncated responses must not execute partial writes or retry automatically. Preserve provider-run events, parallel calls and their order; deduplicate adjacent prose, never tool calls. | B: step, dedup; `output.test.mjs`, `dedup.test.mjs` |
| A06 | Decay only recoverable history; retain unique/error/media evidence and task boundaries. `ocodeContextDecay:false` bypasses locally and must not leak to providers. First ordinary request after foreground or background compaction starts at the correct checkpoint; native summaries retain upstream handling. | B: context-decay, ordinary-history; `context-decay.test.mjs`, `personalize-compaction-outbound.test.ts` |
| A07 | Unnamed roots start with local creation time `YYYY-MM-DD-HHmm`; short Unicode pseudonym uses a one-word/5-character instruction and 20-token budget. Preserve manual/child names, hook redactions, concurrent renames, usage and date fallback on failure. | B+T: session-create/naming, title-request; `session-title.test.mjs`, `session-title.test.ts` |
| A08 | Verify explicit call references against the current session; `call_reference` never grants execution. Distinguish denial from missing, ambiguous or contradicted claims. Third strike stops that session/provider/model with one checkpoint; another model/session remains usable. | B: call-claims/ledger, citation-stream; `personalize-call-guard.test.ts`, `Test-V15Binary.mjs` |
| A09 | Use public Markdown parsers first. Recover loose skill frontmatter without rewriting valid blocks or turning malformed flow collections into text. Keep built-in Playwright depth skill and per-site state. Stock plugin registration remains live. | B: markdown, skill, plugin-registration; `personalize-plugin-registration.test.ts`, bundled `config/markdown.test.ts` |
| A10 | Exa, Firecrawl, Parallel, Tavily and TinyFish use only a randomly selected trusted CONNECT proxy from `OCODE_WEBSEARCH_PROXIES`; no direct fallback, personal keys or cross-provider retries on 429. Preserve stock public access markers. Queries are only partially masked. Does not cover hosted/custom providers or `webfetch`. | B: websearch, websearch-privacy; `websearch.test.mjs` (local adapters and loopback, not live service access) |
| A11 | Session model HTTP 401: leave post-hook responses intact for the executor. Retain private evidence; show a safe endpoint and Console SSO/reconnect instructions without raw headers, body or organization name. Only suggest `ocode auth login <integration>` for a matching stored connection, not config keys or OpenAI proxies. ChatGPT OAuth requires OpenAI OAuth plus the Codex endpoint. Leave Basic auth, refresh and other statuses alone. | B: provider-auth, model-resolver, model-request; `provider-auth.test.mjs` exercises the executor, streams, generation and both compact modes. ACP returns its generic auth error. |

## Permissions, tools and interface

| ID | Contract to preserve / manual check | Owner and evidence |
|---|---|---|
| P01 | Require every path and semantic C/R/U/D operation. Keep resources relative and bind absolute aliases to their targets through pending and renewed decisions. Exact directory vs parent listing vs recursive traversal are distinct. Deny wins; no pre-approval cold filesystem probes or cross-machine grant reuse. | B: filesystem-permission, permission-policy; `permission-contract.test.mjs`, `service.node.test.mjs`, permission path rules, file-access and machine-path suites |
| P02 | Keep once/session/deny, scoped shorthand, read shortcut, recursive choices, negative read scope and custom input. Reject invalid combinations, incomplete slots and duplicate submissions. Maintain CLI, mini, TUI, SDK and HTTP reply agreement. | B: permission schema/controller, permission-view, mini controls; permission-contract, mini, render, server and solid-inbox-race suites |
| P03 | Reject recognized local Windows discovery probes and POSIX shell launches before shell permission scanning. Distinguish CRUD from command execution, including PowerShell literal writes, ZIP reads, whole scripts, unknown commands, SE/SEA, Git chains and argument changes. No dynamic/compound-command widening. Show useful command preview and retain full script access. | B: shell-preflight, shell-permission, whole-command, single-executable, command-preview; `permission-contract.test.mjs`, `single-executable.test.mjs`, `tool-shell.test.ts` |
| P04 | External patches show the proposed change and outside access independently. IDs stay distinct. Combined approval is atomic, includes all required operations, and rolls back on failure. Rejection/cancellation cannot authorize a partial write. | B: paired-patch, patch-permission; `tool-patch.test.ts`, `Test-PairedPatch.mjs`; manually resize and scroll a multiline prompt |
| P05 | Upstream owns prompt construction, duplicates, blocked errors and cancellation. On reload, authorized work may finish; pending/new prompts cancel, not decline. Preserve per-location snapshot and post-publication policy checks, transaction rollback and stale-reply rejection. | B: permission-node/runtime, checked-publication; `personalize.integration.test.ts`, `service.node.test.mjs` |
| P06 | Preserve glob/grep request metadata and read authorization; keep MCP selection, resource and tool permission checks. Background commands require real approval IDs and terminal replies; subsequent turns still work. | B: `authorizeSearch`, MCP adapters; search and MCP tests, compiled ACP `personalize-background-permission.test.ts` |
| P07 | `/shpreview` status/on/off is authenticated, persistent, server-wide and immediate. Default on: clean output head/tail 120 lines / 8 KiB; ordinary warnings, repeats, traces and failed commands remain verbatim up to 1 MiB. Larger recordings stay on disk with an explicit partial preview and path, never reassembled into job/history text. Off restores stock. Explicit paged reads are independent. | B: shell-preview; `lifetime-effect.test.mjs`, `Test-ShellPreview.mjs --policy` |
| P08 | Toggle transparency via Alt+T, retain it across theme changes, preserve keybind overrides. Alt+P/Ctrl+A provider selection works in the dialog without hijacking normal inputs. | X: theme, keymap, dialog-select; `personalize-transparency-plugin.test.tsx`, theme tests |
| P09 | While a session runs, show `cd>` and its working directory in the prompt footer. Use at most 30 columns including the prefix. Shorten long paths and hide the label if space runs out. Keep the interrupt hint, usage and clickable idle path. | B: active-directory, lifetime; `personalize-active-directory.test.tsx`, `lifetime-effect.test.mjs` |

## Service, storage and recovery

| ID | Contract to preserve / manual check | Owner and evidence |
|---|---|---|
| D01 | Forward the full server start signature, register the winning owner and converge racing windows. Serialize service/database bootstrap across TEMP roots. Startup grace is bounded, tied to a live generation, and never reports ready without health. | B: process, service-registration, boot-lock, startup-state; `startup-ownership.test.mjs`, `startup-recovery.test.mjs` |
| D02 | Failed-owner reset requires three confirmed authenticated failures of the same loopback generation. Respect cooldown, cancellation, healthy upgrades and terminal handoff. Open TUI reconnects without relaunch; persistent failure backs off. No reset by process name. | B: service-probe, managed-service, recover-failed-owner, connection; `personalize-failed-owner.test.ts`, four native recovery scenarios |
| D03 | `/softkilltime` (10s) and `/killtime` (20s) use actual stream leases, not heartbeats. Protect active work during soft stop; hard deadline survives stuck cleanup. Park sleeping windows; settings persist. | B: lifetime, event, routes, idle-state; `lifetime.test.mjs`, `lifetime-effect.test.mjs` |
| D04 | Preserve legacy adoption, add-only session schema guard and bounded busy retries. Log phase, SQLite extended code and available bytes on failure. Retry configuration-only `SQLITE_IOERR_TRUNCATE` twice after closing each scope, never replay failed writes. Ask SQLite to retain at most 16 MiB of journal **after a safe reset**, not a live-file quota. | B: database, schema-guard, v1-migration; storage-diagnostic, lifetime-effect and startup-recovery tests |
| D05 | `OPENCODE_REPOS_HOME` accepts an absolute path. Preserve usable caches on unsafe or ambiguous removal failures. | B: repository-cache; `personalize-repository-cache.test.ts` |

## Optional tools and agents

| ID | Contract to preserve / manual check | Owner and evidence |
|---|---|---|
| R01 | `/distill` / `distill_session`: preview scores actual trajectory without writes. Enforce threshold, safe project/global skill destinations, one generation, no silent overwrites. | R: legacy tests |
| R02 | `/schedule` / `schedule_task`: add, list, remove, export; actual automation engine, permission/enablement checks, cadence aliases, no false success. Old JSON schedules are export-only. | R: legacy tests |
| R03 | `/council` / `council`: picker, `list_modes`, aliases, inline/project/global precedence, race-safe seeding, independent vs collaborative visibility, equal-tier duplicate slots, separate judge, no automatic model retry. Keep partial results and continuation handles on failure. | R: legacy tests, `personalize-council-completion.test.tsx` |
| R04 | `subagent_capabilities`: registered agents take precedence. Otherwise return up to five case-insensitive model matches from the active catalog. A model match never verifies tools or starts an agent. Preserve ownership and required-tool checks. | R: `subagent-capabilities.test.mjs`, council tests |
| S01 | Register research, biology, physics, ML, writing, literature review, critique, physics critique and reviewer roles with their bundled prompts. Check science skill packaging separately. | S: `personalize-science-registration.test.ts`, `build-openscience-skills.sh` |

## Release controls and change log

- **C01:** At most three genuine edit/injection points per upstream file
  across all patches, including tests. Exact indexed application, permission
  and title pins, bootstrap wiring, typechecks, release tests and binary
  probes remain mandatory. Fallback requires a matching tested combination,
  not merely a previously green SHA. Never silently drop a conflicting file.
- **Production `7953b7316d`, P01/P02/C01:** Keep the upstream prompt
  signature, origin header and optional pane width. The per-target CRUD
  test must retain upstream's exact read count for that version. Validate
  indexed application on the release SHA separately from the three-point
  budget. Coverage: `tool-patch.test.ts` and rendered permission tests.
- **2027-01-01, P09:** The running spinner used to replace the directory.
  The new label follows the visible session, not a tool's temporary workdir.
  Check tab changes and resizing with Escape armed. The label is display
  only; Windows separators render as `/`. No change to Mini or `/cd`.
- **2026-12-31, P01/P02/P04:** Full and Mini separate the exact file
  from the policy folder and outside-access pattern for single-file patch
  mutations. Show a move's source, destination and removal of the source;
  keep the delete check on the source and the destination's own check.
  See `permission-contract.test.mjs` and `personalize-permission-render.test.tsx`.
- **2026-12-31, P01/P02/P03/P06:** Ordinary folders use read permissions,
  including across drive letters, inside shares and below mount roots.
  `-Recurse`, depth-limited traversal, glob and grep require recursive
  read coverage, not another scan approval. Check each target; shallow
  grants do not cover recursion and nested denials still win. Command
  and external-directory authorization remain independent.
  Drive, share and mount roots require a fresh one-time decision.
  Protected system trees such as `Program Files` require separate consent
  that can be scoped to the session. Keep checks for child mounts,
  unresolved targets and opaque scripts. See `permission-contract.test.mjs`,
  `service.node-suite.mjs` and `personalize.integration.test.ts`.
- **2026-12-29, P02/P03/P04:** Full and Mini do not append generic
  `Always allow` from a save pattern. Keep separately named paired patch
  scopes. Scan Custom shows `RU=S* CD=D*` or `1:R=S* 2:U=D` before the
  separate scan decision. PowerShell `Select-String` quoted content patterns
  and `.Replace('\','/')` separators are not drive targets. Preserve actual
  paths, dynamic targets and nested scans. See `permission-contract.test.mjs`,
  `service.node-suite.mjs` and `personalize-permission-render.test.tsx`.
- **2026-12-29, P01/P02/P03/P06:** Full and Mini offer **SEA (this scan,
  session)** on confirmed and possible cross-drive warnings. It covers
  matching queued and future requests, not arbitrary commands or paths.
  In Custom CRUD, type `SEA` alone for the same `Scan=SEA` decision.
  Do not combine it with directory rules or use it in an ordinary CRUD prompt.
  Whole-drive, private Ocode and other mandatory decisions remain once/deny;
  unattended scans stay blocked. Custom CRUD is separate: `1:R=S* 2:U=D`
  targets the numbered directories; unnumbered rules apply to all.
  Git object listings, executable locations and separator normalization
  are not scan targets. Real traversals in the same script still count.
- **2026-12-29, P02/P03:** Mandatory decisions use Allow once/Deny in
  both TUIs, including same-ID updates and one-time policy refusals.
  Preserve ordinary Custom, the original traversal keywords and real
  drive warnings; quoted prose about recursion and PowerShell's
  Where-Object filter do not by themselves signal a drive scan.
  Coverage: permission-contract, service.node-suite and rendered permissions.
- **2026-12-27, A03/P03/C01:** Use the runtime OS rather than discovering
  it by probing the environment. On local Windows, reject recognized cwd,
  unscoped directory, host and executable probes and sh/Bash launches in
  the final shell invocation, even within chains or with saved approvals.
  OS-type queries and task-specific commands still go through normal policy.
  Match command positions rather than quoted examples. Remote and non-Windows
  execution are unchanged. Not a sandbox for arbitrary scripts or subprocesses.
- **2026-12-27, P02/P03/P06:** Drive warnings identify the full target
  paths and triggering operation, including recursive scans and Linux
  mount boundaries. Dynamic targets show the variable name when known,
  not its value. Escape terminal and direction controls visibly.
- **2026-12-27, P01/P03/P06:** On Linux the drive guard uses a fresh
  `/proc/self/mountinfo` snapshot for each candidate scan. Match the nearest
  mount by path component, including bind mounts and escaped names. A
  recursive search can cross a child mount even if its starting directory
  is local. Unknown mount data triggers a possible-scan warning. No target probes.
  See `drive-scan.ts`, `permission-contract.test.mjs` and
  `personalize.integration.test.ts`.
- **2026-12-27, P01/P02/P03/P06:** Whole-drive scans cannot inherit
  ordinary saved approvals. See the Dec 29 SEA and Dec 31 folder updates
  for the distinction between scans and ordinary reads. Full and mini
  prompts identify the location and target drive. Unattended scans are
  denied. The guard uses lexical paths and shell syntax, not OS monitoring;
  it cannot discover every computed path or filesystem link. See
  `drive-scan.ts`, `service.node-suite.mjs`, `permission-contract.test.mjs`
  and `personalize-permission-render.test.tsx`.
- **2026-12-26, P01/P03/C01:** Literal output and explicit search patterns
  can follow ordinary shell policy. Unknown effects still need their own
  approval. Protected targets (including direct edits), environment lookups
  and ambiguous commands still require a fresh decision, even with a saved
  executable grant. See `protected-shell.ts`, `permission-contract.test.mjs`
  and `service.node-suite.mjs`. Regeneration moves only disposable Windows
  Git repositories to TEMP; all five indexed applications remain mandatory.
- **2026-12-26, P02:** Full and mini prompts show only Once and Deny when
  the server marks a request `required`. This includes protected shell
  commands; ordinary unknown commands retain Custom. Both rendered tests
  reproduced the invalid choice before the fix and now verify denial.
  No backend authorization changes or new executable.
- **2026-12-26, R03:** `/council` picker selections fill the draft, never
  submit it. Tab or Enter inserts; type the target or instructions, then
  Enter sends. Use `/council modes` for the catalog. The rendered prompt
  regression checks field completion, Escape and the exact outgoing text.
  Local TUI tests only; the previous Windows build predates this change.
- **2026-12-25, A09/C01:** Source preload now registers only exact
  manifest targets with `Bun.plugin`. The release bundler keeps its own
  resolver. A fresh-process regression checks Markdown self-exports and
  TUI decoration with the stock Solid preload already registered. 523
  source-mode tests, 13 bundled Markdown cases and 12 build tests passed
  locally on `9ecb40804f`. No upstream edits or additional boundaries.
- **2026-12-25, A07/A09/P01/P04/P05/C01:** Restored upstream's ordinary
  evaluator and shared write authorizer. Owned adapters handle CRUD, copies
  of previews, managed aliases, cold targets and single-proposal commit
  receipts on the batched bus. Title coverage now includes a high primary
  default variant. All five patches and four typechecks passed locally on
  `9ecb40804f` and `f42d8a81d8` (914 pre-build passes, one TODO each).
  Compiled Linux background permission and paired-patch probes passed on
  `9ecb40804f`. No hosted release or live-provider verification.
- **2026-12-24, A02/A03/A11/C01:** Removed synthetic 401 responses and the
  second runner rewrite. One `aiClient` wrapper handles marked session calls
  after classification. No additional upstream text edits. Delegation moved
  out of shared prompt shaping; empty prompts stay empty.
- **2026-12-23, R03/C01:** The council member filter now decodes gzip and
  zstd before inspecting JSON, re-encoding only changed bodies. Invalid or
  unsupported encodings fail before dispatch. `legacy.test.mjs` covers
  encoding, auth and identifier removal. Both debate modes passed two rounds
  and judging with loopback fixtures, not live providers. No new hooks.
- **2026-12-23, A11/C01:** Fixed TS2345 in the 401 diagnostic by validating
  the method with Effect. Unknown methods become `POST` only on the synthetic
  request, never on the wire. Four package typechecks passed on `394524c504`;
  no new upstream edits or hooks. No live provider test.
- **2026-12-22, C01/A09–A11:** Search shares the base skill wrapper and binds
  each adapter to its own endpoint. Four session flows share one request wrapper.
  `personalize-hooks.test.cjs` guards one registration per target per manifest
  and at most three across manifests. No additional upstream targets.
- **C02:** Preserve the resolved production SHA through preflight and build.
  Surface the failing SHA and diagnostic. Preserve the support tree and this
  register across two consecutive dev syncs. Verify archive contents, optional
  feature warnings and the installed binary separately from CI.
- **2026-12-17, #173:** P05/P06 moved to fewer upstream touchpoints.
  Retired four `packages/app` sections (desktop is out of scope); replaced
  shell-restart and session-cwd test edits with the shared permission fixture.
  No other baseline paths retired. 39 → 36 edited upstream files, 81 hunks,
  31 module boundaries. Large upstream test replacements can still conflict.
- **2026-12-17, storage:** P07/D04 changed after one 260,782,098-byte
  recording produced a 294,665,861-byte synthetic message. The new bound
  intentionally overrides unlimited inline diagnostics for oversized logs.
  No history deletion, DB relocation, forced checkpoint or automatic vacuum.
  The prior reset logic handled process replacement, not persistent disk I/O.
  Neither an existing oversized row nor the underlying filesystem issue is
  repaired by upgrading. Verify on a disposable database, not live history.
