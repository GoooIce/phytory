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

  // Explicit citedStageViewId outranks focusedStageViewId at index 0
  const citedOrdered = normalizeActiveStageViews(
    [
      { viewId: 'cohort-overview', title: '队列总览', surface: 'phytory_ui' },
      { viewId: 'artifact-flow-sim', artifactId: 'flow-sim', title: '二维流场仿真', surface: 'artifact' },
      { viewId: 'gene-heatmap', title: '基因表达热图', surface: 'phytory_ui' },
    ],
    {
      focusedStageViewId: 'artifact-flow-sim',
      citedStageViewId: 'gene-heatmap',
    },
  );
  assert.equal(citedOrdered[0].viewId, 'gene-heatmap');
  assert.equal(citedOrdered[0].cited, true);
  assert.equal(citedOrdered[0].focused, false);
  assert.equal(citedOrdered[1].viewId, 'artifact-flow-sim');
  assert.equal(citedOrdered[1].focused, true);
  assert.equal(citedOrdered[1].cited, undefined);
  assert.equal(citedOrdered[2].viewId, 'cohort-overview');
});

test('normalizeTurnUiRoutingDecision deterministically derives placement from modality and filters hallucinated viewIds', () => {
  const activeViews = normalizeActiveStageViews([
    { viewId: 'cohort-overview', title: '队列方差总览', surface: 'phytory_ui' },
    { viewId: 'artifact-threshold-lab', artifactId: 'threshold-lab', title: '阈值仿真微应用', surface: 'artifact', focused: true },
  ]);

  // 1. Prose always maps deterministically to inline + new even if stage/edit was passed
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

  // 2. phytory_ui always maps deterministically to stage even when placement is omitted or legacy inline
  const phytoryUiNew = normalizeTurnUiRoutingDecision(
    {
      modality: 'phytory_ui',
      placement: 'inline',
      target: 'new',
      reasonCode: 'exploration_table',
    },
    activeViews,
  );
  assert.deepEqual(phytoryUiNew, {
    modality: 'phytory_ui',
    placement: 'stage',
    target: { mode: 'new' },
    reasonCode: 'exploration_table',
  });

  // 3. Editing an existing artifact view attaches artifactId and maps deterministically to stage
  const editArtifact = normalizeTurnUiRoutingDecision(
    {
      modality: 'artifact',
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

  // 4. Hallucinated viewId degrades safely to target: { mode: 'new' } with stage placement
  const hallucinatedEdit = normalizeTurnUiRoutingDecision(
    {
      modality: 'phytory_ui',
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

test('Magpie /v1/decisions, /v1/systemone, and fallback ctx.llm omit placement question (2 questions max), rank cited viewId first in target_action, and derive placement deterministically', () => {
  const activeViews = normalizeActiveStageViews([
    { viewId: 'cohort-overview', title: '队列方差分布', surface: 'phytory_ui' },
    { viewId: 'artifact-mesh-sim', artifactId: 'mesh-sim', title: '流场剖切微应用', surface: 'artifact', focused: true },
  ]);

  const decReq = buildTurnUiDecisionsRequest({
    model: 'router-fast',
    prompt: '把刚才引用的队列方差分布视图改成对数坐标',
    activeStageViews: activeViews,
    focusedStageViewId: 'artifact-mesh-sim',
    citedStageViewId: 'cohort-overview',
  });
  assert.equal(decReq.model, 'router-fast');
  const parsedInput = JSON.parse(decReq.input);
  assert.equal(parsedInput.task, 'phytory_turn_ui_routing');
  assert.equal(parsedInput.cited_stage_view_id, 'cohort-overview');
  assert.equal(parsedInput.focused_stage_view_id, 'artifact-mesh-sim');
  assert.equal(parsedInput.active_stage_views.length, 2);
  assert.equal(parsedInput.active_stage_views[0].view_id, 'cohort-overview');
  assert.equal(parsedInput.active_stage_views[0].cited, true);
  assert.deepEqual(
    decReq.questions.map((q) => q.name),
    ['modality', 'target_action'],
  );
  // Cited target viewId ranks FIRST (index 0, ahead of 'new') in target_action choices
  const targetQuestion = decReq.questions.find((q) => q.name === 'target_action');
  assert.ok(targetQuestion);
  assert.deepEqual(
    targetQuestion.choices.map((c) => c.value),
    ['edit:cohort-overview', 'new', 'edit:artifact-mesh-sim'],
  );

  // Parser accepts 2-answer responses without placement and deterministically derives placement
  const parsedDec = parseTurnUiDecisionResponse(
    {
      answers: [
        { name: 'modality', choice: 'artifact' },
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

  // /v1/systemone builder omits placement, ranks cited target first, and parses object-shaped answers
  const s1Req = buildTurnUiSystemOneRequest({
    model: 'clef-flash',
    prompt: '把刚才的队列方差分布视图改成对数坐标',
    activeStageViews: activeViews,
    citedStageViewId: 'cohort-overview',
  });
  assert.equal(s1Req.model, 'clef-flash');
  assert.deepEqual(Object.keys(s1Req.questions), ['modality', 'target_action']);
  assert.equal(Object.keys(s1Req.questions.target_action.criteria)[0], 'edit:cohort-overview');

  const parsedS1 = parseTurnUiDecisionResponse(
    {
      answers: {
        modality: { choice: 'phytory_ui' },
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

  // Empty activeStageViews sends ONLY 1 question ('modality') and derives placement deterministically
  const emptyStageReq = buildTurnUiDecisionsRequest({
    model: 'router-fast',
    prompt: '比较三种特征筛选方案的适用边界',
    activeStageViews: [],
  });
  assert.deepEqual(
    emptyStageReq.questions.map((q) => q.name),
    ['modality'],
  );
  const parsedPhytoryUi = parseTurnUiDecisionResponse(
    {
      answers: [
        { name: 'modality', choice: 'phytory_ui' },
      ],
    },
    [],
  );
  assert.equal(parsedPhytoryUi.ok, true);
  assert.equal(parsedPhytoryUi.value.placement, 'stage');
  assert.deepEqual(parsedPhytoryUi.value.target, { mode: 'new' });

  const parsedProse = parseTurnUiDecisionResponse(
    {
      answers: [
        { name: 'modality', choice: 'prose' },
      ],
    },
    [],
  );
  assert.equal(parsedProse.ok, true);
  assert.equal(parsedProse.value.placement, 'inline');
  assert.deepEqual(parsedProse.value.target, { mode: 'new' });

  // Fallback ctx.llm JSON builder omits placement instruction & ranks cited target first
  const llmBuilt = buildTurnUiLlmPrompt({
    prompt: '给队列方差分布增加置信区间误差棒',
    activeStageViews: activeViews,
    citedStageViewId: 'cohort-overview',
  });
  assert.match(llmBuilt.system, /UNTRUSTED DATA/i);
  assert.doesNotMatch(llmBuilt.system, /Choose placement/i);
  assert.doesNotMatch(llmBuilt.system, /"placement":/);
  assert.ok(
    llmBuilt.system.indexOf('"edit:cohort-overview"') < llmBuilt.system.indexOf('"new"'),
    'Cited target viewId must appear before "new" in LLM allowedTargets',
  );
  const parsedLlm = parseTurnUiLlmResponse(
    {
      modality: 'artifact',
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

test('renderTurnUiHint emits deterministic <turn_ui_hint> envelope with derived placement, Exploration Stage copy, target/artifact path, and explicit primary-model override authority', () => {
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
  assert.match(hintArtifactEdit, /Exploration Stage/);
  assert.doesNotMatch(hintArtifactEdit, /Workspace Report Stage/);
  assert.match(hintArtifactEdit, /target="edit:artifact-mesh-sim"/);
  assert.match(hintArtifactEdit, /artifactId="mesh-sim"/);
  assert.match(hintArtifactEdit, /\.phytory\/artifacts\/mesh-sim\//);
  assert.match(hintArtifactEdit, /edit/i);
  assert.match(hintArtifactEdit, /advisory/i);
  assert.match(hintArtifactEdit, /override/i);

  const hintPhytoryUiStage = renderTurnUiHint({
    modality: 'phytory_ui',
    placement: 'inline', // legacy placement must still deterministically render as stage
    target: { mode: 'new' },
    reasonCode: 'ok',
  });
  assert.match(hintPhytoryUiStage, /modality="phytory_ui"/);
  assert.match(hintPhytoryUiStage, /placement="stage"/);
  assert.match(hintPhytoryUiStage, /Exploration Stage/);
  assert.match(hintPhytoryUiStage, /advisory/i);

  const hintProse = renderTurnUiHint({
    modality: 'prose',
    placement: 'stage', // legacy placement must still deterministically render as inline
    target: { mode: 'new' },
    reasonCode: 'ok',
  });
  assert.match(hintProse, /modality="prose"/);
  assert.match(hintProse, /placement="inline"/);
  assert.match(hintProse, /advisory/i);
  assert.match(hintProse, /override/i);
});
