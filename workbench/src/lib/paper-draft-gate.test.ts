import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkbenchEdge, WorkbenchNode } from './model.ts';
import { evaluateCanvasPaperDraftIsolation, isPaperDraftCanvasNode, checkPaperDraftGateApi } from './paper-draft-gate.ts';

function makeNode(id: string, x: number, y: number, overrides: Partial<WorkbenchNode['data']> = {}): WorkbenchNode {
  return {
    id,
    position: { x, y },
    width: 408,
    height: 220,
    data: {
      kind: 'thought',
      question: '',
      response: '',
      summary: '',
      topic: '',
      isCollapsed: false,
      archived: false,
      tokenCount: 0,
      branchContext: '',
      evidence: null,
      evidenceSummary: '',
      instruction: '',
      linkUrl: '',
      linkTitle: '',
      attachmentNames: [],
      frameColor: 'gray',
      frameCarry: true,
      highlights: [],
      highlightCount: 0,
      isRoot: false,
      isBranch: false,
      isEvaluator: false,
      importSource: false,
      ...overrides,
    },
  };
}

test('canvas academic gate requires authoritative evidence, even with ordinary upstream context', () => {
  const contextNode = makeNode('n-context', 100, 100, { question: '长文素材' });
  const paperDraftNode = makeNode('n-paper-draft', 600, 100, {
    question: '/paper-draft 起草 Results 章节',
  });
  const fanInEdge: WorkbenchEdge = { id: 'context-edge', source: contextNode.id, target: paperDraftNode.id, data: { edgeRole: 'provenance', isCrossLink: true } };
  assert.equal(fanInEdge.data.edgeRole, 'provenance');
  assert.equal(fanInEdge.data.isCrossLink, true);

  // Without frozen EvidenceRecord or paper audit -> BLOCKED
  const blocked = evaluateCanvasPaperDraftIsolation({
    paperDraftNodeId: paperDraftNode.id,
    nodes: [contextNode, paperDraftNode],
    edges: [fanInEdge],
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.code, 'MISSING_AUTHORITATIVE_EVIDENCE');
  assert.equal(blocked.otherContextSources.length, 1);

  // Adding a frozen EvidenceRecord node via reference edge -> ALLOWED while keeping all 4 academic gates
  const evidenceNode = makeNode('n-ev-1', 100, 380, {
    record: {
      id: 'ev-frozen-100',
      kind: 'association',
      datasetVersion: 'v2026',
      fixture: false,
      validation: { status: 'validated' },
    } as unknown as WorkbenchNode['data']['record'],
  });
  const evEdge: WorkbenchEdge = {
    id: 'ref:n-ev-1->n-paper-draft',
    source: evidenceNode.id,
    target: paperDraftNode.id,
    data: { isCrossLink: true, edgeRole: 'thought' },
  };
  const allowed = evaluateCanvasPaperDraftIsolation({
    paperDraftNodeId: paperDraftNode.id,
    nodes: [contextNode, evidenceNode, paperDraftNode],
    edges: [fanInEdge, evEdge],
  });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.authoritativeEvidenceSources.length, 1);
  assert.equal(allowed.otherContextSources.length, 1);
});

test('host gate client posts to the independent route and reports host errors', async (t) => {
  const input = { workspaceId: 'ws-1', upstreamSources: [{ kind: 'thought', sourceId: 'context' }] };
  const result = { gate: { allowed: false, code: 'MISSING_AUTHORITATIVE_EVIDENCE' }, deliverables: null };
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/thoughtdag/api/phytory/paper-draft-gate');
    assert.equal(init.method, 'POST');
    assert.equal(init.credentials, 'same-origin');
    assert.deepEqual(JSON.parse(init.body as string), input);
    return Response.json(result);
  });
  assert.deepEqual(await checkPaperDraftGateApi(input), result);
  fetchMock.mock.mockImplementation(async () => Response.json({ error: '未找到本地工作区' }, { status: 404 }));
  await assert.rejects(checkPaperDraftGateApi(input), /未找到本地工作区/);
});

test('paper draft banner shows missing evidence without any upstream context and hides once allowed', async () => {
  const { build } = await import('esbuild');
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createRequire } = await import('node:module');
  const directory = await mkdtemp(join(tmpdir(), 'paper-gate-ui-'));
  try {
    const compiled = await build({
      stdin: { contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { PaperDraftGateBanner } from '../canvas/PaperDraftGateBanner.tsx';
        export const render = props => renderToStaticMarkup(<PaperDraftGateBanner {...props} />);
      `, resolveDir: import.meta.dirname, loader: 'tsx' },
      bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
    });
    const entry = join(directory, 'render.cjs');
    await writeFile(entry, compiled.outputFiles[0].text);
    const { render } = createRequire(import.meta.url)(entry);
    const paper = makeNode('paper', 0, 0, { question: '/paper-draft Results' });
    const context = makeNode('context', 0, 0);
    const edge: WorkbenchEdge = { id: 'in', source: context.id, target: paper.id, data: {} };
    for (const edges of [[], [edge]]) {
      const html = render({ nodeId: paper.id, data: paper.data, nodes: [paper, context], edges });
      assert.match(html, /缺少权威证据源/);
      assert.match(html, /data-paper-draft-gate-code="MISSING_AUTHORITATIVE_EVIDENCE"/);
      assert.equal((html.match(/data-paper-draft-gate-item=/g) ?? []).length, 4);
      assert.doesNotMatch(html, /已拦截/);
    }
    context.data.workspacePath = 'research/paper-audits/study-1.md';
    assert.equal(render({ nodeId: paper.id, data: paper.data, nodes: [paper, context], edges: [edge] }), '');
    assert.equal(render({ nodeId: context.id, data: context.data, nodes: [context], edges: [] }), '');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('paper draft detection accepts explicit skill, command question and command topic', () => {
  for (const data of [{ draftSkill: 'paper-draft' }, { question: ' /paper-draft Results' }, { topic: '/PAPER-DRAFT Abstract' }]) {
    assert.equal(isPaperDraftCanvasNode(makeNode('p', 0, 0, data)), true);
  }
  assert.equal(isPaperDraftCanvasNode(makeNode('p', 0, 0, { question: 'explain /paper-draft' })), false);
});

test('canvas gate recognizes audit sources and excludes watch, lineage, outgoing and missing sources', () => {
  const paper = makeNode('p', 0, 0, { question: '/paper-draft' });
  const auditPath = 'research/paper-audits/study-1.md';
  const edge: WorkbenchEdge = { id: 'e', source: 'a', target: 'p', data: {} };
  for (const data of [
    { workspacePath: auditPath },
    { academicArtifacts: [{ workspace_path: auditPath }] } as unknown as Partial<WorkbenchNode['data']>,
    { response: `See ${auditPath}` },
  ]) {
    const audit = makeNode('a', 0, 0, data);
    const evaluate = (edges: WorkbenchEdge[]) => evaluateCanvasPaperDraftIsolation({ paperDraftNodeId: paper.id, nodes: [paper, audit], edges });
    assert.equal(evaluate([edge]).allowed, true);
    for (const ignored of [
      { ...edge, data: { isWatch: true } },
      { ...edge, data: { isEvidenceLineage: true } },
      { ...edge, source: 'p', target: 'a' },
      { ...edge, source: 'missing' },
    ]) assert.equal(evaluate([ignored]).allowed, false);
  }
  for (const record of [{ id: 'fixture', fixture: true }, { id: 'invalid', validation: { status: 'failed' } }]) {
    const node = makeNode('a', 0, 0, { record: record as unknown as WorkbenchNode['data']['record'] });
    assert.equal(evaluateCanvasPaperDraftIsolation({ paperDraftNodeId: paper.id, nodes: [paper, node], edges: [edge] }).allowed, false);
  }
});
