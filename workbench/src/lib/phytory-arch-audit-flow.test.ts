import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkbenchNode, WorkbenchEdge } from './model.ts';
import {
  applySelectedAuditCandidate,
  buildCanvasTopologySnapshot,
  createInitialArchAuditNodeState,
  detectArchAuditSlashIntent,
  shouldShowArchAuditPanel,
} from './phytory-arch-audit-flow.ts';

test('detectArchAuditSlashIntent detects /improve-codebase-architecture and /setup-ts-deep-modules user intents', () => {
  assert.equal(detectArchAuditSlashIntent('/improve-codebase-architecture 审计分析管线'), 'audit');
  assert.equal(detectArchAuditSlashIntent('/setup-ts-deep-modules 配置边界规则'), 'setup-ts');
  assert.equal(detectArchAuditSlashIntent('/grill-with-docs 讨论问题'), null);

  assert.equal(shouldShowArchAuditPanel({ question: '/improve-codebase-architecture', topic: '' }), true);
  assert.equal(shouldShowArchAuditPanel({ question: '普通问题', topic: '' }), false);
});

test('applySelectedAuditCandidate selects matching report candidate and opens inline dual-option discussion', () => {
  const base = createInitialArchAuditNodeState({
    schema_version: 'phytory-arch-audit/1',
    reportId: 'audit-demo-1',
    createdAt: '2026-04-01T00:00:00Z',
    workspacePath: '/Users/example/ws',
    hotspotSource: 'non-git-fallback',
    storageTier: 'runtime',
    reportPath: '.phytory/runtime/audits/audit-demo-1.html',
    excludedSummary: { runtimeExcluded: true, ignoredDirs: ['.phytory/runtime'], skippedLargeFiles: 2, scannedFiles: 6 },
    candidates: [
      {
        id: 'cand-1',
        title: '收口数据加载浅模块',
        severity: 'high',
        domain: 'pipeline',
        summary: '3 处脚本重复解析 CSV。',
        files: ['pipeline/a.py', 'pipeline/b.py'],
        vocabularyTags: ['module', 'interface', 'seam'],
        currentProblem: '解析分散',
        deepeningProposal: '收口为单一深模块',
        dualOptions: {
          optionA: { label: '方案 A', interfaceSummary: '单一入口', seamImpact: '黑盒测试', tradeoff: '改动略大' },
          optionB: { label: '方案 B', interfaceSummary: '薄适配器', seamImpact: '渐进迁移', tradeoff: '保留胶水' },
        },
      },
    ],
    canvasTopologySuggestions: [],
  }, {
    assembledHtml: '<html></html>',
    bridgeNonce: 'nonce-0123456789abcdef',
    workspaceSignals: ['typescript'],
  });

  const next = applySelectedAuditCandidate(base, {
    channel: 'phytory-offline-sandbox/1',
    type: 'audit:select-candidate',
    reportId: 'audit-demo-1',
    candidateId: 'cand-1',
    title: '收口数据加载浅模块',
    severity: 'high',
    domain: 'pipeline',
    files: ['pipeline/a.py', 'pipeline/b.py'],
    vocabularyTags: ['module', 'interface', 'seam'],
  });

  assert.equal(next.selectedCandidateId, 'cand-1');
  assert.equal(next.selectedOption, 'optionA');
  assert.equal(next.discussionOpen, true);
  assert.equal(next.tsDeepModulesAvailable, true);
});

test('buildCanvasTopologySnapshot extracts read-only node/edge summary without mutating canvas positions', () => {
  const nodes = [
    { id: 'n1', position: { x: 10, y: 20 }, data: { kind: 'thought', question: '节点 1' } },
    { id: 'n2', position: { x: 100, y: 200 }, data: { kind: 'thought', question: '节点 2' } },
  ] as unknown as WorkbenchNode[];
  const edges = [
    { id: 'e1', source: 'n1', target: 'n2', data: { edgeRole: 'thought' } },
  ] as unknown as WorkbenchEdge[];

  const snap = buildCanvasTopologySnapshot(nodes, edges);
  assert.equal(snap.nodes.length, 2);
  assert.equal(snap.edges.length, 1);
  assert.deepEqual(nodes[0].position, { x: 10, y: 20 });
});
