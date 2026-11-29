import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { WorkbenchNode, WorkbenchEdge } from './model.ts';
import {
  applySelectedAuditCandidate,
  buildArchAuditNodeDataPatch,
  buildCanvasTopologySnapshot,
  createInitialArchAuditNodeState,
  detectArchAuditSlashIntent,
  shouldShowArchAuditPanel,
} from './phytory-arch-audit-flow.ts';

const WORKBENCH_SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');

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

test('cross-seam #43 <-> #45: diagnostic missing-seam jump and draft slash input route directly into ArchAuditPanel', () => {
  // 1. shouldShowArchAuditPanel must detect draft branchDraftText and draftSkill as well
  assert.equal(
    shouldShowArchAuditPanel({
      question: '',
      topic: '',
      draftSkill: 'improve-codebase-architecture',
    }),
    true,
  );
  assert.equal(
    shouldShowArchAuditPanel({
      question: '',
      topic: '',
      questionDraft: { branchDraftText: '/improve-codebase-architecture 审计缺失接缝' },
    }),
    true,
  );

  // 2. Direct slash transition helper builds a non-draft audit node patch
  const patch = buildArchAuditNodeDataPatch({
    text: '/improve-codebase-architecture 针对 diag-01 接缝缺失开展审计',
    intent: 'audit',
  });
  assert.equal(patch.topic, '/improve-codebase-architecture');
  assert.equal(patch.draftSkill, 'improve-codebase-architecture');
  assert.equal(patch.questionDraft, undefined);
  assert.equal(shouldShowArchAuditPanel(patch), true);

  // 3. CanvasDraftNodeCard, ResearchCanvasDraftInput, and DiagnosticLoopCard all wire into ArchAuditPanel
  const draftCardSrc = readFileSync(join(WORKBENCH_SRC, 'canvas', 'CanvasDraftNodeCard.tsx'), 'utf8');
  assert.match(draftCardSrc, /import\s+\{\s*ArchAuditPanel\s*\}\s+from\s+'\.\/ArchAuditPanel\.tsx'/);
  assert.match(draftCardSrc, /shouldShowArchAuditPanel\(data\)/);
  assert.match(draftCardSrc, /<ArchAuditPanel/);

  const draftInputSrc = readFileSync(join(WORKBENCH_SRC, 'canvas', 'ResearchCanvasDraftInput.tsx'), 'utf8');
  assert.match(draftInputSrc, /detectArchAuditSlashIntent/);
  assert.match(draftInputSrc, /tab:\s*'audit'/);

  const diagCardSrc = readFileSync(join(WORKBENCH_SRC, 'canvas', 'nodes', 'DiagnosticLoopCard.tsx'), 'utf8');
  assert.match(diagCardSrc, /openAsAuditNode:\s*true/);
  assert.match(diagCardSrc, /tab:\s*'audit'/);
});
