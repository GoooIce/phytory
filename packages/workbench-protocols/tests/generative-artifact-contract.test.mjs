import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GENERATIVE_ARTIFACT_BRIDGE_ROUTE,
  GENERATIVE_ARTIFACT_EXTENSION_TYPE,
  GENERATIVE_ARTIFACT_REVISIONS_DIRNAME,
  GENERATIVE_ARTIFACT_RUNTIME_WORKSPACE_ID,
  GENERATIVE_ARTIFACT_SCHEMA_VERSION,
  PHYTORY_ARTIFACT_FENCE_LANG,
  SESSION_SANDBOX_WORKSPACE_PREFIX,
  WORKBENCH_THEME_IDS,
  WORKBENCH_THEME_TOKEN_MAPS,
  buildGenerativeArtifactEntryUrl,
  buildPhytoryArtifactBridgeScript,
  buildSessionArtifactScopeId,
  extractArtifactTouchesFromPaths,
  getWorkbenchThemeTokenMap,
  inspectArtifactHtmlHygiene,
  isSessionArtifactScopeId,
  normalizeGenerativeArtifactMetadata,
  parsePhytoryArtifactDescriptor,
  parseSessionArtifactScopeId,
  resolveArtifactScopeId,
  parseSandboxReturnMessage,
} from '../src/generative-artifact-contract.mjs';

test('scope resolution supports bound workspaces and clean per-session temporary sandboxes when unbound', () => {
  assert.equal(PHYTORY_ARTIFACT_FENCE_LANG, 'phytory-artifact');
  assert.equal(GENERATIVE_ARTIFACT_SCHEMA_VERSION, 'generative-artifact/1');
  assert.equal(GENERATIVE_ARTIFACT_EXTENSION_TYPE, 'phytory.generative-artifact');
  assert.equal(GENERATIVE_ARTIFACT_RUNTIME_WORKSPACE_ID, '__runtime__');
  assert.equal(GENERATIVE_ARTIFACT_BRIDGE_ROUTE, '/workspace-assets/__runtime__/phytory-artifact-bridge.js');
  assert.equal(GENERATIVE_ARTIFACT_REVISIONS_DIRNAME, '.revisions');
  assert.equal(SESSION_SANDBOX_WORKSPACE_PREFIX, '__session__:');

  assert.equal(resolveArtifactScopeId({ workspaceId: 'ws-fluid-01', sessionId: 'sess-9' }), 'ws-fluid-01');
  assert.equal(resolveArtifactScopeId({ workspaceId: null, sessionId: 'sess-9' }), '__session__:sess-9');
  assert.equal(resolveArtifactScopeId({ workspaceId: '', sessionId: null }), '__session__:unbound');

  const builtScope = buildSessionArtifactScopeId('session_alpha.01');
  assert.equal(builtScope, '__session__:session_alpha.01');
  assert.equal(isSessionArtifactScopeId(builtScope), true);
  assert.equal(isSessionArtifactScopeId('ws-fluid-01'), false);
  assert.deepEqual(parseSessionArtifactScopeId(builtScope), { sessionId: 'session_alpha.01' });
  assert.equal(parseSessionArtifactScopeId('__session__:../escape'), null);
  assert.equal(parseSessionArtifactScopeId('ws-fluid-01'), null);

  assert.equal(
    buildGenerativeArtifactEntryUrl({
      scopeId: 'ws-fluid-01',
      artifactId: 'flow-slice',
      entry: 'index.html',
      revision: 3,
    }),
    '/workspace-assets/ws-fluid-01/.phytory/artifacts/flow-slice/index.html?rev=3',
  );
  assert.equal(
    buildGenerativeArtifactEntryUrl({
      scopeId: '__session__:sess-9',
      artifactId: 'calc-sim',
    }),
    '/workspace-assets/__session__%3Asess-9/.phytory/artifacts/calc-sim/index.html',
  );
  assert.equal(
    buildGenerativeArtifactEntryUrl({
      scopeId: 'ws-fluid-01',
      artifactId: '../escape',
    }),
    null,
  );
});

test('normalizeGenerativeArtifactMetadata and parsePhytoryArtifactDescriptor validate file-backed descriptors and reject inline raw HTML dumps', () => {
  const metaCheck = normalizeGenerativeArtifactMetadata(
    {
      artifactId: 'phase-portrait',
      viewId: 'view-phase-portrait',
      title: '非线性振子相图探索器',
      entry: 'views/main.html',
      description: '支持阻尼系数与初始角速度实时调节。',
    },
    'fallback-id',
  );
  assert.equal(metaCheck.ok, true);
  assert.deepEqual(metaCheck.metadata, {
    schemaVersion: 'generative-artifact/1',
    artifactId: 'phase-portrait',
    viewId: 'view-phase-portrait',
    title: '非线性振子相图探索器',
    entry: 'views/main.html',
    description: '支持阻尼系数与初始角速度实时调节。',
  });

  // Rejects traversal or non-HTML entry
  assert.equal(
    normalizeGenerativeArtifactMetadata({ artifactId: 'sim-1', title: 't', entry: '../index.html' }).ok,
    false,
  );
  assert.equal(
    normalizeGenerativeArtifactMetadata({ artifactId: 'sim-1', title: 't', entry: '.revisions/1/index.html' }).ok,
    false,
  );
  assert.equal(
    normalizeGenerativeArtifactMetadata({ artifactId: 'sim-1', title: 't', entry: 'app.js' }).ok,
    false,
  );

  // Fence descriptor supports JSON object
  const jsonFence = parsePhytoryArtifactDescriptor(
    JSON.stringify({
      artifactId: 'mesh-cutter',
      viewId: 'mesh-cutter',
      title: '三维网格剖切视口',
      entry: 'index.html',
      description: '读取工作区 STL 网格并做平面剖切。',
    }),
  );
  assert.equal(jsonFence.ok, true);
  assert.equal(jsonFence.descriptor.artifactId, 'mesh-cutter');
  assert.equal(jsonFence.descriptor.viewId, 'mesh-cutter');
  assert.equal(jsonFence.descriptor.entry, 'index.html');

  // Fence descriptor also supports concise key: value lines
  const kvFence = parsePhytoryArtifactDescriptor(
    [
      'artifactId: spectrum-fit',
      'title: 光谱峰值拟合微应用',
      'viewId: spectrum-fit-v1',
      'entry: index.html',
      'description: 基于工作区 CSV 光谱数据的交互基线扣除。',
    ].join('\n'),
  );
  assert.equal(kvFence.ok, true);
  assert.equal(kvFence.descriptor.artifactId, 'spectrum-fit');
  assert.equal(kvFence.descriptor.viewId, 'spectrum-fit-v1');
  assert.equal(kvFence.descriptor.title, '光谱峰值拟合微应用');

  // Rejects dumping full raw HTML bundle inside chat fence (enforcing file-backed edit diff workflow)
  const rawHtmlFence = parsePhytoryArtifactDescriptor('<!doctype html><html><body><script>alert(1)</script></body></html>');
  assert.equal(rawHtmlFence.ok, false);
  assert.match(rawHtmlFence.error, /\.phytory\/artifacts/);

  // Positive parity tests for optional subtitle, badge, and multiline description across metadata & descriptors
  const fullMeta = normalizeGenerativeArtifactMetadata({
    artifactId: 'reaction-diffusion',
    viewId: 'view-gray-scott',
    title: 'Gray-Scott 反应扩散斑图模拟器',
    subtitle: 'F=0.037, k=0.060 参数相空间实时演化',
    badge: 'PDE 微应用',
    entry: 'index.html',
    description: '第一行：支持双参数平面点选。\n第二行：实时同步三套工作台主题变量。',
  });
  assert.equal(fullMeta.ok, true);
  assert.equal(fullMeta.metadata.subtitle, 'F=0.037, k=0.060 参数相空间实时演化');
  assert.equal(fullMeta.metadata.badge, 'PDE 微应用');
  assert.match(fullMeta.metadata.description, /第一行.*\n第二行/);

  const kvWithOptionalFields = parsePhytoryArtifactDescriptor(
    [
      'artifactId: wave-optics',
      'title: 双缝衍射强度分布交互台',
      'subtitle: 波长 400-700nm 连续可调',
      'badge: 光学仿真',
      'description: 基于离线 Canvas 绘制菲涅耳与夫琅禾费衍射包络。',
    ].join('\n'),
  );
  assert.equal(kvWithOptionalFields.ok, true);
  assert.equal(kvWithOptionalFields.descriptor.subtitle, '波长 400-700nm 连续可调');
  assert.equal(kvWithOptionalFields.descriptor.badge, '光学仿真');
  assert.equal(kvWithOptionalFields.descriptor.description, '基于离线 Canvas 绘制菲涅耳与夫琅禾费衍射包络。');

  // Malformed-input tests for subtitle (max 240, single-line), badge (max 64), and description (max 600)
  for (const badSubtitle of ['', '   ', 42, { text: 'x' }, 'bad\u0007sub', '<img src=x onerror=alert(1)>', 's'.repeat(241)]) {
    const check = normalizeGenerativeArtifactMetadata({
      artifactId: 'sim-sub',
      title: 'Valid Title',
      subtitle: badSubtitle,
    });
    assert.equal(check.ok, false, `Expected subtitle rejection for ${JSON.stringify(badSubtitle)}`);
  }

  for (const badBadge of ['', '   ', false, ['badge'], 'bad\u0000badge', '<svg onload=alert(1)>', 'b'.repeat(65)]) {
    const check = normalizeGenerativeArtifactMetadata({
      artifactId: 'sim-badge',
      title: 'Valid Title',
      badge: badBadge,
    });
    assert.equal(check.ok, false, `Expected badge rejection for ${JSON.stringify(badBadge)}`);
  }

  for (const badDesc of ['', '   ', 99, null, 'bad\u0000desc', 'javascript:alert(1)', 'd'.repeat(601)]) {
    const check = normalizeGenerativeArtifactMetadata({
      artifactId: 'sim-desc',
      title: 'Valid Title',
      description: badDesc,
    });
    assert.equal(check.ok, false, `Expected description rejection for ${JSON.stringify(badDesc)}`);
  }
});

test('extractArtifactTouchesFromPaths detects tool writes/edits under .phytory/artifacts/<id>/ while ignoring hidden .revisions', () => {
  const touches = extractArtifactTouchesFromPaths([
    '.phytory/artifacts/flow-sim/index.html',
    '/Users/researcher/proj/.phytory/artifacts/flow-sim/app.js',
    '.phytory/artifacts/flow-sim/.revisions/1/index.html',
    'data/experiment.csv',
    '.phytory/artifacts/optics-calc/artifact.json',
  ]);
  assert.deepEqual(touches, [
    {
      artifactId: 'flow-sim',
      files: ['index.html', 'app.js'],
    },
    {
      artifactId: 'optics-calc',
      files: ['artifact.json'],
    },
  ]);
});

test('inspectArtifactHtmlHygiene flags duplicate outer host chrome actions and external CDN URLs while passing clean micro-apps', () => {
  const cleanHtml = [
    '<!doctype html>',
    '<html><head><meta charset="utf-8">',
    '<script defer src="/workspace-assets/__runtime__/phytory-artifact-bridge.js"></script>',
    '<script defer src="./app.js"></script>',
    '</head><body>',
    '<div class="controls"><label>Damping <input type="range" min="0" max="1" step="0.01"></label></div>',
    '<canvas id="sim"></canvas>',
    '</body></html>',
  ].join('\n');
  const cleanCheck = inspectArtifactHtmlHygiene(cleanHtml);
  assert.equal(cleanCheck.clean, true);
  assert.deepEqual(cleanCheck.warnings, []);

  const offendingHtml = [
    '<!doctype html><html><head>',
    '<script src="https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.min.js"></script>',
    '</head><body>',
    '<header class="toolbar"><button>固定到报表台</button><button>Send to Canvas</button><button>查看源码</button></header>',
    '</body></html>',
  ].join('\n');
  const dirtyCheck = inspectArtifactHtmlHygiene(offendingHtml);
  assert.equal(dirtyCheck.clean, false);
  const codes = dirtyCheck.warnings.map((w) => w.code);
  assert.ok(codes.includes('external_network_url'), `Expected external_network_url warning, got ${codes.join(',')}`);
  assert.ok(codes.includes('duplicate_host_chrome'), `Expected duplicate_host_chrome warning, got ${codes.join(',')}`);

  const explorationStageDuplicateCheck = inspectArtifactHtmlHygiene(
    '<!doctype html><html><body><header><button>固定到探索舞台</button></header></body></html>',
  );
  assert.equal(explorationStageDuplicateCheck.clean, false);
  assert.ok(explorationStageDuplicateCheck.warnings.some((w) => w.code === 'duplicate_host_chrome'));
});

test('3-theme token maps and phytory-artifact-bridge.js synchronize CSS variables in-place and expose read-only bridge methods', async () => {
  assert.deepEqual([...WORKBENCH_THEME_IDS], ['archival-light', 'precision-dark', 'command-dark']);
  for (const themeId of WORKBENCH_THEME_IDS) {
    const map = getWorkbenchThemeTokenMap(themeId);
    assert.equal(map.theme, themeId);
    assert.equal(map.colorScheme, themeId === 'archival-light' ? 'light' : 'dark');
    assert.ok(typeof map.variables['--wb-surface'] === 'string' && map.variables['--wb-surface'].startsWith('#'));
    assert.ok(typeof map.variables['--wb-ink'] === 'string' && map.variables['--wb-ink'].startsWith('#'));
    assert.ok(typeof map.variables['--wb-accent'] === 'string' && map.variables['--wb-accent'].startsWith('#'));
    assert.ok(typeof map.variables['--color-paper'] === 'string');
  }
  assert.notEqual(
    WORKBENCH_THEME_TOKEN_MAPS['archival-light'].variables['--wb-surface'],
    WORKBENCH_THEME_TOKEN_MAPS['precision-dark'].variables['--wb-surface'],
  );
  assert.notEqual(
    WORKBENCH_THEME_TOKEN_MAPS['precision-dark'].variables['--wb-surface'],
    WORKBENCH_THEME_TOKEN_MAPS['command-dark'].variables['--wb-surface'],
  );

  // Execute classic bridge script inside a simulated sandboxed iframe global
  const parentInbox = [];
  const messageListeners = [];
  const customEvents = [];
  let reloadCount = 0;

  const rootAttrs = new Map();
  const rootProps = new Map();
  const mockDocEl = {
    dataset: {},
    style: {
      colorScheme: '',
      setProperty(k, v) {
        rootProps.set(k, v);
      },
      getPropertyValue(k) {
        return rootProps.get(k) ?? '';
      },
    },
    setAttribute(k, v) {
      rootAttrs.set(k, String(v));
    },
    getAttribute(k) {
      return rootAttrs.get(k) ?? null;
    },
  };

  const parentWin = {
    postMessage(data, targetOrigin) {
      parentInbox.push({ data, targetOrigin });
    },
  };

  class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail ?? null;
    }
  }

  const mockWin = {
    parent: parentWin,
    location: {
      reload() {
        reloadCount += 1;
      },
    },
    document: { documentElement: mockDocEl },
    CustomEvent: MockCustomEvent,
    addEventListener(type, fn) {
      if (type === 'message') messageListeners.push(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'message') {
        const idx = messageListeners.indexOf(fn);
        if (idx >= 0) messageListeners.splice(idx, 1);
      }
    },
    dispatchEvent(evt) {
      customEvents.push(evt);
      return true;
    },
  };

  const scriptSource = buildPhytoryArtifactBridgeScript();
  const runner = new Function('window', 'document', 'CustomEvent', scriptSource);
  runner(mockWin, mockWin.document, MockCustomEvent);

  // 1. Auto-announces phytory:panel-ready on boot
  assert.equal(parentInbox.length, 1);
  assert.deepEqual(parentInbox[0].data, {
    type: 'phytory:panel-ready',
    readOnly: true,
  });
  assert.ok(mockWin.PhytoryArtifactBridge, 'Expected window.PhytoryArtifactBridge');

  // 2. Host sends phytory:panel-init (archival-light) -> sets CSS tokens & attributes without reload
  const themeChanges = [];
  mockWin.PhytoryArtifactBridge.onThemeChange((info) => themeChanges.push(info.theme));

  for (const fn of messageListeners) {
    fn({
      source: parentWin,
      origin: 'http://127.0.0.1:3080',
      data: {
        type: 'phytory:panel-init',
        panelId: 'artifact-sim-1',
        locale: 'zh',
        theme: 'archival-light',
        themeTokens: getWorkbenchThemeTokenMap('archival-light'),
        projectId: 'proj-1',
        payload: {
          workspaceId: 'ws-1',
          assetBases: {
            workspace: '/workspace-assets/ws-1/',
            artifact: '/workspace-assets/ws-1/.phytory/artifacts/sim-1/',
            runtime: '/workspace-assets/__runtime__/',
          },
          readOnly: true,
        },
      },
    });
  }

  assert.equal(rootAttrs.get('data-phytory-theme'), 'archival-light');
  assert.equal(rootAttrs.get('data-theme'), 'archival-light');
  assert.equal(mockDocEl.style.colorScheme, 'light');
  assert.equal(rootProps.get('--wb-surface'), WORKBENCH_THEME_TOKEN_MAPS['archival-light'].variables['--wb-surface']);

  // 3. Host switches to precision-dark and command-dark -> updates CSS tokens in-place, zero reload!
  for (const nextTheme of ['precision-dark', 'command-dark']) {
    for (const fn of messageListeners) {
      fn({
        source: parentWin,
        origin: 'http://127.0.0.1:3080',
        data: {
          type: 'phytory:theme-changed',
          panelId: 'artifact-sim-1',
          theme: nextTheme,
          themeTokens: getWorkbenchThemeTokenMap(nextTheme),
          readOnly: true,
        },
      });
    }
    assert.equal(rootAttrs.get('data-phytory-theme'), nextTheme);
    assert.equal(mockDocEl.style.colorScheme, 'dark');
    assert.equal(rootProps.get('--wb-surface'), WORKBENCH_THEME_TOKEN_MAPS[nextTheme].variables['--wb-surface']);
  }
  assert.equal(reloadCount, 0, 'Theme switching must never reload the iframe or destroy WebGL contexts');
  assert.deepEqual(themeChanges, ['archival-light', 'precision-dark', 'command-dark']);

  // Ignores spoofed messages not from window.parent
  for (const fn of messageListeners) {
    fn({
      source: {},
      origin: 'https://evil.example',
      data: { type: 'phytory:theme-changed', panelId: 'artifact-sim-1', theme: 'archival-light', readOnly: true },
    });
  }
  assert.equal(rootAttrs.get('data-phytory-theme'), 'command-dark');

  // 4. Bridge read-only methods emit validated postMessage payloads (never auto-sending)
  parentInbox.length = 0;
  mockWin.PhytoryArtifactBridge.citeEntity({
    title: '涡核峰值 #4',
    summary: 'x=0.42, vorticity=12.8 s^-1',
    entityId: 'vortex-4',
    fields: { x: 0.42, vorticity: 12.8 },
  });
  mockWin.PhytoryArtifactBridge.prefillFollowup('请对比涡核 #4 在不同雷诺数下的衰减曲线');
  mockWin.PhytoryArtifactBridge.dispatchStageAction({
    action: 'focus_entity',
    entity: { key: 'region_id', value: 'vortex-4', label: '涡核 #4' },
  });
  mockWin.PhytoryArtifactBridge.requestPresentationMode(true, '全屏展示流场仿真');

  assert.equal(parentInbox.length, 4);
  assert.equal(parentInbox[0].data.type, 'phytory:stage-cite');
  assert.equal(parentInbox[0].data.panelId, 'artifact-sim-1');
  assert.equal(parentInbox[0].data.readOnly, true);

  assert.equal(parentInbox[1].data.type, 'phytory:stage-prefill');
  assert.equal(parentInbox[1].data.draftPrompt, '请对比涡核 #4 在不同雷诺数下的衰减曲线');
  assert.equal(parentInbox[1].data.readOnly, true);
  assert.equal(parentInbox[1].data.autoSend, undefined);

  assert.equal(parentInbox[2].data.type, 'phytory:stage-action-request');
  assert.equal(parentInbox[2].data.stageAction.action, 'focus_entity');
  assert.equal(parentInbox[2].data.readOnly, true);

  assert.equal(parentInbox[3].data.type, 'phytory:stage-presentation');
  assert.equal(parentInbox[3].data.active, true);

  // Verify unified parser accepts bridge prefill, action-request, and read-asset while stripping unknown keys and rejecting traversal
  const prefillValid = parseSandboxReturnMessage(parentInbox[1].data, {
    expectedPanelId: 'artifact-sim-1',
  });
  assert.equal(prefillValid.ok, true);

  const actionValid = parseSandboxReturnMessage(parentInbox[2].data, {
    expectedPanelId: 'artifact-sim-1',
  });
  assert.equal(actionValid.ok, true);

  const strippedExtra = parseSandboxReturnMessage(
    {
      type: 'phytory:stage-prefill',
      panelId: 'artifact-sim-1',
      draftPrompt: 'compare curves',
      autoSend: true,
    },
    { expectedPanelId: 'artifact-sim-1' },
  );
  assert.equal(strippedExtra.ok, true);
  if (strippedExtra.ok) {
    assert.equal('autoSend' in strippedExtra.event, false);
  }

  const badReadAsset = parseSandboxReturnMessage(
    {
      type: 'phytory:stage-read-asset',
      panelId: 'artifact-sim-1',
      requestId: 'req-bad',
      relPath: '../secret.csv',
    },
    { expectedPanelId: 'artifact-sim-1' },
  );
  assert.equal(badReadAsset.ok, false);

  // 5. Bridge readWorkspaceAsset round-trips read-only phytory:stage-read-asset under connect-src 'none'
  parentInbox.length = 0;
  const readPromise = mockWin.PhytoryArtifactBridge.readWorkspaceAsset('datasets/flow.csv');
  assert.equal(parentInbox.length, 1);
  assert.equal(parentInbox[0].data.type, 'phytory:stage-read-asset');
  assert.equal(parentInbox[0].data.panelId, 'artifact-sim-1');
  assert.equal(parentInbox[0].data.relPath, 'datasets/flow.csv');
  assert.equal(parentInbox[0].data.readOnly, true);
  const reqId = parentInbox[0].data.requestId;
  assert.ok(typeof reqId === 'string' && reqId.length > 0);

  const sampleCsv = 'x,y\n1,10\n2,NA\n3,\n';
  for (const fn of messageListeners) {
    fn({
      source: parentWin,
      origin: 'http://127.0.0.1:3080',
      data: {
        type: 'phytory:stage-read-asset-result',
        panelId: 'artifact-sim-1',
        requestId: reqId,
        ok: true,
        status: 200,
        mimeType: 'text/csv; charset=utf-8',
        text: sampleCsv,
        base64: Buffer.from(sampleCsv, 'utf8').toString('base64'),
        readOnly: true,
      },
    });
  }
  const readResult = await readPromise;
  assert.equal(readResult.ok, true);
  assert.equal(readResult.mimeType, 'text/csv; charset=utf-8');
  assert.equal(readResult.text, sampleCsv);
  assert.ok(readResult.bytes instanceof Uint8Array);

  // 6. Bundled phytory-offline-viz.js provides zero-dependency CSV/TSV (Missing-is-Not-Zero), OBJ, and 3D orbit projection
  const { getConfinedRuntimeAssetSource } = await import('../src/generative-artifact-contract.mjs');
  const vizScript = getConfinedRuntimeAssetSource('phytory-offline-viz.js');
  assert.ok(typeof vizScript === 'string' && vizScript.length > 200);
  assert.doesNotMatch(vizScript, /https?:\/\/|wss?:\/\//i);
  const vizRunner = new Function('window', 'document', vizScript);
  vizRunner(mockWin, mockWin.document);
  assert.ok(mockWin.PhytoryOfflineViz, 'Expected window.PhytoryOfflineViz');

  const parsedCsv = mockWin.PhytoryOfflineViz.parseCsv('x,y\n1,10\n2,NA\n3,\n');
  assert.deepEqual(parsedCsv.columns, ['x', 'y']);
  assert.deepEqual(parsedCsv.rows, [
    { x: 1, y: 10 },
    { x: 2, y: null },
    { x: 3, y: null },
  ]);
  const parsedObj = mockWin.PhytoryOfflineViz.parseObjGeometry('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
  assert.equal(parsedObj.vertices.length, 3);
  assert.equal(parsedObj.faces.length, 1);
  const proj = mockWin.PhytoryOfflineViz.projectOrbitPoint([1, 2, 3], { yaw: 0.4, pitch: 0.3, distance: 6, width: 320, height: 240 });
  assert.equal(Number.isFinite(proj.x), true);
  assert.equal(Number.isFinite(proj.y), true);
});

test('buildReportStageCardFromArtifact emits canonical ReportStageCard shape with matching top-level viewId and provenance across session and workspace_view sources', async () => {
  const { buildReportStageCardFromArtifact } = await import('../src/workspace-report-stage-contract.mjs');

  const liveProjected = buildReportStageCardFromArtifact({
    workspaceId: 'ws-cfd-01',
    artifactId: 'flow-field',
    viewId: 'flow-field-view',
    title: '二维涡量场微应用',
    subtitle: '实时剖切流线',
    description: '读取工作区 CSV 并交互渲染涡核。',
    entry: 'index.html',
    revision: 2,
  });
  assert.ok(liveProjected);
  assert.equal(liveProjected.id, 'flow-field-view');
  assert.equal(liveProjected.viewId, 'flow-field-view');
  assert.equal(liveProjected.kind, 'artifact');
  assert.equal(liveProjected.source, 'session_artifact');
  assert.equal(liveProjected.span, 'full');
  assert.equal(
    liveProjected.isolatedPanelUrl,
    '/workspace-assets/ws-cfd-01/.phytory/artifacts/flow-field/index.html?rev=2',
  );
  assert.deepEqual(liveProjected.provenance, {
    generativeArtifact: true,
    artifactId: 'flow-field',
    scopeId: 'ws-cfd-01',
    viewId: 'flow-field-view',
    entry: 'index.html',
    artifactPath: '.phytory/artifacts/flow-field/index.html',
    revision: 2,
    panelUrl: '/workspace-assets/ws-cfd-01/.phytory/artifacts/flow-field/index.html?rev=2',
    entryUrl: '/workspace-assets/ws-cfd-01/.phytory/artifacts/flow-field/index.html?rev=2',
  });

  const hydratedSaved = buildReportStageCardFromArtifact({
    scopeId: 'ws-cfd-01',
    artifactId: 'flow-field',
    viewId: 'flow-field-view',
    title: '二维涡量场微应用',
    subtitle: '实时剖切流线',
    description: '读取工作区 CSV 并交互渲染涡核。',
    entry: 'index.html',
    revision: 2,
    source: 'workspace_view',
    viewPath: '.phytory/views/flow-field-view.json',
    savedRevision: 2,
    savedHash: 'a1b2c3d4',
  });
  assert.ok(hydratedSaved);
  assert.equal(hydratedSaved.id, liveProjected.id);
  assert.equal(hydratedSaved.viewId, liveProjected.viewId);
  assert.equal(hydratedSaved.isolatedPanelUrl, liveProjected.isolatedPanelUrl);
  assert.equal(hydratedSaved.provenance.artifactId, liveProjected.provenance.artifactId);
  assert.equal(hydratedSaved.provenance.viewId, liveProjected.provenance.viewId);
  assert.equal(hydratedSaved.provenance.artifactPath, liveProjected.provenance.artifactPath);
  assert.equal(hydratedSaved.provenance.panelUrl, liveProjected.provenance.panelUrl);
  assert.equal(hydratedSaved.provenance.viewPath, '.phytory/views/flow-field-view.json');

  // Rejects reserved non-microapp directories and invalid artifactId
  assert.equal(buildReportStageCardFromArtifact({ workspaceId: 'ws-1', artifactId: 'deliveries' }), null);
  assert.equal(buildReportStageCardFromArtifact({ workspaceId: 'ws-1', artifactId: '../escape' }), null);
});
