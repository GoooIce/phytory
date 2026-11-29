/**
 * Host store & lightweight read-only scheduler for `/loop-me` Periodic Loops
 * (Spec #33, Ticket #50, ADR-0006).
 *
 * Mounts at `/thoughtdag/api/phytory-loops/*`.
 * Guarantees:
 *   - Loop specs persisted as pure Markdown + lightweight YAML Frontmatter in
 *     `.phytory/artifacts/loops/<loop-slug>.md`, preserving unknown fields & `extensions.<packId>`
 *   - User environment, tools, and channel profile absorbed into `.phytory/wiki/loop-context.md`
 *     (indexed in `.phytory/wiki/index.md`); never creates `NOTES.md` in workspace root
 *   - All newly created and domain-pack instantiated loops default to `status: draft`
 *   - Explicit Boundary Confirmation (`boundaryConfirmed: true`) required before `active`
 *   - Any write-state or batch-run intent is blocked from lightweight host execution and
 *     guided to promote into `/software-factory` (Factory Blueprint)
 *   - Event-first triggering with debounce + idempotency; missed schedules during app downtime
 *     coalesce into at most ONE digest prompt (zero avalanche catch-up)
 *   - Anti-reentrancy lock at `.phytory/runtime/locks/loop-<id>.lock` (`O_CREAT | O_EXCL`)
 *   - Runs in a one-shot Fresh read-only/restricted session emitting ONLY `decision-brief/1`
 *     and hard-blocking any attempt to write source code, scientific data, or work-item states
 *   - Shares the independent `<= 2` background concurrency pool, 2-failure auto-pause circuit
 *     breaker, and topbar global emergency stop via `phytory-bg-guard.mjs`
 *   - Strictly isolated from the append-only human & hypothesis ledgers (ADR-0002)
 */
import { existsSync } from 'node:fs';
import { mkdir, open, readdir, readFile, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  parseMarkdownFrontmatter,
  serializeMarkdownFrontmatter,
} from '../../packages/workbench-protocols/src/frontmatter.mjs';
import { createDecisionBrief } from '../../packages/workbench-protocols/src/phytory-chief-contract.mjs';
import { redactSensitiveText } from '../../packages/workbench-protocols/src/phytory-handoff-contract.mjs';
import {
  LOOP_CONTEXT_WIKI_PATH,
  assertLoopReadonlyBoundary,
  buildActivationBoundarySummary,
  computeMissedScheduleDigest,
  instantiateDomainPackLoopTemplate,
  loopLockFileName,
  loopLockRelativePath,
  normalizeLoopSpec,
  periodicLoopNodeId,
  phytoryLoopsBasePath,
  validateDomainPackLoopTemplate,
  validateLoopFrontmatter,
} from '../../packages/workbench-protocols/src/phytory-loops-contract.mjs';
import { SLUG_RE } from '../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import {
  HostRouteError,
  failHostRoute as fail,
  fence,
  safeService,
  sendJson as send,
  trustedHostSet,
} from './host-utils.mjs';
import { getOrCreateSharedBackgroundGuard } from './phytory-bg-guard.mjs';
import {
  appendChiefDecisionBrief,
  runWorkspaceWikiLint,
  writeWorkspaceWikiDigest,
} from './phytory-chief.mjs';
import {
  assertSafeWorkspacePath,
  atomicWriteText,
  initPhytoryWorkspace,
  isPhytoryInitialized,
  scanPhytoryTruth,
  withSerialLock,
} from './phytory-store.mjs';

const MAX_JSON_BODY = 512 * 1024;
const LOOP_RUNTIME_STATE_PARTS = ['.phytory', 'runtime', 'loops', 'state.json'];
const MAX_LOOP_BRIEFS = 20;
const FORBIDDEN_READONLY_ACTIONS = new Set([
  'write_source',
  'write_code',
  'write_data',
  'mutate_work_item',
  'git_commit',
  'git_push',
  'delete_file',
]);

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

async function readLoopRuntimeState(workspacePath) {
  const { workspaceReal, targetPath } = await assertSafeWorkspacePath(workspacePath, LOOP_RUNTIME_STATE_PARTS);
  if (!existsSync(targetPath)) {
    return {
      workspaceReal,
      runtime: { version: 1, lastSeenAt: new Date().toISOString(), loops: {} },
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
          loops: parsed.loops && typeof parsed.loops === 'object' ? parsed.loops : {},
        },
      };
    }
  } catch {
    // Rebuildable runtime state
  }
  return {
    workspaceReal,
    runtime: { version: 1, lastSeenAt: new Date().toISOString(), loops: {} },
  };
}

async function saveLoopRuntimeState(workspaceReal, runtime) {
  runtime.lastSeenAt = new Date().toISOString();
  await atomicWriteText(workspaceReal, LOOP_RUNTIME_STATE_PARTS, JSON.stringify(runtime, null, 2));
}

function defaultLoopBody(spec, description = '') {
  const triggerLine = spec.trigger_type === 'event'
    ? `事件触发（\`${spec.event_source || 'workspace-change'}\`，防抖 ${spec.debounce_ms}ms）`
    : spec.trigger_type === 'schedule'
      ? `定时触发（\`${spec.schedule_expr || `every ${spec.interval_minutes}m`}\`，仅应用运行期生效）`
      : '仅人工手动触发';
  const stepsMd = (spec.pre_steps ?? []).map((s, idx) => `${idx + 1}. ${s}`).join('\n');
  const descBlock = typeof description === 'string' && description.trim()
    ? `${redactSensitiveText(description.trim()).text}\n\n`
    : '';
  return [
    `# ${spec.title}`,
    '',
    descBlock.trim(),
    '## 触发与检查点约定',
    '',
    `- 触发方式：${triggerLine}`,
    `- 检查点策略：\`${spec.checkpoint_policy}\`（Push right 汇总，仅推决策简报）`,
    '- 权限边界：一次性 Fresh 只读会话，严禁静默修改源码、科学数据或工作项状态。',
    '',
    '## 前置自动步',
    '',
    stepsMd || '1. 读取工作区只读上下文并产出紧凑决策简报',
    '',
  ].filter((line, idx, arr) => !(line === '' && idx > 0 && arr[idx - 1] === '')).join('\n');
}

function buildLoopCardRecord({ workspaceId, workspaceReal, spec, body, runtimeEntry = {}, guardState = null }) {
  const lockName = loopLockFileName(spec.id);
  const lockRel = loopLockRelativePath(spec.id);
  const lockHeld = existsSync(`${workspaceReal}/.phytory/runtime/locks/${lockName}`);
  const breaker = guardState?.circuitBreakers?.[spec.id] ?? null;
  const briefs = Array.isArray(runtimeEntry.briefs) ? runtimeEntry.briefs : [];
  return {
    id: spec.id,
    slug: spec.slug,
    nodeId: periodicLoopNodeId(workspaceId, spec.slug),
    workspaceId,
    relativePath: `.phytory/artifacts/loops/${spec.slug}.md`,
    spec,
    body: body ?? '',
    lastRunAt: typeof runtimeEntry.lastRunAt === 'string' ? runtimeEntry.lastRunAt : null,
    lastRunStatus: typeof runtimeEntry.lastRunStatus === 'string' ? runtimeEntry.lastRunStatus : 'idle',
    consecutiveFailures: breaker ? breaker.consecutiveFailures : (Number(runtimeEntry.consecutiveFailures) || 0),
    circuitBreakerOpen: breaker ? breaker.tripped === true : (runtimeEntry.circuitBreakerOpen === true),
    lockHeld,
    lockPath: lockRel,
    missedDigest: runtimeEntry.missedDigest ?? null,
    latestBrief: briefs[0] ?? null,
    briefs,
    updatedAt: spec.updated_at ?? new Date().toISOString(),
  };
}

/**
 * Scan all persisted periodic loop specs under `.phytory/artifacts/loops/*.md`.
 */
export async function scanWorkspaceLoops(workspacePath, workspaceId, guardState = null) {
  await ensureWorkspaceInitialized(workspacePath);
  const { workspaceReal, targetPath: loopsDir } = await assertSafeWorkspacePath(
    workspacePath,
    ['.phytory', 'artifacts', 'loops'],
  );
  const { runtime } = await readLoopRuntimeState(workspaceReal);
  const entries = await readdir(loopsDir, { withFileTypes: true }).catch(() => []);
  const loops = [];
  const parseErrors = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const slug = entry.name.slice(0, -3);
    const relPath = `.phytory/artifacts/loops/${entry.name}`;
    try {
      const { targetPath } = await assertSafeWorkspacePath(workspaceReal, ['.phytory', 'artifacts', 'loops', entry.name]);
      const raw = await readFile(targetPath, 'utf8');
      const parsed = parseMarkdownFrontmatter(raw);
      if (!parsed.ok) {
        parseErrors.push({ relativePath: relPath, message: parsed.error || 'Frontmatter 解析失败' });
        continue;
      }
      const normalized = normalizeLoopSpec({ ...parsed.frontmatter, slug: parsed.frontmatter.slug || slug });
      const check = validateLoopFrontmatter(normalized);
      if (!check.ok) {
        parseErrors.push({ relativePath: relPath, message: check.error });
        continue;
      }
      const rt = runtime.loops?.[normalized.id] ?? {};
      loops.push(buildLoopCardRecord({
        workspaceId,
        workspaceReal,
        spec: normalized,
        body: parsed.body,
        runtimeEntry: rt,
        guardState,
      }));
    } catch (error) {
      parseErrors.push({
        relativePath: relPath,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  loops.sort((a, b) => a.slug.localeCompare(b.slug));
  return { workspaceReal, loops, parseErrors, runtime };
}

async function writeLoopSpecFile(workspaceReal, spec, body) {
  const parts = ['.phytory', 'artifacts', 'loops', `${spec.slug}.md`];
  const serialized = serializeMarkdownFrontmatter(spec, body);
  await atomicWriteText(workspaceReal, parts, serialized);
  return `.phytory/artifacts/loops/${spec.slug}.md`;
}

/**
 * Absorb user environment, tools, and channel profile into `.phytory/wiki/loop-context.md`
 * (never creating root `NOTES.md`).
 */
export async function upsertLoopContextProfile(workspacePath, input = {}) {
  const bullets = [];
  if (typeof input.environment === 'string' && input.environment.trim()) {
    bullets.push(`运行环境：${input.environment.trim()}`);
  }
  if (Array.isArray(input.tools) && input.tools.length > 0) {
    const cleanTools = input.tools.map((t) => String(t ?? '').trim()).filter(Boolean);
    if (cleanTools.length > 0) bullets.push(`可用工具：${cleanTools.join('、')}`);
  }
  if (Array.isArray(input.channels) && input.channels.length > 0) {
    const cleanChannels = input.channels.map((c) => String(c ?? '').trim()).filter(Boolean);
    if (cleanChannels.length > 0) bullets.push(`汇报渠道：${cleanChannels.join('、')}`);
  }
  if (typeof input.notes === 'string' && input.notes.trim()) {
    bullets.push(`偏好与静默约定：${input.notes.trim()}`);
  }
  if (bullets.length === 0) {
    bullets.push('已初始化周期循环上下文画像（默认通过画布决策简报低打扰推送）。');
  }

  const digest = await writeWorkspaceWikiDigest(workspacePath, {
    topicSlug: 'loop-context',
    topicTitle: '周期循环环境与渠道画像',
    summary: typeof input.summary === 'string' && input.summary.trim()
      ? input.summary.trim()
      : '更新周期循环环境、工具与汇报渠道画像',
    bullets,
  });

  return {
    ...digest,
    relativePath: LOOP_CONTEXT_WIKI_PATH,
  };
}

/**
 * Acquire anti-reentrancy file lock at `.phytory/runtime/locks/loop-<id>.lock`.
 */
async function acquireLoopLock(workspaceReal, loopId, runId) {
  const lockFile = loopLockFileName(loopId);
  const { targetPath: lockAbsolutePath } = await assertSafeWorkspacePath(
    workspaceReal,
    ['.phytory', 'runtime', 'locks', lockFile],
  );
  await mkdir(dirname(lockAbsolutePath), { recursive: true, mode: 0o755 });

  try {
    const handle = await open(lockAbsolutePath, 'wx', 0o644);
    try {
      await handle.writeFile(
        JSON.stringify({
          loopId,
          runId,
          pid: process.pid,
          acquiredAt: new Date().toISOString(),
        }, null, 2),
        'utf8',
      );
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error?.code === 'EEXIST') {
      const err = new HostRouteError(
        409,
        `周期循环 ${loopId} 正在运行中（已持防重入锁 ${loopLockRelativePath(loopId)}），本次重复触发已跳过。`,
      );
      err.code = 'LOCK_HELD';
      throw err;
    }
    throw error;
  }

  return {
    lockAbsolutePath,
    lockRelativePath: loopLockRelativePath(loopId),
    release: async () => {
      await unlink(lockAbsolutePath).catch(() => {});
    },
  };
}

/**
 * Create a strict read-only Fresh sandbox helper passed to loop runners.
 * Any write attempt to source code, scientific data, or work-item state throws
 * `READONLY_LOOP_WRITE_BLOCKED` and points to `/software-factory`.
 */
function createReadOnlyLoopSandbox({ loop, workspaceReal }) {
  const assertActionAllowed = (actionName) => {
    const clean = typeof actionName === 'string' ? actionName.trim().toLowerCase() : '';
    if (clean && FORBIDDEN_READONLY_ACTIONS.has(clean)) {
      const err = new HostRouteError(
        403,
        `只读周期循环禁止执行写态操作（${clean}），严禁静默修改源码、科学数据或工作项状态；请升格为自动化工厂蓝图（/software-factory）。`,
      );
      err.code = 'READONLY_LOOP_WRITE_BLOCKED';
      err.routeSuggestion = {
        targetSkill: 'software-factory',
        reason: '写态改动与批量运行必须通过自动化工厂蓝图与三道刹车执行',
      };
      throw err;
    }
  };

  const emitDecisionBrief = (briefInput = {}) => createDecisionBrief({
    source: 'periodic-loop',
    sourceId: loop.id,
    title: briefInput.title || `${loop.title} 决策简报`,
    status: briefInput.status || 'info',
    headline: briefInput.headline || '已完成一次性只读巡检，未修改任何源码、科学数据或工作项。',
    findings: Array.isArray(briefInput.findings) ? briefInput.findings : [],
    decisionsNeeded: Array.isArray(briefInput.decisionsNeeded) ? briefInput.decisionsNeeded : [],
    pointers: [
      { label: '循环规格', ref: `.phytory/artifacts/loops/${loop.slug}.md`, kind: 'artifact' },
      ...(Array.isArray(briefInput.pointers) ? briefInput.pointers : []),
    ],
  });

  return {
    readOnly: true,
    workspaceReal,
    assertActionAllowed,
    emitDecisionBrief,
  };
}

async function defaultReadOnlyLoopRunner({ loop, workspaceReal, sandbox, triggerInput }) {
  if (triggerInput?.simulateFailure) {
    throw new Error(String(triggerInput.simulateFailure));
  }
  if (triggerInput?.simulatedAction) {
    sandbox.assertActionAllowed(triggerInput.simulatedAction);
  }
  if (loop.check_kind === 'wiki-lint') {
    const lintBrief = await runWorkspaceWikiLint(workspaceReal, {
      source: 'periodic-loop',
      sourceId: loop.id,
    });
    return {
      ...lintBrief,
      pointers: [
        { label: '循环规格', ref: `.phytory/artifacts/loops/${loop.slug}.md`, kind: 'artifact' },
        ...lintBrief.pointers,
      ],
    };
  }
  const truth = await scanPhytoryTruth(workspaceReal);
  const openCount = truth.workItems.filter((w) => w.state === 'open' || w.state === 'in_progress').length;
  return sandbox.emitDecisionBrief({
    title: `${loop.title} 检查点简报`,
    status: truth.parseErrors.length > 0 ? 'needs_decision' : 'info',
    headline: `只读巡检已完成：当前工作区共有 ${truth.workItems.length} 项工作项（${openCount} 项推进中）、${truth.wikiPages.length} 份百科页。`,
    findings: [
      `本次巡检采用一次性 Fresh 只读会话，未改写任何源码、科学数据或工作项状态。`,
      ...(truth.parseErrors.length > 0 ? [`发现 ${truth.parseErrors.length} 处 YAML 解析异常，请人工核对。`] : []),
    ],
    pointers: [{ label: '工作区百科索引', ref: '.phytory/wiki/index.md', kind: 'wiki' }],
  });
}

function collectConfiguredPackLoopTemplates(config = {}) {
  const templates = [];
  const rawExtensions = Array.isArray(config.domainExtensions) ? config.domainExtensions : [];
  for (const ext of rawExtensions) {
    if (!ext || typeof ext !== 'object' || typeof ext.id !== 'string') continue;
    const rawTemplates = Array.isArray(ext.loopTemplates)
      ? ext.loopTemplates
      : (Array.isArray(ext.descriptor?.loopTemplates) ? ext.descriptor.loopTemplates : []);
    for (const tpl of rawTemplates) {
      const check = validateDomainPackLoopTemplate(tpl, ext.id);
      if (!check.ok) continue;
      templates.push({
        packId: ext.id,
        packName: ext.name || ext.id,
        template: tpl,
      });
    }
  }
  return templates;
}

export function createPhytoryLoopsHandler(ctx, config = {}) {
  const prefix = phytoryLoopsBasePath(config.mountPrefix);
  const trusted = trustedHostSet(config.trustedHosts);
  const guard = getOrCreateSharedBackgroundGuard(ctx, config);
  const readOnlyRunner = typeof config.readOnlyRunner === 'function'
    ? config.readOnlyRunner
    : defaultReadOnlyLoopRunner;

  const knownWorkspaces = new Map(); // workspaceId -> workspacePath
  const debounceTimers = new Map(); // `${workspaceId}:${loopId}` -> timeout handle

  const rememberWorkspace = (workspaceId, workspacePath) => {
    knownWorkspaces.set(workspaceId, workspacePath);
  };

  const pauseLoopOnDisk = async (workspacePath, workspaceId, loopId, { circuitBreakerTripped = false, alertBrief = null } = {}) => {
    return withSerialLock(`loops:${workspacePath}`, async () => {
      const { workspaceReal, loops, runtime } = await scanWorkspaceLoops(workspacePath, workspaceId, guard.getState());
      const target = loops.find((l) => l.id === loopId || l.slug === loopId);
      if (!target) return null;
      const nextSpec = {
        ...target.spec,
        status: 'paused',
        updated_at: new Date().toISOString(),
      };
      await writeLoopSpecFile(workspaceReal, nextSpec, target.body);
      const prevRt = runtime.loops[target.id] ?? {};
      const nextBriefs = alertBrief
        ? [alertBrief, ...(Array.isArray(prevRt.briefs) ? prevRt.briefs : [])].slice(0, MAX_LOOP_BRIEFS)
        : (Array.isArray(prevRt.briefs) ? prevRt.briefs : []);
      runtime.loops[target.id] = {
        ...prevRt,
        ...(circuitBreakerTripped ? { circuitBreakerOpen: true, lastRunStatus: 'failed' } : {}),
        briefs: nextBriefs,
      };
      await saveLoopRuntimeState(workspaceReal, runtime);
      return buildLoopCardRecord({
        workspaceId,
        workspaceReal,
        spec: nextSpec,
        body: target.body,
        runtimeEntry: runtime.loops[target.id],
        guardState: guard.getState(),
      });
    });
  };

  // Circuit breaker hook: auto-pause loop on disk and mirror alert brief to loop + Chief feed.
  const unsubBreaker = guard.registerCircuitBreakerHook(async ({ sourceId, kind, workspaceId, brief }) => {
    if (kind !== 'periodic-loop') return;
    const wsPath = workspaceId ? knownWorkspaces.get(workspaceId) : null;
    if (wsPath) {
      await pauseLoopOnDisk(wsPath, workspaceId, sourceId, {
        circuitBreakerTripped: true,
        alertBrief: brief,
      });
      await appendChiefDecisionBrief(wsPath, workspaceId, brief).catch(() => {});
      return;
    }
    for (const [wsId, path] of knownWorkspaces.entries()) {
      const paused = await pauseLoopOnDisk(path, wsId, sourceId, {
        circuitBreakerTripped: true,
        alertBrief: brief,
      });
      if (paused) {
        await appendChiefDecisionBrief(path, wsId, brief).catch(() => {});
        break;
      }
    }
  });

  // Global emergency stop hook: clear pending debounce timers and pause all active loops on disk immediately.
  const unsubStop = guard.registerStopHook(async () => {
    for (const timer of debounceTimers.values()) clearTimeout(timer);
    debounceTimers.clear();

    const pausedLoopIds = [];
    for (const [wsId, wsPath] of knownWorkspaces.entries()) {
      try {
        const { loops } = await scanWorkspaceLoops(wsPath, wsId, guard.getState());
        for (const loop of loops) {
          if (loop.spec.status === 'active') {
            await pauseLoopOnDisk(wsPath, wsId, loop.id);
            pausedLoopIds.push(loop.id);
          }
        }
      } catch {
        // Best-effort pause across registered workspaces
      }
    }
    return { pausedLoopIds };
  });

  const executeLoopOnce = async ({ workspacePath, workspaceId, loopId, triggerInput = {} }) => {
    rememberWorkspace(workspaceId, workspacePath);
    const { workspaceReal, loops } = await scanWorkspaceLoops(workspacePath, workspaceId, guard.getState());
    const target = loops.find((l) => l.id === loopId || l.slug === loopId);
    if (!target) fail(404, `未找到周期循环：${loopId}`);

    // Re-check read-only & user-only skill boundaries before every run
    const boundary = assertLoopReadonlyBoundary({
      ...target.spec,
      title: target.spec.title,
      description: target.body,
    });
    if (!boundary.allowed) {
      const err = new HostRouteError(409, boundary.message);
      err.code = boundary.code;
      err.routeSuggestion = boundary.routeSuggestion;
      throw err;
    }

    // Intercept explicit simulated write attempts immediately (read-only session enforcement)
    const sandbox = createReadOnlyLoopSandbox({ loop: target.spec, workspaceReal });
    if (triggerInput.simulatedAction) {
      sandbox.assertActionAllowed(triggerInput.simulatedAction);
    }

    if (target.spec.status !== 'active' && triggerInput.allowDraftManualTest !== true) {
      const err = new HostRouteError(
        409,
        `周期循环「${target.spec.title}」当前为 ${target.spec.status} 状态，请先经边界确认激活后再运行。`,
      );
      err.code = 'LOOP_NOT_ACTIVE';
      throw err;
    }

    // Acquire anti-reentrancy lock before entering shared background guard
    const lock = await acquireLoopLock(workspaceReal, target.id, `pre-${Date.now()}`);

    const scheduled = guard.scheduleRun({
      kind: 'periodic-loop',
      sourceId: target.id,
      workspaceId,
      label: target.spec.title,
      idempotencyKey: typeof triggerInput.idempotencyKey === 'string' ? triggerInput.idempotencyKey : null,
      timeoutMs: Number.isFinite(triggerInput.timeoutMs) ? Number(triggerInput.timeoutMs) : null,
      pointers: [{ label: '循环规格', ref: target.relativePath, kind: 'artifact' }],
      execute: async ({ signal }) => {
        try {
          if (signal.aborted) {
            throw new Error('运行已被全局急停中止');
          }
          const brief = await readOnlyRunner({
            loop: target.spec,
            workspacePath,
            workspaceReal,
            workspaceId,
            lockAbsolutePath: lock.lockAbsolutePath,
            sandbox,
            signal,
            triggerInput,
          });
          return { brief };
        } finally {
          await lock.release();
        }
      },
    });

    if (!scheduled.accepted) {
      await lock.release();
      const err = new HostRouteError(409, scheduled.message || '后台护栏已阻断本次循环运行');
      err.code = scheduled.code;
      throw err;
    }

    if (scheduled.deduplicated) {
      await lock.release();
    }

    const outcome = await scheduled.completion;

    // Persist runtime brief & lastRunAt cleanly
    const updatedLoop = await withSerialLock(`loops:${workspaceReal}`, async () => {
      const { loops: freshLoops, runtime } = await scanWorkspaceLoops(workspaceReal, workspaceId, guard.getState());
      const current = freshLoops.find((l) => l.id === target.id) ?? target;
      const prevRt = runtime.loops[target.id] ?? {};
      const prevBriefs = Array.isArray(prevRt.briefs) ? prevRt.briefs : [];
      const briefToStore = outcome.status === 'completed'
        ? outcome.result?.brief ?? null
        : (outcome.alertBrief ?? null);
      const nextBriefs = briefToStore
        ? [briefToStore, ...prevBriefs.filter((b) => b.id !== briefToStore.id)].slice(0, MAX_LOOP_BRIEFS)
        : prevBriefs;

      runtime.loops[target.id] = {
        ...prevRt,
        lastRunAt: new Date().toISOString(),
        lastRunStatus: outcome.status === 'completed' ? 'completed' : 'failed',
        consecutiveFailures: outcome.status === 'completed' ? 0 : (outcome.consecutiveFailures ?? ((prevRt.consecutiveFailures ?? 0) + 1)),
        circuitBreakerOpen: outcome.circuitBreakerTripped === true || current.circuitBreakerOpen,
        missedDigest: triggerInput.triggerKind === 'catchup' ? null : (prevRt.missedDigest ?? null),
        briefs: nextBriefs,
      };
      await saveLoopRuntimeState(workspaceReal, runtime);
      return buildLoopCardRecord({
        workspaceId,
        workspaceReal,
        spec: current.spec,
        body: current.body,
        runtimeEntry: runtime.loops[target.id],
        guardState: guard.getState(),
      });
    });

    if (outcome.status === 'completed' && outcome.result?.brief) {
      await appendChiefDecisionBrief(workspaceReal, workspaceId, outcome.result.brief).catch(() => {});
    }

    return {
      runId: outcome.runId,
      status: outcome.status,
      brief: outcome.result?.brief ?? null,
      alertBrief: outcome.alertBrief ?? null,
      circuitBreakerTripped: outcome.circuitBreakerTripped === true,
      error: outcome.error ?? null,
      loop: updatedLoop,
      bgGuardState: guard.getState(),
    };
  };

  const handler = async function handlePhytoryLoops(req, res) {
    try {
      const url = new URL(req.url ?? '', 'http://localhost');
      const subpath = url.pathname.startsWith(prefix) ? (url.pathname.slice(prefix.length) || '/') : url.pathname;
      fence(req, trusted, { requireOriginForNonGet: true });

      // GET /state?workspaceId=...
      if (req.method === 'GET' && (subpath === '/state' || subpath === '/')) {
        const workspaceId = validateWorkspaceId(url.searchParams.get('workspaceId'));
        const workspace = resolveWorkspace(ctx, workspaceId);
        rememberWorkspace(workspaceId, workspace.path);
        const { workspaceReal, loops, parseErrors } = await scanWorkspaceLoops(workspace.path, workspaceId, guard.getState());
        const { targetPath: contextPath } = await assertSafeWorkspacePath(
          workspaceReal,
          ['.phytory', 'wiki', 'loop-context.md'],
        );
        const loopContextExists = existsSync(contextPath);
        const loopContextContent = loopContextExists ? await readFile(contextPath, 'utf8') : '';
        return send(res, 200, {
          workspaceId,
          loops,
          parseErrors,
          loopContext: {
            relativePath: LOOP_CONTEXT_WIKI_PATH,
            exists: loopContextExists,
            content: loopContextContent,
          },
          packTemplates: collectConfiguredPackLoopTemplates(config),
          bgGuardState: guard.getState(),
        });
      }

      // POST /create (always starts as `draft`; blocks write/batch intent -> `/software-factory`)
      if (req.method === 'POST' && subpath === '/create') {
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        rememberWorkspace(workspaceId, workspace.path);
        await ensureWorkspaceInitialized(workspace.path);

        const boundary = assertLoopReadonlyBoundary(body);
        if (!boundary.allowed) {
          return send(res, 409, {
            error: boundary.message,
            code: boundary.code,
            reasons: boundary.reasons ?? [],
            routeSuggestion: boundary.routeSuggestion,
          });
        }

        const spec = normalizeLoopSpec(body, { forceDraft: true });
        const mdBody = typeof body.body === 'string' && body.body.trim()
          ? redactSensitiveText(body.body.trim()).text
          : defaultLoopBody(spec, body.description);

        const loop = await withSerialLock(`loops:${workspace.path}`, async () => {
          const { workspaceReal } = await assertSafeWorkspacePath(workspace.path);
          await writeLoopSpecFile(workspaceReal, spec, mdBody);
          const { runtime } = await readLoopRuntimeState(workspaceReal);
          return buildLoopCardRecord({
            workspaceId,
            workspaceReal,
            spec,
            body: mdBody,
            runtimeEntry: runtime.loops[spec.id] ?? {},
            guardState: guard.getState(),
          });
        });

        return send(res, 201, {
          loop,
          boundarySummary: buildActivationBoundarySummary(loop.spec),
        });
      }

      // POST /context (absorb environment, tools & channels into `.phytory/wiki/loop-context.md`, never root NOTES.md)
      if (req.method === 'POST' && subpath === '/context') {
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        rememberWorkspace(workspaceId, workspace.path);
        const digest = await upsertLoopContextProfile(workspace.path, body);
        return send(res, 200, {
          loopContext: digest,
          rootNotesCreated: false,
        });
      }

      // POST /templates/instantiate (domain-pack template -> draft `.phytory/artifacts/loops/<slug>.md` with lossless extensions.<packId>)
      if (req.method === 'POST' && subpath === '/templates/instantiate') {
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        rememberWorkspace(workspaceId, workspace.path);
        await ensureWorkspaceInitialized(workspace.path);

        const packId = typeof body.packId === 'string' ? body.packId.trim() : '';
        const template = body.template;
        const validation = validateDomainPackLoopTemplate(template, packId);
        if (!validation.ok) {
          return send(res, 409, {
            error: validation.error,
            code: validation.code,
          });
        }

        const spec = instantiateDomainPackLoopTemplate(template, packId, body.overrides ?? {});
        const mdBody = defaultLoopBody(spec, template.description || `由领域包 ${packId} 模板实例化（默认 draft，未自动激活）`);

        const loop = await withSerialLock(`loops:${workspace.path}`, async () => {
          const { workspaceReal } = await assertSafeWorkspacePath(workspace.path);
          await writeLoopSpecFile(workspaceReal, spec, mdBody);
          const { runtime } = await readLoopRuntimeState(workspaceReal);
          return buildLoopCardRecord({
            workspaceId,
            workspaceReal,
            spec,
            body: mdBody,
            runtimeEntry: runtime.loops[spec.id] ?? {},
            guardState: guard.getState(),
          });
        });

        return send(res, 201, {
          loop,
          autoActivated: false,
          boundarySummary: buildActivationBoundarySummary(loop.spec),
        });
      }

      // POST /reconcile-missed (reconcile missed schedule cycles after downtime -> 1 single digest, zero avalanche)
      if (req.method === 'POST' && subpath === '/reconcile-missed') {
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        rememberWorkspace(workspaceId, workspace.path);

        const nowMs = Number.isFinite(body.nowMs) ? Number(body.nowMs) : Date.now();
        const result = await withSerialLock(`loops:${workspace.path}`, async () => {
          const { workspaceReal, loops, runtime } = await scanWorkspaceLoops(workspace.path, workspaceId, guard.getState());
          const appClosedAtMs = Number.isFinite(body.appClosedAtMs)
            ? Number(body.appClosedAtMs)
            : Date.parse(runtime.lastSeenAt || '');
          const digests = [];

          for (const loop of loops) {
            const digest = computeMissedScheduleDigest(
              {
                ...loop.spec,
                lastRunAt: loop.lastRunAt,
              },
              { nowMs, appClosedAtMs },
            );
            if (digest) {
              const prevRt = runtime.loops[loop.id] ?? {};
              runtime.loops[loop.id] = {
                ...prevRt,
                missedDigest: digest,
              };
              digests.push(digest);
            }
          }
          await saveLoopRuntimeState(workspaceReal, runtime);
          const refreshed = await scanWorkspaceLoops(workspaceReal, workspaceId, guard.getState());
          return { digests, loops: refreshed.loops };
        });

        return send(res, 200, {
          digests: result.digests,
          autoCatchUpTriggered: 0,
          loops: result.loops,
        });
      }

      // POST /events/emit (event-first triggering with debounce window & idempotency)
      if (req.method === 'POST' && subpath === '/events/emit') {
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        rememberWorkspace(workspaceId, workspace.path);

        const eventSource = typeof body.eventSource === 'string' ? body.eventSource.trim() : '';
        if (!eventSource) fail(400, '缺少 eventSource');

        const { loops } = await scanWorkspaceLoops(workspace.path, workspaceId, guard.getState());
        const matched = loops.filter(
          (l) => l.spec.status === 'active'
            && l.spec.trigger_type === 'event'
            && (!l.spec.event_source || l.spec.event_source === eventSource),
        );

        const scheduledLoops = [];
        for (const loop of matched) {
          if (guard.getState().emergencyStopped) continue;
          const debounceKey = `${workspaceId}:${loop.id}`;
          const prevTimer = debounceTimers.get(debounceKey);
          if (prevTimer) clearTimeout(prevTimer);

          const delay = Math.max(0, Number(loop.spec.debounce_ms ?? 1500));
          const timer = setTimeout(() => {
            debounceTimers.delete(debounceKey);
            void executeLoopOnce({
              workspacePath: workspace.path,
              workspaceId,
              loopId: loop.id,
              triggerInput: {
                triggerKind: 'event',
                eventSource,
                payload: body.payload,
                idempotencyKey: `${workspaceId}:${loop.id}:evt:${eventSource}`,
              },
            }).catch(() => {});
          }, delay);
          timer.unref?.();
          debounceTimers.set(debounceKey, timer);
          scheduledLoops.push({ loopId: loop.id, debounceMs: delay });
        }

        return send(res, 202, {
          eventSource,
          matchedCount: matched.length,
          debounced: scheduledLoops,
        });
      }

      // POST /:loopId/activate (explicit Boundary Confirmation required!)
      const activateMatch = /^\/([^/]+)\/activate$/.exec(subpath);
      if (req.method === 'POST' && activateMatch) {
        const loopId = decodeURIComponent(activateMatch[1]);
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        rememberWorkspace(workspaceId, workspace.path);

        const { workspaceReal, loops } = await scanWorkspaceLoops(workspace.path, workspaceId, guard.getState());
        const target = loops.find((l) => l.id === loopId || l.slug === loopId);
        if (!target) fail(404, `未找到周期循环：${loopId}`);

        const boundaryCheck = assertLoopReadonlyBoundary({
          ...target.spec,
          description: target.body,
        });
        if (!boundaryCheck.allowed) {
          return send(res, 409, {
            error: boundaryCheck.message,
            code: boundaryCheck.code,
            routeSuggestion: boundaryCheck.routeSuggestion,
          });
        }

        const boundarySummary = buildActivationBoundarySummary(target.spec);
        if (body.boundaryConfirmed !== true) {
          return send(res, 412, {
            error: '启用周期循环触发前必须经过边界确认（boundaryConfirmed: true）',
            code: 'BOUNDARY_CONFIRMATION_REQUIRED',
            boundarySummary,
          });
        }

        if (guard.getState().emergencyStopped) {
          return send(res, 409, {
            error: '当前处于全局急停状态，请先解除顶栏全局急停后再启用循环。',
            code: 'EMERGENCY_STOP_ACTIVE',
          });
        }

        if (target.circuitBreakerOpen || guard.getState().circuitBreakers?.[target.id]?.tripped) {
          guard.resetCircuitBreaker(target.id, { humanConfirmed: true });
        }

        const updatedLoop = await withSerialLock(`loops:${workspaceReal}`, async () => {
          const { loops: freshLoops, runtime } = await scanWorkspaceLoops(workspaceReal, workspaceId, guard.getState());
          const fresh = freshLoops.find((l) => l.id === target.id) ?? target;
          const nextSpec = {
            ...fresh.spec,
            status: 'active',
            updated_at: new Date().toISOString(),
          };
          await writeLoopSpecFile(workspaceReal, nextSpec, fresh.body);
          const prevRt = runtime.loops[fresh.id] ?? {};
          runtime.loops[fresh.id] = {
            ...prevRt,
            consecutiveFailures: 0,
            circuitBreakerOpen: false,
          };
          await saveLoopRuntimeState(workspaceReal, runtime);
          return buildLoopCardRecord({
            workspaceId,
            workspaceReal,
            spec: nextSpec,
            body: fresh.body,
            runtimeEntry: runtime.loops[fresh.id],
            guardState: guard.getState(),
          });
        });

        return send(res, 200, {
          loop: updatedLoop,
          boundarySummary,
        });
      }

      // POST /:loopId/pause
      const pauseMatch = /^\/([^/]+)\/pause$/.exec(subpath);
      if (req.method === 'POST' && pauseMatch) {
        const loopId = decodeURIComponent(pauseMatch[1]);
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        rememberWorkspace(workspaceId, workspace.path);

        const debounceKey = `${workspaceId}:${loopId}`;
        if (debounceTimers.has(debounceKey)) {
          clearTimeout(debounceTimers.get(debounceKey));
          debounceTimers.delete(debounceKey);
        }

        const updatedLoop = await pauseLoopOnDisk(workspace.path, workspaceId, loopId);
        if (!updatedLoop) fail(404, `未找到周期循环：${loopId}`);
        return send(res, 200, { loop: updatedLoop });
      }

      // POST /:loopId/trigger (manual / catchup / event run through anti-reentrancy lock & shared bgGuard)
      const triggerMatch = /^\/([^/]+)\/trigger$/.exec(subpath);
      if (req.method === 'POST' && triggerMatch) {
        const loopId = decodeURIComponent(triggerMatch[1]);
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        const outcome = await executeLoopOnce({
          workspacePath: workspace.path,
          workspaceId,
          loopId,
          triggerInput: body,
        });
        return send(res, 200, outcome);
      }

      // POST /:loopId/missed/resolve (`run-once` | `dismiss`)
      const missedMatch = /^\/([^/]+)\/missed\/resolve$/.exec(subpath);
      if (req.method === 'POST' && missedMatch) {
        const loopId = decodeURIComponent(missedMatch[1]);
        const body = await readJsonBody(req);
        const workspaceId = validateWorkspaceId(body.workspaceId);
        const workspace = resolveWorkspace(ctx, workspaceId);
        rememberWorkspace(workspaceId, workspace.path);
        const action = body.action === 'run-once' ? 'run-once' : body.action === 'dismiss' ? 'dismiss' : null;
        if (!action) fail(400, 'action 必须是 run-once 或 dismiss');

        if (action === 'run-once') {
          const outcome = await executeLoopOnce({
            workspacePath: workspace.path,
            workspaceId,
            loopId,
            triggerInput: { triggerKind: 'catchup' },
          });
          return send(res, 200, { action, ...outcome });
        }

        const updatedLoop = await withSerialLock(`loops:${workspace.path}`, async () => {
          const { workspaceReal, loops, runtime } = await scanWorkspaceLoops(workspace.path, workspaceId, guard.getState());
          const target = loops.find((l) => l.id === loopId || l.slug === loopId);
          if (!target) fail(404, `未找到周期循环：${loopId}`);
          const prevRt = runtime.loops[target.id] ?? {};
          runtime.loops[target.id] = {
            ...prevRt,
            missedDigest: null,
          };
          await saveLoopRuntimeState(workspaceReal, runtime);
          return buildLoopCardRecord({
            workspaceId,
            workspaceReal,
            spec: target.spec,
            body: target.body,
            runtimeEntry: runtime.loops[target.id],
            guardState: guard.getState(),
          });
        });

        return send(res, 200, { action, loop: updatedLoop });
      }

      fail(404, '未找到周期循环接口');
    } catch (error) {
      if (error instanceof HostRouteError) {
        return send(
          res,
          error.status,
          {
            error: error.message,
            ...(error.code ? { code: error.code } : {}),
            ...(error.routeSuggestion ? { routeSuggestion: error.routeSuggestion } : {}),
          },
          error.headers,
        );
      }
      return send(res, 500, { error: error instanceof Error ? error.message : '周期循环处理失败' });
    }
  };

  // Lightweight runtime-only schedule ticker (never runs when app is closed; zero avalanche)
  const tickIntervalMs = Number(config.schedulerTickMs ?? 60_000);
  let tickTimer = null;
  if (config.enableRuntimeTicker === true && Number.isFinite(tickIntervalMs) && tickIntervalMs >= 1000) {
    tickTimer = setInterval(() => {
      if (guard.getState().emergencyStopped) return;
      const nowMs = Date.now();
      for (const [wsId, wsPath] of knownWorkspaces.entries()) {
        void scanWorkspaceLoops(wsPath, wsId, guard.getState())
          .then(({ loops }) => {
            for (const loop of loops) {
              if (loop.spec.status !== 'active' || loop.spec.trigger_type !== 'schedule') continue;
              if (loop.missedDigest) continue; // Wait for human single-digest decision first
              const intervalMs = Math.max(1, Number(loop.spec.interval_minutes ?? 60)) * 60_000;
              const lastMs = loop.lastRunAt ? Date.parse(loop.lastRunAt) : 0;
              if (!lastMs || nowMs - lastMs >= intervalMs) {
                void executeLoopOnce({
                  workspacePath: wsPath,
                  workspaceId: wsId,
                  loopId: loop.id,
                  triggerInput: {
                    triggerKind: 'schedule',
                    idempotencyKey: `${wsId}:${loop.id}:sched:${Math.floor(nowMs / intervalMs)}`,
                  },
                }).catch(() => {});
              }
            }
          })
          .catch(() => {});
      }
    }, tickIntervalMs);
    tickTimer.unref?.();
  }

  const dispose = () => {
    if (tickTimer) clearInterval(tickTimer);
    for (const timer of debounceTimers.values()) clearTimeout(timer);
    debounceTimers.clear();
    unsubBreaker();
    unsubStop();
  };

  return { handler, guard, executeLoopOnce, dispose };
}

export function registerPhytoryLoops(ctx, config = {}) {
  const webServer = safeService(ctx, 'webServer');
  if (!webServer || typeof webServer.register !== 'function') {
    return () => {};
  }
  const prefix = phytoryLoopsBasePath(config.mountPrefix);
  const { handler, dispose } = createPhytoryLoopsHandler(ctx, {
    enableRuntimeTicker: true,
    ...config,
  });
  const mount = () => {
    const unregister = webServer.register({ kind: 'prefix', path: prefix, handler });
    return () => {
      dispose();
      if (typeof unregister === 'function') unregister();
    };
  };
  if (typeof ctx?.effect === 'function') {
    return ctx.effect(mount, 'phytory periodic loops lightweight scheduler');
  }
  return mount();
}
