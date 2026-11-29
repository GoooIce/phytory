/**
 * Host store & local sandbox orchestrator for `/software-factory` Factory Blueprints
 * (Spec #33, Ticket #51, ADR-0004, ADR-0006).
 *
 * Mounts at `/thoughtdag/api/phytory-factory/*`.
 * Guarantees:
 *   - Persists blueprints to `.phytory/artifacts/factories/<factory-slug>.md` (YAML Frontmatter + Markdown)
 *     with local single-machine default slots and lossless unknown fields / `extensions.<packId>`
 *   - Hard Gate 1: blocks leaving `draft` until five questions, entry-source duplicate-ticket prevention,
 *     all Three Brakes, retry cap `<= 2`, and `user-only` skill redline pass
 *   - Hard Gate 2: enforces `Start slow` staged activation (`draft -> readonly_or_draft_branch -> gated_write_brake3`),
 *     forbids brakeless direct writes, and ALWAYS pauses sensitive writes (`base_branch` / `raw_data` / `external_submission`)
 *     at Brake 3 human re-entry presenting a compact `decision-brief/1`
 *   - One-shot stateless sandbox runs isolated under `.phytory/runtime/runs/factory-<slug>-<runId>/`
 *     with anti-reentrancy lock `.phytory/runtime/locks/factory-<id>.lock` (`O_CREAT | O_EXCL`)
 *   - Shares the `<= 2` background concurrency pool, 2-consecutive-failure auto-pause circuit breaker,
 *     and topbar global emergency stop via `phytory-bg-guard.mjs`
 *   - Declarative external executor template export + `/wizard` preset for Docker / Snakemake /
 *     Nextflow / Slurm / GitHub Actions (host never acts as a cluster scheduler)
 *   - Domain-pack `factoryTemplates` instantiation forces `draft` status & `draft` stage with zero silent activation
 *   - Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002)
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, open, readdir, readFile, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  parseMarkdownFrontmatter,
  serializeMarkdownFrontmatter,
} from '../../packages/workbench-protocols/src/frontmatter.mjs';
import { createDecisionBrief } from '../../packages/workbench-protocols/src/phytory-chief-contract.mjs';
import {
  FACTORY_EXTERNAL_EXECUTORS,
  buildFactoryActivationBoundarySummary,
  buildFactoryPipelineGraph,
  evaluateFactoryFiveQuestionsGate,
  evaluateFactoryRunWriteGate,
  evaluateStartSlowTransition,
  factoryBlueprintNodeId,
  factoryLockFileName,
  factoryLockRelativePath,
  instantiateDomainPackFactoryTemplate,
  normalizeFactoryBlueprint,
  phytoryFactoryBasePath,
  renderExternalExecutorTemplate,
  validateDomainPackFactoryTemplate,
  validateFactoryFrontmatter,
} from '../../packages/workbench-protocols/src/phytory-factory-contract.mjs';
import { redactSensitiveText } from '../../packages/workbench-protocols/src/phytory-handoff-contract.mjs';
import {
  DUAL_AXIS_COLUMN_ORDER,
  validateDualAxisCodeReviewColumns,
} from '../../packages/workbench-protocols/src/phytory-review-delivery-contract.mjs';
import { hasSensitiveContent } from '../../packages/workbench-protocols/src/redaction.mjs';
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs';
import { getOrCreateSharedBackgroundGuard } from './phytory-bg-guard.mjs';
import { runBrake1Guardrails } from './phytory-brake1.mjs';
import { appendChiefDecisionBrief } from './phytory-chief.mjs';
import { runBrake2DualAxisReview } from './phytory-review-delivery.mjs';
import {
  assertSafeWorkspacePath,
  atomicWriteText,
  initPhytoryWorkspace,
  isPhytoryInitialized,
  withSerialLock,
} from './phytory-store.mjs';

const MAX_JSON_BODY = 512 * 1024;
const FACTORY_RUNTIME_STATE_PARTS = ['.phytory', 'runtime', 'factories', 'state.json'];
const MAX_FACTORY_RUNS = 24;
const MAX_DEDUP_KEYS = 200;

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

async function ensureWorkspaceInitialized(workspacePath) {
  if (!isPhytoryInitialized(workspacePath)) {
    await initPhytoryWorkspace(workspacePath);
  }
}

async function readFactoryRuntimeState(workspacePath) {
  const { workspaceReal, targetPath } = await assertSafeWorkspacePath(workspacePath, FACTORY_RUNTIME_STATE_PARTS);
  if (!existsSync(targetPath)) {
    return {
      workspaceReal,
      runtime: { version: 1, lastSeenAt: new Date().toISOString(), factories: {} },
    };
  }
  try {
    const parsed = JSON.parse(await readFile(targetPath, 'utf8'));
    if (parsed && typeof parsed === 'object') {
      return {
        workspaceReal,
        runtime: {
          version: 1,
          lastSeenAt: typeof parsed.lastSeenAt === 'string' ? parsed.lastSeenAt : new Date().toISOString(),
          factories: parsed.factories && typeof parsed.factories === 'object' ? parsed.factories : {},
        },
      };
    }
  } catch {
    // Rebuildable runtime state
  }
  return {
    workspaceReal,
    runtime: { version: 1, lastSeenAt: new Date().toISOString(), factories: {} },
  };
}

async function saveFactoryRuntimeState(workspaceReal, runtime) {
  runtime.lastSeenAt = new Date().toISOString();
  await atomicWriteText(workspaceReal, FACTORY_RUNTIME_STATE_PARTS, JSON.stringify(runtime, null, 2));
}

function defaultFactoryBody(spec, description = '') {
  const descBlock = typeof description === 'string' && description.trim()
    ? `${redactSensitiveText(description.trim()).text}\n\n`
    : '';
  const entryLines = (spec.entry_sources ?? []).length > 0
    ? spec.entry_sources.map(
        (src) => `- **${src.id}**（\`${src.kind}\` · \`${src.source}\`）：防重入键 \`${src.dedup_key || '待填写'}\` — ${src.duplicate_prevention || '待补全防重复建单说明'}`,
      )
    : ['- 待配置入口源及防重复建单规则'];

  const extLines = (spec.external_executors ?? []).length > 0
    ? spec.external_executors.map(
        (ext) => `- \`${ext.kind}\`（声明式桥接 · 幂等键 \`${ext.idempotency_key}\`，宿主不充当集群调度器）`,
      )
    : ['- 当前仅使用本地单机默认槽位；需要对接 Docker / Snakemake / Nextflow / Slurm / GitHub Actions 时，可声明式导出模板或打开 `/wizard`。'];

  return [
    `# ${spec.title}`,
    '',
    descBlock.trim(),
    '## 本地单机默认槽位',
    '',
    `- Tracker：\`${spec.local_slots.tracker}\``,
    `- 仓 / 目录：\`${spec.local_slots.repository}\``,
    `- Runner：\`${spec.local_slots.runner}\`（一次性无状态 Fresh 沙箱会话）`,
    `- 可观测性：\`${spec.local_slots.observability}\``,
    '',
    '## 五问完备性清单',
    '',
    `1. **触发源**：${spec.five_questions.trigger_source || '待补全'}`,
    `2. **读写边界**：${spec.five_questions.read_write_boundary || '待补全'}`,
    `3. **下游产出**：${spec.five_questions.downstream_outputs || '待补全'}`,
    `4. **人类重入点**：${spec.five_questions.human_reentry_point || '待补全'}`,
    `5. **防重入幂等键**：${spec.five_questions.idempotency_key || '待补全'}`,
    '',
    '## 入口源与防重复建单校验',
    '',
    ...entryLines,
    '',
    '## 三道刹车与 Start slow 门禁',
    '',
    `- 刹车 1（确定性门禁）：${spec.three_brakes.brake1.enabled ? `已启用（${spec.three_brakes.brake1.checks.join('；') || '待补全校验项'}）` : '未启用'}`,
    `- 刹车 2（冷眼独立复核）：${spec.three_brakes.brake2.enabled ? '已启用 Standards / Spec 双轴复核' : '未启用'}`,
    `- 刹车 3（人类重入决策简报）：${spec.three_brakes.brake3.enabled ? '已启用；写主干、改数据或外部提交必停待批' : '未启用'}`,
    `- 重试上限：≤ ${spec.retry_limit} 轮；与 /loop-me 共享后台并发上限 ≤ 2，连续失败 2 次自动暂停熔断。`,
    '',
    '## 外部执行器声明式桥接',
    '',
    ...extLines,
    '',
  ].filter((line, idx, arr) => !(line === '' && idx > 0 && arr[idx - 1] === '')).join('\n');
}

function buildFactoryCardRecord({ workspaceId, workspaceReal, spec, body, runtimeEntry = {}, guardState = null }) {
  const lockName = factoryLockFileName(spec.id);
  const lockRel = factoryLockRelativePath(spec.id);
  const lockHeld = existsSync(`${workspaceReal}/.phytory/runtime/locks/${lockName}`);
  const breaker = guardState?.circuitBreakers?.[spec.id] ?? null;
  const runs = Array.isArray(runtimeEntry.runs) ? runtimeEntry.runs : [];
  const latestRun = runs[0] ?? null;
  const pendingBrake3Run = runs.find((r) => r.status === 'awaiting_brake3') ?? null;
  const gate = evaluateFactoryFiveQuestionsGate(spec);
  const pipelineGraph = buildFactoryPipelineGraph(spec, { latestRun });

  return {
    id: spec.id,
    slug: spec.slug,
    nodeId: factoryBlueprintNodeId(workspaceId, spec.slug),
    workspaceId,
    relativePath: `.phytory/artifacts/factories/${spec.slug}.md`,
    spec,
    body: body ?? '',
    gate,
    pipelineGraph,
    completedReadonlyRuns: Number(runtimeEntry.completedReadonlyRuns) || 0,
    consecutiveFailures: breaker ? breaker.consecutiveFailures : (Number(runtimeEntry.consecutiveFailures) || 0),
    circuitBreakerOpen: breaker ? breaker.tripped === true : (runtimeEntry.circuitBreakerOpen === true),
    lockHeld,
    lockPath: lockRel,
    pendingBrake3Run,
    latestRun,
    runs,
    exportedTemplates: Array.isArray(runtimeEntry.exportedTemplates) ? runtimeEntry.exportedTemplates : [],
    updatedAt: spec.updated_at ?? new Date().toISOString(),
  };
}

async function writeFactorySpecFile(workspaceReal, spec, body) {
  const markdown = serializeMarkdownFrontmatter(spec, body);
  await atomicWriteText(workspaceReal, ['.phytory', 'artifacts', 'factories', `${spec.slug}.md`], markdown);
}

/**
 * Scan all persisted Factory Blueprints under `.phytory/artifacts/factories/*.md`.
 */
export async function scanWorkspaceFactories(workspacePath, workspaceId, guardState = null) {
  await ensureWorkspaceInitialized(workspacePath);
  const { workspaceReal, targetPath: factoriesDir } = await assertSafeWorkspacePath(
    workspacePath,
    ['.phytory', 'artifacts', 'factories'],
  );
  const { runtime } = await readFactoryRuntimeState(workspaceReal);
  const entries = await readdir(factoriesDir, { withFileTypes: true }).catch(() => []);
  const factories = [];
  const parseErrors = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const slug = entry.name.slice(0, -3);
    const relPath = `.phytory/artifacts/factories/${entry.name}`;
    try {
      const { targetPath } = await assertSafeWorkspacePath(
        workspaceReal,
        ['.phytory', 'artifacts', 'factories', entry.name],
      );
      const raw = await readFile(targetPath, 'utf8');
      const parsed = parseMarkdownFrontmatter(raw);
      if (!parsed.ok) {
        parseErrors.push({ relativePath: relPath, message: parsed.error || 'Frontmatter 解析失败' });
        continue;
      }
      const normalized = normalizeFactoryBlueprint({
        ...parsed.frontmatter,
        slug: parsed.frontmatter.slug || slug,
      });
      const check = validateFactoryFrontmatter(normalized);
      if (!check.ok) {
        parseErrors.push({ relativePath: relPath, message: check.error });
        continue;
      }
      factories.push(buildFactoryCardRecord({
        workspaceId,
        workspaceReal,
        spec: normalized,
        body: parsed.body,
        runtimeEntry: runtime.factories[normalized.id] ?? {},
        guardState,
      }));
    } catch (error) {
      parseErrors.push({
        relativePath: relPath,
        message: error instanceof Error ? error.message : '读取工厂蓝图失败',
      });
    }
  }

  factories.sort((a, b) => a.slug.localeCompare(b.slug));
  return { workspaceReal, factories, parseErrors, runtime };
}

/**
 * Acquire anti-reentrancy lock `.phytory/runtime/locks/factory-<id>.lock` via `O_CREAT | O_EXCL`.
 */
async function acquireFactoryLock(workspaceReal, factoryId, runId) {
  const lockName = factoryLockFileName(factoryId);
  const lockRel = factoryLockRelativePath(factoryId);
  const { targetPath: lockAbs } = await assertSafeWorkspacePath(workspaceReal, ['.phytory', 'runtime', 'locks', lockName]);
  await mkdir(dirname(lockAbs), { recursive: true });
  let handle;
  try {
    handle = await open(lockAbs, 'wx', 0o600);
    await handle.writeFile(JSON.stringify({
      factoryId,
      runId,
      pid: process.pid,
      acquiredAt: new Date().toISOString(),
    }, null, 2));
    await handle.sync().catch(() => {});
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      const err = new HostRouteError(409, `工厂蓝图 ${factoryId} 正在运行中，已通过防重入锁（${lockRel}）阻止重复执行。`);
      err.code = 'FACTORY_LOCK_BUSY';
      throw err;
    }
    throw error;
  } finally {
    await handle?.close().catch(() => {});
  }

  let released = false;
  return {
    lockAbsolutePath: lockAbs,
    lockRelativePath: lockRel,
    release: async () => {
      if (released) return;
      released = true;
      await unlink(lockAbs).catch(() => {});
    },
  };
}

function collectConfiguredPackFactoryTemplates(config = {}) {
  const extensions = Array.isArray(config.domainExtensions) ? config.domainExtensions : [];
  const out = [];
  for (const ext of extensions) {
    if (!ext || typeof ext !== 'object') continue;
    const packId = typeof ext.id === 'string' ? ext.id : null;
    const packName = typeof ext.name === 'string' ? ext.name : packId;
    const templates = Array.isArray(ext.factoryTemplates)
      ? ext.factoryTemplates
      : (Array.isArray(ext.descriptor?.factoryTemplates) ? ext.descriptor.factoryTemplates : []);
    if (!packId || templates.length === 0) continue;
    for (const tpl of templates) {
      const check = validateDomainPackFactoryTemplate(tpl, packId);
      if (!check.ok) continue;
      out.push({
        packId,
        packName,
        template: {
          ...structuredClone(tpl),
          status: 'draft',
          activation_stage: 'draft',
        },
      });
    }
  }
  return out;
}

async function defaultLocalFactorySandboxRunner({
  blueprint,
  workspaceReal,
  workspaceId,
  sandboxRelDir,
  sandboxAbs,
  triggerInput,
  signal,
}) {
  if (signal?.aborted) {
    throw new Error('工厂运行已被全局急停中止');
  }
  if (typeof triggerInput.simulateFailure === 'string' && triggerInput.simulateFailure.trim()) {
    throw new Error(triggerInput.simulateFailure.trim());
  }

  const reportPayload = {
    factoryId: blueprint.id,
    slug: blueprint.slug,
    stage: blueprint.activation_stage,
    writeTarget: triggerInput.writeTarget || 'readonly',
    idempotencyKey: blueprint.five_questions.idempotency_key,
    sandboxDir: sandboxRelDir,
    brake1Profile: blueprint.three_brakes?.brake1?.profile || 'research',
    brake1CheckCount: Array.isArray(blueprint.three_brakes?.brake1?.checks)
      ? blueprint.three_brakes.brake1.checks.length
      : 0,
    ...(typeof triggerInput.artifactNote === 'string' && triggerInput.artifactNote.trim()
      ? { artifactNote: triggerInput.artifactNote }
      : {}),
    executedAt: new Date().toISOString(),
  };
  const reportText = JSON.stringify(reportPayload, null, 2);
  await atomicWriteText(
    workspaceReal,
    [...sandboxRelDir.split('/'), 'sandbox-result.json'],
    reportText,
  );

  // Real Brake 1 deterministic guardrails inside the isolated sandbox directory
  const rawProfile = blueprint.three_brakes?.brake1?.profile;
  const brake1Profile = rawProfile === 'code' || rawProfile === 'hybrid' ? rawProfile : 'research';
  const brake1Result = await runBrake1Guardrails({
    workspaceRoot: workspaceReal,
    sliceCwd: sandboxAbs,
    profile: brake1Profile,
    codeChecks: Array.isArray(triggerInput.codeChecks) ? triggerInput.codeChecks : [],
    researchChecks: {
      outputPaths: Array.isArray(triggerInput.outputPaths) && triggerInput.outputPaths.length > 0
        ? triggerInput.outputPaths
        : ['sandbox-result.json'],
      dataChecksums: Array.isArray(triggerInput.dataChecksums) ? triggerInput.dataChecksums : [],
      scientificPrediction: triggerInput.scientificPrediction ?? { required: false },
    },
    workspaceChecksEnabled: triggerInput.workspaceChecksEnabled !== false,
    domainValidators: Array.isArray(triggerInput.domainValidators) ? triggerInput.domainValidators : [],
  });

  if (!brake1Result.passed || brake1Result.status !== 'pass') {
    const detail = brake1Result.failureLogs?.length
      ? brake1Result.failureLogs.join('；')
      : (brake1Result.summary || '确定性门禁未通过');
    throw new Error(`[BRAKE1_FAILED] 刹车 1 确定性门禁失败：${detail}`);
  }

  const brake1Summary = brake1Result.summary
    || `刹车 1 确定性门禁通过（${brake1Result.checks.length} 项校验全绿）`;

  // Real Brake 2 dual-axis independent review
  let brake2Summary = '刹车 2 冷眼双轴独立复核通过';
  let standardsSummary = '通过（无敏感信息泄露或本地隔离违规）';
  let specSummary = '通过（符合五问门禁与蓝图读写边界）';
  let brake2ReviewId = null;

  if (blueprint.three_brakes?.brake2?.enabled !== false) {
    if (typeof triggerInput.targetWorkItemId === 'string' && triggerInput.targetWorkItemId.trim()) {
      const reviewRes = await runBrake2DualAxisReview(workspaceReal, {
        targetId: triggerInput.targetWorkItemId.trim(),
        workspaceId,
        ...(typeof triggerInput.standardsReviewer === 'function' ? { standardsReviewer: triggerInput.standardsReviewer } : {}),
        ...(typeof triggerInput.specReviewer === 'function' ? { specReviewer: triggerInput.specReviewer } : {}),
      });
      brake2ReviewId = reviewRes?.review?.reviewId ?? null;
      if (reviewRes?.review?.status !== 'pass') {
        throw new Error(
          `[BRAKE2_FAILED] 刹车 2 冷眼双轴复核未通过（status=${reviewRes?.review?.status ?? 'unknown'}）`,
        );
      }
      standardsSummary = reviewRes.review.latestColumns?.standardsAxis?.summary || standardsSummary;
      specSummary = reviewRes.review.latestColumns?.specAxis?.summary || specSummary;
      brake2Summary = `冷眼双轴独立复核通过（reviewId=${brake2ReviewId}）`;
    } else {
      const runTag = randomUUID().slice(0, 8);
      const standardsFn = typeof triggerInput.standardsReviewer === 'function'
        ? triggerInput.standardsReviewer
        : async () => {
            const findings = [];
            if (hasSensitiveContent(reportText, { workspacePath: workspaceReal })) {
              findings.push({ severity: 'blocking', message: '沙箱产物包含未脱敏敏感信息或本机绝对路径' });
            }
            return {
              axis: 'standards',
              freshContext: true,
              inheritedImplementationContext: false,
              sessionId: `fresh-factory-standards-${runTag}`,
              status: findings.length === 0 ? 'pass' : 'fail',
              summary: findings.length === 0
                ? '通过（脱敏检查与本地隔离红线均通过）'
                : findings.map((f) => f.message).join('；'),
              findings,
            };
          };
      const specFn = typeof triggerInput.specReviewer === 'function'
        ? triggerInput.specReviewer
        : async () => {
            const gate = evaluateFactoryFiveQuestionsGate(blueprint);
            const findings = [];
            if (!gate.passed) {
              findings.push({ severity: 'blocking', message: '工厂蓝图五问门禁未完整满足' });
            }
            if (!reportPayload.idempotencyKey) {
              findings.push({ severity: 'blocking', message: '沙箱产物缺少幂等键记录' });
            }
            return {
              axis: 'spec',
              freshContext: true,
              inheritedImplementationContext: false,
              sessionId: `fresh-factory-spec-${runTag}`,
              status: findings.length === 0 ? 'pass' : 'fail',
              summary: findings.length === 0
                ? '通过（符合蓝图五问门禁、幂等键与读写边界约定）'
                : findings.map((f) => f.message).join('；'),
              findings,
            };
          };

      const [standardsAxis, specAxis] = await Promise.all([
        Promise.resolve().then(() => standardsFn({ blueprint, workspaceReal, sandboxAbs, reportPayload })),
        Promise.resolve().then(() => specFn({ blueprint, workspaceReal, sandboxAbs, reportPayload })),
      ]);

      const validated = validateDualAxisCodeReviewColumns({
        columnOrder: DUAL_AXIS_COLUMN_ORDER,
        merged: false,
        standardsAxis,
        specAxis,
      });
      if (!validated.ok) {
        throw new Error(`[BRAKE2_FAILED] 刹车 2 双轴结构校验失败：${validated.error}`);
      }
      if (standardsAxis.status !== 'pass' || specAxis.status !== 'pass') {
        const failedAxes = [];
        if (standardsAxis.status !== 'pass') failedAxes.push(`Standards 轴：${standardsAxis.summary}`);
        if (specAxis.status !== 'pass') failedAxes.push(`Spec 轴：${specAxis.summary}`);
        throw new Error(`[BRAKE2_FAILED] 刹车 2 冷眼双轴复核未通过：${failedAxes.join('；')}`);
      }
      standardsSummary = standardsAxis.summary || standardsSummary;
      specSummary = specAxis.summary || specSummary;
      brake2Summary = '冷眼双轴独立复核通过（Standards 轴与 Spec 轴均无阻断项）';
    }
  }

  return {
    brake1Summary,
    brake1Checks: brake1Result.checks,
    brake2ReviewId,
    brake2Summary,
    standards: standardsSummary,
    spec: specSummary,
    artifactPath: `${sandboxRelDir}/sandbox-result.json`,
  };
}

export function createPhytoryFactoryHandler(ctx, config = {}) {
  const prefix = phytoryFactoryBasePath(config.mountPrefix);
  const trusted = trustedHostSet(config.trustedHosts);
  const guard = getOrCreateSharedBackgroundGuard(ctx, config);
  const sandboxRunner = typeof config.sandboxRunner === 'function'
    ? config.sandboxRunner
    : defaultLocalFactorySandboxRunner;

  const knownWorkspaces = new Map();
  const rememberWorkspace = (workspaceId, workspacePath) => {
    if (workspaceId && workspacePath) knownWorkspaces.set(workspaceId, workspacePath);
  };

  const pauseFactoryOnDisk = async (workspacePath, workspaceId, factoryId, { tripped = false, errorMsg = null } = {}) => {
    return withSerialLock(`factory:${workspacePath}`, async () => {
      const { workspaceReal, factories, runtime } = await scanWorkspaceFactories(workspacePath, workspaceId, guard.getState());
      const target = factories.find((f) => f.id === factoryId || f.slug === factoryId);
      if (!target) return null;
      const nextSpec = {
        ...target.spec,
        status: 'paused',
        updated_at: new Date().toISOString(),
      };
      await writeFactorySpecFile(workspaceReal, nextSpec, target.body);
      const prevRt = runtime.factories[target.id] ?? {};
      runtime.factories[target.id] = {
        ...prevRt,
        circuitBreakerOpen: tripped ? true : Boolean(prevRt.circuitBreakerOpen),
        ...(errorMsg ? { lastError: errorMsg } : {}),
      };
      await saveFactoryRuntimeState(workspaceReal, runtime);
      return buildFactoryCardRecord({
        workspaceId,
        workspaceReal,
        spec: nextSpec,
        body: target.body,
        runtimeEntry: runtime.factories[target.id],
        guardState: guard.getState(),
      });
    });
  };

  // Register circuit-breaker hook -> auto-pause factory blueprint on disk after 2 consecutive failures
  const unsubBreaker = guard.registerCircuitBreakerHook(async ({ sourceId, kind, workspaceId, reason }) => {
    if (kind !== 'factory-run') return;
    const wsPath = workspaceId ? knownWorkspaces.get(workspaceId) : null;
    if (wsPath) {
      await pauseFactoryOnDisk(wsPath, workspaceId, sourceId, { tripped: true, errorMsg: reason }).catch(() => {});
      return;
    }
    for (const [wsId, path] of knownWorkspaces.entries()) {
      const paused = await pauseFactoryOnDisk(path, wsId, sourceId, { tripped: true, errorMsg: reason }).catch(() => null);
      if (paused) break;
    }
  });

  // Register global emergency stop hook -> pause ALL active factory blueprints across workspaces immediately
  const unsubStop = guard.registerStopHook(async ({ reason }) => {
    const pausedFactoryIds = [];
    for (const [wsId, wsPath] of knownWorkspaces.entries()) {
      try {
        const { factories } = await scanWorkspaceFactories(wsPath, wsId, guard.getState());
        for (const bp of factories) {
          if (bp.spec.status === 'active') {
            await pauseFactoryOnDisk(wsPath, wsId, bp.id, { errorMsg: reason });
            pausedFactoryIds.push(bp.id);
          }
        }
      } catch {
        // Best-effort pause across workspaces
      }
    }
    return { pausedFactoryIds };
  });

  const executeFactorySandboxRun = async ({ workspacePath, workspaceId, factoryId, triggerInput = {} }) => {
    rememberWorkspace(workspaceId, workspacePath);
    const { workspaceReal, factories, runtime } = await scanWorkspaceFactories(workspacePath, workspaceId, guard.getState());
    const target = factories.find((f) => f.id === factoryId || f.slug === factoryId);
    if (!target) fail(404, `未找到自动化工厂蓝图：${factoryId}`);

    // Re-check Five-Question & Three Brakes gate before running
    const gate = evaluateFactoryFiveQuestionsGate(target.spec);
    if (!gate.passed) {
      const err = new HostRouteError(409, `工厂蓝图尚未通过五问完备性与三道刹车校验：${gate.reasons[0] || '存在缺项'}`);
      err.code = 'FACTORY_GATE_INCOMPLETE';
      err.details = { gate };
      throw err;
    }

    if (target.spec.status !== 'active') {
      const err = new HostRouteError(
        409,
        `工厂蓝图「${target.spec.title}」当前处于 ${target.spec.status} 状态，请先通过 Start slow 边界确认后再运行。`,
      );
      err.code = 'FACTORY_NOT_ACTIVE';
      throw err;
    }

    // Check write gate (forbids skipBrakes and sensitive writes during Stage 1)
    const writeTarget = typeof triggerInput.writeTarget === 'string' && triggerInput.writeTarget.trim()
      ? triggerInput.writeTarget.trim()
      : 'readonly';
    const writeGate = evaluateFactoryRunWriteGate(target.spec, {
      writeTarget,
      skipBrakes: triggerInput.skipBrakes === true,
    });
    if (!writeGate.allowed) {
      const status = writeGate.code === 'BRAKELESS_WRITE_FORBIDDEN' ? 403 : 409;
      const err = new HostRouteError(status, writeGate.message);
      err.code = writeGate.code;
      throw err;
    }

    // Per-entry duplicate-ticket prevention check
    const entrySourceId = typeof triggerInput.entrySourceId === 'string' && triggerInput.entrySourceId.trim()
      ? triggerInput.entrySourceId.trim()
      : (target.spec.entry_sources[0]?.id ?? null);
    const rawDedupKey = typeof triggerInput.dedupKey === 'string' && triggerInput.dedupKey.trim()
      ? triggerInput.dedupKey.trim()
      : null;
    const compositeDedupKey = rawDedupKey ? `${entrySourceId || 'default'}:${rawDedupKey}` : null;

    const prevRt = runtime.factories[target.id] ?? {};
    const seenKeys = Array.isArray(prevRt.seenDedupKeys) ? prevRt.seenDedupKeys : [];
    if (compositeDedupKey && seenKeys.includes(compositeDedupKey)) {
      const existingRun = (Array.isArray(prevRt.runs) ? prevRt.runs : [])
        .find((r) => r.dedupKey === compositeDedupKey) ?? null;
      return {
        runId: existingRun?.runId ?? null,
        deduplicated: true,
        status: 'deduplicated',
        run: existingRun,
        circuitBreakerTripped: false,
        factory: target,
        bgGuardState: guard.getState(),
      };
    }

    const runId = `frun-${randomUUID().slice(0, 10)}`;
    const sandboxRelDir = `.phytory/runtime/runs/factory-${target.slug}-${runId}`;
    const lock = await acquireFactoryLock(workspaceReal, target.id, runId);

    const scheduled = guard.scheduleRun({
      kind: 'factory-run',
      sourceId: target.id,
      workspaceId,
      label: target.spec.title,
      idempotencyKey: compositeDedupKey ? `${workspaceId}:${target.id}:${compositeDedupKey}` : null,
      timeoutMs: Number.isFinite(triggerInput.timeoutMs) ? Number(triggerInput.timeoutMs) : null,
      pointers: [{ label: '工厂蓝图', ref: target.relativePath, kind: 'artifact' }],
      execute: async ({ signal }) => {
        try {
          const { targetPath: sandboxAbs } = await assertSafeWorkspacePath(
            workspaceReal,
            sandboxRelDir.split('/'),
          );
          await mkdir(sandboxAbs, { recursive: true });
          const out = await sandboxRunner({
            blueprint: target.spec,
            workspacePath,
            workspaceReal,
            workspaceId,
            sandboxRelDir,
            sandboxAbs,
            triggerInput: { ...triggerInput, writeTarget },
            signal,
          });
          return out;
        } finally {
          await lock.release();
        }
      },
    });

    if (!scheduled.accepted) {
      await lock.release();
      const err = new HostRouteError(409, scheduled.message || '后台护栏已阻断本次工厂运行');
      err.code = scheduled.code;
      throw err;
    }

    if (scheduled.deduplicated) {
      await lock.release();
    }

    const outcome = await scheduled.completion;
    const nowIso = new Date().toISOString();

    let runRecord;
    if (outcome.status === 'completed') {
      const needsBrake3 = writeGate.mustPauseAtBrake3 === true;
      const resultObj = outcome.result && typeof outcome.result === 'object' ? outcome.result : {};
      const brief = createDecisionBrief({
        source: 'factory-blueprint',
        sourceId: target.id,
        title: needsBrake3
          ? `刹车 3 待批：${target.spec.title}（${writeTarget}）`
          : `沙箱试跑完成：${target.spec.title}`,
        status: needsBrake3 ? 'needs-decision' : 'ready',
        headline: needsBrake3
          ? `一次性沙箱已通过刹车 1 与刹车 2，但写入目标「${writeTarget}」已强制停在刹车 3 人类重入点，等待你人工批准。`
          : `已在隔离沙箱完成受控试跑并通过刹车 1 与刹车 2（仅产出只读或草案/分支结果，未触碰主干与原始数据）。`,
        findings: [
          resultObj.brake1Summary || '刹车 1 确定性门禁通过',
          resultObj.brake2Summary || '刹车 2 冷眼双轴独立复核通过',
          needsBrake3
            ? `写态门控：目标「${writeTarget}」未发生静默直写，等待刹车 3 人工签收。`
            : `Start slow 阶段：${target.spec.activation_stage}，未修改基础分支与原始数据。`,
        ],
        decisionsNeeded: needsBrake3
          ? [
              {
                id: `brake3-${runId}`,
                prompt: `是否批准将本次沙箱产物放行至「${writeTarget}」？`,
                recommended: '核对刹车 1/2 证据指针后点击批准或退回',
                options: ['批准放行', '退回修改'],
                targetSkill: null,
                actionKind: 'factory-brake3-decision',
              },
            ]
          : [],
        pointers: [
          { label: '工厂蓝图', ref: target.relativePath, kind: 'artifact' },
          { label: '沙箱产物', ref: resultObj.artifactPath || sandboxRelDir, kind: 'artifact' },
        ],
      });

      runRecord = {
        runId,
        factoryId: target.id,
        stage: target.spec.activation_stage,
        writeTarget,
        entrySourceId,
        dedupKey: compositeDedupKey,
        sandboxDir: sandboxRelDir,
        status: needsBrake3 ? 'awaiting_brake3' : 'completed',
        brakes: {
          brake1: { status: 'passed', summary: resultObj.brake1Summary || '确定性门禁通过' },
          brake2: {
            status: 'passed',
            summary: resultObj.brake2Summary || '冷眼独立双轴复核通过',
            standards: resultObj.standards || '通过',
            spec: resultObj.spec || '通过',
          },
          brake3: {
            status: needsBrake3 ? 'awaiting_human' : 'not_required_stage1',
            summary: needsBrake3 ? '等待人类重入决策简报审批' : 'Start slow 第一阶段仅只读/草案产出，无需写主干放行',
            decision: null,
            decidedAt: null,
          },
        },
        brief,
        error: null,
        startedAt: nowIso,
        finishedAt: needsBrake3 ? null : nowIso,
      };
    } else {
      const isBrake2Failure = typeof outcome.error === 'string' && outcome.error.includes('[BRAKE2_FAILED]');
      runRecord = {
        runId,
        factoryId: target.id,
        stage: target.spec.activation_stage,
        writeTarget,
        entrySourceId,
        dedupKey: compositeDedupKey,
        sandboxDir: sandboxRelDir,
        status: 'failed',
        brakes: {
          brake1: isBrake2Failure
            ? { status: 'passed', summary: '刹车 1 确定性门禁通过' }
            : { status: 'failed', summary: outcome.error || '沙箱运行失败' },
          brake2: isBrake2Failure
            ? { status: 'failed', summary: outcome.error || '刹车 2 冷眼双轴复核未通过' }
            : { status: 'skipped', summary: '刹车 1 未通过，跳过刹车 2' },
          brake3: { status: 'paused', summary: outcome.circuitBreakerTripped ? '已连续失败触发自动熔断暂停' : '等待排查' },
        },
        brief: outcome.alertBrief ?? null,
        error: outcome.error || '工厂沙箱运行失败',
        startedAt: nowIso,
        finishedAt: nowIso,
      };
    }

    const updatedFactory = await withSerialLock(`factory:${workspaceReal}`, async () => {
      const { factories: freshList, runtime: freshRt } = await scanWorkspaceFactories(workspaceReal, workspaceId, guard.getState());
      const current = freshList.find((f) => f.id === target.id) ?? target;
      const curEntry = freshRt.factories[target.id] ?? {};
      const prevRuns = Array.isArray(curEntry.runs) ? curEntry.runs : [];
      const prevDedup = Array.isArray(curEntry.seenDedupKeys) ? curEntry.seenDedupKeys : [];

      const nextDedup = outcome.status === 'completed' && compositeDedupKey && !prevDedup.includes(compositeDedupKey)
        ? [compositeDedupKey, ...prevDedup].slice(0, MAX_DEDUP_KEYS)
        : prevDedup;

      const incrementedReadonly = outcome.status === 'completed'
        && (writeTarget === 'readonly' || writeTarget === 'draft_branch')
        ? (Number(curEntry.completedReadonlyRuns) || 0) + 1
        : (Number(curEntry.completedReadonlyRuns) || 0);

      freshRt.factories[target.id] = {
        ...curEntry,
        completedReadonlyRuns: incrementedReadonly,
        consecutiveFailures: outcome.status === 'completed'
          ? 0
          : (outcome.consecutiveFailures ?? ((curEntry.consecutiveFailures ?? 0) + 1)),
        circuitBreakerOpen: outcome.circuitBreakerTripped === true || current.circuitBreakerOpen,
        seenDedupKeys: nextDedup,
        runs: [runRecord, ...prevRuns.filter((r) => r.runId !== runRecord.runId)].slice(0, MAX_FACTORY_RUNS),
      };
      await saveFactoryRuntimeState(workspaceReal, freshRt);
      return buildFactoryCardRecord({
        workspaceId,
        workspaceReal,
        spec: current.spec,
        body: current.body,
        runtimeEntry: freshRt.factories[target.id],
        guardState: guard.getState(),
      });
    });

    if (runRecord.brief) {
      await appendChiefDecisionBrief(workspaceReal, workspaceId, runRecord.brief).catch(() => {});
    }

    return {
      runId: runRecord.runId,
      deduplicated: false,
      status: runRecord.status,
      run: runRecord,
      brief: runRecord.brief,
      alertBrief: outcome.alertBrief ?? null,
      circuitBreakerTripped: outcome.circuitBreakerTripped === true,
      error: runRecord.error ?? null,
      factory: updatedFactory,
      bgGuardState: guard.getState(),
    };
  };

  const handler = async function handlePhytoryFactory(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost');
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname;
      fence(req, trusted, { requireOriginForNonGet: true });

      // GET /state?workspaceId=...
      if (req.method === 'GET' && (subpath === '/state' || subpath === '/')) {
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
        const workspace = resolveWorkspace(ctx, workspaceId);
        rememberWorkspace(workspaceId, workspace.path);
        const { factories, parseErrors } = await scanWorkspaceFactories(workspace.path, workspaceId, guard.getState());
        return send(res, 200, {
          workspaceId,
          factories,
          parseErrors,
          packTemplates: collectConfiguredPackFactoryTemplates(config),
          bgGuardState: guard.getState(),
        });
      }

      // POST /create (always starts as `draft` + `activation_stage: draft` + local single-machine default slots)
      if (req.method === 'POST' && subpath === '/create') {
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        rememberWorkspace(workspaceId, workspace.path);
        await ensureWorkspaceInitialized(workspace.path);

        const spec = normalizeFactoryBlueprint(body, { forceDraft: true });
        const mdBody = typeof body.body === 'string' && body.body.trim()
          ? redactSensitiveText(body.body.trim()).text
          : defaultFactoryBody(spec, body.description);

        const record = await withSerialLock(`factory:${workspace.path}`, async () => {
          const { workspaceReal, runtime } = await readFactoryRuntimeState(workspace.path);
          await writeFactorySpecFile(workspaceReal, spec, mdBody);
          if (!runtime.factories[spec.id]) {
            runtime.factories[spec.id] = {
              completedReadonlyRuns: 0,
              consecutiveFailures: 0,
              circuitBreakerOpen: false,
              seenDedupKeys: [],
              runs: [],
              exportedTemplates: [],
            };
            await saveFactoryRuntimeState(workspaceReal, runtime);
          }
          return buildFactoryCardRecord({
            workspaceId,
            workspaceReal,
            spec,
            body: mdBody,
            runtimeEntry: runtime.factories[spec.id],
            guardState: guard.getState(),
          });
        });

        return send(res, 201, {
          factory: record,
          boundarySummary: buildFactoryActivationBoundarySummary(record.spec, 'readonly_or_draft_branch'),
          bgGuardState: guard.getState(),
        });
      }

      // POST /templates/instantiate (domain-pack template -> forced draft + lossless extensions.<packId>)
      if (req.method === 'POST' && subpath === '/templates/instantiate') {
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        rememberWorkspace(workspaceId, workspace.path);
        await ensureWorkspaceInitialized(workspace.path);

        const packId = typeof body.packId === 'string' ? body.packId.trim() : '';
        const validation = validateDomainPackFactoryTemplate(body.template, packId);
        if (!validation.ok) {
          return send(res, 409, {
            error: validation.error,
            code: validation.code,
          });
        }

        const spec = instantiateDomainPackFactoryTemplate(
          body.template,
          packId,
          body.overrides && typeof body.overrides === 'object' ? body.overrides : {},
        );
        const mdBody = defaultFactoryBody(spec, `实例化自领域包「${packId}」模板「${body.template.id}」，默认草稿态（draft），需补齐五问校验并经人工确认后才可分级激活。`);

        const record = await withSerialLock(`factory:${workspace.path}`, async () => {
          const { workspaceReal, runtime } = await readFactoryRuntimeState(workspace.path);
          await writeFactorySpecFile(workspaceReal, spec, mdBody);
          if (!runtime.factories[spec.id]) {
            runtime.factories[spec.id] = {
              completedReadonlyRuns: 0,
              consecutiveFailures: 0,
              circuitBreakerOpen: false,
              seenDedupKeys: [],
              runs: [],
              exportedTemplates: [],
            };
            await saveFactoryRuntimeState(workspaceReal, runtime);
          }
          return buildFactoryCardRecord({
            workspaceId,
            workspaceReal,
            spec,
            body: mdBody,
            runtimeEntry: runtime.factories[spec.id],
            guardState: guard.getState(),
          });
        });

        return send(res, 201, {
          factory: record,
          autoActivated: false,
          boundarySummary: buildFactoryActivationBoundarySummary(record.spec, 'readonly_or_draft_branch'),
          bgGuardState: guard.getState(),
        });
      }

      // POST /:factoryId/update (update five questions, entry sources, Three Brakes, executor bindings)
      const updateMatch = /^\/([^/]+)\/update$/.exec(subpath);
      if (req.method === 'POST' && updateMatch) {
        const factoryId = decodeURIComponent(updateMatch[1]);
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        rememberWorkspace(workspaceId, workspace.path);

        const updated = await withSerialLock(`factory:${workspace.path}`, async () => {
          const { workspaceReal, factories, runtime } = await scanWorkspaceFactories(workspace.path, workspaceId, guard.getState());
          const target = factories.find((f) => f.id === factoryId || f.slug === factoryId);
          if (!target) fail(404, `未找到自动化工厂蓝图：${factoryId}`);

          const mergedInput = {
            ...target.spec,
            ...(body.title ? { title: body.title } : {}),
            ...(body.executor_kind || body.executorKind ? { executor_kind: body.executor_kind ?? body.executorKind } : {}),
            ...(body.local_slots || body.localSlots ? { local_slots: { ...target.spec.local_slots, ...(body.local_slots ?? body.localSlots) } } : {}),
            ...(body.external_executors || body.externalExecutors ? { external_executors: body.external_executors ?? body.externalExecutors } : {}),
            ...(body.five_questions || body.fiveQuestions
              ? { five_questions: { ...target.spec.five_questions, ...(body.five_questions ?? body.fiveQuestions) } }
              : {}),
            ...(body.entry_sources || body.entrySources ? { entry_sources: body.entry_sources ?? body.entrySources } : {}),
            ...(body.three_brakes || body.threeBrakes ? { three_brakes: body.three_brakes ?? body.threeBrakes } : {}),
            ...(body.retry_limit !== undefined || body.retryLimit !== undefined
              ? { retry_limit: body.retry_limit ?? body.retryLimit }
              : {}),
            ...(body.target_skills || body.targetSkills ? { target_skills: body.target_skills ?? body.targetSkills } : {}),
            // Status & activation_stage can NEVER be escalated through /update
            status: target.spec.status,
            activation_stage: target.spec.activation_stage,
            updated_at: new Date().toISOString(),
          };
          const nextSpec = normalizeFactoryBlueprint(mergedInput);
          const nextBody = defaultFactoryBody(nextSpec, body.description);
          await writeFactorySpecFile(workspaceReal, nextSpec, nextBody);
          return buildFactoryCardRecord({
            workspaceId,
            workspaceReal,
            spec: nextSpec,
            body: nextBody,
            runtimeEntry: runtime.factories[target.id] ?? {},
            guardState: guard.getState(),
          });
        });

        return send(res, 200, { factory: updated, bgGuardState: guard.getState() });
      }

      // POST /:factoryId/validate (Hard Gate 1: five questions + dedup + Three Brakes + retry <= 2 -> `validated`)
      const validateMatch = /^\/([^/]+)\/validate$/.exec(subpath);
      if (req.method === 'POST' && validateMatch) {
        const factoryId = decodeURIComponent(validateMatch[1]);
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        rememberWorkspace(workspaceId, workspace.path);

        const result = await withSerialLock(`factory:${workspace.path}`, async () => {
          const { workspaceReal, factories, runtime } = await scanWorkspaceFactories(workspace.path, workspaceId, guard.getState());
          const target = factories.find((f) => f.id === factoryId || f.slug === factoryId);
          if (!target) fail(404, `未找到自动化工厂蓝图：${factoryId}`);

          const gate = evaluateFactoryFiveQuestionsGate(target.spec);
          if (!gate.passed) {
            return { blocked: true, gate, factory: target };
          }

          const nextSpec = {
            ...target.spec,
            status: target.spec.status === 'active' ? 'active' : 'validated',
            updated_at: new Date().toISOString(),
          };
          await writeFactorySpecFile(workspaceReal, nextSpec, target.body);
          return {
            blocked: false,
            gate,
            factory: buildFactoryCardRecord({
              workspaceId,
              workspaceReal,
              spec: nextSpec,
              body: target.body,
              runtimeEntry: runtime.factories[target.id] ?? {},
              guardState: guard.getState(),
            }),
          };
        });

        if (result.blocked) {
          return send(res, 409, {
            error: `蓝图未通过五问完备性与三道刹车校验：${result.gate.reasons[0] || '存在缺项'}`,
            code: 'FACTORY_GATE_INCOMPLETE',
            gate: result.gate,
            factory: result.factory,
          });
        }

        return send(res, 200, {
          factory: result.factory,
          gate: result.gate,
          boundarySummary: buildFactoryActivationBoundarySummary(result.factory.spec, 'readonly_or_draft_branch'),
          bgGuardState: guard.getState(),
        });
      }

      // POST /:factoryId/activate (Hard Gate 2: Start slow staged activation + Boundary Confirmation)
      const activateMatch = /^\/([^/]+)\/activate$/.exec(subpath);
      if (req.method === 'POST' && activateMatch) {
        const factoryId = decodeURIComponent(activateMatch[1]);
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        rememberWorkspace(workspaceId, workspace.path);

        const targetStage = typeof body.targetStage === 'string' && body.targetStage.trim()
          ? body.targetStage.trim()
          : 'readonly_or_draft_branch';

        const { workspaceReal, factories } = await scanWorkspaceFactories(workspace.path, workspaceId, guard.getState());
        const target = factories.find((f) => f.id === factoryId || f.slug === factoryId);
        if (!target) fail(404, `未找到自动化工厂蓝图：${factoryId}`);

        const boundarySummary = buildFactoryActivationBoundarySummary(target.spec, targetStage);
        const transition = evaluateStartSlowTransition(target.spec, targetStage, {
          boundaryConfirmed: body.boundaryConfirmed === true,
          humanConfirmed: body.humanConfirmed === true || body.boundaryConfirmed === true,
          completedReadonlyRuns: target.completedReadonlyRuns,
          emergencyStopped: guard.getState().emergencyStopped,
        });

        if (!transition.allowed) {
          return send(res, 409, {
            error: transition.message,
            code: transition.code,
            boundarySummary,
            ...(transition.gate ? { gate: transition.gate } : {}),
          });
        }

        if (target.circuitBreakerOpen || guard.getState().circuitBreakers?.[target.id]?.tripped) {
          guard.resetCircuitBreaker(target.id, { humanConfirmed: true });
        }

        const updatedFactory = await withSerialLock(`factory:${workspaceReal}`, async () => {
          const { factories: freshList, runtime } = await scanWorkspaceFactories(workspaceReal, workspaceId, guard.getState());
          const fresh = freshList.find((f) => f.id === target.id) ?? target;
          const nextSpec = {
            ...fresh.spec,
            status: 'active',
            activation_stage: transition.nextStage,
            updated_at: new Date().toISOString(),
          };
          await writeFactorySpecFile(workspaceReal, nextSpec, fresh.body);
          const prevRt = runtime.factories[fresh.id] ?? {};
          runtime.factories[fresh.id] = {
            ...prevRt,
            consecutiveFailures: 0,
            circuitBreakerOpen: false,
          };
          await saveFactoryRuntimeState(workspaceReal, runtime);
          return buildFactoryCardRecord({
            workspaceId,
            workspaceReal,
            spec: nextSpec,
            body: fresh.body,
            runtimeEntry: runtime.factories[fresh.id],
            guardState: guard.getState(),
          });
        });

        return send(res, 200, {
          factory: updatedFactory,
          boundarySummary,
          bgGuardState: guard.getState(),
        });
      }

      // POST /:factoryId/pause
      const pauseMatch = /^\/([^/]+)\/pause$/.exec(subpath);
      if (req.method === 'POST' && pauseMatch) {
        const factoryId = decodeURIComponent(pauseMatch[1]);
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        rememberWorkspace(workspaceId, workspace.path);

        const paused = await pauseFactoryOnDisk(workspace.path, workspaceId, factoryId);
        if (!paused) fail(404, `未找到自动化工厂蓝图：${factoryId}`);
        return send(res, 200, { factory: paused, bgGuardState: guard.getState() });
      }

      // POST /:factoryId/run (one-shot stateless sandbox run via shared bgGuard)
      const runMatch = /^\/([^/]+)\/run$/.exec(subpath);
      if (req.method === 'POST' && runMatch) {
        const factoryId = decodeURIComponent(runMatch[1]);
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        const outcome = await executeFactorySandboxRun({
          workspacePath: workspace.path,
          workspaceId,
          factoryId,
          triggerInput: body,
        });
        return send(res, 200, outcome);
      }

      // POST /:factoryId/runs/:runId/brake3 (human re-entry decision on paused Brake 3 run)
      const brake3Match = /^\/([^/]+)\/runs\/([^/]+)\/brake3$/.exec(subpath);
      if (req.method === 'POST' && brake3Match) {
        const factoryId = decodeURIComponent(brake3Match[1]);
        const runId = decodeURIComponent(brake3Match[2]);
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        rememberWorkspace(workspaceId, workspace.path);

        const decision = body.decision === 'approve' ? 'approve' : body.decision === 'reject' ? 'reject' : null;
        if (!decision) fail(400, 'decision 必须是 approve 或 reject');
        if (decision === 'approve' && body.humanConfirmed !== true) {
          return send(res, 403, {
            error: '刹车 3 放行写主干、改数据或外部提交必须由人工显式确认（humanConfirmed: true）。',
            code: 'HUMAN_APPROVAL_REQUIRED',
          });
        }

        const result = await withSerialLock(`factory:${workspace.path}`, async () => {
          const { workspaceReal, factories, runtime } = await scanWorkspaceFactories(workspace.path, workspaceId, guard.getState());
          const target = factories.find((f) => f.id === factoryId || f.slug === factoryId);
          if (!target) fail(404, `未找到自动化工厂蓝图：${factoryId}`);
          const rtEntry = runtime.factories[target.id] ?? {};
          const runs = Array.isArray(rtEntry.runs) ? rtEntry.runs : [];
          const run = runs.find((r) => r.runId === runId);
          if (!run) fail(404, `未找到工厂运行记录：${runId}`);

          const nowIso = new Date().toISOString();
          run.status = decision === 'approve' ? 'approved' : 'rejected';
          run.finishedAt = nowIso;
          run.brakes = {
            ...run.brakes,
            brake3: {
              ...run.brakes?.brake3,
              status: decision === 'approve' ? 'approved' : 'rejected',
              summary: decision === 'approve'
                ? `人类已在刹车 3 明确批准放行至「${run.writeTarget}」`
                : `人类已在刹车 3 退回本次「${run.writeTarget}」写入请求`,
              decision,
              decidedAt: nowIso,
            },
          };
          runtime.factories[target.id] = { ...rtEntry, runs };
          await saveFactoryRuntimeState(workspaceReal, runtime);
          return {
            run,
            factory: buildFactoryCardRecord({
              workspaceId,
              workspaceReal,
              spec: target.spec,
              body: target.body,
              runtimeEntry: runtime.factories[target.id],
              guardState: guard.getState(),
            }),
          };
        });

        return send(res, 200, {
          run: result.run,
          factory: result.factory,
          bgGuardState: guard.getState(),
        });
      }

      // POST /:factoryId/export-executor (declarative template export + `/wizard` preset)
      const exportMatch = /^\/([^/]+)\/export-executor$/.exec(subpath);
      if (req.method === 'POST' && exportMatch) {
        const factoryId = decodeURIComponent(exportMatch[1]);
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        rememberWorkspace(workspaceId, workspace.path);

        const executorKind = typeof body.executorKind === 'string' ? body.executorKind.trim() : '';
        if (!FACTORY_EXTERNAL_EXECUTORS.includes(executorKind)) {
          fail(400, `不支持的外部执行器：${executorKind}（仅支持 ${FACTORY_EXTERNAL_EXECUTORS.join(' / ')}）`);
        }

        const out = await withSerialLock(`factory:${workspace.path}`, async () => {
          const { workspaceReal, factories, runtime } = await scanWorkspaceFactories(workspace.path, workspaceId, guard.getState());
          const target = factories.find((f) => f.id === factoryId || f.slug === factoryId);
          if (!target) fail(404, `未找到自动化工厂蓝图：${factoryId}`);

          const exported = renderExternalExecutorTemplate(executorKind, target.spec);
          const relParts = ['.phytory', 'runtime', 'factories', target.slug, exported.filename];
          const relativePath = relParts.join('/');
          await atomicWriteText(workspaceReal, relParts, exported.content);

          // Record declarative binding on blueprint without turning host into a cluster scheduler
          const existingBindings = Array.isArray(target.spec.external_executors) ? target.spec.external_executors : [];
          const filtered = existingBindings.filter((e) => e.kind !== executorKind);
          const nextSpec = normalizeFactoryBlueprint({
            ...target.spec,
            external_executors: [
              ...filtered,
              {
                kind: executorKind,
                declarative_only: true,
                idempotency_key: exported.idempotencyKey,
                exported_template_path: relativePath,
              },
            ],
            updated_at: new Date().toISOString(),
          });
          await writeFactorySpecFile(workspaceReal, nextSpec, defaultFactoryBody(nextSpec));

          const prevRt = runtime.factories[target.id] ?? {};
          const prevExported = Array.isArray(prevRt.exportedTemplates) ? prevRt.exportedTemplates : [];
          const exportedRec = {
            executorKind,
            filename: exported.filename,
            relativePath,
            exportedAt: new Date().toISOString(),
          };
          runtime.factories[target.id] = {
            ...prevRt,
            exportedTemplates: [
              exportedRec,
              ...prevExported.filter((item) => item.executorKind !== executorKind),
            ],
          };
          await saveFactoryRuntimeState(workspaceReal, runtime);

          return {
            exported,
            relativePath,
            factory: buildFactoryCardRecord({
              workspaceId,
              workspaceReal,
              spec: nextSpec,
              body: defaultFactoryBody(nextSpec),
              runtimeEntry: runtime.factories[target.id],
              guardState: guard.getState(),
            }),
          };
        });

        return send(res, 200, {
          ...out,
          bgGuardState: guard.getState(),
        });
      }

      fail(404, '未找到自动化工厂接口');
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
      return send(res, 500, { error: error instanceof Error ? error.message : '自动化工厂处理失败' });
    }
  };

  const dispose = () => {
    unsubBreaker();
    unsubStop();
  };

  return { handler, guard, executeFactorySandboxRun, dispose };
}

export function registerPhytoryFactory(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer');
  if (!webServer || typeof webServer.register !== 'function') {
    return () => {};
  }
  const prefix = phytoryFactoryBasePath(config.mountPrefix);
  const { handler, dispose } = createPhytoryFactoryHandler(ctx, config);
  const mount = () => {
    const unregister = webServer.register({ kind: 'prefix', path: prefix, handler });
    return () => {
      dispose();
      if (typeof unregister === 'function') unregister();
    };
  };
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'phytory software factory blueprint orchestrator');
  }
  return mount();
}
