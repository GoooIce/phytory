import assert from 'node:assert/strict';
import test from 'node:test';
import {
  OFFLINE_SANDBOX_CHANNEL,
  OFFLINE_SANDBOX_EXTERNAL_LINK_EVENT,
  dispatchSandboxWindowMessage,
} from './phytory-offline-sandbox.ts';

test('dispatchSandboxWindowMessage accepts only the 3 whitelisted schemas from matching iframe window and drops invalid/foreign messages fail-closed', () => {
  const iframeWindow = { id: 'sandbox-frame-1' } as unknown as MessageEventSource;
  const otherWindow = { id: 'foreign-frame' } as unknown as MessageEventSource;
  const received: string[] = [];
  const rejected: string[] = [];
  const externalLinks: string[] = [];

  const handlers = {
    expectedSource: iframeWindow,
    bridgeNonce: 'nonce-1234567890abcdef',
    onSelectCandidate: (msg: { candidateId: string }) => {
      received.push(`audit:${msg.candidateId}`);
    },
    onTeachNavigateLocal: (msg: { targetPath: string }) => {
      received.push(`nav:${msg.targetPath}`);
    },
    onTeachSubmitQuizSummary: (msg: { score: number; total: number }) => {
      received.push(`quiz:${msg.score}/${msg.total}`);
    },
    onExternalLinkRequest: (req: { url: string }) => {
      externalLinks.push(req.url);
    },
    onRejected: (reason: string) => {
      rejected.push(reason);
    },
  };

  // Foreign source is ignored cleanly without invoking callbacks
  const foreignRes = dispatchSandboxWindowMessage(
    {
      source: otherWindow,
      data: {
        channel: OFFLINE_SANDBOX_CHANNEL,
        type: 'audit:select-candidate',
        reportId: 'audit-1',
        candidateId: 'cand-1',
        title: 'Should ignore foreign source',
      },
    },
    handlers,
  );
  assert.equal(foreignRes.outcome, 'ignored_source');
  assert.equal(received.length, 0);

  // 1. Valid audit:select-candidate
  const r1 = dispatchSandboxWindowMessage(
    {
      source: iframeWindow,
      data: {
        channel: OFFLINE_SANDBOX_CHANNEL,
        type: 'audit:select-candidate',
        reportId: 'audit-1',
        candidateId: 'cand-1',
        title: '收口浅层模块',
        severity: 'high',
        domain: 'code',
        files: ['src/a.ts'],
        vocabularyTags: ['module', 'seam'],
      },
    },
    handlers,
  );
  assert.equal(r1.outcome, 'accepted');

  // 2. Valid teach:navigate-local
  const r2 = dispatchSandboxWindowMessage(
    {
      source: iframeWindow,
      data: {
        channel: OFFLINE_SANDBOX_CHANNEL,
        type: 'teach:navigate-local',
        trackSlug: 'stat-101',
        targetPath: 'lessons/01.html',
      },
    },
    handlers,
  );
  assert.equal(r2.outcome, 'accepted');

  // 3. Valid teach:submit-quiz-summary
  const r3 = dispatchSandboxWindowMessage(
    {
      source: iframeWindow,
      data: {
        channel: OFFLINE_SANDBOX_CHANNEL,
        type: 'teach:submit-quiz-summary',
        trackSlug: 'stat-101',
        lessonId: 'l1',
        score: 3,
        total: 4,
      },
    },
    handlers,
  );
  assert.equal(r3.outcome, 'accepted');

  // 4. Unknown / disallowed message -> fail-closed drop
  const r4 = dispatchSandboxWindowMessage(
    {
      source: iframeWindow,
      data: {
        channel: OFFLINE_SANDBOX_CHANNEL,
        type: 'audit:exec-arbitrary',
        payload: 'bad',
      },
    },
    handlers,
  );
  assert.equal(r4.outcome, 'rejected');

  // 5. External link with forged nonce -> fail-closed drop
  const r5 = dispatchSandboxWindowMessage(
    {
      source: iframeWindow,
      data: {
        channel: OFFLINE_SANDBOX_CHANNEL,
        type: OFFLINE_SANDBOX_EXTERNAL_LINK_EVENT,
        nonce: 'forged-nonce',
        url: 'https://example.com',
      },
    },
    handlers,
  );
  assert.equal(r5.outcome, 'rejected');

  // 6. External link with valid nonce -> routed to host confirmation handler
  const r6 = dispatchSandboxWindowMessage(
    {
      source: iframeWindow,
      data: {
        channel: OFFLINE_SANDBOX_CHANNEL,
        type: OFFLINE_SANDBOX_EXTERNAL_LINK_EVENT,
        nonce: 'nonce-1234567890abcdef',
        url: 'https://martinfowler.com/architecture/',
        label: 'Architecture Reference',
      },
    },
    handlers,
  );
  assert.equal(r6.outcome, 'external_link');

  assert.deepEqual(received, ['audit:cand-1', 'nav:lessons/01.html', 'quiz:3/4']);
  assert.deepEqual(externalLinks, ['https://martinfowler.com/architecture/']);
  assert.equal(rejected.length, 2);
});
