# SITE.md: Phytory 禾络 — Desktop Research Workbench

## 1. Core Identity
- **Project Name**: Phytory 禾络
- **Stitch Project ID**: `6986398576035845283`
- **Design System Asset**: `assets/72bd936164854c96b9da6b4e3449cbd4` (`Phytory Botanical Workbench`)
- **Mission**: Local-first desktop scientific research canvas and evidence ledger uniting node-based inquiry graphs, structured evidence tables, hypothesis ledgers, and reproducible local computational tools.
- **Target Audience**: Quantitative researchers, scientists, and technical authors working locally with private datasets, literature, and statistical artifacts.
- **Voice**: Calm, precise, methodical, scientific, non-promotional. Bilingual Chinese-primary UI (`中文`) with clean technical identifiers in English.

## 2. Visual Language
- **Vibe**: Archival-Botanical, Laboratory-Precise, Calm-Dense.
- **Canonical Spec**: `.stitch/DESIGN.md` (warm archival paper, charcoal ink, single low-saturation botanical forest green accent, `Geist` + `Geist Mono` + `PingFang SC`, compact 6–10px radii, zero purple/neon).

## 3. Architecture & File Structure
- **Desktop Shell (Offline Static HTML + Compiled Tailwind v4)**:
  - `apps/desktop/shell/loading.html`
  - `apps/desktop/shell/recovery.html`
  - `apps/desktop/shell/shell.css` (compiled locally via `npm --prefix workbench run build:shell-css`)
- **Workbench UI (React 19 + Vite 7 + Open Shadow DOM + Pure Tailwind v4)**:
  - `workbench/src/styles/tailwind-tokens.css` (shared `@theme` tokens mirroring `.stitch/DESIGN.md`)
  - `workbench/src/lib/shadow-tailwind.ts` (`@property` hoisting into host `document.head`)
  - `workbench/src/canvas/*` & `workbench/src/evidence/*` (rewritten in Phase 2 on `stitch-redesign` branch; zero long-term dual-CSS coexistence)
  - `workbench/dsh/client.js` (outer host sidebar shell aligned to the same design tokens)
- **Stitch Workspace**:
  - Tracked in git: `.stitch/DESIGN.md`, `.stitch/SITE.md`, `.stitch/metadata.json`, `.stitch/next-prompt.md`
  - Gitignored working artifacts: `.stitch/designs/`, `.stitch/extracted/`, `.stitch/live-url-screenshot.png`

## 4. Live Sitemap
### Phase 1 — Desktop Shell Pilot (Offline Tailwind v4)
- [x] `apps/desktop/shell/loading.html` — Desktop startup & runtime bootstrap screen (`shell-loading`, Stitch `b3cb062fe2e04e5ea5ee605cd68131ac`)
- [x] `apps/desktop/shell/recovery.html` — Safe-mode & snapshot recovery screen (`shell-recovery`, Stitch `6d001250bd24403eb181c6603a32534a`)

### Phase 2 — Full Workbench Overhaul (`stitch-redesign` branch, pure Tailwind v4)
- [ ] `canvas` — Research canvas workspace (`CanvasRoute`, toolbar, node cards, right inspector drawer)
- [ ] `evidence` — Evidence index & source ledger (`EvidenceIndexRoute`)
- [ ] `hypotheses` — Hypothesis ledger & verification states (`HypothesisLedgerRoute`)
- [ ] `sessions` — Agent & research session history (`SessionsRoute`)
- [ ] `settings` (`aux`) — Runtime, domain packs, and workspace settings (`SettingsRoute`)

## 5. The Roadmap (Backlog)
### High Priority (Phase 1)
1. Sync `.stitch/DESIGN.md` to Stitch project `6986398576035845283` (`assets/72bd936164854c96b9da6b4e3449cbd4`).
2. Generate and implement `apps/desktop/shell/loading.html` and `apps/desktop/shell/recovery.html` using compiled offline Tailwind v4 (`shell.css`).
3. Verify rendered shell pages with `ego-browser` and confirm `make check` passes.

### High Priority (Phase 2 — Dedicated `stitch-redesign` Branch)
4. Design all 5 `workbench` views in Stitch using `assets/72bd936164854c96b9da6b4e3449cbd4`.
5. Rewrite `workbench` UI to pure Tailwind v4 inside Shadow DOM (`hoistShadowProperties`), delete legacy hand-written `styles.css` + 8 feature CSS files in one clean cutover, and sync `workbench/dsh/client.js` sidebar tokens.

### Medium Priority
6. Audit all secondary modals, context menus, and academic cards against `.stitch/DESIGN.md` anti-patterns and `axe-core` contrast rules.

## 6. Creative Freedom Guidelines
- Keep desktop ergonomics front and center: every control must remain scannable and comfortable at 1280x800 and 1440x900 desktop windows.
- Never invent fake telemetry numbers, uptime SLAs, or decorative emojis.
- Preserve all existing DOM IDs, IPC bindings (`window.phytoryDesktop`), and accessibility attributes (`aria-live`, keyboard focus rings).
