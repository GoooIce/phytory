# Isolated Panels, PostMessage Bridge & ADR-0022 Contracts

Canonical MIT Base modules:
- `workbench/src/evidence/IsolatedDomainPanel.tsx`
- `packages/workbench-protocols/src/report-stage/{constants,actions-and-bridge,presets-and-views}.mjs`
- `apps/desktop/src/domain-packs/pack-manager.mjs` & `apps/desktop/src/protocol-proxy.mjs`
- Neutral reference panel: `fixtures/smoke-fixture-pack/panel/index.html`

## 1. Sandboxed Isolated Panel Contract (`main` baseline)

Isolated panels run inside `<iframe sandbox="allow-scripts">` (opaque origin `"null"`, no `allow-same-origin`).

- **100% Offline & Classic No-CORS Scripts**: Bundle every JS/CSS/WebGL library (e.g., Three.js + `GLTFLoader` + `OrbitControls` under MIT) into `pack/panel/vendor/`. Load panel scripts as classic `<script defer src="./panel.js">` IIFEs (not `<script type="module">`, which triggers browser CORS under opaque `"null"` origin and fails silently when a host omits `Access-Control-Allow-Origin: *`). Keep external CDNs (`unpkg.com`, `esm.sh`, `jsdelivr.net`, `cdnjs.cloudflare.com`, `cdn.*`) out of both `pack/panel/` and `pack/panel/vendor/`; enforce this in `scripts/check_hygiene.mjs`.
- **Opaque-origin `postMessage` handshake**:
  - Inside `panel/index.html` and `panel/panel.js`, `window.location.origin` is `"null"` under `sandbox="allow-scripts"`.
  - Validate incoming messages with `event.source === window.parent` (not `event.origin === window.location.origin`), and send all panel -> host messages with `window.parent.postMessage(payload, '*')`.
  - On load, immediately emit `{ type: 'phytory:panel-ready', panelId }` so the host sends `phytory:panel-init`.
- **Read-only panel -> host return events** (`validateIsolatedPanelReturnMessage`):
  - `phytory:stage-select` — highlight/select entity in Stage Context.
  - `phytory:stage-cite` — insert draft citation into composer (never auto-send).
  - `phytory:stage-send-canvas` — create a frozen snapshot card on Canvas Mode (static image/summary + `focusedEntity` pointer; never spawn live WebGL inside Canvas nodes). Every `report.blocks[].kind` must come from `REPORT_BLOCK_KINDS` in `packages/workbench-protocols/src/report-stage/constants.mjs` (e.g., `summary`, `table`, `chart`, `checklist`, `source`, `kpi_strip` — use `summary`, not `markdown`).
  - **View Replay ID parity**: every `report.id` emitted in `phytory:stage-send-canvas` MUST match the corresponding `manifest.reportPresets[].id` (or `isolatedPanels[].id`) exactly; mismatches break `evaluateCanvasViewReplay` card focusing (`focusedReportId = null`).
- **Host-side call sites** (enforced by ESLint in MIT Base):
  - Always memoize the `payload` object passed to `<IsolatedDomainPanel payload={...} />` with `useMemo`; inline objects/calls trigger redundant `phytory:panel-init` storms on parent re-render.

## 2. ADR-0022 Extensions (Branch `anatomy_visualization_outpatient_tool`, Pending Merge to `main`)

> Verify that `PHYTORY_BASE_DIR` includes `docs/adr/0022-isolated-panel-confined-assets-presentation-mode-and-redaction-gate.md` before declaring or testing the contracts below.

### 2.1 Extended Static MIME & Confined Asset Routes
- `PANEL_MIME_TYPES` adds `.glb` (`model/gltf-binary`), `.gltf` (`model/gltf+json`), `.bin` (`application/octet-stream`), `.wasm` (`application/wasm`), `.jpg`/`.jpeg` (`image/jpeg`), `.webp` (`image/webp`).
- Both desktop (`phytory-app://app/domain-packs/<packId>/...`) and `dsh` local host (`http://127.0.0.1:<port>/domain-packs/<packId>/...`) expose `realpath`-confined, non-executable read-only routes with `access-control-allow-origin: *` for opaque `"null"` iframe origins (rejecting non-GET/HEAD, symlinks, `..`, remote origins, and undeclared slots fail-closed):
  - **Pack static**: `/domain-packs/<packId>/*` -> unpacked `panel/`
  - **Dataset slot**: `/domain-packs/<packId>/datasets/<slotId>/*` -> validated binding directory for slots declared in `manifest.dataRequirements` (`64 MiB` cap)
  - **Workspace media & scenes**: `/domain-packs/<packId>/workspace/<workspaceId>/*` -> whitelisted read-only images/media (`64 MiB` cap) and `.phytory/scenes/*.json` (`4 MiB` cap) inside the active workspace
- `phytory:panel-init` passes `assetBases` (`panelBase`, `datasetsBase`, `workspaceBase`), `workspaceId`, and `presentationMode` so panels never hardcode host ports or paths.
- Raw binary/2D media served via Confined Asset Routes stays strictly in the local browser UI and is never injected into LLM context.

### 2.2 Workspace Report Stage Presentation Mode
- Hides outer navigation sidebar and right chat pane to show the active visual panel full-width without unmounting the iframe or losing session state.
- Panel may request toggle via `phytory:stage-presentation` (`{ type: 'phytory:stage-presentation', panelId, active: boolean, notice?: string (<=200 plain text), readOnly: true }`) and forward `Escape` keydown so audience mode exits cleanly back to the 3-pane layout.

### 2.3 Local Redaction Gate & Audience Export Default
- Quick tasks handling sensitive input declare `redactionGate: true` in `quickTasks[]` / `quick-tasks.json`.
- Before dispatch (in both Session Mode and Canvas Mode, including structured drafts, queued follow-ups, and error retries), MIT Base runs deterministic local scanning to mask identifiers and strip inline `@path` / `@「...」` raw media references, presenting a single-step human confirmation summary before any external model call.
- Audience export defaults to **zero raw unredacted 2D media** (e.g., 3D schematic views + plain-language notes + disclaimer watermark only); raw/redacted 2D images require explicit opt-in.
