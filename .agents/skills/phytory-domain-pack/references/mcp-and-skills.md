# Domain Pack MCP Servers, Dynamic Skills & Quick Tasks (`ADR-0018` / `ADR-0019`)

Canonical MIT Base modules:
- `packages/workbench-protocols/src/domain-mode-contract.mjs`
- `workbench/dsh/domain-pack-mcp.mjs`
- `workbench/dsh/dynamic-skill-mounting.mjs`
- `workbench/dsh/dual-driver-decision.mjs`
- Neutral stub: `fixtures/smoke-fixture-pack/mcp/smoke_stub_mcp.mjs`

## 1. Local `stdio` MCP Server (`manifest.mcpServers[]`)

- **Managed runtime allowlist**:
  - Local bundled `stdio` servers declare `transport: "stdio"`, `runtime: "node" | "python"`, and verified relative `entry` inside the archive. Arbitrary shell `command` (`bash`, `npx`, `curl`) is rejected.
  - Host launches `runtime: "node"` under `ELECTRON_RUN_AS_NODE=1` (desktop) or `process.execPath` (Node tests), and `runtime: "python"` under managed `-I -B`.
  - Remote `https://` (`streamable-http`) servers are disabled by default until explicitly remote-authorized and enabled by the user.
- **Static tool allowlist & approval boundary**:
  - For local `readOnly: true` `stdio` servers, declare every tool in `declaredTools: [{ name, readOnly, summary }]`.
  - Aim for **5–15 coarse-grained, strongly typed tools** per pack (`> 15` triggers static context-budget warning); stable tool lists preserve KV Cache across turns.
  - Host `tools/pre-execute` (`evaluateMcpToolPreExecutePolicy`) returns `{ handled: true, decision: "auto_allow", reasonCode: "declared_local_stdio_readonly" }` **only** when the server is local `stdio`, server `readOnly === true`, the tool exists in `declaredTools` with `readOnly === true`, and the call matches the active `agentPreset` scope. Any undeclared/dynamic tool, write tool, or remote HTTPS tool fails closed to `{ kind: "ask" }` (**Runtime Host Approval**).
  - Every read-only MCP call is recorded in Tool-Read Receipt (`kind: "mcp-read"`, `provenance: "external/not_evidence"`).
- **Single-file zero-dep Node `stdio` MCP implementation pattern**:
  - Support **both** newline-delimited JSON-RPC (NDJSON) and `Content-Length: <n>\r\n\r\n` stdio framing on `stdin`/`stdout` (write diagnostics only to `stderr`).
  - Respond cleanly to `initialize`, `notifications/initialized`, `tools/list`, and `tools/call` (`isError: true` on bad args, never crash the process on malformed params).
  - Return structured JSON envelopes carrying `provenance: "external/not_evidence"`, explicit missing states (never fabricate zeros), and bounded payloads:
    - Network resilience (for public API MCPs): `15s` request timeout, max `1` retry on `429`/`503` (zero retry on timeout), per-host token-bucket rate limit, 3-failure `60s` per-host circuit breaker with host isolation, `25`-item and `24 KB` UTF-8 truncation (`truncated: true`).
    - Credentials: declare optional keys in `optionalCredentials: [{ envVar, label, description?, required: false }]`. Host injects them from write-only `ctx.credentials` into a scrubbed env (`scrubbedParentEnv()` strips secret vars & `DSH_*` while keeping `HTTPS_PROXY`/`NO_PROXY`). Always degrade cleanly to zero-key public quota when unset, and never echo secrets in tool outputs or errors.
- **Scope & lifecycle**:
  - Booting the host spawns **0** MCP subprocesses; static counts come from `declaredTools`.
  - Entering the pack's `agentPreset` lazily spawns the `stdio` server; disposing the last agent in that preset reaps the child PID cleanly (`state: "stopped"`).

## 2. Dynamic Skill Mounting (`ADR-0018`)

- **Zero turn-1 context bloat**:
  - Dynamic domain-pack skills mount zero-copy from unpacked `packages/<packId>/versions/<semver>/skills/*/SKILL.md` with `resourceBase: { kind: 'directory', path }` and `{ modelInvocable: false, userInvocable: true }` — emitting **0** `<available_skills>` entries on turn 1 while keeping explicit `/name` autocomplete in Canvas and Session `/` menus.
  - Keep upstream `SKILL.md` bodies and `references/` byte-for-byte unmodified when wrapping external skill libraries; normalize only archive paths to frontmatter kebab-case `name`.
- **Two-stage routing & budgets**:
  - Explicit `/name` and short greetings skip the decision engine in `0ms`.
  - Free-form turns run Stage-1 parallel batches (`~120` skills/batch, `[name | groupLabel | ≤240-char routeSummary]`, 1 RTT) -> Stage-2 Top-5 refinement (`0–3` skills) with total hard timeout `4,500ms` (`2,500ms` + `2,000ms`), strict fail-open, zero prompt mutation, zero `ctx.skills.invalidate()`, and `0o600` redacted audit (`dynamic-skills/audit.jsonl`, allowlisted metadata keys only).
- **Dataset-ready dual-sided gating**:
  - Skills with `requiredDatasetSlots` stay hidden from the model until every required slot is bound and validated, while remaining visible as disabled/not-ready with Settings guidance in user `/` menus.

## 3. Domain Quick Tasks (`manifest.quickTasks` / `quickTasksIndex`)

- Fields: `{ id, group, groupLabel, title, displayPrompt, inputMode: "topic" | "data", description?, entrySkill, conditionalSkills?: [{ skill, when }], dataRequirements?, deliverables?, stopConditions?, redactionGate?: boolean }`.
  - Note: `redactionGate` requires **ADR-0022** (currently on `anatomy_visualization_outpatient_tool`, pending merge to `main`).
- UX & routing contract:
  - Clicking a quick task fills only `displayPrompt` into the input (no pre-send skill chip).
  - Sending skips Stage-1, mounts `entrySkill` directly, runs narrow-pool Stage-2 only over `conditionalSkills` (`2,500ms` budget, `≤ 3` total skills, fail-open retains `entrySkill` + `<quick_task_guidance>` deliverables/stopConditions).
  - Switching back to a builtin preset (`standard`/`ptc`/`minimal`/`cordis`) hides domain quick tasks immediately with zero residue.
