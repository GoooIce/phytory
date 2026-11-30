# ThoughtDAG (vendored host reference)

- Upstream: <https://github.com/chenxiachan/thoughtdag>
- Commit: `7d9ba5e3db2e5cf26bdb25c529e2c2f55b12d10f` (2026-10-21)
- Package/version: `dsh-thoughtdag@0.5.22`
- License: MIT; see [`LICENSE`](LICENSE) and [`dsh/LICENSE`](dsh/LICENSE)
- Author: Xia Chen

## Boundary in Phytory

Phytory ports the first-party native workbench UI into `workbench/src/` and the client adapter into `workbench/dsh/client.js`. This vendored tree retains the minimal MIT-attributed DeepSeek Harness host library (`dsh/lib/`) delegated by `workbench/dsh/index.mjs`, with the legacy embedded SPA runtime (`dsh/dist-app/`) removed.

## Local pruning (Issue #54, Spec #52)

Removed the legacy history-query library, its HTTP routes, tools, command and
prompt registration; the duplicate browser client; and the parallel agent
runtimes. Their host consumers, package client entry and overlay options were
removed first. The corresponding frontend history route and settings section
were also pruned, along with the unused frontend context-composition module.
Independent canvas search and highlights remain.

`dsh/lib/index.js` and the shared runtime helpers it still uses form the pruned host
implementation delegated by `workbench/dsh/index.mjs`. Desktop staging continues
to copy this vendored host tree. The active browser client is
`workbench/dsh/client.js`; agent execution continues through DeepSeek Harness.
