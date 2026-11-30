# Phytory Stitch UI Workflow

All UI work in `phytory` uses **Google Stitch** as the primary upstream design workflow.

## Scope

- `workbench` 5 primary views: `canvas`, `evidence`, `hypotheses`, `sessions`, `settings` (`aux`)
- Electron desktop shell 2 pages: `apps/desktop/shell/loading.html`, `apps/desktop/shell/recovery.html`

## Source of Truth

- `.stitch/DESIGN.md` — Desktop research-workbench design system (tailored `stitch-taste-design`: neutral warm paper `#FAF9F6`, charcoal ink `#18181B`, single low-saturation botanical forest-green accent `#1F5E4B`, `Geist` + `Geist Mono` + `PingFang SC`, density 6–7/10, radii 6–10px, tabular monospace numbers, no marketing hero / 2.5rem pill-card clichés, no purple/neon).
- `.stitch/SITE.md` — Application surface map, Stitch project ID, and view roadmap.
- `.stitch/metadata.json` — Synced Stitch project & screen IDs.
- Large temporary captures (`.stitch/designs/`, `.stitch/extracted/`, `.stitch/live-url-screenshot.png`) are gitignored.

## Engineering Rules

1. **Design first in Stitch**: Before creating or redesigning a view, check `.stitch/DESIGN.md` and `.stitch/metadata.json`, generate/edit/explore variants in Stitch, and inspect downloaded screenshots before coding.
2. **Pure Tailwind v4 (no `shadcn/ui`)**:
   - Design tokens live in `workbench/src/styles/tailwind-tokens.css` (`@theme`) and mirror `.stitch/DESIGN.md`.
   - `workbench` renders inside an open Shadow Root (`workbench/src/main.tsx`). Any Tailwind v4 stylesheet injected into the Shadow Root must hoist `@property` rules to `document.head` via `workbench/src/lib/shadow-tailwind.ts`.
   - Electron shell pages (`apps/desktop/shell/*.html`) are strictly offline; compile their Tailwind CSS locally via `npm --prefix workbench run build:shell-css` into `apps/desktop/shell/shell.css` (never load Tailwind CDN).
   - Outer `dsh` sidebar styles in `workbench/dsh/client.js` must stay aligned with `.stitch/DESIGN.md` tokens.
3. **No long-term dual-CSS coexistence**:
   - Existing `workbench/src/styles.css` and legacy feature CSS remain untouched until the dedicated full-workbench overhaul branch (`stitch-redesign`), where all 5 workbench views are rewritten to pure Tailwind and legacy hand-written CSS is deleted together.
4. **Visual verification**:
   - Verify rendered pages with the local `ego-browser` skill (or `make desktop-dev` / `make web`) and run `make check` before finishing.
