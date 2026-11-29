/**
 * Protocol contract for `/loop-me` Periodic Loops, lightweight read-only host scheduler,
 * activation boundary confirmation, missed-schedule single-digest rule, and domain-pack
 * read-only loop template validation (Spec #33, Ticket #50, ADR-0006).
 *
 * Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002)
 * and excluded from the blocking work-item DAG (ADR-0001).
 */
import { assertSkillInvocationAllowed, getPhytorySkillMetadata } from './phytory-skills-catalog.mjs';
import { SLUG_RE, slugifyWorkItemTitle } from './phytory-work-contract.mjs';
import {
  DEFAULT_BACKGROUND_CONCURRENCY_LIMIT,
  DEFAULT_CIRCUIT_BREAKER_FAILURES,
} from './phytory-bg-guard-contract.mjs';

export const PHYTORY_LOOPS_API_BASE = '/thoughtdag/api/phytory-loops';
export const LOOP_ARTIFACTS_DIR = '.phytory/artifacts/loops';
export const LOOP_CONTEXT_WIKI_PATH = '.phytory/wiki/loop-context.md';
export const LOOP_LOCKS_DIR = '.phytory/runtime/locks';
export const LOOP_NODE_PREFIX = 'periodic-loop:';

export const LOOP_STATUSES = Object.freeze(['draft', 'active', 'paused']);
export const LOOP_TRIGGER_TYPES = Object.freeze(['event', 'schedule', 'manual']);
export const LOOP_CHECKPOINT_POLICIES = Object.freeze([
  'push-right-brief',
  'on-anomaly-only',
  'always-brief',
]);
export const DEFAULT_EVENT_DEBOUNCE_MS = 1500;
export const DEFAULT_MAX_RUNS_PER_HOUR = 6;
export const DEFAULT_SCHEDULE_INTERVAL_MINUTES = 60;

const WRITE_OR_BATCH_PATTERNS = [
  { re: /(?:修改|改写|写入|覆盖|删除)(?:源码|代码|脚本|数据|数据表|科学数据|工作项)/, reason: '包含改写源码、科学数据或工作项状态的意图' },
  { re: /(?:自动|无人值守).{0,8}(?:提交|推送|合并|建单|改状态|批跑|批量)/, reason: '包含无人值守写态操作或批量运行意图' },
  { re: /(?:批量重跑|批量分析|全量重跑|批量处理|batch\s*(?:run|pipeline|job)|write\s+code|mutate\s+data|git\s+push|git\s+commit)/i, reason: '属于写态改动或批量运行流水线' },
  { re: /(?:slurm|snakemake|nextflow|github\s+actions|docker\s+run)/i, reason: '涉及外部集群或批量管线执行器' },
];

const READONLY_NEGATION_RE = /(?:不改写|不修改|严禁(?:静默)?(?:修改|改写|写入|覆盖|删除)|禁止(?:静默)?(?:修改|改写|写入|覆盖|删除)|仅只读|只读巡检|零写盘|不写文件)/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function phytoryLoopsBasePath(mountPrefix = '/thoughtdag') {
  const base = typeof mountPrefix === 'string' && mountPrefix.startsWith('/') && mountPrefix.length > 1
    ? mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag';
  return `${base}/api/phytory-loops`;
}

export function periodicLoopNodeId(workspaceId, slug) {
  return `${LOOP_NODE_PREFIX}${String(workspaceId ?? '').trim()}:${String(slug ?? '').trim()}`;
}

export function isPeriodicLoopNodeId(nodeId) {
  return typeof nodeId === 'string' && nodeId.startsWith(LOOP_NODE_PREFIX);
}

export function loopLockFileName(loopId) {
  const clean = String(loopId ?? 'loop')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'loop';
  return clean.startsWith('loop-') ? `${clean}.lock` : `loop-${clean}.lock`;
}

export function loopLockRelativePath(loopId) {
  return `${LOOP_LOCKS_DIR}/${loopLockFileName(loopId)}`;
}

/**
 * Detect whether a loop definition involves write-state mutations or unattended batch runs.
 * Per ADR-0006, such workflows are blocked from the lightweight read-only host scheduler
 * and guided to promote into `/software-factory` (Factory Blueprint).
 */
export function detectWriteOrBatchIntent(input = {}) {
  const reasons = [];

  if (input.writesCode === true || input.writes_code === true) {
    reasons.push('声明了写代码或修改源码动作');
  }
  if (input.writesData === true || input.writes_data === true) {
    reasons.push('声明了修改或写入科学数据动作');
  }
  if (input.mutatesWorkItems === true || input.mutates_work_items === true) {
    reasons.push('声明了自动修改工作项状态动作');
  }
  if (input.mutatesFiles === true || input.mutates_files === true) {
    reasons.push('声明了写文件动作');
  }
  if (input.batchRun === true || input.batch_run === true || input.batch === true) {
    reasons.push('声明了无人值守批量运行任务');
  }
  if (input.readOnly === false || input.read_only === false) {
    reasons.push('循环被显式标记为非只读模式');
  }

  const textSegments = [
    typeof input.title === 'string' ? input.title : '',
    typeof input.description === 'string' ? input.description : '',
    typeof input.prompt === 'string' ? input.prompt : '',
    ...(Array.isArray(input.preSteps) ? input.preSteps : []),
    ...(Array.isArray(input.pre_steps) ? input.pre_steps : []),
  ]
    .map((s) => String(s ?? '').trim())
    .filter(Boolean);

  for (const segment of textSegments) {
    for (const line of segment.split(/\r?\n/)) {
      const cleanLine = line.trim();
      if (!cleanLine || READONLY_NEGATION_RE.test(cleanLine)) continue;
      for (const rule of WRITE_OR_BATCH_PATTERNS) {
        if (rule.re.test(cleanLine) && !reasons.includes(rule.reason)) {
          reasons.push(rule.reason);
        }
      }
    }
  }

  const requiresFactoryPromotion = reasons.length > 0;
  return {
    requiresFactoryPromotion,
    reasons,
    targetSkill: requiresFactoryPromotion ? 'software-factory' : null,
    guidance: requiresFactoryPromotion
      ? '该流程涉及写态改动或批量运行，已阻断轻量只读直跑；请升格为自动化工厂蓝图（/software-factory），经五问校验与三道刹车受控运行。'
      : null,
  };
}

/**
 * Enforce both the read-only boundary and the `user-only` skill redline for background loops.
 */
export function assertLoopReadonlyBoundary(input = {}) {
  const writeCheck = detectWriteOrBatchIntent(input);
  if (writeCheck.requiresFactoryPromotion) {
    return {
      allowed: false,
      code: 'WRITE_OR_BATCH_REQUIRES_FACTORY',
      message: writeCheck.guidance,
      reasons: writeCheck.reasons,
      routeSuggestion: {
        targetSkill: 'software-factory',
        reason: writeCheck.reasons.join('；'),
      },
    };
  }

  const rawSkills = [
    ...(Array.isArray(input.targetSkills) ? input.targetSkills : []),
    ...(Array.isArray(input.target_skills) ? input.target_skills : []),
    ...(typeof input.targetSkill === 'string' ? [input.targetSkill] : []),
    ...(typeof input.target_skill === 'string' ? [input.target_skill] : []),
  ]
    .map((s) => String(s ?? '').trim().replace(/^\/+/, ''))
    .filter(Boolean);

  for (const skillName of rawSkills) {
    const check = assertSkillInvocationAllowed({
      targetSkill: skillName,
      callerSkill: 'loop-me',
      invokedBy: 'background-loop',
    });
    if (!check.allowed) {
      const meta = getPhytorySkillMetadata(skillName);
      return {
        allowed: false,
        code: 'USER_ONLY_SKILL_FORBIDDEN',
        blockedSkill: skillName,
        message: `/${skillName}（${meta?.titleZh ?? skillName}）属于仅人工触发技能，后台周期循环严禁静默调用；如需执行，请在决策简报中保留快捷入口由你点击启动。`,
        routeSuggestion: {
          targetSkill: skillName,
          reason: '需由人类显式点击触发，禁止后台循环绕过',
        },
      };
    }
  }

  return {
    allowed: true,
    code: 'READONLY_ALLOWED',
    message: '符合只读周期循环边界。',
    routeSuggestion: null,
  };
}

/**
 * Normalize a loop specification for `.phytory/artifacts/loops/<slug>.md`,
 * enforcing `status: 'draft'` by default and preserving unknown fields & `extensions.<packId>`.
 */
export function normalizeLoopSpec(input = {}, { forceDraft = false } = {}) {
  const rawTitle = typeof input.title === 'string' && input.title.trim()
    ? input.title.trim()
    : '未命名周期循环';
  const rawSlug = typeof input.slug === 'string' && SLUG_RE.test(input.slug.trim())
    ? input.slug.trim()
    : slugifyWorkItemTitle(rawTitle, 'periodic-loop');
  const id = typeof input.id === 'string' && input.id.trim()
    ? input.id.trim()
    : `loop-${rawSlug}`;

  const rawTrigger = typeof input.trigger_type === 'string'
    ? input.trigger_type.trim()
    : (typeof input.triggerType === 'string' ? input.triggerType.trim() : '');
  const trigger_type = LOOP_TRIGGER_TYPES.includes(rawTrigger)
    ? rawTrigger
    : (input.event_source || input.eventSource ? 'event' : 'schedule');

  const rawCheckpoint = typeof input.checkpoint_policy === 'string'
    ? input.checkpoint_policy.trim()
    : (typeof input.checkpointPolicy === 'string' ? input.checkpointPolicy.trim() : '');
  const checkpoint_policy = LOOP_CHECKPOINT_POLICIES.includes(rawCheckpoint)
    ? rawCheckpoint
    : 'push-right-brief';

  const rawStatus = typeof input.status === 'string' ? input.status.trim() : 'draft';
  const status = forceDraft
    ? 'draft'
    : (LOOP_STATUSES.includes(rawStatus) ? rawStatus : 'draft');

  const preStepsSource = Array.isArray(input.pre_steps)
    ? input.pre_steps
    : (Array.isArray(input.preSteps) ? input.preSteps : []);
  const pre_steps = preStepsSource
    .map((s) => String(s ?? '').trim())
    .filter(Boolean)
    .slice(0, 12);

  const targetSkillsSource = Array.isArray(input.target_skills)
    ? input.target_skills
    : (Array.isArray(input.targetSkills) ? input.targetSkills : []);
  const target_skills = [...new Set(
    targetSkillsSource
      .map((s) => String(s ?? '').trim().replace(/^\/+/, ''))
      .filter(Boolean),
  )];

  const intervalMinutesRaw = Number(input.interval_minutes ?? input.intervalMinutes);
  const interval_minutes = Number.isFinite(intervalMinutesRaw) && intervalMinutesRaw >= 1
    ? Math.round(intervalMinutesRaw)
    : (trigger_type === 'schedule' ? DEFAULT_SCHEDULE_INTERVAL_MINUTES : null);

  const debounceRaw = Number(input.debounce_ms ?? input.debounceMs);
  const debounce_ms = Number.isFinite(debounceRaw) && debounceRaw >= 0
    ? Math.round(debounceRaw)
    : DEFAULT_EVENT_DEBOUNCE_MS;

  const maxPerHourRaw = Number(input.max_runs_per_hour ?? input.maxRunsPerHour);
  const max_runs_per_hour = Number.isFinite(maxPerHourRaw) && maxPerHourRaw >= 1
    ? Math.min(60, Math.round(maxPerHourRaw))
    : DEFAULT_MAX_RUNS_PER_HOUR;

  const event_source = typeof (input.event_source ?? input.eventSource) === 'string'
    && String(input.event_source ?? input.eventSource).trim()
    ? String(input.event_source ?? input.eventSource).trim()
    : null;

  const schedule_expr = typeof (input.schedule_expr ?? input.scheduleExpr) === 'string'
    && String(input.schedule_expr ?? input.scheduleExpr).trim()
    ? String(input.schedule_expr ?? input.scheduleExpr).trim()
    : (trigger_type === 'schedule' ? `every ${interval_minutes}m` : null);

  const linked_factory_id = typeof (input.linked_factory_id ?? input.linkedFactoryId) === 'string'
    && String(input.linked_factory_id ?? input.linkedFactoryId).trim()
    ? String(input.linked_factory_id ?? input.linkedFactoryId).trim()
    : null;

  const source_pack_id = typeof (input.source_pack_id ?? input.sourcePackId) === 'string'
    && String(input.source_pack_id ?? input.sourcePackId).trim()
    ? String(input.source_pack_id ?? input.sourcePackId).trim()
    : null;

  const check_kind = typeof (input.check_kind ?? input.checkKind) === 'string'
    && String(input.check_kind ?? input.checkKind).trim()
    ? String(input.check_kind ?? input.checkKind).trim()
    : 'wiki-lint';

  const nowIso = new Date().toISOString();

  // Preserve unknown frontmatter fields and `extensions` losslessly.
  const passthrough = {};
  const knownKeys = new Set([
    'id', 'slug', 'title', 'description', 'trigger_type', 'triggerType',
    'event_source', 'eventSource', 'schedule_expr', 'scheduleExpr',
    'interval_minutes', 'intervalMinutes', 'debounce_ms', 'debounceMs',
    'max_runs_per_hour', 'maxRunsPerHour', 'checkpoint_policy', 'checkpointPolicy',
    'status', 'read_only', 'readOnly', 'linked_factory_id', 'linkedFactoryId',
    'pre_steps', 'preSteps', 'target_skills', 'targetSkills', 'check_kind', 'checkKind',
    'source_pack_id', 'sourcePackId', 'extensions', 'created_at', 'updated_at',
    'autoActivate', 'auto_activate',
  ]);
  if (isPlainObject(input)) {
    for (const [key, val] of Object.entries(input)) {
      if (!knownKeys.has(key) && val !== undefined) {
        passthrough[key] = val;
      }
    }
  }

  return {
    ...passthrough,
    id,
    slug: rawSlug,
    title: rawTitle,
    trigger_type,
    ...(event_source ? { event_source } : {}),
    ...(schedule_expr ? { schedule_expr } : {}),
    ...(interval_minutes !== null ? { interval_minutes } : {}),
    debounce_ms,
    max_runs_per_hour,
    checkpoint_policy,
    status,
    read_only: true,
    check_kind,
    pre_steps: pre_steps.length > 0 ? pre_steps : ['读取工作区相关只读上下文', '汇总待决结论与关键差异'],
    ...(target_skills.length > 0 ? { target_skills } : {}),
    ...(linked_factory_id ? { linked_factory_id } : {}),
    ...(source_pack_id ? { source_pack_id } : {}),
    ...(isPlainObject(input.extensions) ? { extensions: structuredClone(input.extensions) } : {}),
    created_at: typeof input.created_at === 'string' && input.created_at.trim() ? input.created_at.trim() : nowIso,
    updated_at: typeof input.updated_at === 'string' && input.updated_at.trim() ? input.updated_at.trim() : nowIso,
  };
}

export function validateLoopFrontmatter(fm) {
  if (!isPlainObject(fm)) {
    return { ok: false, error: '周期循环 Frontmatter 必须是对象' };
  }
  if (typeof fm.id !== 'string' || !fm.id.trim()) {
    return { ok: false, error: '周期循环缺少 id' };
  }
  if (typeof fm.slug !== 'string' || !SLUG_RE.test(fm.slug.trim())) {
    return { ok: false, error: `周期循环 slug 不合法：${String(fm.slug)}` };
  }
  if (typeof fm.title !== 'string' || !fm.title.trim()) {
    return { ok: false, error: '周期循环缺少标题 title' };
  }
  if (!LOOP_TRIGGER_TYPES.includes(fm.trigger_type)) {
    return { ok: false, error: `不支持的触发类型 trigger_type：${String(fm.trigger_type)}` };
  }
  if (!LOOP_CHECKPOINT_POLICIES.includes(fm.checkpoint_policy)) {
    return { ok: false, error: `不支持的检查点策略 checkpoint_policy：${String(fm.checkpoint_policy)}` };
  }
  if (!LOOP_STATUSES.includes(fm.status)) {
    return { ok: false, error: `不支持的状态 status：${String(fm.status)}` };
  }
  if (fm.read_only === false) {
    return { ok: false, error: '轻量周期循环只允许只读模式（read_only: true）' };
  }
  return { ok: true };
}

/**
 * Build explicit Boundary Confirmation details before transitioning a loop to `active`.
 */
export function buildActivationBoundarySummary(loop) {
  const triggerDesc = loop.trigger_type === 'event'
    ? `事件优先触发（监听 ${loop.event_source || '工作区只读变更事件'}，防抖窗口 ${loop.debounce_ms ?? DEFAULT_EVENT_DEBOUNCE_MS}ms）`
    : loop.trigger_type === 'schedule'
      ? `应用运行期定时触发（${loop.schedule_expr || `每 ${loop.interval_minutes ?? DEFAULT_SCHEDULE_INTERVAL_MINUTES} 分钟`}；应用关闭期间错过的周期仅在重启后合并提示一次，不雪崩补发）`
      : '仅人工手动触发';

  return {
    loopId: loop.id,
    slug: loop.slug,
    title: loop.title,
    triggerSummary: triggerDesc,
    permissionScope: '一次性 Fresh 只读受限会话，仅产出决策简报（Decision Brief），禁止静默修改源码、科学数据或工作项状态。',
    frequencyCap: `每小时最多 ${loop.max_runs_per_hour ?? DEFAULT_MAX_RUNS_PER_HOUR} 次；与全部后台循环/工厂共享并发上限 ≤ ${DEFAULT_BACKGROUND_CONCURRENCY_LIMIT}。`,
    circuitBreakerPolicy: `单循环连续失败 ${DEFAULT_CIRCUIT_BREAKER_FAILURES} 次或超时/超预算自动熔断切回 paused，并在左下角弹出异常决策简报。`,
    lockPath: loopLockRelativePath(loop.id),
    items: [
      `触发条件：${triggerDesc}`,
      '权限边界：仅以一次性 Fresh 只读会话运行，只推送决策简报，严禁静默改源码、改科学数据或改工作项状态。',
      `频次与并发上限：每小时最多 ${loop.max_runs_per_hour ?? DEFAULT_MAX_RUNS_PER_HOUR} 次；全局后台共享并发 ≤ ${DEFAULT_BACKGROUND_CONCURRENCY_LIMIT}，防重入锁 ${loopLockRelativePath(loop.id)}。`,
      `异常熔断与急停：连续失败 ${DEFAULT_CIRCUIT_BREAKER_FAILURES} 次自动切回 paused；随时可点顶栏「暂停全部后台循环/工厂」全局急停。`,
    ],
  };
}

/**
 * Compute missed scheduled cycles while the app was closed.
 * Guarantees at most ONE consolidated digest prompt per loop (never avalanche-fires).
 */
export function computeMissedScheduleDigest(loop, { nowMs = Date.now(), appClosedAtMs = null } = {}) {
  if (!loop || loop.status !== 'active' || loop.trigger_type !== 'schedule') {
    return null;
  }
  const intervalMinutes = Number(loop.interval_minutes);
  if (!Number.isFinite(intervalMinutes) || intervalMinutes < 1) {
    return null;
  }
  const intervalMs = intervalMinutes * 60_000;
  const lastRunMs = typeof loop.lastRunAt === 'string' && loop.lastRunAt.trim()
    ? Date.parse(loop.lastRunAt)
    : NaN;
  const baselineMs = Number.isFinite(lastRunMs)
    ? lastRunMs
    : (Number.isFinite(appClosedAtMs) ? appClosedAtMs : NaN);

  if (!Number.isFinite(baselineMs) || nowMs <= baselineMs) {
    return null;
  }

  const elapsedMs = nowMs - baselineMs;
  const missedCount = Math.floor(elapsedMs / intervalMs) - (Number.isFinite(lastRunMs) ? 0 : 0);
  // Require at least 1 full missed cycle beyond the baseline.
  const effectiveMissed = Number.isFinite(appClosedAtMs) && Number.isFinite(lastRunMs)
    ? Math.floor((nowMs - Math.max(lastRunMs, appClosedAtMs)) / intervalMs)
    : missedCount;

  if (effectiveMissed < 1) {
    return null;
  }

  const sinceIso = new Date(Number.isFinite(appClosedAtMs) ? appClosedAtMs : baselineMs).toISOString();
  const detectedIso = new Date(nowMs).toISOString();

  return {
    loopId: loop.id,
    slug: loop.slug,
    missedCount: effectiveMissed,
    singleDigest: true,
    autoCatchUpCount: 0,
    sinceAt: sinceIso,
    detectedAt: detectedIso,
    summary: `应用关闭期间「${loop.title}」共错过 ${effectiveMissed} 个预定周期，已合并为单次提示（不自动雪崩补发）。是否现在补跑 1 次只读巡检？`,
  };
}

/**
 * Validate a declarative domain-pack read-only loop template from `manifest.json`.
 * Enforces zero silent auto-activation, read-only boundary, and `user-only` skill redline.
 */
export function validateDomainPackLoopTemplate(template, packId) {
  if (!isPlainObject(template)) {
    return { ok: false, code: 'INVALID_TEMPLATE', error: '领域包循环模板必须是对象' };
  }
  if (typeof packId !== 'string' || !packId.trim()) {
    return { ok: false, code: 'INVALID_PACK_ID', error: '缺少领域包标识 packId' };
  }
  if (typeof template.id !== 'string' || !SLUG_RE.test(template.id.trim())) {
    return { ok: false, code: 'INVALID_TEMPLATE_ID', error: `循环模板 id 不合法：${String(template.id)}` };
  }
  if (typeof template.title !== 'string' || !template.title.trim()) {
    return { ok: false, code: 'INVALID_TEMPLATE_TITLE', error: '循环模板缺少标题 title' };
  }
  if (
    template.autoActivate === true
    || template.auto_activate === true
    || template.status === 'active'
  ) {
    return {
      ok: false,
      code: 'AUTO_ACTIVATE_FORBIDDEN',
      error: `领域包 ${packId} 的循环模板「${template.id}」禁止声明自动激活，实例化产物必须保持 draft 状态等待人类确认。`,
    };
  }
  const boundary = assertLoopReadonlyBoundary(template);
  if (!boundary.allowed) {
    return {
      ok: false,
      code: boundary.code,
      error: boundary.message,
    };
  }
  return { ok: true };
}

/**
 * Instantiate a validated domain-pack read-only loop template.
 * Always forces `status: 'draft'`, `read_only: true`, and preserves `extensions.<packId>` losslessly.
 */
export function instantiateDomainPackLoopTemplate(template, packId, overrides = {}) {
  const validation = validateDomainPackLoopTemplate(template, packId);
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
    read_only: true,
    extensions: baseExtensions,
  };

  return normalizeLoopSpec(merged, { forceDraft: true });
}
