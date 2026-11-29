import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKGROUND_JOB_KINDS,
  DEFAULT_BACKGROUND_CONCURRENCY_LIMIT,
  DEFAULT_CIRCUIT_BREAKER_FAILURES,
  PHYTORY_BG_GUARD_API_BASE,
  createBackgroundAlertDecisionBrief,
  evaluateBackgroundRunGuard,
  phytoryBgGuardBasePath,
} from '../src/phytory-bg-guard-contract.mjs';
import {
  DEFAULT_EVENT_DEBOUNCE_MS,
  LOOP_ARTIFACTS_DIR,
  LOOP_CONTEXT_WIKI_PATH,
  LOOP_LOCKS_DIR,
  LOOP_STATUSES,
  LOOP_TRIGGER_TYPES,
  PHYTORY_LOOPS_API_BASE,
  assertLoopReadonlyBoundary,
  buildActivationBoundarySummary,
  computeMissedScheduleDigest,
  detectWriteOrBatchIntent,
  instantiateDomainPackLoopTemplate,
  isPeriodicLoopNodeId,
  normalizeLoopSpec,
  periodicLoopNodeId,
  phytoryLoopsBasePath,
  validateDomainPackLoopTemplate,
  validateLoopFrontmatter,
} from '../src/phytory-loops-contract.mjs';

describe('phytory-bg-guard-contract (shared #50 & #51)', () => {
  it('exposes canonical defaults matching ADR-0006', () => {
    assert.equal(PHYTORY_BG_GUARD_API_BASE, '/thoughtdag/api/phytory-bg-guard');
    assert.equal(phytoryBgGuardBasePath('/custom/'), '/custom/api/phytory-bg-guard');
    assert.equal(DEFAULT_BACKGROUND_CONCURRENCY_LIMIT, 2);
    assert.equal(DEFAULT_CIRCUIT_BREAKER_FAILURES, 2);
    assert.deepEqual(BACKGROUND_JOB_KINDS, ['periodic-loop', 'factory-run']);
  });

  it('blocks background runs during global emergency stop, concurrency saturation, or circuit-breaker trip', () => {
    const stopped = evaluateBackgroundRunGuard({
      emergencyStopped: true,
      activeBackgroundCount: 0,
      consecutiveFailures: 0,
    });
    assert.equal(stopped.allowed, false);
    assert.equal(stopped.code, 'EMERGENCY_STOP_ACTIVE');

    const saturated = evaluateBackgroundRunGuard({
      emergencyStopped: false,
      activeBackgroundCount: 2,
      concurrencyLimit: 2,
      consecutiveFailures: 0,
    });
    assert.equal(saturated.allowed, false);
    assert.equal(saturated.code, 'CONCURRENCY_LIMIT_REACHED');

    const breakerOpen = evaluateBackgroundRunGuard({
      emergencyStopped: false,
      activeBackgroundCount: 0,
      consecutiveFailures: 2,
      failureThreshold: 2,
    });
    assert.equal(breakerOpen.allowed, false);
    assert.equal(breakerOpen.shouldTripCircuitBreaker, true);
    assert.equal(breakerOpen.code, 'CIRCUIT_BREAKER_OPEN');

    const overBudget = evaluateBackgroundRunGuard({
      emergencyStopped: false,
      activeBackgroundCount: 0,
      consecutiveFailures: 0,
      overBudget: true,
    });
    assert.equal(overBudget.allowed, false);
    assert.equal(overBudget.shouldTripCircuitBreaker, true);
    assert.equal(overBudget.code, 'BUDGET_OR_TIMEOUT_TRIP');

    const ok = evaluateBackgroundRunGuard({
      emergencyStopped: false,
      activeBackgroundCount: 1,
      concurrencyLimit: 2,
      consecutiveFailures: 1,
      failureThreshold: 2,
    });
    assert.equal(ok.allowed, true);
    assert.equal(ok.code, 'ALLOWED');
  });

  it('builds a compact decision-brief/1 alert for circuit-breaker auto-pause', () => {
    const brief = createBackgroundAlertDecisionBrief({
      source: 'periodic-loop',
      sourceId: 'loop-wiki-lint',
      title: '周期循环已自动熔断暂停',
      reason: '连续失败 2 次：检索接口超时',
      consecutiveFailures: 2,
      pointers: [{ label: '循环规格', ref: '.phytory/artifacts/loops/wiki-lint.md', kind: 'artifact' }],
    });
    assert.equal(brief.schemaVersion, 'decision-brief/1');
    assert.equal(brief.source, 'periodic-loop');
    assert.equal(brief.status, 'alert');
    assert.match(brief.headline, /连续失败 2 次/);
    assert.equal(brief.pointers.length, 1);
    assert.equal(brief.decisionsNeeded.length, 1);
  });
});

describe('phytory-loops-contract (/loop-me & domain-pack loop templates)', () => {
  it('defines canonical paths, defaults, and node id helpers', () => {
    assert.equal(PHYTORY_LOOPS_API_BASE, '/thoughtdag/api/phytory-loops');
    assert.equal(phytoryLoopsBasePath('/td/'), '/td/api/phytory-loops');
    assert.equal(LOOP_CONTEXT_WIKI_PATH, '.phytory/wiki/loop-context.md');
    assert.equal(LOOP_ARTIFACTS_DIR, '.phytory/artifacts/loops');
    assert.equal(LOOP_LOCKS_DIR, '.phytory/runtime/locks');
    assert.deepEqual(LOOP_STATUSES, ['draft', 'active', 'paused']);
    assert.deepEqual(LOOP_TRIGGER_TYPES, ['event', 'schedule', 'manual']);
    assert.equal(DEFAULT_EVENT_DEBOUNCE_MS, 1500);

    const nodeId = periodicLoopNodeId('ws-1', 'weekly-wiki-lint');
    assert.equal(isPeriodicLoopNodeId(nodeId), true);
    assert.equal(isPeriodicLoopNodeId('chief-of-staff:workspace:ws-1'), false);
  });

  it('detects write-state or batch-run intent and guides promotion to /software-factory', () => {
    const writeCheck = detectWriteOrBatchIntent({
      title: '自动改代码并提交 PR',
      writesCode: true,
      preSteps: ['修改 src/ 下脚本并运行批量分析'],
    });
    assert.equal(writeCheck.requiresFactoryPromotion, true);
    assert.equal(writeCheck.targetSkill, 'software-factory');
    assert.ok(writeCheck.reasons.length >= 1);

    const textHeuristic = detectWriteOrBatchIntent({
      title: '每晚批量重跑全量基因数据集并回写工作项状态',
      description: '自动修改数据表并批量重跑 50 个样本',
    });
    assert.equal(textHeuristic.requiresFactoryPromotion, true);
    assert.equal(textHeuristic.targetSkill, 'software-factory');

    const readOnlyCheck = detectWriteOrBatchIntent({
      title: '每周工作区百科 Lint 只读巡检',
      description: '扫描 .phytory/wiki/ 锚点漂移并推送决策简报，不改写文件',
      preSteps: ['读取 .phytory/wiki/index.md', '生成决策简报'],
    });
    assert.equal(readOnlyCheck.requiresFactoryPromotion, false);
  });

  it('blocks user-only skills from being auto-invoked inside a background loop', () => {
    const blocked = assertLoopReadonlyBoundary({
      title: '定时自动起草论文',
      targetSkills: ['paper-draft'],
    });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.code, 'USER_ONLY_SKILL_FORBIDDEN');
    assert.match(blocked.message, /paper-draft/);

    const blockedLit = assertLoopReadonlyBoundary({
      title: '每周自动文献审计',
      targetSkills: ['lit-review'],
    });
    assert.equal(blockedLit.allowed, false);
    assert.equal(blockedLit.code, 'USER_ONLY_SKILL_FORBIDDEN');

    const allowedComposable = assertLoopReadonlyBoundary({
      title: '工作区百科只读巡检',
      targetSkills: ['research'],
    });
    assert.equal(allowedComposable.allowed, true);
  });

  it('coalesces multiple missed schedule cycles during app downtime into one single digest without avalanche', () => {
    const closedAt = Date.parse('2026-11-29T00:00:00.000Z');
    const reopenedAt = Date.parse('2026-11-29T12:30:00.000Z');
    const digest = computeMissedScheduleDigest(
      {
        id: 'loop-daily-lint',
        title: '百科巡检',
        status: 'active',
        trigger_type: 'schedule',
        interval_minutes: 60,
        lastRunAt: '2026-11-28T23:00:00.000Z',
      },
      { nowMs: reopenedAt, appClosedAtMs: closedAt },
    );

    assert.ok(digest !== null);
    assert.equal(digest.missedCount, 12);
    assert.equal(digest.singleDigest, true);
    assert.equal(digest.autoCatchUpCount, 0);
    assert.match(digest.summary, /12/);

    // Draft or paused loops never produce missed-schedule digests
    const draftDigest = computeMissedScheduleDigest(
      {
        id: 'loop-draft',
        title: '草稿循环',
        status: 'draft',
        trigger_type: 'schedule',
        interval_minutes: 60,
      },
      { nowMs: reopenedAt, appClosedAtMs: closedAt },
    );
    assert.equal(draftDigest, null);
  });

  it('builds explicit activation boundary confirmation summary', () => {
    const loop = normalizeLoopSpec({
      title: 'Wiki 锚点巡检',
      trigger_type: 'event',
      event_source: 'wiki-file-change',
      debounce_ms: 2000,
      max_runs_per_hour: 4,
      pre_steps: ['读取 .phytory/wiki/index.md', '检查锚点漂移'],
    });
    assert.equal(loop.status, 'draft');
    const boundary = buildActivationBoundarySummary(loop);
    assert.equal(boundary.loopId, loop.id);
    assert.ok(boundary.items.length >= 4);
    assert.ok(boundary.items.some((line) => line.includes('只读')));
    assert.ok(boundary.items.some((line) => line.includes('loop-')));
    assert.ok(boundary.items.some((line) => line.includes('2')));
  });

  it('validates and instantiates domain-pack loop templates as draft with lossless extensions.<packId> and zero silent activation', () => {
    const autoActivateRejected = validateDomainPackLoopTemplate(
      {
        id: 'weekly-alert',
        title: '领域文献周报',
        trigger_type: 'schedule',
        interval_minutes: 10080,
        autoActivate: true,
      },
      'bio-lit-pack',
    );
    assert.equal(autoActivateRejected.ok, false);
    assert.equal(autoActivateRejected.code, 'AUTO_ACTIVATE_FORBIDDEN');

    const activeStatusRejected = validateDomainPackLoopTemplate(
      {
        id: 'weekly-alert',
        title: '领域文献周报',
        trigger_type: 'schedule',
        status: 'active',
      },
      'bio-lit-pack',
    );
    assert.equal(activeStatusRejected.ok, false);
    assert.equal(activeStatusRejected.code, 'AUTO_ACTIVATE_FORBIDDEN');

    const userOnlyRejected = validateDomainPackLoopTemplate(
      {
        id: 'auto-lit-review',
        title: '自动文献审计',
        trigger_type: 'schedule',
        target_skills: ['lit-review'],
      },
      'bio-lit-pack',
    );
    assert.equal(userOnlyRejected.ok, false);
    assert.equal(userOnlyRejected.code, 'USER_ONLY_SKILL_FORBIDDEN');

    const validTemplate = {
      id: 'preprint-watch',
      title: '预印本摘要巡检',
      trigger_type: 'event',
      event_source: 'materials-imported',
      checkpoint_policy: 'push-right-brief',
      pre_steps: ['核对新导入文献元数据', '整理关键差异'],
      extensions: {
        'bio-lit-pack': {
          journalScope: ['preprint-open'],
          minCitationWeight: 0.7,
        },
      },
    };
    const validResult = validateDomainPackLoopTemplate(validTemplate, 'bio-lit-pack');
    assert.equal(validResult.ok, true);

    const instantiated = instantiateDomainPackLoopTemplate(validTemplate, 'bio-lit-pack');
    assert.equal(instantiated.status, 'draft');
    assert.equal(instantiated.read_only, true);
    assert.equal(instantiated.source_pack_id, 'bio-lit-pack');
    assert.deepEqual(instantiated.extensions['bio-lit-pack'], {
      journalScope: ['preprint-open'],
      minCitationWeight: 0.7,
    });
    assert.equal(validateLoopFrontmatter(instantiated).ok, true);
  });
});
