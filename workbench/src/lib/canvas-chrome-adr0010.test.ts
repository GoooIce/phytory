import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const resolveDir = dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = resolve(resolveDir, '..');
const REPO_ROOT = resolve(SRC_ROOT, '../..');

interface ChromeHarness {
  renderAppHeaderStates: () => {
    boundHtml: string;
    unboundHtml: string;
  };
  renderConventionDialogHtml: () => string;
  renderSettingsStates: () => {
    emptyWorkspacesHtml: string;
    populatedWorkspacesHtml: string;
  };
  renderCanvasZoomPillStates: () => {
    workHtml: string;
    overviewTierFromZoom: string;
    overviewTierLabel: string;
  };
  renderExecutionChannelTriggerStates: () => {
    hostDefaultHtml: string;
    hostDefaultHighHtml: string;
  };
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

async function loadPortalAwareTsxHarness(contents: string): Promise<ChromeHarness> {
  const directory = await mkdtemp(join(tmpdir(), 'phytory-adr0010-chrome-'));
  const origHtmlElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
  const origDocumentCtor = Object.getOwnPropertyDescriptor(globalThis, 'Document');

  const cleanup = async () => {
    if (!origHtmlElement) Reflect.deleteProperty(globalThis, 'HTMLElement');
    if (!origDocumentCtor) Reflect.deleteProperty(globalThis, 'Document');
    await rm(directory, { recursive: true, force: true });
  };

  try {
    const compiled = await build({
      stdin: { contents, resolveDir, loader: 'tsx', sourcefile: 'chrome-harness.tsx' },
      bundle: true,
      write: false,
      format: 'cjs',
      platform: 'node',
      logLevel: 'silent',
      define: { 'import.meta.env': '{}' },
      loader: { '.css': 'text' },
      plugins: [
        {
          name: 'portal-and-inline-stubs',
          setup(api) {
            // Render createPortal children inline for workbench components during Node SSR,
            // while keeping node_modules (react-dom/server) wired to the real react-dom package.
            api.onResolve({ filter: /^react-dom$/ }, (args) => {
              if (args.importer.includes('node_modules')) return undefined;
              return {
                path: 'react-dom-ssr-portal',
                namespace: 'portal-stub',
              };
            });
            api.onLoad({ filter: /.*/, namespace: 'portal-stub' }, () => ({
              contents: 'export function createPortal(children) { return children; }',
              loader: 'js',
            }));
            api.onResolve({ filter: /\.css\?inline$/ }, (args) => ({
              path: resolve(args.resolveDir, args.path.replace(/\?inline$/, '')),
              namespace: 'style-text',
            }));
            api.onLoad({ filter: /.*/, namespace: 'style-text' }, async (args) => ({
              contents: await readFile(args.path, 'utf8'),
              loader: 'text',
            }));
            api.onResolve({ filter: /\?raw$/ }, (args) => ({
              path: args.path,
              namespace: 'raw-stub',
            }));
            api.onLoad({ filter: /.*/, namespace: 'raw-stub' }, () => ({
              contents: 'export default "";',
              loader: 'js',
            }));
            api.onResolve({ filter: /^vega-canvas$/ }, (args) => ({
              path: args.path,
              namespace: 'vega-canvas-stub',
            }));
            api.onLoad({ filter: /.*/, namespace: 'vega-canvas-stub' }, () => ({
              contents: 'export function canvas() { return null; } export function image() { return null; }',
              loader: 'js',
            }));
          },
        },
      ],
    });
    const entry = join(directory, 'render.cjs');
    await writeFile(entry, compiled.outputFiles[0].text);
    if (!origHtmlElement) {
      Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: class {} });
    }
    if (!origDocumentCtor) {
      Object.defineProperty(globalThis, 'Document', { configurable: true, value: class {} });
    }
    disposeHarness = cleanup;
    return createRequire(import.meta.url)(entry) as ChromeHarness;
  } catch (error) {
    await cleanup();
    throw error;
  }
}

const harnessPromise = loadPortalAwareTsxHarness(`
  import React from 'react';
  import { renderToStaticMarkup } from 'react-dom/server';
  import { WorkbenchApp } from '../App.tsx';
  import { CanvasRoute } from '../canvas/CanvasRoute.tsx';
  import { ExecutionChannelPicker } from '../canvas/ExecutionChannelPicker.tsx';
  import { WorkspaceConventionDialog } from '../canvas/WorkspaceConventionDialog.tsx';
  import { SettingsRoute } from '../evidence/SettingsRoute.tsx';
  import { useWorkbench } from '../store.ts';
  import { rememberCanvasWorkspace } from './canvas-workspace-selection.ts';
  import { emptyHistory } from './history.ts';
  import { computeNextZoomTier, tierLabel } from './zoom.ts';

  function withBrowserMock(workspaces, fn) {
    const store = new Map();
    const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const origLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const origDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');

    const storage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
      key: (i) => [...store.keys()][i] ?? null,
      get length() { return store.size; },
    };

    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { title: '', body: {} } });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: storage,
        location: { href: 'http://localhost:3080/', search: '' },
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => true,
        __dshThoughtDagHost: {
          researchMaterials: {
            getWorkspacesState: () => ({ items: workspaces, activeWorkspaceId: workspaces[0]?.workspaceId ?? '' }),
            subscribeWorkspaces: () => () => {},
          },
        },
      },
    });

    try {
      return fn(storage);
    } finally {
      if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
      else Reflect.deleteProperty(globalThis, 'window');
      if (origLocalStorage) Object.defineProperty(globalThis, 'localStorage', origLocalStorage);
      else Reflect.deleteProperty(globalThis, 'localStorage');
      if (origDocument) Object.defineProperty(globalThis, 'document', origDocument);
      else Reflect.deleteProperty(globalThis, 'document');
    }
  }

  function withWorkbenchSsrState(patch, fn) {
    useWorkbench.setState(patch);
    const init = useWorkbench.getInitialState();
    const prev = {};
    for (const key of Object.keys(patch)) {
      prev[key] = init[key];
    }
    Object.assign(init, patch);
    try {
      return fn();
    } finally {
      Object.assign(init, prev);
    }
  }

  export function renderAppHeaderStates() {
    const workspaces = [
      { workspaceId: 'ws-rice', title: '水稻耐盐工作区', rootPath: '/tmp/ws-rice' },
    ];
    return withBrowserMock(workspaces, () => withWorkbenchSsrState({
      ready: true,
      error: null,
      projectRecovery: null,
      route: 'aux',
      source: 'project',
      projectId: 'proj-header-chip',
      projectName: '耐盐基因分析画布',
      readOnly: false,
      tutorialActive: false,
      presentation: false,
      locale: 'zh',
      nodes: [],
      edges: [],
      history: emptyHistory(),
    }, () => {
      rememberCanvasWorkspace('proj-header-chip', 'ws-rice');
      const boundHtml = renderToStaticMarkup(React.createElement(WorkbenchApp));

      rememberCanvasWorkspace('proj-header-chip', '');
      const unboundHtml = renderToStaticMarkup(React.createElement(WorkbenchApp));

      return { boundHtml, unboundHtml };
    }));
  }

  export function renderConventionDialogHtml() {
    return withBrowserMock([], () => renderToStaticMarkup(
      React.createElement(WorkspaceConventionDialog, {
        open: true,
        workspaceId: 'ws-rice',
        workspaceTitle: '水稻耐盐工作区',
        projectId: 'proj-header-chip',
        portalTarget: {},
        onClose: () => {},
      }),
    ));
  }

  export function renderSettingsStates() {
    const emptyWorkspacesHtml = withBrowserMock([], () => withWorkbenchSsrState({
      ready: true,
      source: 'project',
      projectId: 'proj-settings',
      projectName: '设置页测试',
      locale: 'zh',
      agentModel: 'harness/agent',
      agentReasoningEffort: '',
      nodes: [],
      edges: [],
      history: emptyHistory(),
    }, () => renderToStaticMarkup(React.createElement(SettingsRoute))));

    const populatedWorkspacesHtml = withBrowserMock(
      [{ workspaceId: 'ws-rice', title: '水稻耐盐工作区', rootPath: '/tmp/ws-rice' }],
      () => {
        rememberCanvasWorkspace('proj-settings', 'ws-rice');
        return withWorkbenchSsrState({
          ready: true,
          source: 'project',
          projectId: 'proj-settings',
          projectName: '设置页测试',
          locale: 'zh',
          agentModel: 'harness/agent',
          agentReasoningEffort: '',
          nodes: [],
          edges: [],
          history: emptyHistory(),
        }, () => renderToStaticMarkup(React.createElement(SettingsRoute)));
      },
    );

    return { emptyWorkspacesHtml, populatedWorkspacesHtml };
  }

  export function renderCanvasZoomPillStates() {
    return withBrowserMock([], () => {
      const workHtml = withWorkbenchSsrState({
        ready: true,
        source: 'project',
        projectId: 'proj-zoom-pill',
        projectName: '缩放胶囊测试',
        presentation: false,
        readOnly: false,
        locale: 'zh',
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [],
        edges: [],
        history: emptyHistory(),
      }, () => renderToStaticMarkup(React.createElement(CanvasRoute)));

      const overviewTierFromZoom = computeNextZoomTier('work', 0.35);
      return {
        workHtml,
        overviewTierFromZoom,
        overviewTierLabel: tierLabel(overviewTierFromZoom),
      };
    });
  }

  export function renderExecutionChannelTriggerStates() {
    const catalog = {
      models: [
        { id: 'harness/agent', name: '宿主默认模型', provider: 'dsh' },
        {
          id: 'deepseek-account::deepseek-r1',
          name: 'DeepSeek R1',
          provider: 'deepseek-account',
          providerName: 'DeepSeek',
          reasoning: {
            defaultEffort: 'medium',
            efforts: [
              { id: 'low', name: 'Low' },
              { id: 'medium', name: 'Medium' },
              { id: 'high', name: 'High' },
            ],
          },
        },
      ],
      defaultSelection: { provider: 'deepseek-account', model: 'deepseek-r1', reasoningEffort: 'medium' },
    };
    const hostDefaultHtml = renderToStaticMarkup(
      React.createElement(ExecutionChannelPicker, {
        catalog,
        modelId: 'harness/agent',
        reasoningEffort: '',
        locale: 'zh',
        onSelectModel: () => {},
        onSelectReasoningEffort: () => {},
      }),
    );
    const hostDefaultHighHtml = renderToStaticMarkup(
      React.createElement(ExecutionChannelPicker, {
        catalog,
        modelId: 'harness/agent',
        reasoningEffort: 'high',
        locale: 'zh',
        onSelectModel: () => {},
        onSelectReasoningEffort: () => {},
      }),
    );
    return { hostDefaultHtml, hostDefaultHighHtml };
  }
`);

test('WorkbenchApp header mounts WorkspaceBindingChip with distinct bound and explicit unbound states', async () => {
  const harness = await harnessPromise;
  const { boundHtml, unboundHtml } = harness.renderAppHeaderStates();

  const boundHeader = boundHtml.match(/<header class="wb-header">([\s\S]*?)<\/header>/)?.[1] ?? '';
  assert.ok(boundHeader.length > 0, 'WorkbenchApp must render .wb-header');
  assert.match(boundHeader, /data-header-workspace-chip=""/);
  assert.match(boundHeader, /data-workspace-binding-state="bound"/);
  assert.match(boundHeader, /水稻耐盐工作区/);
  assert.doesNotMatch(boundHeader, /wb-workspace-chip is-unbound/);

  const unboundHeader = unboundHtml.match(/<header class="wb-header">([\s\S]*?)<\/header>/)?.[1] ?? '';
  assert.match(unboundHeader, /data-header-workspace-chip=""/);
  assert.match(unboundHeader, /data-workspace-binding-state="unbound"/);
  assert.match(unboundHeader, /wb-workspace-chip is-unbound/);
  assert.match(unboundHeader, /未绑定工作区/);
});

test('WorkspaceConventionDialog renders cross-canvas shared scope header and editor controls', async () => {
  const harness = await harnessPromise;
  const html = harness.renderConventionDialogHtml();

  assert.match(html, /class="wb-convention-backdrop[^"]*"/);
  assert.match(html, /data-workspace-convention-dialog=""/);
  assert.match(html, /data-workspace-convention-id="ws-rice"/);
  assert.match(html, /<h2[^>]*class="wb-convention-dialog-title">工作区「水稻耐盐工作区」共享约定<\/h2>/);
  assert.match(html, /<p[^>]*class="wb-convention-dialog-scope">跨画布共享 · 提交对话时快照注入，与科研存证隔离<\/p>/);
  assert.match(html, /data-workspace-convention-textarea=""/);
  assert.match(html, /data-workspace-convention-save=""/);
});

test('SettingsRoute renders reasoning effort controls and workspace-conventions card', async () => {
  const harness = await harnessPromise;
  const { emptyWorkspacesHtml, populatedWorkspacesHtml } = harness.renderSettingsStates();

  assert.match(emptyWorkspacesHtml, /data-settings-section="models"/);
  assert.match(emptyWorkspacesHtml, /默认推理强度/);
  assert.match(emptyWorkspacesHtml, /data-reasoning-effort-unsupported=""/);
  assert.match(emptyWorkspacesHtml, /data-settings-section="workspace-conventions"/);
  assert.match(emptyWorkspacesHtml, /data-settings-convention-empty=""/);

  assert.match(populatedWorkspacesHtml, /data-settings-section="workspace-conventions"/);
  assert.match(populatedWorkspacesHtml, /data-settings-convention-workspace-select=""/);
  assert.match(populatedWorkspacesHtml, /水稻耐盐工作区（当前画布已绑定）/);
  assert.match(populatedWorkspacesHtml, /data-settings-convention-textarea=""/);
  assert.match(populatedWorkspacesHtml, /data-settings-convention-save=""/);

  // Verify reasoning effort <select> branch exists when resolved model supports reasoning
  const settingsSource = readFileSync(resolve(SRC_ROOT, 'evidence/SettingsRoute.tsx'), 'utf8');
  assert.match(settingsSource, /data-reasoning-effort-select=""/);
  assert.match(settingsSource, /data-reasoning-effort-option=\{effort\.id\}/);
});

test('CanvasRoute bottom-left zoom pill renders semantic zoom tier indicator', async () => {
  const harness = await harnessPromise;
  const { workHtml, overviewTierFromZoom, overviewTierLabel } = harness.renderCanvasZoomPillStates();

  const workZoomPill = workHtml.match(/<div class="wb-zoom-pill[^"]*"[^>]*data-workbench-zoom-pill=""[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? '';
  assert.ok(workZoomPill.length > 0, 'CanvasRoute must render .wb-zoom-pill');
  assert.match(workZoomPill, /class="wb-zoom-pill-sep"/);
  assert.match(workZoomPill, /class="wb-zoom-pill-tier"[^>]*data-workbench-tier="work"/);
  assert.match(workZoomPill, />工作</);
  assert.doesNotMatch(workZoomPill, /\btitle=/, 'zoom pill tooltip buttons must not duplicate native title');

  // Verify overview tier transition and label mapping used by CanvasRoute zoom pill
  assert.equal(overviewTierFromZoom, 'overview');
  assert.equal(overviewTierLabel, '概览');
  const canvasRouteSrc = readFileSync(resolve(SRC_ROOT, 'canvas/CanvasRoute.tsx'), 'utf8');
  assert.match(canvasRouteSrc, /className="wb-zoom-pill-tier"[\s\S]*?data-workbench-tier=\{tier\}[\s\S]*?\{tierLabel\(tier\)\}/);
});

test('ExecutionChannelPicker formats host default model and overridden reasoning effort in compact capsule', async () => {
  const harness = await harnessPromise;
  const { hostDefaultHtml, hostDefaultHighHtml } = harness.renderExecutionChannelTriggerStates();

  assert.match(hostDefaultHtml, /data-toolbar-channel-trigger=""/);
  assert.match(hostDefaultHtml, />DeepSeek R1（默认） · 中</);
  assert.match(hostDefaultHighHtml, />DeepSeek R1（默认） · 高</);
});

test('workbench.css restores .wb-tooltip, styles ADR-0010 Stage 2A/2B chrome, and passes design-token checks with 0 violations', () => {
  const css = readFileSync(resolve(SRC_ROOT, 'styles/workbench.css'), 'utf8');
  const feedbackSrc = readFileSync(resolve(SRC_ROOT, 'FeedbackLayer.tsx'), 'utf8');

  // Restored .wb-tooltip & FeedbackLayer dismiss/viewport-flip guards
  assert.match(css, /\.wb-tooltip\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?z-index:\s*120;[\s\S]*?pointer-events:\s*none;/);
  assert.match(feedbackSrc, /addEventListener\('pointerdown'/);
  assert.match(feedbackSrc, /addEventListener\('scroll'/);
  assert.match(feedbackSrc, /event\.key === 'Escape'/);
  assert.match(feedbackSrc, /rect\.bottom \+ 36 > window\.innerHeight/);

  // Legacy .wb-toolbar-tier removed from CSS
  assert.equal(/\.wb-toolbar-tier\b/.test(css), false, 'legacy .wb-toolbar-tier rule must be removed');

  // Stage 2A & 2B selectors present
  const requiredSelectors = [
    '.wb-workspace-chip-wrap',
    '.wb-workspace-chip',
    '.wb-workspace-chip.is-unbound',
    '.wb-portal-popover--workspace',
    '.wb-workspace-convention-entry',
    '.wb-convention-backdrop',
    '.wb-convention-dialog',
    '.wb-settings-effort-unsupported',
    '.wb-settings-convention-textarea',
    '.wb-channel-picker',
    '.wb-channel-trigger',
    '.wb-channel-popover',
    '.wb-channel-effort-pill',
    '.wb-channel-model-item',
    '.wb-toolbar-icon-btn',
    '.wb-toolbar-more-menu',
    '.wb-toolbar-badge',
    '.wb-zoom-pill-sep',
    '.wb-zoom-pill-tier',
  ];
  for (const selector of requiredSelectors) {
    assert.ok(css.includes(selector), `workbench.css must define ${selector}`);
  }

  // Mechanical design-token check passes with 0 violations
  const rawTokenReport = execFileSync(
    process.execPath,
    [resolve(REPO_ROOT, 'scripts/check_design_tokens.mjs'), '--root', REPO_ROOT, '--json'],
    { encoding: 'utf8' },
  );
  const tokenReport = JSON.parse(rawTokenReport) as { ok: boolean; violations: unknown[] };
  assert.equal(tokenReport.ok, true, `design-token violations: ${JSON.stringify(tokenReport.violations)}`);
  assert.equal(tokenReport.violations.length, 0);
});
