# Tier 2 Verification, `DomainPackController` API & Live Preview

## 1. Exact `DomainPackController` API Signatures

Source of truth: `apps/desktop/src/domain-packs/controller.mjs` and `apps/desktop/src/paths.mjs`. Always pass object arguments and a configured `dirs` object (never positional strings):

```js
import { resolveDesktopPaths } from '<PHYTORY_BASE_DIR>/apps/desktop/src/paths.mjs';
import { createDomainPackController } from '<PHYTORY_BASE_DIR>/apps/desktop/src/domain-packs/controller.mjs';

const dirs = resolveDesktopPaths({ env: { ...process.env, PHYTORY_DATA_DIR: tempRoot } }); // { dataDir, packagesDir, dshHomeDir, ... }
const ctrl = createDomainPackController({ dirs });

await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
const imp = await ctrl.importArchive({ archivePath, confirmed: true }); // { ok, packId, activeVersion, pendingRestart }
if (!imp.ok) throw new Error(JSON.stringify(imp));

// Optional: bind validated read-only dataset slot(s)
const bound = await ctrl.bindDataset({ packId: imp.packId, requirementId: 'my-slot', directoryPath: datasetDir });
if (!bound.ok) throw new Error(JSON.stringify(bound));

// Re-run boot precheck so overlay picks up newly imported pack & bindings
await ctrl.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
const overlay = ctrl.getOverlayContribution(); // { domainExtensions, extraPatches, domainPackBindings }
```

Common pitfalls eliminated by using this exact sequence:
- `importArchive(path)` fails with `ERR_ARCHIVE_PATH_INVALID` — must be `importArchive({ archivePath, confirmed: true })`.
- Omitting `{ dirs }` fails with `DomainPackController directories are not configured`.
- The overlay method is `getOverlayContribution()` (not `buildOverlayContribution`), and only reflects installed packs after `prepareForBoot(...)`.

## 2. Two-Tier Verification Matrix

| Tier | Where It Runs | Scope & Guardrails |
| :--- | :--- | :--- |
| **Tier 1 (MIT Base Offline CI)** | `GoooIce/phytory` (`make check` / `make check-live`) | Neutral `fixtures/smoke-fixture-pack.phytorypack` (`^2.0.0`), compliance gate (`check_base_compliance.mjs`), protocol/desktop/dsh/workbench suites, live Electron `ELECTRON_RUN_AS_NODE=1` smoke. |
| **Tier 2 (Pack Repo Offline + Opt-In Live)** | Sibling repo `phytory-<domain>-pack` (`npm run check`, `PHYTORY_BASE_DIR=... npm run smoke:tier2`) | Hygiene gate (`node --check`, no tracked `dist/` / `*.phytorypack` / `packaging-report.json` / `.DS_Store`, no personal paths / private hosts / panel CDN, `.githooks/pre-push` + `.github/workflows/ci.yml` present), deterministic packager unit tests, isolated temp `PHYTORY_DATA_DIR` E2E against real MIT Base modules, and optional `--live-api` probe. |

### Tier 2 Isolated-Host E2E Checklist (`tests/tier2_e2e_smoke.test.mjs`)
1. Clean skip when `PHYTORY_BASE_DIR` (or external source env var) is unset, so standalone `npm test` in CI runs green offline.
2. Build `.phytorypack`, verify ZIP + `integrity.sha256` with MIT Base `parseZipArchive` + `validateAndVerifyPackEntries`, import via `createDomainPackController`, bind real datasets (if any), and assert zero dangling skill/quick-task refs.
3. Boot isolated host under `ELECTRON_RUN_AS_NODE=1` (when Electron binary is present, else `process.execPath`): verify static capability counts with **0** MCP subprocesses spawned at boot, preset catalog isolation (`standard` has 0 domain skills/quick tasks/MCP tools).
4. If pack has dynamic skills / quick tasks: test 0 turn-1 `<available_skills>`, Stage-1 batching + Stage-2 injection without mutating prompt or calling `ctx.skills.invalidate()`, quick-task narrow pool + timeout fail-open, and `0o600` redacted audit log.
5. If pack has `mcpServers`: verify lazy spawn on `agent/created`, every declared read-only tool returns `provenance: "external/not_evidence"` with `0` approval prompts, undeclared tool & cross-preset calls fail closed to `{ kind: "ask" }`, resilience (timeout/429/circuit breaker/truncation/zero-key) via deterministic local Mock HTTP, and clean OS PID reap on agent disposal.
6. If pack has `isolatedPanels` + datasets (ADR-0022): test `Origin: null` asset fetch for panel, declared dataset slot, and workspace scenes, plus fail-closed `403`/`404` on traversal, symlink, and undeclared slots.

## 3. Single-Command Live Browser Preview (`ego-browser`)

Do not hand-write ad-hoc `node -e` overlay scripts. Use MIT Base's neutral preview runner from the `phytory` repo root (build workbench bundle first if changed: `npm --prefix workbench run build`):

```bash
rtk bypass node scripts/preview_domain_pack.mjs \
  --pack /abs/path/to/dist/<packId>-<semver>.phytorypack \
  --bind <slotId>=/abs/path/to/dataset-dir \
  --port 3095
```

- Read `docs/agents/ui-verification.md` before writing `ego-browser` scripts (covers Shadow Root `[data-workbench-root]` querying, non-Playwright API, single-use `?token=` handling, and clearing stale `127.0.0.1` loopback cookies via `Storage.clearDataForOrigin`).
- Run as a background daemon (`WaitMsBeforeAsync: 5000`, `IsDaemon: true`), read the printed `dsh web: http://127.0.0.1:<port>/?token=...` URL from stdout/log, and inspect in `ego-browser`. On `main`, `preview_domain_pack.mjs` previews preset/skills/quick-tasks only; live `<iframe src="/domain-packs/<packId>/*">` rendering requires an ADR-0022 host build (`anatomy_visualization_outpatient_tool` until merged).
- Always inspect every captured screenshot with `read_file` before reporting done.
- When finished, stop the background task (which cleans its temp `PHYTORY_DATA_DIR` / `dsh-home`) and finish the temporary `ego-browser` task space.
