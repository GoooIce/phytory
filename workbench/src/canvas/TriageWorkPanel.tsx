import { useMemo, useRef, useState } from 'react';
import {
  TRIAGE_CATEGORIES,
  TRIAGE_WONTFIX_REASONS,
  hasStructuredTriageBrief,
  shouldWriteOutOfScopeMemory,
  type TriageCategory,
  type TriageExitTarget,
  type TriageVerificationStatus,
  type TriageWontfixReason,
} from '../../../packages/workbench-protocols/src/phytory-triage-contract.mjs';
import {
  TRIAGE_STATES,
  slugifyWorkItemTitle,
  type TriageState,
  type WorkItemRecord,
} from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import { NODE_WIDTH } from '../lib/graph.ts';
import { inheritedCanvasWorkspace } from '../lib/canvas-workspace-selection.ts';
import {
  analyzeTriageApi,
  finalizeTriageApi,
  transitionTriageExitApi,
  type TriageAnalysisResponse,
} from '../lib/phytory-triage-client.ts';
import {
  buildTriageExitThoughtDraft,
  parseTriageNotesFromBody,
  type TriageThoughtDraftSpec,
} from '../lib/phytory-triage-flow.ts';
import { phytoryRegionFrameId, workItemNodeId } from '../lib/phytory-projection.ts';
import { getTriageAndPromotionCopy } from '../lib/canvas-specialty-i18n.ts';
import { useWorkbench } from '../store.ts';

function spawnThoughtWithProvenance(sourceNodeId: string, draft: TriageThoughtDraftSpec): string | null {
  const state = useWorkbench.getState();
  const projectId = state.projectId;
  if (!projectId || state.readOnly || state.presentation || state.switchingProject) return null;
  const source = state.nodes.find((n) => n.id === sourceNodeId);
  if (!source || source.data.archived) return null;

  const newId = `thought-triage-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const workspaceId = state.phytoryWorkspaceId
    ?? inheritedCanvasWorkspace(projectId, [sourceNodeId], state.nodes)
    ?? undefined;
  const existingOutgoing = state.edges.filter((e) => e.source === sourceNodeId).length;
  const position = {
    x: Math.round(source.position.x + NODE_WIDTH + 96),
    y: Math.round(source.position.y + existingOutgoing * 180),
  };

  const newNode = {
    id: newId,
    position,
    data: {
      kind: 'thought' as const,
      question: draft.question,
      response: '',
      summary: draft.summary,
      topic: draft.topic,
      isCollapsed: false,
      archived: false,
      tokenCount: 0,
      branchContext: draft.branchContext,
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
      draftSkill: draft.skill,
      dshPreset: 'standard',
      dshTurnState: 'draft' as const,
      questionDraft: {
        version: 1 as const,
        requestId: newId,
        projectId,
        composition: { mode: 'entity' as const, condition: 'ln' as const, direction: 'both' as const, datasetVersion: null },
        question: draft.question,
        branchDraftText: draft.question,
        intent: 'branch' as const,
        branchParentNodeId: sourceNodeId,
        sourceNodeIds: [sourceNodeId],
        sourceSnapshots: [],
        contextText: draft.question,
        ...(workspaceId ? { workspaceId } : {}),
        createdAt: now,
        updatedAt: now,
      },
    },
  };

  useWorkbench.setState((current) => ({
    nodes: [...current.nodes, newNode],
    edges: [
      ...current.edges,
      {
        id: `prov-triage:${sourceNodeId}->${newId}`,
        source: sourceNodeId,
        target: newId,
        data: {
          isCrossLink: true,
          edgeRole: 'provenance' as const,
          createdAt: now,
        },
      },
    ],
    selectedIds: [newId],
    selectedId: newId,
    dirty: true,
    revision: current.revision + 1,
  }));
  useWorkbench.getState().focusNode(newId, { draftInput: true });
  return newId;
}

export interface TriageWorkPanelProps {
  nodeId: string;
  item: WorkItemRecord;
  readOnly?: boolean;
  missingBriefHint: string | null;
  onDismissMissingBriefHint: () => void;
}

export function TriageWorkPanel({
  nodeId,
  item,
  readOnly: readOnlyProp,
  missingBriefHint,
  onDismissMissingBriefHint,
}: TriageWorkPanelProps) {
  const locale = useWorkbench((s) => s.locale);
  const copy = getTriageAndPromotionCopy(locale).panel;
  const storeBlocked = useWorkbench((s) => s.readOnly || s.presentation || s.switchingProject);
  const nodeArchived = useWorkbench((s) => Boolean(s.nodes.find((n) => n.id === nodeId)?.data.archived));
  const readOnly = Boolean(readOnlyProp || storeBlocked || nodeArchived);
  const phytoryWorkspaceId = useWorkbench((s) => s.phytoryWorkspaceId);
  const applyPhytorySnapshot = useWorkbench((s) => s.applyPhytorySnapshot);
  const addProvenanceEdge = useWorkbench((s) => s.addProvenanceEdge);
  const select = useWorkbench((s) => s.select);
  const focusNode = useWorkbench((s) => s.focusNode);
  const notify = useWorkbench((s) => s.notify);

  const meta = item.triageMeta ?? null;
  const briefPresent = hasStructuredTriageBrief(item);
  const parsedNotes = useMemo(() => parseTriageNotesFromBody(item.body), [item.body]);

  const [workflowOpen, setWorkflowOpen] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [transitioning, setTransitioning] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<TriageAnalysisResponse | null>(null);

  const [category, setCategory] = useState<TriageCategory>(meta?.category ?? 'enhancement');
  const [nextState, setNextState] = useState<TriageState>((item.state as TriageState) ?? 'needs-triage');
  const [verificationStatus, setVerificationStatus] = useState<TriageVerificationStatus>(
    meta?.verificationStatus ?? 'verified',
  );
  const [verificationSummary, setVerificationSummary] = useState(meta?.verificationSummary ?? '');
  const [briefBackground, setBriefBackground] = useState('');
  const [briefNextStep, setBriefNextStep] = useState('');
  const [wontfixReason, setWontfixReason] = useState<TriageWontfixReason>(
    meta?.wontfixReason ?? 'out-of-scope',
  );
  const [conceptSlug, setConceptSlug] = useState(() => slugifyWorkItemTitle(item.title, 'concept'));
  const [conceptTitle, setConceptTitle] = useState(item.title);
  const [existingRef, setExistingRef] = useState(meta?.existingImplementationRef ?? '');
  const [rationale, setRationale] = useState('');
  const [factsText, setFactsText] = useState('');
  const [questionsText, setQuestionsText] = useState('');
  const userTouchedCategoryRef = useRef(false);
  const userTouchedStateRef = useRef(false);

  const runAnalysis = async (applyRecommendations = true) => {
    if (!phytoryWorkspaceId || readOnly) return;
    setAnalyzing(true);
    try {
      const res = await analyzeTriageApi(phytoryWorkspaceId, {
        workItemId: item.id,
        title: item.title,
        body: item.body,
      });
      setAnalysis(res);
      if (applyRecommendations) {
        if (!userTouchedCategoryRef.current) {
          setCategory(res.classification.category);
        }
        if (!userTouchedStateRef.current) {
          setNextState(res.classification.recommendedState);
        }
        if (res.classification.recommendedWontfixReason) {
          setWontfixReason(res.classification.recommendedWontfixReason);
        }
        if (res.classification.suggestedConceptSlug) {
          setConceptSlug(res.classification.suggestedConceptSlug);
        }
        if (res.classification.existingRef) {
          setExistingRef(res.classification.existingRef);
        }
      }
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setAnalyzing(false);
    }
  };

  const openWorkflow = () => {
    if (readOnly) return;
    userTouchedCategoryRef.current = false;
    userTouchedStateRef.current = false;
    setNextState(item.state as TriageState);
    if (meta?.category) setCategory(meta.category);
    if (parsedNotes.confirmedFacts.length > 0 && !factsText) {
      setFactsText(parsedNotes.confirmedFacts.join('\n'));
    }
    if (parsedNotes.openQuestions.length > 0 && !questionsText) {
      setQuestionsText(parsedNotes.openQuestions.join('\n'));
    }
    setWorkflowOpen(true);
    if (!analysis && phytoryWorkspaceId) {
      void runAnalysis(true);
    }
  };

  const handleFinalize = async () => {
    if (!phytoryWorkspaceId || readOnly) return;
    setSaving(true);
    try {
      const confirmedFacts = factsText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      const openQuestions = questionsText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);

      const hasBriefDraft = Boolean(
        briefBackground.trim() || verificationSummary.trim() || briefNextStep.trim() || rationale.trim(),
      );

      const res = await finalizeTriageApi(phytoryWorkspaceId, {
        workItemId: item.id,
        expectedEtag: item.etag,
        category,
        state: nextState,
        step: 'finalize',
        verificationStatus,
        verificationSummary: verificationSummary.trim() || undefined,
        ...(nextState === 'wontfix'
          ? {
              wontfixReason,
              conceptSlug: conceptSlug.trim() || slugifyWorkItemTitle(item.title, 'concept'),
              conceptTitle: conceptTitle.trim() || item.title,
              existingImplementationRef: existingRef.trim() || undefined,
              rationale: rationale.trim() || analysis?.classification.rationale || undefined,
            }
          : {}),
        ...(nextState === 'needs-info'
          ? {
              triageNotes: { confirmedFacts, openQuestions },
            }
          : {}),
        ...(hasBriefDraft
          ? {
              brief: {
                background: briefBackground.trim() || rationale.trim() || item.title,
                verification: verificationSummary.trim(),
                nextStep: briefNextStep.trim() || copy.triageStateLabels[nextState],
              },
            }
          : {}),
      });
      applyPhytorySnapshot(res.snapshot);
      onDismissMissingBriefHint();
      setWorkflowOpen(false);
      if (res.outOfScopeWritten && res.outOfScopePath) {
        notify('success', copy.notifyOosWritten(item.id, res.outOfScopePath));
      } else if (nextState === 'wontfix' && wontfixReason === 'already-implemented') {
        notify('success', copy.notifyAlreadyImpl(item.id));
      } else if (nextState === 'needs-info') {
        notify('success', copy.notifyNotesSaved(item.id));
      } else {
        notify('success', copy.notifyFinalized(item.id));
      }
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  const handleDeriveQuestionnaire = () => {
    if (readOnly) return;
    const draft = buildTriageExitThoughtDraft({
      skill: 'to-questionnaire',
      triageItemId: item.id,
      triageTitle: item.title,
      triagePath: item.relativePath,
      prefillPrompt: locale === 'en'
        ? '/to-questionnaire Draft an async Markdown questionnaire at the user-chosen location based on confirmed facts and open questions from this triage item.'
        : '/to-questionnaire 根据接诊单中的已确认事实与待补充问题，在用户指定位置起草异步 Markdown 征询单。',
    });
    if (spawnThoughtWithProvenance(nodeId, draft)) {
      notify('info', copy.notifyQuestionnaireDraft);
    }
  };

  const handleExitTransition = async (target: TriageExitTarget) => {
    if (!phytoryWorkspaceId || readOnly) return;
    setTransitioning(target);
    try {
      const res = await transitionTriageExitApi(phytoryWorkspaceId, {
        workItemId: item.id,
        expectedEtag: item.etag,
        target,
      });
      applyPhytorySnapshot(res.snapshot);

      if (target === 'diagnosing-bugs' && res.createdItem) {
        const diagNodeId = workItemNodeId(res.createdItem.id);
        addProvenanceEdge(nodeId, diagNodeId);
        select(diagNodeId);
        focusNode(diagNodeId);
        notify('success', copy.notifyConvertedDiag(res.createdItem.id));
        return;
      }

      if (target === 'wayfinder' && res.createdItem) {
        const effortFrameId = phytoryRegionFrameId('effort', res.createdItem.slug);
        addProvenanceEdge(nodeId, effortFrameId);
        select(effortFrameId);
        focusNode(effortFrameId);
        notify('success', copy.notifyPromotedWayfinder(res.createdItem.title));
        return;
      }

      const skill = target === 'grill-with-docs' ? 'grill-with-docs' : 'implement';
      const draft = buildTriageExitThoughtDraft({
        skill,
        triageItemId: item.id,
        triageTitle: item.title,
        triagePath: item.relativePath,
        prefillPrompt: res.prefillPrompt,
      });
      spawnThoughtWithProvenance(nodeId, draft);
      notify('success', copy.notifyExitDraft(target === 'implement' ? 'implement' : 'grill-with-docs', item.id));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setTransitioning(null);
    }
  };

  const willWriteOos = shouldWriteOutOfScopeMemory({
    category,
    state: nextState,
    wontfixReason,
  });

  const isReady = item.state === 'ready-for-agent' || item.state === 'ready-for-human';
  const isClosed = meta?.closed === true;

  return (
    <section
      className="wb-triage-panel nodrag nopan"
      data-triage-panel={item.id}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wb-triage-badges">
        {meta?.category ? (
          <span className={`wb-triage-badge wb-triage-badge--${meta.category}`} data-triage-category={meta.category}>
            {copy.categoryLabels[meta.category]}
          </span>
        ) : null}
        <span
          className={`wb-triage-badge ${briefPresent ? 'wb-triage-badge--brief-ok' : 'wb-triage-badge--brief-missing'}`}
          data-triage-brief-status={briefPresent ? 'present' : 'missing'}
        >
          {briefPresent ? copy.briefPresent : copy.briefMissing}
        </span>
        {isClosed && meta?.exitTarget ? (
          <span className="wb-triage-badge wb-triage-badge--closed" data-triage-closed-exit={meta.exitTarget}>
            {copy.closedPrefix}{copy.exitLabels[meta.exitTarget]}
          </span>
        ) : null}
        {meta?.outOfScopeRef ? (
          <span className="wb-triage-badge wb-triage-badge--oos" data-triage-oos-ref={meta.outOfScopeRef}>
            {copy.oosPrefix}{meta.outOfScopeRef.replace(/^\.phytory\/out-of-scope\//, '')}
          </span>
        ) : null}
        {meta?.wontfixReason === 'already-implemented' && meta.existingImplementationRef ? (
          <span className="wb-triage-badge wb-triage-badge--brief-ok" data-triage-existing-ref={meta.existingImplementationRef}>
            {copy.existingRefPrefix}{meta.existingImplementationRef}
          </span>
        ) : null}
      </div>

      {missingBriefHint ? (
        <div className="wb-triage-hint-bar" role="status" data-triage-missing-brief-hint={item.id}>
          <span>{missingBriefHint}</span>
          {!readOnly ? (
            <div className="wb-triage-hint-actions">
              <button
                type="button"
                className="wb-triage-btn wb-triage-btn--amber"
                data-triage-fill-brief={item.id}
                onClick={openWorkflow}
              >
                {copy.fillBriefBtn}
              </button>
              <button
                type="button"
                className="wb-triage-btn"
                data-triage-dismiss-brief-hint={item.id}
                onClick={onDismissMissingBriefHint}
              >
                {copy.dismissBriefHintBtn}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {item.state === 'needs-info' ? (
        <div className="wb-triage-notes-box" data-triage-notes-summary={item.id}>
          <strong>{copy.triageNotesHeading}</strong>
          {parsedNotes.confirmedFacts.length > 0 ? (
            <div>
              <span>{copy.confirmedFactsLabel}</span>
              <ul className="wb-triage-notes-list">
                {parsedNotes.confirmedFacts.slice(0, 3).map((fact, idx) => (
                  <li key={`f-${idx}`}>{fact}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {parsedNotes.openQuestions.length > 0 ? (
            <div>
              <span>{copy.openQuestionsLabel}</span>
              <ul className="wb-triage-notes-list">
                {parsedNotes.openQuestions.slice(0, 3).map((q, idx) => (
                  <li key={`q-${idx}`}>{q}</li>
                ))}
              </ul>
            </div>
          ) : (
            <span className="wb-triage-dedup-empty">{copy.noQuestionsHint}</span>
          )}
        </div>
      ) : null}

      {!readOnly ? (
        <div className="wb-triage-action-row">
          <button
            type="button"
            className="wb-triage-btn wb-triage-btn--amber"
            data-triage-open-workflow={item.id}
            onClick={() => (workflowOpen ? setWorkflowOpen(false) : openWorkflow())}
          >
            {workflowOpen ? copy.toggleWorkflowOpen : copy.toggleWorkflowClosed}
          </button>

          {item.state === 'needs-info' ? (
            <button
              type="button"
              className="wb-triage-btn wb-triage-btn--primary"
              data-triage-derive-questionnaire={item.id}
              disabled={transitioning !== null}
              onClick={() => { void handleDeriveQuestionnaire(); }}
            >
              {copy.deriveQuestionnaireBtn}
            </button>
          ) : null}

          {isReady && !isClosed ? (
            <>
              <button
                type="button"
                className="wb-triage-btn wb-triage-btn--primary"
                data-triage-exit="implement"
                disabled={transitioning !== null}
                onClick={() => { void handleExitTransition('implement'); }}
              >
                {transitioning === 'implement' ? copy.exitImplementBusy : copy.exitImplement}
              </button>
              <button
                type="button"
                className="wb-triage-btn"
                data-triage-exit="diagnosing-bugs"
                disabled={transitioning !== null}
                onClick={() => { void handleExitTransition('diagnosing-bugs'); }}
              >
                {transitioning === 'diagnosing-bugs' ? copy.exitDiagBusy : copy.exitDiag}
              </button>
              <button
                type="button"
                className="wb-triage-btn"
                data-triage-exit="wayfinder"
                disabled={transitioning !== null}
                onClick={() => { void handleExitTransition('wayfinder'); }}
              >
                {transitioning === 'wayfinder' ? copy.exitWayfinderBusy : copy.exitWayfinder}
              </button>
              <button
                type="button"
                className="wb-triage-btn"
                data-triage-exit="grill-with-docs"
                disabled={transitioning !== null}
                onClick={() => { void handleExitTransition('grill-with-docs'); }}
              >
                {transitioning === 'grill-with-docs' ? copy.exitGrillBusy : copy.exitGrill}
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {!readOnly && workflowOpen ? (
        <div className="wb-triage-workflow" data-triage-workflow={item.id}>
          {/* Step 1: Collect context & 4-source dedup */}
          <div className="wb-triage-step" data-triage-step="1">
            <div className="wb-triage-step-head">
              <span>{copy.step1Title}</span>
              <button
                type="button"
                className="wb-triage-btn"
                data-triage-rerun-dedup={item.id}
                disabled={analyzing}
                onClick={() => { void runAnalysis(); }}
              >
                {analyzing ? copy.rerunDedupBusy : copy.rerunDedupBtn}
              </button>
            </div>
            {analysis ? (
              <div className="wb-triage-dedup-groups" data-triage-dedup-results={item.id}>
                <div className={`wb-triage-dedup-group${analysis.hits.outOfScopeMemory.length > 0 ? ' is-alert' : ''}`}>
                  <span className="wb-triage-dedup-title">
                    {copy.dedupOosTitle(analysis.hits.outOfScopeMemory.length)}
                  </span>
                  {analysis.hits.outOfScopeMemory.length === 0 ? (
                    <span className="wb-triage-dedup-empty">{copy.dedupOosEmpty}</span>
                  ) : (
                    analysis.hits.outOfScopeMemory.map((hit) => (
                      <span key={hit.slug} className="wb-triage-dedup-item" data-dedup-hit-oos={hit.slug}>
                        • {hit.title} (<code>{hit.relativePath}</code>)
                      </span>
                    ))
                  )}
                </div>
                <div className={`wb-triage-dedup-group${analysis.hits.outOfScopeDecisions.length > 0 ? ' is-alert' : ''}`}>
                  <span className="wb-triage-dedup-title">
                    {copy.dedupOosDecisionsTitle(analysis.hits.outOfScopeDecisions.length)}
                  </span>
                  {analysis.hits.outOfScopeDecisions.length === 0 ? (
                    <span className="wb-triage-dedup-empty">{copy.dedupOosDecisionsEmpty}</span>
                  ) : (
                    analysis.hits.outOfScopeDecisions.map((hit) => (
                      <span key={hit.id} className="wb-triage-dedup-item" data-dedup-hit-oos-decision={hit.id}>
                        • {hit.id} {hit.title}
                      </span>
                    ))
                  )}
                </div>
                <div className="wb-triage-dedup-group">
                  <span className="wb-triage-dedup-title">
                    {copy.dedupWorkItemsTitle(analysis.hits.workItems.length)}
                  </span>
                  {analysis.hits.workItems.length === 0 ? (
                    <span className="wb-triage-dedup-empty">{copy.dedupWorkItemsEmpty}</span>
                  ) : (
                    analysis.hits.workItems.map((hit) => (
                      <span key={hit.id} className="wb-triage-dedup-item" data-dedup-hit-work={hit.id}>
                        • [{hit.state}] {hit.id} {hit.title}
                      </span>
                    ))
                  )}
                </div>
                <div className="wb-triage-dedup-group">
                  <span className="wb-triage-dedup-title">
                    {copy.dedupCodebaseTitle(analysis.hits.codebase.length)}
                  </span>
                  {analysis.hits.codebase.length === 0 ? (
                    <span className="wb-triage-dedup-empty">{copy.dedupCodebaseEmpty}</span>
                  ) : (
                    analysis.hits.codebase.map((hit) => (
                      <span key={hit.relativePath} className="wb-triage-dedup-item" data-dedup-hit-code={hit.relativePath}>
                        • <code>{hit.relativePath}</code>
                      </span>
                    ))
                  )}
                </div>
              </div>
            ) : (
              <span className="wb-triage-dedup-empty">{analyzing ? copy.dedupSearching : copy.dedupIdle}</span>
            )}
          </div>

          {/* Step 2: Dual-domain 3-category classification & 5-state recommendation */}
          <div className="wb-triage-step" data-triage-step="2">
            <div className="wb-triage-step-head">
              <span>{copy.step2Title}</span>
            </div>
            {analysis ? (
              <div className="wb-triage-recommendation" data-triage-recommendation={item.id}>
                {analysis.classification.rationale}
              </div>
            ) : null}
            <div className="wb-triage-field-row">
              <label className="wb-triage-field">
                <span>{copy.categoryFieldLabel}</span>
                <select
                  value={category}
                  data-triage-category-select={item.id}
                  onChange={(event) => {
                    userTouchedCategoryRef.current = true;
                    setCategory(event.target.value as TriageCategory);
                  }}
                >
                  {TRIAGE_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>{copy.categoryLabels[cat]}</option>
                  ))}
                </select>
              </label>
              <label className="wb-triage-field">
                <span>{copy.stateFieldLabel}</span>
                <select
                  value={nextState}
                  data-triage-final-state-select={item.id}
                  onChange={(event) => {
                    userTouchedStateRef.current = true;
                    setNextState(event.target.value as TriageState);
                  }}
                >
                  {TRIAGE_STATES.map((st) => (
                    <option key={st} value={st}>{copy.triageStateLabels[st]}</option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          {/* Step 3: Verification / reproduction */}
          <div className="wb-triage-step" data-triage-step="3">
            <div className="wb-triage-step-head">
              <span>{copy.step3Title}</span>
            </div>
            <div className="wb-triage-field-row">
              <label className="wb-triage-field">
                <span>{copy.verifyStatusLabel}</span>
                <select
                  value={verificationStatus}
                  onChange={(event) => setVerificationStatus(event.target.value as TriageVerificationStatus)}
                >
                  <option value="verified">{copy.verifyVerified}</option>
                  <option value="needs-repro">{copy.verifyNeedsRepro}</option>
                  <option value="not-reproduced">{copy.verifyNotReproduced}</option>
                  <option value="not-needed">{copy.verifyNotNeeded}</option>
                </select>
              </label>
              <label className="wb-triage-field">
                <span>{copy.verifySummaryLabel}</span>
                <input
                  type="text"
                  value={verificationSummary}
                  placeholder={copy.verifySummaryPlaceholder}
                  onChange={(event) => setVerificationSummary(event.target.value)}
                />
              </label>
            </div>
          </div>

          {/* Step 4: In-place grilling & domain-modeling hook */}
          <div className="wb-triage-step" data-triage-step="4">
            <div className="wb-triage-step-head">
              <span>{copy.step4Title}</span>
              <button
                type="button"
                className="wb-triage-btn"
                data-triage-inline-grill={item.id}
                onClick={() => {
                  if (readOnly) return;
                  const draft = buildTriageExitThoughtDraft({
                    skill: 'grill-with-docs',
                    triageItemId: item.id,
                    triageTitle: item.title,
                    triagePath: item.relativePath,
                    prefillPrompt: locale === 'en'
                      ? `/grill-with-docs Run a lightweight boundary & terminology check based on triage item ${item.id}.`
                      : `/grill-with-docs 在接诊单 ${item.id} 基础上做轻量边界拷问与术语核对。`,
                  });
                  spawnThoughtWithProvenance(nodeId, draft);
                }}
              >
                {copy.inlineGrillBtn}
              </button>
            </div>
            <span className="wb-triage-dedup-empty">
              {copy.step4Hint}
            </span>
          </div>

          {/* Step 5: Persist state, Brief, Triage Notes, or wontfix closure */}
          <div className="wb-triage-step" data-triage-step="5">
            <div className="wb-triage-step-head">
              <span>{copy.step5Title}</span>
            </div>

            {nextState === 'wontfix' ? (
              <>
                <label className="wb-triage-field">
                  <span>{copy.wontfixReasonLabel}</span>
                  <select
                    value={wontfixReason}
                    data-triage-wontfix-reason={item.id}
                    onChange={(event) => setWontfixReason(event.target.value as TriageWontfixReason)}
                  >
                    {TRIAGE_WONTFIX_REASONS.map((reason) => (
                      <option key={reason} value={reason}>{copy.wontfixReasonLabels[reason]}</option>
                    ))}
                  </select>
                </label>

                {willWriteOos ? (
                  <>
                    <div className="wb-triage-field-row">
                      <label className="wb-triage-field">
                        <span>{copy.conceptSlugLabel}</span>
                        <input
                          type="text"
                          value={conceptSlug}
                          data-triage-concept-slug={item.id}
                          onChange={(event) => setConceptSlug(event.target.value)}
                        />
                      </label>
                      <label className="wb-triage-field">
                        <span>{copy.conceptTitleLabel}</span>
                        <input
                          type="text"
                          value={conceptTitle}
                          data-triage-concept-title={item.id}
                          onChange={(event) => setConceptTitle(event.target.value)}
                        />
                      </label>
                    </div>
                    <div className="wb-triage-policy-note wb-triage-policy-note--write-oos">
                      {copy.oosWriteNoteBefore}<code>.phytory/out-of-scope/{slugifyWorkItemTitle(conceptSlug || item.title, 'concept')}.md</code>{copy.oosWriteNoteAfter}
                    </div>
                  </>
                ) : (
                  <>
                    {wontfixReason === 'already-implemented' ? (
                      <label className="wb-triage-field">
                        <span>{copy.existingRefLabel}</span>
                        <input
                          type="text"
                          value={existingRef}
                          data-triage-existing-ref-input={item.id}
                          placeholder={copy.existingRefPlaceholder}
                          onChange={(event) => setExistingRef(event.target.value)}
                        />
                      </label>
                    ) : null}
                    <div className="wb-triage-policy-note wb-triage-policy-note--no-oos">
                      {copy.noOosPolicyNote}
                    </div>
                  </>
                )}

                <label className="wb-triage-field">
                  <span>{copy.rationaleLabel}</span>
                  <textarea
                    rows={2}
                    value={rationale}
                    data-triage-rationale-input={item.id}
                    placeholder={copy.rationalePlaceholder}
                    onChange={(event) => setRationale(event.target.value)}
                  />
                </label>
              </>
            ) : null}

            {nextState === 'needs-info' ? (
              <>
                <label className="wb-triage-field">
                  <span>{copy.factsInputLabel}</span>
                  <textarea
                    rows={2}
                    value={factsText}
                    data-triage-facts-input={item.id}
                    placeholder={copy.factsPlaceholder}
                    onChange={(event) => setFactsText(event.target.value)}
                  />
                </label>
                <label className="wb-triage-field">
                  <span>{copy.questionsInputLabel}</span>
                  <textarea
                    rows={2}
                    value={questionsText}
                    data-triage-questions-input={item.id}
                    placeholder={copy.questionsPlaceholder}
                    onChange={(event) => setQuestionsText(event.target.value)}
                  />
                </label>
              </>
            ) : null}

            <label className="wb-triage-field">
              <span>{copy.briefBgLabel}</span>
              <textarea
                rows={2}
                value={briefBackground}
                data-triage-brief-background={item.id}
                placeholder={copy.briefBgPlaceholder}
                onChange={(event) => setBriefBackground(event.target.value)}
              />
            </label>
            <label className="wb-triage-field">
              <span>{copy.briefNextLabel}</span>
              <input
                type="text"
                value={briefNextStep}
                data-triage-brief-next={item.id}
                placeholder={copy.briefNextPlaceholder}
                onChange={(event) => setBriefNextStep(event.target.value)}
              />
            </label>

            <div className="wb-triage-action-row">
              <button
                type="button"
                className="wb-triage-btn wb-triage-btn--primary"
                data-triage-finalize-submit={item.id}
                disabled={saving}
                onClick={() => { void handleFinalize(); }}
              >
                {saving ? copy.saving : copy.saveDecisionBtn}
              </button>
              <button
                type="button"
                className="wb-triage-btn"
                disabled={saving}
                onClick={() => setWorkflowOpen(false)}
              >
                {copy.cancel}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
