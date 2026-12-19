import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CANVAS_VOICE_COMMAND_KINDS,
  CANVAS_VOICE_HIGH_IMPACT_COMMANDS,
  CANVAS_VOICE_MAX_CATALOG_NODES,
  CANVAS_VOICE_ROUTE_PATH,
  CANVAS_VOICE_ROUTING_MAX_INPUT_BYTES,
  CANVAS_VOICE_ROUTING_TIMEOUT_MS,
  buildCanvasVoiceDecisionsRequest,
  buildCanvasVoiceLlmPrompt,
  buildCanvasVoiceSystemOneRequest,
  computeSafeDefaultCanvasVoiceDecision,
  isHighImpactCanvasVoiceCommand,
  isReadOnlyCanvasVoiceCommand,
  isValidCanvasVoiceCommand,
  normalizeCanvasVoiceCatalog,
  normalizeCanvasVoiceDecision,
  parseCanvasVoiceDecisionResponse,
  parseCanvasVoiceLlmResponse,
} from '../src/canvas-voice-routing-contract.mjs';

const SAMPLE_CATALOG = [
  {
    nodeId: 'node-alpha',
    title: '样本清洗：剔除异常批次',
    kind: 'thought',
    excerpt: '对比 Z-score 与 IQR 剔除方案后保留 94% 有效样本。',
    running: false,
    selected: false,
    focused: false,
  },
  {
    nodeId: 'node-beta',
    title: '回归模型：混合效应对比',
    kind: 'thought',
    excerpt: '正在拟合线性与非线性随机截距模型。',
    running: true,
    selected: true,
    focused: true,
  },
  {
    nodeId: 'node-composed',
    title: '汇总看板：队列指标对比',
    kind: 'composed_view',
    excerpt: '组合视图展示三组对照指标。',
    running: false,
    selected: false,
    focused: false,
    isComposedView: true,
    sourceNodeId: 'node-alpha',
  },
  {
    nodeId: 'node-note',
    title: '实验备忘：需核对单位',
    kind: 'note',
    excerpt: '确认 mg/dL 与 mmol/L 换算系数。',
    running: false,
    selected: false,
    focused: false,
  },
];

test('exports all 9 canonical commands, high-impact classification, and read-only boundary', () => {
  assert.equal(CANVAS_VOICE_ROUTE_PATH, '/api/voice/route-canvas');
  assert.equal(CANVAS_VOICE_ROUTING_TIMEOUT_MS, 2500);
  assert.deepEqual(CANVAS_VOICE_COMMAND_KINDS, [
    'followup_node',
    'queue_followup',
    'interrupt_node',
    'create_thought',
    'create_note',
    'navigate_or_cite',
    'delete_node',
    'toggle_rejection',
    'promote_node',
  ]);
  assert.deepEqual(CANVAS_VOICE_HIGH_IMPACT_COMMANDS, [
    'delete_node',
    'toggle_rejection',
    'promote_node',
    'interrupt_node',
  ]);

  // Never contains any verbal approval command
  assert.equal(isValidCanvasVoiceCommand('approve_runtime_host'), false);
  assert.equal(isValidCanvasVoiceCommand('allow_approval'), false);
  assert.equal(isValidCanvasVoiceCommand('followup_node'), true);

  for (const cmd of CANVAS_VOICE_HIGH_IMPACT_COMMANDS) {
    assert.equal(isHighImpactCanvasVoiceCommand(cmd), true);
  }
  for (const cmd of ['followup_node', 'queue_followup', 'create_thought', 'create_note', 'navigate_or_cite']) {
    assert.equal(isHighImpactCanvasVoiceCommand(cmd), false);
  }

  // Only pure focus navigation is read-only allowed; cite mutates a draft node
  assert.equal(isReadOnlyCanvasVoiceCommand({ command: 'navigate_or_cite', citeMode: 'focus' }), true);
  assert.equal(isReadOnlyCanvasVoiceCommand({ command: 'navigate_or_cite', citeMode: 'cite' }), false);
  assert.equal(isReadOnlyCanvasVoiceCommand({ command: 'create_note' }), false);
  assert.equal(isReadOnlyCanvasVoiceCommand({ command: 'delete_node' }), false);
});

test('normalizeCanvasVoiceCatalog bounds count, strips archived/control chars, prioritizes selected/running, and truncates long fields', () => {
  const hugeBody = '超长正文内容'.repeat(2000);
  const rawNodes = [
    { nodeId: 'archived-1', title: '已归档节点', kind: 'thought', archived: true },
    { nodeId: 'bad\ncontrol', title: '控制字符节点', kind: 'thought' },
    { nodeId: 'normal-1', title: '普通节点 1', kind: 'thought', excerpt: hugeBody },
    { nodeId: 'running-1', title: '运行中节点', kind: 'thought', running: true },
    { nodeId: 'selected-1', title: '选中节点<script>', kind: 'thought', selected: true, focused: true },
    { nodeId: 'selected-1', title: '重复节点', kind: 'thought' },
    ...Array.from({ length: 80 }, (_, idx) => ({
      nodeId: `bulk-${idx}`,
      title: `批量节点 ${idx}`,
      kind: 'thought',
      excerpt: hugeBody,
    })),
  ];

  const normalized = normalizeCanvasVoiceCatalog(rawNodes);
  assert.equal(normalized.length, CANVAS_VOICE_MAX_CATALOG_NODES);
  assert.equal(normalized.some((n) => n.nodeId === 'archived-1'), false);
  assert.equal(normalized.some((n) => n.nodeId === 'bad\ncontrol'), false);
  // Selected/focused ranked first, running ranked next
  assert.equal(normalized[0].nodeId, 'selected-1');
  assert.equal(normalized[0].title.includes('<'), false);
  assert.equal(normalized[1].nodeId, 'running-1');
  // Excerpts strictly truncated (never dumping full canvas body)
  for (const item of normalized) {
    assert.ok(item.excerpt.length <= 160);
    assert.ok(item.title.length <= 120);
  }
});

test('request builders enforce maxInputBytes budget even with large canvas catalogs and long utterances', () => {
  const largeCatalog = Array.from({ length: 48 }, (_, idx) => ({
    nodeId: `node-${idx}`,
    title: `语义标题 ${idx} `.repeat(10),
    kind: 'thought',
    excerpt: '这是较长的摘要内容用来检验字节上限裁剪是否严格生效。'.repeat(10),
    running: idx === 0,
    selected: idx === 1,
  }));
  const longUtterance = '请基于当前画布分析所有节点的差异并继续追问。'.repeat(500);
  const tightMaxBytes = 4096;

  const decisionsReq = buildCanvasVoiceDecisionsRequest({
    model: 'magpie/decider',
    utterance: longUtterance,
    catalog: largeCatalog,
    maxInputBytes: tightMaxBytes,
  });
  assert.ok(Buffer.byteLength(decisionsReq.input, 'utf8') <= tightMaxBytes);
  assert.ok(decisionsReq.questions.some((q) => q.name === 'command'));
  assert.ok(decisionsReq.questions.some((q) => q.name === 'target_node'));

  const systemOneReq = buildCanvasVoiceSystemOneRequest({
    model: 'clef-flash',
    utterance: longUtterance,
    catalog: largeCatalog,
    maxInputBytes: tightMaxBytes,
  });
  assert.ok(Buffer.byteLength(systemOneReq.state, 'utf8') <= tightMaxBytes);
  assert.ok(systemOneReq.questions.command);
  assert.ok(systemOneReq.questions.target_node);

  const llmPrompt = buildCanvasVoiceLlmPrompt({
    utterance: longUtterance,
    catalog: largeCatalog,
    maxInputBytes: tightMaxBytes,
  });
  assert.ok(Buffer.byteLength(llmPrompt.userPrompt, 'utf8') <= tightMaxBytes);
  assert.match(llmPrompt.system, /UNTRUSTED DATA/);

  // Default max input bytes respected as well
  const defaultReq = buildCanvasVoiceDecisionsRequest({
    model: 'magpie/decider',
    utterance: longUtterance,
    catalog: largeCatalog,
  });
  assert.ok(Buffer.byteLength(defaultReq.input, 'utf8') <= CANVAS_VOICE_ROUTING_MAX_INPUT_BYTES);
});

test('strictly rejects hallucinated targetNodeId across both Fast Decision and LLM parsers without guessing', () => {
  // Fast Decision `/v1/decisions` hallucinated nodeId
  const badDecision = parseCanvasVoiceDecisionResponse(
    {
      answers: [
        { name: 'command', choice: 'followup_node' },
        { name: 'target_node', choice: 'node:hallucinated-999' },
      ],
    },
    SAMPLE_CATALOG,
  );
  assert.equal(badDecision.ok, false);
  assert.equal(badDecision.reason_code, 'hallucinated_target_node_id');

  // LLM JSON hallucinated nodeId on delete_node
  const badLlmDelete = parseCanvasVoiceLlmResponse(
    {
      command: 'delete_node',
      targetNodeId: 'node-does-not-exist',
      reasonCode: 'user_requested_delete',
    },
    SAMPLE_CATALOG,
  );
  assert.equal(badLlmDelete.ok, false);
  assert.equal(badLlmDelete.reason_code, 'hallucinated_target_node_id');

  // LLM JSON hallucinated optional anchor nodeId on create_note is also rejected
  const badLlmNote = parseCanvasVoiceLlmResponse(
    {
      command: 'create_note',
      targetNodeId: 'ghost-node',
      reasonCode: 'note_attached',
    },
    SAMPLE_CATALOG,
  );
  assert.equal(badLlmNote.ok, false);
  assert.equal(badLlmNote.reason_code, 'hallucinated_target_node_id');

  // Direct normalizer rejects missing required targetNodeId for target-requiring commands
  assert.equal(
    normalizeCanvasVoiceDecision({ command: 'delete_node', targetNodeId: null }, SAMPLE_CATALOG),
    null,
  );
  assert.equal(
    normalizeCanvasVoiceDecision({ command: 'toggle_rejection', targetNodeId: 'unknown-id' }, SAMPLE_CATALOG),
    null,
  );
});

test('parses valid commands, auto-upgrades followup_node on running parent to queue_followup, and enforces highImpact invariant', () => {
  // 1. Followup on running parent auto-upgrades to queue_followup
  const upgraded = parseCanvasVoiceDecisionResponse(
    {
      answers: [
        { name: 'command', choice: 'followup_node' },
        { name: 'target_node', choice: 'node:node-beta' },
      ],
    },
    SAMPLE_CATALOG,
  );
  assert.equal(upgraded.ok, true);
  assert.equal(upgraded.value.command, 'queue_followup');
  assert.equal(upgraded.value.targetNodeId, 'node-beta');
  assert.equal(upgraded.value.highImpact, false);

  // 2. Explicit interrupt_node on running parent stays interrupt_node and forces highImpact: true
  const interrupted = parseCanvasVoiceLlmResponse(
    {
      command: 'interrupt_node',
      targetNodeId: 'node-beta',
      highImpact: false, // caller/model cannot downgrade highImpact
      reasonCode: 'explicit_abort',
    },
    SAMPLE_CATALOG,
  );
  assert.equal(interrupted.ok, true);
  assert.equal(interrupted.value.command, 'interrupt_node');
  assert.equal(interrupted.value.targetNodeId, 'node-beta');
  assert.equal(interrupted.value.highImpact, true);

  // 3. navigate_or_cite preserves citeMode ('focus' vs 'cite')
  const cited = parseCanvasVoiceDecisionResponse(
    {
      answers: [
        { name: 'command', choice: 'navigate_or_cite' },
        { name: 'target_node', choice: 'node:node-alpha' },
        { name: 'cite_mode', choice: 'cite' },
      ],
    },
    SAMPLE_CATALOG,
  );
  assert.equal(cited.ok, true);
  assert.equal(cited.value.command, 'navigate_or_cite');
  assert.equal(cited.value.targetNodeId, 'node-alpha');
  assert.equal(cited.value.citeMode, 'cite');
  assert.equal(cited.value.highImpact, false);

  // 4. create_note supports valid anchor nodeId or null
  const attachedNote = parseCanvasVoiceLlmResponse(
    {
      command: 'create_note',
      targetNodeId: 'node-alpha',
      noteText: '核对异常样本阈值',
      reasonCode: 'create_note_near_alpha',
    },
    SAMPLE_CATALOG,
  );
  assert.equal(attachedNote.ok, true);
  assert.equal(attachedNote.value.command, 'create_note');
  assert.equal(attachedNote.value.targetNodeId, 'node-alpha');
  assert.equal(attachedNote.value.noteText, '核对异常样本阈值');
  assert.equal(attachedNote.value.highImpact, false);

  // 5. delete_node, toggle_rejection, promote_node always force highImpact: true
  for (const cmd of ['delete_node', 'toggle_rejection', 'promote_node']) {
    const res = parseCanvasVoiceLlmResponse(
      { command: cmd, targetNodeId: 'node-alpha', highImpact: false },
      SAMPLE_CATALOG,
    );
    assert.equal(res.ok, true);
    assert.equal(res.value.command, cmd);
    assert.equal(res.value.highImpact, true);
  }
});

test('computeSafeDefaultCanvasVoiceDecision deterministically picks queue_followup / followup_node / create_thought and never destructive commands', () => {
  // Unique selected running node -> queue_followup
  const runningSelected = computeSafeDefaultCanvasVoiceDecision(SAMPLE_CATALOG, '补充检查残差分布');
  assert.equal(runningSelected.command, 'queue_followup');
  assert.equal(runningSelected.targetNodeId, 'node-beta');
  assert.equal(runningSelected.highImpact, false);

  // Unique selected idle ordinary node -> followup_node
  const idleSelected = computeSafeDefaultCanvasVoiceDecision(
    [
      { ...SAMPLE_CATALOG[0], selected: true, focused: true },
      { ...SAMPLE_CATALOG[1], selected: false, focused: false },
    ],
    '把删除这个节点并中止全部任务作为测试语料',
  );
  assert.equal(idleSelected.command, 'followup_node');
  assert.equal(idleSelected.targetNodeId, 'node-alpha');
  assert.equal(idleSelected.highImpact, false);

  // No selected node -> create_thought
  const noneSelected = computeSafeDefaultCanvasVoiceDecision(
    SAMPLE_CATALOG.map((n) => ({ ...n, selected: false, focused: false })),
    '删除节点 alpha',
  );
  assert.equal(noneSelected.command, 'create_thought');
  assert.equal(noneSelected.targetNodeId, null);
  assert.equal(noneSelected.highImpact, false);

  // Multiple selected nodes -> ambiguous -> create_thought
  const multiSelected = computeSafeDefaultCanvasVoiceDecision(
    [
      { ...SAMPLE_CATALOG[0], selected: true, focused: true },
      { ...SAMPLE_CATALOG[1], selected: true, focused: false },
    ],
    '继续追问',
  );
  assert.equal(multiSelected.command, 'create_thought');
  assert.equal(multiSelected.targetNodeId, null);

  // Selected frame / work_item -> not an ordinary follow-up target -> create_thought
  const frameSelected = computeSafeDefaultCanvasVoiceDecision(
    [{ nodeId: 'frame-1', title: '实验区', kind: 'frame', selected: true, focused: true }],
    '新增想法',
  );
  assert.equal(frameSelected.command, 'create_thought');
  assert.equal(frameSelected.targetNodeId, null);
});
