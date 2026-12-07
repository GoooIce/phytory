---
name: phytory-domain-pack
description: Architecture boundaries, hostContractVersion ^2.0.0 contracts, MCP/skill rules, isolated-panel protocols, and Tier 2 verification for Phytory .phytorypack domain packs. Use when designing, grilling, reviewing, or troubleshooting a domain pack, read-only domain dataset package, domain MCP server, isolated panel, or deciding whether a capability belongs in MIT Base versus an external pack.
---

Reference for designing, reviewing, and wiring Phytory `.phytorypack` **Domain Packs** and decoupled read-only **Domain Datasets**. Every rule here reflects accepted ADRs (`ADR-0008`, `ADR-0017`, `ADR-0018`, `ADR-0019`) and the pending **ADR-0022** contract (currently on branch `anatomy_visualization_outpatient_tool`, pending merge to `main`).

## 1. Four-Layer Boundary Matrix

Keep vertical discipline logic, datasets, and non-permissive tools strictly outside Phytory MIT Base:

| Layer | Location | License / Privacy Boundary | Owns |
| :--- | :--- | :--- | :--- |
| **MIT Base** | `GoooIce/phytory` | Permissive OSI (MIT-compatible); zero domain hardcodes, zero personal paths, zero unapproved remote hosts (`scripts/check_base_compliance.mjs`). | Domain-neutral kernel (`hostContractVersion ^2.0.0`), `dsh` `agentPreset` scoping, dynamic skill mounting, managed MCP allowlist/approvals, isolated panel bridge, neutral `fixtures/smoke-fixture-pack/`. |
| **Domain Pack** | Sibling repo `../phytory-<domain>-pack` -> `dist/<packId>-<semver>.phytorypack` | Zero-dep ESM (`"dependencies": {}`); offline assets only (zero CDN); pack-scoped `docs/GLOSSARY.md` (never write domain terms into MIT Base `GLOSSARY.md`). | `manifest.json`, `integrity.sha256`, `skills/`, `indexes/`, `quick-tasks`, local Node/Python `stdio` MCP, offline `panel/` bundle, optional `dshPlugin` / `sidecar`. |
| **Domain Dataset** | External read-only dir mounted to a `dataRequirements` slot | Open attribution (prefer CC BY 4.0 / CC0; avoid ShareAlike contamination when mixing layers). Entry: `knowledge/index.md` with YAML frontmatter `schemaVersion`. | Large static corpora, reference 3D `.glb` atlases, dictionaries, lookup databases, checksums, and reproducible fetch/verify scripts. |
| **External Process** | User-installed CLI/MCP outside `.phytorypack` | Strict OS process isolation for strong-copyleft tools (e.g., external CAD/CSG engines). | Optional export/compute invoked declaratively via skills or plans; zero copyleft source or binaries bundled in MIT Base or pack. |

**Clinical / sensitive-data invariants**:
- Isolate sensitive longitudinal cases as **one de-identified case = one local workspace** (reuses workspace root boundary; no fourth host entity).
- Keep raw patient/sensitive imagery local-only for side-by-side display; send only human-confirmed de-identified parameters to external models.
- Label external API / MCP lookups `external/not_evidence`; never write them into frozen datasets or human-decision ledgers.
- For clinical/draft deliverables, forbid automated prescription dosing and direct HIS/EMR writeback; require clinician review and sign-off.

## 2. Capability Selection (Prefer Declarative, Zero-Glue)

Choose the lightest mechanism that fits the workflow:

| Need | Preferred Mechanism | Avoid |
| :--- | :--- | :--- |
| Mode switch + prompt rules + skills | `manifest.domainMode` (`basePreset: "standard" \| "ptc"`, `skillMounting: "dynamic" \| "static"`, `environmentNote ≤ 2,000` chars) -> **0-line `dshPlugin`**. | Custom `dshPlugin` glue solely for system prompts, or hardcoding a base nav tab. |
| Structured lookup / schema validation / public APIs | Single-file zero-dep Node `stdio` MCP in `manifest.mcpServers` (`runtime: "node"`, `readOnly: true`, static `declaredTools`). Omits `pythonMinor` coupling. | Wrapping every endpoint in a Python HTTP sidecar or exposing 50+ micro-tools (keep 5–15 coarse tools per pack). |
| Rich interactive 2D/3D visual panel | Offline `isolatedPanels` / `reportPresets` (`<iframe sandbox="allow-scripts">`) + bundled vendor JS (zero CDN) + **ADR-0022** Confined Asset Routes. | Always-on Python HTTP sidecar just to serve static `.glb`/images, or multi-WebGL canvases inside Canvas Mode cards. |
| Heavy local Python computation | Managed Python `sidecar` (`manifest.pythonMinor` required, reads `PHYTORY_DATASET_BINDINGS` + `PHYTORY_DATASET_READONLY=1`). | Bundling native `.so`/`.dylib`/`.dll`/`.pyd` binaries inside `.phytorypack`. |

## 3. Contract Baseline Status

- **Merged on `main` (`hostContractVersion 2.0.0`)**: `ADR-0008`, `ADR-0017`, `ADR-0018`, `ADR-0019` — `manifest.domainMode`, `skillsIndex`/`quickTasksIndex`, zero-copy `skills/`, two-stage dynamic mounting, `manifest.mcpServers` (`declaredTools` + write-only `optionalCredentials`), `knowledge/index.md` YAML frontmatter `schemaVersion`, `phytorySidecars` 5-state service, `pythonMinor` exemption for non-Python packs.
- **Pending merge on `anatomy_visualization_outpatient_tool` (`ADR-0022`)**: extended `PANEL_MIME_TYPES` (`.glb`/`.gltf`/`.bin`/`.wasm`/`.jpg`/`.jpeg`/`.webp`), Confined Asset Routes (`datasets/<slotId>/*`, `workspace/<workspaceId>/*`, `.phytory/scenes/*.json`), Workspace Report Stage Presentation Mode (`phytory:stage-presentation` + `Escape`), and Local Redaction Gate (`quickTasks[].redactionGate: true` + audience export default zero raw media). Verify target `PHYTORY_BASE_DIR` includes `ADR-0022` before relying on those fields.

## 4. Branch References (Load Only What Applies)

Read the reference matching your active task branch:

- **Manifest, indexes, ZIP archive, dataset slot, or packager design** -> [`references/manifest-and-packaging.md`](references/manifest-and-packaging.md)
- **Node `stdio` MCP server, `declaredTools`, credentials, dynamic skills, or quick tasks** -> [`references/mcp-and-skills.md`](references/mcp-and-skills.md)
- **Offline `isolated-panel`, `postMessage` bridge, View Replay, or ADR-0022 confined assets / presentation / redaction gate** -> [`references/isolated-panel-and-assets.md`](references/isolated-panel-and-assets.md)
- **Tier 1 / Tier 2 E2E smoke tests, `DomainPackController` API, or live `ego-browser` preview** -> [`references/tier2-verification-and-preview.md`](references/tier2-verification-and-preview.md)

## 5. Tooling & Session Hygiene

- Use Node ESM (`node --input-type=module <<'JS'` or `scripts/*.mjs`) or MIT Base's `.venv/bin/python` (3.13) for pack/asset scripts; skip macOS system `/usr/bin/python3` (3.9) to avoid f-string and stdlib version drift.
- Separate MIT Base contract implementation from external sibling domain-pack creation across sessions (or run `/compact` between phases) so review and visual-iteration turns stay below context-compaction thresholds.
