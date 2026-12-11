# Coding Standards

Engineering standards enforced in review and CI for the Phytory base workbench.

## Architecture & Boundaries

- **dsh owns the agent loop.** Keep agent turn orchestration, approvals, and tool admission inside `@deepseek-ai/dsh`. Never build a parallel model-calling loop in the browser UI.
- **No browser-persisted secrets.** Provider API keys and sensitive runtime credentials stay host-local. `localStorage` and `IndexedDB` store transient UI state only (`scripts/check_base_compliance.mjs` fails on `thoughtdag.providers` / `thoughtdag.judge` browser reads or writes).
- **One native runtime.** Keep the workbench mounted as a single first-party Shadow DOM application served from `/thoughtdag/workbench.mjs`. Do not reintroduce iframes, `dist-app` bundles, or `postMessage` canvas bridges.
- **Read-only local inspection.** Raw workspace files and tabular/Parquet files inspected by `workbench/dsh/db-probe.py` must be opened read-only without mutating source files.
- **Pluggable domain isolation.** Keep domain-specific schemas, datasets, presets, and validators out of base code. Extend via `@phytory/workbench-protocols` and the declarative host domain-pack runtime (`workbench/dsh/domain-pack-runtime.mjs`).

## Evidence & Chart Contracts

- **Missing is not zero.** Never fabricate or infer uncomputed values. Surface explicit absence states (`not_run` / `missing` / `not_recorded`).
- **Fixtures stay marked and non-citable.** Sample corpora and fixtures carry explicit provenance flags and must not impersonate validated tool results or enter audit exports.
- **Canvas writes preserve unknown fields.** Updating node position, collapse state, dimensions, or wiring must retain unknown envelope/node/edge fields losslessly.
- **Statistical figures stay deterministic.** Base statistical computations in `pipeline/stat_charts.py` emit explicit `analysis-chart/1` envelopes with SHA-256 data provenance and honest `python` vs. `r` runtime attribution.

## Licensing & Hygiene

- Every runtime dependency (npm production dependencies and Python base packages) must use MIT-compatible permissive OSI licenses.
- Zero private network hosts (`192.168.*`, `*.local`), personal filesystem paths, or domain-specific dataset hardcodes may enter tracked base files.
- Before pushing or opening a PR, run `make check`.

## Workbench UI & Protocol Invariants

- **Stable `useSyncExternalStore` snapshots.** External store and registry hooks must return a cached, referentially stable snapshot rebuilt on mutation — never allocate a fresh array or object inside `getSnapshot` (React 19 loops infinitely on mount).
- **Read-only gating & guarded graph transaction seam (`canWriteGraph` / `transactGraph`).** Derive every canvas write-lock and UI editability gate across drawers, menus, node cards, and domain modules from `canWriteGraph(state, intent, options?)` (`workbench/src/lib/canvas-graph-transaction.ts`; ADR-0027) rather than ad-hoc inline checks or private lock helpers, using `recordPresentation` (single-record canvas card lock, distinct from Stage Presentation Mode in ADR-0022). Route all production `nodes`/`edges` mutations outside `workbench/src/store.ts` through `transactGraph` (and route all work-item `'projection-refresh'` updates exclusively through `WorkspaceBindingCoordinator`, ADR-0028); `scripts/check_graph_write_seam.mjs` enforces zero direct external graph writes via `useWorkbench.setState`, zero legacy lock helpers, and a ratcheted external `setState` ceiling.
- **Single canonical model-ID boundary.** UI pickers write through `toSettingsModelId` / `normalizeAgentModel` and read through `toCanvasModelId`; changes touching model IDs must assert round-trip persistence through `store.setAgentModel`.
- **ShadowRoot & light-DOM portal lifecycle.** Portals mounted directly on `ShadowRoot` sit outside `.wb-root` and must declare font and control styles explicitly; light-DOM `document.body` portals from `workbench/dsh/client-src/` must mirror and clear both `data-phytory-theme` and `data-ds-dark-theme` on every theme transition so dark attributes clear on light mode; `[data-tooltip]` triggers with `aria-expanded` must suppress tooltips while expanded and on mouse-triggered non-`:focus-visible` focus.
- **Protocol `.d.mts` and runtime validator parity.** Every field declared in `packages/workbench-protocols/src/*.d.mts` must be accepted and validated by the paired `.mjs` runtime parser, with at least one positive and one malformed-input test in `packages/workbench-protocols/tests/`.
- **Turn lifecycle parity across dispatch tracks.** Turn-level provenance (`turnProvenance`), short-code indices, tool-read receipts (`toolReadReceipt`), and edge usage state written by `sendDshTurn` (`workbench/src/lib/canvas-turn/dsh-track.ts`) must stay symmetric with structured dispatch in `dispatchCanvasRequest` (`workbench/src/lib/canvas-turn/structured-track.ts`), and `resumeSessionId` retries must preserve already-frozen provenance and edge pass modes. Any async pre-submit step (such as dynamic skill mounting) must re-check `abortIfNotWritable()` and `patchNode()` return values after `await` before calling `observer.submit`, any new per-turn send option (such as `quickTaskId` or `workspaceSignals`) must be threaded through immediate sends, structured drafts, and queued follow-up / branch-send paths (`requestBranchSend`), send-failure recovery must restore armed turn gates/options alongside draft text, and confirmed queued gated drafts must stay non-editable until cancelled or dispatched.
- **Scoped `tools/pre-execute` guard isolation.** Preset-scoped tool approval guards must verify `enabled`, `active`, and `activePresetId` scope matching and register ahead of root catch-all guards so domain MCP tools and approvals never leak into built-in presets or double-audit.
- **Sandboxed iframe bridge lifecycle isolation.** Scope `window` `message` listeners and `ready` / pinned-origin resets strictly to `[src, origin]`, store callbacks and init payloads in refs, and memoize `payload` objects at call sites so parent re-renders preserve host→iframe forwarding.
- **Fail-closed allowlists & partial-patch parity.** Reject all undeclared keys whenever an explicit empty allowlist (`[]`) is provided; preserve explicit `null` clears while keeping untouched defaults omitted and unrelated `required` fields unchecked in partial-patch / subset-query modes; and share one merged workspace + domain-pack definition helper across paired routes (`handleList` / `handleQuery`).
- **Server-sliced metadata pagination, freshness probes & debounced batch merging.** Wire server-side search and offset pagination in the UI store whenever a host endpoint truncates large metadata lists; trigger lightweight read-only freshness probes for cross-mode version comparisons; and merge queued keys while settling every superseded Promise in debounced refresh schedulers.
- **Cross-boundary scope hydration & opt-out binding.** When `workbench/dsh/client-src/` and `workbench/src/store.ts` mirror a shared scope (such as Workspace Scope), initial async hydration (`defaultWorkspace`) must push into the bridge identically to user interactions, explicit "All / unbound" selections must stay unbound rather than falling back to `defaultWorkspace`, and outer-navigation dialogs (such as `WorkspaceInitDialog`) must opt out of mutating an already-open document's binding via `preserveActiveCanvasBinding`.
