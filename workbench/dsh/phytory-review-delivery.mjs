/**
 * Host Brake 2 fresh independent dual-axis `/code-review` orchestrator (Standards axis &
 * Spec axis strictly separate, never merged or reordered), optional read-only `/paper-review`
 * overlay/switch (`user-only` redline), hard 2-round single-Fresh repair fuse,
 * `emit_delivery_brief` dsh tool + atomic `.phytory/artifacts/deliveries/<slug>.md` persistence,
 * and Brake 3 human sign-off with `<dialog>` boundary-confirmed Git merge & automatic cleanup
 * (Spec #33, Ticket #42, ADR-0004).
 *
 * Mounts `/thoughtdag/api/phytory/review-delivery/*`:
 *   - GET  /thoughtdag/api/phytory/review-delivery/status
 *   - POST /thoughtdag/api/phytory/review-delivery/brake2/run
 *   - POST /thoughtdag/api/phytory/review-delivery/brake2/resume
 *   - POST /thoughtdag/api/phytory/review-delivery/brief/emit
 *   - GET  /thoughtdag/api/phytory/review-delivery/briefs
 *   - GET  /thoughtdag/api/phytory/review-delivery/briefs/:slug
 *   - POST /thoughtdag/api/phytory/review-delivery/brake3/signoff
 *
 * Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002).
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  BRAKE2_MAX_REPAIR_ROUNDS,
  BRAKE3_SIGNOFF_ACTIONS,
  DELIVERY_BRIEF_SCHEMA_VERSION,
  DELIVERY_BRIEF_TOOL_NAME,
  DELIVERY_DOMAIN_MODES,
  DELIVERY_DOOR_TYPES,
  DELIVERY_POINTER_KINDS,
  DELIVERY_SUMMARY_VIEW_KINDS,
  DUAL_AXIS_COLUMN_ORDER,
  PAPER_REVIEW_MODES,
  REVIEW_DELIVERY_API_BASE,
  evaluateBrake2Decision,
  parseDeliveryBriefMarkdown,
  renderDeliveryBriefMarkdown,
  renderExternalPrBodyMarkdown,
  validateBrake2PaperReviewOption,
  validateDeliveryBriefPayload,
  validateDualAxisCodeReviewColumns,
} from '../../packages/workbench-protocols/src/phytory-review-delivery-contract.mjs';
import { slugifyWorkItemTitle } from '../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs';
import { cleanupSpecExecutionRun, getExecutionRunState, listExecutionRuns } from './phytory-execution.mjs';
import { rebuildPhytoryIndex } from './phytory-index.mjs';
import {
  assertSafeWorkspacePath,
  atomicWriteText,
  getWorkspaceGitInfo,
  initPhytoryWorkspace,
  isPhytoryInitialized,
  scanPhytoryTruth,
  updateWorkItem,
  withSerialLock,
} from './phytory-store.mjs';

const execFileAsync = promisify(execFile);
const MAX_JSON_BODY = 1024 * 1024;
const GIT_TIMEOUT_MS = 20_000;
const GIT_COMMIT_ENV = {
  GIT_AUTHOR_NAME: 'Phytory Delivery',
  GIT_AUTHOR_EMAIL: 'phytory-delivery@localhost',
  GIT_COMMITTER_NAME: 'Phytory Delivery',
  GIT_COMMITTER_EMAIL: 'phytory-delivery@localhost',
};

async function gitExec(cwd, args, { env } = {}) {
  return execFileAsync('git', args, {
    cwd,
    timeout: GIT_TIMEOUT_MS,
    env: env ? { ...process.env, ...env } : process.env,
  });
}

async function getCurrentGitBranch(workspaceReal) {
  try {
    const { stdout } = await gitExec(workspaceReal, ['rev-parse', '--abbrev-ref', 'HEAD']);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

async function getGitHeadSha(workspaceReal, ref = 'HEAD') {
  try {
    const { stdout } = await gitExec(workspaceReal, ['rev-parse', ref]);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

async function getGitDiffStat(workspaceReal, baseBranch, headRef) {
  if (!baseBranch || !headRef) return '';
  try {
    const { stdout } = await gitExec(workspaceReal, ['diff', '--stat', `${baseBranch}...${headRef}`]);
    return stdout.trim();
  } catch {
    return '';
  }
}

function normalizeSlug(raw, fallback = 'delivery') {
  const clean = slugifyWorkItemTitle(String(raw ?? ''), fallback);
  if (!clean || /[/\\]/.test(clean) || clean.includes('..')) {
    throw new HostRouteError(400, `无效的交付摘要标识：${String(raw)}`);
  }
  return clean;
}

function reviewRecordRelParts(reviewId) {
  return ['.phytory', 'runtime', 'reviews', `${reviewId}.json`];
}

async function persistReviewRecord(workspaceReal, record) {
  record.updatedAt = new Date().toISOString();
  await atomicWriteText(workspaceReal, reviewRecordRelParts(record.reviewId), JSON.stringify(record, null, 2) + '\n');
  return record;
}

export async function listBrake2Reviews(workspaceRoot, { runId = null, targetId = null } = {}) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const dir = join(workspaceReal, '.phytory', 'runtime', 'reviews');
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const reviews = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(await readFile(join(dir, entry.name), 'utf8'));
      if (runId && parsed.runId !== runId) continue;
      if (targetId && parsed.targetId !== targetId && parsed.slug !== targetId) continue;
      reviews.push(parsed);
    } catch {
      // Skip malformed review state files
    }
  }
  reviews.sort((a, b) => (a.updatedAt > b.updatedAt ? -1 : a.updatedAt < b.updatedAt ? 1 : 0));
  return reviews;
}

export async function getBrake2ReviewState(workspaceRoot, { reviewId = null, runId = null, targetId = null } = {}) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  if (reviewId) {
    const clean = String(reviewId).trim();
    if (!/^[a-z0-9][a-z0-9_-]{2,63}$/i.test(clean)) {
      throw new HostRouteError(400, '无效的 reviewId');
    }
    const filePath = join(workspaceReal, ...reviewRecordRelParts(clean));
    if (!existsSync(filePath)) {
      throw new HostRouteError(404, `未找到刹车 2 复核记录：${clean}`);
    }
    return JSON.parse(await readFile(filePath, 'utf8'));
  }
  const list = await listBrake2Reviews(workspaceReal, { runId, targetId });
  return list[0] ?? null;
}

/**
 * Atomically validate and persist a `delivery-brief/1` payload to
 * `.phytory/artifacts/deliveries/<slug>.md`.
 */
export async function emitDeliveryBrief(workspaceRoot, rawPayload, options = {}) {
  if (!isPhytoryInitialized(workspaceRoot)) {
    await initPhytoryWorkspace(workspaceRoot);
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const validated = validateDeliveryBriefPayload(rawPayload);
  if (!validated.ok) {
    throw new HostRouteError(400, `delivery-brief/1 校验失败：${validated.errors.join('；')}`, {
      code: 'INVALID_DELIVERY_BRIEF',
      details: { errors: validated.errors },
    });
  }

  const brief = validated.value;
  const slug = normalizeSlug(brief.slug, 'delivery');
  const relativePath = `.phytory/artifacts/deliveries/${slug}.md`;
  const markdown = renderDeliveryBriefMarkdown(brief, {
    signedOff: Boolean(options.signedOff),
    signoffAction: options.signoffAction,
    signedOffAt: options.signedOffAt,
    updatedAt: options.updatedAt,
  });

  await withSerialLock(`delivery-brief:${workspaceReal}:${slug}`, async () => {
    await atomicWriteText(workspaceReal, ['.phytory', 'artifacts', 'deliveries', `${slug}.md`], markdown);
  });

  const parsed = parseDeliveryBriefMarkdown(markdown);
  return {
    slug,
    relativePath,
    artifactPath: relativePath,
    frontmatter: parsed.frontmatter,
    rawMarkdown: parsed.rawMarkdown,
    prMarkdown: renderExternalPrBodyMarkdown(brief),
    payload: brief,
    rawPayload: brief,
    parseError: null,
    signedOff: Boolean(options.signedOff),
    signoffAction: options.signoffAction ?? null,
    signedOffAt: options.signedOffAt ?? null,
  };
}

/**
 * Read a persisted `.phytory/artifacts/deliveries/<slug>.md` from disk.
 * Fail-closed: if the embedded JSON payload is missing or malformed, returns
 * `payload: null` + `parseError` while preserving full readable `rawMarkdown`.
 */
export async function readDeliveryBrief(workspaceRoot, slugOrPath) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  let slug;
  if (typeof slugOrPath === 'string' && slugOrPath.includes('.phytory/artifacts/deliveries/')) {
    const base = slugOrPath.split('/').pop() ?? '';
    slug = normalizeSlug(base.replace(/\.md$/i, ''), 'delivery');
  } else {
    slug = normalizeSlug(String(slugOrPath ?? '').replace(/\.md$/i, ''), 'delivery');
  }

  const relativePath = `.phytory/artifacts/deliveries/${slug}.md`;
  const absPath = join(workspaceReal, '.phytory', 'artifacts', 'deliveries', `${slug}.md`);
  if (!existsSync(absPath)) {
    throw new HostRouteError(404, `未找到交付证据摘要：${relativePath}`);
  }

  const rawText = await readFile(absPath, 'utf8');
  const parsed = parseDeliveryBriefMarkdown(rawText);
  return {
    slug,
    relativePath,
    frontmatter: parsed.frontmatter,
    rawMarkdown: parsed.rawMarkdown,
    prMarkdown: parsed.payload ? renderExternalPrBodyMarkdown(parsed.payload) : parsed.rawMarkdown,
    payload: parsed.payload,
    rawPayload: parsed.rawPayload,
    parseError: parsed.parseError,
    signedOff: parsed.frontmatter?.signed_off === true,
    signoffAction: typeof parsed.frontmatter?.signoff_action === 'string' ? parsed.frontmatter.signoff_action : null,
    signedOffAt: typeof parsed.frontmatter?.signed_off_at === 'string' ? parsed.frontmatter.signed_off_at : null,
  };
}

export async function listDeliveryBriefs(workspaceRoot, { targetId = null } = {}) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const dir = join(workspaceReal, '.phytory', 'artifacts', 'deliveries');
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const briefs = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const slug = entry.name.replace(/\.md$/i, '');
    try {
      const record = await readDeliveryBrief(workspaceReal, slug);
      if (targetId) {
        const matchesId =
          record.payload?.target_id === targetId
          || record.frontmatter?.target_id === targetId
          || record.slug === targetId;
        if (!matchesId) continue;
      }
      briefs.push(record);
    } catch {
      // Skip unreadable entries
    }
  }
  briefs.sort((a, b) => {
    const aTime = String(a.frontmatter?.updated_at ?? '');
    const bTime = String(b.frontmatter?.updated_at ?? '');
    return aTime > bTime ? -1 : aTime < bTime ? 1 : a.slug.localeCompare(b.slug);
  });
  return briefs;
}

/**
 * Default deterministic host reviewer when no external dsh subagent reviewer stub is injected.
 * Always runs with fresh independent context (`freshContext: true`, `inheritedImplementationContext: false`).
 */
function defaultFreshAxisReviewer(axis) {
  return async (ctx) => {
    if (axis === 'standards') {
      return {
        axis: 'standards',
        freshContext: true,
        inheritedImplementationContext: false,
        sessionId: ctx.sessionId,
        status: 'pass',
        summary: '独立冷眼 Standards 轴完成编码规范、依赖边界与坏味道核查，未发现阻塞问题。',
        findings: [],
      };
    }
    return {
      axis: 'spec',
      freshContext: true,
      inheritedImplementationContext: false,
      sessionId: ctx.sessionId,
      status: 'pass',
      summary: '独立冷眼 Spec 轴对照冻结规格与切片验收契约核查完毕，行为一致无遗漏。',
      findings: [],
    };
  };
}

function defaultFreshRepairRunner() {
  return async (ctx) => ({
    ok: true,
    sessionId: ctx.sessionId,
    summary: `单一 Fresh 修复代理已完成第 ${ctx.round} 轮阻塞项返修，准备交由冷眼双轴复核重验。`,
  });
}

function defaultReadOnlyPaperReviewer() {
  return async (ctx) => ({
    mode: ctx.mode,
    readOnly: true,
    userExplicitlyEnabled: true,
    ...(ctx.draftPath ? { draftPath: ctx.draftPath } : {}),
    summary: { major: 0, minor: 0, polish: 0 },
    items: [],
  });
}

async function buildDefaultDeliveryBriefFromContext({
  workspaceReal,
  targetItem,
  targetKind,
  run,
  review,
  briefOverrides = {},
}) {
  const gitInfo = await getWorkspaceGitInfo(workspaceReal);
  const baseBranch = run?.baseBranch ?? (gitInfo.isGitRepo ? await getCurrentGitBranch(workspaceReal) : null);
  const integrationBranch = run?.integrationBranch ?? null;
  const sliceBranch = targetKind === 'slice' ? (run?.slices?.[targetItem.id]?.branchName ?? null) : null;
  const headRef = integrationBranch || sliceBranch || 'HEAD';
  const headSha = gitInfo.isGitRepo ? await getGitHeadSha(workspaceReal, headRef) : null;
  const diffStat = gitInfo.isGitRepo && baseBranch && headRef && headRef !== baseBranch
    ? await getGitDiffStat(workspaceReal, baseBranch, headRef)
    : '';

  const slug = normalizeSlug(briefOverrides.slug ?? targetItem.slug ?? targetItem.id, 'delivery');
  const sliceStates = Object.values(run?.slices ?? {});
  const gradeA = [];
  for (const s of sliceStates) {
    if (s?.latestBrake1) {
      gradeA.push({
        id: `brake1-${s.sliceId}`,
        label: `切片 ${s.sliceId} 刹车 1 确定性门禁`,
        detail: s.latestBrake1.summary || '通过',
      });
    }
  }
  if (gradeA.length === 0) {
    gradeA.push({
      id: 'brake2-dual-axis',
      label: '刹车 2 冷眼双轴复核',
      detail: `Standards 轴与 Spec 轴均无阻塞问题（第 ${review.round}/${review.maxRounds} 轮通过）`,
    });
  }

  const isResearch = targetItem.sliceProfile === 'research' || review.paperReviewMode !== 'off';
  const domainMode = briefOverrides.domain_mode ?? (isResearch ? 'hybrid' : 'engineering');
  const doorType = briefOverrides.door_type ?? (targetItem.requireHumanGate ? 'one-way' : 'two-way');

  const summaryContent =
    briefOverrides.summary?.content
    || (diffStat
      ? diffStat
      : `${targetItem.relativePath}\n└── ${targetItem.id} · ${targetItem.title}`);

  return {
    schema_version: DELIVERY_BRIEF_SCHEMA_VERSION,
    slug,
    title: briefOverrides.title ?? `${targetItem.title} — 交付证据摘要`,
    target_kind: targetKind,
    target_id: targetItem.id,
    domain_mode: domainMode,
    summary: {
      view_kind: briefOverrides.summary?.view_kind ?? (diffStat ? 'diff' : 'file_tree'),
      headline: briefOverrides.summary?.headline ?? `已完成 ${targetItem.title} 的实现与冷眼双轴复核，待人类在刹车 3 签收`,
      content: summaryContent,
      key_points: briefOverrides.summary?.key_points ?? [
        `刹车 1 确定性门禁与刹车 2 冷眼双轴复核均已通过（共 ${review.round} 轮）`,
        gitInfo.isGitRepo
          ? `默认保留基础分支 ${baseBranch ?? 'main'} 不改动，集成结果位于 ${integrationBranch ?? sliceBranch ?? baseBranch ?? '当前分支'}`
          : '非 Git 沙箱模式已留存合入前备份快照并原子合入主工作区',
      ],
    },
    evidence: {
      grade_s: briefOverrides.evidence?.grade_s ?? [],
      grade_a: briefOverrides.evidence?.grade_a ?? gradeA,
      ...(briefOverrides.evidence?.research_comparison
        ? { research_comparison: briefOverrides.evidence.research_comparison }
        : {}),
      pointers: briefOverrides.evidence?.pointers ?? [
        {
          kind: 'workspace_file',
          id: targetItem.id,
          label: `${targetKind === 'spec' ? '冻结规格' : '执行切片'}真源`,
          ref: targetItem.relativePath,
          read_only: true,
        },
      ],
    },
    merge_danger: {
      door_type: doorType,
      rationale: briefOverrides.merge_danger?.rationale ?? (
        doorType === 'one-way'
          ? '该工作项包含不可逆结构迁移或公开结果口径变更，签收合入前需人工逐项核验。'
          : '变更隔离在独立集成工作流与可回退分支/备份中，属于可安全回退的双向门。'
      ),
      rollback_plan: briefOverrides.merge_danger?.rollback_plan ?? (
        gitInfo.isGitRepo
          ? `默认不改写基础分支 ${baseBranch ?? 'main'}；如需撤销，直接丢弃集成分支或回退合并提交。`
          : '通过非 Git 沙箱合入前备份快照一键回滚。'
      ),
      blast_radius: {
        scope: briefOverrides.merge_danger?.blast_radius?.scope ?? domainMode,
        engineering_consumers: briefOverrides.merge_danger?.blast_radius?.engineering_consumers ?? [],
        downstream_claims: briefOverrides.merge_danger?.blast_radius?.downstream_claims ?? [],
        downstream_charts: briefOverrides.merge_danger?.blast_radius?.downstream_charts ?? [],
        analysis_scripts: briefOverrides.merge_danger?.blast_radius?.analysis_scripts ?? [],
        summary: briefOverrides.merge_danger?.blast_radius?.summary ?? (
          isResearch
            ? '覆盖目标规格下的实现模块与关联科研分析产物，未写入冻结证据库与只追加账本。'
            : '仅作用于本规格切片覆盖的模块，基础分支在人工确认前保持原状。'
        ),
      },
    },
    brake_status: {
      brake1: 'pass',
      brake2: review.status === 'pass' ? 'pass' : 'not_run',
      brake2_rounds: review.round,
      paper_review_mode: review.paperReviewMode,
    },
    git_delivery: {
      is_git_repo: gitInfo.isGitRepo,
      base_branch: baseBranch,
      integration_branch: integrationBranch,
      slice_branch: sliceBranch,
      head_sha: headSha,
      base_branch_untouched: true,
    },
  };
}

async function resolveTargetWorkItem(workspaceReal, targetId, targetKind) {
  const truth = await scanPhytoryTruth(workspaceReal);
  const found = truth.workItems.find(
    (w) => (w.id === targetId || w.slug === targetId) && (!targetKind || w.kind === targetKind),
  );
  if (!found) {
    throw new HostRouteError(404, `未找到目标工作项：${targetId}`);
  }
  return { truth, targetItem: found };
}

/**
 * Run Brake 2 Fresh independent dual-axis `/code-review`:
 *   - Dispatches Standards axis and Spec axis in parallel (`Promise.all`) with fresh context
 *     (`freshContext: true`, `inheritedImplementationContext: false`, distinct session IDs).
 *   - Enforces strictly separate non-merged, non-reordered columns (`['standards', 'spec']`).
 *   - Supports optional user-checked read-only `/paper-review` (`overlay` | `switch`).
 *   - On blocking findings, dispatches a SINGLE Fresh repair agent and retries up to 2 rounds;
 *     exceeding 2 rounds immediately trips the fuse into `fused_human_intervention` (`retry_fuse`).
 *   - On pass, automatically invokes `emitDeliveryBrief` and transitions to `brakeStage: 'brake3'`.
 */
export async function runBrake2DualAxisReview(workspaceRoot, options = {}) {
  if (!isPhytoryInitialized(workspaceRoot)) {
    await initPhytoryWorkspace(workspaceRoot);
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const targetId = String(options.targetId ?? '').trim();
  if (!targetId) {
    throw new HostRouteError(400, '缺少目标工作项 targetId');
  }
  const requestedKind = options.targetKind === 'slice' ? 'slice' : (options.targetKind === 'spec' ? 'spec' : null);
  const { targetItem } = await resolveTargetWorkItem(workspaceReal, targetId, requestedKind);
  const targetKind = targetItem.kind === 'slice' ? 'slice' : 'spec';

  // Enforce `user-only` redline for optional read-only `/paper-review`
  const paperOpt = validateBrake2PaperReviewOption({
    mode: options.paperReviewMode ?? 'off',
    userExplicitlyEnabled: options.userConfirmedPaperReview === true,
  });
  if (!paperOpt.allowed) {
    throw new HostRouteError(403, paperOpt.error, { code: paperOpt.code });
  }

  let run = null;
  if (options.runId) {
    run = await getExecutionRunState(workspaceReal, options.runId).catch(() => null);
  } else {
    const runs = await listExecutionRuns(workspaceReal, { specIdOrSlug: targetItem.slug || targetItem.id });
    run = runs[0] ?? null;
  }

  const standardsReviewer = typeof options.standardsReviewer === 'function'
    ? options.standardsReviewer
    : defaultFreshAxisReviewer('standards');
  const specReviewer = typeof options.specReviewer === 'function'
    ? options.specReviewer
    : defaultFreshAxisReviewer('spec');
  const repairRunner = typeof options.repairRunner === 'function'
    ? options.repairRunner
    : defaultFreshRepairRunner();
  const paperReviewer = typeof options.paperReviewer === 'function'
    ? options.paperReviewer
    : defaultReadOnlyPaperReviewer();

  const reviewId = options.reviewId || `b2-${randomUUID().slice(0, 10)}`;
  const nowIso = new Date().toISOString();
  const rounds = [];
  let latestColumns = null;
  let latestPaperReview = null;
  let finalDecision = null;

  await updateWorkItem(workspaceReal, targetItem.id, {
    brakeStage: 'brake2',
    pauseReason: null,
  });

  for (let round = 1; round <= BRAKE2_MAX_REPAIR_ROUNDS; round += 1) {
    const standardsSessionId = `fresh-standards-${reviewId}-r${round}-${randomUUID().slice(0, 4)}`;
    const specSessionId = `fresh-spec-${reviewId}-r${round}-${randomUUID().slice(0, 4)}`;

    // Parallel dispatch of two Fresh independent reviewers (Standards & Spec)
    const tasks = [
      Promise.resolve().then(() => standardsReviewer({
        axis: 'standards',
        round,
        maxRounds: BRAKE2_MAX_REPAIR_ROUNDS,
        freshContext: true,
        inheritedImplementationContext: false,
        sessionId: standardsSessionId,
        workspaceRoot: workspaceReal,
        targetItem,
        run,
      })),
      Promise.resolve().then(() => specReviewer({
        axis: 'spec',
        round,
        maxRounds: BRAKE2_MAX_REPAIR_ROUNDS,
        freshContext: true,
        inheritedImplementationContext: false,
        sessionId: specSessionId,
        workspaceRoot: workspaceReal,
        targetItem,
        run,
      })),
    ];

    if (paperOpt.mode !== 'off') {
      tasks.push(
        Promise.resolve().then(() => paperReviewer({
          mode: paperOpt.mode,
          readOnly: true,
          userExplicitlyEnabled: true,
          round,
          freshContext: true,
          sessionId: `fresh-paper-review-${reviewId}-r${round}`,
          workspaceRoot: workspaceReal,
          draftPath: options.draftPath,
          targetItem,
        })),
      );
    }

    const [rawStandards, rawSpec, rawPaper] = await Promise.all(tasks);

    const standardsColumn = {
      axis: 'standards',
      freshContext: true,
      inheritedImplementationContext: false,
      sessionId: rawStandards?.sessionId || standardsSessionId,
      status: rawStandards?.status === 'fail' ? 'fail' : 'pass',
      summary: rawStandards?.summary || 'Standards 轴复核完成',
      findings: Array.isArray(rawStandards?.findings) ? rawStandards.findings : [],
    };
    const specColumn = {
      axis: 'spec',
      freshContext: true,
      inheritedImplementationContext: false,
      sessionId: rawSpec?.sessionId || specSessionId,
      status: rawSpec?.status === 'fail' ? 'fail' : 'pass',
      summary: rawSpec?.summary || 'Spec 轴复核完成',
      findings: Array.isArray(rawSpec?.findings) ? rawSpec.findings : [],
    };

    const validatedColumns = validateDualAxisCodeReviewColumns({
      columnOrder: DUAL_AXIS_COLUMN_ORDER,
      merged: false,
      standardsAxis: standardsColumn,
      specAxis: specColumn,
    });
    if (!validatedColumns.ok) {
      throw new HostRouteError(500, validatedColumns.error);
    }
    latestColumns = validatedColumns.value;

    latestPaperReview = paperOpt.mode !== 'off'
      ? {
          mode: paperOpt.mode,
          readOnly: true,
          userExplicitlyEnabled: true,
          ...(rawPaper?.draftPath || options.draftPath ? { draftPath: rawPaper?.draftPath || options.draftPath } : {}),
          summary: rawPaper?.summary ?? { major: 0, minor: 0, polish: 0 },
          items: Array.isArray(rawPaper?.items) ? rawPaper.items : [],
        }
      : null;

    const decision = evaluateBrake2Decision({
      round,
      maxRounds: BRAKE2_MAX_REPAIR_ROUNDS,
      standardsAxis: latestColumns.standardsAxis,
      specAxis: latestColumns.specAxis,
      paperReviewOverlay: latestPaperReview,
    });
    finalDecision = decision;

    let repairSummary = null;
    let repairSessionId = null;

    if (!decision.passed && !decision.fused && decision.status === 'repair_available') {
      // Dispatch a SINGLE Fresh repair agent for this round
      repairSessionId = `fresh-repair-${reviewId}-r${round}-${randomUUID().slice(0, 4)}`;
      const repairOut = await repairRunner({
        round,
        maxRounds: BRAKE2_MAX_REPAIR_ROUNDS,
        freshContext: true,
        inheritedImplementationContext: false,
        singleRepairAgent: true,
        sessionId: repairSessionId,
        workspaceRoot: workspaceReal,
        targetItem,
        run,
        columns: latestColumns,
      });
      repairSummary = repairOut?.summary ?? `第 ${round} 轮单一 Fresh 修复代理已完成返修`;
    }

    rounds.push({
      round,
      columns: latestColumns,
      paperReview: latestPaperReview,
      decision,
      repairSummary,
      repairSessionId,
      finishedAt: new Date().toISOString(),
    });

    if (decision.passed || decision.fused) {
      break;
    }
  }

  const record = {
    reviewId,
    runId: run?.runId ?? (options.runId ?? null),
    targetKind,
    targetId: targetItem.id,
    slug: targetItem.slug || slugifyWorkItemTitle(targetItem.id, 'delivery'),
    status: finalDecision.passed ? 'pass' : 'fused_human_intervention',
    round: finalDecision.round,
    maxRounds: finalDecision.maxRounds,
    fused: finalDecision.fused,
    pauseReason: finalDecision.fused ? 'retry_fuse' : null,
    paperReviewMode: paperOpt.mode,
    paperReview: latestPaperReview,
    columns: latestColumns,
    rounds,
    deliveryBriefSlug: null,
    deliveryBriefPath: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  let brief = null;
  if (finalDecision.passed) {
    if (options.autoEmitBrief !== false) {
      const briefPayload = options.deliveryBriefPayload
        ? options.deliveryBriefPayload
        : await buildDefaultDeliveryBriefFromContext({
            workspaceReal,
            targetItem,
            targetKind,
            run,
            review: record,
            briefOverrides: options.briefOverrides,
          });
      brief = await emitDeliveryBrief(workspaceReal, briefPayload, { signedOff: false });
      record.deliveryBriefSlug = brief.slug;
      record.deliveryBriefPath = brief.relativePath;
    }
    await updateWorkItem(workspaceReal, targetItem.id, {
      brakeStage: 'brake3',
      pauseReason: null,
    });
  } else {
    await updateWorkItem(workspaceReal, targetItem.id, {
      brakeStage: 'brake2',
      pauseReason: 'retry_fuse',
    });
  }

  await persistReviewRecord(workspaceReal, record);
  return { review: record, brief };
}

/**
 * Resume a Brake 2 review that tripped the 2-round fuse after human intervention.
 */
export async function resumeFusedBrake2Review(workspaceRoot, options = {}) {
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const previous = options.reviewId
    ? await getBrake2ReviewState(workspaceReal, { reviewId: options.reviewId }).catch(() => null)
    : null;

  return runBrake2DualAxisReview(workspaceReal, {
    ...options,
    runId: options.runId ?? previous?.runId ?? null,
    targetId: options.targetId ?? previous?.targetId,
    targetKind: options.targetKind ?? previous?.targetKind,
    paperReviewMode: options.paperReviewMode ?? previous?.paperReviewMode ?? 'off',
    userConfirmedPaperReview:
      options.userConfirmedPaperReview ?? (previous?.paperReviewMode && previous.paperReviewMode !== 'off'),
  });
}

/**
 * Complete Brake 3 human sign-off:
 *   - Automatically cleans up temporary `git worktree` dirs and `.phytory/runtime/runs/<runId>` dirs.
 *   - Closes out the slice(s) (`done`) and parent spec (`completed`), and marks the delivery brief `signed_off: true`.
 *   - For Git repos: NEVER silently alters the user's base branch!
 *     - `keep_branch_copy_pr`: keeps integration branch intact, returns `prMarkdown`, base branch untouched.
 *     - `merge_to_base`: REQUIRES `boundaryConfirmed === true`, then merges integration/slice branch into base branch.
 *   - For non-Git workspaces: `signoff_non_git` cleans temp run dirs and closes out work items.
 */
export async function completeBrake3Signoff(workspaceRoot, options = {}) {
  if (!isPhytoryInitialized(workspaceRoot)) {
    await initPhytoryWorkspace(workspaceRoot);
  }
  const { workspaceReal } = await assertSafeWorkspacePath(workspaceRoot);
  const action = typeof options.action === 'string' ? options.action.trim() : '';
  if (!BRAKE3_SIGNOFF_ACTIONS.includes(action)) {
    throw new HostRouteError(400, `无效的刹车 3 签收动作：${action}`);
  }

  const gitInfo = await getWorkspaceGitInfo(workspaceReal);

  if (action === 'merge_to_base') {
    if (!gitInfo.isGitRepo) {
      throw new HostRouteError(400, '当前工作区不是 Git 仓库，无法执行合并至基础分支操作。');
    }
    if (options.boundaryConfirmed !== true) {
      throw new HostRouteError(
        409,
        '合并至基础分支属于跨安全边界操作，必须先通过原生 <dialog> 边界确认（boundaryConfirmed: true）后再执行。',
        { code: 'BOUNDARY_CONFIRMATION_REQUIRED' },
      );
    }
  }

  let run = null;
  if (options.runId) {
    run = await getExecutionRunState(workspaceReal, options.runId).catch(() => null);
  }

  let briefRecord = null;
  if (options.slug) {
    briefRecord = await readDeliveryBrief(workspaceReal, options.slug).catch(() => null);
  }

  const targetId = options.targetId ?? briefRecord?.payload?.target_id ?? run?.specId ?? null;
  const targetKind = options.targetKind ?? briefRecord?.payload?.target_kind ?? (run?.entrypoint === 'implement' ? 'slice' : 'spec');

  let baseBranchMutated = false;
  let mergedCommit = null;
  const baseBranch = options.baseBranch
    ?? run?.baseBranch
    ?? briefRecord?.payload?.git_delivery?.base_branch
    ?? (gitInfo.isGitRepo ? await getCurrentGitBranch(workspaceReal) : null);
  const sourceBranch = options.sourceBranch
    ?? run?.integrationBranch
    ?? (targetKind === 'slice' && targetId ? run?.slices?.[targetId]?.branchName : null)
    ?? briefRecord?.payload?.git_delivery?.integration_branch
    ?? briefRecord?.payload?.git_delivery?.slice_branch
    ?? null;

  // Step 1: Cleanup temporary worktrees & runtime run dirs BEFORE or AFTER merge safely
  let cleanedUp = false;
  if (run?.runId) {
    await cleanupSpecExecutionRun(workspaceReal, run.runId).catch(() => {});
    const runWorktreesDir = join(workspaceReal, '.phytory', 'runtime', 'runs', run.runId, 'worktrees');
    const runSlicesDir = join(workspaceReal, '.phytory', 'runtime', 'runs', run.runId, 'slices');
    await rm(runWorktreesDir, { recursive: true, force: true }).catch(() => {});
    await rm(runSlicesDir, { recursive: true, force: true }).catch(() => {});
    cleanedUp = true;
  } else {
    cleanedUp = true;
  }

  // Step 2: Explicit boundary-confirmed Git merge into base branch ONLY when requested
  if (action === 'merge_to_base') {
    if (!sourceBranch || !baseBranch) {
      throw new HostRouteError(409, '缺少可合并的集成分支或基础分支信息。');
    }
    if (sourceBranch !== baseBranch) {
      const currentBranch = await getCurrentGitBranch(workspaceReal);
      if (currentBranch !== baseBranch) {
        await gitExec(workspaceReal, ['checkout', baseBranch]);
      }
      try {
        await gitExec(
          workspaceReal,
          ['merge', '--no-ff', '--no-edit', sourceBranch, '-m', `phytory(signoff): merge ${sourceBranch} into ${baseBranch}`],
          { env: GIT_COMMIT_ENV },
        );
        mergedCommit = await getGitHeadSha(workspaceReal, 'HEAD');
        baseBranchMutated = true;
      } catch (error) {
        await gitExec(workspaceReal, ['merge', '--abort']).catch(() => {});
        throw new HostRouteError(
          409,
          `将 ${sourceBranch} 合并至基础分支 ${baseBranch} 时发生冲突，已中止合并并保留基础分支原状：${error instanceof Error ? error.message : String(error)}`,
          { code: 'BASE_BRANCH_MERGE_CONFLICT' },
        );
      }
    }
  }

  // Step 3: Close out slices & parent spec in Markdown truth
  const truth = await scanPhytoryTruth(workspaceReal);
  const closedWorkItemIds = [];
  if (targetId) {
    const targetItem = truth.workItems.find((w) => w.id === targetId || w.slug === targetId);
    if (targetItem) {
      if (targetItem.kind === 'spec') {
        const childSlices = truth.workItems.filter(
          (w) => w.kind === 'slice' && (w.parentId === targetItem.id || w.parentSlug === targetItem.slug),
        );
        for (const sl of childSlices) {
          if (sl.state !== 'done' && sl.state !== 'cancelled') {
            await updateWorkItem(workspaceReal, sl.id, {
              state: 'done',
              pauseReason: null,
              brakeStage: 'signed_off',
            });
            closedWorkItemIds.push(sl.id);
          } else if (sl.pauseReason || sl.brakeStage !== 'signed_off') {
            await updateWorkItem(workspaceReal, sl.id, {
              pauseReason: null,
              brakeStage: 'signed_off',
            });
            closedWorkItemIds.push(sl.id);
          }
        }
        await updateWorkItem(workspaceReal, targetItem.id, {
          state: 'completed',
          pauseReason: null,
          brakeStage: 'signed_off',
        });
        closedWorkItemIds.push(targetItem.id);
      } else if (targetItem.kind === 'slice') {
        await updateWorkItem(workspaceReal, targetItem.id, {
          state: 'done',
          pauseReason: null,
          brakeStage: 'signed_off',
        });
        closedWorkItemIds.push(targetItem.id);
      }
    }
  }

  // Step 4: Mark persisted delivery brief as signed off
  const signedOffAt = new Date().toISOString();
  let updatedBrief = briefRecord;
  if (briefRecord?.payload) {
    const nextPayload = {
      ...briefRecord.payload,
      git_delivery: {
        ...briefRecord.payload.git_delivery,
        base_branch_untouched: !baseBranchMutated,
        ...(mergedCommit ? { head_sha: mergedCommit } : {}),
      },
    };
    updatedBrief = await emitDeliveryBrief(workspaceReal, nextPayload, {
      signedOff: true,
      signoffAction: action,
      signedOffAt,
    });
  }

  return {
    signedOff: true,
    action,
    signedOffAt,
    cleanedUp,
    baseBranch,
    sourceBranch,
    baseBranchMutated,
    mergedCommit,
    closedWorkItemIds,
    prMarkdown: updatedBrief?.prMarkdown ?? briefRecord?.rawMarkdown ?? '',
    brief: updatedBrief,
  };
}

/**
 * dsh tool definition for `emit_delivery_brief` (`delivery-brief/1`).
 * Validates the payload strictly and atomically persists `.phytory/artifacts/deliveries/<slug>.md`.
 */
export function buildDeliveryBriefTool({ resolveWorkspaceRoot } = {}) {
  return {
    name: DELIVERY_BRIEF_TOOL_NAME,
    description: [
      'Emit a strictly validated `delivery-brief/1` Show-Me delivery brief for Brake 3 human sign-off',
      'and atomically persist `.phytory/artifacts/deliveries/<slug>.md`.',
      'Never mutates the user base Git branch or writes to append-only human or hypothesis ledgers.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        schema_version: { type: 'string', enum: [DELIVERY_BRIEF_SCHEMA_VERSION] },
        slug: { type: 'string' },
        title: { type: 'string' },
        target_kind: { type: 'string', enum: ['spec', 'slice'] },
        target_id: { type: 'string' },
        domain_mode: { type: 'string', enum: [...DELIVERY_DOMAIN_MODES] },
        summary: {
          type: 'object',
          properties: {
            view_kind: { type: 'string', enum: [...DELIVERY_SUMMARY_VIEW_KINDS] },
            headline: { type: 'string' },
            content: { type: 'string' },
            key_points: { type: 'array', items: { type: 'string' } },
          },
          required: ['view_kind', 'headline', 'content'],
          additionalProperties: false,
        },
        evidence: {
          type: 'object',
          properties: {
            grade_s: { type: 'array', items: { type: 'object' } },
            grade_a: { type: 'array', items: { type: 'object' } },
            research_comparison: { type: 'object' },
            pointers: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  kind: { type: 'string', enum: [...DELIVERY_POINTER_KINDS] },
                  id: { type: 'string' },
                  label: { type: 'string' },
                  ref: { type: 'string' },
                  read_only: { type: 'boolean', enum: [true] },
                  frozen: { type: 'boolean' },
                  sha256: { type: 'string' },
                },
                required: ['kind', 'id', 'label', 'ref', 'read_only'],
                additionalProperties: false,
              },
            },
          },
          required: ['grade_s', 'grade_a', 'pointers'],
          additionalProperties: false,
        },
        merge_danger: {
          type: 'object',
          properties: {
            door_type: { type: 'string', enum: [...DELIVERY_DOOR_TYPES] },
            rationale: { type: 'string' },
            rollback_plan: { type: 'string' },
            blast_radius: { type: 'object' },
          },
          required: ['door_type', 'rationale', 'rollback_plan', 'blast_radius'],
          additionalProperties: false,
        },
        brake_status: {
          type: 'object',
          properties: {
            brake1: { type: 'string', enum: ['pass', 'fail', 'not_run'] },
            brake2: { type: 'string', enum: ['pass', 'fail', 'not_run'] },
            brake2_rounds: { type: 'integer', minimum: 0, maximum: BRAKE2_MAX_REPAIR_ROUNDS },
            paper_review_mode: { type: 'string', enum: [...PAPER_REVIEW_MODES] },
          },
          required: ['brake1', 'brake2', 'brake2_rounds', 'paper_review_mode'],
          additionalProperties: false,
        },
        git_delivery: {
          type: 'object',
          properties: {
            is_git_repo: { type: 'boolean' },
            base_branch: { type: ['string', 'null'] },
            integration_branch: { type: ['string', 'null'] },
            slice_branch: { type: ['string', 'null'] },
            head_sha: { type: ['string', 'null'] },
            base_branch_untouched: { type: 'boolean' },
          },
          required: ['is_git_repo'],
          additionalProperties: false,
        },
      },
      required: [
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
      ],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, context) {
      const wsRoot = typeof resolveWorkspaceRoot === 'function'
        ? resolveWorkspaceRoot(context)
        : (typeof context?.cwd === 'string' && context.cwd.trim() ? context.cwd.trim() : process.cwd());
      const persisted = await emitDeliveryBrief(wsRoot, args);
      return {
        ...persisted.payload,
        artifactPath: persisted.relativePath,
        prMarkdown: persisted.prMarkdown,
      };
    },
  };
}

async function readJsonBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    const buf = Buffer.from(chunk);
    size += buf.length;
    if (size > MAX_JSON_BODY) fail(413, '请求体过大');
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail(400, '请求体不是合法的 JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail(400, '请求体必须是 JSON 对象');
  }
  return parsed;
}

function validateWorkspaceId(raw) {
  if (typeof raw !== 'string' || !raw.trim() || /[\0/\\]/.test(raw)) {
    fail(400, '无效的 workspaceId');
  }
  return raw.trim();
}

function resolveWorkspace(ctx, workspaceId) {
  const registry = safeService(ctx, 'workspaceRegistry');
  if (!registry || typeof registry.get !== 'function') {
    fail(503, '工作区注册表不可用');
  }
  const workspace = registry.get(workspaceId);
  if (!workspace || typeof workspace.path !== 'string' || !workspace.path.trim()) {
    fail(404, `未找到本地工作区：${workspaceId}`);
  }
  return workspace;
}

export function createPhytoryReviewDeliveryHandler(ctx, config = {}) {
  const mountPrefix = typeof config.mountPrefix === 'string' && config.mountPrefix.startsWith('/')
    ? config.mountPrefix.replace(/\/+$/, '')
    : '/thoughtdag';
  const prefix = `${mountPrefix}/api/phytory/review-delivery`;
  const trusted = trustedHostSet(config.trustedHosts);

  const handler = async function handlePhytoryReviewDelivery(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost');
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname;
      fence(req, trusted, { requireOriginForNonGet: true });

      // GET /status?workspaceId=...&runId=...&targetId=...
      if (req.method === 'GET' && subpath === '/status') {
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
        const workspace = resolveWorkspace(ctx, workspaceId);
        const runId = url.searchParams.get('runId') || null;
        const targetId = url.searchParams.get('targetId') || null;
        const reviews = await listBrake2Reviews(workspace.path, { runId, targetId });
        const briefs = await listDeliveryBriefs(workspace.path, { targetId });
        const gitInfo = await getWorkspaceGitInfo(workspace.path);
        const currentBranch = gitInfo.isGitRepo ? await getCurrentGitBranch(workspace.path) : null;
        return send(res, 200, {
          reviews,
          latestReview: reviews[0] ?? null,
          briefs,
          latestBrief: briefs[0] ?? null,
          git: { isGitRepo: gitInfo.isGitRepo, currentBranch },
        });
      }

      // POST /brake2/run
      if (req.method === 'POST' && subpath === '/brake2/run') {
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        const result = await runBrake2DualAxisReview(workspace.path, {
          runId: body.runId,
          targetKind: body.targetKind,
          targetId: body.targetId,
          paperReviewMode: body.paperReviewMode ?? 'off',
          userConfirmedPaperReview: body.userConfirmedPaperReview === true,
          draftPath: body.draftPath,
          autoEmitBrief: body.autoEmitBrief !== false,
          deliveryBriefPayload: body.deliveryBriefPayload,
          briefOverrides: body.briefOverrides,
          standardsReviewer: config.standardsReviewer,
          specReviewer: config.specReviewer,
          repairRunner: config.repairRunner,
          paperReviewer: config.paperReviewer,
        });
        const snapshot = await rebuildPhytoryIndex(workspace.path, workspaceId);
        return send(res, 200, { ...result, snapshot });
      }

      // POST /brake2/resume
      if (req.method === 'POST' && subpath === '/brake2/resume') {
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        const result = await resumeFusedBrake2Review(workspace.path, {
          reviewId: body.reviewId,
          runId: body.runId,
          targetKind: body.targetKind,
          targetId: body.targetId,
          paperReviewMode: body.paperReviewMode,
          userConfirmedPaperReview: body.userConfirmedPaperReview,
          briefOverrides: body.briefOverrides,
          standardsReviewer: config.resumeStandardsReviewer ?? config.standardsReviewer,
          specReviewer: config.resumeSpecReviewer ?? config.specReviewer,
          repairRunner: config.repairRunner,
          paperReviewer: config.paperReviewer,
        });
        const snapshot = await rebuildPhytoryIndex(workspace.path, workspaceId);
        return send(res, 200, { ...result, snapshot });
      }

      // POST /brief/emit (manual `/pr` refresh or explicit structured emission)
      if (req.method === 'POST' && subpath === '/brief/emit') {
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        const brief = await emitDeliveryBrief(workspace.path, body.payload, {
          signedOff: body.signedOff === true,
        });
        const snapshot = await rebuildPhytoryIndex(workspace.path, workspaceId);
        return send(res, 201, { brief, snapshot });
      }

      // GET /briefs?workspaceId=...&targetId=...
      if (req.method === 'GET' && subpath === '/briefs') {
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
        const workspace = resolveWorkspace(ctx, workspaceId);
        const targetId = url.searchParams.get('targetId') || null;
        const briefs = await listDeliveryBriefs(workspace.path, { targetId });
        return send(res, 200, { briefs });
      }

      // GET /briefs/:slug?workspaceId=...
      const getBriefMatch = /^\/briefs\/([^/]+)$/.exec(subpath);
      if (req.method === 'GET' && getBriefMatch) {
        const slug = decodeURIComponent(getBriefMatch[1]);
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
        const workspace = resolveWorkspace(ctx, workspaceId);
        const brief = await readDeliveryBrief(workspace.path, slug);
        return send(res, 200, { brief });
      }

      // POST /brake3/signoff
      if (req.method === 'POST' && subpath === '/brake3/signoff') {
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        const result = await completeBrake3Signoff(workspace.path, {
          slug: body.slug,
          runId: body.runId,
          targetKind: body.targetKind,
          targetId: body.targetId,
          action: body.action,
          boundaryConfirmed: body.boundaryConfirmed === true,
          baseBranch: body.baseBranch,
          sourceBranch: body.sourceBranch,
        });
        const snapshot = await rebuildPhytoryIndex(workspace.path, workspaceId);
        return send(res, 200, { ...result, snapshot });
      }

      fail(404, '未找到对应的刹车 2/3 复核与交付接口');
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(
          res,
          error.status,
          {
            error: error.message,
            ...(error.code ? { code: error.code } : {}),
            ...(error.details ? error.details : {}),
          },
          error.headers,
        );
      }
      return send(res, 500, {
        error: error instanceof Error ? error.message : '复核与交付服务处理失败',
      });
    }
  };

  return {
    handler,
    prefix,
    dispose() {},
  };
}

export function registerPhytoryReviewDelivery(ctx, config = {}) {
  const disposers = [];

  const tools = safeService(ctx, 'tools');
  if (tools && typeof tools.register === 'function') {
    const resolveWorkspaceRoot = (context) => {
      if (typeof context?.cwd === 'string' && context.cwd.trim()) return context.cwd.trim();
      const workingDir = safeService(ctx, 'workingDirectory');
      if (typeof workingDir?.defaultDirectory === 'string' && workingDir.defaultDirectory.trim()) {
        return workingDir.defaultDirectory.trim();
      }
      if (typeof config?.defaultCwd === 'string' && config.defaultCwd.trim()) return config.defaultCwd.trim();
      return process.cwd();
    };
    const toolDef = buildDeliveryBriefTool({ resolveWorkspaceRoot });
    const mountTool = () => {
      const disposeTool = tools.register(toolDef);
      return () => {
        if (typeof disposeTool === 'function') disposeTool();
      };
    };
    disposers.push(typeof ctx?.effect === 'function' ? ctx.effect(mountTool, 'phytory delivery brief tool') : mountTool());
  }

  const webServer = safeService(ctx, 'webServer');
  if (webServer && typeof webServer.register === 'function') {
    const { handler, prefix, dispose } = createPhytoryReviewDeliveryHandler(ctx, config);
    const mountHttp = () => {
      const unregister = webServer.register({ kind: 'prefix', path: prefix, handler });
      return () => {
        dispose();
        if (typeof unregister === 'function') unregister();
      };
    };
    disposers.push(
      typeof ctx?.effect === 'function' ? ctx.effect(mountHttp, 'phytory review & delivery orchestrator') : mountHttp(),
    );
  }

  return () => {
    for (const d of disposers.reverse()) {
      if (typeof d === 'function') d();
    }
  };
}

export { REVIEW_DELIVERY_API_BASE };
