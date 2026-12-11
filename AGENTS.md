## Agent skills & repo layout

- **Source roots** (search these directly; `workbench/` and `apps/desktop/` contain `node_modules/`): `workbench/src`, `workbench/dsh`, `apps/desktop/src`, `packages/workbench-protocols/src`, `pipeline`, `scripts`, `tests`.
- **dsh host runtime contracts**: local `dsh` packages live at `.build/dsh-runtime/node_modules/@deepseek-ai/` (gitignored; search with `grep -rn --exclude='*.map' <pattern> .build/dsh-runtime/node_modules/@deepseek-ai/`).
- **Workbench lint, typecheck & single-file tests**: run `make workbench-lint` or `npm --prefix workbench run <script>` (or run from `workbench/`); run a single `.test.ts` file with `npm --prefix workbench run test:file -- src/lib/<file>.test.ts` (instead of `npm test`, which runs all suites); `npm --prefix workbench exec` keeps repo-root CWD so relative `src/...` globs miss files.
- **Verification tiers**: use `scripts/verify.mjs` (`make check-fast`, `make check`, `make check-live`, or `node scripts/verify.mjs --stage <name>`).
- **Runtime vs. agent skills**: `.dsh/skills/` holds Phytory end-user runtime skills; coding-agent workflow skills (including `disable-model-invocation` workflows such as `/to-spec`, `/to-tickets`, `/implement-spec`, and `/retro`) load from the user's global agent skills directory.
- **Secondary worktrees**: run `make worktree-deps` once inside a fresh `git worktree` / `Workspace: "share"` checkout to symlink `workbench/node_modules`, `apps/desktop/node_modules`, `.venv`, and `.build/dsh-runtime` from the main checkout when lockfiles match.
- **Live browser UI verification** (Shadow Root selectors, `ego-browser` non-Playwright API, `dsh web` single-use token & loopback cookie cleanup, external `.phytorypack` preview): read `docs/agents/ui-verification.md`.

### Issue tracker

Issues and specs are tracked in GitHub Issues (`GoooIce/phytory`) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five canonical triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.

### UI Design & Visual Prototypes

UI design, Stitch visual prototypes, and interactive HTML decision comparators follow `.agents/rules/stitch-workflow.md` (design source of truth in `.stitch/DESIGN.md`, `.stitch/SITE.md`, `.stitch/metadata.json`).

### Subagent & Model Tiers

Match subagent cost to task scope: use `flash_lite` (or Gemini 4 Hydrogen) for disposable interactive HTML comparators and trivial single-file tasks; keep multi-file code slices on `inherit` (Gemini 4 Neon), Orchestrator, or `/swarm` (Gemini 4 Carbon is the heavy long-horizon tier, not a lightweight tier).
