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
| A03 | Resolve model names such as Terra as `model`, not `agent`. Use the connected catalog once (`models` or `/api/model`, not both), never agent or repository searches. Preserve selected provider/model/variant; no guessed IDs, credential searches or hard-coded provider. Preserve text-capable default fallback. | B: model-request, model-resolver; in a fresh session check that Terra uses only the catalog for discovery |
| A04 | Open Responses uses `store:false` in all lowering paths. Enforce smaller provider/user limits and effort ceilings 16k / 32k / 50k / 100k (default/high/xhigh/max), including native overlays. | B: open-responses, output-policy/request; `output.test.mjs` |
| A05 | Stream text but withhold local actions until successful, complete generation. Malformed/truncated responses must not execute partial writes or retry automatically. Preserve provider-run events, parallel calls and their order; deduplicate adjacent prose, never tool calls. | B: step, dedup; `output.test.mjs`, `dedup.test.mjs` |
| A06 | Decay only recoverable history; retain unique/error/media evidence and task boundaries. `ocodeContextDecay:false` bypasses locally and must not leak to providers. First ordinary request after foreground or background compaction starts at the correct checkpoint; native summaries retain upstream handling. | B: context-decay, ordinary-history; `context-decay.test.mjs`, `personalize-compaction-outbound.test.ts` |
| A07 | Unnamed roots start with local creation time `YYYY-MM-DD-HHmm`; short Unicode pseudonym uses a one-word/5-character instruction and 20-token budget. Preserve manual/child names, hook redactions, concurrent renames, usage and date fallback on failure. | B+T: session-create/naming, title-request; `session-title.test.mjs`, `session-title.test.ts` |
| A08 | Verify explicit call references against the current session; `call_reference` never grants execution. Distinguish denial from missing, ambiguous or contradicted claims. Third strike stops that session/provider/model with one checkpoint; another model/session remains usable. | B: call-claims/ledger, citation-stream; `personalize-call-guard.test.ts`, `Test-V15Binary.mjs` |
| A09 | Sanitize malformed skill frontmatter without rewriting valid block scalars. Keep built-in Playwright depth skill and per-site state. Stock plugin registration remains live. | B: markdown, skill, plugin-registration; `personalize-plugin-registration.test.ts` |
| A10 | Exa, Firecrawl, Parallel, Tavily and TinyFish use only a randomly selected trusted CONNECT proxy from `OCODE_WEBSEARCH_PROXIES`; no direct fallback, personal keys or cross-provider retries on 429. Preserve stock public access markers. Queries are only partially masked. Does not cover hosted/custom providers or `webfetch`. | B: websearch, websearch-privacy; `websearch.test.mjs` (local adapters and loopback, not live service access) |
| A11 | Session model HTTP 401: identify the provider and safe endpoint, label ChatGPT OAuth when indicated, suggest `ocode auth login <provider>`. Never surface the upstream body. Leave managed-server Basic auth, refresh hooks and other statuses alone. | B: provider-auth, model-request, step; `provider-auth.test.mjs` covers hook methods. Compiled `ocode run` verified on loopback; ACP returns its generic auth error. |

## Permissions, tools and interface

| ID | Contract to preserve / manual check | Owner and evidence |
|---|---|---|
| P01 | Require every path and semantic C/R/U/D operation. Exact directory vs parent listing vs recursive traversal are distinct. Deny wins; no pre-approval cold filesystem probes or cross-machine grant reuse. | B: filesystem-permission, permission-policy; `permission-contract.test.mjs`, file-access and machine-path suites |
| P02 | Keep once/session/deny, scoped shorthand, read shortcut, recursive choices, negative read scope and custom input. Reject invalid combinations, incomplete slots and duplicate submissions. Maintain CLI, mini, TUI, SDK and HTTP reply agreement. | B: permission schema/controller, permission-view, mini controls; permission-contract, mini, render, server and solid-inbox-race suites |
| P03 | Distinguish CRUD from command execution, including PowerShell literal writes, ZIP reads, whole scripts, unknown commands, SE/SEA, Git chains and argument changes. No dynamic/compound-command widening. Show useful command preview and retain full script access. | B: shell-permission, whole-command, single-executable, command-preview; `single-executable.test.mjs`, `tool-shell.test.ts` |
| P04 | External patches show the proposed change and outside access independently. IDs stay distinct. Combined approval is atomic, includes all required operations, and rolls back on failure. Rejection/cancellation cannot authorize a partial write. | B: paired-patch, patch-permission; `tool-patch.test.ts`, `Test-PairedPatch.mjs`; manually resize and scroll a multiline prompt |
| P05 | Upstream owns prompt construction, duplicates, blocked errors and cancellation. On reload, authorized work may finish; pending/new prompts cancel, not decline. Preserve per-location snapshot and post-publication policy checks, transaction rollback and stale-reply rejection. | B: permission-node/runtime, checked-publication; `personalize.integration.test.ts`, `service.node.test.mjs` |
| P06 | Preserve glob/grep request metadata and read authorization; keep MCP selection, resource and tool permission checks. Background commands require real approval IDs and terminal replies; subsequent turns still work. | B: `authorizeSearch`, MCP adapters; search and MCP tests, compiled ACP `personalize-background-permission.test.ts` |
| P07 | `/shpreview` status/on/off is authenticated, persistent, server-wide and immediate. Default on: clean output head/tail 120 lines / 8 KiB; ordinary warnings, repeats, traces and failed commands remain verbatim up to 1 MiB. Larger recordings stay on disk with an explicit partial preview and path, never reassembled into job/history text. Off restores stock. Explicit paged reads are independent. | B: shell-preview; `lifetime-effect.test.mjs`, `Test-ShellPreview.mjs --policy` |
| P08 | Toggle transparency via Alt+T, retain it across theme changes, preserve keybind overrides. Alt+P/Ctrl+A provider selection works in the dialog without hijacking normal inputs. | X: theme, keymap, dialog-select; `personalize-transparency-plugin.test.tsx`, theme tests |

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
| R04 | `subagent_capabilities` reports real registered tools for authorized agents and owned sessions. Require explicit tool lists, reject unavailable capabilities before execution. Visibility is not authorization. | R: `subagent-capabilities.test.mjs`, council tests |
| S01 | Register research, biology, physics, ML, writing, literature review, critique, physics critique and reviewer roles with their bundled prompts. Check science skill packaging separately. | S: `personalize-science-registration.test.ts`, `build-openscience-skills.sh` |

## Release controls and change log

- **C01:** At most three genuine edit/injection points per upstream file
  across all patches, including tests. Exact indexed application, permission
  and title pins, bootstrap wiring, typechecks, release tests and binary
  probes remain mandatory. Fallback requires a matching tested combination,
  not merely a previously green SHA. Never silently drop a conflicting file.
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
