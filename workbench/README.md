# Phytory Workbench

First-party native Shadow DOM workbench for Phytory (`workbench/src/`) and its DeepSeek Harness plugin (`workbench/dsh/`). Desktop viewport acceptance runs at `1440` CSS px width.

## Modules

- `dsh/` — DeepSeek Harness server plugin (`dsh/index.mjs`) and native browser panel/sidebar adapter (`dsh/client.js`). Serves `/thoughtdag/workbench.mjs`, host-managed state (`/thoughtdag/api/workbench/state/*`), shared canvases, read-only local material & DuckDB/Parquet inspection (`db-probe.mjs`, `db-probe.py`), deterministic statistical chart tools (`stat-chart-tool.mjs`, `analysis-chart-tool.mjs`), academic skill discovery (`skills.mjs`), and pluggable domain-extension descriptors (`domain-extensions.mjs`).
- `src/main.tsx` & `src/App.tsx` — Shadow DOM mount (`mountWorkbench`), two-level primary/ledger navigation shell, and route error boundary (`RouteBoundary.tsx`).
- `src/canvas/` — React Flow DAG canvas with `work` / `overview` semantic zoom tiers, inline consultation drafts, collapsible linear chains, context/material cards, frames, quick search (`⌘K`), right detail drawer, and presentation mode.
- `src/lib/` — Graph semantics, column-tree layout, lossless persisted envelope encode/decode, audit bundles, and host bridge (`host-bridge.ts`, `workbench-state-contract.mjs`).
- `src/figures/` — Deterministic statistical figure views (`ForestPlot`, `MetaForestChart`, `InteractiveNomogram`, `FlintChartCard`, `AnalysisChartSurface`, and `PublicationFigureViewer`).

## Build and Test

```bash
npm --prefix workbench ci
npm --prefix workbench run lint
npm --prefix workbench test
npm --prefix workbench run build
```

Built output writes `workbench/dist/workbench.mjs` (gitignored).
