---
name: build-domain-pack
description: Scaffold, implement, package, and Tier-2 verify a standalone sibling Phytory .phytorypack domain pack repository.
disable-model-invocation: true
---

Build a standalone, zero-dependency ESM sibling **Domain Pack** repository (`../phytory-<domain>-pack`) compliant with Phytory `hostContractVersion ^2.0.0`.

Before starting, read the `phytory-domain-pack` skill (`.agents/skills/phytory-domain-pack/SKILL.md`) for the four-layer boundary matrix and load only the `references/*.md` files matching this pack's active capabilities.

## Step 1: Lock Boundaries, Repo Path & License Plan

1. Confirm target sibling repo path outside `GoooIce/phytory` (e.g., `../phytory-<domain>-pack`), `packId` (kebab-case), `domainMode.presetId`, and whether an external read-only **Domain Dataset** (`datasets/<slug>/`) is needed.
2. Verify whether required capabilities live on MIT Base `main` (`ADR-0008`/`0017`–`0019`) or require **ADR-0022** (`anatomy_visualization_outpatient_tool` until merged); record the target `PHYTORY_BASE_DIR`.
3. Audit upstream asset/library licenses (prefer MIT / Apache-2.0 / BSD / CC BY 4.0; isolate any strong-copyleft external engine behind an OS process boundary with zero bundled source/binaries).

**Done when**: Pack scope, sibling repo path, capability branches (skills / quick tasks / MCP / isolated panel / dataset), and license attributions are explicit with zero edits planned for MIT Base.

## Step 2: Scaffold Guardrails First

Initialize the sibling repo with automated guardrails **before** writing domain code so no drift slips in:

1. Create `package.json` (`"private": true`, `"type": "module"`, `"dependencies": {}`) with scripts: `build:pack`, `lint`, `test`, `check` (`npm run lint && npm test`), `install-hooks`, and `smoke:tier2` (plus `fetch:dataset` / `test:live-api` when applicable).
2. Create `.gitignore` ignoring `dist/`, `node_modules/`, `packaging-report.json`, and `.DS_Store`.
3. Add `scripts/check_hygiene.mjs` + `tests/hygiene.test.mjs` enforcing:
   - `node --check` on every `.mjs` under `src/`, `scripts/`, `tests/`, and `pack/` (skipping `vendor/`).
   - Zero git-tracked `dist/`, `node_modules/`, `*.phytorypack`, `packaging-report.json`, or `.DS_Store`.
   - Zero personal paths (`/Users/<user>/`, `/home/<user>/`, `C:\Users\<user>\`) or private network hosts (`192.168.*`, private remote endpoints).
   - Zero external CDN URLs inside `pack/panel/` (when the pack includes an isolated panel).
   - Presence of `.githooks/pre-push` and `.github/workflows/ci.yml`.
4. Add `.githooks/pre-push` (unsetting `GIT_DIR` / `GIT_WORK_TREE` / `GIT_INDEX_FILE` / `GIT_COMMON_DIR` / `GIT_OBJECT_DIRECTORY` / `GIT_ALTERNATE_OBJECT_DIRECTORIES` and running `npm run check`), run `npm run install-hooks` immediately, and add `.github/workflows/ci.yml` running `npm run check` on Node 22.
5. Create pack-scoped `docs/GLOSSARY.md` for domain-specific terminology (never write domain terms into MIT Base `GLOSSARY.md`).

**Done when**: `npm run lint`, `git config --get core.hooksPath` (`=== .githooks`), and `tests/hygiene.test.mjs` all pass in the new repo.

## Step 3: Implement Pack Components & Standalone Packager

Read the relevant `phytory-domain-pack/references/*.md` files for active branches, then implement with TDD:

- **Shared zero-dep infrastructure**: Derive `src/frontmatter.mjs` from MIT Base `packages/workbench-protocols/src/frontmatter.mjs` and `src/zip-writer.mjs` from `apps/desktop/src/domain-packs/zip-archive.mjs` (`createZipArchive`); build deterministic `src/packager.mjs` + `scripts/build_<domain>_pack.mjs` generating `dist/<packId>-<semver>.phytorypack` and gitignored `packaging-report.json`.
- **Skills & Quick Tasks** (`references/mcp-and-skills.md`): Author `pack/skills/<name>/SKILL.md` (exact kebab-case frontmatter parity) and `pack/quick-tasks.json` (zero dangling skill refs; set `redactionGate: true` on sensitive tasks if targeting ADR-0022); set `manifest.domainMode.environmentNote` (`≤ 2,000` chars) so pure skill/MCP packs need 0 lines of `dshPlugin`.
- **Local `stdio` MCP Server** (`references/mcp-and-skills.md`): Single-file zero-dep Node ESM under `src/mcp/`, dual NDJSON + `Content-Length` framing, static `declaredTools`, `provenance: "external/not_evidence"`, bounded payloads & Mock-HTTP resilience tests.
- **Offline Isolated Panel** (`references/isolated-panel-and-assets.md`): Bundle third-party libs into `pack/panel/vendor/` (zero CDN), implement opaque-origin `"null"` `postMessage` (`event.source === window.parent`, `targetOrigin: '*'`), keep `report.id === manifest.reportPresets[].id`, and consume `assetBases` from `phytory:panel-init`.
- **External Read-Only Dataset** (`references/manifest-and-packaging.md`): Populate `datasets/<slug>/knowledge/index.md` (`schemaVersion` frontmatter), checksum manifest, `LICENSE-*.txt`, and reproducible `scripts/fetch_*_dataset.mjs` (`--verify` & `--download`).

**Done when**: All unit tests (`packager`, `mcp`, schema/panel, `hygiene`) pass offline with `PHYTORY_BASE_DIR` unset.

## Step 4: Build Deterministic Archive & Self-Verify Contract

1. Run `npm run build:pack` twice and verify byte-identical SHA-256 output, zero `.DS_Store` entries, zero symlinks, and zero dangling references in `packaging-report.json`.
2. Validate the built `.phytorypack` against MIT Base `parseZipArchive` and `validateAndVerifyPackEntries` in `tests/tier2_e2e_smoke.test.mjs`.

**Done when**: Deterministic rebuild matches byte-for-byte and passes MIT Base manifest + `integrity.sha256` validation with 0 errors.

## Step 5: Tier 2 Isolated-Host E2E & Live Preview Verification

1. Run `npm run check` (offline hygiene + unit suite) — must pass with `0` violations and `0` failures.
2. Run `PHYTORY_BASE_DIR=<abs-phytory-path> npm run smoke:tier2` (plus `--live-api` if the pack queries public APIs) and confirm every Tier 2 check in `references/tier2-verification-and-preview.md` passes.
3. For packs with UI / isolated panels / quick tasks, launch live preview via MIT Base `node scripts/preview_domain_pack.mjs --pack ... [--bind ...]` and verify visually in `ego-browser` (inspect every screenshot via `read_file`, then terminate the daemon and close the temporary browser space).
4. Verify `git status` is clean of untracked artifacts (`dist/`, `packaging-report.json`, `.DS_Store`) and MIT Base repo working tree is untouched.

**Done when**: Offline `npm run check`, Tier 2 `smoke:tier2`, and live visual checks (when applicable) all pass and temporary processes/directories are cleaned up.
