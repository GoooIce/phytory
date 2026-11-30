import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeWizardStepStates,
  isBoundaryConfirmError,
  isEnvGitignoreBlockedError,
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
