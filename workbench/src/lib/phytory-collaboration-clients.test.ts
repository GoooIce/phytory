import assert from 'node:assert/strict';
import test from 'node:test';
import {
  QUESTIONNAIRE_STATUS_LABELS,
  buildInterviewQuestionsFromLines,
} from './phytory-questionnaire-client.ts';
import {
  computeWizardStepStates,
  isBoundaryConfirmError,
  isEnvGitignoreBlockedError,
} from './phytory-wizard-client.ts';
import { PhytoryApiError } from './phytory-work-client.ts';

test('questionnaire client helpers format status labels and parse interview lines', () => {
  assert.equal(QUESTIONNAIRE_STATUS_LABELS.drafted, '已起草');
  assert.equal(QUESTIONNAIRE_STATUS_LABELS.sent, '已发出');
  assert.equal(QUESTIONNAIRE_STATUS_LABELS.returned, '已回收');
  assert.equal(QUESTIONNAIRE_STATUS_LABELS.processed, '已升格');

  const qs = buildInterviewQuestionsFromLines([
    '1. 进样针是否在 9 月 10 日更换过？',
    '2. 是否有同日 QC 图谱？（选填）',
    '',
  ].join('\n'));
  assert.equal(qs.length, 2);
  assert.equal(qs[0].id, 'q1');
  assert.equal(qs[0].required, true);
  assert.equal(qs[1].id, 'q2');
  assert.equal(qs[1].required, false);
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
