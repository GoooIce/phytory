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
  isWorkspaceDataBinding,
  parsePhytoryUi,
  parsePhytoryUiFenceInfo,
  validateGenerativeLayoutPayload,
  validateWorkspaceDataBinding,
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

test('compilePhytoryUiPromptSlice includes upper-layer project visualization alignment & @PrefillFollowup assignment guidance', () => {
  const prompt = compilePhytoryUiPromptSlice();

  // Unified rigor across scientific research and software engineering, Session Mode + Canvas Mode
  assert.match(prompt, /scientific research/i);
  assert.match(prompt, /software engineering/i);
  assert.match(prompt, /Session Mode/i);
  assert.match(prompt, /Canvas Mode/i);

  // Adaptive guidance for half-formed ideas, trade-offs/scope boundaries, and compact visualization patterns
  assert.match(prompt, /half-formed|trade-off|scope boundar/i);
  assert.match(prompt, /@Set\(/);
  assert.match(prompt, /verification checklist/i);

  // ActionButton + @PrefillFollowup guidance covering concrete tasks and downstream methodology commands
  assert.match(prompt, /@PrefillFollowup\(prompt,\s*label\?\)/);
  assert.match(prompt, /\/grill-me\b/);
  assert.match(prompt, /\/wayfinder\b/);
  assert.match(prompt, /\/to-spec\b/);

  // Explicit Push Right / human sign-off safety boundary: never auto-send, never mutate .phytory/work/
  assert.match(prompt, /never auto-send/i);
  assert.match(prompt, /\.phytory\/work\//);
  assert.match(prompt, /Push Right|human sign-off|editable draft/i);

  // Zero template placeholders that would break interpolation & zero third-party brand names
  assert.doesNotMatch(prompt, /\{\{[^}]+\}\}/);
  assert.doesNotMatch(prompt, /CopilotKit|OpenUI|A2UI/i);

  // @PrefillFollowup and downgraded @ToAssistant with methodology slash commands evaluate cleanly
  const program = [
    '$route = "grill"',
    'tabs = ToggleGroup("路线", $route, ["grill", "wayfinder", "spec"])',
    'btn1 = ActionButton("先访谈收敛", @PrefillFollowup("/grill-me 梳理当前项目范围与排除边界", "追问"), "primary")',
    'btn2 = ActionButton("绘制路线图", @PrefillFollowup("/wayfinder 探索并行实验路径与决策点"))',
    'btn3 = ActionButton("沉淀规格", @ToAssistant("/to-spec 冻结最终实验规格", "规格草案"))',
    'root = Stack([tabs, btn1, btn2, btn3])',
  ].join('\n');
  const parsed = parsePhytoryUi(program, { isStreaming: false });
  assert.equal(parsed.ok, true, parsed.errors.join('; '));
  const evaluated = evaluatePhytoryUiProgram(parsed);
  assert.equal(evaluated.ok, true);
  assert.deepEqual(evaluated.evaluatedNodes.get('btn1').props.action, [
    {
      type: 'prefill_followup',
      prompt: '/grill-me 梳理当前项目范围与排除边界',
      label: '追问',
    },
  ]);
  assert.deepEqual(evaluated.evaluatedNodes.get('btn2').props.action, [
    {
      type: 'prefill_followup',
      prompt: '/wayfinder 探索并行实验路径与决策点',
    },
  ]);
  assert.deepEqual(evaluated.evaluatedNodes.get('btn3').props.action, [
    {
      type: 'prefill_followup',
      prompt: '/to-spec 冻结最终实验规格',
      label: '规格草案',
      downgradedFrom: 'ToAssistant',
    },
  ]);
});

test('WorkspaceData read-only bindings, scientific exploration blocks (SpecChart, Viewport3D, MediaCompare), and fence viewId parsing work while keeping remote/write & provenance blocks locked', () => {
  // 1. Prompt compiler includes WorkspaceData, viewId, SpecChart, Viewport3D, MediaCompare, and zero locked provenance blocks
  const prompt = compilePhytoryUiPromptSlice();
  assert.match(prompt, /WorkspaceData\(/);
  assert.match(prompt, /SpecChart\(/);
  assert.match(prompt, /Viewport3D\(/);
  assert.match(prompt, /MediaCompare\(/);
  assert.match(prompt, /viewId=/);
  assert.doesNotMatch(prompt, /ToolReadReceipt|ScientificPrediction|DeliveryBrief|EvidenceSpecimen/);

  // ToolReadReceipt must also be provenance-locked against spoofing
  assert.ok(PROVENANCE_LOCKED_BLOCK_NAMES.includes('ToolReadReceipt'));
  assert.equal(
    parsePhytoryUi('r = ToolReadReceipt("verified")\nroot = Stack([r])', { isStreaming: false }).securityRejected,
    true,
  );

  // 2. Declarative WorkspaceData bindings (top-level assigned & inline, CSV/TSV/JSON & Analysis Index, reactive $var options)
  const dataBoundProgram = [
    '$arm = "treatment"',
    'cohortCsv = WorkspaceData("datasets/cohort-large.csv", { columns: ["patient_id", "arm", "response"], limit: 250, offset: 0, filterColumn: "arm", filterValue: $arm })',
    'idxSlice = WorkspaceData("analysis-index:cohort-main", { table: "biomarker_summary", limit: 120 })',
    'tbl = DataTable(["patient_id", "arm", "response"], cohortCsv, "队列大表切片")',
    'chart = SpecChart({ mark: "point", regression: true, encoding: { x: { field: "dose", type: "quantitative" }, y: { field: "response", type: "quantitative" }, color: { field: "arm", type: "nominal" } } }, idxSlice, "剂量反应回归")',
    'mesh = Viewport3D("models/rotor-mesh.glb", "网格结构视口", { cameraPreset: "iso" })',
    'cmp = MediaCompare("figures/baseline.png", "figures/post-filter.png", "滤波前", "滤波后", "显微切片对比", "split")',
    'root = Stack([tbl, chart, mesh, cmp])',
  ].join('\n');

  const parsed = parsePhytoryUi(dataBoundProgram, { isStreaming: false });
  assert.equal(parsed.ok, true, parsed.errors.join('; '));
  const evaluated = evaluatePhytoryUiProgram(parsed, { $arm: 'control' });
  assert.equal(evaluated.ok, true, evaluated.errors.join('; '));

  const tblRowsBinding = evaluated.evaluatedNodes.get('tbl').props.rows;
  assert.equal(isWorkspaceDataBinding(tblRowsBinding), true);
  assert.deepEqual(tblRowsBinding, {
    __phytoryWorkspaceData: true,
    sourceKind: 'file',
    path: 'datasets/cohort-large.csv',
    format: 'csv',
    columns: ['patient_id', 'arm', 'response'],
    limit: 250,
    offset: 0,
    filterColumn: 'arm',
    filterValue: 'control',
  });

  const chartDataBinding = evaluated.evaluatedNodes.get('chart').props.data;
  assert.equal(isWorkspaceDataBinding(chartDataBinding), true);
  assert.deepEqual(chartDataBinding, {
    __phytoryWorkspaceData: true,
    sourceKind: 'analysis_index',
    analysisIndexId: 'cohort-main',
    table: 'biomarker_summary',
    format: 'analysis_index',
    limit: 120,
    offset: 0,
  });

  assert.equal(evaluated.evaluatedNodes.get('mesh').props.src, 'models/rotor-mesh.glb');
  assert.equal(evaluated.evaluatedNodes.get('cmp').props.beforeSrc, 'figures/baseline.png');
  assert.equal(evaluated.evaluatedNodes.get('cmp').props.afterSrc, 'figures/post-filter.png');

  // 3. Path traversal, absolute paths, URLs, human ledgers, and disallowed extensions fail closed
  const unsafeBindings = [
    ['../outside.csv', {}],
    ['/etc/passwd', {}],
    ['C:\\secret\\table.csv', {}],
    ['https://evil.example/data.csv', {}],
    ['.phytory/human-records/ledger.json', {}],
    ['.phytory/human-decisions/decisions.json', {}],
    ['.git/config.json', {}],
    ['secrets/.env', {}],
    ['analysis-index:bad/../id', { table: 't' }],
    ['datasets/ok.csv', { limit: 5000 }],
    ['datasets/ok.csv', { offset: -5 }],
  ];
  for (const [src, opts] of unsafeBindings) {
    const check = validateWorkspaceDataBinding(src, opts);
    assert.equal(check.ok, false, `Expected validateWorkspaceDataBinding rejection for ${src} ${JSON.stringify(opts)}`);
  }

  const traversalProgram = 'd = WorkspaceData("../secret.csv")\nt = DataTable(["a"], d)\nroot = Stack([t])';
  const traversalStream = parsePhytoryUi(traversalProgram, { isStreaming: true });
  assert.equal(traversalStream.ok, false);
  assert.equal(traversalStream.securityRejected, true);

  // 4. Fence info string parsing for viewId & title
  assert.deepEqual(parsePhytoryUiFenceInfo('phytory-ui'), {
    isPhytoryUi: true,
    viewId: null,
    title: null,
    placement: null,
    span: null,
  });
  assert.deepEqual(
    parsePhytoryUiFenceInfo('phytory-ui viewId=cohort-overview title="队列亚组总览" span=wide placement=stage'),
    {
      isPhytoryUi: true,
      viewId: 'cohort-overview',
      title: '队列亚组总览',
      placement: 'stage',
      span: 'wide',
    },
  );
  assert.equal(parsePhytoryUiFenceInfo('python').isPhytoryUi, false);
  // Invalid traversal viewId or XSS title dropped safely without treating fence as executable viewId
  const badFence = parsePhytoryUiFenceInfo('phytory-ui viewId=../escape title="<script>alert(1)</script>"');
  assert.equal(badFence.isPhytoryUi, true);
  assert.equal(badFence.viewId, null);
  assert.equal(badFence.title, null);
});

test('compilePhytoryUiPromptSlice documents dual-track Route B phytory-artifact micro-apps, single-layer host chrome, incremental file edit diffs, and advisory <turn_ui_hint> override authority', () => {
  const prompt = compilePhytoryUiPromptSlice();

  // Route B file-backed offline Generative Micro-App Artifact guidance
  assert.match(prompt, /```phytory-artifact/);
  assert.match(prompt, /\.phytory\/artifacts\//);
  assert.match(prompt, /\/workspace-assets\/__runtime__\/phytory-artifact-bridge\.js/);
  assert.match(prompt, /--wb-/);
  assert.match(prompt, /\/workspace-assets\//);
  assert.match(prompt, /no external CDN|zero external CDN|connect-src 'none'/i);
  assert.match(prompt, /duplicate outer action bar|single-layer host/i);
  assert.match(prompt, /edit/i);
  assert.match(prompt, /10[–-]20 lines|incremental/i);

  // Advisory <turn_ui_hint> override rule
  assert.match(prompt, /<turn_ui_hint>/);
  assert.match(prompt, /advisory/i);
  assert.match(prompt, /override/i);
  assert.doesNotMatch(prompt, /\{\{[^}]+\}\}/);
  assert.doesNotMatch(prompt, /CopilotKit|OpenUI|A2UI/i);
  assert.match(prompt, /Exploration Stage/);
  assert.doesNotMatch(prompt, /Workspace Report Stage/);
});

test('validateWorkspaceDataBinding enforces recordsKey positive, malformed, and file-vs-analysis_index .d.mts parity (#246 review fix)', () => {
  // Positive: file source accepts valid recordsKey (both direct validator and phytory-ui program evaluation)
  const jsonOk = validateWorkspaceDataBinding('datasets/nested-results.json', {
    recordsKey: 'candidates',
    limit: 80,
    offset: 10,
  });
  assert.equal(jsonOk.ok, true);
  assert.deepEqual(jsonOk.binding, {
    __phytoryWorkspaceData: true,
    sourceKind: 'file',
    path: 'datasets/nested-results.json',
    format: 'json',
    recordsKey: 'candidates',
    limit: 80,
    offset: 10,
  });

  const prog = parsePhytoryUi(
    [
      'rows = WorkspaceData("datasets/nested-results.json", { recordsKey: "items", limit: 25 })',
      'tbl = DataTable(["id", "score"], rows, "JSON 记录切片")',
      'root = Stack([tbl])',
    ].join('\n'),
    { isStreaming: false },
  );
  assert.equal(prog.ok, true, prog.errors.join('; '));
  const evalProg = evaluatePhytoryUiProgram(prog);
  assert.equal(evalProg.ok, true);
  assert.equal(evalProg.evaluatedNodes.get('tbl').props.rows.recordsKey, 'items');

  // Malformed recordsKey inputs on file source must fail closed
  for (const badRecordsKey of [
    '',
    '   ',
    123,
    true,
    { nested: 'x' },
    ['items'],
    'bad\u0000key',
    '<script>alert(1)</script>',
    'k'.repeat(65),
  ]) {
    const res = validateWorkspaceDataBinding('datasets/nested-results.json', {
      recordsKey: badRecordsKey,
    });
    assert.equal(res.ok, false, `Expected recordsKey rejection for ${JSON.stringify(badRecordsKey)}`);
  }

  // Parity with phytory-ui-contract.d.mts: analysis_index does NOT support recordsKey and must reject it rather than silently dropping
  const indexWithRecordsKey = validateWorkspaceDataBinding('analysis-index:cohort-main', {
    table: 'biomarker_summary',
    recordsKey: 'items',
  });
  assert.equal(indexWithRecordsKey.ok, false);
});

test('ADR-0037 T2 (#277): Slider, SearchInput, Switch, DataTable options, and RankedList searchQuery parse/evaluate reactively and fail closed on invalid ranges or unsafe args', () => {
  const program = [
    '$minScore = 0.75',
    '$query = "TP"',
    '$onlyValidated = true',
    'slider = Slider("最低效应量", $minScore, 0, 1, 0.05, "AUC")',
    'search = SearchInput("检索基因", $query, "输入基因名或通路...")',
    'sw = Switch("仅看验证队列", $onlyValidated, "排除未通过独立验证的标志物")',
    'tbl = DataTable(["基因", "AUC", "已验证"], [',
    '  { "基因": "TP53", "AUC": 0.92, "已验证": true },',
    '  { "基因": "TP63", "AUC": 0.68, "已验证": false }',
    '], "候选标志物", $onlyValidated ? true : "all", "已验证", { sortable: true, defaultSort: { column: "AUC", direction: "desc" }, searchQuery: $query, minColumn: "AUC", minValue: $minScore, entityKey: "gene", entityValueColumn: "基因" })',
    'rank = RankedList([{ id: "g1", label: "TP53", score: 0.92, tag: "core", entityKey: "gene", entityValue: "TP53" }], 10, null, $query)',
    'root = Stack([slider, search, sw, tbl, rank])',
  ].join('\n');

  const parsed = parsePhytoryUi(program, { isStreaming: false });
  assert.equal(parsed.ok, true, parsed.errors.join('; '));
  assert.equal(parsed.phase, 'ready');

  const eval1 = evaluatePhytoryUiProgram(parsed);
  assert.equal(eval1.ok, true, eval1.errors.join('; '));
  assert.deepEqual(eval1.evaluatedNodes.get('slider').props.stateVar, { stateKey: '$minScore', value: 0.75 });
  assert.equal(eval1.evaluatedNodes.get('slider').props.unit, 'AUC');
  assert.deepEqual(eval1.evaluatedNodes.get('search').props.stateVar, { stateKey: '$query', value: 'TP' });
  assert.deepEqual(eval1.evaluatedNodes.get('sw').props.stateVar, { stateKey: '$onlyValidated', value: true });
  assert.equal(eval1.evaluatedNodes.get('tbl').props.options.sortable, true);
  assert.equal(eval1.evaluatedNodes.get('tbl').props.options.searchQuery, 'TP');
  assert.equal(eval1.evaluatedNodes.get('tbl').props.options.minValue, 0.75);
  assert.equal(eval1.evaluatedNodes.get('tbl').props.options.entityKey, 'gene');
  assert.equal(eval1.evaluatedNodes.get('rank').props.searchQuery, 'TP');

  // Reactive state overrides update bound primitives + table/list options cleanly
  const eval2 = evaluatePhytoryUiProgram(parsed, { $minScore: 0.5, $query: 'BRCA', $onlyValidated: false });
  assert.equal(eval2.ok, true);
  assert.equal(eval2.evaluatedNodes.get('slider').props.stateVar.value, 0.5);
  assert.equal(eval2.evaluatedNodes.get('tbl').props.filterValue, 'all');
  assert.equal(eval2.evaluatedNodes.get('tbl').props.options.searchQuery, 'BRCA');
  assert.equal(eval2.evaluatedNodes.get('tbl').props.options.minValue, 0.5);
  assert.equal(eval2.evaluatedNodes.get('rank').props.searchQuery, 'BRCA');

  // Out-of-range Slider numeric $stateVar is clamped cleanly to [min, max]
  const clampedProgram = [
    '$val = 150',
    's = Slider("阈值", $val, 0, 100, 5)',
    'root = Stack([s])',
  ].join('\n');
  const clampedEval = evaluatePhytoryUiProgram(parsePhytoryUi(clampedProgram, { isStreaming: false }));
  assert.equal(clampedEval.ok, true);
  assert.equal(clampedEval.evaluatedNodes.get('s').props.stateVar.value, 100);

  // Fail-closed: invalid Slider ranges/steps, wrong $stateVar types, non-$var slots, invalid DataTable options, and XSS
  const invalidPrograms = [
    '$x = 5\ns = Slider("bad range", $x, 10, 10)\nroot = Stack([s])', // min == max
    '$x = 5\ns = Slider("reversed", $x, 20, 10)\nroot = Stack([s])', // min > max
    '$x = 5\ns = Slider("zero step", $x, 0, 10, 0)\nroot = Stack([s])', // step <= 0
    '$x = 5\ns = Slider("neg step", $x, 0, 10, -1)\nroot = Stack([s])', // negative step
    '$x = 5\ns = Slider("huge step", $x, 0, 10, 25)\nroot = Stack([s])', // step > max - min
    '$x = "abc"\ns = Slider("bad state", $x, 0, 10, 1)\nroot = Stack([s])', // non-numeric state
    's = Slider("literal slot", 5, 0, 10)\nroot = Stack([s])', // non-$var slot
    'q = SearchInput("literal slot", "abc")\nroot = Stack([q])', // non-$var slot
    '$q = 42\nq = SearchInput("bad state", $q)\nroot = Stack([q])', // non-string state
    'sw = Switch("literal slot", true)\nroot = Stack([sw])', // non-$var slot
    '$f = "yes"\nsw = Switch("bad state", $f)\nroot = Stack([sw])', // non-boolean state
    't = DataTable(["A"], [["1"]], null, null, null, { unknownOpt: true })\nroot = Stack([t])', // unknown option key
    't = DataTable(["A"], [["1"]], null, null, null, { entityKey: "../evil" })\nroot = Stack([t])', // bad entityKey
    't = DataTable(["A"], [["1"]], null, null, null, { defaultSort: { column: "A", direction: "sideways" } })\nroot = Stack([t])',
  ];
  for (const badCode of invalidPrograms) {
    const p = parsePhytoryUi(badCode, { isStreaming: false });
    const ok = p.ok ? evaluatePhytoryUiProgram(p).ok : false;
    assert.equal(ok, false, `Expected fail-closed rejection for: ${badCode}`);
  }

  // Security rejection on XSS inside SearchInput placeholder / Switch description
  for (const xssCode of [
    '$q = ""\ns = SearchInput("搜", $q, "<script>alert(1)</script>")\nroot = Stack([s])',
    '$f = false\nsw = Switch("开", $f, "javascript:alert(1)")\nroot = Stack([sw])',
  ]) {
    const res = parsePhytoryUi(xssCode, { isStreaming: true });
    assert.equal(res.ok, false);
    assert.equal(res.securityRejected, true);
  }

  assert.equal(validateGenerativeLayoutPayload({ code: program }).ok, true);

  // Prompt slice includes all 4 upgraded/new primitives
  const prompt = compilePhytoryUiPromptSlice();
  assert.match(prompt, /Slider\(/);
  assert.match(prompt, /SearchInput\(/);
  assert.match(prompt, /Switch\(/);
  assert.match(prompt, /sortable/);
  assert.match(prompt, /entityKey/);
  assert.match(prompt, /searchQuery/);
  assert.match(prompt, /filterColumn\/filterValue/);
});

test('phytory-ui-contract: declared named block arguments & DataTable options filterColumn/filterValue work while rejecting unknown/duplicate args', () => {
  const namedProgram = [
    '$minLog2fc = 0',
    '$geneQuery = ""',
    '$sigOnly = false',
    'kpis = KpiStrip([',
    '  { label: "队列基因数", value: "4", tone: "neutral" },',
    '  { label: "显著基因 (p<0.05)", value: "3", tone: "ok" },',
    '  { label: "最高 log2FC", value: "3.14", delta: "EGFR", tone: "ok" }',
    '], subtitle: "模拟药物队列数据 · n=4")',
    'minSlider = Slider("最低 log2FC", $minLog2fc, 0, 4, 0.01)',
    'geneSearch = SearchInput("基因名", $geneQuery, "搜索基因")',
    'sigSwitch = Switch("仅显著 (p < 0.05)", $sigOnly, "仅看 p<0.05")',
    'controls = Grid([minSlider, geneSearch, sigSwitch], columns: 3)',
    'table = DataTable(["基因(mRNA)", "p值", "log2FC", "显著"], [',
    '  { "基因(mRNA)": "TP53", "p值": 0.0012, "log2FC": 2.85, "显著": true },',
    '  { "基因(mRNA)": "KRAS", "p值": 0.0820, "log2FC": 0.76, "显著": false }',
    '], "队列明细", null, null, { sortable: true, defaultSort: { column: "log2FC", direction: "desc" }, searchQuery: $geneQuery, minColumn: "log2FC", minValue: $minLog2fc, filterColumn: "显著", filterValue: $sigOnly })',
    'root = Stack([kpis, controls, table], direction: "column", gap: "md")',
  ].join('\n');

  const parsed = parsePhytoryUi(namedProgram, { isStreaming: false });
  assert.equal(parsed.ok, true, parsed.errors.join('; '));
  const evaluated = evaluatePhytoryUiProgram(parsed);
  assert.equal(evaluated.ok, true, evaluated.errors.join('; '));
  assert.equal(evaluated.evaluatedNodes.get('kpis').props.subtitle, '模拟药物队列数据 · n=4');
  assert.equal(evaluated.evaluatedNodes.get('controls').props.columns, 3);
  assert.equal(evaluated.evaluatedNodes.get('root').props.direction, 'column');
  assert.equal(evaluated.evaluatedNodes.get('root').props.gap, 'md');
  assert.equal(evaluated.evaluatedNodes.get('table').props.options.filterColumn, '显著');
  assert.equal(evaluated.evaluatedNodes.get('table').props.options.filterValue, false);
  assert.equal(validateGenerativeLayoutPayload({ code: namedProgram }).ok, true);

  // Skipped optional slot via named arg fills gap with null
  const skippedOptional = parsePhytoryUi('a = BadgeRow(["x"])\nroot = Stack([a], gap: "lg")', { isStreaming: false });
  assert.equal(skippedOptional.ok, true, skippedOptional.errors.join('; '));
  const skippedEval = evaluatePhytoryUiProgram(skippedOptional);
  assert.equal(skippedEval.ok, true);
  assert.equal(skippedEval.evaluatedNodes.get('root').props.direction, null);
  assert.equal(skippedEval.evaluatedNodes.get('root').props.gap, 'lg');

  // Fail-closed: unknown named argument, duplicate argument, and positional after named
  for (const invalid of [
    'k = KpiStrip([{ label: "n", value: 1 }], bogus: "nope")\nroot = Stack([k])',
    'a = BadgeRow(["x"])\nroot = Stack([a], "row", direction: "column")',
    'a = BadgeRow(["x"])\nroot = Stack([a], direction: "row", "md")',
  ]) {
    const res = parsePhytoryUi(invalid, { isStreaming: false });
    assert.equal(res.ok, false, `expected invalid named-arg snippet to fail: ${invalid}`);
  }
});
