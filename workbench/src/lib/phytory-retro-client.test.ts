import assert from 'node:assert/strict';
import test from 'node:test';
import { HostApiError, createMemoryHostJsonTransport } from './host-json-transport.ts';
import {
  applyPhytoryRetroApi,
  buildRetroApplyPayload,
  computeRetroSelectionSummary,
  detectDirectRetroCommand,
  fetchDiagnosticProbesApi,
  runPhytoryRetroApi,
  upsertRetroCanvasNode,
} from './phytory-retro-client.ts';
import type { RetroReport } from '../../../packages/workbench-protocols/src/phytory-retro-contract.mjs';

const SAMPLE_REPORT: RetroReport = {
  schema_version: 'phytory-retro/1',
  id: 'retro-2026-11-30-sprint',
  slug: '2026-11-30-sprint',
  title: '阶段复盘提案',
  createdAt: '2026-11-30T00:00:00.000Z',
  freshReadOnly: true,
  isGitRepo: true,
  artifactPath: '.phytory/artifacts/retros/2026-11-30-sprint.md',
  logCount: 2,
  redaction: { redactedCount: 3, matches: [{ category: 'secret', count: 2 }, { category: 'local-path', count: 1 }] },
  appliedIds: [],
  proposals: [
    {
      id: 'p-crit',
      severity: 'critical',
      kind: 'guardrail',
      targetKind: 'check',
      targetPath: '.phytory/checks/no-mock.json',
      title: '刹车 1 门禁',
      rationale: '拦住占位符',
      beforeContent: '',
      afterContent: '{}\n',
      diff: { addedCount: 1, removedCount: 0, lines: [{ kind: 'added', text: '{}' }] },
      checked: false,
      applied: false,
      requiresSecondaryConfirmation: false,
      secondaryConfirmed: false,
    },
    {
      id: 'p-hook',
      severity: 'low',
      kind: 'git-hook',
      targetKind: 'git-hook',
      targetPath: '.git/hooks/pre-commit',
      title: '本地 pre-commit',
      rationale: '需二次确认',
      beforeContent: '',
      afterContent: '#!/bin/sh\nexit 0\n',
      diff: { addedCount: 2, removedCount: 0, lines: [{ kind: 'added', text: '#!/bin/sh' }] },
      checked: false,
      applied: false,
      requiresSecondaryConfirmation: true,
      secondaryConfirmed: false,
    },
  ],
};

test('detectDirectRetroCommand matches /retro with optional focus arg', () => {
  assert.deepEqual(detectDirectRetroCommand('/retro'), { command: 'retro', arg: '' });
  assert.deepEqual(detectDirectRetroCommand('/retro 清理无效规则'), { command: 'retro', arg: '清理无效规则' });
  assert.equal(detectDirectRetroCommand('/triage foo'), null);
});

test('computeRetroSelectionSummary and buildRetroApplyPayload strictly filter unchecked and unconfirmed secondary items', () => {
  const empty = computeRetroSelectionSummary(SAMPLE_REPORT.proposals, {}, {});
  assert.equal(empty.checkedCount, 0);
  assert.equal(empty.readyToApplyCount, 0);
  assert.equal(empty.pendingSecondaryCount, 0);

  // Checked both, but secondary NOT confirmed on p-hook
  const partial = computeRetroSelectionSummary(
    SAMPLE_REPORT.proposals,
    { 'p-crit': true, 'p-hook': true },
    { 'p-hook': false },
  );
  assert.equal(partial.checkedCount, 2);
  assert.equal(partial.readyToApplyCount, 1);
  assert.equal(partial.pendingSecondaryCount, 1);

  const payload = buildRetroApplyPayload({
    workspaceId: 'ws-1',
    proposals: SAMPLE_REPORT.proposals,
    checkedMap: { 'p-crit': true, 'p-hook': true },
    secondaryConfirmedMap: { 'p-hook': true },
    glossaryAuthMap: {},
  });
  assert.deepEqual(payload.approvedIds, ['p-crit', 'p-hook']);
  assert.deepEqual(payload.secondaryConfirmedIds, ['p-hook']);
});

test('upsertRetroCanvasNode projects a non-blocking Retro Proposal card onto canvas without duplicating', () => {
  const first = upsertRetroCanvasNode([], 'ws-1', SAMPLE_REPORT);
  assert.equal(first.length, 1);
  assert.equal(first[0].id, 'retro:2026-11-30-sprint');
  assert.equal(first[0].data.retroProposal?.report.slug, '2026-11-30-sprint');
  assert.equal(first[0].data.retroProposal?.workspaceId, 'ws-1');

  const updated = upsertRetroCanvasNode(first, 'ws-1', { ...SAMPLE_REPORT, appliedIds: ['p-crit'] });
  assert.equal(updated.length, 1);
  assert.deepEqual(updated[0].data.retroProposal?.report.appliedIds, ['p-crit']);
});

test('retro client preserves HostApiError status/code/details and routes diagnostic probes through shared transport', async () => {
  let failProbes = false;
  const transport = createMemoryHostJsonTransport({
    'POST /thoughtdag/api/phytory-retro/run': {
      status: 409,
      body: {
        error: '复盘任务冲突',
        code: 'RETRO_ALREADY_RUNNING',
        activeSlug: '2026-11-30-sprint',
      },
    },
    'POST /thoughtdag/api/phytory-retro/2026-11-30-sprint/apply': {
      status: 500,
      rawText: 'internal error',
    },
    'GET /thoughtdag/api/phytory/diagnostics/probes': () => {
      if (failProbes) {
        return { status: 404, body: { error: 'no probes', code: 'PROBES_NOT_FOUND' } };
      }
      return {
        body: {
          probes: [
            {
              id: 'probe-1',
              phase: 1,
              title: '环境探针',
              command: 'node -v',
              packName: 'demo-pack',
            },
          ],
        },
      };
    },
  });

  await assert.rejects(
    () => runPhytoryRetroApi({ workspaceId: 'ws-1' }, { transport }),
    (error: unknown) => {
      assert.ok(error instanceof HostApiError);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'RETRO_ALREADY_RUNNING');
      assert.equal(error.details?.activeSlug, '2026-11-30-sprint');
      return true;
    },
  );

  await assert.rejects(
    () => applyPhytoryRetroApi('2026-11-30-sprint', { workspaceId: 'ws-1', approvedIds: ['p-crit'] }, { transport }),
    (error: unknown) => {
      assert.ok(error instanceof HostApiError);
      assert.equal(error.status, 500);
      assert.equal(error.message, '复盘服务请求失败（HTTP 500）');
      return true;
    },
  );

  const probes = await fetchDiagnosticProbesApi(1, { transport });
  assert.equal(probes.length, 1);
  assert.equal(probes[0].id, 'probe-1');
  assert.equal(transport.requests[2].url, '/thoughtdag/api/phytory/diagnostics/probes?phase=1');

  // Non-2xx probes response gracefully falls back to []
  failProbes = true;
  const emptyProbes = await fetchDiagnosticProbesApi(4, { transport });
  assert.deepEqual(emptyProbes, []);
});
