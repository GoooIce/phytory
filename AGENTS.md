## Agent skills & repo layout

- **Source roots** (search these directly; `workbench/` and `apps/desktop/` contain `node_modules/`): `workbench/src`, `workbench/dsh`, `apps/desktop/src`, `packages/workbench-protocols/src`, `pipeline`, `scripts`, `tests`.
- **Runtime vs. agent skills**: `.dsh/skills/` holds Phytory end-user runtime skills, not coding-agent workflow skills.
- **Secondary worktrees**: run `make worktree-deps` once inside a fresh `git worktree` / `Workspace: "share"` checkout to symlink `workbench/node_modules`, `apps/desktop/node_modules`, and `.venv` from the main checkout when lockfiles match.

### Issue tracker

Issues and specs are tracked in GitHub Issues (`GoooIce/phytory`) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five canonical triage labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.

### UI Design (Stitch primary workflow)

UI design and redesign follow **Google Stitch** as the primary upstream workflow. Design source of truth lives in `.stitch/DESIGN.md`, `.stitch/SITE.md`, and `.stitch/metadata.json`. See `.agents/rules/stitch-workflow.md`.

### Visual decisions & prototypes

When presenting UI, layout, or interaction decisions to the user (such as during `/grill-with-docs` or spec trade-offs):
- Dispatch a `flash_lite` (Gemini 4 Carbon / fast lightweight) subagent to build a compact interactive HTML (`generative_ui`) widget so the user can compare options visually and interactively.
- Use **Google Stitch** proactively to generate visual screen prototypes for design alignment before coding.
