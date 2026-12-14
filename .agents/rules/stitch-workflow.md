# Phytory Stitch UI Workflow

All UI work in `phytory` uses **Google Stitch** as the primary upstream design workflow.

## Scope (Domain-Neutral Base Workbench)

- Base `workbench` primary views (ADR-0016 / ADR-0020 / ADR-0034): dual-mode top header switch **`画布`** (Canvas Mode — mind-map and agent branching canvas) | **`会话`** (Session Mode — shared outer sidebar, 12-column linked Workspace Report Stage, and right first-class Agent chat) + **`设置`** (Settings — models, role templates, skills & workspace extensions, backup & diagnostics).
- Generative interactive surfaces (ADR-0034): declarative **Generative Exploration Blocks** (`phytory-ui` inside chat, Report Stage, and Canvas Composed Views) and file-backed offline sandboxed **Generative Micro-App Artifacts** (`.phytory/artifacts/<artifactId>/` rendered in single-layer host chrome via `<iframe sandbox="allow-scripts">` and saved to `.phytory/views/`).
- Electron desktop shell 2 pages: `apps/desktop/shell/loading.html`, `apps/desktop/shell/recovery.html`.

## Source of Truth

- `.stitch/DESIGN.md` — Desktop workbench design system (tailored `stitch-taste-design`: warm archival paper `#FAF9F6`, charcoal ink `#18181B`, single low-saturation botanical forest green accent `#1F5E4B`, `Geist` + `Geist Mono` + `PingFang SC`, density 6–7/10, radii 6–10px, tabular monospace numbers, no purple/neon, no marketing hero clichés).
- `.stitch/SITE.md` — Application surface map, Stitch project ID, and view roadmap.
- `.stitch/metadata.json` — Synced Stitch project & screen IDs.
- Large temporary captures (`.stitch/designs/`, `.stitch/extracted/`, `.stitch/live-url-screenshot.png`) are gitignored.

## Engineering Rules

1. **Design & prototype in Stitch when layout is open**: Always align with `.stitch/DESIGN.md` and `.stitch/metadata.json`. When visual layout or interaction alternatives are genuinely open (e.g. new views, visual redesigns, or `/grill-with-docs` spec trade-offs), explore domain-neutral prototypes in Stitch early, inspect downloaded screenshots before coding, and pair them with a `flash_lite` (or Gemini 4 Hydrogen) subagent-built interactive HTML (`generative_ui`) comparator so the user can choose a direction. Keep standalone interactive HTML comparators strictly offline with self-contained styles and scripts (zero external CDN `<script>`/`<link>` dependencies), and verify extracted inline `<script>` syntax with `node --check` before opening in `ego-browser`. When the layout direction is already converged (structural edits, behavior fixes, token/CSS refinements), move directly to implementation and live `ego-browser` verification. To decode large `stitch/download_file` JSON step outputs to `.stitch/designs/`, run `python3 scripts/stitch_unpack.py --in <step-output.txt> --out <dest> [--copy <artifact-dest>]`.
2. **Pure Tailwind v4 (no `shadcn/ui`)**:
   - Design tokens live in `workbench/src/styles/tailwind-tokens.css` (`@theme`) and mirror `.stitch/DESIGN.md`.
   - `workbench` renders inside an open Shadow Root (`workbench/src/main.tsx`). Tailwind v4 stylesheets injected into the Shadow Root must hoist `@property` rules to `document.head` via `workbench/src/lib/shadow-tailwind.ts`.
   - Electron shell pages (`apps/desktop/shell/*.html`) are strictly offline; compile their Tailwind CSS locally via `npm --prefix workbench run build:shell-css` into `apps/desktop/shell/shell.css` (never load Tailwind CDN).
   - Outer `dsh` sidebar styles in `workbench/dsh/client.js` stay aligned with `.stitch/DESIGN.md` tokens.
3. **Single CSS pipeline**:
   - Keep all `workbench` styling in `workbench/src/styles/workbench.css` + Tailwind v4 utility classes; run `node scripts/check_design_tokens.mjs` (part of `make check-compliance`) to verify mechanical token, typography floor, and motion rules.
4. **Live visual verification gate**:
   - Before finishing any UI change touching `workbench/src/`, `workbench/dsh/client.js`, or `apps/desktop/shell/` (including `/implement-spec` coordinators), run `make check` and capture & inspect at least one live `ego-browser` screenshot covering the modified state(s). See `docs/agents/ui-verification.md` for isolated server launch, Shadow Root queries, and screenshot capture.
