import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWorkspaceArtifactFileNode,
  mountWorkspaceArtifactCard,
} from './mount-workspace-artifact.ts';
import { decodeGraph, encodeGraph, type WorkbenchNode } from '../model.ts';
import { useWorkbench } from '../../store.ts';

function makeSourceNode(overrides: Partial<WorkbenchNode> = {}): WorkbenchNode {
  return {
    id: 'lit-node-1',
    position: { x: 120, y: 160 },
    width: 408,
    height: 300,
    data: {
      kind: 'thought',
      question: '/lit-review 玉米低氮',
      response: '已完成文献检索并落盘。',
      summary: '',
      topic: '',
      isCollapsed: false,
      archived: false,
      tokenCount: 0,
      branchContext: '',
      evidence: null,
      record: null,
      validationRecord: null,
      evidenceSummary: '',
      instruction: '',
      linkUrl: '',
      linkTitle: '',
      attachmentNames: [],
      frameColor: 'gray',
      frameCarry: false,
      highlights: [],
      highlightCount: 0,
      isRoot: false,
      isBranch: false,
      isEvaluator: false,
      importSource: false,
    },
    ...overrides,
  };
}

test('buildWorkspaceArtifactFileNode constructs a zero-upload @path file node and round-trips through graph codec', () => {
  const source = makeSourceNode();
  const node = buildWorkspaceArtifactFileNode(
    source,
    { kind: 'markdown', workspace_path: 'reports/lit-review/maize-ln.md', label: '综述报告' },
    { content: '# 玉米低氮文献综述\n\n已核实 12 篇。', size: 128 },
  );

  assert.equal(node.data.kind, 'file');
  assert.equal(node.data.question, 'maize-ln.md');
  assert.deepEqual(node.data.attachmentNames, ['maize-ln.md']);
  assert.equal(node.data.workspacePath, 'reports/lit-review/maize-ln.md');
  assert.equal(node.data.workspacePathStatus, 'matched');
  assert.deepEqual(node.data.workspacePathCandidates, ['reports/lit-review/maize-ln.md']);

  const rf = node.data.researchFile as Record<string, unknown>;
  assert.equal(rf.version, 1);
  assert.equal(rf.kind, 'local-file');
  assert.equal(rf.name, 'maize-ln.md');
  assert.equal(rf.mode, 'reference');
  assert.equal('handleId' in rf, false);

  const preview = node.data.materialPreview as Record<string, unknown>;
  assert.equal(preview.kind, 'markdown');
  assert.equal(preview.title, 'maize-ln.md');
  assert.equal('text' in preview, false, 'ADR-0011: canvas artifact card must store skeleton only, never full body text');
  assert.equal(node.data.sourceOrigin, 'workspace-ref');
  assert.equal(node.data.lineCount, 3);
  assert.deepEqual(node.data.outline?.map(item => item.title), ['玉米低氮文献综述']);
  assert.ok(node.position.y >= source.position.y + 300, 'should be placed adjacent without overlapping source');

  const decoded = decodeGraph({ nodes: [], edges: [] });
  assert.ok(decoded);
  const encoded = encodeGraph({ nodes: [source, node], edges: [] }, decoded);
  const roundTripped = decodeGraph(encoded);
  assert.ok(roundTripped);
  const rtNode = roundTripped.nodes.find(item => item.id === node.id);
  assert.ok(rtNode);
  assert.equal(rtNode.data.workspacePath, 'reports/lit-review/maize-ln.md');
  assert.equal(rtNode.data.workspacePathStatus, 'matched');
  assert.equal((rtNode.data.materialPreview as { text?: string })?.text, undefined);
  assert.equal(rtNode.data.lineCount, 3);
  assert.deepEqual(rtNode.data.outline?.map(item => item.title), ['玉米低氮文献综述']);
});

test('buildWorkspaceArtifactFileNode handles bibtex, csv, svg, and pdf artifacts', () => {
  const source = makeSourceNode();

  const bib = buildWorkspaceArtifactFileNode(
    source,
    { kind: 'bibtex', workspace_path: 'reports/lit-review/refs.bib' },
    '@article{wang2025, title={Maize N}}',
  );
  assert.equal((bib.data.materialPreview as { kind?: string; text?: string })?.kind, 'text');
  assert.equal((bib.data.materialPreview as { text?: string })?.text, undefined);
  assert.equal(bib.data.lineCount, 1);

  const csv = buildWorkspaceArtifactFileNode(
    source,
    { kind: 'table', workspace_path: 'outputs/summary.csv' },
    'gene,log2fc\nZm00001eb0001,1.8\n',
  );
  assert.equal((csv.data.materialPreview as { kind?: string })?.kind, 'table');
  assert.deepEqual((csv.data.materialPreview as { table?: { headers?: string[] } })?.table?.headers, ['gene', 'log2fc']);

  const pdf = buildWorkspaceArtifactFileNode(
    source,
    { kind: 'pdf', workspace_path: 'outputs/fig1.pdf' },
  );
  assert.equal((pdf.data.researchFile as { kind?: string; mode?: string })?.kind, 'local-pdf');
  assert.equal((pdf.data.researchFile as { mode?: string })?.mode, 'reference');
  assert.equal('handleId' in (pdf.data.researchFile as Record<string, unknown>), false);
});

test('buildWorkspaceArtifactFileNode fails closed on traversal, absolute, or empty paths', () => {
  const source = makeSourceNode();
  assert.throws(() => buildWorkspaceArtifactFileNode(source, { kind: 'markdown', workspace_path: '../secret.md' }));
  assert.throws(() => buildWorkspaceArtifactFileNode(source, { kind: 'markdown', workspace_path: '/etc/passwd' }));
  assert.throws(() => buildWorkspaceArtifactFileNode(source, { kind: 'markdown', workspace_path: 'dir\\bad.md' }));
  assert.throws(() => buildWorkspaceArtifactFileNode(source, { kind: 'markdown', workspace_path: '   ' }));
});

test('mountWorkspaceArtifactCard fetches workspace preview, inserts card, and deduplicates repeat clicks', async () => {
  const prevState = useWorkbench.getState();
  const prevWindow = (globalThis as { window?: unknown }).window;
  let readCalls = 0;

  try {
    const source = makeSourceNode();
    useWorkbench.setState({
      ready: true,
      source: 'project',
      projectId: 'proj-artifacts',
      readOnly: false,
      presentation: false,
      switchingProject: false,
      nodes: [source],
      edges: [],
    });

    (globalThis as { window?: unknown }).window = {
      __dshThoughtDagHost: {
        researchMaterials: {
          listWorkspaces: () => [{ workspaceId: 'ws-1', path: '/tmp/ws-1', sessionIds: [] }],
          readWorkspaceText: async ({ workspaceId, path }: { workspaceId?: string; path: string }) => {
            readCalls += 1;
            assert.equal(workspaceId, 'ws-1');
            assert.equal(path, 'reports/lit-review/summary.md');
            return { ok: true, path, name: 'summary.md', size: 42, truncated: false, content: '# Summary\nOK' };
          },
        },
      },
    };

    const first = await mountWorkspaceArtifactCard(source.id, {
      kind: 'markdown',
      workspace_path: 'reports/lit-review/summary.md',
    });
    assert.equal(first.alreadyMounted, false);
    assert.equal(readCalls, 1);

    const mounted = useWorkbench.getState().nodes.find(item => item.id === first.nodeId);
    assert.ok(mounted);
    assert.equal(mounted.data.workspacePath, 'reports/lit-review/summary.md');
    assert.equal((mounted.data.materialPreview as { text?: string })?.text, undefined);
    assert.equal(mounted.data.lineCount, 2);
    assert.deepEqual(mounted.data.outline?.map(item => item.title), ['Summary']);

    const second = await mountWorkspaceArtifactCard(source.id, {
      kind: 'markdown',
      workspace_path: 'reports/lit-review/summary.md',
    });
    assert.equal(second.alreadyMounted, true);
    assert.equal(second.nodeId, first.nodeId);
    assert.equal(readCalls, 1);
    assert.equal(useWorkbench.getState().nodes.length, 2);
  } finally {
    useWorkbench.setState(prevState, true);
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});
