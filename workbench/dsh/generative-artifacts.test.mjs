import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import {
  CONFINED_ARTIFACT_OFFLINE_CSP,
  buildConfinedArtifactOfflineCsp,
} from '../../packages/workbench-protocols/src/confined-asset-contract.mjs';
import { createDesktopProtocolHandler } from '../../apps/desktop/src/protocol-proxy.mjs';
import { createConfinedAssetsHandler } from './confined-assets.mjs';
import {
  GENERATIVE_ARTIFACTS_INSPECT_PATH,
  GENERATIVE_ARTIFACTS_LIST_PATH,
  GENERATIVE_ARTIFACTS_ROLLBACK_PATH,
  createGenerativeArtifactsFetchHandler,
  createGenerativeArtifactsHandler,
  createGenerativeArtifactsService,
} from './generative-artifacts.mjs';
import { createWorkspaceReportsHandler } from './workspace-reports.mjs';
import { extractArtifactTouchesFromPaths } from '../../packages/workbench-protocols/src/generative-artifact-contract.mjs';

function mockNodeReq(method, url, body = null, headers = {}) {
  const chunks = body === null ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')];
  const req = Readable.from(chunks);
  req.method = method;
  req.url = url;
  req.headers = {
    host: '127.0.0.1:3080',
    ...(method !== 'GET' ? { origin: 'http://127.0.0.1:3080', 'content-type': 'application/json' } : {}),
    ...headers,
  };
  return req;
}

async function callNodeHandler(handler, req) {
  const res = {
    status: 0,
    headers: {},
    body: Buffer.alloc(0),
    headersSent: false,
    writableEnded: false,
    writeHead(status, headers = {}) {
      this.status = status;
      this.headersSent = true;
      this.headers = Object.fromEntries(
        Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
      );
    },
    end(chunk) {
      this.writableEnded = true;
      if (chunk !== undefined) {
        this.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      }
    },
  };
  await handler(req, res);
  return {
    status: res.status,
    headers: res.headers,
    text: res.body.toString('utf8'),
    json: () => JSON.parse(res.body.toString('utf8')),
  };
}

test('generative-artifacts service tracks native disk file edits as revisions, blocks direct HTTP access to .revisions, rolls back cleanly, and saves to .phytory/views/', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gen-artifacts-service-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const wsDir = join(root, 'ws-research-1');
  const stateDir = join(root, 'state');
  const shellDir = join(root, 'shell');
  const outsideDir = join(root, 'outside');
  await Promise.all([
    mkdir(join(wsDir, '.phytory', 'artifacts', 'flow-field'), { recursive: true }),
    mkdir(join(wsDir, 'datasets'), { recursive: true }),
    mkdir(stateDir, { recursive: true }),
    mkdir(shellDir, { recursive: true }),
    mkdir(outsideDir, { recursive: true }),
  ]);

  const workspaceId = 'ws-research-1';
  const ctx = {
    workspaceRegistry: {
      get: (id) => (id === workspaceId ? { id, path: wsDir } : undefined),
    },
  };

  const service = createGenerativeArtifactsService(ctx, { stateDir });
  t.after(() => service.dispose());

  // 1. Simulate primary Agent creating files on disk in <workspace>/.phytory/artifacts/flow-field/
  const artifactDir = join(wsDir, '.phytory', 'artifacts', 'flow-field');
  await writeFile(
    join(artifactDir, 'artifact.json'),
    JSON.stringify({
      artifactId: 'flow-field',
      viewId: 'flow-field-view',
      title: '二维涡量场剖面微应用',
      entry: 'index.html',
      description: '离线读取工作区 CSV 流场网格并交互渲染流线。',
    }, null, 2),
    'utf8',
  );
  const v1Html = [
    '<!doctype html>',
    '<html><head><meta charset="utf-8">',
    '<script defer src="/workspace-assets/__runtime__/phytory-artifact-bridge.js"></script>',
    '<script defer src="./app.js"></script>',
    '</head><body><canvas id="field"></canvas></body></html>',
  ].join('\n');
  const v1Js = 'const STEP = 0.05;\nconsole.log("step", STEP);\n';
  await writeFile(join(artifactDir, 'index.html'), v1Html, 'utf8');
  await writeFile(join(artifactDir, 'app.js'), v1Js, 'utf8');
  await writeFile(join(wsDir, 'datasets', 'velocity.csv'), 'x,y,u,v\n0,0,1.2,-0.4\n', 'utf8');

  // Inspect discovers revision 1 and snapshots into hidden .revisions/1/
  const inspectV1 = await service.inspectArtifact({
    workspaceId,
    artifactId: 'flow-field',
    includeSource: true,
  });
  assert.equal(inspectV1.ok, true);
  assert.equal(inspectV1.scopeId, workspaceId);
  assert.equal(inspectV1.isSessionSandbox, false);
  assert.equal(inspectV1.artifact.artifactId, 'flow-field');
  assert.equal(inspectV1.artifact.viewId, 'flow-field-view');
  assert.equal(inspectV1.artifact.revision, 1);
  assert.equal(inspectV1.artifact.hygiene.clean, true);
  assert.equal(inspectV1.artifact.revisions.length, 1);
  assert.equal(
    inspectV1.artifact.entryUrl,
    '/workspace-assets/ws-research-1/.phytory/artifacts/flow-field/index.html?rev=1',
  );
  const jsFileEntry = inspectV1.artifact.files.find((f) => f.path === 'app.js');
  assert.ok(jsFileEntry);
  assert.equal(jsFileEntry.content, v1Js);

  // Re-inspecting unchanged files does NOT bump revision
  const inspectV1Again = await service.inspectArtifact({ workspaceId, artifactId: 'flow-field' });
  assert.equal(inspectV1Again.artifact.revision, 1);

  // 2. Simulate primary Agent applying a small native file edit diff to app.js
  const v2Js = 'const STEP = 0.015;\nconst COLOR_MODE = "vorticity";\nconsole.log("step", STEP, COLOR_MODE);\n';
  await writeFile(join(artifactDir, 'app.js'), v2Js, 'utf8');

  const inspectV2 = await service.inspectArtifact({
    workspaceId,
    artifactId: 'flow-field',
    includeSource: true,
  });
  assert.equal(inspectV2.artifact.revision, 2);
  assert.equal(inspectV2.artifact.revisions.length, 2);
  assert.notEqual(inspectV2.artifact.hash, inspectV1.artifact.hash);
  assert.equal(
    inspectV2.artifact.entryUrl,
    '/workspace-assets/ws-research-1/.phytory/artifacts/flow-field/index.html?rev=2',
  );
  assert.equal(inspectV2.artifact.files.find((f) => f.path === 'app.js').content, v2Js);

  // 3. Confined Asset Route serves active artifact with offline CSP + CSV data, while blocking .revisions/* with 403!
  const confinedHandler = createConfinedAssetsHandler(ctx, {
    resolveWorkspaceRootById: (id) => service.resolveScopeRoot(id),
  });
  const desktopHandler = createDesktopProtocolHandler({
    shellDir,
    getHostSession: () => null,
    resolveWorkspaceRootById: (id) => service.resolveScopeRoot(id),
  });

  const activeHtmlRes = await callNodeHandler(
    confinedHandler,
    mockNodeReq('GET', '/workspace-assets/ws-research-1/.phytory/artifacts/flow-field/index.html?rev=2', null, {
      origin: 'null',
    }),
  );
  assert.equal(activeHtmlRes.status, 200);
  assert.equal(
    activeHtmlRes.headers['content-security-policy'],
    buildConfinedArtifactOfflineCsp('http://127.0.0.1:3080'),
  );
  assert.notEqual(
    activeHtmlRes.headers['content-security-policy'],
    CONFINED_ARTIFACT_OFFLINE_CSP,
    'dsh HTTP response CSP must include exact http://127.0.0.1:3080/workspace-assets/ prefix alongside desktop prefix',
  );
  assert.equal(activeHtmlRes.text, v1Html);

  const csvRes = await desktopHandler(
    new Request('phytory-app://app/workspace-assets/ws-research-1/datasets/velocity.csv', {
      method: 'GET',
      headers: { origin: 'null' },
    }),
  );
  assert.equal(csvRes.status, 200);
  assert.equal(csvRes.headers.get('content-type'), 'text/csv; charset=utf-8');

  const hiddenRevisionRes = await callNodeHandler(
    confinedHandler,
    mockNodeReq('GET', '/workspace-assets/ws-research-1/.phytory/artifacts/flow-field/.revisions/1/app.js', null, {
      origin: 'null',
    }),
  );
  assert.equal(hiddenRevisionRes.status, 403, '.revisions must be 403 blocked on static HTTP route');

  // 4. Rollback restores revision 1 content on disk and bumps monotonic revision to 3 for deterministic hot-reload
  const rolledBack = await service.rollbackArtifact({
    workspaceId,
    artifactId: 'flow-field',
    targetRevision: 1,
  });
  assert.equal(rolledBack.ok, true);
  assert.equal(rolledBack.restoredFromRevision, 1);
  assert.equal(rolledBack.artifact.revision, 3);
  assert.equal(await readFile(join(artifactDir, 'app.js'), 'utf8'), v1Js);

  // 5. Save to workspace preset views goes exclusively through guarded /thoughtdag/api/workbench/reports/save-view
  const reportsHandler = createWorkspaceReportsHandler(ctx, {
    stateDir,
    generativeArtifactsService: service,
  });
  const savedRes = await callNodeHandler(
    reportsHandler,
    mockNodeReq('POST', '/thoughtdag/api/workbench/reports/save-view', {
      workspaceId,
      viewId: 'flow-field-saved',
      confirmed: true,
      view: {
        kind: 'generative_artifact',
        artifactId: 'flow-field',
        title: '已保存涡量场探索视图',
      },
    }),
  );
  assert.equal(savedRes.status, 201, savedRes.text);
  const saved = savedRes.json();
  assert.equal(saved.ok, true);
  assert.equal(saved.relativePath, '.phytory/views/flow-field-saved.json');
  const savedJson = JSON.parse(await readFile(join(wsDir, '.phytory', 'views', 'flow-field-saved.json'), 'utf8'));
  assert.equal(savedJson.viewId, 'flow-field-saved');
  assert.equal(savedJson.artifactId, 'flow-field');
  assert.equal(savedJson.readOnly, true);

  // Symlink inside artifact directory is ignored/rejected during sync and blocked by confined route
  const secretPath = join(outsideDir, 'secret.js');
  await writeFile(secretPath, 'SECRET', 'utf8');
  await symlink(secretPath, join(artifactDir, 'leak.js'));
  const afterSymlink = await service.inspectArtifact({ workspaceId, artifactId: 'flow-field', includeSource: true });
  assert.equal(afterSymlink.artifact.files.some((f) => f.path === 'leak.js'), false);
});

test('unbound session temporary sandbox (__session__:<sessionId>) authors, previews via confined route, edits, and rolls back over HTTP handlers', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gen-artifacts-unbound-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const stateDir = join(root, 'state');
  await mkdir(stateDir, { recursive: true });
  const ctx = { workspaceRegistry: { get: () => undefined } };

  const service = createGenerativeArtifactsService(ctx, { stateDir });
  t.after(() => service.dispose());

  const nodeHandler = createGenerativeArtifactsHandler(ctx, { stateDir }, service);
  const fetchHandler = createGenerativeArtifactsFetchHandler(ctx, { stateDir }, service);
  const confinedHandler = createConfinedAssetsHandler(ctx, {
    resolveWorkspaceRootById: (id) => service.resolveScopeRoot(id),
  });

  // 0. Unused /api/workbench/generative-artifacts/author route is removed (returns 404)
  const removedAuthorRes = await fetchHandler(
    new Request('http://127.0.0.1:3080/api/workbench/generative-artifacts/author', {
      method: 'POST',
      headers: {
        host: '127.0.0.1:3080',
        origin: 'http://127.0.0.1:3080',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ sessionId: 'sess-unbound-42', artifactId: 'pendulum-lab', files: { 'index.html': '<h1>x</h1>' } }),
    }),
  );
  assert.equal(removedAuthorRes.status, 404);

  // 1. Ensure unbound session sandbox directory and author files directly on disk (just like native write/edit tools)
  const ensured = await service.ensureSessionSandboxRoot('sess-unbound-42');
  assert.equal(ensured.scopeId, '__session__:sess-unbound-42');
  assert.ok(ensured.sandboxRoot.includes('generative-session-sandboxes'));

  const artifactDir = join(ensured.sandboxRoot, '.phytory', 'artifacts', 'pendulum-lab');
  await mkdir(artifactDir, { recursive: true });
  await writeFile(
    join(artifactDir, 'artifact.json'),
    JSON.stringify({
      artifactId: 'pendulum-lab',
      title: '双摆混沌轨迹仿真',
      description: '未绑定工作区会话的临时沙箱微应用。',
    }, null, 2),
    'utf8',
  );
  await writeFile(
    join(artifactDir, 'index.html'),
    '<!doctype html><html><head><script defer src="./sim.js"></script></head><body><canvas id="c"></canvas></body></html>',
    'utf8',
  );
  const simPath = join(artifactDir, 'sim.js');
  await writeFile(simPath, 'const G = 9.81;\n', 'utf8');

  // extractArtifactTouchesFromPaths maps session-sandbox disk paths cleanly to __session__:sess-unbound-42
  const touches = extractArtifactTouchesFromPaths([simPath]);
  assert.deepEqual(touches, [
    {
      artifactId: 'pendulum-lab',
      files: ['sim.js'],
      scopeId: '__session__:sess-unbound-42',
      sessionId: 'sess-unbound-42',
    },
  ]);

  const initialInspect = await fetchHandler(
    new Request(`http://127.0.0.1:3080${GENERATIVE_ARTIFACTS_INSPECT_PATH}?sessionId=sess-unbound-42&artifactId=pendulum-lab`),
  );
  assert.equal(initialInspect.status, 200);
  const authored = await initialInspect.json();
  assert.equal(authored.ok, true);
  assert.equal(authored.scopeId, '__session__:sess-unbound-42');
  assert.equal(authored.isSessionSandbox, true);
  assert.equal(authored.artifact.revision, 1);

  // 2. Preview over Confined Asset Route using encoded __session__:sess-unbound-42 scope!
  const assetRes = await callNodeHandler(
    confinedHandler,
    mockNodeReq(
      'GET',
      '/workspace-assets/__session__%3Asess-unbound-42/.phytory/artifacts/pendulum-lab/sim.js',
      null,
      { origin: 'null' },
    ),
  );
  assert.equal(assetRes.status, 200);
  assert.equal(assetRes.text, 'const G = 9.81;\n');

  // 3. Apply native disk edit to sim.js -> inspect records revision 2
  await writeFile(simPath, 'const G = 1.62; // lunar gravity\n', 'utf8');

  // 4. List & Inspect over GET routes
  const listRes = await callNodeHandler(
    nodeHandler,
    mockNodeReq('GET', `/thoughtdag${GENERATIVE_ARTIFACTS_LIST_PATH}?sessionId=sess-unbound-42`),
  );
  assert.equal(listRes.status, 200);
  assert.equal(listRes.json().artifacts.length, 1);

  const inspectRes = await callNodeHandler(
    nodeHandler,
    mockNodeReq('GET', `/thoughtdag${GENERATIVE_ARTIFACTS_INSPECT_PATH}?sessionId=sess-unbound-42&artifactId=pendulum-lab&includeSource=1`),
  );
  assert.equal(inspectRes.status, 200);
  assert.equal(inspectRes.json().artifact.revision, 2);

  // 5. Rollback over POST route restores G = 9.81
  const rollbackRes = await callNodeHandler(
    nodeHandler,
    mockNodeReq('POST', `/thoughtdag${GENERATIVE_ARTIFACTS_ROLLBACK_PATH}`, {
      sessionId: 'sess-unbound-42',
      artifactId: 'pendulum-lab',
    }),
  );
  assert.equal(rollbackRes.status, 200);
  assert.equal(rollbackRes.json().restoredFromRevision, 1);

  const afterRollbackJs = await callNodeHandler(
    confinedHandler,
    mockNodeReq(
      'GET',
      '/workspace-assets/__session__%3Asess-unbound-42/.phytory/artifacts/pendulum-lab/sim.js',
      null,
      { origin: 'null' },
    ),
  );
  assert.equal(afterRollbackJs.text, 'const G = 9.81;\n');

  // 6. Removed /api/workbench/generative-artifacts/save-view route returns 404 across both transports
  const removedSaveViewNodeRes = await callNodeHandler(
    nodeHandler,
    mockNodeReq('POST', '/thoughtdag/api/workbench/generative-artifacts/save-view', {
      scopeId: '__session__:sess-unbound-42',
      artifactId: 'pendulum-lab',
    }),
  );
  assert.equal(removedSaveViewNodeRes.status, 404);
  const removedSaveViewFetchRes = await fetchHandler(
    new Request('http://127.0.0.1:3080/api/workbench/generative-artifacts/save-view', {
      method: 'POST',
      headers: {
        host: '127.0.0.1:3080',
        origin: 'http://127.0.0.1:3080',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ workspaceId: 'ws-any', artifactId: 'pendulum-lab' }),
    }),
  );
  assert.equal(removedSaveViewFetchRes.status, 404);
});

test('migrateSandboxArtifactToWorkspace copies active non-symlink files from __session__:<sessionId> to bound workspace .phytory/artifacts/ (#297)', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gen-artifacts-migrate-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const stateDir = join(root, 'state');
  const extDir = join(root, 'ext-workspace');
  await mkdir(stateDir, { recursive: true });
  await mkdir(extDir, { recursive: true });
  await writeFile(join(extDir, 'notes.txt'), 'existing user file\n', 'utf8');

  const ctx = {
    workspaceRegistry: {
      get: (id) => (id === 'ws-ext-mig' ? { id: 'ws-ext-mig', path: extDir } : undefined),
    },
  };
  const service = createGenerativeArtifactsService(ctx, { stateDir });
  t.after(() => service.dispose());

  // 1. Author ephemeral artifact strictly in session sandbox -> external dir stays untouched
  const ensured = await service.ensureSessionSandboxRoot('sess-mig-1');
  const sandboxArtDir = join(ensured.sandboxRoot, '.phytory', 'artifacts', 'orbit-lab');
  await mkdir(join(sandboxArtDir, 'lib'), { recursive: true });
  await writeFile(
    join(sandboxArtDir, 'index.html'),
    '<!doctype html><html><head><title>轨道仿真器</title></head><body><canvas id="orb"></canvas></body></html>',
    'utf8',
  );
  await writeFile(join(sandboxArtDir, 'lib', 'calc.js'), 'window.ORBIT_G = 6.674e-11;\n', 'utf8');
  await writeFile(join(root, 'secret.js'), 'secret\n', 'utf8');
  await symlink(join(root, 'secret.js'), join(sandboxArtDir, 'leak.js'));

  const { readdir } = await import('node:fs/promises');
  assert.deepEqual(await readdir(extDir), ['notes.txt'], 'External workspace must have zero files created before explicit persistence');

  // 2. Migrate into target workspace on explicit save
  const migrated = await service.migrateSandboxArtifactToWorkspace({
    sourceScopeId: '__session__:sess-mig-1',
    workspaceId: 'ws-ext-mig',
    artifactId: 'orbit-lab',
  });
  assert.equal(migrated.ok, true);
  assert.equal(migrated.workspaceId, 'ws-ext-mig');
  assert.equal(migrated.artifact.scopeId, 'ws-ext-mig');
  assert.equal(migrated.artifact.isSessionSandbox, false);
  assert.equal(migrated.artifact.revision, 1);
  assert.equal(migrated.artifact.title, '轨道仿真器');
  assert.equal(migrated.artifact.files.some((f) => f.path === 'index.html'), true);
  assert.equal(migrated.artifact.files.some((f) => f.path === 'lib/calc.js'), true);
  assert.equal(migrated.artifact.files.some((f) => f.path === 'leak.js'), false, 'Symlinked files must never be migrated');
  assert.equal(
    await readFile(join(extDir, '.phytory', 'artifacts', 'orbit-lab', 'lib', 'calc.js'), 'utf8'),
    'window.ORBIT_G = 6.674e-11;\n',
  );
});
