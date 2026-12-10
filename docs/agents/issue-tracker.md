# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues. Use the `gh` CLI for all operations.

## Conventions

- **Create an issue**: `gh issue create -R GoooIce/phytory --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: `gh issue view -R GoooIce/phytory <number> --json number,title,body,labels,comments`.
- **List issues**: `gh issue list -R GoooIce/phytory --state open --json number,title,labels,assignees,updatedAt` with appropriate `--label` and `--state` filters. Expand individual issue bodies or comments on demand with `gh issue view -R GoooIce/phytory <number> --json number,title,body,labels,comments` so large `wayfinder:map` issues stay out of list output.
- **Make an issue a sub-issue of a parent**: `gh issue create -R GoooIce/phytory --parent <parent> ...`, or `gh issue edit -R GoooIce/phytory <parent> --add-sub-issue <child>` afterwards (`gh` 2.94+). Older `gh`: `gh api --method POST repos/GoooIce/phytory/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>` (database id, as in **Blocking** below). Without sub-issues, put `Part of #<parent>` at the top of the child body.
- **Blocking**: GitHub's **native issue dependencies**, the canonical, UI-visible representation. Add an edge with `gh issue create -R GoooIce/phytory --blocked-by <n>,<n> ...` or `gh issue edit -R GoooIce/phytory <child> --add-blocked-by <blocker>` (`gh` 2.94+). Older `gh`: `gh api --method POST repos/GoooIce/phytory/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where `<blocker-db-id>` is the blocker's numeric **database id** (`gh api repos/GoooIce/phytory/issues/<n> --jq .id`, _not_ the `#number` or `node_id`). Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Count open blockers**: `gh api repos/GoooIce/phytory/issues/<n> --jq .issue_dependencies_summary.blocked_by` (open blockers only; 0 means startable). `gh issue view -R GoooIce/phytory <n> --json blockedBy` also lists closed blockers, so filter it: `--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`.
- **Comment on an issue**: `gh issue comment -R GoooIce/phytory <number> --body "..."`
- **Apply / remove labels**: `gh issue edit -R GoooIce/phytory <number> --add-label "..."` / `--remove-label "..."`
- **Close**: post the explanation with `gh issue comment -R GoooIce/phytory <number> --body "..."`, then `gh issue close -R GoooIce/phytory <number>`. On an already-closed issue, `gh issue close -R GoooIce/phytory --comment` drops the comment and still exits 0.
  - When a PR fixes or supersedes an existing open issue, include `Closes #<n>` in the PR body (or comment and close immediately upon merge).
  - When closing a `/to-spec` spec issue, comment on and close its source `wayfinder:map` issue once all child tickets are closed.

Always pass `-R GoooIce/phytory` (or `--repo GoooIce/phytory`) on `gh issue` / `gh pr` commands and `repos/GoooIce/phytory/...` on `gh api` paths; isolated `Workspace: "share"` worktrees do not carry git remotes, so `gh` requires an explicit repository target.

File issues only into `GoooIce/phytory` (never into an upstream fork parent or `mattpocock/skills`); explicit `-R GoooIce/phytory` keeps every command pinned to this repo.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

GitHub shares one number space across issues and PRs, so a bare `#42` may be either: resolve with `gh pr view -R GoooIce/phytory 42` and fall back to `gh issue view -R GoooIce/phytory 42`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue create -R GoooIce/phytory --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (see **Make an issue a sub-issue of a parent**). Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: see **Blocking** under Conventions.
- **Frontier query**: list the map's open children (`gh issue list -R GoooIce/phytory --state open`, scoped to the map's sub-issues / task list), drop any with an open blocker (see **Count open blockers**, or an open issue in the `Blocked by` line) or an assignee; first in map order wins.
- **Claim**: `gh issue edit -R GoooIce/phytory <n> --add-assignee @me`, the session's first write.
- **Resolve**: `gh issue comment -R GoooIce/phytory <n> --body "<answer>"`, then `gh issue close -R GoooIce/phytory <n>`, then append a context pointer (gist + link) to the map's Decisions-so-far.
