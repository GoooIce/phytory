# Manifest, Packaging & Dataset Slot Contract (`hostContractVersion ^2.0.0`)

Canonical validators in MIT Base:
- `apps/desktop/src/domain-packs/manifest-validator.mjs` (`validateAndVerifyPackEntries`, `buildIntegrityManifest`, `BASE_RESERVED_SYMBOLS`)
- `apps/desktop/src/domain-packs/zip-archive.mjs` (`createZipArchive`, `parseZipArchive`)
- `apps/desktop/src/domain-packs/pack-manager.mjs` (`validateDatasetRequirement`)
- `packages/workbench-protocols/src/frontmatter.mjs` (`parseFrontmatter`)
- Neutral reference implementation: `fixtures/smoke-fixture-pack/` and `scripts/build_smoke_pack.mjs`

## 1. `manifest.json` Structure

- **Identity & contract**:
  - `packId`: `/^[a-z0-9][a-z0-9-]{0,63}$/`
  - `version`: valid semver (e.g., `"1.0.0"`)
  - `compatibleHostContract`: `"^2.0.0"`
  - `pythonMinor`: **omit** unless the pack declares `sidecar` or an MCP server with `runtime: "python"`. When present, must match host managed Python minor (`"3.13"`).
- **Domain Mode (`manifest.domainMode`, replaces deprecated `workbenchExtensions.presets`)**:
  - Single object: `{ presetId, name, description, order?, basePreset: "standard" | "ptc", skillMounting: "dynamic" | "static", environmentNote? }`.
  - `environmentNote`: plain text `≤ 2,000` chars; injected only into the domain `agentPreset` scope after base ledger-isolation and approval guardrails. Use it to explain tool/skill routing so pure skill+MCP packs need zero custom `dshPlugin` JS.
- **Indexes vs inline arrays**:
  - Large packs (`> 20` skills or quick tasks): store verified relative JSON paths `skillsIndex: "indexes/skills.json"` and `quickTasksIndex: "indexes/quick-tasks.json"` (`≤ DOMAIN_INDEX_MAX_BYTES`) so `manifest.json` stays tiny during IPC/overview reads. Each entry in `indexes/skills.json` requires `"role": "research-action"`.
  - Small packs: inline `skills[]` / `quickTasks[]` or verified index files are equally validated.
- **Static symbol collision guards (`BASE_RESERVED_SYMBOLS`)**:
  - Presets: never collide with `['standard', 'ptc', 'minimal', 'cordis']`.
  - Skills: flat kebab-case `/^[a-z0-9]+(?:-[a-z0-9]+)*$/` (no `:` or `/`); never collide with base 29 reserved slash commands, `ask-*`, retired names, or enabled peer packs.
  - MCP `serverName`: `/^[A-Za-z0-9_-]{1,32}$/`, globally unique across enabled packs.
  - Every `SKILL.md` frontmatter (`name`, `description`, `disable-model-invocation` vs `invocationPolicy`) must match its manifest/index entry exactly.
  - Every `quickTasks[].entrySkill` and `conditionalSkills[].skill` must exist in the pack's declared skills (fail closed on dangling references; allow opt-in `--skip-invalid` only with an external `packaging-report.json`).

## 2. Deterministic `.phytorypack` ZIP & `integrity.sha256`

- **Archive constraints** (`zip-archive.mjs`):
  - Central-directory ZIP with UTF-8 flag (`0x0800`) so non-ASCII filenames in `references/` round-trip losslessly.
  - Deterministic entry ordering (lexicographical POSIX paths) and fixed DOS timestamps so rebuilds yield identical SHA-256 hashes.
  - Reject path traversal (`..`), backslashes, leading `/`, NUL bytes, Unix symlinks, duplicate entries, and native binaries (`.so`, `.dylib`, `.pyd`, `.dll`, `.exe`, `.node`).
  - Strip `.DS_Store` and dotfiles during collection; verify single file `≤ 64 MB` and total uncompressed `≤ 256 MB`.
- **`integrity.sha256`**:
  - Sorted lines of `<64-hex-sha256>  <posix/rel/path>\n` covering every archive file except `integrity.sha256` itself.
  - Emit build diagnostics (`packaging-report.json`, gitignored) outside the archive.
- **Single source of truth for zero-dep standalone packs**:
  - Keep domain-pack repos zero-dependency (`"dependencies": {}`) so offline CI passes without `PHYTORY_BASE_DIR`.
  - When scaffolding a new pack, derive `src/frontmatter.mjs` directly from MIT Base `packages/workbench-protocols/src/frontmatter.mjs` and the ZIP writer from `apps/desktop/src/domain-packs/zip-archive.mjs` (`createZipArchive`) rather than copying from another private pack repo.

## 3. Decoupled Read-Only Domain Dataset Slot (`dataRequirements`)

- Declare slots in `manifest.dataRequirements[]`: `{ id, required, description?, versionFile?: "knowledge/index.md", expectedSchemaVersion?, requiredFiles?, checksums? }`.
- **`versionFile` format**: Markdown YAML frontmatter (`--- ... ---`) with top-level scalar `schemaVersion` matching `expectedSchemaVersion` as an exact string (`.json` / `dataset.json` branches are removed in `2.0.0`).
- **Binding semantics**:
  - `bindDataset` rejects undeclared slots and refuses to persist failing directories; supports explicit unbind (`directoryPath: null`).
  - Optional slots (`required: false`) that are bound still validate at boot; failure omits the slot from `PHYTORY_DATASET_BINDINGS` and surfaces a degraded banner without blocking sidecar startup.
  - Large file `checksums` use streaming SHA-256.
- **Dataset repo layout**:
  - Include `knowledge/index.md` (`schemaVersion`), a machine-readable `atlas-manifest.json` (or equivalent inventory with SHA-256 checksums), upstream `LICENSE-*.txt` attribution, and a reproducible `scripts/fetch_*_dataset.mjs` supporting `--verify` (offline checksum check) and `--download`.
- **Sidecar contract (only if pack declares `sidecar`)**:
  - Host injects `PHYTORY_DATASET_BINDINGS` (UTF-8 JSON of validated slots `{ "<slotId>": { "path", "schemaVersion", "required" } }` or `{}`) and `PHYTORY_DATASET_READONLY=1`, plus `versionDir` on `sys.path` under `-I -B`.
  - External `dshPlugin` reads live sidecar state via official Cordis service `inject = ['tools', 'phytorySidecars']` (`getEndpoint`, `getBindings`, `onChanged` across 5 states: `starting`, `ready`, `restarting`, `degraded`, `stopped`).
