import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileSkillDraftPrompt,
  createRightPrefilledSkillDraft,
  parseAskHlGuidance,
} from './ask-hl-routes.ts';
import { useWorkbench } from '../../store.ts';
import { decodeGraph } from '../model.ts';

test('parseAskHlGuidance extracts structured route steps from /ask-hl markdown', () => {
  const markdown = [
    '根据当前卡点，建议走**路线 1｜模糊立题与文献破雾**：',
    '- [route-step: /lit-review | 开展开放文献检索与引文审计 | 围绕玉米低氮响应检索近5年开放文献，输出 PRISMA 漏斗]',
    '* `[route-step: external-data-scout | 检索公开补充数据 | 核查冻结库缺失特征 ZmNRT2.1 的公开数据集]`',
    '- [route-step: /lit-review | 开展开放文献检索与引文审计 | 围绕玉米低氮响应检索近5年开放文献，输出 PRISMA 漏斗]',
    '- [route-step: invalid skill | 坏格式 | 不应解析]',
  ].join('\n');

  const parsed = parseAskHlGuidance(markdown);
  assert.deepEqual(parsed.steps, [
    {
      skill: 'lit-review',
      title: '开展开放文献检索与引文审计',
      prompt: '围绕玉米低氮响应检索近5年开放文献，输出 PRISMA 漏斗',
    },
    {
      skill: 'external-data-scout',
      title: '检索公开补充数据',
      prompt: '核查冻结库缺失特征 ZmNRT2.1 的公开数据集',
    },
  ]);
  assert.equal(parsed.confusable, null);
});

test('parseAskHlGuidance extracts at most one concise confusable tip', () => {
  const markdown = [
    '先核对检索范围：',
    '[route-step: /lit-review | 文献检索 | 检索近5年低氮代谢组综述]',
    '',
    '> **易混淆辨析**：外部文献 vs 冻结 Evidence record — `/lit-review` 产出仅为 external / not_evidence 上下文，不能提升既有审计的 verdict 或 claim_level。',
    '> 补充提醒：引用全文前请确认 DOI。',
    '',
    '> 易混淆辨析：摘要 vs 全文 — 这第二条不应覆盖或追加为多条。',
  ].join('\n');

  const parsed = parseAskHlGuidance(markdown);
  assert.equal(parsed.steps.length, 1);
  assert.ok(parsed.confusable !== null);
  assert.equal(parsed.confusable.termA, '外部文献');
  assert.equal(parsed.confusable.termB, '冻结 Evidence record');
  assert.match(parsed.confusable.explanation, /external \/ not_evidence/);
  assert.doesNotMatch(parsed.confusable.summary, /摘要 vs 全文/);
});

test('parseAskHlGuidance handles non-blockquote confusable line and empty markdown', () => {
  const empty = parseAskHlGuidance('普通科研回答，不包含路由芯片。');
  assert.deepEqual(empty, { steps: [], confusable: null });

  const inline = parseAskHlGuidance('**易混淆辨析**：相关性 vs 因果：统计共变不等于调控因果。');
  assert.ok(inline.confusable !== null);
  assert.equal(inline.confusable.termA, '相关性');
  assert.equal(inline.confusable.termB, '因果');
  assert.match(inline.confusable.explanation, /统计共变不等于调控因果/);
});

test('compileSkillDraftPrompt normalizes leading slash and trims prompt', () => {
  assert.equal(
    compileSkillDraftPrompt({ skill: '/lit-review', prompt: '  检索玉米低氮文献  ' }),
    '/lit-review 检索玉米低氮文献',
  );
  assert.equal(
    compileSkillDraftPrompt({ skill: 'paper-plot', prompt: '' }),
    '/paper-plot',
  );
});

test('createRightPrefilledSkillDraft creates a right-hand connected standard draft prefilled with /<skill> <prompt>', () => {
  const prevState = useWorkbench.getState();
  try {
    const graph = decodeGraph({
      nodes: [
        {
          id: 'ask-hl-1',
          position: { x: 100, y: 120 },
          width: 408,
          height: 260,
          data: {
            kind: 'thought',
            question: '/ask-hl 我想梳理低氮研究路线',
            response: '[route-step: /lit-review | 文献检索 | 围绕玉米低氮检索近5年文献]',
            dshPreset: 'standard',
            dshTurnState: 'completed',
          },
        },
      ],
      edges: [],
    });
    assert.ok(graph);

    useWorkbench.setState({
      ready: true,
      source: 'project',
      projectId: 'proj-ask-hl',
      readOnly: false,
      presentation: false,
      switchingProject: false,
      nodes: graph.nodes,
      edges: graph.edges,
    });

    const childId = createRightPrefilledSkillDraft('ask-hl-1', {
      skill: 'lit-review',
      prompt: '围绕玉米低氮检索近5年文献',
    });

    const next = useWorkbench.getState();
    const child = next.nodes.find(item => item.id === childId);
    assert.ok(child, 'expected prefilled child draft node to be created');
    assert.equal(child.data.dshPreset, 'standard');
    assert.equal(child.data.questionDraft?.branchParentNodeId, 'ask-hl-1');
    assert.deepEqual(child.data.questionDraft?.sourceNodeIds, ['ask-hl-1']);
    assert.equal(child.data.questionDraft?.branchDraftText, '/lit-review 围绕玉米低氮检索近5年文献');
    assert.ok(child.position.x > 100, `expected child to be placed right of parent, got x=${child.position.x}`);
    assert.ok(
      next.edges.some(edge => edge.source === 'ask-hl-1' && edge.target === childId),
      'expected context edge connecting parent to child draft',
    );
  } finally {
    useWorkbench.setState(prevState, true);
  }
});
