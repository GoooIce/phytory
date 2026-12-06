import assert from 'node:assert/strict';
import test from 'node:test';
import { HostApiError, createMemoryHostJsonTransport } from './host-json-transport.ts';
import {
  completePhytoryWizardStep,
  computeWizardStepStates,
  isBoundaryConfirmError,
  isEnvGitignoreBlockedError,
  submitPhytoryWizardSecret,
} from './phytory-wizard-client.ts';
import { PhytoryApiError } from './phytory-work-client.ts';
import { openPhytoryWizardDrawer, usePhytoryCollabUi } from './phytory-collab-ui-store.ts';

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
