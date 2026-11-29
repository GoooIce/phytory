import { useEffect, useState, useSyncExternalStore } from 'react';
import { Handle, Position } from '@xyflow/react';
import {
  FACTORY_EXTERNAL_EXECUTORS,
  buildFactoryActivationBoundarySummary,
  type FactoryBlueprintCardState,
} from '../../../packages/workbench-protocols/src/phytory-factory-contract.mjs';
import {
  buildExternalExecutorWizardPreset,
  type WizardExternalExecutorKind,
} from '../../../packages/workbench-protocols/src/phytory-wizard-contract.mjs';
import {
  getBgGuardSnapshot,
  subscribeBgGuardStore,
} from '../lib/phytory-bg-guard-client.ts';
import { openPhytoryWizardDrawer } from '../lib/phytory-collab-ui-store.ts';
import {
  activateFactoryBlueprintApi,
  decideFactoryBrake3Api,
  exportFactoryExternalExecutorApi,
  pauseFactoryBlueprintApi,
  runFactorySandboxApi,
  updateFactoryBlueprintApi,
  upsertFactoryPipelineCanvasNode,
  validateFactoryBlueprintApi,
  type FactoryRouteRejectionError,
} from '../lib/phytory-factory-client.ts';
import { useZoomTier } from '../lib/use-zoom-tier.ts';
import { useWorkbench } from '../store.ts';
import { OverviewCardShell } from './nodes/OverviewCardShell.tsx';
import type { WorkbenchCardProps } from './types.ts';

function statusLabelZh(factory: FactoryBlueprintCardState): string {
  if (factory.circuitBreakerOpen && factory.spec.status === 'paused') return '熔断暂停';
  if (factory.spec.status === 'active') {
    return factory.spec.activation_stage === 'gated_write_brake3'
      ? '运行中 · 刹车 3 门控写态'
      : '运行中 · 仅只读/草案分支';
  }
  if (factory.spec.status === 'validated') return '已校验 validated';
  if (factory.spec.status === 'paused') return '已暂停 paused';
  return '草稿 draft';
}

function stageTone(status: string): string {
  if (status === 'passed' || status === 'active' || status === 'approved') return 'ok';
  if (status === 'awaiting_human' || status === 'ready' || status === 'configured') return 'warn';
  if (status === 'failed' || status === 'blocked' || status === 'missing' || status === 'rejected') return 'error';
  return 'neutral';
}

const EXECUTOR_LABELS: Record<WizardExternalExecutorKind, string> = {
  docker: 'Docker',
  snakemake: 'Snakemake',
  nextflow: 'Nextflow',
  slurm: 'HPC Slurm',
  'github-actions': 'GitHub Actions',
};

/**
 * Independent `/software-factory` Factory Pipeline Region Frame (Spec #33, Ticket #51, ADR-0006).
 *
 * Strictly isolated from the ordinary work-item blocking DAG. Displays:
 *   - Directed 5-stage pipeline (`Trigger → 一次性无状态 Run → 刹车 1 → 刹车 2 → 刹车 3`)
 *   - Local single-machine default slots + declarative external executor export & `/wizard` launch
 *   - Five-question completeness + per-entry duplicate-ticket prevention + Three Brakes gate
 *   - Mandatory `Start slow` staged activation (`draft -> readonly_or_draft_branch -> gated_write_brake3`)
 *   - Brake 3 human re-entry Decision Brief approval / rejection
 */
export function FactoryPipelineRegionCard({ id, data, selected }: WorkbenchCardProps) {
  const tier = useZoomTier();
  const factory = data.factoryPipeline as FactoryBlueprintCardState | undefined;
  const readOnly = useWorkbench((s) => s.readOnly);
  const notify = useWorkbench((s) => s.notify);
  const requestConfirm = useWorkbench((s) => s.requestConfirm);
  const bgGuard = useSyncExternalStore(
    subscribeBgGuardStore,
    getBgGuardSnapshot,
    getBgGuardSnapshot,
  );

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [fiveQOpen, setFiveQOpen] = useState(!factory?.gate.passed);
  const [selectedExecutor, setSelectedExecutor] = useState<WizardExternalExecutorKind>('snakemake');
  const [exportedPreview, setExportedPreview] = useState<{
    executorKind: WizardExternalExecutorKind;
    filename: string;
    relativePath: string;
    content: string;
  } | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const [qTrigger, setQTrigger] = useState(factory?.spec.five_questions.trigger_source ?? '');
  const [qBoundary, setQBoundary] = useState(factory?.spec.five_questions.read_write_boundary ?? '');
  const [qOutputs, setQOutputs] = useState(factory?.spec.five_questions.downstream_outputs ?? '');
  const [qReentry, setQReentry] = useState(factory?.spec.five_questions.human_reentry_point ?? '');
  const [qIdempotency, setQIdempotency] = useState(factory?.spec.five_questions.idempotency_key ?? '');
  const [entrySourceName, setEntrySourceName] = useState(
    factory?.spec.entry_sources[0]?.source ?? 'data/incoming/manifest.json',
  );
  const [entryDedupRule, setEntryDedupRule] = useState(
    factory?.spec.entry_sources[0]?.duplicate_prevention ?? '',
  );
  const [brake1ChecksText, setBrake1ChecksText] = useState(
    factory?.spec.three_brakes.brake1.checks.join('；') ?? '',
  );
  const [brake1Enabled, setBrake1Enabled] = useState(factory?.spec.three_brakes.brake1.enabled ?? false);
  const [brake2Enabled, setBrake2Enabled] = useState(factory?.spec.three_brakes.brake2.enabled ?? false);
  const [brake3Enabled, setBrake3Enabled] = useState(factory?.spec.three_brakes.brake3.enabled ?? false);
  const [retryLimit, setRetryLimit] = useState(factory?.spec.retry_limit ?? 2);

  useEffect(() => {
    if (!factory) return;
    setQTrigger(factory.spec.five_questions.trigger_source);
    setQBoundary(factory.spec.five_questions.read_write_boundary);
    setQOutputs(factory.spec.five_questions.downstream_outputs);
    setQReentry(factory.spec.five_questions.human_reentry_point);
    setQIdempotency(factory.spec.five_questions.idempotency_key);
    if (factory.spec.entry_sources[0]) {
      setEntrySourceName(factory.spec.entry_sources[0].source);
      setEntryDedupRule(factory.spec.entry_sources[0].duplicate_prevention);
    }
    setBrake1ChecksText(factory.spec.three_brakes.brake1.checks.join('；'));
    setBrake1Enabled(factory.spec.three_brakes.brake1.enabled);
    setBrake2Enabled(factory.spec.three_brakes.brake2.enabled);
    setBrake3Enabled(factory.spec.three_brakes.brake3.enabled);
    setRetryLimit(factory.spec.retry_limit);
  }, [factory]);

  if (!factory) return null;

  const syncFactoryNode = (nextFactory: FactoryBlueprintCardState) => {
    useWorkbench.setState((state) => ({
      nodes: upsertFactoryPipelineCanvasNode(state.nodes, nextFactory),
      dirty: true,
      revision: state.revision + 1,
    }));
  };

  const handleSaveFiveQuestions = async () => {
    if (busyAction || readOnly) return;
    setBusyAction('save');
    setInlineError(null);
    try {
      const checks = brake1ChecksText
        .split(/[;；,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const dedupKey = qIdempotency.trim();
      const res = await updateFactoryBlueprintApi({
        workspaceId: factory.workspaceId,
        factoryId: factory.id,
        five_questions: {
          trigger_source: qTrigger.trim(),
          read_write_boundary: qBoundary.trim(),
          downstream_outputs: qOutputs.trim(),
          human_reentry_point: qReentry.trim(),
          idempotency_key: dedupKey,
        },
        entry_sources: [
          {
            id: factory.spec.entry_sources[0]?.id || 'primary-entry',
            kind: 'event',
            source: entrySourceName.trim() || 'workspace-event',
            dedup_key: dedupKey,
            duplicate_prevention: entryDedupRule.trim(),
          },
        ],
        three_brakes: {
          brake1: {
            enabled: brake1Enabled,
            profile: factory.spec.three_brakes.brake1.profile,
            checks,
          },
          brake2: {
            enabled: brake2Enabled,
            dual_axis_review: brake2Enabled,
          },
          brake3: {
            enabled: brake3Enabled,
            human_reentry_brief: brake3Enabled,
          },
        },
        retry_limit: retryLimit,
      });
      syncFactoryNode(res.factory);
      notify('success', `已保存工厂蓝图五问与三道刹车配置（${res.factory.relativePath}）。`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : '保存工厂蓝图配置失败';
      setInlineError(msg);
      notify('error', msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleValidate = async () => {
    if (busyAction || readOnly) return;
    setBusyAction('validate');
    setInlineError(null);
    try {
      const res = await validateFactoryBlueprintApi({
        workspaceId: factory.workspaceId,
        factoryId: factory.id,
      });
      syncFactoryNode(res.factory);
      setFiveQOpen(false);
      notify('success', `已通过五问完备性与三道刹车校验，「${res.factory.spec.title}」已转为 validated。`);
    } catch (error) {
      const routeErr = error as FactoryRouteRejectionError;
      const msg = routeErr.message || '五问完备性校验未通过';
      setInlineError(msg);
      setFiveQOpen(true);
      notify('error', msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleActivateStage = async (targetStage: 'readonly_or_draft_branch' | 'gated_write_brake3') => {
    if (busyAction || readOnly) return;
    if (bgGuard.emergencyStopped) {
      notify('error', '顶栏全局急停已开启，请先解除急停后再启用工厂蓝图。');
      return;
    }

    const summary = buildFactoryActivationBoundarySummary(factory.spec, targetStage);
    const accepted = await requestConfirm({
      title: `边界确认：${targetStage === 'readonly_or_draft_branch' ? 'Start slow 首启（仅只读/草案分支）' : '升级至刹车 3 门控写态'}`,
      message: targetStage === 'readonly_or_draft_branch'
        ? '首次启用只开放只读分析或草案/分支产出，严禁改写基础分支或原始数据。请核对以下边界：'
        : '升级后仍强制保留三道刹车，所有写主干、改数据或外部提交都会停在刹车 3 人类重入点待批。请核对以下边界：',
      details: summary.items,
      confirmLabel: targetStage === 'readonly_or_draft_branch' ? '确认首启（只读/草案）' : '确认升级至刹车 3 门控',
      cancelLabel: '取消',
      defaultFocus: 'cancel',
    });
    if (!accepted) return;

    setBusyAction(`activate:${targetStage}`);
    setInlineError(null);
    try {
      const res = await activateFactoryBlueprintApi({
        workspaceId: factory.workspaceId,
        factoryId: factory.id,
        targetStage,
        boundaryConfirmed: true,
        humanConfirmed: true,
      });
      syncFactoryNode(res.factory);
      notify(
        'success',
        targetStage === 'readonly_or_draft_branch'
          ? `已完成 Start slow 首启（只读/草案分支）：「${res.factory.spec.title}」。`
          : `已升级至刹车 3 门控写态：「${res.factory.spec.title}」（写主干与改数据必停刹车 3）。`,
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : '分级激活失败';
      setInlineError(msg);
      notify('error', msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handlePause = async () => {
    if (busyAction || readOnly) return;
    setBusyAction('pause');
    setInlineError(null);
    try {
      const res = await pauseFactoryBlueprintApi({
        workspaceId: factory.workspaceId,
        factoryId: factory.id,
      });
      syncFactoryNode(res.factory);
      notify('info', `已暂停自动化工厂「${res.factory.spec.title}」。`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '暂停工厂失败');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunSandbox = async (writeTarget: 'draft_branch' | 'base_branch') => {
    if (busyAction || readOnly) return;
    setBusyAction(`run:${writeTarget}`);
    setInlineError(null);
    try {
      const res = await runFactorySandboxApi({
        workspaceId: factory.workspaceId,
        factoryId: factory.id,
        writeTarget,
        entrySourceId: factory.spec.entry_sources[0]?.id || 'primary-entry',
        dedupKey: `${writeTarget}-${Date.now()}`,
      });
      syncFactoryNode(res.factory);
      if (res.circuitBreakerTripped) {
        notify('error', `「${factory.spec.title}」连续失败触发自动熔断，已切回 paused。`);
      } else if (res.run?.status === 'awaiting_brake3') {
        notify('info', `本次「${writeTarget}」运行已停在刹车 3 人类重入点，请审阅决策简报后拍板。`);
      } else {
        notify('success', `一次性无状态沙箱试跑已完成（${res.run?.sandboxDir ?? '.phytory/runtime/runs/'}）。`);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : '运行本地工厂沙箱失败';
      setInlineError(msg);
      notify('error', msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleBrake3Decision = async (runId: string, decision: 'approve' | 'reject') => {
    if (busyAction || readOnly) return;
    if (decision === 'approve') {
      const accepted = await requestConfirm({
        title: `刹车 3 人类重入签收：${factory.spec.title}`,
        message: '你即将批准放行本次经刹车 1 与刹车 2 校验的沙箱产物。确认后将记录本次人工批准状态：',
        details: [
          `运行编号：${runId}`,
          `目标：${factory.pendingBrake3Run?.writeTarget ?? 'base_branch'}`,
          `沙箱路径：${factory.pendingBrake3Run?.sandboxDir ?? '.phytory/runtime/runs/'}`,
        ],
        confirmLabel: '确认批准放行',
        cancelLabel: '暂不放行',
        defaultFocus: 'cancel',
      });
      if (!accepted) return;
    }

    setBusyAction(`brake3:${decision}`);
    setInlineError(null);
    try {
      const res = await decideFactoryBrake3Api({
        workspaceId: factory.workspaceId,
        factoryId: factory.id,
        runId,
        decision,
        humanConfirmed: true,
      });
      syncFactoryNode(res.factory);
      notify(
        decision === 'approve' ? 'success' : 'info',
        decision === 'approve' ? '已在刹车 3 批准放行本次工厂产出。' : '已在刹车 3 退回本次工厂写入请求。',
      );
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '提交刹车 3 决策失败');
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportExecutor = async () => {
    if (busyAction || readOnly) return;
    setBusyAction('export');
    setInlineError(null);
    try {
      const res = await exportFactoryExternalExecutorApi({
        workspaceId: factory.workspaceId,
        factoryId: factory.id,
        executorKind: selectedExecutor,
      });
      syncFactoryNode(res.factory);
      setExportedPreview({
        executorKind: selectedExecutor,
        filename: res.exported.filename,
        relativePath: res.relativePath,
        content: res.exported.content,
      });
      notify('success', `已导出 ${EXECUTOR_LABELS[selectedExecutor]} 声明式编排模板：${res.relativePath}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : '导出外部执行器模板失败';
      setInlineError(msg);
      notify('error', msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenExternalWizard = () => {
    const presetDefinition = buildExternalExecutorWizardPreset(selectedExecutor, {
      factorySlug: factory.slug,
      idempotencyKey: factory.spec.five_questions.idempotency_key || 'run_id+input_sha256',
    });
    openPhytoryWizardDrawer({
      presetDefinition,
      workItemTitle: `${factory.spec.title} · ${EXECUTOR_LABELS[selectedExecutor]}`,
    });
  };

  const statusTone = factory.circuitBreakerOpen
    ? 'error'
    : factory.spec.status === 'active'
      ? 'active'
      : factory.spec.status === 'validated'
        ? 'validated'
        : factory.spec.status === 'paused'
          ? 'paused'
          : 'draft';

  const latestBrief = factory.pendingBrake3Run?.brief ?? factory.latestRun?.brief ?? null;

  return (
    <article
      className={[
        'wb-card',
        'wb-factory-region',
        `wb-factory-region--${statusTone}`,
        selected ? 'is-selected' : '',
        tier === 'overview' ? 'is-overview' : '',
      ].filter(Boolean).join(' ')}
      data-workbench-node-id={id}
      data-factory-region=""
      data-factory-id={factory.id}
      data-factory-slug={factory.slug}
      data-factory-status={factory.spec.status}
      data-factory-stage={factory.spec.activation_stage}
      data-factory-dag-isolated="true"
      aria-label={`自动化工厂流水线区域框：${factory.spec.title}`}
    >
      <Handle
        type="target"
        position={Position.Left}
        id="in"
        isConnectable={false}
        className="wb-handle wb-handle--anchor wb-handle--anchor-left"
      />
      <Handle
        type="source"
        position={Position.Right}
        id="out"
        isConnectable={false}
        className="wb-handle wb-handle--anchor wb-handle--anchor-right"
      />

      {tier === 'overview' ? (
        <OverviewCardShell
          icon="layers"
          tone="workflow"
          title={factory.spec.title}
          summary={`${statusLabelZh(factory)} · 试跑 ${factory.completedReadonlyRuns} 次`}
          status={
            factory.circuitBreakerOpen
              ? 'failed'
              : factory.pendingBrake3Run
                ? 'waiting'
                : factory.spec.status === 'active'
                  ? 'running'
                  : 'draft'
          }
          statusLabel={statusLabelZh(factory)}
        />
      ) : (
        <div className="wb-factory-inner">
          <header className="wb-factory-head drag-handle">
            <div className="wb-factory-head-left">
              <span className="wb-factory-kind-badge">工厂流水线区域框</span>
              <span className={`wb-factory-status-pill wb-factory-status-pill--${statusTone}`} data-factory-status-pill="">
                {statusLabelZh(factory)}
              </span>
              {factory.spec.source_pack_id ? (
                <span className="wb-factory-pack-pill">领域包：{factory.spec.source_pack_id}</span>
              ) : null}
            </div>
            <div className="wb-factory-head-right">
              <code className="wb-factory-path" title="蓝图真源路径">{factory.relativePath}</code>
              <span className="wb-factory-dag-pill">独立于工作项阻塞 DAG</span>
            </div>
          </header>

          <h3 className="wb-factory-title">{factory.spec.title}</h3>

          <div className="wb-factory-body nodrag nopan">
            {/* 5-stage directed pipeline graph */}
            <section className="wb-factory-flow" data-factory-flow-graph="">
              <div className="wb-factory-section-label">
                有向流水线图：Trigger → 一次性无状态 Run → 三道刹车
              </div>
              <div className="wb-factory-flow-track">
                {factory.pipelineGraph.nodes.map((stage, idx) => (
                  <div key={stage.id} className="wb-factory-flow-step-wrap">
                    <div
                      className={`wb-factory-stage wb-factory-stage--${stageTone(stage.status)}`}
                      data-factory-stage-node={stage.id}
                      data-factory-stage-status={stage.status}
                    >
                      <span className="wb-factory-stage-title">{stage.label}</span>
                      <span className="wb-factory-stage-detail">{stage.detail}</span>
                    </div>
                    {idx < factory.pipelineGraph.edges.length ? (
                      <div className="wb-factory-flow-arrow" aria-hidden="true">
                        <span className="wb-factory-flow-arrow-label">
                          {factory.pipelineGraph.edges[idx]?.label}
                        </span>
                        <span className="wb-factory-flow-arrow-glyph">→</span>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            </section>

            {/* Local single-machine default slots + declarative external executor bridge */}
            <section className="wb-factory-slots-grid" data-factory-slots="">
              <div className="wb-factory-slots-card">
                <div className="wb-factory-section-label">本地单机默认槽位</div>
                <dl className="wb-factory-kv">
                  <div><dt>Tracker</dt><dd><code>{factory.spec.local_slots.tracker}</code></dd></div>
                  <div><dt>仓 / 目录</dt><dd><code>{factory.spec.local_slots.repository}</code></dd></div>
                  <div><dt>Runner</dt><dd><code>{factory.spec.local_slots.runner}</code></dd></div>
                  <div><dt>可观测性</dt><dd><code>{factory.spec.local_slots.observability}</code></dd></div>
                </dl>
              </div>

              <div className="wb-factory-slots-card" data-factory-external-bridge="">
                <div className="wb-factory-section-label">
                  外部执行器声明式桥接（宿主不充当集群调度器）
                </div>
                <div className="wb-factory-executor-row">
                  <select
                    className="wb-select"
                    value={selectedExecutor}
                    onChange={(e) => setSelectedExecutor(e.target.value as WizardExternalExecutorKind)}
                    data-factory-executor-select=""
                    aria-label="选择外部执行器类型"
                  >
                    {FACTORY_EXTERNAL_EXECUTORS.map((kind) => (
                      <option key={kind} value={kind}>{EXECUTOR_LABELS[kind]}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-factory-export-template=""
                    disabled={busyAction !== null || readOnly}
                    onClick={() => void handleExportExecutor()}
                  >
                    {busyAction === 'export' ? '导出中…' : '导出编排模板'}
                  </button>
                  <button
                    type="button"
                    className="wb-toolbar-btn wb-toolbar-btn--primary"
                    data-factory-open-wizard=""
                    onClick={handleOpenExternalWizard}
                  >
                    打开 /wizard 向导
                  </button>
                </div>
                {exportedPreview ? (
                  <div className="wb-factory-exported-box" data-factory-exported-preview="">
                    <div className="wb-factory-exported-meta">
                      <span>已导出：<code>{exportedPreview.relativePath}</code></span>
                      <span className="wb-factory-badge-soft">仅声明式模板</span>
                    </div>
                    <pre className="wb-factory-exported-code">{exportedPreview.content}</pre>
                  </div>
                ) : factory.exportedTemplates.length > 0 ? (
                  <div className="wb-factory-exported-meta">
                    最近导出：<code>{factory.exportedTemplates[0]?.relativePath}</code>
                  </div>
                ) : (
                  <p className="wb-factory-muted">
                    默认使用本地单机沙箱；需要对接外部集群或 CI 时，仅做声明式接口与幂等键导出。
                  </p>
                )}
              </div>
            </section>

            {/* Circuit breaker & emergency stop banners */}
            {factory.circuitBreakerOpen ? (
              <div className="wb-factory-banner wb-factory-banner--error" data-factory-breaker-banner={factory.id}>
                已连续失败 {factory.consecutiveFailures} 次并自动熔断切回 paused。排查原因后，需由人工重新确认边界恢复。
              </div>
            ) : null}

            {inlineError ? (
              <div className="wb-factory-banner wb-factory-banner--error" data-factory-inline-error="">
                {inlineError}
              </div>
            ) : null}

            {/* Hard Gate 1: Five Questions + Entry-Source Dedup + Three Brakes */}
            <section className="wb-factory-gate-panel" data-factory-five-questions="">
              <div className="wb-factory-gate-head">
                <div className="wb-factory-gate-title">
                  <span>门禁 1：五问完备性、防重复建单与三道刹车</span>
                  <span
                    className={`wb-factory-gate-badge ${factory.gate.passed ? 'is-pass' : 'is-blocked'}`}
                    data-factory-gate-passed={factory.gate.passed ? 'true' : 'false'}
                  >
                    {factory.gate.passed ? '已齐备' : `缺少 ${factory.gate.reasons.length} 项`}
                  </span>
                </div>
                <button
                  type="button"
                  className="wb-link-btn"
                  data-factory-toggle-fiveq=""
                  onClick={() => setFiveQOpen((v) => !v)}
                >
                  {fiveQOpen ? '收起五问清单' : '展开编辑五问'}
                </button>
              </div>

              {!factory.gate.passed ? (
                <ul className="wb-factory-gate-reasons" data-factory-gate-reasons="">
                  {factory.gate.reasons.slice(0, 4).map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              ) : null}

              {fiveQOpen ? (
                <div className="wb-factory-fiveq-form">
                  <label className="wb-factory-field">
                    <span>1. 触发源</span>
                    <input
                      type="text"
                      className="wb-input"
                      value={qTrigger}
                      onChange={(e) => setQTrigger(e.target.value)}
                      placeholder="例如：data/incoming/manifest.json 变更事件"
                      data-factory-q-trigger=""
                    />
                  </label>
                  <label className="wb-factory-field">
                    <span>2. 读写边界</span>
                    <input
                      type="text"
                      className="wb-input"
                      value={qBoundary}
                      onChange={(e) => setQBoundary(e.target.value)}
                      placeholder="例如：原始数据只读，产物仅写入隔离沙箱或草案分支"
                      data-factory-q-boundary=""
                    />
                  </label>
                  <label className="wb-factory-field">
                    <span>3. 下游产出</span>
                    <input
                      type="text"
                      className="wb-input"
                      value={qOutputs}
                      onChange={(e) => setQOutputs(e.target.value)}
                      placeholder="例如：质控指标表与图表摘要，不直写基础分支"
                      data-factory-q-outputs=""
                    />
                  </label>
                  <label className="wb-factory-field">
                    <span>4. 人类重入点</span>
                    <input
                      type="text"
                      className="wb-input"
                      value={qReentry}
                      onChange={(e) => setQReentry(e.target.value)}
                      placeholder="例如：刹车 3 决策简报处由研究者签收后再放行"
                      data-factory-q-reentry=""
                    />
                  </label>
                  <div className="wb-factory-two-col">
                    <label className="wb-factory-field">
                      <span>5. 防重入幂等键</span>
                      <input
                        type="text"
                        className="wb-input"
                        value={qIdempotency}
                        onChange={(e) => setQIdempotency(e.target.value)}
                        placeholder="batch_id+input_sha256"
                        data-factory-q-idempotency=""
                      />
                    </label>
                    <label className="wb-factory-field">
                      <span>入口源防重复建单规则</span>
                      <input
                        type="text"
                        className="wb-input"
                        value={entryDedupRule}
                        onChange={(e) => setEntryDedupRule(e.target.value)}
                        placeholder="按幂等键去重，避免重复建单"
                        data-factory-entry-dedup=""
                      />
                    </label>
                  </div>
                  <div className="wb-factory-brakes-row">
                    <label className="wb-factory-check">
                      <input
                        type="checkbox"
                        checked={brake1Enabled}
                        onChange={(e) => setBrake1Enabled(e.target.checked)}
                        data-factory-brake1-check=""
                      />
                      <span>刹车 1（确定性门禁）</span>
                    </label>
                    <label className="wb-factory-check">
                      <input
                        type="checkbox"
                        checked={brake2Enabled}
                        onChange={(e) => setBrake2Enabled(e.target.checked)}
                        data-factory-brake2-check=""
                      />
                      <span>刹车 2（冷眼独立双轴复核）</span>
                    </label>
                    <label className="wb-factory-check">
                      <input
                        type="checkbox"
                        checked={brake3Enabled}
                        onChange={(e) => setBrake3Enabled(e.target.checked)}
                        data-factory-brake3-check=""
                      />
                      <span>刹车 3（人类重入决策简报）</span>
                    </label>
                    <label className="wb-factory-retry-field">
                      <span>重试上限（≤ 2）</span>
                      <input
                        type="number"
                        min={1}
                        max={2}
                        className="wb-input wb-factory-retry-input"
                        value={retryLimit}
                        onChange={(e) => setRetryLimit(Number(e.target.value) || 2)}
                        data-factory-retry-limit=""
                      />
                    </label>
                  </div>
                  <label className="wb-factory-field">
                    <span>刹车 1 只读校验项（分号分隔）</span>
                    <input
                      type="text"
                      className="wb-input"
                      value={brake1ChecksText}
                      onChange={(e) => setBrake1ChecksText(e.target.value)}
                      placeholder="data_sha256 校验；产物非空且零 MOCK_PLACEHOLDER"
                      data-factory-brake1-checks=""
                    />
                  </label>
                  <div className="wb-factory-form-actions">
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      data-factory-save-config=""
                      disabled={busyAction !== null || readOnly}
                      onClick={() => void handleSaveFiveQuestions()}
                    >
                      {busyAction === 'save' ? '保存中…' : '保存五问与刹车配置'}
                    </button>
                    <button
                      type="button"
                      className="wb-toolbar-btn wb-toolbar-btn--primary"
                      data-factory-validate=""
                      disabled={busyAction !== null || readOnly}
                      onClick={() => void handleValidate()}
                    >
                      {busyAction === 'validate' ? '校验中…' : '校验并转为 validated'}
                    </button>
                  </div>
                </div>
              ) : null}
            </section>

            {/* Hard Gate 2: Start slow staged activation + sandbox run controls */}
            <section className="wb-factory-controls" data-factory-controls="">
              <div className="wb-factory-controls-row">
                {factory.spec.status === 'draft' ? (
                  <button
                    type="button"
                    className="wb-toolbar-btn wb-toolbar-btn--primary"
                    data-factory-validate-quick=""
                    disabled={busyAction !== null || readOnly}
                    onClick={() => void handleValidate()}
                  >
                    {busyAction === 'validate' ? '校验中…' : '执行五问校验（转 validated）'}
                  </button>
                ) : null}

                {factory.spec.status !== 'active' || factory.spec.activation_stage === 'draft' ? (
                  <button
                    type="button"
                    className="wb-toolbar-btn wb-toolbar-btn--primary"
                    data-factory-activate-stage1=""
                    disabled={busyAction !== null || readOnly || bgGuard.emergencyStopped}
                    onClick={() => void handleActivateStage('readonly_or_draft_branch')}
                  >
                    {busyAction === 'activate:readonly_or_draft_branch'
                      ? '启用中…'
                      : 'Start slow 首启（仅只读/草案分支）'}
                  </button>
                ) : null}

                {factory.spec.status === 'active' && factory.spec.activation_stage === 'readonly_or_draft_branch' ? (
                  <>
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      data-factory-run-stage1=""
                      disabled={busyAction !== null || readOnly || bgGuard.emergencyStopped}
                      onClick={() => void handleRunSandbox('draft_branch')}
                    >
                      {busyAction === 'run:draft_branch' ? '试跑中…' : '试跑本地沙箱（草案分支）'}
                    </button>
                    <button
                      type="button"
                      className="wb-toolbar-btn wb-toolbar-btn--primary"
                      data-factory-activate-stage2=""
                      disabled={busyAction !== null || readOnly || bgGuard.emergencyStopped}
                      onClick={() => void handleActivateStage('gated_write_brake3')}
                    >
                      {busyAction === 'activate:gated_write_brake3'
                        ? '升级中…'
                        : `升级至刹车 3 门控写态（已试跑 ${factory.completedReadonlyRuns} 次）`}
                    </button>
                  </>
                ) : null}

                {factory.spec.status === 'active' && factory.spec.activation_stage === 'gated_write_brake3' ? (
                  <button
                    type="button"
                    className="wb-toolbar-btn wb-toolbar-btn--primary"
                    data-factory-run-brake3=""
                    disabled={busyAction !== null || readOnly || bgGuard.emergencyStopped}
                    onClick={() => void handleRunSandbox('base_branch')}
                  >
                    {busyAction === 'run:base_branch' ? '运行中…' : '运行写主干流程（停在刹车 3）'}
                  </button>
                ) : null}

                {factory.spec.status === 'active' ? (
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-factory-pause=""
                    disabled={busyAction !== null || readOnly}
                    onClick={() => void handlePause()}
                  >
                    {busyAction === 'pause' ? '暂停中…' : '一键暂停'}
                  </button>
                ) : null}

                <span className="wb-factory-lock-hint" title={`防重入锁：${factory.lockPath}`}>
                  锁：{factory.lockHeld ? '持有中' : '空闲'} · 共享后台 {bgGuard.activeCount}/{bgGuard.concurrencyLimit}
                </span>
              </div>
            </section>

            {/* Brake 3 Human Re-entry Decision Brief */}
            {latestBrief ? (
              <section
                className={`wb-factory-brake3-card${factory.pendingBrake3Run ? ' is-pending' : ''}`}
                data-factory-brake3-section=""
                data-factory-brake3-pending={factory.pendingBrake3Run ? 'true' : 'false'}
              >
                <div className="wb-factory-brake3-head">
                  <strong>{latestBrief.title}</strong>
                  <span className="wb-factory-badge-soft">
                    {factory.pendingBrake3Run ? '刹车 3 待人工签收' : '最新决策简报'}
                  </span>
                </div>
                <p className="wb-factory-brake3-headline">{latestBrief.headline}</p>
                {latestBrief.findings.length > 0 ? (
                  <ul className="wb-factory-brief-findings">
                    {latestBrief.findings.slice(0, 3).map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                ) : null}
                {factory.pendingBrake3Run ? (
                  <div className="wb-factory-brake3-actions">
                    <button
                      type="button"
                      className="wb-toolbar-btn wb-toolbar-btn--primary"
                      data-factory-brake3-approve={factory.pendingBrake3Run.runId}
                      disabled={busyAction !== null || readOnly}
                      onClick={() => void handleBrake3Decision(factory.pendingBrake3Run!.runId, 'approve')}
                    >
                      批准放行（刹车 3 签收）
                    </button>
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      data-factory-brake3-reject={factory.pendingBrake3Run.runId}
                      disabled={busyAction !== null || readOnly}
                      onClick={() => void handleBrake3Decision(factory.pendingBrake3Run!.runId, 'reject')}
                    >
                      退回修改
                    </button>
                  </div>
                ) : null}
              </section>
            ) : null}
          </div>
        </div>
      )}
    </article>
  );
}
