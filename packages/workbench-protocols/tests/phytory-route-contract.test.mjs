import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PHYTORY_ROUTE_SCHEMA_VERSION,
  extractPhytoryRouteCardsFromToolCalls,
  validatePhytoryRoutePayload,
} from '../src/phytory-route-contract.mjs';

test('validates a well-formed phytory-route/1 payload with 1-3 entries, context pointers, and optional disambiguation', () => {
  const valid = validatePhytoryRoutePayload({
    schema_version: PHYTORY_ROUTE_SCHEMA_VERSION,
    summary: '当前线索适合先接诊查重，或直接派生文献审计。',
    entries: [
      {
        skill: 'triage',
        label: '新建接诊单并查重',
        role: 'methodology',
        actionKind: 'work-item',
        workItemKind: 'triage',
        suggestedTitle: '外部合作者异常反馈接诊',
        prefillPrompt: '按五步流程评估该异常反馈并检查是否已有排除记忆。',
        contextPointers: [
          { label: '当前思维节点', ref: 'n-thought-1', kind: 'node' },
        ],
        rationale: '原始线索尚未核实是否重复，先走接诊分诊最轻。',
      },
      {
        skill: 'lit-review',
        label: '派生开放文献审计卡',
        role: 'research-action',
        actionKind: 'research-thought',
        prefillPrompt: '检索近五年单细胞批次校正基线文献。',
        contextPointers: [
          { label: '工作区百科', ref: '.phytory/wiki/index.md', kind: 'wiki' },
        ],
        rationale: '补充公开文献对照不会污染工作项依赖图。',
      },
    ],
    disambiguation: {
      comparedSkills: ['triage', 'diagnosing-bugs'],
      note: '线索还没复现变红时先用 /triage；已确认可稳定复现报错再进 /diagnosing-bugs。',
    },
  });

  assert.equal(valid.schema_version, 'phytory-route/1');
  assert.equal(valid.entries.length, 2);
  assert.equal(valid.entries[0].workItemKind, 'triage');
  assert.equal(valid.entries[1].actionKind, 'research-thought');
  assert.deepEqual(valid.disambiguation?.comparedSkills, ['triage', 'diagnosing-bugs']);
});

test('rejects 0 entries, >3 entries, retired ask-hl, missing workItemKind on work-item entry, and malformed disambiguation', () => {
  const makeEntry = (skill) => ({
    skill,
    label: `入口 ${skill}`,
    role: 'research-action',
    actionKind: 'research-thought',
    prefillPrompt: '执行分析',
    contextPointers: [],
    rationale: '匹配当前问题',
  });

  assert.throws(() => validatePhytoryRoutePayload({
    schema_version: 'phytory-route/1',
    summary: 'empty',
    entries: [],
  }), /1.*3/);

  assert.throws(() => validatePhytoryRoutePayload({
    schema_version: 'phytory-route/1',
    summary: 'too many',
    entries: [makeEntry('lit-review'), makeEntry('flint-charts'), makeEntry('paper-plot'), makeEntry('paper-draft')],
  }), /1.*3/);

  assert.throws(() => validatePhytoryRoutePayload({
    schema_version: 'phytory-route/1',
    summary: 'retired',
    entries: [makeEntry('ask-hl')],
  }), /ask-hl|停用|不合法/);

  assert.throws(() => validatePhytoryRoutePayload({
    schema_version: 'phytory-route/1',
    summary: 'missing workItemKind',
    entries: [{
      skill: 'triage',
      label: '接诊',
      role: 'methodology',
      actionKind: 'work-item',
      prefillPrompt: '分诊',
      contextPointers: [],
      rationale: '先分诊',
    }],
  }), /workItemKind/);

  assert.throws(() => validatePhytoryRoutePayload({
    schema_version: 'phytory-route/1',
    summary: 'array disambiguation forbidden',
    entries: [makeEntry('lit-review')],
    disambiguation: [
      { comparedSkills: ['triage', 'wayfinder'], note: 'one' },
      { comparedSkills: ['loop-me', 'software-factory'], note: 'two' },
    ],
  }), /disambiguation/);
});

test('extractPhytoryRouteCardsFromToolCalls parses emit_phytory_route outputs fail-closed without regex', () => {
  const validPayload = {
    schema_version: 'phytory-route/1',
    summary: '建议进入探索地图或直接起草文献综述',
    entries: [{
      skill: 'wayfinder',
      label: '打开或新建探索地图',
      role: 'methodology',
      actionKind: 'work-item',
      workItemKind: 'effort',
      suggestedTitle: '多组学归一化方案破雾',
      prefillPrompt: '围绕归一化口径建立探索地图与决策票。',
      contextPointers: [{ label: '节点上下文', ref: 'n-1', kind: 'node' }],
      rationale: '涉及多个待调研子问题。',
    }],
  };

  const cards = extractPhytoryRouteCardsFromToolCalls([
    { name: 'emit_phytory_route', result: JSON.stringify(validPayload) },
    { name: 'emit_phytory_route', result: JSON.stringify({ schema_version: 'phytory-route/1', summary: 'bad', entries: [] }) },
    { name: 'other_tool', result: JSON.stringify(validPayload) },
  ]);

  assert.equal(cards.length, 1);
  assert.equal(cards[0].entries[0].skill, 'wayfinder');
});
