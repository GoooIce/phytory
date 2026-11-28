# Workbench Provenance

The native workbench is the first-party Phytory UI (`workbench/src/`) and DeepSeek Harness client adapter (`workbench/dsh/`) derived from ThoughtDAG 0.5.22.

- Upstream: <https://github.com/chenxiachan/thoughtdag>
- Upstream commit: `7d9ba5e3db2e5cf26bdb25c529e2c2f55b12d10f` (2026-10-21)
- Upstream package: `dsh-thoughtdag@0.5.22`
- License: MIT (see [`LICENSE`](LICENSE), [`../LICENSE`](../LICENSE), and [`../vendor/thoughtdag/LICENSE`](../vendor/thoughtdag/LICENSE))

## Architecture Boundary

- `workbench/src/` is built into `workbench/dist/workbench.mjs` via Vite and mounted inside a first-party Shadow DOM panel (`unmountWorkbench()` retains module-level store state across panel switches).
- `workbench/dsh/index.mjs` delegates the core HTTP routes (`/thoughtdag/api/...` and `/thoughtdag/workbench.mjs`) to the frozen vendor host runtime (`vendor/thoughtdag/dsh/lib/index.js`) while adding local persistence (`workbench-state.mjs`, `shared-canvases.mjs`), read-only inspection (`db-probe.mjs`, `db-probe.py`), deterministic chart tools (`analysis-chart-tool.mjs`, `stat-chart-tool.mjs`), skills (`skills.mjs`), and declarative domain-extension discovery (`domain-extensions.mjs`).
- `workbench/dsh/client.js` registers the single `native-workbench` main panel and native sidebar shell (`sidebar` + `sidebar.workspaces`).
- `packages/workbench-protocols/` defines the shared host/workbench wire contracts, task control, consultation/opportunity schemas, review snapshots, and append-only ledger core.
