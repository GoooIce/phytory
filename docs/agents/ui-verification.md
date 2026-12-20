# Live UI Verification (`ego-browser`)

Reference for live browser verification of Phytory UI changes (`workbench/src/`, `workbench/dsh/client.js`, `apps/desktop/shell/`).

## 1. Launch an isolated local server

Use a fresh ephemeral port, `--dsh-home`, and `--state-dir` so verification starts clean without mutating user workspaces: `ego-browser` persists `localStorage` and IndexedDB per origin (`127.0.0.1:<port>`), so pick an unused port for each run. Because Chrome scopes `HttpOnly` session cookies by host (`127.0.0.1`) rather than port, a stale cookie from an earlier preview daemon can trigger `401` (`ERR_HTTP_RESPONSE_CODE_FAILURE`) even on a fresh port; clear loopback cookies for the target origin via `Storage.clearDataForOrigin` immediately before navigating to the tokenized URL (shown below).

Keep `--host` as an IP literal (`127.0.0.1`, not `localhost`, which `dsh-host-webserver` rejects), and open the printed `?token=...` URL directly in `ego-browser` without probing it with `curl` first (the bootstrap token is single-use).

Build the workbench bundle first (`npm --prefix workbench run build`), then start the launcher directly with `rtk bypass` and unbuffered Python stdout so the startup URL (including its `?token=...` auth query) prints immediately instead of being buffered by `rtk` or delayed behind a rebuild. Pass `--default-model magpie:group/qwen4un` (or export `PHYTORY_TEST_DEFAULT_MODEL=magpie:group/qwen4un`) so live verification runs default to Magpie's `qwen4un` routing group:

```bash
rtk bypass .venv/bin/python -u -m pipeline.workbench_launcher --port 3089 --default-model magpie:group/qwen4un --dsh-home /tmp/phytory-verify-3089-dsh --state-dir /tmp/phytory-verify-3089-state
```

Run it as a background daemon (`WaitMsBeforeAsync: 3000`, `IsDaemon: true`), read the printed `dsh web: http://127.0.0.1:3089/?token=...` URL from the daemon log, and drive it with `ego-browser nodejs <<'EOF'` (ESM runtime with top-level `await`, global `taskSpace(...)`, and `await import(...)` for Node built-ins; run `ego-browser skill` first for its compact non-Playwright API):

```bash
ego-browser nodejs <<'EOF'
const task = await taskSpace('phytory-verify');
const page = (await task.pages())[0] ?? await task.newPage();
await page.cdp('Storage.clearDataForOrigin', { origin: 'http://127.0.0.1:3089', storageTypes: 'cookies' });
await page.goto('http://127.0.0.1:3089/?token=<TOKEN>');
console.log({ taskSpaceId: task.spaceId, page: page.label, url: await page.url() });
EOF
```

(`make web-isolated PORT=3089` runs the same launcher after `workbench-build` for manual interactive use.) Stop the daemon and run `rm -rf /tmp/phytory-verify-3089-dsh /tmp/phytory-verify-3089-state` when finished.

## 2. Seed a synthetic canvas fixture (optional)

When verifying specific multi-node states against an isolated server, seed a canvas project from inside `page.evaluate()` and reload the tokenized URL. The isolated launcher uses `/api/workbench/canvases/commit` when shared canvases are enabled and falls back to IndexedDB `keyval-store` (`keyval` object store) otherwise; `thoughtdag:projects` is an object `{ projects, activeId }` (not an array or a `localStorage` key):

```js
const catalog = { projects: [{ id: projectId, name: 'Verify', createdAt: now, updatedAt: now }], activeId: projectId };
const graph = { nodes, edges };
let seeded = false;
try {
  const res = await fetch(new URL('/api/workbench/canvases', location.origin), { credentials: 'same-origin' });
  const snap = res.ok ? await res.json() : null;
  if (snap?.enabled === true) {
    const values = { ...(snap.values || {}), 'thoughtdag:projects': catalog, [`thoughtdag:project:${projectId}`]: graph };
    await fetch(new URL('/api/workbench/canvases/commit', location.origin), {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseRevision: snap.revision, values }),
    });
    localStorage.setItem('phytory.shared-canvas.active', projectId);
    seeded = true;
  }
} catch {}
if (!seeded) {
  await new Promise((resolve, reject) => {
    const req = indexedDB.open('keyval-store', 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('keyval')) req.result.createObjectStore('keyval'); };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('keyval', 'readwrite');
      tx.objectStore('keyval').put(catalog, 'thoughtdag:projects');
      tx.objectStore('keyval').put(graph, `thoughtdag:project:${projectId}`);
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  });
}
```

## 3. Query inside the Phytory Shadow Root

The workbench mounts inside an open Shadow Root (`workbench/src/main.tsx`), while outer `dsh` sidebar chrome (`workbench/dsh/client.js`) lives in the light DOM. Locate workbench elements via the shadow host:

```js
const box = await page.evaluate(() => {
  const host = [...document.querySelectorAll('*')].find(
    (el) => el.shadowRoot?.querySelector('[data-workbench-root]'),
  );
  const target = host?.shadowRoot?.querySelector('.react-flow__pane');
  const rect = target?.getBoundingClientRect();
  return rect && rect.width > 0 && rect.height > 0
    ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
    : null;
});
// Guard finite coordinates before calling page.mouse.move / click / down / up.
```

When interacting with repeated controls (such as identical row or toolbar buttons), target unique `data-*` selectors or a snapshot `ref` so `ego-browser` resolves a single element cleanly without `ElementResolutionError`. After route, presentation-mode, or isolated-panel preset transitions, take a fresh snapshot or re-query elements instead of reusing pre-transition `ref` handles (prevents `element is not connected`).

Outer `dsh` host slot wrappers render `<div style="display: contents"><div class="*_triggerRow">` nodes carrying negative horizontal margins (for example `-2px` in `@deepseek-ai/dsh-client-ui-settings-general`). Target nested wrappers (such as `[class*="triggerRow"]`) in sidebar alignment CSS and assert computed `getBoundingClientRect()` box edges during live checks.

## 4. Capture screenshots and clean up

`ego-browser` does not expose Playwright's `page.setViewportSize`; switch responsive viewports via CDP `Emulation.setDeviceMetricsOverride`, and use `Page.captureScreenshot` with `clip` for high-DPI region crops (`page.screenshot({ path })` writes a full viewport PNG directly to an **absolute** path and returns that path string):

```js
await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
await page.screenshot({ path: '/absolute/path/to/01-state.png' });
const { data } = await page.cdp('Page.captureScreenshot', {
  format: 'png',
  clip: { x: 0, y: 0, width: 1280, height: 120, scale: 2 },
});
(await import('node:fs')).writeFileSync('/absolute/path/to/01-crop.png', Buffer.from(data, 'base64'));
```

Inspect every captured screenshot with `read_file` before reporting done. During CSS polish iterations, run the fast gate (`npm --prefix workbench run build && node scripts/check_design_tokens.mjs && make workbench-lint`) between captures and save the full `make check` for once after visual verification passes. When cleaning up, finish only the temporary verification script's printed `taskSpaceId` (`keep: []`) so existing user-retained preview spaces remain untouched, terminate the background server task, and delete the `/tmp/phytory-verify-*` directories.

## 5. Packaged macOS `.app` live CDP verification

When verifying desktop shell, overlay, or native helper changes inside a packaged unsigned macOS `Phytory.app`:

- **Fast local rebuild**: pass `--reuse-dsh` to `scripts/prepare_desktop_app.mjs` (skips `npm ci` when `packaging/dsh-runtime/package-lock.json` is unchanged) and `--mode mac-dir` to `scripts/package_desktop.mjs` (skips ULMO `.dmg` compression). Reserve `--mode mac-all` for full DMG release verification:

```bash
npm --prefix workbench run build && \
PHYTORY_UNSIGNED=1 node scripts/prepare_desktop_app.mjs --target darwin-arm64 --skip-runtime-assembly --reuse-dsh && \
PHYTORY_UNSIGNED=1 node scripts/sign_macos_runtime.mjs && \
PHYTORY_UNSIGNED=1 node scripts/package_desktop.mjs --mode mac-dir && \
PHYTORY_UNSIGNED=1 node scripts/smoke_packaged_app.mjs
```

- **Avoid macOS Login Keychain modal hangs**: ad-hoc signed `Phytory.app` builds trigger a blocking Login Keychain prompt on automated launch unless both `--use-mock-keychain` and an isolated `--user-data-dir` (paired with an isolated `PHYTORY_DATA_DIR`) are passed:

```bash
PHYTORY_DATA_DIR=/tmp/phytory-cdp-data \
  .build/dist-unsigned/mac-arm64/Phytory.app/Contents/MacOS/Phytory \
  --remote-debugging-port=9344 \
  --user-data-dir=/tmp/phytory-cdp-userdata \
  --use-mock-keychain
```

- **Clear stale `SingletonLock` processes before `open Phytory.app`**: an older `make desktop-dev` or previous `.build/dist-unsigned/mac-arm64/Phytory.app` instance holding `~/Library/Application Support/Phytory/SingletonLock` causes `open Phytory.app` to hand off to the stale process (often rendering a blank window if `.build/` was rebuilt underneath it). Check and stop any stale dev/unsigned Phytory process before launching the rebuilt `.app`.
