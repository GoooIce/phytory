<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="Phytory (禾络) — local-first scientific research canvas, deterministic statistical charts, and pluggable domain packs on DeepSeek Harness">
</p>

<p align="center">
  <a href="#what-phytory-is">Overview</a> ·
  <a href="#architecture--isolation-boundaries">Architecture</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#repository-layout">Repository Layout</a> ·
  <a href="#current-status">Status</a> ·
  <a href="#security-code-signing--license">Security &amp; Signing</a> ·
  <a href="#中文简介">中文简介</a>
</p>

---

## What Phytory Is

Phytory (禾络) is an open-source, local-first research workbench built as a native Shadow DOM panel inside [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness). It gives researchers an auditable graph canvas to organize files, excerpts, questions, statistical outputs, and agent turns without embedding brittle iframes or storing model credentials in browser storage.

This repository is the **MIT-licensed universal base** of Phytory (`GoooIce/phytory`). Domain-specific schemas, private datasets, and specialized tools attach externally through declarative domain extensions rather than hardcoding into core code.

Key base capabilities implemented in this repository:

- **Native DAG research canvas (`workbench/src/`)** — React Flow canvas rendered inside a Shadow DOM root with `work` / `overview` semantic zoom tiers, lossless persisted graph updates, inline thought drafts, collapsible linear follow-up chains, quick search (`Cmd/Ctrl+K`), frames, and a right detail drawer.
- **Host-managed persistence (`workbench/dsh/workbench-state.mjs`)** — Stores canvas session associations, workspace bindings, role libraries, and unattached staging excerpts locally on the host with explicit schema versioning and fail-closed version checks.
- **Read-only local inspection (`workbench/dsh/db-probe.py`)** — Inspects SQLite databases and Parquet files natively through DuckDB (`parquet_metadata()` / `parquet_schema()`, without `pyarrow`) and reads local workspace materials without copying source data into external services.
- **Deterministic statistical charts (`pipeline/stat_charts.py`)** — Executes 10 clinical/statistical figure families (`meta_forest`, `km_survival`, `roc_curve`, `pr_curve`, `calibration_curve`, `dca_curve`, `cic_curve`, `rcs_curve`, `bland_altman`, `nomogram`) with Python baselines, SHA-256 input provenance, and reproducible scripts. `engine="auto"` always uses Python. Explicit `engine="r"` is supported only for `meta_forest` and requires local `Rscript` on PATH and its R packages; other families fail closed.
- **MIT Phytory Skills (`.dsh/skills/`)** — 29 self-contained slash skills (24 methodology + 5 research-action) registered directly into `dsh`; `/handoff` handles cross-session and cross-tool handoff.
- **OSS & boundary compliance gate (`scripts/check_base_compliance.mjs`)** — Automated static scanner verifying permissive OSI licenses across npm production dependencies and Python base packages, zero private hostnames, zero browser-persisted secrets, and zero domain hardcoding.

## Architecture & Isolation Boundaries

<p align="center">
  <img src="./assets/readme/architecture.svg" width="100%" alt="Four-layer Phytory architecture showing separation between the native UI, shared wire protocols, dsh host runtime with local compute, and optional pluggable domain packs">
</p>

1. **`dsh` owns the agent loop.** Turn execution, approvals, and tool admission live in `@deepseek-ai/dsh`. The browser workbench never creates a parallel model-calling loop.
2. **No browser-stored API secrets.** `localStorage` and `IndexedDB` store transient UI preferences only. `scripts/check_base_compliance.mjs` fails if base code reads or writes provider or judge credentials in `localStorage`.
3. **Host-controlled extension slots.** Domain packs register presets, ledger views, and isolated panels via `@phytory/workbench-protocols` and `workbench/dsh/domain-extensions.mjs` without altering base UI internals.
4. **Zero telemetry.** No analytics, crash reporters, or outbound tracking run during builds or execution.

## Quick Start

### Prerequisites

- **Node.js** `^22.19.0` or `>= 24.0.0`
- **Python** `3.13`
- **Git**

### Setup, Build, and Test

```bash
git clone https://github.com/GoooIce/phytory.git
cd phytory

# Install Node dependencies and build the Shadow DOM bundle
make workbench-install
make workbench-build

# Create .venv and install Python scientific/runtime dependencies
make setup

# Run compliance checks, protocol tests, host adapter tests, lint, workbench tests, and pytest
make check
```

`make check-python` runs `python -m ruff check --select F821 --extend-exclude vendor .` across first-party Python sources, then pytest. Vendored code remains excluded. F821 detects undefined names, including postponed annotations. The full F rule set is not enabled because the statistical engine and its tests have existing unused-code diagnostics.

### Launch the Local Workbench Web Host

With `@deepseek-ai/dsh` available (or configured via `PHYTORY_DSH_BIN` / `npx`):

```bash
python3 -m pipeline.workbench_launcher --port 3080
```

Desktop UI verification targets `1440` CSS px viewport width.

## Repository Layout

| Path | Role |
|---|---|
| [`workbench/`](workbench/README.md) | First-party React / React Flow Shadow DOM UI (`src/`), `dsh` host plugin (`dsh/`), and static brand marks (`assets/`) |
| [`packages/workbench-protocols/`](packages/workbench-protocols/package.json) | Shared host/workbench wire contracts: canvas views, scientific predictions, task control, workbench state, desktop IPC, and append-only SQLite ledger core |
| [`pipeline/`](pipeline/) | Base Python runtime modules: local launcher (`workbench_launcher.py`), neutral `dsh` overlay (`workbench_overlay.py`), statistical engine (`stat_charts.py`), and `dsh` launcher command construction |
| [`.dsh/skills/`](.dsh/skills/) | 29 MIT-licensed Phytory Skills (24 methodology + 5 research-action) |
| [`vendor/thoughtdag/`](vendor/thoughtdag/UPSTREAM.md) | Minimal MIT-attributed [ThoughtDAG](https://github.com/chenxiachan/thoughtdag) host library retained for delegated `/thoughtdag/api` routes |
| [`scripts/`](scripts/) | Compliance gate (`check_base_compliance.mjs`) |
| [`tests/`](tests/) | Python tests for `db-probe.py`, `stat_charts.py`, local `dsh` launching, overlay generation, and Ruff check coverage |

## Current Status

Phytory is split out cleanly as the standalone MIT base repository. Standalone desktop packaging (Electron shell, locked cross-platform CPython runtime, `.phytorypack` installer, and code-signed releases) is tracked incrementally after this repository initialization:

| Capability | State in this repository |
|---|---|
| Native Shadow DOM DAG workbench (`work` / `overview` zoom) | Implemented |
| Shared protocol package (`workbench-protocols`) & append-only ledger core | Implemented |
| Host-managed workbench state & DuckDB native Parquet probe | Implemented |
| Deterministic Python/R statistical chart engine (`stat_charts.py`) | Implemented |
| OSS / license / domain-isolation compliance gate & CI | Implemented |
| First-party Electron desktop shell & safeStorage vault | Implemented (`apps/desktop`); released in `v0.1.0-beta.5`; updates use manual downloads |
| Cross-platform locked Python 3.13 assembly & signed macOS/Windows installers | Implemented; released in `v0.1.0-beta.5` |

## Security, Code Signing & License

Download desktop installers manually from [GitHub Releases](https://github.com/GoooIce/phytory/releases). Before installing, compare the file's SHA-256 with `SHA256SUMS.txt` from the same release. `build-manifest.json` records final artifact hashes and signing modes; `build-provenance.json` carries the build attestation. macOS signing/notarization and Windows SignPath signing remain in the release pipeline; Windows builds without SignPath are explicitly marked `win-unsigned`. Settings shows the installed version and opens the official Releases page only when clicked. The desktop app performs no background update checks or downloads (see [ADR-0007](docs/adr/0007-manual-release-distribution-and-signing-boundary.md)).

- **Security disclosures and local-first boundaries**: [`SECURITY.md`](SECURITY.md)
- **SignPath Foundation code signing & privacy policy**: [`CODE_SIGNING_POLICY.md`](CODE_SIGNING_POLICY.md)
- **Engineering standards**: [`CODING_STANDARDS.md`](CODING_STANDARDS.md)
- **Third-party attributions**: [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)
- **License**: [`MIT License`](LICENSE)

---

## 中文简介

**Phytory（禾络）** 是一个基于 [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness) 托管的本地优先（local-first）科研工作台开源底座，以第一方 Shadow DOM 原生画布、可审计状态持久化、只读本地数据/Parquet 探测与确定性统计图表为核心能力。

- **开源与解耦边界**：本仓库为纯净 MIT 底座，不含特定课题组数据集、未发表论文草稿或私有内网配置；特定研究领域的能力通过外部 `.phytorypack` 扩展协议按 `hostContractVersion: "1.0.0"` 声明式挂载。
- **核心模块**：`workbench/` 提供三层语义缩放画布、本地材料摘录与原生插件入口；`packages/workbench-protocols/` 提供画布视图、任务控制与 append-only 账本内核；`pipeline/` 提供无领域耦合的 `dsh` 覆盖启动器与 `stat_charts.py` 确定性统计绘图引擎；`scripts/check_base_compliance.mjs` 在 CI 中门禁检查依赖许可证（npm 与 Python）、私网主机名、浏览器密钥隔离与零领域硬编码。
- **快速验证**：运行 `make workbench-install && make workbench-build && make setup && make check` 即可完成本地全量构建与测试验证。
