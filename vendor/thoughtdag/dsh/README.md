# dsh-thoughtdag (genieyumi native workbench host)

This directory is the DeepSeek Harness plugin half of the genieyumi native
workbench. It is derived from [ThoughtDAG](https://github.com/chenxiachan/thoughtdag)
0.5.22 (MIT); the active UI is the first-party `workbench/` tree, not the
vendored SPA.

The plugin serves one first-party ESM bundle and one session/model bridge on the
existing DSH web server (no second process, no second port). The client half
registers a single **工作台 / Workbench** entry in the harness sidebar and the
host's `main` panel. There is no embedded document, no iframe, no static SPA
directory and no canvas `postMessage` bridge.

## What works

- One `工作台` / `Workbench` sidebar entry, mounted through `sidebar.panellist`
  plus the root `main` slot; it follows the host's language and theme.
- The panel dynamically imports `/thoughtdag/workbench.mjs`; a missing bundle
  returns a 404 with the build command.
- Session handoff is a same-page function:
  `window.__dshThoughtDAGHost.openSession(sessionId)`. It opens the session in
  the host chat and returns the main column to it; the workbench never becomes a
  second chat.
- The bridge is Host-header fenced (localhost/127.0.0.1 + `trustedHosts`).

### Bridge endpoints

| Endpoint | Purpose |
|---|---|
| `GET /thoughtdag/api/disksessions` | list durable sessions on disk (id, title, cwd; newest first) |
| `GET /thoughtdag/api/disksessions/<id>/log` | one disk session as JSONL |
| `GET /thoughtdag/api/sessions` | list live sessions in this process |
| `GET /thoughtdag/api/sessions/<id>/log` | one live session's events as JSONL |
| `GET /thoughtdag/api/sessions/<id>/turns` | turn boundaries (start/end seq, message id) |
| `POST /thoughtdag/api/sessions/<id>/fork` | `{ afterTurn }` or `{ atSeq }` → a child session |
| `POST /thoughtdag/api/sessions/<id>/inject` | `{ text }` or `{ blocks }` → model-facing context without waking the agent |
| `POST /thoughtdag/api/sessions/<id>/followup` | `{ text | blocks, mode?: 'queue' | 'steer' }` → a user prompt through the host controller |
| `GET /thoughtdag/api/roots` · `.../roots/<key>/list\|head\|read\|range` | Claude Code / Codex session directories with path-escape protection |
| `GET /thoughtdag/api/models` | the harness's model catalog |
| `POST /thoughtdag/api/stream` · `.../claude` | the workbench's SSE/JSON model protocol, answered on the harness's providers and credentials |
| `POST /thoughtdag/api/fetch-url` | a bounded, credential-free link snapshot |
| `GET /thoughtdag/api/version` · `.../why/status` · `.../why/memories` | diagnostics for the native settings route |

Disk logs are zstd concatenated-frame files; the bridge locates frame boundaries
structurally and decodes each with `node:zlib`, so no external binary or native
module is needed.

## Development

```bash
# from the repo root
cd workbench && npm ci && npm run build
make check-native
make verify-workbench-w5 PORT=3082
```

`dist-app` and its build script were removed in W5. Do not regenerate an
embedded SPA; workbench changes go into `workbench/` and are served at
`/thoughtdag/workbench.mjs` on every request (`no-store`), so a rebuild plus a
page reload is enough.

License: MIT. See `LICENSE` and `../UPSTREAM.md`; the first-party port is
documented in `../../../workbench/UPSTREAM.md`.
