import assert from 'node:assert/strict';
import test from 'node:test';
import { useWorkbench } from '../store.ts';
import { emptyHistory } from './history.ts';
import { decodeGraph } from './model.ts';
import {
  openBranchDraft,
  openFanInDraft,
  openThoughtDraft,
  saveBranchQuestionText,
} from './canvas-draft-store.ts';
import { submitInlineCanvasDraft } from './canvas-turn/index.ts';
import { validateResearchGoal } from './structured-research/index.ts';
import { groupAndFilterSlashSkills } from './canvas-slash-skills.ts';

/**
 * ADR-0002 runtime isolation checks:
 * 1. Phytory Skills slash discovery and canvas planning / inline draft submission
 *    never read or write `/api/human-records` or `/api/human-decisions`.
 * 2. Retired legacy planning protocols (`research-consultation.v1`,
 *    `research-opportunity.v1`) are rejected at validation boundaries.
 */
test('Phytory Skills discovery and canvas inline draft execution never touch /api/human-records or /api/human-decisions', async t => {
  const fetchCalls: Array<{ url: string; method: string }> = [];
  const oldFetch = globalThis.fetch;
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? 'GET').toUpperCase();
    fetchCalls.push({ url, method });
    if (url.includes('/api/human-records') || url.includes('/api/human-decisions')) {
      throw new Error(`Forbidden ledger access from Phytory Skills / canvas planning: ${method} ${url}`);
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      __dshThoughtDagHost: {
        sessions: {
          create: async () => ({ sessionId: 'sess-iso-1' }),
          sendPrompt: async () => ({ ok: true, requestId: 'req-iso-1' }),
        },
        canvasExecution: {
          create: async () => 'sess-iso-1',
          observe: async () => ({
            release: () => {},
            submit: async (_prompt: string, before: (id: string) => Promise<void>) => {
              await before('rpc-iso-1');
              return { accepted: true };
            },
          }),
        },
      },
    },
  });

  t.after(() => {
    globalThis.fetch = oldFetch;
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });

  const graph = decodeGraph({
    nodes: [
      { id: 'src-1', position: { x: 80, y: 80 }, data: { kind: 'thought', question: '背景问题', response: '已有回答摘要' } },
      { id: 'src-2', position: { x: 80, y: 320 }, data: { kind: 'note', question: '实验记录要点' } },
    ],
    edges: [],
  })!;
  useWorkbench.setState({
    ready: true,
    source: 'project',
    projectId: 'proj-ledger-iso',
    projectName: '账本隔离测试画布',
    readOnly: false,
    recordPresentation: false,
    switchingProject: false,
    projectRecovery: null,
    nodes: graph.nodes,
    edges: graph.edges,
    history: emptyHistory(),
    revision: 0,
  });

  // 1) Slash-skill filtering stays strictly read-only and never touches ledger endpoints.
  const grouped = groupAndFilterSlashSkills([
    { name: 'lit-review', description: '文献综述', source: 'project-dsh', path: '/workspace/.dsh/skills/lit-review/SKILL.md' },
    { name: 'experiment-design', description: '实验设计', source: 'project-dsh', path: '/workspace/.dsh/skills/experiment-design/SKILL.md' },
  ], 'lit');
  assert.equal(grouped.projectGroup.items.length, 1);
  assert.equal(grouped.projectGroup.label, '禾络技能');

  // 2) Creating root, branch, and fan-in thought drafts and editing text touches zero ledger endpoints.
  const rootId = openThoughtDraft({ position: { x: 420, y: 80 } });
  assert.ok(rootId.startsWith('thought-'));
  saveBranchQuestionText(rootId, '/lit-review 梳理近三年低氮调控机制');

  const branchId = openBranchDraft('src-1');
  saveBranchQuestionText(branchId, '基于已有回答补充验证设计');

  const fanInId = openFanInDraft(['src-1', 'src-2']);
  saveBranchQuestionText(fanInId, '合并两份材料生成下一步核查清单');

  // 3) Submitting an inline canvas draft makes zero requests to /api/human-records or /api/human-decisions.
  await submitInlineCanvasDraft(rootId, { text: '/lit-review 梳理近三年低氮调控机制' }).catch(() => {});

  const ledgerCalls = fetchCalls.filter(
    call => call.url.includes('/api/human-records') || call.url.includes('/api/human-decisions'),
  );
  assert.deepEqual(ledgerCalls, []);
});

test('validateResearchGoal rejects retired legacy planning protocols', () => {
  for (const protocol of ['research-consultation.v1', 'research-opportunity.v1']) {
    assert.throws(
      () => validateResearchGoal({
        text: '测试旧协议拒绝',
        protocol: protocol as 'investigation.v1',
        maxCalls: 8,
        deadlineMs: 60_000,
      }),
      /研究协议|不支持|协议/,
    );
  }
});
