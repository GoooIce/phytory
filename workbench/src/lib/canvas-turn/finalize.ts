import { extractPhytoryRouteCardsFromToolCalls } from '../../../../packages/workbench-protocols/src/phytory-route-contract.mjs';
import { extractAcademicCardsFromTurn, mergeAcademicArtifacts } from '../academic/contracts.ts';
import { compareRevisionInvariance } from '../academic/revision-invariance.ts';
import { completedBranchAnswer, type BranchAnswerNotice } from '../branch-notification.ts';
import { attachCanvasViews } from '../canvas-composed-view.ts';
import type { CanvasExecution } from '../canvas-execution-state.ts';
import { attachInvestigationArtifacts } from '../canvas-investigation.ts';
import { attachCanvasPredictions, type ExecutionObservation } from '../structured-research/index.ts';
import { extractDomainReceiptsFromLog, mergeDomainReceipts } from '../domain-model-session.ts';
import { classifyModelError, recordModelOutcome } from '../dsh-model-health.ts';
import { extractAnalysisChartsFromTurn } from '../figures/analysis-chart.ts';
import { detectChartExtractionIntent, projectAnswerChartsToGraph } from '../figures/chart-node-projection.ts';
import {
  extractArtifactTouchPathsFromSessionEvents,
  syncTurnArtifactTouchesToStage,
} from '../generative-artifacts-client.ts';
import type { ActiveStageViewInput, CanvasHostLiveAnswer } from '../host-bridge.ts';
import { placeNewNodes } from '../layout.ts';
import { resolveArtifactWorkspaceId } from '../materials/mount-workspace-artifact.ts';
import { decodeGraph, type WorkbenchEdge, type WorkbenchGraph, type WorkbenchNode } from '../model.ts';
import { extractSessionQaRounds } from '../session-qa-rounds.ts';
import {
  extractGenerativeViewsFromMarkdown,
  summarizeActiveStageViewsForRouting,
  useSessionStageStore,
} from '../session-stage-store.ts';
import { evidenceForTurn, identityForTurn, type SessionTurn } from '../session-turns.ts';
import { estimateSessionTokensFromLog } from '../smart-zone.ts';
import { extractToolReadReceiptFromLog } from '../tool-read-receipt.ts';
import {
  isTurnContextWritable,
  type CanvasTurnDeps,
  type FinalizeDshTurnInput,
  type FinalizeStructuredTurnInput,
} from './types.ts';

type PlaceAnswer = (nodes: WorkbenchNode[], edges: WorkbenchEdge[], ids: string[]) => WorkbenchNode[];

export function collectCanvasStageRoutingSummary(params: {
  nodes: readonly WorkbenchNode[];
  candidateNodeIds: readonly string[];
  workspaceId?: string | null;
}) {
  const canvasUpstreamViews: ActiveStageViewInput[] = [];
  for (const srcId of params.candidateNodeIds) {
    const srcNode = params.nodes.find((item) => item.id === srcId);
    if (!srcNode || srcNode.data.archived) continue;
    if (typeof srcNode.data.response === 'string' && srcNode.data.response.includes('```')) {
      const fromMd = extractGenerativeViewsFromMarkdown(srcNode.data.response);
      for (const entry of fromMd) {
        canvasUpstreamViews.push({
          ...entry,
          ...(canvasUpstreamViews.length === 0 ? { focused: true } : {}),
        });
      }
    }
  }
  return summarizeActiveStageViewsForRouting(
    params.workspaceId
      ? useSessionStageStore.getState().getWorkspaceSlice(params.workspaceId)
      : null,
    canvasUpstreamViews,
  );
}

function syncCompletedTurnArtifactTouches(params: {
  turn?: SessionTurn | null;
  toolReadReceipt?: { entries?: ReadonlyArray<{ path?: string }> } | null;
  logText?: string | null;
  workspaceId: string | null;
  sessionId?: string | null;
}): string[] {
  const rawCandidates: unknown[] = [];
  if (params.turn?.tools) {
    for (const tool of params.turn.tools) {
      if (tool.resultIsError || tool.denied) continue;
      rawCandidates.push({
        call: tool.call,
        ...(tool.detail ? { path: tool.detail } : {}),
      });
    }
  }
  if (params.toolReadReceipt?.entries) {
    for (const entry of params.toolReadReceipt.entries) {
      if (typeof entry.path === 'string' && entry.path.includes('.phytory/artifacts/')) {
        rawCandidates.push(entry.path);
      }
    }
  }
  if (
    rawCandidates.length === 0
    && typeof params.logText === 'string'
    && params.logText.includes('.phytory/artifacts/')
  ) {
    const startSeq = params.turn?.startSeq ?? 0;
    const endSeq = params.turn?.endSeq ?? Number.POSITIVE_INFINITY;
    for (const line of params.logText.split(/\r?\n/)) {
      if (!line.includes('.phytory/artifacts/')) continue;
      try {
        const evt = JSON.parse(line) as { seq?: unknown };
        if (typeof evt.seq === 'number' && (evt.seq < startSeq || evt.seq > endSeq)) continue;
        rawCandidates.push(evt);
      } catch {
        /* ignore malformed line */
      }
    }
  }
  const paths = extractArtifactTouchPathsFromSessionEvents(rawCandidates);
  if (paths.length === 0) return [];
  return syncTurnArtifactTouchesToStage({
    workspaceId: params.workspaceId,
    sessionId: params.sessionId ?? null,
    paths,
    stageStore: useSessionStageStore,
  });
}

/**
 * Project one exactly attributed host turn, retaining the draft as its anchor
 * (absorbed from canvas-answer.ts).
 * Null means no attachable output or missing/conflicting local/host identity.
 * Existing accepted records and answer identities are never rewritten.
 */
export function attachCanvasAnswer(
  graph: WorkbenchGraph,
  execution: CanvasExecution,
  observation: ExecutionObservation,
  liveAnswers: readonly CanvasHostLiveAnswer[] = [],
  placeAnswer: PlaceAnswer = placeNewNodes,
): WorkbenchGraph | null {
  const anchor = graph.nodes.find(node => node.id === execution.nodeId);
  const logged = observation.turn;
  const matching = observation.status === 'running' && logged?.turn !== null && logged?.turn !== undefined
    ? liveAnswers.filter(item => item.sessionId === execution.sessionId && item.turn === logged.turn && item.text.trim())
    : [];
  const latestStep = matching.reduce((step, item) => Math.max(step, item.step), -1);
  const latest = matching.filter(item => item.step === latestStep);
  // Ambiguous transient attempts fail closed. They never create an identity;
  // the exact request and user message are established by the durable log below.
  const liveText = latest.length === 1 ? latest[0].text : '';
  const turn = logged && liveText
    ? { ...logged, response: logged.response ? `${logged.response}\n\n${liveText}` : liveText }
    : logged;
  const draft = anchor?.data.questionDraft;
  const receipt = anchor?.data.canvasExecution;
  if (graph.source !== 'project' || graph.projectId !== execution.projectId
    || !anchor || !draft || draft.projectId !== graph.projectId || draft.requestId !== anchor.id
    || !receipt || receipt.attemptId !== execution.attemptId || receipt.nodeId !== anchor.id
    || receipt.projectId !== graph.projectId || receipt.sessionId !== execution.sessionId
    || receipt.requestId !== execution.requestId
    || !turn || observation.status === 'unobserved' || observation.status === 'ambiguous'
    || !execution.sessionId || observation.sessionId !== execution.sessionId
    || !execution.requestId || turn.requestId !== execution.requestId
    || !execution.userMessageId || observation.userMessageId !== execution.userMessageId
    || turn.userMessageId !== execution.userMessageId
    || (receipt.userMessageId !== undefined && receipt.userMessageId !== execution.userMessageId)
    || (execution.turn !== undefined && execution.turn !== turn.turn)
    || (execution.turnSeq !== undefined && execution.turnSeq !== turn.startSeq)) return null;

  const admission = identityForTurn(turn, execution.sessionId)!;
  const { sourceId } = admission;
  const identity = { ...admission, requestNodeId: anchor.id };
  const matches = graph.nodes.filter(node => node.data.canvasAnswer?.sourceId === sourceId
    || node.data.importIdentity?.sourceId === sourceId
    || (node.id !== sourceId && !node.data.canvasAnswer && node.data.importSessionId === execution.sessionId
      && node.data.record?.provenance.sessionId === execution.sessionId
      && node.data.record?.provenance.itemIds?.includes(observation.userMessageId!)
      && ['validated', 'repaired'].includes(node.data.record?.validation?.state ?? '')));
  if (matches.length > 1) return null;
  const existing = matches[0];
  if (existing?.data.importIdentity && existing.data.importIdentity.requestId !== execution.requestId) return null;
  if (anchor.data.answeredByNodeId !== undefined && anchor.data.answeredByNodeId !== existing?.id) return null;
  if (existing?.data.canvasAnswer && (existing.data.canvasAnswer.requestNodeId !== anchor.id
    || existing.data.canvasAnswer.requestId !== execution.requestId
    || existing.data.canvasAnswer.sessionId !== execution.sessionId
    || existing.data.canvasAnswer.userMessageId !== observation.userMessageId)) return null;
  if (!existing && graph.nodes.some(node => node.id === sourceId)) return null;
  if (existing?.data.record && anchor.data.answeredByNodeId === existing.id && existing.data.canvasAnswer) {
    if (!existing.data.canvasAnswerLive) return graph;
    const response = observation.status === 'running' ? turn.response || existing.data.response : turn.response;
    const stillLive = observation.status === 'running';
    if (response === existing.data.response && stillLive) return graph;
    return {
      ...graph,
      nodes: graph.nodes.map(node => node.id === existing.id
        ? { ...node, data: { ...node.data, response, canvasAnswerLive: stillLive } }
        : node),
    };
  }
  const projected = evidenceForTurn(turn, execution.sessionId);
  const validation = projected.validation;
  const record = validation?.state === 'validated' || validation?.state === 'repaired' ? projected.record : undefined;
  if (!record && !validation && turn.response.trim() === '' && (!existing || observation.status === 'running')) {
    return existing ? graph : null;
  }
  if (existing?.data.validationRecord && !record
    && (validation?.attempts.length ?? 0) < existing.data.validationRecord.attempts.length) return graph;

  const node = decodeGraph({
    nodes: [{
      id: sourceId,
      position: { x: anchor.position.x + (anchor.width ?? 408) + 96, y: anchor.position.y },
      data: {
        question: anchor.data.question,
        response: turn.response,
        evidence: record,
        validation,
        summary: record?.summary ?? '',
        importSource: true,
        importIdentity: admission,
        importSessionId: execution.sessionId,
        importTurnIndex: turn.index,
        importTurn: turn.turn,
        createdAt: turn.at ?? execution.startedAt,
        isBranch: true,
      },
    }],
  })!.nodes[0];
  node.data.canvasAnswer = identity;
  node.data.canvasAnswerLive = observation.status === 'running';
  let attached = node;
  if (existing) {
    attached = {
      ...existing,
      data: {
        ...existing.data,
        canvasAnswer: existing.data.canvasAnswer ?? identity,
        canvasAnswerLive: observation.status === 'running',
        ...(existing.data.record ? {} : {
          response: observation.status === 'running' ? turn.response || existing.data.response : turn.response,
          summary: node.data.summary,
          record: node.data.record,
          evidence: node.data.evidence,
          validationRecord: node.data.validationRecord,
          validation: node.data.validation,
          evidenceSummary: node.data.evidenceSummary,
        }),
      },
    };
  }
  const edges = anchor.data.answeredByNodeId === attached.id
    ? graph.edges
    : [...graph.edges, { id: `${sourceId}:anchor`, source: anchor.id, target: attached.id, data: {} }];
  // Seat only a newly projected answer. Existing and streamed cards retain
  // their user-visible positions, and active-canvas measurements are optional.
  const placed = existing ? graph.nodes : placeAnswer([...graph.nodes, attached], edges, [attached.id]);
  const nodes = placed.map(item => item.id === anchor.id
    ? { ...item, data: { ...item.data, answeredByNodeId: attached.id } }
    : item.id === existing?.id ? attached : item);
  return { ...graph, nodes, edges };
}

export async function finalizeDshTurnCompletion(
  input: FinalizeDshTurnInput,
  deps: Pick<CanvasTurnDeps, 'store' | 'materials'>,
): Promise<boolean> {
  const {
    projectId,
    nodeId,
    sessionId,
    workspaceId,
    requestId,
    turn,
    status,
    latestLiveText = '',
    logText,
    parsedSession = null,
    tokenCount,
    fallbackBaseline,
    replies = [],
  } = input;

  const projected = turn ? evidenceForTurn(turn, sessionId) : null;
  const analysisCharts = turn ? extractAnalysisChartsFromTurn(turn) : [];
  const phytoryRouteCards = turn ? extractPhytoryRouteCardsFromToolCalls(turn.tools) : [];
  const effectiveParsed = parsedSession;
  const effectiveLogText = logText ?? '';
  const completedRounds = effectiveParsed || effectiveLogText || replies.length > 0
    ? extractSessionQaRounds({
      parsed: effectiveParsed,
      log: effectiveLogText,
      activeInteraction: null,
      replies,
      sessionId,
    })
    : [];
  const computedTokens = Math.max(
    tokenCount ?? 0,
    estimateSessionTokensFromLog(effectiveParsed ?? logText),
  );
  const academic = turn
    ? extractAcademicCardsFromTurn(turn)
    : { literatureAudits: [], paperReviews: [], academicArtifacts: [] };

  const activeCtx = deps.store.store.getState();
  const isTargetActive = activeCtx.source === 'project' && activeCtx.projectId === projectId;
  const contextNodes = isTargetActive
    ? activeCtx.nodes
    : (await deps.store.persistence.loadProjectById(projectId)).graph.nodes;
  const contextEdges = isTargetActive ? activeCtx.edges : [];
  const currentNodeData = contextNodes.find(item => item.id === nodeId)?.data;

  const existingArtifacts = currentNodeData?.academicArtifacts;
  const mergedArtifacts = mergeAcademicArtifacts(existingArtifacts, academic.academicArtifacts);
  const logDomainReceipts = extractDomainReceiptsFromLog(effectiveParsed ?? effectiveLogText);
  const mergedDomainReceipts = logDomainReceipts.length > 0
    ? mergeDomainReceipts(currentNodeData?.domainDocReceipts, logDomainReceipts)
    : currentNodeData?.domainDocReceipts;

  const toolReadReceipt = (turn !== null || effectiveParsed !== null || effectiveLogText.trim() !== '')
    ? extractToolReadReceiptFromLog(effectiveParsed ?? effectiveLogText, {
      parsed: effectiveParsed,
      sessionId,
      turn,
      requestId: requestId ?? turn?.requestId ?? currentNodeData?.importIdentity?.requestId,
      turnNumber: turn?.turn ?? currentNodeData?.importTurn,
      endSeq: turn?.endSeq ?? currentNodeData?.dshTurnSeq,
    })
    : undefined;

  const finalAnswerText = turn?.response || latestLiveText;
  const baseline = currentNodeData?.revisionBaseline ?? fallbackBaseline;
  let afterTextForInvariance = finalAnswerText;
  if (baseline?.draftPath) {
    try {
      const targetWorkspaceId = workspaceId
        ?? resolveArtifactWorkspaceId(projectId, nodeId, contextNodes);
      if (targetWorkspaceId) {
        const diskRes = await deps.materials.readWorkspaceText({
          workspaceId: targetWorkspaceId,
          path: baseline.draftPath,
        });
        if (diskRes?.ok && typeof diskRes.content === 'string' && diskRes.content.trim()) {
          afterTextForInvariance = diskRes.content;
        }
      }
    } catch {
      /* fall back to finalAnswerText when workspace read is unavailable */
    }
  }
  const revisionInvarianceCheck = baseline?.beforeText && afterTextForInvariance.trim()
    ? compareRevisionInvariance({
      beforeText: baseline.beforeText,
      afterText: afterTextForInvariance,
      auditText: baseline.auditText,
    })
    : undefined;

  const validation = projected?.validation;
  const record = validation?.state === 'validated' || validation?.state === 'repaired' ? projected?.record : undefined;
  const admission = turn ? identityForTurn(turn, sessionId) : null;
  const modelForHealth = currentNodeData?.dshModel;
  if (status === 'completed') {
    recordModelOutcome(modelForHealth, { status: 'ok' });
  } else {
    const errDetail = turn?.endError ?? turn?.endReason ?? '执行异常结束';
    recordModelOutcome(modelForHealth, classifyModelError(errDetail));
  }

  const parentEdge = contextEdges.find(
    edge => edge.target === nodeId && !edge.data.isCrossLink && !edge.data.isWatch,
  );
  const parentQuestion = parentEdge
    ? contextNodes.find(item => item.id === parentEdge.source)?.data.question
    : undefined;
  const chartIntent = status === 'completed' && analysisCharts.length > 0
    ? detectChartExtractionIntent({
      question: currentNodeData?.question,
      parentQuestion,
      response: finalAnswerText,
      draftSkill: typeof currentNodeData?.draftSkill === 'string' ? currentNodeData.draftSkill : undefined,
      charts: analysisCharts,
    })
    : null;
  const projectionSeq = turn?.endSeq ?? Date.now();
  const shouldAutoProjectCharts = Boolean(
    chartIntent?.shouldExtract
    && (turn?.endSeq === undefined || currentNodeData?.chartProjectionTurnSeq !== turn.endSeq),
  );

  // Post-await #118 TOCTOU check before graph persistence
  if (!isTurnContextWritable(deps.store.store.getState(), { targetProjectId: projectId })) {
    return false;
  }

  const completionPatch: Partial<WorkbenchNode['data']> = {
    response: finalAnswerText,
    summary: record?.summary ?? '',
    record: record ?? null,
    evidence: record
      ? {
        kind: record.kind,
        finding: record.summary,
        validation: validation?.state ?? 'validated',
        fixture: false,
        staleness: 'current',
      }
      : null,
    validationRecord: validation ?? null,
    validation: validation?.state,
    ...(analysisCharts.length > 0 ? { analysisCharts: analysisCharts as Record<string, unknown>[] } : {}),
    ...(shouldAutoProjectCharts ? { chartProjectionTurnSeq: projectionSeq } : {}),
    ...(academic.literatureAudits.length > 0 ? { literatureAudits: academic.literatureAudits } : {}),
    ...(academic.paperReviews.length > 0 ? { paperReviews: academic.paperReviews } : {}),
    ...(revisionInvarianceCheck
      ? { revisionInvarianceCheck: revisionInvarianceCheck as unknown as Record<string, unknown> }
      : {}),
    ...(mergedArtifacts.length > 0 ? { academicArtifacts: mergedArtifacts } : {}),
    ...(phytoryRouteCards.length > 0 ? { phytoryRouteCards } : {}),
    ...(completedRounds.length > 0 ? { sessionQaRounds: completedRounds } : {}),
    ...(mergedDomainReceipts && mergedDomainReceipts.length > 0 ? { domainDocReceipts: mergedDomainReceipts } : {}),
    ...(toolReadReceipt ? { toolReadReceipt } : {}),
    ...(computedTokens > 0 ? { tokenCount: computedTokens } : {}),
    importIdentity: admission ?? undefined,
    importTurn: turn?.turn ?? undefined,
    dshTurnSeq: turn?.endSeq,
    dshTurnState: status === 'completed' ? 'completed' : 'error',
    dshTurnError: status === 'ended' ? (turn?.endError ?? turn?.endReason ?? '执行异常结束') : undefined,
    canvasAnswerLive: false,
    phaseBoundaryReady: status === 'completed',
    phaseBoundaryDismissed: false,
  };

  const committed = await deps.store.updateCanvasProject(projectId, graph => {
    const target = graph.nodes.find(item => item.id === nodeId);
    if (!target || target.data.archived) return null;
    const now = new Date().toISOString();
    let nextGraph: WorkbenchGraph = {
      ...graph,
      nodes: graph.nodes.map(item => (item.id === nodeId
        ? { ...item, data: { ...item.data, ...completionPatch, modifiedAt: now } }
        : item)),
    };
    if (shouldAutoProjectCharts && chartIntent) {
      const projectedCharts = projectAnswerChartsToGraph(nextGraph, nodeId, {
        mode: 'viewer',
        origin: 'auto-intent',
        intentReason: chartIntent.reason,
        chartsOverride: analysisCharts as Record<string, unknown>[],
      });
      if (projectedCharts.nodeId) {
        nextGraph = {
          ...nextGraph,
          nodes: projectedCharts.nodes,
          edges: projectedCharts.edges,
        };
      }
    }
    return nextGraph;
  });

  if (committed) {
    const resolvedArtifactWsId =
      workspaceId
      ?? activeCtx.phytoryWorkspaceId
      ?? resolveArtifactWorkspaceId(projectId, nodeId, contextNodes)
      ?? null;
    syncCompletedTurnArtifactTouches({
      turn,
      toolReadReceipt,
      logText: effectiveLogText,
      workspaceId: resolvedArtifactWsId,
      sessionId,
    });
  }

  return committed;
}

export async function finalizeStructuredTurnCompletion(
  input: FinalizeStructuredTurnInput,
  deps: Pick<CanvasTurnDeps, 'store'>,
): Promise<{ committed: boolean; projectionConflict: boolean; notice: BranchAnswerNotice | null }> {
  const { execution, observed, log, liveAnswers, investigation, declarations, predictions, completionHandled, placeNodes } = input;
  const turn = observed.turn;
  if (!turn) {
    return { committed: false, projectionConflict: false, notice: null };
  }

  let projectionConflict = false;
  let notice: BranchAnswerNotice | null = null;
  const completedReceipt = (observed.status === 'completed' || observed.status === 'ended') && (observed.session || log)
    ? extractToolReadReceiptFromLog(observed.session ?? log, {
      parsed: observed.session,
      sessionId: execution.sessionId,
      turn,
      requestId: execution.requestId,
      turnNumber: turn.turn,
      endSeq: turn.endSeq,
    })
    : undefined;

  let structuredAnchorWorkspaceId: string | null = null;
  const committed = await deps.store.updateCanvasProject(execution.projectId, graph => {
    const anchorBefore = graph.nodes.find(
      item => item.id === execution.nodeId && item.data.canvasExecution?.attemptId === execution.attemptId,
    );
    if (!anchorBefore || anchorBefore.data.archived) return null;
    structuredAnchorWorkspaceId =
      anchorBefore.data.questionDraft?.workspaceId
      ?? deps.store.store.getState().phytoryWorkspaceId
      ?? resolveArtifactWorkspaceId(execution.projectId, execution.nodeId, graph.nodes)
      ?? null;

    let next = execution.task?.protocol === 'investigation.v1' && investigation
      ? attachInvestigationArtifacts(graph, execution, investigation)
      : attachCanvasAnswer(graph, execution, observed, liveAnswers, placeNodes);
    if (next === null && investigation?.artifacts.length) projectionConflict = true;
    if (execution.task?.protocol === 'investigation.v1' && next !== null) {
      next = attachCanvasAnswer(next, execution, observed, liveAnswers, placeNodes) ?? next;
    }
    const withPredictions = attachCanvasPredictions(next ?? graph, execution, predictions);
    let projected = attachCanvasViews(withPredictions, execution, declarations);

    if (completedReceipt) {
      const requestAnchor = projected.nodes.find(
        item => item.id === execution.nodeId
          && item.data.canvasExecution?.attemptId === execution.attemptId,
      );
      if (requestAnchor) {
        const answerNodeId = requestAnchor.data.answeredByNodeId;
        const matchesCompletedReceipt = (existing: typeof completedReceipt | undefined) => (
          existing?.sessionId === completedReceipt.sessionId
          && existing?.turn === completedReceipt.turn
          && JSON.stringify(existing.entries) === JSON.stringify(completedReceipt.entries)
        );
        let receiptChanged = false;
        const nextNodes = projected.nodes.map(item => {
          if (item.id === requestAnchor.id) {
            if (matchesCompletedReceipt(item.data.toolReadReceipt)) return item;
            receiptChanged = true;
            return { ...item, data: { ...item.data, toolReadReceipt: completedReceipt } };
          }
          const isProjectedAnswer = Boolean(
            answerNodeId
            && item.id === answerNodeId
            && !item.data.archived
            && item.data.canvasAnswer?.requestNodeId === requestAnchor.id
            && item.data.canvasAnswer?.requestId === execution.requestId,
          );
          if (isProjectedAnswer) {
            const needProv = Boolean(requestAnchor.data.turnProvenance && !item.data.turnProvenance);
            const needMount = Boolean(requestAnchor.data.dynamicSkillMount && !item.data.dynamicSkillMount);
            const sameReceipt = matchesCompletedReceipt(item.data.toolReadReceipt);
            if (!needProv && !needMount && sameReceipt) return item;
            receiptChanged = true;
            return {
              ...item,
              data: {
                ...item.data,
                ...(needProv ? { turnProvenance: requestAnchor.data.turnProvenance } : {}),
                ...(needMount ? { dynamicSkillMount: requestAnchor.data.dynamicSkillMount } : {}),
                toolReadReceipt: completedReceipt,
              },
            };
          }
          return item;
        });
        if (receiptChanged) {
          projected = { ...projected, nodes: nextNodes };
        }
      }
    }

    if (!completionHandled && !projectionConflict && observed.status === 'completed') {
      notice = completedBranchAnswer(projected, execution);
    }
    return projected === graph ? null : projected;
  });

  if (
    committed
    && !completionHandled
    && !projectionConflict
    && (observed.status === 'completed' || observed.status === 'ended')
  ) {
    syncCompletedTurnArtifactTouches({
      turn,
      toolReadReceipt: completedReceipt,
      logText: log,
      workspaceId: structuredAnchorWorkspaceId,
      sessionId: execution.sessionId ?? null,
    });
  }

  return { committed, projectionConflict, notice };
}
