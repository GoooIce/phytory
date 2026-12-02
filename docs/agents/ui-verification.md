# Live UI Verification (`ego-browser`)

Reference for live browser verification of Phytory UI changes (`workbench/src/`, `workbench/dsh/client.js`, `apps/desktop/shell/`).

## 1. Launch an isolated local server

Use a fresh ephemeral port, `--dsh-home`, and `--state-dir` so verification starts clean without mutating user workspaces: `ego-browser` persists `localStorage` and IndexedDB per origin (`127.0.0.1:<port>`), so pick an unused port for each run (or clear `localStorage` and IndexedDB on first load) to avoid leftover canvas or workspace state from earlier verification runs.

Build the workbench bundle first (`npm --prefix workbench run build`), then start the launcher directly with `rtk bypass` and unbuffered Python stdout so the startup URL (including its `?token=...` auth query) prints immediately instead of being buffered by `rtk` or delayed behind a rebuild:

```bash
rtk bypass .venv/bin/python -u -m pipeline.workbench_launcher --port 3089 --dsh-home /tmp/phytory-verify-3089-dsh --state-dir /tmp/phytory-verify-3089-state
```

Run it as a background daemon (`WaitMsBeforeAsync: 3000`, `IsDaemon: true`), read the printed `dsh web: http://127.0.0.1:3089/?token=...` URL from the daemon log, and navigate `ego-browser` to that exact tokenized URL. (`make web-isolated PORT=3089` runs the same launcher after `workbench-build` for manual interactive use.) Stop the daemon and run `rm -rf /tmp/phytory-verify-3089-dsh /tmp/phytory-verify-3089-state` when finished.

Note: `ego-browser` exposes its own compact API (run `ego-browser skill` first) — it is not Playwright, so avoid Playwright-only methods such as `page.setViewportSize()` or `page.locator()`.

## 2. Query inside the Phytory Shadow Root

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

## 3. Capture screenshots and clean up

`page.screenshot({ path })` writes directly to an **absolute** path and returns that path string (it does not return a base64 buffer):

```js
await page.screenshot({ path: '/absolute/path/to/01-state.png' });
```

Inspect every captured screenshot with `read_file` before reporting done, then close the temporary `ego-browser` task space (`await task.finish({ keep: [] })`) and terminate the background server task.
