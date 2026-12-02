import assert from 'node:assert/strict';
import test from 'node:test';
import { createSessionLogDecoder } from './session-turns.ts';
import {
  buildRecommendedRoundAnswers,
  extractSessionQaRounds,
  resolveQuestionRecommendation,
  summarizeDecidedRound,
} from './session-qa-rounds.ts';

test('resolveQuestionRecommendation and buildRecommendedRoundAnswers support explicit fields and option markers', () => {
  const questions = [
    {
      id: 'q-storage',
      question: '工作项真源采用哪种格式？',
      options: [
        { label: '纯 Markdown + YAML Frontmatter', description: '推荐：外部编辑器友好且 Git diff 清晰' },
        { label: '仅 SQLite', description: '不便外部直接阅读' },
      ],
    },
    {
      id: 'q-checks',
      question: '需要启用哪些确定性门禁？',
      multiSelect: true,
      recommendedOption: '类型检查',
      recommendationRationale: '先覆盖静态接口边界，避免回归。',
      options: [
        { label: '类型检查', description: 'tsc --noEmit' },
        { label: '合规门禁', description: '推荐：拦截敏感路径与违规依赖' },
      ],
    },
  ];

  const rec1 = resolveQuestionRecommendation(questions[0]);
  assert.equal(rec1?.labels[0], '纯 Markdown + YAML Frontmatter');
  assert.match(rec1?.rationale ?? '', /外部编辑器友好/);

  const rec2 = resolveQuestionRecommendation(questions[1]);
  assert.deepEqual(rec2?.labels, ['类型检查', '合规门禁']);

  const adopted = buildRecommendedRoundAnswers(questions);
  assert.deepEqual(adopted, [
    { id: 'q-storage', selected: ['纯 Markdown + YAML Frontmatter'], custom: '' },
    { id: 'q-checks', selected: ['类型检查', '合规门禁'], custom: '' },
  ]);
});

test('extractSessionQaRounds tracks unlimited sequential ask_user_question rounds and summarizes past decided points', () => {
  const q1 = [{ id: 'scope', question: '先做单机还是云同步？', options: [{ label: '本地单机' }, { label: '云同步' }] }];
  const q2 = [{ id: 'lens', question: '默认开启前沿聚光吗？', options: [{ label: '默认开启' }, { label: '默认关闭' }] }];
  const q3 = [{ id: 'export', question: '交付摘要需要哪些字段？', multiSelect: true, options: [{ label: 'Summary' }, { label: 'Evidence' }] }];

  const log = [
    JSON.stringify({ seq: 1, type: 'tool/call', data: { callId: 'c1', name: 'ask_user_question', arguments: JSON.stringify({ questions: q1 }) } }),
    JSON.stringify({ seq: 2, type: 'tool/result', data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'scope', selected: ['本地单机'] }] }) }] } } }),
    JSON.stringify({ seq: 3, type: 'tool/call', data: { callId: 'c2', name: 'ask_user_question', arguments: JSON.stringify({ questions: q2 }) } }),
    JSON.stringify({ seq: 4, type: 'tool/result', data: { message: { toolCallId: 'c2', isError: false, content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: 'lens', selected: ['默认开启'], custom: '顶栏保留全量开关' }] }) }] } } }),
    JSON.stringify({ seq: 5, type: 'tool/call', data: { callId: 'c3', name: 'ask_user_question', arguments: JSON.stringify({ questions: q3 }) } }),
  ].join('\n');

  const rounds = extractSessionQaRounds({
    log,
    activeInteraction: {
      key: 'question:s1:c3',
      kind: 'question',
      sessionId: 's1',
      callId: 'c3',
      toolName: 'ask_user_question',
      reason: null,
      answerable: true,
      questionState: 'open',
      questions: q3,
    },
  });

  assert.equal(rounds.length, 3);
  assert.equal(rounds[0].roundIndex, 1);
  assert.equal(rounds[0].status, 'recorded');
  assert.equal(rounds[1].roundIndex, 2);
  assert.equal(rounds[1].status, 'recorded');
  assert.equal(rounds[2].roundIndex, 3);
  assert.equal(rounds[2].status, 'open');
  assert.equal(rounds[2].answerable, true);

  const decided1 = summarizeDecidedRound(rounds[0]);
  assert.match(decided1, /本地单机/);
  const decided2 = summarizeDecidedRound(rounds[1]);
  assert.match(decided2, /默认开启/);
  assert.match(decided2, /顶栏保留全量开关/);

  // Pure projection from pre-decoded ParsedSession
  const decoder = createSessionLogDecoder();
  decoder.appendChunk(log);
  const parsed = decoder.finish();
  const fromParsed = extractSessionQaRounds({
    parsed,
    activeInteraction: {
      key: 'question:s1:c3',
      kind: 'question',
      sessionId: 's1',
      callId: 'c3',
      toolName: 'ask_user_question',
      reason: null,
      answerable: true,
      questionState: 'open',
      questions: q3,
    },
  });
  assert.deepEqual(fromParsed, rounds);
});
