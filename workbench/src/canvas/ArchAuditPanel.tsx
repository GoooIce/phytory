/**
 * Architecture Deepening Audit Panel (`/improve-codebase-architecture`, `/codebase-design`,
 * `/setup-ts-deep-modules`) for inline triggering nodes and the right drawer (Spec #33, Ticket #45).
 *
 * Strictly user-triggered (`user-only`), connects to host read-only audit routes,
 * embeds `OfflineSandboxViewer`, handles `audit:select-candidate` inline dual-option
 * deepening discussion, one-click promotion to Spec / Slice, 3-condition ADR rejection,
 * and TS-signal-gated `/setup-ts-deep-modules`.
 */
import { useEffect, useState } from 'react';
import {
  archiveArchAuditApi,
  listArchAuditsApi,
  promoteArchAuditCandidateApi,
  proposeArchAuditRejectAdrApi,
  runArchAuditApi,
  setupTsDeepModulesApi,
} from '../lib/phytory-arch-audit-client.ts';
import {
  applySelectedAuditCandidate,
  buildCanvasTopologySnapshot,
  createInitialArchAuditNodeState,
  type ArchAuditNodeState,
  type PinnedOfflineSandboxData,
} from '../lib/phytory-arch-audit-flow.ts';
import { mergeDomainReceipts } from '../lib/domain-model-session.ts';
import { NODE_WIDTH } from '../lib/graph.ts';
import type { AuditSelectCandidateMessage } from '../lib/phytory-offline-sandbox.ts';
import { DomainDocConflictError } from '../lib/phytory-planning-client.ts';
import { phytoryRegionFrameId, workItemNodeId } from '../lib/phytory-projection.ts';
import { openPhytoryWorkspaceFile } from '../lib/phytory-work-client.ts';
import { useWorkbench } from '../store.ts';
import { OfflineSandboxViewer } from './OfflineSandboxViewer.tsx';

function ensureAuditProvenanceEdge(sourceNodeId: string, targetNodeId: string): void {
  const edgeId = `prov-audit:${sourceNodeId}->${targetNodeId}`;
  useWorkbench.setState((current) => {
    if (current.edges.some((e) => e.source === sourceNodeId && e.target === targetNodeId && e.data.edgeRole === 'provenance')) {
      return current;
    }
    return {
      edges: [
        ...current.edges,
        {
          id: edgeId,
          source: sourceNodeId,
          target: targetNodeId,
          data: {
            isCrossLink: true,
            edgeRole: 'provenance' as const,
            createdAt: new Date().toISOString(),
          },
        },
      ],
      dirty: true,
      revision: current.revision + 1,
    };
  });
}

function pinAuditSandboxToCanvas(sourceNodeId: string, auditState: ArchAuditNodeState): void {
  const wb = useWorkbench.getState();
  const source = wb.nodes.find((n) => n.id === sourceNodeId);
  if (!source || wb.readOnly) return;
  const pinId = `sandbox-pin-${auditState.report.reportId}`;
  const existing = wb.nodes.find((n) => n.id === pinId);
  if (existing) {
    wb.select(pinId);
    wb.focusNode(pinId);
    return;
  }
  const now = new Date().toISOString();
  const sandboxPin: PinnedOfflineSandboxData = {
    mode: 'audit',
    title: `架构深化审计报告 · ${auditState.report.reportId}`,
    reportId: auditState.report.reportId,
    relativePath: auditState.report.reportPath,
    assembledHtml: auditState.assembledHtml,
    bridgeNonce: auditState.bridgeNonce,
    sourceNodeId,
  };
  const pinNode = {
    id: pinId,
    position: {
      x: Math.round(source.position.x + NODE_WIDTH + 96),
      y: Math.round(source.position.y),
    },
    width: 520,
    data: {
      kind: 'thought' as const,
      question: `架构深化审计报告（${auditState.report.reportId}）`,
      response: '',
      summary: `离线沙箱报告 · ${auditState.report.candidates.length} 个深化候选项`,
      topic: '/improve-codebase-architecture',
      isCollapsed: false,
      archived: false,
      tokenCount: 0,
      branchContext: '',
      evidence: null,
      evidenceSummary: '',
      instruction: '',
      linkUrl: '',
      linkTitle: '',
      attachmentNames: [],
      frameColor: 'gray',
      frameCarry: false,
      createdAt: now,
      modifiedAt: now,
      highlights: [],
      highlightCount: 0,
      isRoot: false,
      isBranch: true,
      isEvaluator: false,
      importSource: false,
      phytoryPinnedArtifactPath: auditState.report.reportPath,
      sandboxPin,
    },
  };
  useWorkbench.setState((current) => ({
    nodes: [...current.nodes, pinNode],
    dirty: true,
    revision: current.revision + 1,
  }));
  ensureAuditProvenanceEdge(sourceNodeId, pinId);
  wb.select(pinId);
  wb.focusNode(pinId);
  wb.notify('success', '已将离线架构审计报告钉到画布预览，并保留溯源引用边');
}

export function ArchAuditPanel({
  nodeId,
  workspaceId,
  archAudit,
  variant = 'compact',
  onOpenDrawer,
}: {
  nodeId: string;
  workspaceId: string | null;
  archAudit?: ArchAuditNodeState | null;
  variant?: 'compact' | 'drawer';
  onOpenDrawer?: () => void;
}) {
  const notify = useWorkbench((s) => s.notify);
  const updateNodeData = useWorkbench((s) => s.updateNodeData);
  const applyPhytorySnapshot = useWorkbench((s) => s.applyPhytorySnapshot);
  const readOnly = useWorkbench((s) => s.readOnly);

  const [includeTopologyLens, setIncludeTopologyLens] = useState(false);
  const [running, setRunning] = useState(false);
  const [promoting, setPromoting] = useState<'spec' | 'slice' | null>(null);
  const [tsAvailable, setTsAvailable] = useState<boolean>(archAudit?.tsDeepModulesAvailable ?? false);
  const [tsPreview, setTsPreview] = useState<Array<{ relativePath: string; content: string }> | null>(null);
  const [tsConfirmed, setTsConfirmed] = useState(false);
  const [tsBusy, setTsBusy] = useState(false);
  const [tsAppliedPaths, setTsAppliedPaths] = useState<string[] | null>(null);

  const [rejectOpen, setRejectOpen] = useState(false);
  const [condAlternatives, setCondAlternatives] = useState(true);
  const [condConstraint, setCondConstraint] = useState(true);
  const [condRationale, setCondRationale] = useState(true);
  const [adrTitle, setAdrTitle] = useState('');
  const [adrDecision, setAdrDecision] = useState('');
  const [rejectBusy, setRejectBusy] = useState(false);

  useEffect(() => {
    if (archAudit) {
      setTsAvailable(archAudit.tsDeepModulesAvailable);
      return;
    }
    if (!workspaceId) return;
    let cancelled = false;
    void listArchAuditsApi(workspaceId)
      .then((status) => {
        if (!cancelled) setTsAvailable(status.tsDeepModulesAvailable);
      })
      .catch(() => {
        // Non-fatal probe
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, archAudit]);

  const activeCandidate = archAudit?.selectedCandidateId
    ? archAudit.report.candidates.find((c) => c.id === archAudit.selectedCandidateId) ?? null
    : null;

  const updateAuditState = (next: ArchAuditNodeState) => {
    updateNodeData(nodeId, { archAudit: next }, false);
  };

  const handleRunAudit = async () => {
    if (readOnly || running) return;
    if (!workspaceId) {
      notify('error', '运行 /improve-codebase-architecture 需要先绑定本地工作区');
      return;
    }
    setRunning(true);
    try {
      const wb = useWorkbench.getState();
      const topologySnap = includeTopologyLens
        ? buildCanvasTopologySnapshot(wb.nodes, wb.edges)
        : undefined;
      const res = await runArchAuditApi(workspaceId, {
        includeCanvasTopologyLens: includeTopologyLens,
        canvasTopologySnapshot: topologySnap,
      });
      const nextState = createInitialArchAuditNodeState(res.audit, {
        assembledHtml: res.assembledHtml,
        bridgeNonce: res.bridgeNonce,
        workspaceSignals: res.workspaceSignals,
      });
      updateAuditState(nextState);
      setTsAvailable(res.tsDeepModulesAvailable);
      notify(
        'success',
        `只读架构审计完成（${res.audit.candidates.length} 个候选项），临时报告已写至 ${res.reportPath}`,
      );
      if (variant === 'compact') {
        onOpenDrawer?.();
      }
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setRunning(false);
    }
  };

  const handleSelectCandidateMessage = (message: AuditSelectCandidateMessage) => {
    if (!archAudit) return;
    const next = applySelectedAuditCandidate(archAudit, message);
    updateAuditState(next);
    setRejectOpen(false);
    setAdrTitle(`暂不采纳重构候选项：${message.title}`);
    setAdrDecision(`受当前接口或外部流程硬约束限制，暂不执行「${message.title}」。`);
    notify('info', `已选定候选项「${message.title}」，在节点内联展开双方案深化讨论`);
  };

  const handleArchiveReport = async () => {
    if (!workspaceId || !archAudit) return;
    const res = await archiveArchAuditApi(workspaceId, archAudit.report.reportId);
    updateAuditState({
      ...archAudit,
      report: res.audit,
    });
    notify('success', `审计报告已归档至 ${res.archivedPath}`);
  };

  const handlePromote = async (target: 'spec' | 'slice') => {
    if (!workspaceId || !archAudit || !activeCandidate || promoting) return;
    setPromoting(target);
    try {
      const res = await promoteArchAuditCandidateApi(workspaceId, {
        reportId: archAudit.report.reportId,
        candidateId: activeCandidate.id,
        target,
        selectedOption: archAudit.selectedOption,
        discussionNotes: archAudit.discussionNotes,
      });
      applyPhytorySnapshot(res.snapshot);
      const targetNodeId = target === 'spec'
        ? phytoryRegionFrameId('spec', res.item.slug)
        : workItemNodeId(res.item.id);
      ensureAuditProvenanceEdge(nodeId, targetNodeId);
      updateAuditState({
        ...archAudit,
        promotedWorkItemIds: [...new Set([...archAudit.promotedWorkItemIds, res.item.id])],
      });
      notify(
        'success',
        target === 'spec'
          ? `已显式升格为规格 ${res.item.id}（${res.item.relativePath}）`
          : `已显式升格为执行切片 ${res.item.id}（${res.item.relativePath}）`,
      );
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setPromoting(null);
    }
  };

  const handleSubmitRejectAdr = async () => {
    if (!workspaceId || !archAudit || !activeCandidate || rejectBusy) return;
    setRejectBusy(true);
    try {
      const res = await proposeArchAuditRejectAdrApi(workspaceId, {
        reportId: archAudit.report.reportId,
        candidateId: activeCandidate.id,
        conditions: {
          hasRealAlternatives: condAlternatives,
          crossModuleLongTermConstraint: condConstraint,
          worthRecordingRationale: condRationale,
        },
        apply: true,
        adrTitle: adrTitle.trim() || `暂不采纳重构候选项：${activeCandidate.title}`,
        adrDecision: adrDecision.trim() || `因硬约束暂不执行「${activeCandidate.title}」，记录决策避免后续审计反复重提。`,
        nodeId,
      });
      if (!res.adrQualified) {
        notify('info', res.message ?? '未同时满足 ADR 三条件，仅记录本次暂不采纳');
      } else if (res.receipt) {
        const node = useWorkbench.getState().nodes.find((n) => n.id === nodeId);
        const merged = mergeDomainReceipts(node?.data.domainDocReceipts, [res.receipt]);
        updateNodeData(
          nodeId,
          {
            domainDocReceipts: merged,
            archAudit: {
              ...archAudit,
              rejectedCandidateIds: [...new Set([...archAudit.rejectedCandidateIds, activeCandidate.id])],
            },
          },
          false,
        );
        notify('success', `已按 ADR 三条件记录决策：${res.receipt.relativePath}`);
      }
      setRejectOpen(false);
    } catch (error) {
      if (error instanceof DomainDocConflictError) {
        updateNodeData(
          nodeId,
          {
            domainDocConflict: {
              proposal: {
                target: 'adr',
                action: 'supersede',
                adrTitle: adrTitle.trim() || `暂不采纳重构候选项：${activeCandidate.title}`,
                adrDecision: adrDecision.trim() || `因硬约束暂不执行「${activeCandidate.title}」。`,
              },
              conflicts: error.conflicts,
              requiresAuthorization: error.requiresAuthorization,
              message: error.message,
            },
          },
          false,
        );
        notify('error', error.message);
        return;
      }
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setRejectBusy(false);
    }
  };

  const handlePreviewTsDeepModules = async () => {
    if (!workspaceId || tsBusy) return;
    setTsBusy(true);
    try {
      const res = await setupTsDeepModulesApi(workspaceId, { confirmedByHuman: false, hookIntoBrake1: true });
      setTsPreview(res.files ?? []);
      setTsConfirmed(false);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setTsBusy(false);
    }
  };

  const handleConfirmTsDeepModules = async () => {
    if (!workspaceId || !tsConfirmed || tsBusy) return;
    setTsBusy(true);
    try {
      const res = await setupTsDeepModulesApi(workspaceId, { confirmedByHuman: true, hookIntoBrake1: true });
      setTsAppliedPaths(res.writtenPaths ?? []);
      setTsPreview(null);
      notify('success', `已落盘 dependency-cruiser 规则并挂入刹车 1：${(res.writtenPaths ?? []).join('、')}`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setTsBusy(false);
    }
  };

  return (
    <section
      className={`wb-arch-audit-panel wb-arch-audit-panel--${variant} nodrag nopan`}
      data-arch-audit-panel={nodeId}
      data-arch-audit-variant={variant}
      onClick={(event) => event.stopPropagation()}
    >
      <header className="wb-arch-audit-head">
        <div className="wb-arch-audit-title-row">
          <span className="wb-arch-badge">user-only · Fresh 只读沙箱</span>
          <strong>结构深化审计（/improve-codebase-architecture）</strong>
        </div>
        <label className="wb-arch-checkbox">
          <input
            type="checkbox"
            checked={includeTopologyLens}
            data-arch-topology-lens-toggle=""
            onChange={(event) => setIncludeTopologyLens(event.target.checked)}
          />
          <span>附带画布碎片化拓扑整理透镜（独立建议，绝不自动改布局）</span>
        </label>
        <div className="wb-arch-audit-actions">
          <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--primary"
            data-arch-run-btn=""
            disabled={running || readOnly}
            onClick={() => void handleRunAudit()}
          >
            {running ? '只读扫描中…' : archAudit ? '重新运行只读审计' : '运行 Fresh 只读审计'}
          </button>
          {tsAvailable ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              data-arch-setup-ts-btn=""
              disabled={tsBusy || readOnly}
              onClick={() => void handlePreviewTsDeepModules()}
            >
              /setup-ts-deep-modules 边界规则
            </button>
          ) : null}
        </div>
      </header>

      {tsAvailable && tsPreview ? (
        <section className="wb-arch-ts-card" data-arch-ts-preview="">
          <div className="wb-arch-ts-head">
            <strong>TypeScript 深模块规则预览（需人工确认后写盘，接入刹车 1，不改 .git/hooks）</strong>
          </div>
          {tsPreview.map((file) => (
            <details key={file.relativePath} className="wb-arch-ts-file" open>
              <summary><code>{file.relativePath}</code></summary>
              <pre className="wb-arch-ts-pre">{file.content}</pre>
            </details>
          ))}
          <label className="wb-arch-checkbox">
            <input
              type="checkbox"
              checked={tsConfirmed}
              data-arch-ts-confirm-checkbox=""
              onChange={(event) => setTsConfirmed(event.target.checked)}
            />
            <span>我已核对以上 dependency-cruiser 规则并确认落盘挂入刹车 1 检查</span>
          </label>
          <div className="wb-arch-audit-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-arch-ts-apply-btn=""
              disabled={!tsConfirmed || tsBusy}
              onClick={() => void handleConfirmTsDeepModules()}
            >
              确认落盘规则
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              onClick={() => setTsPreview(null)}
            >
              取消
            </button>
          </div>
        </section>
      ) : null}

      {tsAppliedPaths && tsAppliedPaths.length > 0 ? (
        <div className="wb-arch-ts-done" data-arch-ts-applied="">
          已启用 TS 深模块边界校验（刹车 1）：{tsAppliedPaths.map((p) => <code key={p}>{p}</code>)}
        </div>
      ) : null}

      {archAudit ? (
        <div className="wb-arch-report-shell">
          <div className="wb-arch-report-meta" data-arch-report-meta="">
            <span className="wb-arch-pill">
              {archAudit.report.hotspotSource === 'git-log' ? 'Git 提交热点' : '非 Git 活跃任务/目录回退'}
            </span>
            <span
              className={`wb-arch-pill ${archAudit.report.storageTier === 'archived' ? 'is-archived' : 'is-runtime'}`}
              data-arch-storage-tier={archAudit.report.storageTier}
            >
              {archAudit.report.storageTier === 'archived' ? '已归档' : '临时运行态'}：{archAudit.report.reportPath}
            </span>
            <span className="wb-arch-pill">
              已扫描 {archAudit.report.excludedSummary.scannedFiles} 文件 · 排除 .phytory/runtime/ 与原始大数据
            </span>
          </div>

          {variant === 'compact' ? (
            <div className="wb-arch-audit-actions">
              {onOpenDrawer ? (
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-arch-open-drawer-btn=""
                  onClick={onOpenDrawer}
                >
                  在右侧抽屉展开离线报告
                </button>
              ) : null}
              <button
                type="button"
                className="wb-toolbar-btn"
                data-arch-pin-canvas-btn=""
                onClick={() => pinAuditSandboxToCanvas(nodeId, archAudit)}
              >
                钉到画布预览
              </button>
              {archAudit.report.storageTier === 'runtime' ? (
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-arch-archive-btn=""
                  onClick={() => void handleArchiveReport()}
                >
                  归档到 .phytory/artifacts/audits/
                </button>
              ) : null}
              <button
                type="button"
                className="wb-toolbar-btn"
                data-arch-open-browser-btn=""
                onClick={() => {
                  if (!workspaceId) return;
                  void openPhytoryWorkspaceFile(workspaceId, archAudit.report.reportPath)
                    .then((res) => notify('info', res.opened ? `已在系统浏览器打开：${res.relativePath}` : `原文件路径：${res.relativePath}`))
                    .catch((err) => notify('error', err instanceof Error ? err.message : String(err)));
                }}
              >
                系统浏览器打开原文件
              </button>
            </div>
          ) : (
            <OfflineSandboxViewer
              mode="audit"
              title={`架构深化审计报告 · ${archAudit.report.reportId}`}
              reportId={archAudit.report.reportId}
              workspaceId={workspaceId}
              relativePath={archAudit.report.reportPath}
              assembledHtml={archAudit.assembledHtml}
              bridgeNonce={archAudit.bridgeNonce}
              variant="drawer"
              isRuntimeTemporary={archAudit.report.storageTier === 'runtime'}
              onArchive={handleArchiveReport}
              onPinToCanvas={() => pinAuditSandboxToCanvas(nodeId, archAudit)}
              onSelectCandidate={handleSelectCandidateMessage}
            />
          )}

          {archAudit.report.canvasTopologySuggestions.length > 0 ? (
            <section className="wb-arch-topology-box" data-arch-topology-suggestions="">
              <strong>画布碎片化拓扑整理透镜（仅输出建议，绝不自动改布局）</strong>
              <ul>
                {archAudit.report.canvasTopologySuggestions.map((sug) => (
                  <li key={sug.id}>
                    <strong>{sug.title}</strong>：{sug.suggestion}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {activeCandidate && archAudit.discussionOpen ? (
            <section
              className="wb-arch-discussion"
              data-arch-candidate-discussion={activeCandidate.id}
            >
              <div className="wb-arch-discussion-head">
                <span className="wb-arch-badge">grilling + domain-modeling + codebase-design</span>
                <strong>{activeCandidate.title}</strong>
              </div>
              <div className="wb-arch-vocab-row">
                {activeCandidate.vocabularyTags.map((tag) => (
                  <span key={tag} className="wb-arch-vocab-tag">{tag}</span>
                ))}
              </div>
              <p className="wb-arch-discussion-summary">{activeCandidate.summary}</p>
              {activeCandidate.files.length > 0 ? (
                <div className="wb-arch-files">
                  涉及文件：{activeCandidate.files.map((f) => <code key={f}>{f}</code>)}
                </div>
              ) : null}

              <div className="wb-arch-dual-options" data-arch-dual-options="">
                {(['optionA', 'optionB'] as const).map((optKey) => {
                  const opt = activeCandidate.dualOptions[optKey];
                  const selected = archAudit.selectedOption === optKey;
                  return (
                    <label
                      key={optKey}
                      className={`wb-arch-option-card${selected ? ' is-selected' : ''}`}
                      data-arch-option={optKey}
                    >
                      <div className="wb-arch-option-head">
                        <input
                          type="radio"
                          name={`arch-opt-${nodeId}-${activeCandidate.id}`}
                          checked={selected}
                          onChange={() => updateAuditState({ ...archAudit, selectedOption: optKey })}
                        />
                        <strong>{opt.label}</strong>
                      </div>
                      <div className="wb-arch-option-line"><strong>接口：</strong>{opt.interfaceSummary}</div>
                      <div className="wb-arch-option-line"><strong>接缝：</strong>{opt.seamImpact}</div>
                      <div className="wb-arch-option-line"><strong>取舍：</strong>{opt.tradeoff}</div>
                    </label>
                  );
                })}
              </div>

              <textarea
                className="wb-arch-notes"
                rows={2}
                placeholder="补充领域约束或接口取舍（可选，随升格写入规格/切片正文）"
                data-arch-discussion-notes=""
                value={archAudit.discussionNotes}
                onChange={(event) => updateAuditState({ ...archAudit, discussionNotes: event.target.value })}
              />

              <div className="wb-arch-audit-actions">
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-arch-promote-spec=""
                  disabled={promoting !== null || readOnly}
                  onClick={() => void handlePromote('spec')}
                >
                  {promoting === 'spec' ? '升格中…' : '显式升格为规格（/to-spec）'}
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-arch-promote-slice=""
                  disabled={promoting !== null || readOnly}
                  onClick={() => void handlePromote('slice')}
                >
                  {promoting === 'slice' ? '升格中…' : '显式升格为执行切片'}
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-arch-reject-toggle=""
                  onClick={() => {
                    setRejectOpen((prev) => !prev);
                    if (!adrTitle) setAdrTitle(`暂不采纳重构候选项：${activeCandidate.title}`);
                    if (!adrDecision) setAdrDecision(`受当前硬约束限制，维持现状不执行「${activeCandidate.title}」。`);
                  }}
                >
                  因硬约束拒绝并提议 ADR
                </button>
              </div>

              {rejectOpen ? (
                <section className="wb-arch-reject-adr" data-arch-reject-adr-form="">
                  <strong>ADR 三条件核对（全部满足时记录新 ADR，避免复扫反复重提）</strong>
                  <label className="wb-arch-checkbox">
                    <input
                      type="checkbox"
                      checked={condAlternatives}
                      onChange={(event) => setCondAlternatives(event.target.checked)}
                    />
                    <span>1. 存在真实替代方案，而非唯一显而易见的做法</span>
                  </label>
                  <label className="wb-arch-checkbox">
                    <input
                      type="checkbox"
                      checked={condConstraint}
                      onChange={(event) => setCondConstraint(event.target.checked)}
                    />
                    <span>2. 该约束具有跨模块或长周期影响，改动成本高</span>
                  </label>
                  <label className="wb-arch-checkbox">
                    <input
                      type="checkbox"
                      checked={condRationale}
                      onChange={(event) => setCondRationale(event.target.checked)}
                    />
                    <span>3. 取舍理由值得跨会话留痕，防止重复争论</span>
                  </label>
                  <input
                    type="text"
                    className="wb-arch-input"
                    data-arch-adr-title=""
                    value={adrTitle}
                    onChange={(event) => setAdrTitle(event.target.value)}
                    placeholder="ADR 标题"
                  />
                  <textarea
                    className="wb-arch-notes"
                    rows={2}
                    data-arch-adr-decision=""
                    value={adrDecision}
                    onChange={(event) => setAdrDecision(event.target.value)}
                    placeholder="记录拒绝该候选项的硬约束与决策理由"
                  />
                  <div className="wb-arch-audit-actions">
                    <button
                      type="button"
                      className="wb-toolbar-btn wb-toolbar-btn--primary"
                      data-arch-adr-submit=""
                      disabled={rejectBusy}
                      onClick={() => void handleSubmitRejectAdr()}
                    >
                      {rejectBusy ? '提交中…' : '按三条件提交决策 / 记录 ADR'}
                    </button>
                  </div>
                </section>
              ) : null}
            </section>
          ) : (
            <div className="wb-arch-cand-hint">
              在离线沙箱报告里点选任意候选项，即可在此节点内联开启双方案深化讨论。
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
