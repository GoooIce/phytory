# SITE.md: Phytory 禾络 — Mind-Map & Agent Canvas Workbench

## 1. Core Identity
- **Project Name**: Phytory 禾络
- **Stitch Project ID**: `6986398576035845283`
- **Design System Asset**: `assets/72bd936164854c96b9da6b4e3449cbd4` (`Phytory Botanical Workbench`)
- **Mission**: Local-first, domain-neutral desktop mind-map and AI agent canvas workbench for branching inquiry, reading/structuring notes and files, tracking local agent sessions, and plugging in optional isolated `.phytorypack` domain extensions.
- **Target Audience**: Researchers, engineers, and knowledge workers orchestrating multi-branch exploration and local agent sessions on private workspaces.
- **Voice**: Calm, precise, methodical, domain-neutral. Bilingual Chinese-primary UI (`中文`) with clean English technical labels.

## 2. Visual Language
- **Vibe**: Archival-Botanical, Laboratory-Precise, Calm-Dense.
- **Canonical Spec**: `.stitch/DESIGN.md` (warm archival paper `#FAF9F6`, charcoal ink `#18181B`, single low-saturation botanical forest green accent `#1F5E4B`, `Geist` + `Geist Mono` + `PingFang SC`, compact 6–10px radii, zero purple/neon, zero vertical-domain hardcoding).

## 3. Architecture & File Structure
- **Desktop Shell (Offline Static HTML + Compiled Tailwind v4)**:
  - `apps/desktop/shell/loading.html`
  - `apps/desktop/shell/recovery.html`
  - `apps/desktop/shell/shell.css` (compiled locally via `npm --prefix workbench run build:shell-css`)
- **Workbench Base UI (React 19 + Vite 7 + Open Shadow DOM + Pure Tailwind v4)**:
  - Default top header navigation (ADR-0016 revising ADR-0010): primary dual-mode switch **`画布` (Canvas Mode) | `会话` (Session Mode)** + **`设置` (Settings)**. Optional **`扩展面板`** tab appears dynamically only when an installed `.phytorypack` registers an `isolatedPanelUrl` or custom full-page component.
  - Three-pane Session Mode (`session`): shared outer left sidebar (ADR-0025: unified **Workspace Scope** floating switcher popover synced bidirectionally with Session Mode + collapsible persisted Canvases & Sessions sections with 6-canvas fold, `未绑定画布 (N)` subgroup, 2-line untitled sessions, 40-session incremental pagination, and bottom `工具与管理` including `领域包` routing to `设置 → 领域包与数据集`) + central **Workspace Report Stage** (`工作区报表台`, upgraded in ADR-0020 to a declarative 12-column linked grid + top KPI strip + shared stage filter/entity bar + variable dictionary & semantic missing-code filter, alongside single-card focus) + right-docked first-class linear Agent chat column with controlled read-only **Stage Actions** and a removable lightweight **Stage Context** (`当前舞台态`) metadata chip above the composer (replaces legacy `SessionsRoute` and intercepts default host chat navigation, keeping host chat as an explicit `⋯` escape hatch).
  - Canvas ⇄ Session closed loop (ADR-0020): frozen **Composed View** snapshots sent to Canvas Mode retain workspace, Analysis Index fingerprint, and shared filter provenance for immutable baseline comparison, and support one-click **View Replay** (`在会话模式恢复此视角`) back into Session Mode with non-blocking index-version diff notices when the underlying read-only Analysis Index has updated.
  - Shared tokens: `workbench/src/styles/tailwind-tokens.css` (`@theme`) + `workbench/src/styles/workbench.css` + `workbench/src/lib/shadow-tailwind.ts` (`@property` hoisting).
  - Outer host sidebar shell (ADR-0025 revising ADR-0016 §2): modular `workbench/dsh/client-src/*` compiled deterministically into `workbench/dsh/client.js`, synced to all 3 Botanical themes, with viewport-aware `FloatingPopover` menus, native `<dialog>.showModal()` boundary confirmations, 6-slot 56px collapsed rail, 2-axis vertical alignment, WCAG `≥28px` section toggles, and mutually exclusive active highlight across canvases, sessions, Domain Packs settings, and host panels.
- **Stitch Workspace**:
  - Tracked in git: `.stitch/DESIGN.md`, `.stitch/SITE.md`, `.stitch/metadata.json`, `.stitch/next-prompt.md`
  - Gitignored working artifacts: `.stitch/designs/`, `.stitch/extracted/`, `.stitch/live-url-screenshot.png`

## 4. Live Sitemap
### Phase 1 — Desktop Shell Pilot (Offline Tailwind v4)
- [x] `apps/desktop/shell/loading.html` — Desktop startup & runtime bootstrap screen
- [x] `apps/desktop/shell/recovery.html` — Safe-mode & snapshot recovery screen

### Phase 2 — Full Base Workbench Overhaul (`stitch-redesign` branch, pure Tailwind v4)
- [x] `canvas` — Mind-map & agent branching canvas (`CanvasRoute`, node cards, toolbar, draft composer, right inspector drawer)
- [x] `sessions` — Local agent sessions directory & read-only turn trace + approval cards (`SessionsRoute`)
- [x] `settings` (`aux`) — Models, role templates, local `.phytorypack` domain packs, appearance/language, backups & diagnostics (`SettingsRoute`)

### Phase 3 — Linked Report Stage & View Replay (ADR-0020 Reference Prototypes)
- [x] `session-mode-linked-stage` (`887df8433ac64c08bce1d282132b924a`) — Three-pane Session Mode with 12-column linked Workspace Report Stage, shared filter/entity bar, semantic missing-code toggle, variable dictionary & deterministic ranking cards, and explicit `当前舞台态` composer chip
- [x] `canvas-view-replay` (`cc0e2d0aecf64fd094aa9da05e122b7b`) — Canvas Mode frozen Composed View snapshot node, branching Thought Nodes (premise drift & Card Interactive View), and right Inspector Drawer with non-blocking index version diff notice and one-click View Replay CTA

## 5. The Roadmap (Backlog)
### High Priority (Phase 2 — `stitch-redesign` Branch)
1. Remove retired built-in `evidence` / `hypotheses` ledger renderers and human-attestation modules (Plan B).
2. Generate domain-neutral Stitch reference screens for `canvas`, `sessions`, and `settings` (top bar strictly `画布` / `设置`).
3. Rewrite `workbench` UI to pure Tailwind v4 inside Shadow DOM (`hoistShadowProperties`), delete all legacy hand-written CSS files in one clean cutover, and sync `workbench/dsh/client.js` sidebar tokens.
4. Verify live rendering across `canvas`, `sessions`, and `settings` with `ego-browser` and pass `make check`.

## 6. Creative Freedom Guidelines
- Keep base content strictly domain-neutral (general problem exploration, document analysis, architecture notes, coding/writing workflows — never hardcode vertical biology/maize/genomics datasets).
- Never invent fake telemetry numbers, uptime SLAs, or decorative emojis.
- Preserve all existing `data-*` selectors, IPC bindings (`window.phytoryDesktop`), and accessibility attributes.
