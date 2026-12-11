/**
 * Pure protocol contract for Brake 2 fresh independent dual-axis `/code-review`
 * (Standards axis & Spec axis strictly separate, never merged or reordered),
 * optional read-only `/paper-review` overlay/switch (`user-only` explicit opt-in),
 * 2-round single-Fresh repair fuse, `delivery-brief/1` Show-Me contract & Markdown
 * serialization/parsing, and Brake 3 human sign-off rules (Spec #33, Ticket #42, ADR-0004).
 *
 * Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import { parseMarkdownFrontmatter, serializeMarkdownFrontmatter } from './frontmatter.mjs';
import { slugifyWorkItemTitle } from './phytory-work-contract.mjs';

export const REVIEW_DELIVERY_API_BASE = '/thoughtdag/api/phytory/review-delivery';
export const DELIVERY_BRIEF_SCHEMA_VERSION = 'delivery-brief/1';
export const DELIVERY_BRIEF_TOOL_NAME = 'emit_delivery_brief';
export const BRAKE2_MAX_REPAIR_ROUNDS = 2;

export const DELIVERY_SUMMARY_VIEW_KINDS = Object.freeze([
  'file_tree',
  'call_tree',
  'component_tree',
  'mermaid',
  'diff',
  'pseudocode',
]);

export const DELIVERY_DOOR_TYPES = Object.freeze(['one-way', 'two-way']);
export const DELIVERY_EVIDENCE_GRADES = Object.freeze(['S', 'A']);
export const DELIVERY_POINTER_KINDS = Object.freeze([
  'evidence_record',
  'analysis_chart',
  'workspace_file',
  'external_url',
]);
export const DELIVERY_DOMAIN_MODES = Object.freeze(['engineering', 'research', 'hybrid']);
export const PAPER_REVIEW_MODES = Object.freeze(['off', 'overlay', 'switch']);
export const BRAKE3_SIGNOFF_ACTIONS = Object.freeze([
  'keep_branch_copy_pr',
  'merge_to_base',
  'signoff_non_git',
]);
export const DUAL_AXIS_COLUMN_ORDER = Object.freeze(['standards', 'spec']);
export const BRAKE2_FINDING_SEVERITIES = Object.freeze(['blocking', 'warning', 'note']);
export const BRAKE_OUTCOMES = Object.freeze(['pass', 'fail', 'not_run']);

const SUMMARY_VIEW_LABELS = Object.freeze({
  file_tree: '文件树（File Tree）',
  call_tree: '调用树（Call Tree）',
  component_tree: '组件树（Component Tree）',
  mermaid: 'Mermaid 流程图',
  diff: '核心差异（Diff）',
  pseudocode: '关键伪代码（Pseudocode）',
});

const SUMMARY_VIEW_SET = new Set(DELIVERY_SUMMARY_VIEW_KINDS);
const DOOR_TYPE_SET = new Set(DELIVERY_DOOR_TYPES);
const POINTER_KIND_SET = new Set(DELIVERY_POINTER_KINDS);
const DOMAIN_MODE_SET = new Set(DELIVERY_DOMAIN_MODES);
const PAPER_REVIEW_MODE_SET = new Set(PAPER_REVIEW_MODES);
const FINDING_SEVERITY_SET = new Set(BRAKE2_FINDING_SEVERITIES);
const BRAKE_STATUS_SET = new Set(BRAKE_OUTCOMES);

const MAX_DELIVERY_PATH_LEN = 1024;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

const DELIVERY_BRIEF_ROOT_KEYS = new Set([
  'schema_version',
  'slug',
  'title',
  'target_kind',
  'target_id',
  'domain_mode',
  'summary',
  'evidence',
  'merge_danger',
  'brake_status',
  'git_delivery',
]);
const DELIVERY_SUMMARY_KEYS = new Set(['view_kind', 'headline', 'content', 'key_points']);
const DELIVERY_EVIDENCE_KEYS = new Set(['grade_s', 'grade_a', 'research_comparison', 'pointers']);
const DELIVERY_EVIDENCE_ITEM_KEYS = new Set([
  'id',
  'label',
  'detail',
  'workspace_path',
  'before_path',
  'after_path',
  'command',
]);
const DELIVERY_POINTER_KEYS = new Set(['kind', 'id', 'label', 'ref', 'read_only', 'frozen', 'sha256']);
const DELIVERY_RESEARCH_COMPARISON_KEYS = new Set(['metric_changes', 'chart_before_after']);
const DELIVERY_METRIC_CHANGE_KEYS = new Set(['metric', 'before', 'after', 'delta']);
const DELIVERY_CHART_DIFF_KEYS = new Set(['label', 'before_ref', 'after_ref']);
const DELIVERY_MERGE_DANGER_KEYS = new Set(['door_type', 'rationale', 'rollback_plan', 'blast_radius']);
const DELIVERY_BLAST_RADIUS_KEYS = new Set([
  'scope',
  'engineering_consumers',
  'downstream_claims',
  'downstream_charts',
  'analysis_scripts',
  'summary',
]);
const DELIVERY_BRAKE_STATUS_KEYS = new Set(['brake1', 'brake2', 'brake2_rounds', 'paper_review_mode']);
const DELIVERY_GIT_DELIVERY_KEYS = new Set([
  'is_git_repo',
  'base_branch',
  'integration_branch',
  'slice_branch',
  'head_sha',
  'base_branch_untouched',
]);

const PAYLOAD_FENCE_START = '<!-- phytory:delivery-brief/1:start -->';
const PAYLOAD_FENCE_END = '<!-- phytory:delivery-brief/1:end -->';

function isRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasUnsafePrototypeKeys(root, { maxDepth = 12, maxNodes = 20_000 } = {}) {
  const stack = [{ value: root, depth: 0 }];
  let visited = 0;
  while (stack.length > 0) {
    const { value, depth } = stack.pop();
    visited += 1;
    if (visited > maxNodes || depth > maxDepth) return true;
    if (typeof value === 'function' || typeof value === 'symbol') return true;
    if (value && typeof value === 'object') {
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i += 1) {
          stack.push({ value: value[i], depth: depth + 1 });
        }
      } else {
        if (!isRecord(value)) return true;
        for (const key of Object.getOwnPropertyNames(value)) {
          if (FORBIDDEN_PROTO_KEYS.has(key)) return true;
          stack.push({ value: value[key], depth: depth + 1 });
        }
      }
    }
  }
  return false;
}

function assertAllowedKeys(obj, allowed, pathPrefix) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new Error(`${pathPrefix ? `${pathPrefix}.` : ''}${key} 是未声明的字段`);
    }
  }
}

function asNonEmptyString(value) {
  if (typeof value !== 'string') return null;
  if (value.includes('\0')) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asOptionalNullableString(value, fieldName) {
  if (value === undefined || value === null) return null;
  const text = asNonEmptyString(value);
  if (!text) {
    throw new Error(`${fieldName} 必须为非空字符串或 null`);
  }
  return text;
}

function asSafeRelativePath(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_DELIVERY_PATH_LEN) return null;
  if (
    trimmed.includes('\0')
    || trimmed.includes('\\')
    || /^[A-Za-z]:/.test(trimmed)
    || trimmed.startsWith('/')
    || CONTROL_CHAR_RE.test(trimmed)
  ) {
    return null;
  }
  const parts = trimmed.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null;
  return trimmed;
}

function normalizeStringList(raw, fieldName) {
  if (!Array.isArray(raw)) {
    throw new Error(`${fieldName} 必须是字符串数组`);
  }
  return raw.map((item, idx) => {
    const text = asNonEmptyString(item);
    if (!text) throw new Error(`${fieldName}[${idx}] 必须是非空字符串`);
    return text;
  });
}

function validateAxisColumn(raw, expectedAxis) {
  if (!isRecord(raw)) {
    return { ok: false, error: `${expectedAxis} 轴复核结果必须是对象` };
  }
  if (raw.axis !== expectedAxis) {
    return { ok: false, error: `复核轴标识不匹配：期望 ${expectedAxis}，实际 ${String(raw.axis)}` };
  }
  if (raw.freshContext !== true || raw.inheritedImplementationContext === true) {
    return {
      ok: false,
      error: `${expectedAxis} 轴必须由不继承实现上下文的冷眼子代理独立运行`,
    };
  }
  if (raw.status !== 'pass' && raw.status !== 'fail') {
    return { ok: false, error: `${expectedAxis} 轴状态非法：仅允许 pass 或 fail` };
  }
  const summary = asNonEmptyString(raw.summary);
  if (!summary) {
    return { ok: false, error: `${expectedAxis} 轴缺少 summary 摘要` };
  }
  if (!Array.isArray(raw.findings)) {
    return { ok: false, error: `${expectedAxis} 轴 findings 必须是数组` };
  }

  const findings = [];
  for (let i = 0; i < raw.findings.length; i += 1) {
    const f = raw.findings[i];
    if (!isRecord(f)) {
      return { ok: false, error: `${expectedAxis} 轴 findings[${i}] 必须是对象` };
    }
    const id = asNonEmptyString(f.id);
    const title = asNonEmptyString(f.title);
    const detail = asNonEmptyString(f.detail);
    const location = asNonEmptyString(f.location) ?? 'workspace';
    if (!id || !title || !detail) {
      return { ok: false, error: `${expectedAxis} 轴 findings[${i}] 缺少 id / title / detail` };
    }
    if (!FINDING_SEVERITY_SET.has(f.severity)) {
      return { ok: false, error: `${expectedAxis} 轴 findings[${i}].severity 非法` };
    }
    findings.push({
      id,
      severity: f.severity,
      location,
      title,
      detail,
      ...(asNonEmptyString(f.suggestion) ? { suggestion: f.suggestion.trim() } : {}),
    });
  }

  return {
    ok: true,
    value: {
      axis: expectedAxis,
      freshContext: true,
      inheritedImplementationContext: false,
      ...(asNonEmptyString(raw.sessionId) ? { sessionId: raw.sessionId.trim() } : {}),
      status: raw.status,
      summary,
      findings,
    },
  };
}

/**
 * Strictly validate that Brake 2 `/code-review` preserves two separate, non-merged,
 * non-reordered columns (`standards` left, `spec` right) produced by fresh independent subagents.
 */
export function validateDualAxisCodeReviewColumns(raw) {
  if (!isRecord(raw)) {
    return { ok: false, error: '刹车 2 双轴复核结果必须是对象' };
  }
  if (raw.merged === true) {
    return { ok: false, error: 'Standards 轴与 Spec 轴结果必须严格分栏输出，禁止合并' };
  }
  const order = Array.isArray(raw.columnOrder) ? raw.columnOrder : DUAL_AXIS_COLUMN_ORDER;
  if (order.length !== 2 || order[0] !== 'standards' || order[1] !== 'spec') {
    return { ok: false, error: '双轴分栏顺序固定为 Standards 轴在前、Spec 轴在后，禁止重排' };
  }

  const standardsRes = validateAxisColumn(raw.standardsAxis, 'standards');
  if (!standardsRes.ok) return standardsRes;
  const specRes = validateAxisColumn(raw.specAxis, 'spec');
  if (!specRes.ok) return specRes;

  return {
    ok: true,
    value: {
      columnOrder: [...DUAL_AXIS_COLUMN_ORDER],
      merged: false,
      standardsAxis: standardsRes.value,
      specAxis: specRes.value,
    },
  };
}

/**
 * Enforce the `user-only` redline for read-only `/paper-review` inside Brake 2.
 */
export function validateBrake2PaperReviewOption({
  mode = 'off',
  userExplicitlyEnabled = false,
} = {}) {
  const normalizedMode = typeof mode === 'string' && PAPER_REVIEW_MODE_SET.has(mode) ? mode : 'off';
  if (normalizedMode === 'off') {
    return { allowed: true, mode: 'off', readOnly: true };
  }
  if (userExplicitlyEnabled !== true) {
    return {
      allowed: false,
      mode: normalizedMode,
      readOnly: true,
      code: 'USER_ONLY_PAPER_REVIEW_REQUIRED',
      error: '/paper-review 属于仅人工触发（user-only）的只读科研技能，必须由用户显式勾选后才能在刹车 2 启用。',
    };
  }
  return {
    allowed: true,
    mode: normalizedMode,
    readOnly: true,
  };
}

/**
 * Evaluate Brake 2 dual-axis review decision with a hard 2-round single-Fresh repair fuse.
 */
export function evaluateBrake2Decision({
  round = 1,
  maxRounds = BRAKE2_MAX_REPAIR_ROUNDS,
  standardsAxis,
  specAxis,
  paperReviewOverlay = null,
} = {}) {
  const effectiveRound = Math.max(1, Math.floor(Number(round) || 1));
  const effectiveMax = Math.max(
    1,
    Math.min(BRAKE2_MAX_REPAIR_ROUNDS, Math.floor(Number(maxRounds) || BRAKE2_MAX_REPAIR_ROUNDS)),
  );

  const columnsCheck = validateDualAxisCodeReviewColumns({
    columnOrder: DUAL_AXIS_COLUMN_ORDER,
    merged: false,
    standardsAxis,
    specAxis,
  });
  if (!columnsCheck.ok) {
    throw new Error(columnsCheck.error);
  }

  const standardsBlocking = columnsCheck.value.standardsAxis.findings.filter((f) => f.severity === 'blocking');
  const specBlocking = columnsCheck.value.specAxis.findings.filter((f) => f.severity === 'blocking');
  const hasBlocking =
    columnsCheck.value.standardsAxis.status === 'fail'
    || columnsCheck.value.specAxis.status === 'fail'
    || standardsBlocking.length > 0
    || specBlocking.length > 0;

  const totalBlocking = standardsBlocking.length + specBlocking.length;
  const paperMajorCount = Array.isArray(paperReviewOverlay?.items)
    ? paperReviewOverlay.items.filter((item) => item?.severity === 'major').length
    : (Number(paperReviewOverlay?.summary?.major) || 0);

  if (!hasBlocking) {
    return {
      passed: true,
      status: 'pass',
      readyForBrake3: true,
      round: effectiveRound,
      maxRounds: effectiveMax,
      nextRound: null,
      repairAgentMode: null,
      fused: false,
      pauseReason: null,
      standardsBlockingCount: 0,
      specBlockingCount: 0,
      paperReviewMajorCount: paperMajorCount,
      summary: paperReviewOverlay
        ? `刹车 2 双轴复核通过（已叠加只读 /paper-review，主要审稿提示 ${paperMajorCount} 条），准备进入刹车 3 签收。`
        : '刹车 2 冷眼双轴复核通过（Standards 轴与 Spec 轴均无阻塞问题），自动生成交付证据摘要并进入刹车 3。',
    };
  }

  if (effectiveRound < effectiveMax) {
    return {
      passed: false,
      status: 'repair_available',
      readyForBrake3: false,
      round: effectiveRound,
      maxRounds: effectiveMax,
      nextRound: effectiveRound + 1,
      repairAgentMode: 'single-fresh-repair',
      fused: false,
      pauseReason: null,
      standardsBlockingCount: standardsBlocking.length,
      specBlockingCount: specBlocking.length,
      paperReviewMajorCount: paperMajorCount,
      summary: `刹车 2 第 ${effectiveRound}/${effectiveMax} 轮发现 ${totalBlocking || 1} 项阻塞问题（Standards ${standardsBlocking.length} / Spec ${specBlocking.length}），交由单一 Fresh 修复代理进入第 ${effectiveRound + 1} 轮自动返修。`,
    };
  }

  return {
    passed: false,
    status: 'fused_human_intervention',
    readyForBrake3: false,
    round: effectiveRound,
    maxRounds: effectiveMax,
    nextRound: null,
    repairAgentMode: null,
    fused: true,
    pauseReason: 'retry_fuse',
    standardsBlockingCount: standardsBlocking.length,
    specBlockingCount: specBlocking.length,
    paperReviewMajorCount: paperMajorCount,
    summary: `刹车 2 自动返修已达 ${effectiveRound}/${effectiveMax} 轮硬上限（仍存阻塞问题：Standards ${standardsBlocking.length} / Spec ${specBlocking.length}），已熔断并停在「待人工介入」态。`,
  };
}

/**
 * Determine whether Brake 2 should run automatically or whether a slice with
 * `require_human_gate: true` pauses early at Brake 3 for human inspection.
 */
export function shouldAutoTriggerBrake2({
  entrypoint = 'implement-spec',
  slice = null,
  allSlicesIntegrated = false,
} = {}) {
  if (slice?.requireHumanGate === true) {
    return {
      triggerBrake2: false,
      earlyBrake3HumanGate: true,
      brakeStage: 'brake3',
      pauseReason: 'awaiting_human_gate',
      reason: `高风险切片 ${slice.id ?? ''} 在 Frontmatter 中声明了 require_human_gate: true，已提前停在刹车 3 等待人工检查。`,
    };
  }

  if (entrypoint === 'implement') {
    const passed = slice?.status === 'merged' || slice?.status === 'done';
    return {
      triggerBrake2: passed,
      earlyBrake3HumanGate: false,
      brakeStage: passed ? 'brake2' : 'brake1',
      pauseReason: null,
      reason: passed
        ? '单票 /implement 已通过刹车 1，立即进入刹车 2 冷眼双轴复核。'
        : '单票 /implement 尚未通过刹车 1。',
    };
  }

  return {
    triggerBrake2: Boolean(allSlicesIntegrated),
    earlyBrake3HumanGate: false,
    brakeStage: allSlicesIntegrated ? 'brake2' : 'brake1',
    pauseReason: null,
    reason: allSlicesIntegrated
      ? '整框 /implement-spec 全部切片已合入集成结果，统一进入刹车 2 冷眼双轴复核。'
      : '尚有执行切片未完成集成，暂不启动整框刹车 2。',
  };
}

function validateEvidenceEntry(raw, grade, idx) {
  const prefix = `evidence.grade_${grade.toLowerCase()}[${idx}]`;
  if (!isRecord(raw)) {
    throw new Error(`${prefix} 必须是对象`);
  }
  assertAllowedKeys(raw, DELIVERY_EVIDENCE_ITEM_KEYS, prefix);
  const id = asNonEmptyString(raw.id);
  const label = asNonEmptyString(raw.label);
  const detail = asNonEmptyString(raw.detail);
  if (!id || !label || !detail) {
    throw new Error(`${prefix} 缺少 id / label / detail`);
  }
  const out = { id, label, detail };
  if (raw.workspace_path !== undefined) {
    const safe = asSafeRelativePath(raw.workspace_path);
    if (!safe) throw new Error(`${prefix}.workspace_path 不是安全工作区相对路径`);
    out.workspace_path = safe;
  }
  if (raw.before_path !== undefined) {
    const safe = asSafeRelativePath(raw.before_path);
    if (!safe) throw new Error(`${prefix}.before_path 不是安全工作区相对路径`);
    out.before_path = safe;
  }
  if (raw.after_path !== undefined) {
    const safe = asSafeRelativePath(raw.after_path);
    if (!safe) throw new Error(`${prefix}.after_path 不是安全工作区相对路径`);
    out.after_path = safe;
  }
  if (raw.command !== undefined) {
    const cmd = asNonEmptyString(raw.command);
    if (!cmd) throw new Error(`${prefix}.command 必须是非空字符串`);
    out.command = cmd;
  }
  return out;
}

function validatePointer(raw, idx) {
  const prefix = `evidence.pointers[${idx}]`;
  if (!isRecord(raw)) {
    throw new Error(`${prefix} 必须是对象`);
  }
  assertAllowedKeys(raw, DELIVERY_POINTER_KEYS, prefix);
  if (!POINTER_KIND_SET.has(raw.kind)) {
    throw new Error(`${prefix}.kind 非法：${String(raw.kind)}`);
  }
  const id = asNonEmptyString(raw.id);
  const label = asNonEmptyString(raw.label);
  const ref = asNonEmptyString(raw.ref);
  if (!id || !label || !ref) {
    throw new Error(`${prefix} 缺少 id / label / ref`);
  }
  if (raw.read_only !== true) {
    throw new Error(`${prefix}.read_only 必须严格为 true（只读跳转指针）`);
  }
  const out = {
    kind: raw.kind,
    id,
    label,
    ref,
    read_only: true,
  };
  if (raw.frozen !== undefined) {
    if (typeof raw.frozen !== 'boolean') {
      throw new Error(`${prefix}.frozen 必须是布尔值`);
    }
    out.frozen = raw.frozen;
  }
  if (raw.sha256 !== undefined) {
    if (typeof raw.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(raw.sha256.trim())) {
      throw new Error(`${prefix}.sha256 必须是 64 位十六进制摘要`);
    }
    out.sha256 = raw.sha256.trim().toLowerCase();
  }
  return out;
}

/**
 * Single-source strict validator & normalizer for `delivery-brief/1` shared by
 * both the host (`workbench/dsh/phytory-review-delivery.mjs`) and the browser
 * (`workbench/src/lib/phytory-delivery-brief-schema.ts`).
 */
export function validateDeliveryBriefPayload(raw) {
  try {
    if (!isRecord(raw) || hasUnsafePrototypeKeys(raw)) {
      return { ok: false, errors: ['delivery-brief/1 载荷必须是安全的 JSON 对象'] };
    }
    assertAllowedKeys(raw, DELIVERY_BRIEF_ROOT_KEYS, '');
    if (raw.schema_version !== DELIVERY_BRIEF_SCHEMA_VERSION) {
      return {
        ok: false,
        errors: [`schema_version 必须为 "${DELIVERY_BRIEF_SCHEMA_VERSION}"，实际为 ${String(raw.schema_version)}`],
      };
    }

    const slug = slugifyWorkItemTitle(asNonEmptyString(raw.slug) ?? '', '');
    if (!slug) {
      return { ok: false, errors: ['slug 不能为空'] };
    }
    const title = asNonEmptyString(raw.title);
    if (!title) return { ok: false, errors: ['title 不能为空'] };

    if (raw.target_kind !== 'spec' && raw.target_kind !== 'slice') {
      return { ok: false, errors: ['target_kind 必须为 spec 或 slice'] };
    }
    const target_id = asNonEmptyString(raw.target_id);
    if (!target_id) return { ok: false, errors: ['target_id 不能为空'] };

    if (!DOMAIN_MODE_SET.has(raw.domain_mode)) {
      return { ok: false, errors: ['domain_mode 必须为 engineering、research 或 hybrid'] };
    }

    // 1. Summary
    if (!isRecord(raw.summary)) {
      return { ok: false, errors: ['summary 必须是对象'] };
    }
    assertAllowedKeys(raw.summary, DELIVERY_SUMMARY_KEYS, 'summary');
    if (!SUMMARY_VIEW_SET.has(raw.summary.view_kind)) {
      return {
        ok: false,
        errors: [`summary.view_kind 必须为 ${DELIVERY_SUMMARY_VIEW_KINDS.join(' | ')} 之一`],
      };
    }
    const headline = asNonEmptyString(raw.summary.headline);
    const content = asNonEmptyString(raw.summary.content);
    if (!headline || !content) {
      return { ok: false, errors: ['summary.headline 与 summary.content 均不能为空'] };
    }
    const key_points = raw.summary.key_points === undefined
      ? []
      : normalizeStringList(raw.summary.key_points, 'summary.key_points');

    // 2. Evidence
    if (!isRecord(raw.evidence)) {
      return { ok: false, errors: ['evidence 必须是对象'] };
    }
    assertAllowedKeys(raw.evidence, DELIVERY_EVIDENCE_KEYS, 'evidence');
    if (!Array.isArray(raw.evidence.grade_s) || !Array.isArray(raw.evidence.grade_a)) {
      return { ok: false, errors: ['evidence.grade_s 与 evidence.grade_a 必须是数组'] };
    }
    const grade_s = raw.evidence.grade_s.map((e, i) => validateEvidenceEntry(e, 'S', i));
    const grade_a = raw.evidence.grade_a.map((e, i) => validateEvidenceEntry(e, 'A', i));
    if (raw.evidence.pointers !== undefined && !Array.isArray(raw.evidence.pointers)) {
      return { ok: false, errors: ['evidence.pointers 必须是数组'] };
    }
    const pointers = raw.evidence.pointers === undefined
      ? []
      : raw.evidence.pointers.map((p, i) => validatePointer(p, i));

    let research_comparison;
    if (raw.evidence.research_comparison !== undefined && raw.evidence.research_comparison !== null) {
      const rc = raw.evidence.research_comparison;
      if (!isRecord(rc)) {
        return { ok: false, errors: ['evidence.research_comparison 必须是对象'] };
      }
      assertAllowedKeys(rc, DELIVERY_RESEARCH_COMPARISON_KEYS, 'evidence.research_comparison');
      if (rc.metric_changes !== undefined && !Array.isArray(rc.metric_changes)) {
        return { ok: false, errors: ['evidence.research_comparison.metric_changes 必须是数组'] };
      }
      const metric_changes = rc.metric_changes === undefined
        ? []
        : rc.metric_changes.map((m, i) => {
            if (!isRecord(m)) throw new Error(`metric_changes[${i}] 必须是对象`);
            assertAllowedKeys(m, DELIVERY_METRIC_CHANGE_KEYS, `evidence.research_comparison.metric_changes[${i}]`);
            const metric = asNonEmptyString(m.metric);
            const before = asNonEmptyString(m.before);
            const after = asNonEmptyString(m.after);
            const delta = asNonEmptyString(m.delta);
            if (!metric || !before || !after || !delta) {
              throw new Error(`metric_changes[${i}] 缺少 metric / before / after / delta`);
            }
            return { metric, before, after, delta };
          });
      if (rc.chart_before_after !== undefined && !Array.isArray(rc.chart_before_after)) {
        return { ok: false, errors: ['evidence.research_comparison.chart_before_after 必须是数组'] };
      }
      const chart_before_after = rc.chart_before_after === undefined
        ? []
        : rc.chart_before_after.map((c, i) => {
            if (!isRecord(c)) throw new Error(`chart_before_after[${i}] 必须是对象`);
            assertAllowedKeys(c, DELIVERY_CHART_DIFF_KEYS, `evidence.research_comparison.chart_before_after[${i}]`);
            const label = asNonEmptyString(c.label);
            const before_ref = asNonEmptyString(c.before_ref);
            const after_ref = asNonEmptyString(c.after_ref);
            if (!label || !before_ref || !after_ref) {
              throw new Error(`chart_before_after[${i}] 缺少 label / before_ref / after_ref`);
            }
            return { label, before_ref, after_ref };
          });
      research_comparison = { metric_changes, chart_before_after };
    }

    // 3. Merge Danger
    if (!isRecord(raw.merge_danger)) {
      return { ok: false, errors: ['merge_danger 必须是对象'] };
    }
    assertAllowedKeys(raw.merge_danger, DELIVERY_MERGE_DANGER_KEYS, 'merge_danger');
    if (!DOOR_TYPE_SET.has(raw.merge_danger.door_type)) {
      return { ok: false, errors: ['merge_danger.door_type 必须为 one-way 或 two-way'] };
    }
    const rationale = asNonEmptyString(raw.merge_danger.rationale);
    const rollback_plan = asNonEmptyString(raw.merge_danger.rollback_plan);
    if (!rationale || !rollback_plan) {
      return { ok: false, errors: ['merge_danger.rationale 与 rollback_plan 不能为空'] };
    }
    if (!isRecord(raw.merge_danger.blast_radius)) {
      return { ok: false, errors: ['merge_danger.blast_radius 必须是对象'] };
    }
    const br = raw.merge_danger.blast_radius;
    assertAllowedKeys(br, DELIVERY_BLAST_RADIUS_KEYS, 'merge_danger.blast_radius');
    if (!DOMAIN_MODE_SET.has(br.scope)) {
      return { ok: false, errors: ['merge_danger.blast_radius.scope 必须为 engineering、research 或 hybrid'] };
    }
    const brSummary = asNonEmptyString(br.summary);
    if (!brSummary) {
      return { ok: false, errors: ['merge_danger.blast_radius.summary 不能为空'] };
    }
    const blast_radius = {
      scope: br.scope,
      engineering_consumers: normalizeStringList(br.engineering_consumers ?? [], 'blast_radius.engineering_consumers'),
      downstream_claims: normalizeStringList(br.downstream_claims ?? [], 'blast_radius.downstream_claims'),
      downstream_charts: normalizeStringList(br.downstream_charts ?? [], 'blast_radius.downstream_charts'),
      analysis_scripts: normalizeStringList(br.analysis_scripts ?? [], 'blast_radius.analysis_scripts'),
      summary: brSummary,
    };

    // 4. Brake Status
    if (!isRecord(raw.brake_status)) {
      return { ok: false, errors: ['brake_status 必须是对象'] };
    }
    assertAllowedKeys(raw.brake_status, DELIVERY_BRAKE_STATUS_KEYS, 'brake_status');
    if (!BRAKE_STATUS_SET.has(raw.brake_status.brake1) || !BRAKE_STATUS_SET.has(raw.brake_status.brake2)) {
      return { ok: false, errors: ['brake_status.brake1 与 brake2 必须为 pass | fail | not_run'] };
    }
    const brake2_rounds = Number.isInteger(raw.brake_status.brake2_rounds) && raw.brake_status.brake2_rounds >= 0
      ? raw.brake_status.brake2_rounds
      : -1;
    if (brake2_rounds < 0 || brake2_rounds > BRAKE2_MAX_REPAIR_ROUNDS) {
      return { ok: false, errors: [`brake_status.brake2_rounds 必须是 0..${BRAKE2_MAX_REPAIR_ROUNDS} 的整数`] };
    }
    const paper_review_mode = raw.brake_status.paper_review_mode === undefined
      ? 'off'
      : raw.brake_status.paper_review_mode;
    if (!PAPER_REVIEW_MODE_SET.has(paper_review_mode)) {
      return { ok: false, errors: ['brake_status.paper_review_mode 必须为 off | overlay | switch'] };
    }

    // 5. Git Delivery metadata
    if (!isRecord(raw.git_delivery)) {
      return { ok: false, errors: ['git_delivery 必须是对象'] };
    }
    assertAllowedKeys(raw.git_delivery, DELIVERY_GIT_DELIVERY_KEYS, 'git_delivery');
    if (typeof raw.git_delivery.is_git_repo !== 'boolean') {
      return { ok: false, errors: ['git_delivery.is_git_repo 必须是布尔值'] };
    }
    if (
      raw.git_delivery.base_branch_untouched !== undefined
      && typeof raw.git_delivery.base_branch_untouched !== 'boolean'
    ) {
      return { ok: false, errors: ['git_delivery.base_branch_untouched 必须是布尔值'] };
    }
    const git_delivery = {
      is_git_repo: raw.git_delivery.is_git_repo,
      base_branch: asOptionalNullableString(raw.git_delivery.base_branch, 'git_delivery.base_branch'),
      integration_branch: asOptionalNullableString(raw.git_delivery.integration_branch, 'git_delivery.integration_branch'),
      slice_branch: asOptionalNullableString(raw.git_delivery.slice_branch, 'git_delivery.slice_branch'),
      head_sha: asOptionalNullableString(raw.git_delivery.head_sha, 'git_delivery.head_sha'),
      base_branch_untouched: raw.git_delivery.base_branch_untouched ?? true,
    };

    return {
      ok: true,
      value: {
        schema_version: DELIVERY_BRIEF_SCHEMA_VERSION,
        slug,
        title,
        target_kind: raw.target_kind,
        target_id,
        domain_mode: raw.domain_mode,
        summary: {
          view_kind: raw.summary.view_kind,
          headline,
          content,
          key_points,
        },
        evidence: {
          grade_s,
          grade_a,
          ...(research_comparison ? { research_comparison } : {}),
          pointers,
        },
        merge_danger: {
          door_type: raw.merge_danger.door_type,
          rationale,
          rollback_plan,
          blast_radius,
        },
        brake_status: {
          brake1: raw.brake_status.brake1,
          brake2: raw.brake_status.brake2,
          brake2_rounds,
          paper_review_mode,
        },
        git_delivery,
      },
    };
  } catch (error) {
    return {
      ok: false,
      errors: [error instanceof Error ? error.message : String(error)],
    };
  }
}

/**
 * Render clean Show-Me Markdown body suitable for 1-click copy into an external GitHub PR.
 */
export function renderExternalPrBodyMarkdown(brief) {
  const viewLabel = SUMMARY_VIEW_LABELS[brief.summary.view_kind] ?? brief.summary.view_kind;
  const codeFenceLang = brief.summary.view_kind === 'mermaid'
    ? 'mermaid'
    : brief.summary.view_kind === 'diff'
      ? 'diff'
      : 'text';

  const lines = [
    `# ${brief.title}`,
    '',
    `> 目标对象：\`${brief.target_id}\`（${brief.target_kind === 'spec' ? '规格' : '执行切片'}） · 刹车 1：\`${brief.brake_status.brake1}\` · 刹车 2：\`${brief.brake_status.brake2}\`（${brief.brake_status.brake2_rounds}/${BRAKE2_MAX_REPAIR_ROUNDS} 轮）`,
    '',
    '## Summary',
    '',
    `**${brief.summary.headline}**`,
    '',
    `视图类型：${viewLabel}`,
    '',
    `\`\`\`${codeFenceLang}`,
    brief.summary.content,
    '```',
  ];

  if (brief.summary.key_points.length > 0) {
    lines.push('');
    for (const pt of brief.summary.key_points) {
      lines.push(`- ${pt}`);
    }
  }

  lines.push('', '## Evidence', '');
  lines.push('### S 级证据（前后截图 / 交互实测）');
  if (brief.evidence.grade_s.length > 0) {
    for (const item of brief.evidence.grade_s) {
      lines.push(`- **${item.label}**：${item.detail}${item.workspace_path ? `（\`${item.workspace_path}\`）` : ''}`);
    }
  } else {
    lines.push('- 本次未附带 S 级截图证据（已按缺失口径显式标注）。');
  }

  lines.push('', '### A 级证据（确定性测试与脚本输出）');
  if (brief.evidence.grade_a.length > 0) {
    for (const item of brief.evidence.grade_a) {
      lines.push(`- **${item.label}**：${item.detail}${item.command ? `（命令：\`${item.command}\`）` : ''}`);
    }
  } else {
    lines.push('- 本次未记录 A 级测试输出。');
  }

  if (brief.evidence.research_comparison) {
    const rc = brief.evidence.research_comparison;
    if (rc.metric_changes.length > 0) {
      lines.push('', '### 科研指标变动对照', '', '| 指标 | 变更前 | 变更后 | 差值 |', '| --- | --- | --- | --- |');
      for (const m of rc.metric_changes) {
        lines.push(`| ${m.metric} | ${m.before} | ${m.after} | ${m.delta} |`);
      }
    }
    if (rc.chart_before_after.length > 0) {
      lines.push('', '### 前后图表对照');
      for (const c of rc.chart_before_after) {
        lines.push(`- **${c.label}**：\`${c.before_ref}\` → \`${c.after_ref}\``);
      }
    }
  }

  if (brief.evidence.pointers.length > 0) {
    lines.push('', '### 只读证据与图表跳转指针');
    for (const p of brief.evidence.pointers) {
      const frozenTag = p.frozen ? '（冻结不可变）' : '';
      lines.push(`- [${p.kind}] **${p.label}**${frozenTag}：\`${p.ref}\`${p.sha256 ? ` · SHA-256 \`${p.sha256.slice(0, 12)}\`` : ''}`);
    }
  }

  const doorLabel = brief.merge_danger.door_type === 'one-way'
    ? '单向门（one-way · 不可逆或回退成本极高）'
    : '双向门（two-way · 可安全回退）';
  const br = brief.merge_danger.blast_radius;

  lines.push(
    '',
    '## Merge Danger',
    '',
    `- **门类型**：${doorLabel}`,
    `- **判断依据**：${brief.merge_danger.rationale}`,
    `- **回退方案**：${brief.merge_danger.rollback_plan}`,
    `- **影响半径摘要（Blast Radius）**：${br.summary}`,
  );
  if (br.engineering_consumers.length > 0) {
    lines.push(`- **工程消费方**：${br.engineering_consumers.map((c) => `\`${c}\``).join('、')}`);
  }
  if (br.downstream_claims.length > 0) {
    lines.push(`- **下游论文主张**：${br.downstream_claims.join('、')}`);
  }
  if (br.downstream_charts.length > 0) {
    lines.push(`- **下游图表**：${br.downstream_charts.join('、')}`);
  }
  if (br.analysis_scripts.length > 0) {
    lines.push(`- **关联分析脚本**：${br.analysis_scripts.map((s) => `\`${s}\``).join('、')}`);
  }

  return lines.join('\n') + '\n';
}

/**
 * Render canonical truth-layer `.phytory/artifacts/deliveries/<slug>.md` with YAML Frontmatter
 * (door type, blast radius, evidence pointers, sign-off status), readable Show-Me Markdown body,
 * and embedded structured payload fence for deterministic UI hydration.
 */
export function renderDeliveryBriefMarkdown(brief, options = {}) {
  const nowIso = options.updatedAt ?? new Date().toISOString();
  const frontmatter = {
    id: `DLV-${brief.slug}`,
    schema_version: DELIVERY_BRIEF_SCHEMA_VERSION,
    slug: brief.slug,
    title: brief.title,
    target_id: brief.target_id,
    target_kind: brief.target_kind,
    domain_mode: brief.domain_mode,
    door_type: brief.merge_danger.door_type,
    blast_radius_summary: brief.merge_danger.blast_radius.summary,
    evidence_pointers: brief.evidence.pointers.map((p) => p.ref),
    base_branch: brief.git_delivery.base_branch,
    integration_branch: brief.git_delivery.integration_branch,
    base_branch_untouched: brief.git_delivery.base_branch_untouched,
    signed_off: Boolean(options.signedOff),
    ...(options.signoffAction ? { signoff_action: options.signoffAction } : {}),
    ...(options.signedOffAt ? { signed_off_at: options.signedOffAt } : {}),
    updated_at: nowIso,
  };

  const prMarkdown = renderExternalPrBodyMarkdown(brief).trimEnd();
  const payloadJson = JSON.stringify(brief, null, 2);
  const body = [
    prMarkdown,
    '',
    PAYLOAD_FENCE_START,
    '```json',
    payloadJson,
    '```',
    PAYLOAD_FENCE_END,
  ].join('\n');

  return serializeMarkdownFrontmatter(frontmatter, body);
}

/**
 * Parse a persisted `.phytory/artifacts/deliveries/<slug>.md` back into frontmatter,
 * human-readable raw Markdown (always preserved for fail-closed fallback), and validated payload.
 */
export function parseDeliveryBriefMarkdown(rawText) {
  const source = typeof rawText === 'string' ? rawText : '';
  const fmRes = parseMarkdownFrontmatter(source);
  const body = fmRes.ok ? fmRes.body : source;
  const frontmatter = fmRes.ok ? fmRes.frontmatter : {};

  // Strip the embedded JSON fence from the human-facing raw Markdown fallback
  const startIdx = body.indexOf(PAYLOAD_FENCE_START);
  const endIdx = body.indexOf(PAYLOAD_FENCE_END);
  const rawMarkdown = startIdx >= 0 && endIdx > startIdx
    ? body.slice(0, startIdx).trim()
    : body.trim();

  if (startIdx < 0 || endIdx <= startIdx) {
    return {
      frontmatter,
      rawMarkdown,
      payload: null,
      rawPayload: null,
      parseError: '未找到内嵌 delivery-brief/1 结构化载荷块，已降级展示原始 Markdown。',
    };
  }

  const block = body.slice(startIdx + PAYLOAD_FENCE_START.length, endIdx);
  const fenceMatch = /```json\s*([\s\S]*?)```/.exec(block);
  if (!fenceMatch) {
    return {
      frontmatter,
      rawMarkdown,
      payload: null,
      rawPayload: null,
      parseError: '内嵌载荷块缺少合法 JSON 围栏，已降级展示原始 Markdown。',
    };
  }

  let parsedJson;
  try {
    parsedJson = JSON.parse(fenceMatch[1]);
  } catch (error) {
    return {
      frontmatter,
      rawMarkdown,
      payload: null,
      rawPayload: fenceMatch[1],
      parseError: `交付摘要 JSON 解析失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const validated = validateDeliveryBriefPayload(parsedJson);
  if (!validated.ok) {
    return {
      frontmatter,
      rawMarkdown,
      payload: null,
      rawPayload: parsedJson,
      parseError: `delivery-brief/1 校验失败：${validated.errors.join('；')}`,
    };
  }

  return {
    frontmatter,
    rawMarkdown,
    payload: validated.value,
    rawPayload: parsedJson,
    parseError: null,
  };
}
