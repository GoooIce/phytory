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
  buildDiagnosticSideThoughtPrompt,
  performPhytoryDiagnosticAction,
  sanitizeDiagnosticDisplayText,
  type DiagnosticActionInput,
} from '../../lib/phytory-diagnostics-client.ts';
import { fetchDiagnosticProbesApi } from '../../lib/phytory-retro-client.ts';
import type { DomainDiagnosticProbeHook } from '../../../../packages/workbench-protocols/src/workflow-hooks-contract.mjs';
import {
  getDiagnosticLoopCopy,
  localizeDiagnosticCleanupLabel,
  localizeDiagnosticPhaseMeta,
  localizeDiagnosticReproKind,
} from '../../lib/canvas-specialty-i18n.ts';
import { useWorkbench } from '../../store.ts';

function spawnDiagnosticRightThoughtNode(options: {
  sourceNodeId: string;
  prompt: string;
  summary: string;
  topic: string;
  draftSkill?: string;
  edgeRole: 'thought' | 'provenance';
  edgePrefix: string;
}): string | null {
  const state = useWorkbench.getState();
  const projectId = state.projectId;
  if (!projectId || state.readOnly || state.presentation || state.switchingProject) return null;
  const source = state.nodes.find((n) => n.id === options.sourceNodeId);
  if (!source || source.data.archived) return null;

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
  useWorkbench.getState().focusNode(newId, { draftInput: true });
  return newId;
}

export function DiagnosticLoopCard({
  nodeId,
  item,
  readOnly: readOnlyProp,
}: {
  nodeId: string;
  item: WorkItemRecord;
  readOnly: boolean;
}) {
  const locale = useWorkbench((s) => s.locale);
  const copy = getDiagnosticLoopCopy(locale);
  const storeBlocked = useWorkbench((s) => s.readOnly || s.presentation || s.switchingProject);
  const nodeArchived = useWorkbench((s) => Boolean(s.nodes.find((n) => n.id === nodeId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeBlocked || nodeArchived);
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
    const current = useWorkbench.getState();
    const currentBlocked = Boolean(
      readOnly
      || current.readOnly
      || current.presentation
      || current.switchingProject
      || current.nodes.find((n) => n.id === nodeId)?.data.archived,
    );
    if (currentBlocked || busy) return false;
    if (!phytoryWorkspaceId) {
      notify('error', copy.errNoWorkspace);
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
          ? copy.redactSuffix(res.redaction.redactedCount)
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
    await runAction({ action: 'advance-phase', targetPhase }, copy.notifySwitchedPhase(targetPhase));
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
      copy.notifyRecordedRed,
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
      copy.notifySavedMin,
    );
  };

  const handleAddHypothesis = async () => {
    const statement = newHypStatement.trim();
    if (!statement) {
      setGateNotice(copy.errEmptyHyp);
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
    const ok = await runAction({ action: 'set-hypotheses', hypotheses: nextList }, copy.notifyUpdatedHyps);
    if (ok) {
      setNewHypStatement('');
      setNewHypTest('');
    }
  };

  const handleReorderHypotheses = async (fromIndex: number, toIndex: number) => {
    if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || toIndex >= diag.hypotheses.length) return;
    await runAction({ action: 'reorder-hypotheses', fromIndex, toIndex }, copy.notifyReorderedHyps);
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
      copy.notifyRecordedProbe(check.tag),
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
      exitNum === 0 ? copy.notifyRegressionPassed : copy.notifyRegressionRecorded,
    );
  };

  const handleRecordMissingSeam = async () => {
    await runAction(
      {
        action: 'record-missing-seam',
        summary: seamSummary,
        targetPath: seamTargetPath,
      },
      copy.notifyMissingSeam,
    );
  };

  const handlePullSideThought = () => {
    if (readOnly) return;
    const prompt = buildDiagnosticSideThoughtPrompt({
      workItemId: item.id,
      title: item.title,
      phase: diag.phase,
    });
    const spawned = spawnDiagnosticRightThoughtNode({
      sourceNodeId: nodeId,
      prompt,
      summary: copy.sideSummary(item.id, diag.phase),
      topic: copy.sideTopic(item.id),
      edgeRole: 'thought',
      edgePrefix: 'diag-side',
    });
    if (spawned) {
      notify('info', copy.notifySideThought);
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
      <div className="wb-diag-stepper" role="tablist" aria-label={copy.stepperAria}>
        {DIAGNOSTIC_PHASES.map((step) => {
          const isCurrent = step.phase === diag.phase;
          const isDone = item.state === 'done' || step.phase < diag.phase;
          const isLocked = step.phase >= 2 && !redRecorded;
          const phaseState = isCurrent ? 'current' : isDone ? 'done' : isLocked ? 'locked' : 'ready';
          const phaseMeta = localizeDiagnosticPhaseMeta(step.phase, step, locale);
          return (
            <button
              key={step.phase}
              type="button"
              role="tab"
              aria-selected={isCurrent}
              className={`wb-diag-step is-${phaseState}`}
              data-diag-phase-step={String(step.phase)}
              data-phase-state={phaseState}
              title={copy.stepTitle(step.phase, phaseMeta.label, isLocked)}
              disabled={readOnly || busy}
              onClick={() => void handlePhaseSelect(step.phase)}
            >
              {phaseMeta.shortLabel}
            </button>
          );
        })}
      </div>

      {/* Security redaction & side-branch utility strip */}
      <div className="wb-diag-meta-strip">
        <span className="wb-diag-redact-pill" data-diag-redaction-count={String(diag.redactionCount)}>
          {copy.redactionPill(diag.redactionCount)}
        </span>
        <button
          type="button"
          className="wb-diag-link-btn"
          data-diag-pull-side-thought={item.id}
          disabled={readOnly}
          onClick={handlePullSideThought}
        >
          {copy.pullSideBtn}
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
            {redRecorded ? copy.p1Unlocked(diag.redRepros.length) : copy.p1Locked}
          </div>

          {diag.redRepros.length > 0 ? (
            <ul className="wb-diag-list" data-diag-red-repro-list="">
              {diag.redRepros.map((repro) => (
                <li key={repro.id} className="wb-diag-list-item">
                  <div className="wb-diag-item-head">
                    <span className="wb-diag-tag">
                      {localizeDiagnosticReproKind(repro.kind, DIAGNOSTIC_REPRO_KIND_LABELS[repro.kind] ?? repro.kind, locale)}
                    </span>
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
              <div className="wb-diag-domain-probes-title">{copy.p1DomainProbesTitle}</div>
              {phase1Probes.map((probe) => (
                <div key={`${probe.packId}:${probe.id}`} className="wb-diag-domain-probe-row" data-diag-domain-probe-id={probe.id}>
                  <span>{probe.title} ({probe.packName || probe.packId})</span>
                  <button
                    type="button"
                    className="wb-work-mini-btn"
                    data-diag-apply-probe={probe.id}
                    onClick={() => {
                      if (probe.kind) setReproKind(probe.kind);
                      setReproCommand(probe.commandTemplate);
                    }}
                  >
                    {copy.applyTemplateBtn}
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
                  aria-label={copy.reproKindAria}
                  onChange={(e) => setReproKind(e.target.value as DiagnosticReproKind)}
                >
                  {DIAGNOSTIC_REPRO_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {localizeDiagnosticReproKind(kind, DIAGNOSTIC_REPRO_KIND_LABELS[kind], locale)}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  className="wb-diag-input wb-diag-input--narrow"
                  value={reproExitCode}
                  data-diag-repro-exit=""
                  aria-label={copy.reproExitAria}
                  placeholder={copy.reproExitPlaceholder}
                  onChange={(e) => setReproExitCode(e.target.value)}
                />
              </div>
              <input
                type="text"
                className="wb-diag-input"
                value={reproCommand}
                data-diag-repro-cmd=""
                placeholder={copy.reproCmdPlaceholder}
                onChange={(e) => setReproCommand(e.target.value)}
              />
              <textarea
                rows={2}
                className="wb-diag-textarea"
                value={reproOutput}
                data-diag-repro-output=""
                placeholder={copy.reproOutputPlaceholder}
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
                  {busy ? copy.savingDisk : copy.recordRedBtn}
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-diag-advance-next=""
                  disabled={busy}
                  onClick={() => void handlePhaseSelect(2)}
                >
                  {copy.advanceToP2}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Phase 2: Minimize */}
      {diag.phase === 2 ? (
        <div className="wb-diag-panel" data-diag-panel="2">
          <div className="wb-diag-panel-title">{copy.p2Title}</div>
          <div className="wb-diag-form">
            <input
              type="text"
              className="wb-diag-input"
              value={minCommand}
              data-diag-min-cmd=""
              disabled={readOnly}
              placeholder={copy.p2CmdPlaceholder}
              onChange={(e) => setMinCommand(e.target.value)}
            />
            <input
              type="text"
              className="wb-diag-input"
              value={minInputSummary}
              data-diag-min-input=""
              disabled={readOnly}
              placeholder={copy.p2InputPlaceholder}
              onChange={(e) => setMinInputSummary(e.target.value)}
            />
            <textarea
              rows={2}
              className="wb-diag-textarea"
              value={minNotes}
              data-diag-min-notes=""
              disabled={readOnly}
              placeholder={copy.p2NotesPlaceholder}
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
                  {copy.saveMinBtn}
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-diag-advance-next=""
                  disabled={busy}
                  onClick={() => void handlePhaseSelect(3)}
                >
                  {copy.advanceToP3}
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Phase 3: Ranked Falsifiable Hypotheses (3-5 items, draggable/reorderable/excludable) */}
      {diag.phase === 3 ? (
        <div className="wb-diag-panel" data-diag-panel="3">
          <div className="wb-diag-panel-title">{copy.p3Title}</div>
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
                      {copy.hypothesisStatus[hyp.status] ?? hyp.status}
                    </span>
                  </div>
                  {hyp.falsificationTest ? (
                    <div className="wb-diag-hyp-test">
                      {copy.falsificationPrefix}{sanitizeDiagnosticDisplayText(hyp.falsificationTest)}
                    </div>
                  ) : null}
                  {!readOnly ? (
                    <div className="wb-diag-hyp-controls">
                      <button
                        type="button"
                        className="wb-work-mini-btn"
                        data-diag-hyp-move-up={hyp.id}
                        disabled={busy || idx === 0}
                        aria-label={copy.moveUpAria(hyp.rank)}
                        onClick={() => void handleReorderHypotheses(idx, idx - 1)}
                      >
                        {copy.moveUp}
                      </button>
                      <button
                        type="button"
                        className="wb-work-mini-btn"
                        data-diag-hyp-move-down={hyp.id}
                        disabled={busy || idx === diag.hypotheses.length - 1}
                        aria-label={copy.moveDownAria(hyp.rank)}
                        onClick={() => void handleReorderHypotheses(idx, idx + 1)}
                      >
                        {copy.moveDown}
                      </button>
                      <button
                        type="button"
                        className="wb-work-mini-btn"
                        data-diag-hyp-toggle-exclude={hyp.id}
                        disabled={busy}
                        onClick={() =>
                          void runAction(
                            { action: 'toggle-hypothesis-excluded', hypothesisId: hyp.id, excluded: !hyp.excluded },
                            hyp.excluded ? copy.notifyRestoredHyp : copy.notifyExcludedHyp,
                          )
                        }
                      >
                        {hyp.excluded ? copy.restore : copy.exclude}
                      </button>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="wb-diag-empty">{copy.p3Empty}</p>
          )}

          {!readOnly && diag.hypotheses.length < 5 ? (
            <div className="wb-diag-form">
              <input
                type="text"
                className="wb-diag-input"
                value={newHypStatement}
                data-diag-new-hyp-statement=""
                placeholder={copy.p3NewHypPlaceholder}
                onChange={(e) => setNewHypStatement(e.target.value)}
              />
              <input
                type="text"
                className="wb-diag-input"
                value={newHypTest}
                data-diag-new-hyp-test=""
                placeholder={copy.p3NewTestPlaceholder}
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
                  {copy.addHypBtn}
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-diag-advance-next=""
                  disabled={busy}
                  onClick={() => void handlePhaseSelect(4)}
                >
                  {copy.advanceToP4}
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
                {copy.advanceToP4}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Phase 4: Single-Variable [DEBUG-<tag>] Probes */}
      {diag.phase === 4 ? (
        <div className="wb-diag-panel" data-diag-panel="4">
          <div className="wb-diag-panel-title">
            {copy.p4TitleBefore}[DEBUG-&lt;tag&gt;]{copy.p4TitleAfter}
          </div>
          {diag.probes.length > 0 ? (
            <ul className="wb-diag-list" data-diag-probe-list="">
              {diag.probes.map((probe) => (
                <li key={probe.id} className="wb-diag-list-item" data-diag-probe-tag={probe.tag}>
                  <div className="wb-diag-item-head">
                    <code className="wb-diag-tag">{probe.tag}</code>
                    <span className={`wb-diag-status-pill is-${probe.verdict}`}>
                      {copy.probeVerdict[probe.verdict]}
                    </span>
                  </div>
                  <div className="wb-diag-probe-var">{copy.probeVarPrefix}{sanitizeDiagnosticDisplayText(probe.variable)}</div>
                  <div className="wb-diag-output">{sanitizeDiagnosticDisplayText(probe.observation)}</div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="wb-diag-empty">{copy.p4EmptyBefore}[DEBUG-&lt;tag&gt;]{copy.p4EmptyAfter}</p>
          )}

          {!readOnly && phase4Probes.length > 0 ? (
            <div className="wb-diag-domain-probes" data-diag-domain-probes="4">
              <div className="wb-diag-domain-probes-title">{copy.p4DomainProbesTitle}</div>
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
                    {copy.applyProbeBtn}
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
                  aria-label={copy.probeVerdictAria}
                  onChange={(e) => setProbeVerdict(e.target.value as DiagnosticProbeVerdict)}
                >
                  <option value="falsified">{copy.probeVerdict.falsified}</option>
                  <option value="supported">{copy.probeVerdict.supported}</option>
                  <option value="inconclusive">{copy.probeVerdict.inconclusive}</option>
                </select>
              </div>
              {diag.hypotheses.length > 0 ? (
                <select
                  className="wb-diag-select"
                  value={probeHypothesisId}
                  data-diag-probe-hyp=""
                  aria-label={copy.probeHypAria}
                  onChange={(e) => setProbeHypothesisId(e.target.value)}
                >
                  <option value="">{copy.probeNoHypOption}</option>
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
                placeholder={copy.probeVarPlaceholder}
                onChange={(e) => setProbeVariable(e.target.value)}
              />
              <textarea
                rows={2}
                className="wb-diag-textarea"
                value={probeObservation}
                data-diag-probe-obs-input=""
                placeholder={copy.probeObsPlaceholder}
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
                  {copy.recordProbeBtn}
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-diag-advance-next=""
                  disabled={busy}
                  onClick={() => void handlePhaseSelect(5)}
                >
                  {copy.advanceToP5}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Phase 5: Regression Fix OR Missing Verification Seam Architecture Finding */}
      {diag.phase === 5 ? (
        <div className="wb-diag-panel" data-diag-panel="5">
          <div className="wb-diag-panel-title">{copy.p5Title}</div>
          <div className="wb-diag-mode-tabs">
            <button
              type="button"
              className={`wb-work-mini-btn${phase5Mode === 'regression' ? ' is-active' : ''}`}
              data-diag-p5-mode="regression"
              onClick={() => setPhase5Mode('regression')}
            >
              {copy.p5TabRegression}
            </button>
            <button
              type="button"
              className={`wb-work-mini-btn${phase5Mode === 'missing-seam' ? ' is-active' : ''}`}
              data-diag-p5-mode="missing-seam"
              onClick={() => setPhase5Mode('missing-seam')}
            >
              {copy.p5TabMissingSeam}
            </button>
          </div>

          {phase5Mode === 'regression' ? (
            <div className="wb-diag-form">
              {diag.regressionFix.status === 'passed' ? (
                <div className="wb-diag-banner is-ok" data-diag-regression-passed="">
                  {copy.p5RegPassedPrefix}<code>{sanitizeDiagnosticDisplayText(diag.regressionFix.command)}</code> (exit 0)
                </div>
              ) : null}
              <div className="wb-diag-form-row">
                <input
                  type="text"
                  className="wb-diag-input"
                  value={regCommand}
                  data-diag-reg-cmd=""
                  disabled={readOnly}
                  placeholder={copy.p5RegCmdPlaceholder}
                  onChange={(e) => setRegCommand(e.target.value)}
                />
                <input
                  type="number"
                  className="wb-diag-input wb-diag-input--narrow"
                  value={regExitCode}
                  data-diag-reg-exit=""
                  disabled={readOnly}
                  aria-label={copy.p5RegExitAria}
                  onChange={(e) => setRegExitCode(e.target.value)}
                />
              </div>
              <input
                type="text"
                className="wb-diag-input"
                value={regSummary}
                data-diag-reg-summary=""
                disabled={readOnly}
                placeholder={copy.p5RegSummaryPlaceholder}
                onChange={(e) => setRegSummary(e.target.value)}
              />
              <textarea
                rows={2}
                className="wb-diag-textarea"
                value={regOutput}
                data-diag-reg-output=""
                disabled={readOnly}
                placeholder={copy.p5RegOutputPlaceholder}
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
                    {copy.recordRegressionBtn}
                  </button>
                  <button
                    type="button"
                    className="wb-toolbar-btn wb-toolbar-btn--primary"
                    data-diag-advance-next=""
                    disabled={busy || !phase5Ready}
                    onClick={() => void handlePhaseSelect(6)}
                  >
                    {copy.advanceToP6}
                  </button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="wb-diag-form">
              <p className="wb-diag-hint">{copy.p5SeamHint}</p>
              {diag.missingSeamFinding.recorded ? (
                <div className="wb-diag-banner is-warn" data-diag-seam-recorded="">
                  {copy.p5SeamRecordedPrefix}{sanitizeDiagnosticDisplayText(diag.missingSeamFinding.summary)}
                </div>
              ) : null}
              <input
                type="text"
                className="wb-diag-input"
                value={seamTargetPath}
                data-diag-seam-path=""
                disabled={readOnly}
                placeholder={copy.p5SeamPathPlaceholder}
                onChange={(e) => setSeamTargetPath(e.target.value)}
              />
              <textarea
                rows={2}
                className="wb-diag-textarea"
                value={seamSummary}
                data-diag-seam-summary=""
                disabled={readOnly}
                placeholder={copy.p5SeamSummaryPlaceholder}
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
                    {copy.recordSeamBtn}
                  </button>
                ) : null}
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
                    {copy.advanceToP6}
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
          <div className="wb-diag-panel-title">{copy.p6Title}</div>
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
                  <span>{localizeDiagnosticCleanupLabel(entry.id, entry.label, locale)}</span>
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
                onClick={() => void runAction({ action: 'complete-loop' }, copy.notifyCompletedLoop)}
              >
                {item.state === 'done'
                  ? copy.loopDoneBtn
                  : completionStatus.ok
                    ? copy.completeLoopBtn
                    : copy.remainingCleanup(completionStatus.missingItems.length)}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
