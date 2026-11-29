import { useEffect, useMemo, useState } from 'react';
import {
  DIAGNOSTIC_PHASES,
  DIAGNOSTIC_REPRO_KIND_LABELS,
  DIAGNOSTIC_REPRO_KINDS,
  canCompleteDiagnosticLoop,
  hasRecordedRedRepro,
  isPhase5Satisfied,
  normalizeDiagnosticState,
  validateDebugProbeTag,
  type DiagnosticPhaseNumber,
  type DiagnosticProbeVerdict,
  type DiagnosticReproKind,
} from '../../../../packages/workbench-protocols/src/phytory-diagnostics-contract.mjs';
import type { WorkItemRecord } from '../../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { NODE_WIDTH } from '../../lib/graph.ts';
import { inheritedCanvasWorkspace } from '../../lib/canvas-workspace-selection.ts';
import {
  buildArchitectureAuditJumpPrompt,
  buildDiagnosticSideThoughtPrompt,
  performPhytoryDiagnosticAction,
  sanitizeDiagnosticDisplayText,
  type DiagnosticActionInput,
} from '../../lib/phytory-diagnostics-client.ts';
import { fetchDiagnosticProbesApi } from '../../lib/phytory-retro-client.ts';
import type { DomainDiagnosticProbeHook } from '../../../../packages/workbench-protocols/src/workflow-hooks-contract.mjs';
import { useWorkbench } from '../../store.ts';

const HYPOTHESIS_STATUS_LABELS: Record<string, string> = {
  pending: '待证伪',
  testing: '验证中',
  falsified: '已证伪',
  confirmed: '已支持',
  excluded: '已排除',
};

const PROBE_VERDICT_LABELS: Record<DiagnosticProbeVerdict, string> = {
  falsified: '证伪假说',
  supported: '支持假说',
  inconclusive: '暂未定论',
};

function spawnDiagnosticRightThoughtNode(options: {
  sourceNodeId: string;
  prompt: string;
  summary: string;
  topic: string;
  draftSkill?: string;
  openAsAuditNode?: boolean;
  edgeRole: 'thought' | 'provenance';
  edgePrefix: string;
}): string | null {
  const state = useWorkbench.getState();
  const projectId = state.projectId;
  if (!projectId || state.readOnly) return null;
  const source = state.nodes.find((n) => n.id === options.sourceNodeId);
  if (!source) return null;

  const newId = `${options.edgePrefix}-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const workspaceId = source.data.questionDraft?.workspaceId
    ?? inheritedCanvasWorkspace(projectId, [options.sourceNodeId], state.nodes)
    ?? state.phytoryWorkspaceId
    ?? undefined;

  const existingRightSiblings = state.edges.filter(
    (e) => e.source === options.sourceNodeId && e.data.edgeRole !== 'dependency',
  ).length;

  const position = {
    x: Math.round(source.position.x + NODE_WIDTH + 96),
    y: Math.round(source.position.y + existingRightSiblings * 180),
  };

  const newNode = {
    id: newId,
    position,
    data: {
      kind: 'thought' as const,
      question: options.prompt,
      response: '',
      summary: options.summary,
      topic: options.topic,
      isCollapsed: false,
      archived: false,
      tokenCount: 0,
      branchContext: options.summary,
      evidence: null,
      evidenceSummary: '',
      instruction: '',
      linkUrl: '',
      linkTitle: '',
      attachmentNames: [],
      frameColor: 'gray',
      frameCarry: true,
      createdAt: now,
      modifiedAt: now,
      highlights: [],
      highlightCount: 0,
      isRoot: false,
      isBranch: true,
      isEvaluator: false,
      importSource: false,
      ...(options.draftSkill ? { draftSkill: options.draftSkill } : {}),
      dshPreset: source.data.dshPreset ?? 'standard',
      dshModel: source.data.dshModel,
      ...(options.openAsAuditNode
        ? {}
        : {
            dshTurnState: 'draft' as const,
            questionDraft: {
              version: 1 as const,
              requestId: newId,
              projectId,
              composition: { mode: 'entity' as const, condition: 'ln' as const, direction: 'both' as const, datasetVersion: null },
              question: options.prompt,
              branchDraftText: options.prompt,
              intent: 'branch' as const,
              branchParentNodeId: options.sourceNodeId,
              sourceNodeIds: [options.sourceNodeId],
              sourceSnapshots: [],
              contextText: options.prompt,
              ...(workspaceId ? { workspaceId } : {}),
              createdAt: now,
              updatedAt: now,
            },
          }),
    },
  };

  const newEdge = {
    id: `${options.edgePrefix}:${options.sourceNodeId}->${newId}`,
    source: options.sourceNodeId,
    target: newId,
    data: {
      isCrossLink: options.edgeRole === 'provenance',
      edgeRole: options.edgeRole,
      createdAt: now,
    },
  };

  useWorkbench.setState((current) => ({
    nodes: [...current.nodes, newNode],
    edges: [...current.edges, newEdge],
    selectedIds: [newId],
    selectedId: newId,
    dirty: true,
    revision: current.revision + 1,
  }));
  useWorkbench.getState().focusNode(newId, options.openAsAuditNode ? undefined : { draftInput: true });
  return newId;
}

export function DiagnosticLoopCard({
  nodeId,
  item,
  readOnly,
}: {
  nodeId: string;
  item: WorkItemRecord;
  readOnly: boolean;
}) {
  const phytoryWorkspaceId = useWorkbench((s) => s.phytoryWorkspaceId);
  const applyPhytorySnapshot = useWorkbench((s) => s.applyPhytorySnapshot);
  const notify = useWorkbench((s) => s.notify);

  const diag = useMemo(() => normalizeDiagnosticState(item.diagnostic), [item.diagnostic]);
  const redRecorded = hasRecordedRedRepro(diag);
  const phase5Ready = isPhase5Satisfied(diag);
  const completionStatus = canCompleteDiagnosticLoop(diag);

  const [busy, setBusy] = useState(false);
  const [gateNotice, setGateNotice] = useState<string | null>(null);
  const [domainProbes, setDomainProbes] = useState<Array<DomainDiagnosticProbeHook & { packName?: string }>>([]);

  useEffect(() => {
    let active = true;
    void fetchDiagnosticProbesApi().then((list) => {
      if (active) setDomainProbes(list);
    });
    return () => { active = false; };
  }, []);

  const phase1Probes = useMemo(() => domainProbes.filter((p) => p.phase === 1), [domainProbes]);
  const phase4Probes = useMemo(() => domainProbes.filter((p) => p.phase === 4), [domainProbes]);

  // Phase 1 inputs
  const [reproKind, setReproKind] = useState<DiagnosticReproKind>('unit-test');
  const [reproCommand, setReproCommand] = useState('');
  const [reproExitCode, setReproExitCode] = useState('1');
  const [reproOutput, setReproOutput] = useState('');

  // Phase 2 inputs
  const [minCommand, setMinCommand] = useState(diag.minimization.command);
  const [minInputSummary, setMinInputSummary] = useState(diag.minimization.inputSummary);
  const [minNotes, setMinNotes] = useState(diag.minimization.notes);

  // Phase 3 drag-and-drop & add hypothesis inputs
  const [draggingHypId, setDraggingHypId] = useState<string | null>(null);
  const [newHypStatement, setNewHypStatement] = useState('');
  const [newHypTest, setNewHypTest] = useState('');

  // Phase 4 inputs
  const [probeTag, setProbeTag] = useState('[DEBUG-]');
  const [probeHypothesisId, setProbeHypothesisId] = useState<string>('');
  const [probeVariable, setProbeVariable] = useState('');
  const [probeObservation, setProbeObservation] = useState('');
  const [probeVerdict, setProbeVerdict] = useState<DiagnosticProbeVerdict>('falsified');

  // Phase 5 inputs
  const [phase5Mode, setPhase5Mode] = useState<'regression' | 'missing-seam'>(
    diag.missingSeamFinding.recorded && diag.regressionFix.status !== 'passed' ? 'missing-seam' : 'regression',
  );
  const [regCommand, setRegCommand] = useState(diag.regressionFix.command);
  const [regExitCode, setRegExitCode] = useState('0');
  const [regOutput, setRegOutput] = useState(diag.regressionFix.output);
  const [regSummary, setRegSummary] = useState(diag.regressionFix.summary);
  const [seamSummary, setSeamSummary] = useState(diag.missingSeamFinding.summary);
  const [seamTargetPath, setSeamTargetPath] = useState(diag.missingSeamFinding.targetPath);

  useEffect(() => {
    setMinCommand(diag.minimization.command);
    setMinInputSummary(diag.minimization.inputSummary);
    setMinNotes(diag.minimization.notes);
  }, [diag.minimization.command, diag.minimization.inputSummary, diag.minimization.notes]);

  useEffect(() => {
    if (diag.missingSeamFinding.summary) setSeamSummary(diag.missingSeamFinding.summary);
    if (diag.missingSeamFinding.targetPath) setSeamTargetPath(diag.missingSeamFinding.targetPath);
  }, [diag.missingSeamFinding.summary, diag.missingSeamFinding.targetPath]);

  const runAction = async (
    action: DiagnosticActionInput,
    successMessage?: string,
  ): Promise<boolean> => {
    if (readOnly || busy) return false;
    if (!phytoryWorkspaceId) {
      notify('error', '当前画布尚未绑定本地工作区，无法更新故障诊断环真源');
      return false;
    }
    setBusy(true);
    setGateNotice(null);
    try {
      const res = await performPhytoryDiagnosticAction(phytoryWorkspaceId, item.id, {
        ...action,
        expectedEtag: item.etag,
      });
      applyPhytorySnapshot(res.snapshot);
      if (successMessage) {
        const redactSuffix = res.redaction.redactedCount > 0
          ? `（已自动脱敏 ${res.redaction.redactedCount} 处敏感信息）`
          : '';
        notify('success', `${successMessage}${redactSuffix}`);
      }
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setGateNotice(message);
      notify('error', message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const handlePhaseSelect = async (targetPhase: DiagnosticPhaseNumber) => {
    if (targetPhase === diag.phase) return;
    await runAction({ action: 'advance-phase', targetPhase }, `已切换至 Phase ${targetPhase}`);
  };

  const handleRecordRedRepro = async () => {
    const exitNum = Number.parseInt(reproExitCode, 10);
    const ok = await runAction(
      {
        action: 'record-red-repro',
        kind: reproKind,
        command: reproCommand,
        exitCode: Number.isFinite(exitNum) ? exitNum : 1,
        output: reproOutput,
        advanceToPhase2: true,
      },
      '已录得实跑变红复现输出，解锁 Phase 2–5',
    );
    if (ok) {
      setReproCommand('');
      setReproOutput('');
      setReproExitCode('1');
    }
  };

  const handleSaveMinimization = async () => {
    await runAction(
      {
        action: 'update-minimization',
        command: minCommand,
        inputSummary: minInputSummary,
        notes: minNotes,
      },
      '已保存 Phase 2 最小复现口径',
    );
  };

  const handleAddHypothesis = async () => {
    const statement = newHypStatement.trim();
    if (!statement) {
      setGateNotice('请先填写可证伪假说内容');
      return;
    }
    const nextList = [
      ...diag.hypotheses.map((h) => ({
        id: h.id,
        statement: h.statement,
        falsificationTest: h.falsificationTest,
        status: h.status,
        excluded: h.excluded,
      })),
      {
        statement,
        falsificationTest: newHypTest.trim(),
      },
    ];
    const ok = await runAction({ action: 'set-hypotheses', hypotheses: nextList }, '已更新 Phase 3 可证伪假说清单');
    if (ok) {
      setNewHypStatement('');
      setNewHypTest('');
    }
  };

  const handleReorderHypotheses = async (fromIndex: number, toIndex: number) => {
    if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || toIndex >= diag.hypotheses.length) return;
    await runAction({ action: 'reorder-hypotheses', fromIndex, toIndex }, '已更新假说优先级排序');
  };

  const handleDropHypothesis = async (targetHypId: string) => {
    if (!draggingHypId || draggingHypId === targetHypId) {
      setDraggingHypId(null);
      return;
    }
    const fromIndex = diag.hypotheses.findIndex((h) => h.id === draggingHypId);
    const toIndex = diag.hypotheses.findIndex((h) => h.id === targetHypId);
    setDraggingHypId(null);
    if (fromIndex >= 0 && toIndex >= 0) {
      await handleReorderHypotheses(fromIndex, toIndex);
    }
  };

  const handleRecordProbe = async () => {
    const check = validateDebugProbeTag(probeTag);
    if (!check.ok) {
      setGateNotice(check.error);
      notify('error', check.error);
      return;
    }
    const ok = await runAction(
      {
        action: 'record-probe',
        tag: probeTag,
        hypothesisId: probeHypothesisId || null,
        variable: probeVariable,
        observation: probeObservation,
        verdict: probeVerdict,
      },
      `已记录单变量探针 ${check.tag}`,
    );
    if (ok) {
      setProbeTag('[DEBUG-]');
      setProbeVariable('');
      setProbeObservation('');
    }
  };

  const handleRecordRegression = async () => {
    const exitNum = Number.parseInt(regExitCode, 10);
    await runAction(
      {
        action: 'record-regression',
        command: regCommand,
        exitCode: Number.isFinite(exitNum) ? exitNum : 0,
        output: regOutput,
        summary: regSummary,
      },
      exitNum === 0 ? '已记录红变绿回归验证通过' : '已记录回归校验结果',
    );
  };

  const handleRecordMissingSeam = async () => {
    await runAction(
      {
        action: 'record-missing-seam',
        summary: seamSummary,
        targetPath: seamTargetPath,
      },
      '已留档「接缝缺失架构发现」，可一键转入架构审计',
    );
  };

  const handleJumpArchitectureAudit = () => {
    const prompt = buildArchitectureAuditJumpPrompt({
      workItemId: item.id,
      relativePath: item.relativePath,
      title: item.title,
      summary: diag.missingSeamFinding.summary || seamSummary || '该排查链路缺少独立验证接缝，需要评估结构深化。',
      targetPath: diag.missingSeamFinding.targetPath || seamTargetPath || undefined,
    });
    const spawned = spawnDiagnosticRightThoughtNode({
      sourceNodeId: nodeId,
      prompt,
      summary: `架构审计（源自 ${item.id} 接缝缺失发现）`,
      topic: '/improve-codebase-architecture',
      draftSkill: 'improve-codebase-architecture',
      openAsAuditNode: true,
      edgeRole: 'provenance',
      edgePrefix: 'diag-audit',
    });
    if (spawned) {
      window.dispatchEvent(new CustomEvent('wb-open-drawer', { detail: { nodeId: spawned, tab: 'audit' } }));
      notify('success', '已在右侧打开 /improve-codebase-architecture 架构审计面板并连出溯源引用边');
    }
  };

  const handlePullSideThought = () => {
    const prompt = buildDiagnosticSideThoughtPrompt({
      workItemId: item.id,
      title: item.title,
      phase: diag.phase,
    });
    const spawned = spawnDiagnosticRightThoughtNode({
      sourceNodeId: nodeId,
      prompt,
      summary: `旁路实验（${item.id} · Phase ${diag.phase}）`,
      topic: `旁路实验 · ${item.id}`,
      edgeRole: 'thought',
      edgePrefix: 'diag-side',
    });
    if (spawned) {
      notify('info', '已在右侧拉出旁路思维节点（不进入工作项依赖图）');
    }
  };

  return (
    <section
      className="wb-diag-loop nodrag nopan"
      data-diagnostic-loop={item.id}
      data-diagnostic-phase={String(diag.phase)}
      data-diagnostic-red-recorded={redRecorded ? 'true' : 'false'}
      onClick={(event) => event.stopPropagation()}
    >
      {/* Top fixed 6-phase progress stepper */}
      <div className="wb-diag-stepper" role="tablist" aria-label="故障诊断环六阶段进度">
        {DIAGNOSTIC_PHASES.map((step) => {
          const isCurrent = step.phase === diag.phase;
          const isDone = item.state === 'done' || step.phase < diag.phase;
          const isLocked = step.phase >= 2 && !redRecorded;
          const phaseState = isCurrent ? 'current' : isDone ? 'done' : isLocked ? 'locked' : 'ready';
          return (
            <button
              key={step.phase}
              type="button"
              role="tab"
              aria-selected={isCurrent}
              className={`wb-diag-step is-${phaseState}`}
              data-diag-phase-step={String(step.phase)}
              data-phase-state={phaseState}
              title={`Phase ${step.phase}：${step.label}${isLocked ? '（Phase 1 变红硬门禁锁定）' : ''}`}
              disabled={readOnly || busy}
              onClick={() => void handlePhaseSelect(step.phase)}
            >
              {step.shortLabel}
            </button>
          );
        })}
      </div>

      {/* Security redaction & side-branch utility strip */}
      <div className="wb-diag-meta-strip">
        <span className="wb-diag-redact-pill" data-diag-redaction-count={String(diag.redactionCount)}>
          双重脱敏{diag.redactionCount > 0 ? ` · 已遮蔽 ${diag.redactionCount} 处` : ' · 已启用'}
        </span>
        <button
          type="button"
          className="wb-diag-link-btn"
          data-diag-pull-side-thought={item.id}
          disabled={readOnly}
          onClick={handlePullSideThought}
        >
          向右拉出旁路思维节点
        </button>
      </div>

      {gateNotice ? (
        <div className="wb-diag-gate-alert" role="alert" data-diag-gate-alert="">
          {sanitizeDiagnosticDisplayText(gateNotice)}
        </div>
      ) : null}

      {/* Phase 1: Sanitize & Red Repro Hard Gate */}
      {diag.phase === 1 ? (
        <div className="wb-diag-panel" data-diag-panel="1">
          <div className={`wb-diag-banner ${redRecorded ? 'is-ok' : 'is-danger'}`} data-diag-p1-banner="">
            {redRecorded
              ? `Phase 1 已解锁：已录得 ${diag.redRepros.length} 条实跑变红复现输出。`
              : 'Phase 1 硬门禁：未录得至少 1 条实跑变红复现输出前，禁止进入 Phase 2 / Phase 3。'}
          </div>

          {diag.redRepros.length > 0 ? (
            <ul className="wb-diag-list" data-diag-red-repro-list="">
              {diag.redRepros.map((repro) => (
                <li key={repro.id} className="wb-diag-list-item">
                  <div className="wb-diag-item-head">
                    <span className="wb-diag-tag">{DIAGNOSTIC_REPRO_KIND_LABELS[repro.kind] ?? repro.kind}</span>
                    <span className="wb-diag-exit is-fail">exit {repro.exitCode}</span>
                  </div>
                  <code className="wb-diag-code">{sanitizeDiagnosticDisplayText(repro.command)}</code>
                  <div className="wb-diag-output">{sanitizeDiagnosticDisplayText(repro.output)}</div>
                </li>
              ))}
            </ul>
          ) : null}

          {!readOnly && phase1Probes.length > 0 ? (
            <div className="wb-diag-domain-probes" data-diag-domain-probes="1">
              <div className="wb-diag-domain-probes-title">领域包 Phase 1 只读复现模板</div>
              {phase1Probes.map((probe) => (
                <div key={`${probe.packId}:${probe.id}`} className="wb-diag-domain-probe-row" data-diag-domain-probe-id={probe.id}>
                  <span>{probe.title}（{probe.packName || probe.packId}）</span>
                  <button
                    type="button"
                    className="wb-work-mini-btn"
                    data-diag-apply-probe={probe.id}
                    onClick={() => {
                      if (probe.kind) setReproKind(probe.kind);
                      setReproCommand(probe.commandTemplate);
                    }}
                  >
                    填入模板
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          {!readOnly ? (
            <div className="wb-diag-form">
              <div className="wb-diag-form-row">
                <select
                  className="wb-diag-select"
                  value={reproKind}
                  data-diag-repro-kind=""
                  aria-label="复现脚本类型"
                  onChange={(e) => setReproKind(e.target.value as DiagnosticReproKind)}
                >
                  {DIAGNOSTIC_REPRO_KINDS.map((kind) => (
                    <option key={kind} value={kind}>{DIAGNOSTIC_REPRO_KIND_LABELS[kind]}</option>
                  ))}
                </select>
                <input
                  type="number"
                  className="wb-diag-input wb-diag-input--narrow"
                  value={reproExitCode}
                  data-diag-repro-exit=""
                  aria-label="退出码（非 0）"
                  placeholder="退出码"
                  onChange={(e) => setReproExitCode(e.target.value)}
                />
              </div>
              <input
                type="text"
                className="wb-diag-input"
                value={reproCommand}
                data-diag-repro-cmd=""
                placeholder="实跑复现命令（凭据请用 $ENV_VAR 或 <REDACTED>）"
                onChange={(e) => setReproCommand(e.target.value)}
              />
              <textarea
                rows={2}
                className="wb-diag-textarea"
                value={reproOutput}
                data-diag-repro-output=""
                placeholder="粘贴真实变红的失败输出（写盘和渲染前会自动二次脱敏）"
                onChange={(e) => setReproOutput(e.target.value)}
              />
              <div className="wb-diag-actions">
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-diag-record-red=""
                  disabled={busy}
                  onClick={() => void handleRecordRedRepro()}
                >
                  {busy ? '写盘中…' : '录得实跑变红输出'}
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-diag-advance-next=""
                  disabled={busy}
                  onClick={() => void handlePhaseSelect(2)}
                >
                  推进至 Phase 2
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Phase 2: Minimize */}
      {diag.phase === 2 ? (
        <div className="wb-diag-panel" data-diag-panel="2">
          <div className="wb-diag-panel-title">Phase 2 · 收缩到最小稳定变红复现环</div>
          <div className="wb-diag-form">
            <input
              type="text"
              className="wb-diag-input"
              value={minCommand}
              data-diag-min-cmd=""
              disabled={readOnly}
              placeholder="最小化复现命令"
              onChange={(e) => setMinCommand(e.target.value)}
            />
            <input
              type="text"
              className="wb-diag-input"
              value={minInputSummary}
              data-diag-min-input=""
              disabled={readOnly}
              placeholder="最小输入数据或边界条件"
              onChange={(e) => setMinInputSummary(e.target.value)}
            />
            <textarea
              rows={2}
              className="wb-diag-textarea"
              value={minNotes}
              data-diag-min-notes=""
              disabled={readOnly}
              placeholder="已剥离的无关依赖与收缩结论"
              onChange={(e) => setMinNotes(e.target.value)}
            />
            {!readOnly ? (
              <div className="wb-diag-actions">
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-diag-save-min=""
                  disabled={busy}
                  onClick={() => void handleSaveMinimization()}
                >
                  保存最小化口径
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-diag-advance-next=""
                  disabled={busy}
                  onClick={() => void handlePhaseSelect(3)}
                >
                  进入 Phase 3 假说排序
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Phase 3: Ranked Falsifiable Hypotheses (3-5 items, draggable/reorderable/excludable) */}
      {diag.phase === 3 ? (
        <div className="wb-diag-panel" data-diag-panel="3">
          <div className="wb-diag-panel-title">Phase 3 · 排序可证伪假说（可拖拽重排或排除，不阻塞推进）</div>
          {diag.hypotheses.length > 0 ? (
            <ul className="wb-diag-hyp-list" data-diag-hypothesis-list="">
              {diag.hypotheses.map((hyp, idx) => (
                <li
                  key={hyp.id}
                  draggable={!readOnly}
                  className={`wb-diag-hyp-item${hyp.excluded ? ' is-excluded' : ''}${draggingHypId === hyp.id ? ' is-dragging' : ''}`}
                  data-diag-hypothesis-id={hyp.id}
                  data-diag-hypothesis-rank={String(hyp.rank)}
                  data-diag-hypothesis-excluded={hyp.excluded ? 'true' : 'false'}
                  onDragStart={(e) => {
                    e.stopPropagation();
                    setDraggingHypId(hyp.id);
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', hyp.id);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void handleDropHypothesis(hyp.id);
                  }}
                  onDragEnd={() => setDraggingHypId(null)}
                >
                  <div className="wb-diag-hyp-main">
                    <span className="wb-diag-hyp-rank">#{hyp.rank}</span>
                    <span className="wb-diag-hyp-text">{sanitizeDiagnosticDisplayText(hyp.statement)}</span>
                    <span className={`wb-diag-status-pill is-${hyp.status}`}>
                      {HYPOTHESIS_STATUS_LABELS[hyp.status] ?? hyp.status}
                    </span>
                  </div>
                  {hyp.falsificationTest ? (
                    <div className="wb-diag-hyp-test">
                      证伪实验：{sanitizeDiagnosticDisplayText(hyp.falsificationTest)}
                    </div>
                  ) : null}
                  {!readOnly ? (
                    <div className="wb-diag-hyp-controls">
                      <button
                        type="button"
                        className="wb-work-mini-btn"
                        data-diag-hyp-move-up={hyp.id}
                        disabled={busy || idx === 0}
                        aria-label={`上移假说 ${hyp.rank}`}
                        onClick={() => void handleReorderHypotheses(idx, idx - 1)}
                      >
                        上移
                      </button>
                      <button
                        type="button"
                        className="wb-work-mini-btn"
                        data-diag-hyp-move-down={hyp.id}
                        disabled={busy || idx === diag.hypotheses.length - 1}
                        aria-label={`下移假说 ${hyp.rank}`}
                        onClick={() => void handleReorderHypotheses(idx, idx + 1)}
                      >
                        下移
                      </button>
                      <button
                        type="button"
                        className="wb-work-mini-btn"
                        data-diag-hyp-toggle-exclude={hyp.id}
                        disabled={busy}
                        onClick={() =>
                          void runAction(
                            { action: 'toggle-hypothesis-excluded', hypothesisId: hyp.id, excluded: !hyp.excluded },
                            hyp.excluded ? '已恢复该假说' : '已排除该假说',
                          )
                        }
                      >
                        {hyp.excluded ? '恢复' : '排除'}
                      </button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="wb-diag-empty">尚未列出候选假说，建议添加 3–5 条互相可证伪的候选原因。</p>
          )}

          {!readOnly && diag.hypotheses.length < 5 ? (
            <div className="wb-diag-form">
              <input
                type="text"
                className="wb-diag-input"
                value={newHypStatement}
                data-diag-new-hyp-statement=""
                placeholder="新增可证伪假说（最多 5 条）"
                onChange={(e) => setNewHypStatement(e.target.value)}
              />
              <input
                type="text"
                className="wb-diag-input"
                value={newHypTest}
                data-diag-new-hyp-test=""
                placeholder="对应的证伪观测或对照实验"
                onChange={(e) => setNewHypTest(e.target.value)}
              />
              <div className="wb-diag-actions">
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-diag-add-hyp=""
                  disabled={busy}
                  onClick={() => void handleAddHypothesis()}
                >
                  添加假说
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-diag-advance-next=""
                  disabled={busy}
                  onClick={() => void handlePhaseSelect(4)}
                >
                  进入 Phase 4 单变量探针
                </button>
              </div>
            </div>
          ) : !readOnly ? (
            <div className="wb-diag-actions">
              <button
                type="button"
                className="wb-toolbar-btn wb-toolbar-btn--primary"
                data-diag-advance-next=""
                disabled={busy}
                onClick={() => void handlePhaseSelect(4)}
              >
                进入 Phase 4 单变量探针
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Phase 4: Single-Variable [DEBUG-<tag>] Probes */}
      {diag.phase === 4 ? (
        <div className="wb-diag-panel" data-diag-panel="4">
          <div className="wb-diag-panel-title">Phase 4 · 单变量 [DEBUG-&lt;tag&gt;] 探针与证伪日志</div>
          {diag.probes.length > 0 ? (
            <ul className="wb-diag-list" data-diag-probe-list="">
              {diag.probes.map((probe) => (
                <li key={probe.id} className="wb-diag-list-item" data-diag-probe-tag={probe.tag}>
                  <div className="wb-diag-item-head">
                    <code className="wb-diag-tag">{probe.tag}</code>
                    <span className={`wb-diag-status-pill is-${probe.verdict}`}>
                      {PROBE_VERDICT_LABELS[probe.verdict]}
                    </span>
                  </div>
                  <div className="wb-diag-probe-var">单变量：{sanitizeDiagnosticDisplayText(probe.variable)}</div>
                  <div className="wb-diag-output">{sanitizeDiagnosticDisplayText(probe.observation)}</div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="wb-diag-empty">每次只改 1 个变量并带 [DEBUG-&lt;tag&gt;] 标记，方便 Phase 6 一次性清干净。</p>
          )}

          {!readOnly && phase4Probes.length > 0 ? (
            <div className="wb-diag-domain-probes" data-diag-domain-probes="4">
              <div className="wb-diag-domain-probes-title">领域包 Phase 4 只读单变量探针</div>
              {phase4Probes.map((probe) => (
                <div key={`${probe.packId}:${probe.id}`} className="wb-diag-domain-probe-row" data-diag-domain-probe-id={probe.id}>
                  <span><code>{probe.probeTag}</code> · {probe.title}</span>
                  <button
                    type="button"
                    className="wb-work-mini-btn"
                    data-diag-apply-probe={probe.id}
                    onClick={() => {
                      if (probe.probeTag) setProbeTag(probe.probeTag);
                      setProbeVariable(probe.commandTemplate);
                    }}
                  >
                    填入探针
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          {!readOnly ? (
            <div className="wb-diag-form">
              <div className="wb-diag-form-row">
                <input
                  type="text"
                  className="wb-diag-input"
                  value={probeTag}
                  data-diag-probe-tag-input=""
                  placeholder="[DEBUG-log2fc-zero]"
                  onChange={(e) => setProbeTag(e.target.value)}
                />
                <select
                  className="wb-diag-select"
                  value={probeVerdict}
                  data-diag-probe-verdict=""
                  aria-label="证伪结论"
                  onChange={(e) => setProbeVerdict(e.target.value as DiagnosticProbeVerdict)}
                >
                  <option value="falsified">证伪假说</option>
                  <option value="supported">支持假说</option>
                  <option value="inconclusive">暂未定论</option>
                </select>
              </div>
              {diag.hypotheses.length > 0 ? (
                <select
                  className="wb-diag-select"
                  value={probeHypothesisId}
                  data-diag-probe-hyp=""
                  aria-label="关联假说"
                  onChange={(e) => setProbeHypothesisId(e.target.value)}
                >
                  <option value="">不绑定特定假说</option>
                  {diag.hypotheses.filter((h) => !h.excluded).map((h) => (
                    <option key={h.id} value={h.id}>
                      #{h.rank} {sanitizeDiagnosticDisplayText(h.statement).slice(0, 42)}
                    </option>
                  ))}
                </select>
              ) : null}
              <input
                type="text"
                className="wb-diag-input"
                value={probeVariable}
                data-diag-probe-var-input=""
                placeholder="本次仅改变的单一变量"
                onChange={(e) => setProbeVariable(e.target.value)}
              />
              <textarea
                rows={2}
                className="wb-diag-textarea"
                value={probeObservation}
                data-diag-probe-obs-input=""
                placeholder="实测探针输出与证伪依据"
                onChange={(e) => setProbeObservation(e.target.value)}
              />
              <div className="wb-diag-actions">
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-diag-record-probe=""
                  disabled={busy}
                  onClick={() => void handleRecordProbe()}
                >
                  记录单变量探针
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-diag-advance-next=""
                  disabled={busy}
                  onClick={() => void handlePhaseSelect(5)}
                >
                  进入 Phase 5 回归修复
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Phase 5: Regression Fix OR Missing Verification Seam Architecture Finding */}
      {diag.phase === 5 ? (
        <div className="wb-diag-panel" data-diag-panel="5">
          <div className="wb-diag-panel-title">Phase 5 · 红变绿回归校验或「接缝缺失架构发现」</div>
          <div className="wb-diag-mode-tabs">
            <button
              type="button"
              className={`wb-work-mini-btn${phase5Mode === 'regression' ? ' is-active' : ''}`}
              data-diag-p5-mode="regression"
              onClick={() => setPhase5Mode('regression')}
            >
              红变绿回归校验
            </button>
            <button
              type="button"
              className={`wb-work-mini-btn${phase5Mode === 'missing-seam' ? ' is-active' : ''}`}
              data-diag-p5-mode="missing-seam"
              onClick={() => setPhase5Mode('missing-seam')}
            >
              接缝缺失架构发现
            </button>
          </div>

          {phase5Mode === 'regression' ? (
            <div className="wb-diag-form">
              {diag.regressionFix.status === 'passed' ? (
                <div className="wb-diag-banner is-ok" data-diag-regression-passed="">
                  红变绿校验已通过：<code>{sanitizeDiagnosticDisplayText(diag.regressionFix.command)}</code> (exit 0)
                </div>
              ) : null}
              <div className="wb-diag-form-row">
                <input
                  type="text"
                  className="wb-diag-input"
                  value={regCommand}
                  data-diag-reg-cmd=""
                  disabled={readOnly}
                  placeholder="红变绿回归校验命令"
                  onChange={(e) => setRegCommand(e.target.value)}
                />
                <input
                  type="number"
                  className="wb-diag-input wb-diag-input--narrow"
                  value={regExitCode}
                  data-diag-reg-exit=""
                  disabled={readOnly}
                  aria-label="回归退出码"
                  onChange={(e) => setRegExitCode(e.target.value)}
                />
              </div>
              <input
                type="text"
                className="wb-diag-input"
                value={regSummary}
                data-diag-reg-summary=""
                disabled={readOnly}
                placeholder="根因与修复摘要"
                onChange={(e) => setRegSummary(e.target.value)}
              />
              <textarea
                rows={2}
                className="wb-diag-textarea"
                value={regOutput}
                data-diag-reg-output=""
                disabled={readOnly}
                placeholder="变绿通过输出"
                onChange={(e) => setRegOutput(e.target.value)}
              />
              {!readOnly ? (
                <div className="wb-diag-actions">
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-diag-record-regression=""
                    disabled={busy}
                    onClick={() => void handleRecordRegression()}
                  >
                    记录回归验证
                  </button>
                  <button
                    type="button"
                    className="wb-toolbar-btn wb-toolbar-btn--primary"
                    data-diag-advance-next=""
                    disabled={busy || !phase5Ready}
                    onClick={() => void handlePhaseSelect(6)}
                  >
                    进入 Phase 6 清理收尾
                  </button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="wb-diag-form">
              <p className="wb-diag-hint">
                如果确认代码或科研管线缺少可复用的验证接缝，不要写凑数的浅层假测试；在此如实留档并一键转入架构审计。
              </p>
              {diag.missingSeamFinding.recorded ? (
                <div className="wb-diag-banner is-warn" data-diag-seam-recorded="">
                  已留档「接缝缺失架构发现」：{sanitizeDiagnosticDisplayText(diag.missingSeamFinding.summary)}
                </div>
              ) : null}
              <input
                type="text"
                className="wb-diag-input"
                value={seamTargetPath}
                data-diag-seam-path=""
                disabled={readOnly}
                placeholder="缺失验证接缝的模块或脚本路径（如 pipeline/norm.py）"
                onChange={(e) => setSeamTargetPath(e.target.value)}
              />
              <textarea
                rows={2}
                className="wb-diag-textarea"
                value={seamSummary}
                data-diag-seam-summary=""
                disabled={readOnly}
                placeholder="说明为何缺少验证接缝以及建议拆开的边界"
                onChange={(e) => setSeamSummary(e.target.value)}
              />
              <div className="wb-diag-actions">
                {!readOnly ? (
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-diag-record-seam=""
                    disabled={busy}
                    onClick={() => void handleRecordMissingSeam()}
                  >
                    留档接缝缺失发现
                  </button>
                ) : null}
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-diag-jump-arch-audit={item.id}
                  disabled={readOnly}
                  onClick={handleJumpArchitectureAudit}
                >
                  转架构审计 (/improve-codebase-architecture)
                </button>
              </div>
              {!readOnly && phase5Ready ? (
                <div className="wb-diag-actions">
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-diag-advance-next=""
                    disabled={busy}
                    onClick={() => void handlePhaseSelect(6)}
                  >
                    进入 Phase 6 清理收尾
                  </button>
                </div>
              ) : null}
            </div>
          )}
        </div>
      ) : null}

      {/* Phase 6: Mandatory Cleanup Checklist */}
      {diag.phase === 6 ? (
        <div className="wb-diag-panel" data-diag-panel="6">
          <div className="wb-diag-panel-title">Phase 6 · 必勾清理单（全部勾选后方可结案）</div>
          <ul className="wb-diag-checklist" data-diag-cleanup-list="">
            {diag.cleanupChecklist.map((entry) => (
              <li key={entry.id} className="wb-diag-check-item" data-diag-cleanup-item={entry.id}>
                <label className="wb-diag-check-label">
                  <input
                    type="checkbox"
                    checked={entry.checked}
                    disabled={readOnly || busy}
                    data-diag-cleanup-checkbox={entry.id}
                    onChange={(e) =>
                      void runAction({
                        action: 'toggle-cleanup-item',
                        itemId: entry.id,
                        checked: e.target.checked,
                      })
                    }
                  />
                  <span>{entry.label}</span>
                </label>
              </li>
            ))}
          </ul>
          {!readOnly ? (
            <div className="wb-diag-actions">
              <button
                type="button"
                className="wb-toolbar-btn wb-toolbar-btn--primary"
                data-diag-complete-loop=""
                disabled={busy || item.state === 'done'}
                onClick={() => void runAction({ action: 'complete-loop' }, '已完成全部清理并结案故障诊断环')}
              >
                {item.state === 'done'
                  ? '故障诊断环已结案'
                  : completionStatus.ok
                    ? '完成清理并结案诊断环'
                    : `尚余 ${completionStatus.missingItems.length} 项必勾清理项`}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
