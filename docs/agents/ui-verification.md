# Live UI Verification (`ego-browser`)

Reference for live browser verification of Phytory UI changes (`workbench/src/`, `workbench/dsh/client.js`, `apps/desktop/shell/`).

## 1. Launch an isolated local server

Use an ephemeral port, `--dsh-home`, and `--state-dir` so verification never mutates user workspaces:

```bash
make web-isolated PORT=3089
```

Run it as a background daemon (`WaitMsBeforeAsync: 500`, `IsDaemon: true`), wait until `http://127.0.0.1:3089` responds, and stop the task when finished (`rm -rf /tmp/phytory-verify-3089-dsh /tmp/phytory-verify-3089-state`).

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
