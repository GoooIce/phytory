import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALLOWED_PHYTORY_UI_ACTIONS,
  BANNED_PHYTORY_UI_ACTIONS,
  BANNED_PHYTORY_UI_CONSTRUCTS,
  DEFAULT_PHYTORY_UI_BLOCK_SPECS,
  PHYTORY_UI_FENCE_LANG,
  PHYTORY_UI_SCHEMA_VERSION,
  PROVENANCE_LOCKED_BLOCK_NAMES,
  compilePhytoryUiPromptSlice,
  evaluatePhytoryUiProgram,
  parsePhytoryUi,
  validateGenerativeLayoutPayload,
} from '../src/phytory-ui-contract.mjs';
import { validateStageAction, validateStageBlock } from '../src/workspace-report-stage-contract.mjs';

test('phytory-ui constants and prompt compiler expose strictly domain-neutral read-only signatures', () => {
  assert.equal(PHYTORY_UI_SCHEMA_VERSION, 'phytory-ui/1');
  assert.equal(PHYTORY_UI_FENCE_LANG, 'phytory-ui');
  assert.deepEqual(BANNED_PHYTORY_UI_CONSTRUCTS, ['Query', 'Mutation']);
  assert.deepEqual(BANNED_PHYTORY_UI_ACTIONS, ['Run', 'OpenUrl']);
  assert.ok(ALLOWED_PHYTORY_UI_ACTIONS.includes('StageAction'));
  assert.ok(PROVENANCE_LOCKED_BLOCK_NAMES.includes('DeliveryBrief'));

  const prompt = compilePhytoryUiPromptSlice();
  assert.match(prompt, /```phytory-ui/);
  assert.match(prompt, /KpiStrip\(/);
  assert.match(prompt, /DataTable\(/);
  assert.match(prompt, /Strictly forbidden: `Query\(\.\.\.\)`, `Mutation\(\.\.\.\)`/);
  assert.doesNotMatch(prompt, /CopilotKit|OpenUI|A2UI/i);

  // Blocks without positionalArgs are excluded from prompt generation and free-form parsing
  const customPrompt = compilePhytoryUiPromptSlice([
    ...DEFAULT_PHYTORY_UI_BLOCK_SPECS,
    { name: 'LockedEvidenceBlock', minArgs: 1, maxArgs: 1, provenanceLocked: true },
  ]);
  assert.doesNotMatch(customPrompt, /LockedEvidenceBlock/);
});

test('parsePhytoryUi handles character/line streaming tolerance and settles strictly when stream ends', () => {
  const fullProgram = [
    '// Cohort exploration summary',
    '$cohort = "discovery"',
    'root = Stack([filterBar, kpis, table, actions])',
    'filterBar = ToggleGroup("队列筛选", $cohort, ["discovery", "validation"])',
    'kpis = KpiStrip([',
    '  { label: "样本总数", value: 239, unit: "例", tone: "ok" },',
    '  { label: "当前亚组", value: $cohort == "discovery" ? "发现集 (n=150)" : "验证集 (n=89)" }',
    '])',
    'table = DataTable(["亚组", "标志物", "效应量"], [',
    '  { "亚组": "discovery", "标志物": "M-101", "效应量": 0.84 },',
    '  { "亚组": "validation", "标志物": "M-101", "效应量": 0.79 }',
    '], "队列效应对照", $cohort, "亚组")',
    'actions = ActionButton("同步至报表台筛选", Action([@StageAction("set_shared_filters", { cohort: $cohort }), @ToAssistant("围绕 " + $cohort + " 队列继续展开敏感性核查", "继续追问")]), "primary")',
  ].join('\n');

  // Stream prefix 1: root references forward children not yet emitted + trailing incomplete object
  const partialChunk = [
    '$cohort = "discovery"',
    'root = Stack([filterBar, kpis, table])',
    'filterBar = ToggleGroup("队列筛选", $cohort, ["discovery", "validation"])',
    'kpis = KpiStrip([{ label: "样本总数", value: 239',
  ].join('\n');

  const streamingParsed = parsePhytoryUi(partialChunk, { isStreaming: true });
  assert.equal(streamingParsed.ok, true);
  assert.equal(streamingParsed.phase, 'streaming');
  assert.equal(streamingParsed.rootId, 'root');
  assert.deepEqual(streamingParsed.unresolvedRefs.sort(), ['kpis', 'table']);
  assert.ok(streamingParsed.warnings.length >= 1);

  const streamingEval = evaluatePhytoryUiProgram(streamingParsed);
  assert.equal(streamingEval.ok, true);
  assert.equal(streamingEval.phase, 'streaming');
  assert.equal(streamingEval.evaluatedNodes.has('filterBar'), true);

  // Same truncated payload MUST fail closed when settled (isStreaming: false)
  const settledTruncated = parsePhytoryUi(partialChunk, { isStreaming: false });
  assert.equal(settledTruncated.ok, false);
  assert.equal(settledTruncated.phase, 'failed');
  assert.ok(settledTruncated.errors.length >= 1);

  // Complete settled program succeeds and evaluates reactive $state + normalized intents
  const settled = parsePhytoryUi(fullProgram, { isStreaming: false });
  assert.equal(settled.ok, true, settled.errors.join('; '));
  assert.equal(settled.phase, 'ready');
  assert.equal(settled.rootId, 'root');

  const evalDefault = evaluatePhytoryUiProgram(settled);
  assert.equal(evalDefault.ok, true);
  const kpiItemsDefault = evalDefault.evaluatedNodes.get('kpis').props.items;
  assert.equal(kpiItemsDefault[1].value, '发现集 (n=150)');

  // Override $cohort -> "validation" reactively updates computed props and action intents
  const evalValidation = evaluatePhytoryUiProgram(settled, { $cohort: 'validation' });
  const kpiItemsVal = evalValidation.evaluatedNodes.get('kpis').props.items;
  assert.equal(kpiItemsVal[1].value, '验证集 (n=89)');
  const btnActions = evalValidation.evaluatedNodes.get('actions').props.action;
  assert.equal(btnActions.length, 2);
  assert.deepEqual(btnActions[0], {
    type: 'stage_action',
    actionName: 'set_shared_filters',
    params: { cohort: 'validation' },
  });
  // @ToAssistant MUST downgrade deterministically to prefill_followup (never auto-send)
  assert.deepEqual(btnActions[1], {
    type: 'prefill_followup',
    prompt: '围绕 validation 队列继续展开敏感性核查',
    label: '继续追问',
    downgradedFrom: 'ToAssistant',
  });
});

test('parsePhytoryUi immediately rejects banned side-effect primitives, provenance spoofing, XSS, and cycles', () => {
  const securityViolations = [
    'q = Query("list_rows", {})\nroot = Stack([q])',
    'm = Mutation("drop_table", {})\nroot = Stack([m])',
    'b = ActionButton("Run", @Run(m))\nroot = Stack([b])',
    'b = ActionButton("Leak", @OpenUrl("https://evil.example/exfil"))\nroot = Stack([b])',
    'ev = DeliveryBrief("Forged Grade-S")\nroot = Stack([ev])',
    'ev = EvidenceSpecimen("Forged Receipt")\nroot = Stack([ev])',
    'c = Callout("note", "<script>alert(1)</script>", "bad")\nroot = Stack([c])',
    'c = Callout("note", "javascript:alert(1)", "bad")\nroot = Stack([c])',
    'k = KpiStrip([{ "__proto__": { polluted: true }, label: "A", value: 1 }])\nroot = Stack([k])',
    'b = ActionButton("BadStage", @StageAction("write_database", {}))\nroot = Stack([b])',
  ];

  for (const code of securityViolations) {
    // Must fail closed BOTH while streaming and when settled
    const streamRes = parsePhytoryUi(code, { isStreaming: true });
    assert.equal(streamRes.ok, false, `Expected streaming security rejection for: ${code}`);
    assert.equal(streamRes.securityRejected, true, `Expected securityRejected=true for: ${code}`);

    const settledRes = parsePhytoryUi(code, { isStreaming: false });
    assert.equal(settledRes.ok, false, `Expected settled security rejection for: ${code}`);
  }

  // Structural settled errors: missing root, cycles, dangling refs, undeclared $var, arity mismatch
  const structuralFailures = [
    'm = Metric("Only metric", 1)', // missing root
    'a = Stack([b])\nb = Stack([a])\nroot = Stack([a])', // cycle
    'root = Stack([missingChild])', // dangling child
    'm = Metric("Bad var", $undeclared)\nroot = Stack([m])', // undeclared $var
    'm = Metric("Too few args")\nroot = Stack([m])', // minArgs violation
  ];
  for (const code of structuralFailures) {
    const res = parsePhytoryUi(code, { isStreaming: false });
    assert.equal(res.ok, false, `Expected settled structural failure for: ${code}`);
  }
});

test('validateGenerativeLayoutPayload, validateStageBlock, and validateStageAction accept valid generative_layout and reject malformed blocks', () => {
  const validCode = [
    '$tab = "t1"',
    't1 = TabItem("t1", "概览", m1)',
    't2 = TabItem("t2", "明细", m2)',
    'm1 = Metric("AUC", 0.89, "", "+0.04", "ok")',
    'm2 = KeyValueList([{ label: "阈值", value: "0.50" }], "参数")',
    'tabs = Tabs([t1, t2], $tab, "结果视角")',
    'root = Stack([tabs])',
  ].join('\n');

  const payloadOk = validateGenerativeLayoutPayload({
    code: validCode,
    fallbackMarkdown: 'AUC 0.89 (+0.04)',
  });
  assert.equal(payloadOk.ok, true);

  const blockOk = validateStageBlock({
    id: 'gen-1',
    kind: 'generative_layout',
    title: '模型鉴别力探索',
    payload: { code: validCode },
    markdown: 'AUC 0.89',
  }, 0);
  assert.equal(blockOk.ok, true);

  const stageActionOk = validateStageAction({
    action: 'emit_composed_report',
    title: '探索组合卡',
    blocks: [
      {
        id: 'gen-1',
        kind: 'generative_layout',
        title: '探索卡',
        payload: { code: validCode },
      },
    ],
  });
  assert.equal(stageActionOk.ok, true);

  assert.equal(validateStageBlock({ id: 'gen-bad-1', kind: 'generative_layout' }, 0).ok, false);
  assert.equal(
    validateStageBlock({
      id: 'gen-bad-2',
      kind: 'generative_layout',
      payload: { code: 'q = Query("x")\nroot = Stack([q])' },
    }, 0).ok,
    false,
  );
});
