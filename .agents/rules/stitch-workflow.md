# Phytory Stitch UI Workflow

All UI work in `phytory` uses **Google Stitch** as the primary upstream design workflow.

## Scope (Domain-Neutral Base Workbench)

- Base `workbench` 3 views: `canvas` (mind-map + agent branching canvas), `sessions` (session directory + read-only agent trace & approvals), `settings` (`aux` — models, role templates, local `.phytorypack` domain packs, backup & diagnostics).
- Default top header tabs are strictly **`画布` + `设置`** (an optional `扩展面板` tab appears dynamically only when an installed `.phytorypack` registers an `isolatedPanelUrl` or custom component; no built-in domain ledger or human-attestation UI lives in the MIT base).
- Electron desktop shell 2 pages: `apps/desktop/shell/loading.html`, `apps/desktop/shell/recovery.html`.

## Source of Truth

- `.stitch/DESIGN.md` — Desktop workbench design system (tailored `stitch-taste-design`: warm archival paper `#FAF9F6`, charcoal ink `#18181B`, single low-saturation botanical forest green accent `#1F5E4B`, `Geist` + `Geist Mono` + `PingFang SC`, density 6–7/10, radii 6–10px, tabular monospace numbers, no purple/neon, no marketing hero clichés).
- `.stitch/SITE.md` — Application surface map, Stitch project ID, and view roadmap.
- `.stitch/metadata.json` — Synced Stitch project & screen IDs.
- Large temporary captures (`.stitch/designs/`, `.stitch/extracted/`, `.stitch/live-url-screenshot.png`) are gitignored.

## Engineering Rules

1. **Design first in Stitch**: Check `.stitch/DESIGN.md` and `.stitch/metadata.json`, generate/edit/explore variants in Stitch with strictly domain-neutral content, and inspect downloaded screenshots before coding.
2. **Pure Tailwind v4 (no `shadcn/ui`)**:
   - Design tokens live in `workbench/src/styles/tailwind-tokens.css` (`@theme`) and mirror `.stitch/DESIGN.md`.
   - `workbench` renders inside an open Shadow Root (`workbench/src/main.tsx`). Tailwind v4 stylesheets injected into the Shadow Root must hoist `@property` rules to `document.head` via `workbench/src/lib/shadow-tailwind.ts`.
   - Electron shell pages (`apps/desktop/shell/*.html`) are strictly offline; compile their Tailwind CSS locally via `npm --prefix workbench run build:shell-css` into `apps/desktop/shell/shell.css` (never load Tailwind CDN).
   - Outer `dsh` sidebar styles in `workbench/dsh/client.js` stay aligned with `.stitch/DESIGN.md` tokens.
3. **Zero dual-CSS coexistence**:
   - All `workbench` styling compiles through `workbench/src/styles/workbench.css` + Tailwind v4 utility classes; legacy hand-written CSS files are deleted cleanly on `stitch-redesign`.
4. **Visual verification**:
   - Verify rendered pages with the local `ego-browser` skill (`make web` / `make desktop-dev`) and run `make check` before finishing.
