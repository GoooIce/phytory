import assert from 'node:assert/strict';
import test from 'node:test';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HostApiError, createMemoryHostJsonTransport } from './host-json-transport.ts';
import {
  completePhytoryWizardStep,
  computeWizardStepStates,
  isBoundaryConfirmError,
  isEnvGitignoreBlockedError,
  submitPhytoryWizardSecret,
  type WizardBundleResponse,
} from './phytory-wizard-client.ts';
import { PhytoryApiError } from './phytory-work-client.ts';
import { openPhytoryWizardDrawer, usePhytoryCollabUi } from './phytory-collab-ui-store.ts';
import { loadTsxHarness } from './test-tsx-ssr.ts';

const resolveDir = dirname(fileURLToPath(import.meta.url));

test('wizard drawer opens, switches targets, and clears transient state on close', () => {
  const first = { workItemId: 'spc-001', workItemTitle: '外部配置' };
  const second = { slug: 'resume-setup' };
  try {
    openPhytoryWizardDrawer(first);
    assert.deepEqual(usePhytoryCollabUi.getState().wizardTarget, first);
    usePhytoryCollabUi.getState().openWizardDrawer(second);
    assert.deepEqual(usePhytoryCollabUi.getState().wizardTarget, second);
    usePhytoryCollabUi.getState().closeWizardDrawer();
    assert.equal(usePhytoryCollabUi.getState().wizardTarget, null);
  } finally {
    usePhytoryCollabUi.getState().closeWizardDrawer();
  }
});

test('wizard client computes auto-skipped steps from live probes and detects gate errors', () => {
  const states = computeWizardStepStates(
    [
      { id: 's1', title: '打开控制台', kind: 'manual', description: '', irreversible: false },
      {
        id: 's2',
        title: '写入密钥',
        kind: 'secret',
        description: '',
        irreversible: false,
        secretTarget: { target: 'env', key: 'API_KEY', envFile: '.env' },
      },
      { id: 's3', title: '切换队列', kind: 'irreversible', description: '', irreversible: true },
    ],
    ['s1'],
    [{ stepId: 's2', key: 'API_KEY', target: 'env', envFile: '.env', configured: true, autoSkipped: true }],
  );

  assert.equal(states[0].done, true);
  assert.equal(states[0].autoSkipped, false);
  assert.equal(states[1].done, true);
  assert.equal(states[1].autoSkipped, true);
  assert.equal(states[2].done, false);

  const envBlocked = new PhytoryApiError(409, 'blocked', 'ENV_NOT_GITIGNORED', { envFile: '.env' });
  assert.equal(isEnvGitignoreBlockedError(envBlocked), true);
  assert.equal(isBoundaryConfirmError(envBlocked), false);

  const boundaryBlocked = new PhytoryApiError(409, 'confirm', 'BOUNDARY_CONFIRMATION_REQUIRED');
  assert.equal(isBoundaryConfirmError(boundaryBlocked), true);
  assert.equal(isEnvGitignoreBlockedError(boundaryBlocked), false);
});

test('wizard client HTTP routes surface HostApiError gate errors via injected transport', async () => {
  const transport = createMemoryHostJsonTransport({
    'POST /thoughtdag/api/phytory/wizards/setup/secret': {
      status: 409,
      body: {
        error: '.env 未写入 .gitignore',
        code: 'ENV_NOT_GITIGNORED',
        envFile: '.env',
      },
    },
    'POST /thoughtdag/api/phytory/wizards/setup/step': {
      status: 409,
      body: {
        error: '不可逆步骤需要边界确认',
        code: 'BOUNDARY_CONFIRMATION_REQUIRED',
      },
    },
  });

  await assert.rejects(
    () => submitPhytoryWizardSecret(
      'ws-1',
      'setup',
      { stepId: 's2', key: 'API_KEY', target: 'env', value: 'demo-val' },
      { transport },
    ),
    (error: unknown) => {
      assert.ok(error instanceof HostApiError);
      assert.equal(isEnvGitignoreBlockedError(error), true);
      assert.equal(error.details?.envFile, '.env');
      return true;
    },
  );

  await assert.rejects(
    () => completePhytoryWizardStep('ws-1', 'setup', { stepId: 's3' }, { transport }),
    (error: unknown) => {
      assert.ok(error instanceof HostApiError);
      assert.equal(isBoundaryConfirmError(error), true);
      return true;
    },
  );
});

test('wizard client routes credential-vault secrets strictly through host HTTP route (native ctx.credentials), never legacy desktop IPC', async () => {
  const seenRequests: Array<{ method: string; url: string }> = [];
  let legacyIpcCalled = false;
  const transport = createMemoryHostJsonTransport({
    'POST /thoughtdag/api/phytory/wizards/setup/secret': (req) => {
      seenRequests.push({ method: req.method, url: req.url });
      return {
        status: 200,
        body: {
          receipt: {
            ok: true,
            stepId: 's-cred',
            key: 'LAB_API_TOKEN',
            target: 'credential-vault',
            configured: true,
            redactedPreview: '••••••••',
            configuredAt: '2026-12-20T00:00:00.000Z',
          },
          state: {
            schemaVersion: 'phytory-wizard/1',
            slug: 'setup',
            completedStepIds: ['s-cred'],
            nonSensitiveParams: {},
            secretKeyNames: ['LAB_API_TOKEN'],
            reusable: false,
            archivedScriptPath: null,
            updatedAt: '2026-12-20T00:00:00.000Z',
          },
          keyProbes: [
            { stepId: 's-cred', key: 'LAB_API_TOKEN', target: 'credential-vault', configured: true, autoSkipped: true, source: 'file' },
          ],
        },
      };
    },
  });

  const legacyEnv = {
    getDesktopBridge: () => ({
      wizard: {
        writeSecret: async () => {
          legacyIpcCalled = true;
          throw new Error('legacy desktop wizard.writeSecret IPC must never be invoked');
        },
      },
    }),
  } as unknown as Parameters<typeof submitPhytoryWizardSecret>[3] extends infer O
    ? O extends { env?: infer E } ? E : never
    : never;

  const res = await submitPhytoryWizardSecret(
    'ws-1',
    'setup',
    { stepId: 's-cred', key: 'LAB_API_TOKEN', target: 'credential-vault', value: 'sk-never-echo-999' },
    { transport, env: legacyEnv },
  );
  assert.equal(legacyIpcCalled, false);
  assert.equal(seenRequests.length, 1);
  assert.equal(res.receipt.configured, true);
  assert.equal(res.receipt.redactedPreview, '••••••••');
  assert.equal(JSON.stringify(res).includes('sk-never-echo-999'), false);
  assert.equal(res.keyProbes?.[0]?.source, 'file');
});

function makeWizardBundle(slug: string, title: string, workItemId: string | null = null): WizardBundleResponse {
  return {
    definition: {
      schemaVersion: 'phytory-wizard/1',
      slug,
      title,
      description: '',
      workItemId,
      reusable: false,
      steps: [],
    },
    state: {
      schemaVersion: 'phytory-wizard/1',
      slug,
      completedStepIds: [],
      nonSensitiveParams: {},
      secretKeyNames: [],
      reusable: false,
      archivedScriptPath: null,
      updatedAt: '2026-12-19T00:00:00Z',
    },
    keyProbes: [],
    templateSh: '#!/usr/bin/env bash\n',
    scriptRelPath: `.phytory/runtime/wizards/${slug}/template.sh`,
    storageScope: 'runtime',
    archivedScriptPath: null,
  };
}

test('PhytoryWizardDrawer does not write a default wizard on open and gates explicit creation through .phytory/ init gate (#303)', async () => {
  const harness = await loadTsxHarness<{
    loadWizardDrawerOnOpen: (args: {
      workspaceId: string;
      target: { slug?: string | null; workItemId?: string | null; workItemTitle?: string | null; presetDefinition?: unknown };
      fetchWizard: (workspaceId: string, slug: string) => Promise<WizardBundleResponse>;
      listWizards: (workspaceId: string) => Promise<Array<Omit<WizardBundleResponse, 'templateSh'>>>;
      saveWizard?: (workspaceId: string, def: unknown) => Promise<WizardBundleResponse>;
    }) => Promise<{ bundle: WizardBundleResponse | null; savedWizards: Array<{ slug: string; title: string }> }>;
    createWizardAfterInitGate: (args: {
      workspaceId: string;
      definition: unknown;
      actionLabel?: string;
      ensureInitialized: (opts: { workspaceId: string; action: string; actionLabel?: string }) => Promise<{ ok: boolean; status: string; error?: string }>;
      saveWizard: (workspaceId: string, def: unknown) => Promise<WizardBundleResponse>;
    }) => Promise<{ ok: true; bundle: WizardBundleResponse } | { ok: false; initGate: { ok: false; status: string; error?: string } }>;
    renderEmptyDrawer: (locale: 'zh' | 'en', target: { workItemId?: string | null; workItemTitle?: string | null }) => string;
  }>({
    resolveDir,
    prefix: 'phytory-wizard-drawer-adr0039-',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import {
        PhytoryWizardDrawer,
        createWizardAfterInitGate,
        loadWizardDrawerOnOpen,
      } from '../canvas/PhytoryWizardDrawer.tsx';
      import { usePhytoryCollabUi } from './phytory-collab-ui-store.ts';
      import { useWorkbench } from '../store.ts';

      export { createWizardAfterInitGate, loadWizardDrawerOnOpen };

      export function renderEmptyDrawer(locale, target) {
        const wbInit = useWorkbench.getInitialState();
        const prevWb = { ...wbInit };
        const collabInit = usePhytoryCollabUi.getInitialState();
        const prevCollab = { ...collabInit };
        const patch = {
          ready: true,
          source: 'project',
          projectId: 'proj-wiz',
          phytoryWorkspaceId: 'ws-wiz',
          readOnly: false,
          switchingProject: false,
          locale,
          nodes: [],
          edges: [],
        };
        useWorkbench.setState(patch);
        Object.assign(wbInit, patch);
        usePhytoryCollabUi.setState({ wizardTarget: target });
        Object.assign(collabInit, { wizardTarget: target });
        try {
          return renderToStaticMarkup(React.createElement(PhytoryWizardDrawer));
        } finally {
          Object.assign(wbInit, prevWb);
          useWorkbench.setState(prevWb);
          Object.assign(collabInit, prevCollab);
          usePhytoryCollabUi.setState(prevCollab);
        }
      }
    `,
  });

  try {
    const existingOther = makeWizardBundle('existing-alpha', 'Alpha Setup', 'WI-OTHER');
    const existingMatch = makeWizardBundle('existing-wi-1', 'WI-1 Setup', 'WI-1');
    const savedCalls: unknown[] = [];

    // 1. Opening with no slug and no matching work-item wizard (even with stray presetDefinition) must perform zero writes and return bundle: null
    const emptyOpen = await harness.exports.loadWizardDrawerOnOpen({
      workspaceId: 'ws-1',
      target: {
        workItemId: 'WI-MISSING',
        workItemTitle: 'Missing',
        presetDefinition: { slug: 'should-not-auto-save', title: 'Should Not Auto Save' },
      },
      listWizards: async () => [existingOther],
      fetchWizard: async () => {
        throw new Error('fetchWizard should not be called when no wizard matches');
      },
      saveWizard: async (_ws, def) => {
        savedCalls.push(def);
        return makeWizardBundle('unexpected', 'Unexpected');
      },
    });
    assert.equal(savedCalls.length, 0, 'opening without matching wizard must issue zero save calls even if presetDefinition is passed');
    assert.equal(emptyOpen.bundle, null);
    assert.deepEqual(emptyOpen.savedWizards, [{ slug: 'existing-alpha', title: 'Alpha Setup' }]);

    // 2. Opening with matching workItemId loads existing wizard read-only (zero writes)
    const matchedOpen = await harness.exports.loadWizardDrawerOnOpen({
      workspaceId: 'ws-1',
      target: { workItemId: 'WI-1', workItemTitle: 'Matched' },
      listWizards: async () => [existingOther, existingMatch],
      fetchWizard: async (_ws, slug) => {
        assert.equal(slug, 'existing-wi-1');
        return existingMatch;
      },
      saveWizard: async (_ws, def) => {
        savedCalls.push(def);
        return makeWizardBundle('unexpected', 'Unexpected');
      },
    });
    assert.equal(savedCalls.length, 0);
    assert.equal(matchedOpen.bundle?.definition.slug, 'existing-wi-1');
    assert.equal(matchedOpen.savedWizards.length, 2);

    // 3. Explicit create/preset cancels cleanly with zero writes if init gate is cancelled
    const cancelled = await harness.exports.createWizardAfterInitGate({
      workspaceId: 'ws-uninit',
      definition: { slug: 'setup-external-credentials' },
      actionLabel: 'Create Human Wizard',
      ensureInitialized: async () => ({ ok: false, status: 'cancelled' }),
      saveWizard: async (_ws, def) => {
        savedCalls.push(def);
        return makeWizardBundle('unexpected', 'Unexpected');
      },
    });
    assert.equal(cancelled.ok, false);
    assert.equal(savedCalls.length, 0, 'cancelled init gate must not invoke saveWizard');

    // 4. Explicit create/preset proceeds to saveWizard once init gate succeeds
    const created = await harness.exports.createWizardAfterInitGate({
      workspaceId: 'ws-uninit',
      definition: { slug: 'setup-external-credentials' },
      actionLabel: 'Create Human Wizard',
      ensureInitialized: async (opts) => {
        assert.equal(opts.workspaceId, 'ws-uninit');
        assert.equal(opts.action, 'init-workspace');
        return { ok: true, status: 'initialized-confirmed' };
      },
      saveWizard: async (_ws, def) => {
        savedCalls.push(def);
        return makeWizardBundle('setup-external-credentials', 'External Credentials');
      },
    });
    assert.equal(created.ok, true);
    assert.equal(savedCalls.length, 1);

    // 5. Empty state UI renders cleanly in both zh and en with explicit create & preset triggers
    const zhHtml = harness.exports.renderEmptyDrawer('zh', { workItemId: 'WI-MISSING', workItemTitle: 'Missing' });
    assert.match(zhHtml, /data-wizard-empty-state=""/);
    assert.match(zhHtml, /data-wizard-create-default=""/);
    assert.match(zhHtml, /data-wizard-preset="/);
    assert.doesNotMatch(zhHtml, /加载向导定义…/);

    const enHtml = harness.exports.renderEmptyDrawer('en', { workItemId: 'WI-MISSING', workItemTitle: 'Missing' });
    assert.match(enHtml, /data-wizard-empty-state=""/);
    assert.match(enHtml, /data-wizard-create-default=""/);
    assert.match(enHtml, /data-wizard-preset="/);
    assert.doesNotMatch(enHtml, /Loading wizard definition…/);
    assert.doesNotMatch(enHtml, /[\u4e00-\u9fff]/);
  } finally {
    await harness.dispose();
  }
});
