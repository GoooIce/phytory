/**
 * Protocol contract and pure state machine for `/software-factory` Factory Blueprints
 * (Spec #33, Ticket #51, ADR-0004, ADR-0006).
 *
 * Guarantees:
 *   - Persisted to `.phytory/artifacts/factories/<factory-slug>.md` (Markdown + YAML Frontmatter)
 *   - Projected as an independent Factory Pipeline region frame outside the blocking work-item DAG
 *   - Pre-fills local single-machine slots (`Tracker = .phytory/work/`, local Git or non-Git sandbox,
 *     one-shot stateless `dsh` Fresh sandbox runner, `Observability = .phytory/runtime/runs/`)
 *   - Declarative interface & idempotency modeling + `/wizard` & orchestration template export for
 *     Docker / Snakemake / Nextflow / Slurm / GitHub Actions (host never acts as a cluster scheduler)
 *   - Hard Gate 1: Five-question completeness + per-entry duplicate-ticket prevention + Three Brakes
 *     + retry cap `<= 2` + `user-only` research skill redline before leaving `draft`
 *   - Hard Gate 2: `Start slow` staged activation (`draft -> readonly_or_draft_branch -> gated_write_brake3`),
 *     with base-branch writes, raw-data mutations, and external submissions ALWAYS pausing at Brake 3
 *     human re-entry with a compact Decision Brief (`decision-brief/1`)
 *   - Domain-pack `factoryTemplates`: zero silent auto-activation, forced `draft` status & stage,
 *     lossless `extensions.<packId>` passthrough, and `user-only` research skill boundary
 *   - Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002)
 */
import {
  DEFAULT_BACKGROUND_CONCURRENCY_LIMIT,
  DEFAULT_CIRCUIT_BREAKER_FAILURES,
} from './phytory-bg-guard-contract.mjs';
import { assertSkillInvocationAllowed, getPhytorySkillMetadata } from './phytory-skills-catalog.mjs';
import {
  WIZARD_EXTERNAL_EXECUTORS,
  buildExternalExecutorWizardPreset,
} from './phytory-wizard-contract.mjs';
import { SLUG_RE, slugifyWorkItemTitle } from './phytory-work-contract.mjs';

export const PHYTORY_FACTORY_API_BASE = '/thoughtdag/api/phytory-factory';
export const FACTORY_ARTIFACTS_DIR = '.phytory/artifacts/factories';
export const FACTORY_LOCKS_DIR = '.phytory/runtime/locks';
export const FACTORY_RUNS_DIR = '.phytory/runtime/runs';
export const FACTORY_NODE_PREFIX = 'factory-pipeline:';
export const DEFAULT_FACTORY_MAX_RETRY_ROUNDS = 2;

export const FACTORY_LIFECYCLE_STATUSES = Object.freeze([
  'draft',
  'validated',
  'active',
  'paused',
]);

export const FACTORY_ACTIVATION_STAGES = Object.freeze([
  'draft',
  'readonly_or_draft_branch',
  'gated_write_brake3',
]);

export const FACTORY_EXTERNAL_EXECUTORS = WIZARD_EXTERNAL_EXECUTORS;
export const FACTORY_EXECUTOR_KINDS = Object.freeze([
  'local',
  ...WIZARD_EXTERNAL_EXECUTORS,
]);

export const FACTORY_SENSITIVE_WRITE_TARGETS = Object.freeze([
  'base_branch',
  'raw_data',
  'external_submission',
]);

export const FACTORY_SAFE_STAGE1_TARGETS = Object.freeze([
  'readonly',
  'draft_branch',
]);

export const FACTORY_FIVE_QUESTION_KEYS = Object.freeze([
  'trigger_source',
  'read_write_boundary',
  'downstream_outputs',
  'human_reentry_point',
  'idempotency_key',
]);

export const FACTORY_FIVE_QUESTION_LABELS = Object.freeze({
  trigger_source: '触发源（谁或什么事件拉起流水线）',
  read_write_boundary: '读写边界（哪些路径只读、哪些路径允许写）',
  downstream_outputs: '下游产出（输出到草案/分支/报告的具体位置）',
  human_reentry_point: '人类重入点（刹车 3 决策简报由谁在何时签收）',
  idempotency_key: '防重入幂等键（重复触发时如何去重防重跑）',
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function phytoryFactoryBasePath(mountPrefix = '/thoughtdag') {
  const base = typeof mountPrefix === 'string' && mountPrefix.startsWith('/') && mountPrefix.length > 1
    ? mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag';
  return `${base}/api/phytory-factory`;
}

export function factoryBlueprintNodeId(workspaceId, slug) {
  return `${FACTORY_NODE_PREFIX}${String(workspaceId ?? '').trim()}:${String(slug ?? '').trim()}`;
}

export function isFactoryBlueprintNodeId(nodeId) {
  return typeof nodeId === 'string' && nodeId.startsWith(FACTORY_NODE_PREFIX);
}

export function factoryLockFileName(factoryId) {
  const clean = String(factoryId ?? 'factory')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'factory';
  return clean.startsWith('factory-') ? `${clean}.lock` : `factory-${clean}.lock`;
}

export function factoryLockRelativePath(factoryId) {
  return `${FACTORY_LOCKS_DIR}/${factoryLockFileName(factoryId)}`;
}

/**
 * Default local single-machine slots pre-filled for every Factory Blueprint.
 */
export function buildDefaultLocalFactorySlots(overrides = {}) {
  const src = isPlainObject(overrides) ? overrides : {};
  return {
    tracker: typeof src.tracker === 'string' && src.tracker.trim()
      ? src.tracker.trim()
      : '.phytory/work/',
    repository: typeof src.repository === 'string' && src.repository.trim()
      ? src.repository.trim()
      : 'local-git-or-sandbox',
    runner: typeof src.runner === 'string' && src.runner.trim()
      ? src.runner.trim()
      : 'dsh-fresh-sandbox',
    observability: typeof src.observability === 'string' && src.observability.trim()
      ? src.observability.trim()
      : '.phytory/runtime/runs/',
  };
}

function normalizeFiveQuestions(raw = {}) {
  const src = isPlainObject(raw) ? raw : {};
  const pick = (snake, camel) => {
    const val = src[snake] ?? src[camel];
    return typeof val === 'string' ? val.trim() : '';
  };
  return {
    trigger_source: pick('trigger_source', 'triggerSource'),
    read_write_boundary: pick('read_write_boundary', 'readWriteBoundary'),
    downstream_outputs: pick('downstream_outputs', 'downstreamOutputs'),
    human_reentry_point: pick('human_reentry_point', 'humanReentryPoint'),
    idempotency_key: pick('idempotency_key', 'idempotencyKey'),
  };
}

function normalizeEntrySources(rawSources, fallbackIdempotencyKey = '') {
  if (!Array.isArray(rawSources)) return [];
  const result = [];
  for (let i = 0; i < rawSources.length; i += 1) {
    const item = rawSources[i];
    if (!isPlainObject(item)) continue;
    const id = typeof item.id === 'string' && item.id.trim()
      ? item.id.trim()
      : `entry-${i + 1}`;
    const kind = typeof item.kind === 'string' && item.kind.trim()
      ? item.kind.trim()
      : 'event';
    const source = typeof item.source === 'string' ? item.source.trim() : '';
    const dedup_key = typeof (item.dedup_key ?? item.dedupKey) === 'string'
      ? String(item.dedup_key ?? item.dedupKey).trim()
      : '';
    const duplicate_prevention = typeof (item.duplicate_prevention ?? item.duplicatePrevention) === 'string'
      ? String(item.duplicate_prevention ?? item.duplicatePrevention).trim()
      : (dedup_key ? `按 ${dedup_key} 去重，避免重复建单` : '');
    result.push({
      id,
      kind,
      source: source || 'manual-trigger',
      dedup_key: dedup_key || (item.useBlueprintKey === true ? fallbackIdempotencyKey : ''),
      duplicate_prevention,
    });
  }
  return result;
}

function normalizeThreeBrakes(raw = {}) {
  const src = isPlainObject(raw) ? raw : {};
  const b1 = isPlainObject(src.brake1) ? src.brake1 : {};
  const b2 = isPlainObject(src.brake2) ? src.brake2 : {};
  const b3 = isPlainObject(src.brake3) ? src.brake3 : {};
  const checks = Array.isArray(b1.checks)
    ? b1.checks.map((c) => String(c ?? '').trim()).filter(Boolean)
    : [];
  return {
    brake1: {
      enabled: b1.enabled === true,
      profile: b1.profile === 'research' ? 'research' : 'code',
      checks,
    },
    brake2: {
      enabled: b2.enabled === true,
      dual_axis_review: b2.dual_axis_review !== false && b2.dualAxisReview !== false,
    },
    brake3: {
      enabled: b3.enabled === true,
      human_reentry_brief: b3.human_reentry_brief !== false && b3.humanReentryBrief !== false,
    },
  };
}

function normalizeExternalExecutors(rawList, fallbackKey = '') {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const kind = typeof item === 'string'
      ? item.trim()
      : (isPlainObject(item) ? String(item.kind ?? item.executor ?? '').trim() : '');
    if (!FACTORY_EXTERNAL_EXECUTORS.includes(kind) || seen.has(kind)) continue;
    seen.add(kind);
    const idempotencyKey = isPlainObject(item) && typeof (item.idempotency_key ?? item.idempotencyKey) === 'string'
      && String(item.idempotency_key ?? item.idempotencyKey).trim()
      ? String(item.idempotency_key ?? item.idempotencyKey).trim()
      : (fallbackKey || 'run_id+input_sha256');
    const entrypoint = isPlainObject(item) && typeof item.entrypoint === 'string' && item.entrypoint.trim()
      ? item.entrypoint.trim()
      : '';
    const exportedTemplatePath = isPlainObject(item) && typeof (item.exported_template_path ?? item.exportedTemplatePath) === 'string'
      && String(item.exported_template_path ?? item.exportedTemplatePath).trim()
      ? String(item.exported_template_path ?? item.exportedTemplatePath).trim()
      : null;
    out.push({
      kind,
      declarative_only: true,
      idempotency_key: idempotencyKey,
      ...(entrypoint ? { entrypoint } : {}),
      ...(exportedTemplatePath ? { exported_template_path: exportedTemplatePath } : {}),
    });
  }
  return out;
}

/**
 * Normalize a Factory Blueprint spec for `.phytory/artifacts/factories/<slug>.md`,
 * pre-filling local single-machine slots and preserving unknown fields & `extensions.<packId>`.
 */
export function normalizeFactoryBlueprint(input = {}, { forceDraft = false } = {}) {
  const src = isPlainObject(input) ? input : {};
  const rawTitle = typeof src.title === 'string' && src.title.trim()
    ? src.title.trim()
    : '未命名自动化工厂蓝图';
  const rawSlug = typeof src.slug === 'string' && SLUG_RE.test(src.slug.trim())
    ? src.slug.trim()
    : slugifyWorkItemTitle(rawTitle, 'factory-blueprint');
  const id = typeof src.id === 'string' && src.id.trim()
    ? src.id.trim()
    : `factory-${rawSlug}`;

  const rawStatus = typeof src.status === 'string' ? src.status.trim() : 'draft';
  const status = forceDraft
    ? 'draft'
    : (FACTORY_LIFECYCLE_STATUSES.includes(rawStatus) ? rawStatus : 'draft');

  const rawStage = typeof (src.activation_stage ?? src.activationStage) === 'string'
    ? String(src.activation_stage ?? src.activationStage).trim()
    : 'draft';
  const activation_stage = forceDraft
    ? 'draft'
    : (FACTORY_ACTIVATION_STAGES.includes(rawStage) ? rawStage : 'draft');

  const rawExecKind = typeof (src.executor_kind ?? src.executorKind) === 'string'
    ? String(src.executor_kind ?? src.executorKind).trim()
    : 'local';
  const executor_kind = FACTORY_EXECUTOR_KINDS.includes(rawExecKind) ? rawExecKind : 'local';

  const local_slots = buildDefaultLocalFactorySlots(src.local_slots ?? src.localSlots);
  const five_questions = normalizeFiveQuestions(src.five_questions ?? src.fiveQuestions);
  const entry_sources = normalizeEntrySources(src.entry_sources ?? src.entrySources, five_questions.idempotency_key);
  const three_brakes = normalizeThreeBrakes(src.three_brakes ?? src.threeBrakes);

  const retryRaw = src.retry_limit ?? src.retryLimit ?? src.max_retry_rounds ?? src.maxRetryRounds;
  const retryNum = Number(retryRaw);
  const retry_limit = Number.isFinite(retryNum) ? Math.round(retryNum) : DEFAULT_FACTORY_MAX_RETRY_ROUNDS;

  const rawExternalList = Array.isArray(src.external_executors ?? src.externalExecutors)
    ? (src.external_executors ?? src.externalExecutors)
    : (executor_kind !== 'local' ? [{ kind: executor_kind }] : []);
  const external_executors = normalizeExternalExecutors(rawExternalList, five_questions.idempotency_key);

  const rawSkills = [
    ...(Array.isArray(src.target_skills) ? src.target_skills : []),
    ...(Array.isArray(src.targetSkills) ? src.targetSkills : []),
    ...(Array.isArray(src.pipeline_skills) ? src.pipeline_skills : []),
    ...(Array.isArray(src.pipelineSkills) ? src.pipelineSkills : []),
  ]
    .map((s) => String(s ?? '').trim().replace(/^\/+/, ''))
    .filter(Boolean);
  const target_skills = [...new Set(rawSkills)];

  const linked_loop_id = typeof (src.linked_loop_id ?? src.linkedLoopId ?? src.fromLoopId) === 'string'
    && String(src.linked_loop_id ?? src.linkedLoopId ?? src.fromLoopId).trim()
    ? String(src.linked_loop_id ?? src.linkedLoopId ?? src.fromLoopId).trim()
    : null;

  const source_pack_id = typeof (src.source_pack_id ?? src.sourcePackId) === 'string'
    && String(src.source_pack_id ?? src.sourcePackId).trim()
    ? String(src.source_pack_id ?? src.sourcePackId).trim()
    : null;

  const nowIso = new Date().toISOString();

  // Losslessly preserve unknown frontmatter keys & extensions.<packId>
  const passthrough = {};
  const knownKeys = new Set([
    'id', 'slug', 'title', 'description', 'status', 'activation_stage', 'activationStage',
    'executor_kind', 'executorKind', 'local_slots', 'localSlots',
    'external_executors', 'externalExecutors', 'five_questions', 'fiveQuestions',
    'entry_sources', 'entrySources', 'three_brakes', 'threeBrakes',
    'retry_limit', 'retryLimit', 'max_retry_rounds', 'maxRetryRounds',
    'target_skills', 'targetSkills', 'pipeline_skills', 'pipelineSkills',
    'linked_loop_id', 'linkedLoopId', 'fromLoopId',
    'source_pack_id', 'sourcePackId', 'extensions',
    'created_at', 'updated_at', 'autoActivate', 'auto_activate', 'skipBrakes', 'directWrite',
  ]);
  for (const [key, val] of Object.entries(src)) {
    if (!knownKeys.has(key) && val !== undefined) {
      passthrough[key] = val;
    }
  }

  return {
    ...passthrough,
    id,
    slug: rawSlug,
    title: rawTitle,
    status,
    activation_stage,
    executor_kind,
    local_slots,
    external_executors,
    five_questions,
    entry_sources,
    three_brakes,
    retry_limit,
    ...(target_skills.length > 0 ? { target_skills } : {}),
    ...(linked_loop_id ? { linked_loop_id } : {}),
    ...(source_pack_id ? { source_pack_id } : {}),
    ...(isPlainObject(src.extensions) ? { extensions: structuredClone(src.extensions) } : {}),
    created_at: typeof src.created_at === 'string' && src.created_at.trim() ? src.created_at.trim() : nowIso,
    updated_at: typeof src.updated_at === 'string' && src.updated_at.trim() ? src.updated_at.trim() : nowIso,
  };
}

export function validateFactoryFrontmatter(fm) {
  if (!isPlainObject(fm)) {
    return { ok: false, error: '自动化工厂蓝图 Frontmatter 必须是对象' };
  }
  if (typeof fm.id !== 'string' || !fm.id.trim()) {
    return { ok: false, error: '自动化工厂蓝图缺少 id' };
  }
  if (typeof fm.slug !== 'string' || !SLUG_RE.test(fm.slug.trim())) {
    return { ok: false, error: `自动化工厂蓝图 slug 不合法：${String(fm.slug)}` };
  }
  if (typeof fm.title !== 'string' || !fm.title.trim()) {
    return { ok: false, error: '自动化工厂蓝图缺少标题 title' };
  }
  if (!FACTORY_LIFECYCLE_STATUSES.includes(fm.status)) {
    return { ok: false, error: `不支持的蓝图状态 status：${String(fm.status)}` };
  }
  if (!FACTORY_ACTIVATION_STAGES.includes(fm.activation_stage)) {
    return { ok: false, error: `不支持的分级激活阶段 activation_stage：${String(fm.activation_stage)}` };
  }
  return { ok: true };
}

/**
 * Hard Gate 1: Mandatory five-question completeness, per-entry duplicate-ticket prevention,
 * Three Brakes configuration, retry cap <= 2, and `user-only` research skill redline.
 */
export function evaluateFactoryFiveQuestionsGate(blueprint = {}) {
  const bp = normalizeFactoryBlueprint(blueprint);
  const missingQuestions = [];
  const reasons = [];

  for (const key of FACTORY_FIVE_QUESTION_KEYS) {
    if (!bp.five_questions[key] || !bp.five_questions[key].trim()) {
      missingQuestions.push(key);
      reasons.push(`缺少五问答案：${FACTORY_FIVE_QUESTION_LABELS[key]}`);
    }
  }

  const missingEntryDedup = [];
  if (!Array.isArray(bp.entry_sources) || bp.entry_sources.length === 0) {
    missingEntryDedup.push('entry_sources');
    reasons.push('至少需要配置 1 个入口源及其防重复建单校验规则');
  } else {
    for (const src of bp.entry_sources) {
      if (!src.dedup_key?.trim() || !src.duplicate_prevention?.trim()) {
        missingEntryDedup.push(src.id);
        reasons.push(`入口源「${src.id}」缺少防重复建单幂等键或去重校验说明`);
      }
    }
  }

  const missingBrakes = [];
  if (!bp.three_brakes.brake1.enabled || bp.three_brakes.brake1.checks.length === 0) {
    missingBrakes.push('brake1');
    reasons.push('未配齐刹车 1（确定性门禁）及具体只读校验项');
  }
  if (!bp.three_brakes.brake2.enabled || !bp.three_brakes.brake2.dual_axis_review) {
    missingBrakes.push('brake2');
    reasons.push('未启用刹车 2（冷眼独立双轴复核）');
  }
  if (!bp.three_brakes.brake3.enabled || !bp.three_brakes.brake3.human_reentry_brief) {
    missingBrakes.push('brake3');
    reasons.push('未启用刹车 3（人类重入决策简报）');
  }

  const retryLimitViolation = !Number.isInteger(bp.retry_limit)
    || bp.retry_limit < 1
    || bp.retry_limit > DEFAULT_FACTORY_MAX_RETRY_ROUNDS;
  if (retryLimitViolation) {
    reasons.push(`重试上限必须设置在 1 到 ${DEFAULT_FACTORY_MAX_RETRY_ROUNDS} 轮之间（当前：${String(bp.retry_limit)}）`);
  }

  const userOnlyViolations = [];
  for (const skillName of bp.target_skills ?? []) {
    const check = assertSkillInvocationAllowed({
      targetSkill: skillName,
      callerSkill: 'software-factory',
      invokedBy: 'factory-run',
    });
    if (!check.allowed) {
      userOnlyViolations.push(skillName);
      const meta = getPhytorySkillMetadata(skillName);
      reasons.push(`/${skillName}（${meta?.titleZh ?? skillName}）属于仅人工触发技能，后台自动化工厂严禁绕过人工点击静默调用`);
    }
  }

  const passed = missingQuestions.length === 0
    && missingEntryDedup.length === 0
    && missingBrakes.length === 0
    && !retryLimitViolation
    && userOnlyViolations.length === 0;

  return {
    passed,
    canMarkValidated: passed,
    canActivate: passed,
    missingQuestions,
    missingEntryDedup,
    missingBrakes,
    retryLimitViolation,
    userOnlyViolations,
    reasons,
  };
}

/**
 * Hard Gate 2: Mandatory `Start slow` staged activation state machine:
 * `draft -> readonly_or_draft_branch -> gated_write_brake3`.
 */
export function evaluateStartSlowTransition(
  blueprint,
  targetStage,
  {
    boundaryConfirmed = false,
    humanConfirmed = false,
    completedReadonlyRuns = 0,
    emergencyStopped = false,
  } = {},
) {
  const bp = normalizeFactoryBlueprint(blueprint);
  if (emergencyStopped === true) {
    return {
      allowed: false,
      code: 'EMERGENCY_STOP_ACTIVE',
      message: '后台全局急停已开启，请先在顶栏解除急停后再启用工厂蓝图。',
    };
  }

  const gate = evaluateFactoryFiveQuestionsGate(bp);
  if (!gate.passed) {
    return {
      allowed: false,
      code: 'FACTORY_GATE_INCOMPLETE',
      message: `蓝图尚未通过五问完备性与三道刹车校验：${gate.reasons[0] || '存在缺项'}`,
      gate,
    };
  }

  if (targetStage !== 'readonly_or_draft_branch' && targetStage !== 'gated_write_brake3') {
    return {
      allowed: false,
      code: 'INVALID_ACTIVATION_STAGE',
      message: `不支持的激活阶段：${String(targetStage)}`,
    };
  }

  if (targetStage === 'gated_write_brake3') {
    if (bp.activation_stage === 'draft') {
      return {
        allowed: false,
        code: 'START_SLOW_STAGE_REQUIRED',
        message: '按照 Start slow 分阶段激活原则，首次启用不能直接开启写态门控；必须先启用「只读分析或草案/分支产出」阶段并完成至少 1 次试跑。',
      };
    }
    const trials = Math.max(0, Number(completedReadonlyRuns) || 0);
    if (trials < 1 && bp.activation_stage !== 'gated_write_brake3') {
      return {
        allowed: false,
        code: 'START_SLOW_TRIAL_REQUIRED',
        message: '进入刹车 3 门控写态前，必须先在只读/草案分支阶段完成至少 1 次受控试跑验证。',
      };
    }
  }

  if (boundaryConfirmed !== true || humanConfirmed !== true) {
    return {
      allowed: false,
      code: 'BOUNDARY_CONFIRMATION_REQUIRED',
      message: '启用或升级自动化工厂蓝图必须经过人工显式边界确认。',
    };
  }

  return {
    allowed: true,
    code: 'STAGE_ALLOWED',
    nextStage: targetStage,
    nextStatus: 'active',
    message: targetStage === 'readonly_or_draft_branch'
      ? '已通过 Start slow 第一阶段边界确认：仅开放只读分析或草案/分支产出。'
      : '已通过 Start slow 第二阶段边界确认：开放门控写态，所有写主干、改数据或外部提交仍必须停在刹车 3 人类重入点待批。',
  };
}

/**
 * Runtime write gate for every local factory run step.
 * Guarantees zero brakeless direct writes and forces Brake 3 human re-entry for sensitive writes.
 */
export function evaluateFactoryRunWriteGate(
  blueprint,
  { writeTarget = 'readonly', skipBrakes = false } = {},
) {
  const bp = normalizeFactoryBlueprint(blueprint);
  if (skipBrakes === true) {
    return {
      allowed: false,
      code: 'BRAKELESS_WRITE_FORBIDDEN',
      mustPauseAtBrake3: true,
      directWritePermitted: false,
      message: '自动化工厂严禁绕过三道刹车直写主干、数据或外部系统。',
    };
  }

  const target = typeof writeTarget === 'string' && writeTarget.trim()
    ? writeTarget.trim()
    : 'readonly';
  const isSensitive = FACTORY_SENSITIVE_WRITE_TARGETS.includes(target);

  if (bp.activation_stage === 'draft') {
    return {
      allowed: false,
      code: 'FACTORY_NOT_ACTIVE',
      mustPauseAtBrake3: false,
      directWritePermitted: false,
      message: '工厂蓝图仍处于 draft 阶段，请先通过五问校验并完成 Start slow 首启后再运行。',
    };
  }

  if (bp.activation_stage === 'readonly_or_draft_branch') {
    if (isSensitive) {
      return {
        allowed: false,
        code: 'START_SLOW_READONLY_STAGE_BLOCKED',
        mustPauseAtBrake3: true,
        directWritePermitted: false,
        message: `当前处于 Start slow 第一阶段（只读或草案/分支），已阻断对「${target}」的写操作；请先完成试跑并显式升级至刹车 3 门控写态。`,
      };
    }
    return {
      allowed: true,
      code: 'STAGE1_SAFE_OUTPUT',
      mustPauseAtBrake3: false,
      directWritePermitted: false,
      message: '允许在独立沙箱或草案/分支产出分析结果（不触碰主干与原始数据）。',
    };
  }

  if (isSensitive) {
    return {
      allowed: true,
      code: 'BRAKE3_HUMAN_REENTRY_REQUIRED',
      mustPauseAtBrake3: true,
      directWritePermitted: false,
      message: `涉及「${target}」的写操作必须停在刹车 3 人类重入点，以决策简报等待人工批准后才能放行。`,
    };
  }

  return {
    allowed: true,
    code: 'STAGE2_SAFE_OUTPUT',
    mustPauseAtBrake3: false,
    directWritePermitted: false,
    message: '在一次性无状态沙箱内运行并依次通过三道刹车校验。',
  };
}

/**
 * Build explicit Boundary Confirmation details for Start slow staged activation.
 */
export function buildFactoryActivationBoundarySummary(blueprint, targetStage = 'readonly_or_draft_branch') {
  const bp = normalizeFactoryBlueprint(blueprint);
  const stageLabel = targetStage === 'gated_write_brake3'
    ? '第二阶段：刹车 3 门控写态（写主干/改数据/外部提交一律停在刹车 3 待批）'
    : '第一阶段：仅只读分析或草案/分支产出（Start slow 首启）';

  return {
    factoryId: bp.id,
    slug: bp.slug,
    title: bp.title,
    targetStage,
    stageLabel,
    lockPath: factoryLockRelativePath(bp.id),
    items: [
      `激活阶段：${stageLabel}`,
      `本地单机槽位：Tracker=${bp.local_slots.tracker}；Runner=${bp.local_slots.runner}；可观测性=${bp.local_slots.observability}`,
      `防重入幂等键：${bp.five_questions.idempotency_key || '未填写'}（并配齐入口源防重复建单校验）`,
      `三道刹车与熔断：重试上限 ≤ ${bp.retry_limit} 轮；与 /loop-me 共享后台并发上限 ≤ ${DEFAULT_BACKGROUND_CONCURRENCY_LIMIT}；连续失败 ${DEFAULT_CIRCUIT_BREAKER_FAILURES} 次自动暂停熔断；顶栏随时可一键全局急停。`,
    ],
  };
}

/**
 * Build the deterministic 5-stage directed flow graph for the independent
 * Factory Pipeline region frame (strictly isolated from the work-item blocking DAG).
 */
export function buildFactoryPipelineGraph(blueprint, runtimeSummary = {}) {
  const bp = normalizeFactoryBlueprint(blueprint);
  const gate = evaluateFactoryFiveQuestionsGate(bp);
  const latestRun = isPlainObject(runtimeSummary.latestRun) ? runtimeSummary.latestRun : null;

  const triggerStatus = bp.status === 'active'
    ? 'active'
    : bp.status === 'paused'
      ? 'paused'
      : gate.passed
        ? 'ready'
        : 'blocked';

  const runStatus = latestRun?.status === 'running'
    ? 'running'
    : latestRun?.status === 'failed'
      ? 'failed'
      : latestRun?.status === 'completed' || latestRun?.status === 'awaiting_brake3'
        ? 'passed'
        : 'idle';

  const brake1Status = latestRun?.brakes?.brake1?.status
    ?? (bp.three_brakes.brake1.enabled ? 'configured' : 'missing');
  const brake2Status = latestRun?.brakes?.brake2?.status
    ?? (bp.three_brakes.brake2.enabled ? 'configured' : 'missing');
  const brake3Status = latestRun?.status === 'awaiting_brake3'
    ? 'awaiting_human'
    : (latestRun?.brakes?.brake3?.status ?? (bp.three_brakes.brake3.enabled ? 'configured' : 'missing'));

  return {
    isolatedFromWorkItemDag: true,
    nodes: [
      {
        id: 'trigger',
        label: 'Trigger 触发源',
        detail: bp.five_questions.trigger_source || '待补全触发源与防重复建单键',
        status: triggerStatus,
      },
      {
        id: 'stateless_run',
        label: '一次性无状态 Run',
        detail: `${bp.local_slots.runner} · ${bp.local_slots.observability}`,
        status: runStatus,
      },
      {
        id: 'brake1',
        label: '刹车 1 · 确定性门禁',
        detail: bp.three_brakes.brake1.checks.join(' / ') || '未配置只读校验项',
        status: brake1Status,
      },
      {
        id: 'brake2',
        label: '刹车 2 · 冷眼独立复核',
        detail: bp.three_brakes.brake2.enabled ? 'Standards 与 Spec 双轴独立复核' : '未启用',
        status: brake2Status,
      },
      {
        id: 'brake3',
        label: '刹车 3 · 人类重入决策简报',
        detail: bp.five_questions.human_reentry_point || '写主干/改数据/外部提交必停待批',
        status: brake3Status,
      },
    ],
    edges: [
      { from: 'trigger', to: 'stateless_run', label: '幂等去重' },
      { from: 'stateless_run', to: 'brake1', label: '沙箱产物' },
      { from: 'brake1', to: 'brake2', label: `重试 ≤ ${bp.retry_limit}` },
      { from: 'brake2', to: 'brake3', label: '决策简报' },
    ],
  };
}

/**
 * Declarative external executor orchestration template exporter & `/wizard` preset builder.
 * Phytory host NEVER acts as a multi-tenant or external cluster scheduler.
 */
export function renderExternalExecutorTemplate(executorKind, blueprint = {}) {
  if (!FACTORY_EXTERNAL_EXECUTORS.includes(executorKind)) {
    throw new Error(`不支持的外部执行器类型：${String(executorKind)}`);
  }
  const bp = normalizeFactoryBlueprint(blueprint);
  const idempotencyKey = bp.five_questions.idempotency_key || 'run_id+input_sha256';
  const safeSlug = bp.slug;

  const templates = {
    docker: {
      filename: `docker-compose.factory-${safeSlug}.yml`,
      language: 'yaml',
      content: [
        `# Phytory Factory Declarative Bridge (Docker) — ${bp.title}`,
        `# Idempotency Key: ${idempotencyKey}`,
        '# Start slow: mounts raw workspace read-only; writes only to isolated run output volume.',
        '# Sensitive writes (base branch / raw data / external submission) remain gated at Brake 3.',
        'services:',
        `  factory-${safeSlug}:`,
        '    image: "${DOCKER_IMAGE_TAG:-ghcr.io/example/pipeline:latest}"',
        '    read_only: true',
        '    environment:',
        `      PHYTORY_FACTORY_SLUG: "${safeSlug}"`,
        `      PHYTORY_IDEMPOTENCY_KEY: "${idempotencyKey}"`,
        `      PHYTORY_ACTIVATION_STAGE: "${bp.activation_stage}"`,
        '    volumes:',
        '      - ./data/raw:/workspace/raw:ro',
        '      - ./.phytory/runtime/runs:/workspace/runs:rw',
      ].join('\n') + '\n',
    },
    snakemake: {
      filename: `Snakefile.factory-${safeSlug}`,
      language: 'python',
      content: [
        `# Phytory Factory Declarative Bridge (Snakemake) — ${bp.title}`,
        `# Idempotency Key: ${idempotencyKey}`,
        '# Host exports this declarative Snakefile only; Phytory never acts as a cluster scheduler.',
        `FACTORY_SLUG = "${safeSlug}"`,
        `IDEMPOTENCY_KEY = "${idempotencyKey}"`,
        '',
        'rule factory_readonly_stage:',
        '    output:',
        `        ".phytory/runtime/runs/{run_id}/factory_${safeSlug}_summary.json"`,
        '    shell:',
        '        """',
        '        mkdir -p $(dirname {output})',
        '        printf \'{"factory":"%s","idempotency_key":"%s","stage":"readonly_or_draft_branch"}\\n\' "${FACTORY_SLUG}" "${IDEMPOTENCY_KEY}" > {output}',
        '        """',
      ].join('\n') + '\n',
    },
    nextflow: {
      filename: `main.factory-${safeSlug}.nf`,
      language: 'groovy',
      content: [
        `// Phytory Factory Declarative Bridge (Nextflow) — ${bp.title}`,
        `// Idempotency Key: ${idempotencyKey}`,
        '// Declarative template only; human Brake 3 sign-off required before merging results.',
        'nextflow.enable.dsl = 2',
        '',
        `params.factory_slug = "${safeSlug}"`,
        `params.idempotency_key = "${idempotencyKey}"`,
        'params.outdir = ".phytory/runtime/runs/nextflow"',
        '',
        'process RUN_SANDBOX_STEP {',
        '  publishDir "${params.outdir}", mode: "copy"',
        '  output:',
        '    path "summary.json"',
        '  script:',
        '    """',
        '    printf \'{"factory":"${params.factory_slug}","idempotency_key":"${params.idempotency_key}","brake3_required":true}\\n\' > summary.json',
        '    """',
        '}',
        '',
        'workflow {',
        '  RUN_SANDBOX_STEP()',
        '}',
      ].join('\n') + '\n',
    },
    slurm: {
      filename: `factory-${safeSlug}.sbatch`,
      language: 'bash',
      content: [
        '#!/usr/bin/env bash',
        `#SBATCH --job-name=phytory-${safeSlug}`,
        '#SBATCH --partition=${SLURM_PARTITION:-cpu-normal}',
        '#SBATCH --output=.phytory/runtime/runs/slurm-%j.out',
        'set -euo pipefail',
        '',
        `# Phytory Factory Declarative Bridge (HPC Slurm) — ${bp.title}`,
        `# Idempotency Key: ${idempotencyKey}`,
        '# Submitted explicitly via user cluster tooling; Phytory host does not schedule Slurm jobs.',
        `export PHYTORY_FACTORY_SLUG="${safeSlug}"`,
        `export PHYTORY_IDEMPOTENCY_KEY="${idempotencyKey}"`,
        'echo "Running stateless sandbox job for ${PHYTORY_FACTORY_SLUG} (${PHYTORY_IDEMPOTENCY_KEY})"',
      ].join('\n') + '\n',
    },
    'github-actions': {
      filename: `phytory-factory-${safeSlug}.workflow.yml`,
      language: 'yaml',
      content: [
        `# Phytory Factory Declarative Bridge (GitHub Actions) — ${bp.title}`,
        `# Idempotency Key: ${idempotencyKey}`,
        `name: Phytory Factory (${safeSlug})`,
        'on:',
        '  workflow_dispatch:',
        '    inputs:',
        '      idempotency_key:',
        '        description: "防重入幂等键"',
        '        required: true',
        `        default: "${idempotencyKey}"`,
        'concurrency:',
        `  group: phytory-factory-${safeSlug}-\${{ inputs.idempotency_key }}`,
        '  cancel-in-progress: false',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  stateless-draft-run:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - uses: actions/checkout@v4',
        '      - name: Run Brake 1 deterministic checks (Start slow readonly/draft)',
        '        run: echo "Idempotency key: ${{ inputs.idempotency_key }} — Brake 3 human review required for base branch merge"',
      ].join('\n') + '\n',
    },
  };

  const spec = templates[executorKind];
  const wizardPreset = buildExternalExecutorWizardPreset(executorKind, {
    factorySlug: safeSlug,
    idempotencyKey,
  });

  return {
    executorKind,
    declarativeOnly: true,
    hostActsAsClusterScheduler: false,
    filename: spec.filename,
    language: spec.language,
    content: spec.content,
    idempotencyKey,
    wizardPreset,
  };
}

/**
 * Validate a declarative domain-pack Factory Blueprint template from `manifest.json`.
 * Enforces zero silent auto-activation, Three Brakes & retry cap <= 2, and `user-only` skill redline.
 */
export function validateDomainPackFactoryTemplate(template, packId) {
  if (!isPlainObject(template)) {
    return { ok: false, code: 'INVALID_TEMPLATE', error: '领域包工厂模板必须是对象' };
  }
  if (typeof packId !== 'string' || !packId.trim()) {
    return { ok: false, code: 'INVALID_PACK_ID', error: '缺少领域包标识 packId' };
  }
  if (typeof template.id !== 'string' || !SLUG_RE.test(template.id.trim())) {
    return { ok: false, code: 'INVALID_TEMPLATE_ID', error: `工厂模板 id 不合法：${String(template.id)}` };
  }
  if (typeof template.title !== 'string' || !template.title.trim()) {
    return { ok: false, code: 'INVALID_TEMPLATE_TITLE', error: '工厂模板缺少标题 title' };
  }
  if (
    template.autoActivate === true
    || template.auto_activate === true
    || template.status === 'active'
    || template.status === 'validated'
    || (typeof template.activation_stage === 'string' && template.activation_stage !== 'draft')
    || (typeof template.activationStage === 'string' && template.activationStage !== 'draft')
  ) {
    return {
      ok: false,
      code: 'AUTO_ACTIVATE_FORBIDDEN',
      error: `领域包 ${packId} 的工厂模板「${template.id}」禁止声明自动激活或预跳过 draft，实例化产物必须保持 draft 状态等待人类补全与确认。`,
    };
  }
  if (template.skipBrakes === true || template.directWrite === true) {
    return {
      ok: false,
      code: 'BRAKELESS_WRITE_FORBIDDEN',
      error: `领域包 ${packId} 的工厂模板「${template.id}」严禁绕过三道刹车直接写盘。`,
    };
  }
  const retryRaw = template.retry_limit ?? template.retryLimit;
  if (retryRaw !== undefined) {
    const num = Number(retryRaw);
    if (!Number.isInteger(num) || num < 1 || num > DEFAULT_FACTORY_MAX_RETRY_ROUNDS) {
      return {
        ok: false,
        code: 'INVALID_RETRY_LIMIT',
        error: `领域包 ${packId} 的工厂模板「${template.id}」重试上限必须 ≤ ${DEFAULT_FACTORY_MAX_RETRY_ROUNDS}`,
      };
    }
  }
  const rawSkills = [
    ...(Array.isArray(template.target_skills) ? template.target_skills : []),
    ...(Array.isArray(template.targetSkills) ? template.targetSkills : []),
    ...(Array.isArray(template.pipeline_skills) ? template.pipeline_skills : []),
  ]
    .map((s) => String(s ?? '').trim().replace(/^\/+/, ''))
    .filter(Boolean);
  for (const skillName of rawSkills) {
    const check = assertSkillInvocationAllowed({
      targetSkill: skillName,
      callerSkill: 'software-factory',
      invokedBy: 'factory-template',
    });
    if (!check.allowed) {
      const meta = getPhytorySkillMetadata(skillName);
      return {
        ok: false,
        code: 'USER_ONLY_SKILL_FORBIDDEN',
        blockedSkill: skillName,
        error: `领域包 ${packId} 的工厂模板「${template.id}」包含仅人工触发科研技能 /${skillName}（${meta?.titleZh ?? skillName}），严禁绕过人工触发红线。`,
      };
    }
  }
  return { ok: true };
}

/**
 * Instantiate a validated domain-pack Factory Blueprint template.
 * Always forces `status: 'draft'` and `activation_stage: 'draft'`, and preserves `extensions.<packId>` losslessly.
 */
export function instantiateDomainPackFactoryTemplate(template, packId, overrides = {}) {
  const validation = validateDomainPackFactoryTemplate(template, packId);
  if (!validation.ok) {
    const err = new Error(validation.error);
    err.code = validation.code;
    throw err;
  }

  const baseExtensions = isPlainObject(template.extensions) ? structuredClone(template.extensions) : {};
  if (isPlainObject(template.packConfig) && baseExtensions[packId] === undefined) {
    baseExtensions[packId] = structuredClone(template.packConfig);
  }
  if (isPlainObject(overrides.extensions)) {
    for (const [k, v] of Object.entries(overrides.extensions)) {
      baseExtensions[k] = structuredClone(v);
    }
  }

  const merged = {
    ...template,
    ...overrides,
    slug: typeof overrides.slug === 'string' && SLUG_RE.test(overrides.slug.trim())
      ? overrides.slug.trim()
      : `${packId}-${template.id}`.slice(0, 63),
    source_pack_id: packId,
    status: 'draft',
    activation_stage: 'draft',
    extensions: baseExtensions,
  };

  return normalizeFactoryBlueprint(merged, { forceDraft: true });
}
