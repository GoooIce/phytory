# ThoughtDAG (vendored host reference)

- Upstream: <https://github.com/chenxiachan/thoughtdag>
- Commit: `7d9ba5e3db2e5cf26bdb25c529e2c2f55b12d10f` (2026-10-21)
- Package/version: `dsh-thoughtdag@0.5.22`
- License: MIT; see [`LICENSE`](LICENSE) and [`dsh/LICENSE`](dsh/LICENSE)
- Author: Xia Chen

## Boundary in Phytory

Phytory ports the first-party native workbench UI into `workbench/src/` and the client adapter into `workbench/dsh/client.js`. This vendored tree retains the minimal MIT-attributed DeepSeek Harness host library (`dsh/lib/`) delegated by `workbench/dsh/index.mjs`, with the legacy embedded SPA runtime (`dsh/dist-app/`) removed.
