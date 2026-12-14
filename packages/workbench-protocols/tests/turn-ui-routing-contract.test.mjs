import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TURN_UI_HINT_SOURCE_KIND,
  TURN_UI_MAX_ACTIVE_STAGE_VIEWS,
  TURN_UI_MODALITIES,
  TURN_UI_PLACEMENTS,
  TURN_UI_ROUTING_TIMEOUT_MS,
  TURN_UI_SURFACES,
  buildTurnUiDecisionsRequest,
  buildTurnUiLlmPrompt,
  buildTurnUiSystemOneRequest,
  normalizeActiveStageViews,
  normalizeTurnUiRoutingDecision,
  parseTurnUiDecisionResponse,
  parseTurnUiLlmResponse,
  renderTurnUiHint,
} from '../src/turn-ui-routing-contract.mjs';

test('normalizeActiveStageViews bounds count & length, prioritizes focused view, strips control/injection chars, and blocks reserved artifact dirs', () => {
  assert.deepEqual(TURN_UI_MODALITIES, ['prose', 'phytory_ui', 'artifact']);
  assert.deepEqual(TURN_UI_PLACEMENTS, ['inline', 'stage']);
  assert.deepEqual(TURN_UI_SURFACES, ['phytory_ui', 'artifact']);
  assert.equal(TURN_UI_HINT_SOURCE_KIND, 'phytory-turn-ui-hint');
  assert.equal(TURN_UI_ROUTING_TIMEOUT_MS, 2500);

  const rawViews = [
    {
      viewId: 'cohort-overview',
      title: '  Cohort\u0000 <script>alert(1)</script> Overview \u202E  ',
      surface: 'phytory_ui',
    },
    {
      viewId: 'artifact-flow-sim',
      artifactId: 'flow-sim',
      title: '2D Navier-Stokes Flow Simulator',
      surface: 'artifact',
    },
    // Duplicate viewId should be ignored
    {
      viewId: 'cohort-overview',
      title: 'Duplicate ignored',
      surface: 'phytory_ui',
    },
    // Invalid viewId or reserved non-microapp artifactId rejected/cleaned
    {
      viewId: '../escape',
      title: 'Bad slug',
      surface: 'phytory_ui',
    },
    {
      viewId: 'bad-reserved-artifact',
      artifactId: 'deliveries',
      title: 'Reserved dir should strip artifactId',
      surface: 'artifact',
    },
  ];

  for (let i = 0; i < 25; i += 1) {
    rawViews.push({
      viewId: `extra-view-${i}`,
      title: `View ${i} ${'x'.repeat(200)}`,
      surface: 'phytory_ui',
    });
  }

  const normalized = normalizeActiveStageViews(rawViews, {
    focusedStageViewId: 'artifact-flow-sim',
  });

  assert.equal(normalized.length, TURN_UI_MAX_ACTIVE_STAGE_VIEWS);
  assert.equal(normalized[0].viewId, 'artifact-flow-sim');
  assert.equal(normalized[0].artifactId, 'flow-sim');
  assert.equal(normalized[0].surface, 'artifact');
  assert.equal(normalized[0].focused, true);

  assert.equal(normalized[1].viewId, 'cohort-overview');
  assert.equal(normalized[1].surface, 'phytory_ui');
  assert.equal(normalized[1].focused, false);
  assert.equal(normalized[1].title.includes('<script>'), false);
  assert.equal(normalized[1].title.includes('\u0000'), false);
  assert.equal(normalized[1].title.includes('\u202E'), false);

  const reservedEntry = normalized.find((v) => v.viewId === 'bad-reserved-artifact');
  assert.ok(reservedEntry);
  assert.equal(reservedEntry.artifactId, undefined);
  assert.ok(normalized.every((v) => v.title.length <= 120));
});

test('normalizeTurnUiRoutingDecision enforces modality/placement/target invariants and filters hallucinated viewIds', () => {
  const activeViews = normalizeActiveStageViews([
    { viewId: 'cohort-overview', title: '队列方差总览', surface: 'phytory_ui' },
    { viewId: 'artifact-threshold-lab', artifactId: 'threshold-lab', title: '阈值仿真微应用', surface: 'artifact', focused: true },
  ]);

  // 1. Prose forces inline + new even if edit was mistakenly passed
  const proseDec = normalizeTurnUiRoutingDecision(
    {
      modality: 'prose',
      placement: 'stage',
      target: { mode: 'edit', viewId: 'cohort-overview' },
      reasonCode: 'direct_answer',
    },
    activeViews,
  );
  assert.deepEqual(proseDec, {
    modality: 'prose',
    placement: 'inline',
    target: { mode: 'new' },
    reasonCode: 'direct_answer',
  });

  // 2. Editing an existing artifact view attaches artifactId and forces stage placement
  const editArtifact = normalizeTurnUiRoutingDecision(
    {
      modality: 'artifact',
      placement: 'inline',
      target: 'edit:artifact-threshold-lab',
      reasonCode: 'incremental_artifact_edit',
    },
    activeViews,
  );
  assert.deepEqual(editArtifact, {
    modality: 'artifact',
    placement: 'stage',
    target: {
      mode: 'edit',
      viewId: 'artifact-threshold-lab',
      artifactId: 'threshold-lab',
    },
    reasonCode: 'incremental_artifact_edit',
  });

  // 3. Hallucinated viewId degrades safely to target: { mode: 'new' }
  const hallucinatedEdit = normalizeTurnUiRoutingDecision(
    {
      modality: 'phytory_ui',
      placement: 'stage',
      target: { mode: 'edit', viewId: 'nonexistent-ghost-view' },
      reasonCode: 'ok',
    },
    activeViews,
  );
  assert.deepEqual(hallucinatedEdit, {
    modality: 'phytory_ui',
    placement: 'stage',
    target: { mode: 'new' },
    reasonCode: 'ok',
  });
});

test('Magpie /v1/decisions, /v1/systemone, and fallback ctx.llm builders & parsers classify prose, phytory_ui, artifact, and edit:<viewId>', () => {
  const activeViews = normalizeActiveStageViews([
    { viewId: 'cohort-overview', title: '队列方差分布', surface: 'phytory_ui' },
    { viewId: 'artifact-mesh-sim', artifactId: 'mesh-sim', title: '流场剖切微应用', surface: 'artifact', focused: true },
  ]);

  const decReq = buildTurnUiDecisionsRequest({
    model: 'router-fast',
    prompt: '给刚才这个流场剖切微应用加一个雷诺数阈值滑块',
    activeStageViews: activeViews,
    focusedStageViewId: 'artifact-mesh-sim',
  });
  assert.equal(decReq.model, 'router-fast');
  const parsedInput = JSON.parse(decReq.input);
  assert.equal(parsedInput.task, 'phytory_turn_ui_routing');
  assert.equal(parsedInput.focused_stage_view_id, 'artifact-mesh-sim');
  assert.equal(parsedInput.active_stage_views.length, 2);
  assert.deepEqual(
    decReq.questions.map((q) => q.name),
    ['modality', 'placement', 'target_action'],
  );

  const parsedDec = parseTurnUiDecisionResponse(
    {
      answers: [
        { name: 'modality', choice: 'artifact' },
        { name: 'placement', choice: 'stage' },
        { name: 'target_action', choice: 'edit:artifact-mesh-sim' },
      ],
    },
    activeViews,
  );
  assert.equal(parsedDec.ok, true);
  assert.deepEqual(parsedDec.value, {
    modality: 'artifact',
    placement: 'stage',
    target: {
      mode: 'edit',
      viewId: 'artifact-mesh-sim',
      artifactId: 'mesh-sim',
    },
    reasonCode: 'ok',
  });

  // /v1/systemone builder & object-shaped answers parser
  const s1Req = buildTurnUiSystemOneRequest({
    model: 'clef-flash',
    prompt: '把刚才的队列方差分布视图改成对数坐标',
    activeStageViews: activeViews,
  });
  assert.equal(s1Req.model, 'clef-flash');
  assert.ok(s1Req.questions.modality);
  assert.ok(s1Req.questions.placement);
  assert.ok(s1Req.questions.target_action);

  const parsedS1 = parseTurnUiDecisionResponse(
    {
      answers: {
        modality: { choice: 'phytory_ui' },
        placement: { choice: 'stage' },
        target_action: { choice: 'edit:cohort-overview' },
      },
    },
    activeViews,
  );
  assert.equal(parsedS1.ok, true);
  assert.deepEqual(parsedS1.value, {
    modality: 'phytory_ui',
    placement: 'stage',
    target: { mode: 'edit', viewId: 'cohort-overview' },
    reasonCode: 'ok',
  });

  // Empty activeStageViews omits target_action question to save tokens and defaults to mode: 'new'
  const emptyStageReq = buildTurnUiDecisionsRequest({
    model: 'router-fast',
    prompt: '比较三种特征筛选方案的适用边界',
    activeStageViews: [],
  });
  assert.deepEqual(
    emptyStageReq.questions.map((q) => q.name),
    ['modality', 'placement'],
  );
  const parsedNoTarget = parseTurnUiDecisionResponse(
    {
      answers: [
        { name: 'modality', choice: 'phytory_ui' },
        { name: 'placement', choice: 'inline' },
      ],
    },
    [],
  );
  assert.equal(parsedNoTarget.ok, true);
  assert.deepEqual(parsedNoTarget.value.target, { mode: 'new' });

  // Fallback ctx.llm JSON builder & parser
  const llmBuilt = buildTurnUiLlmPrompt({
    prompt: '构建一个可交互二维热传导差分仿真计算器',
    activeStageViews: activeViews,
  });
  assert.match(llmBuilt.system, /UNTRUSTED DATA/i);
  const parsedLlm = parseTurnUiLlmResponse(
    {
      modality: 'artifact',
      placement: 'stage',
      target: 'new',
      reasonCode: 'custom_2d_simulation',
    },
    activeViews,
  );
  assert.equal(parsedLlm.ok, true);
  assert.deepEqual(parsedLlm.value, {
    modality: 'artifact',
    placement: 'stage',
    target: { mode: 'new' },
    reasonCode: 'custom_2d_simulation',
  });

  // Malformed payload rejected fail-closed
  assert.equal(parseTurnUiDecisionResponse({ answers: [] }, activeViews).ok, false);
  assert.equal(parseTurnUiLlmResponse({ modality: 'unknown_widget' }, activeViews).ok, false);
});

test('renderTurnUiHint emits deterministic <turn_ui_hint> envelope with modality, placement, target/artifact path, single-layer chrome rule, and explicit primary-model override authority', () => {
  const hintArtifactEdit = renderTurnUiHint(
    {
      modality: 'artifact',
      placement: 'stage',
      target: {
        mode: 'edit',
        viewId: 'artifact-mesh-sim',
        artifactId: 'mesh-sim',
      },
      reasonCode: 'ok',
    },
    {
      viewId: 'artifact-mesh-sim',
      artifactId: 'mesh-sim',
      title: '流场剖切微应用',
      surface: 'artifact',
    },
  );

  assert.match(hintArtifactEdit, /^<turn_ui_hint\b[^>]*>[\s\S]*<\/turn_ui_hint>$/);
  assert.match(hintArtifactEdit, /modality="artifact"/);
  assert.match(hintArtifactEdit, /placement="stage"/);
  assert.match(hintArtifactEdit, /target="edit:artifact-mesh-sim"/);
  assert.match(hintArtifactEdit, /artifactId="mesh-sim"/);
  assert.match(hintArtifactEdit, /\.phytory\/artifacts\/mesh-sim\//);
  assert.match(hintArtifactEdit, /edit/i);
  assert.match(hintArtifactEdit, /advisory/i);
  assert.match(hintArtifactEdit, /override/i);

  const hintPhytoryUiInline = renderTurnUiHint({
    modality: 'phytory_ui',
    placement: 'inline',
    target: { mode: 'new' },
    reasonCode: 'ok',
  });
  assert.match(hintPhytoryUiInline, /modality="phytory_ui"/);
  assert.match(hintPhytoryUiInline, /placement="inline"/);
  assert.match(hintPhytoryUiInline, /450px/);
  assert.match(hintPhytoryUiInline, /advisory/i);

  const hintProse = renderTurnUiHint({
    modality: 'prose',
    placement: 'inline',
    target: { mode: 'new' },
    reasonCode: 'ok',
  });
  assert.match(hintProse, /modality="prose"/);
  assert.match(hintProse, /advisory/i);
  assert.match(hintProse, /override/i);
});
