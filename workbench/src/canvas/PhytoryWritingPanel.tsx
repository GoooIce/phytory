import { useEffect, useMemo, useState } from 'react';
import {
  validateWritingDocumentPath,
  type CandidateBeatRound,
  type WritingParagraph,
} from '../../../packages/workbench-protocols/src/phytory-writing-contract.mjs';
import { inheritedCanvasWorkspace } from '../lib/canvas-workspace-selection.ts';
import { NODE_WIDTH } from '../lib/graph.ts';
import type { WorkbenchNode, WorkbenchNodeData } from '../lib/model.ts';
import { openPhytoryWorkspaceFile } from '../lib/phytory-work-client.ts';
import { computeLineDiff } from '../lib/phytory-writeback.ts';
import {
  applyCandidateBeatConvergence,
  collectNearbyThoughtNodes,
  createWritingToPaperDraftFanInEdge,
  evaluateCanvasPaperDraftIsolation,
  isPaperDraftCanvasNode,
  projectCandidateBeatBranches,
  type WritingTrilogyNodeMeta,
} from '../lib/phytory-writing.ts';
import {
  PhytoryWritingApiError,
  fetchWritingState,
  gatherWritingFragmentsApi,
  selectWritingBeatApi,
  updateWritingGroundingApi,
  writeWritingDocumentApi,
} from '../lib/phytory-writing-client.ts';
import { useWorkbench } from '../store.ts';

interface WritingConflictNotice {
  code: string;
  message: string;
  relativePath: string;
  diskEtag: string | null;
  diskContent: string;
  diskParagraphs: WritingParagraph[];
  pendingContent: string;
  retryKind: 'append' | 'replace_paragraph' | 'gather' | 'beat_select';
  retryPayload?: Record<string, unknown>;
}

const GATE_LABELS: Record<string, string> = {
  authoritative_evidence: '权威证据源（冻结 EvidenceRecord / paper-audits）',
  non_claims_table: '非主张边界表（Non-Claims Table）',
  internal_draft_redline_header: '内部草稿红线声明头',
  six_layer_academic_humanizer: 'MIT 六层去 AI 腔（.humanized.md）',
};

function updateNodeWritingMeta(
  nodeId: string,
  updater: (prev: WritingTrilogyNodeMeta) => WritingTrilogyNodeMeta,
): void {
  useWorkbench.setState((current) => ({
    nodes: current.nodes.map((node) => {
      if (node.id !== nodeId || !node.data.writingTrilogy) return node;
      return {
        ...node,
        data: {
          ...node.data,
          writingTrilogy: updater(node.data.writingTrilogy),
        },
      };
    }),
    dirty: true,
    revision: current.revision + 1,
  }));
}

function resolveWritingWorkspaceId(nodeId: string, data: WorkbenchNodeData): string | null {
  const wb = useWorkbench.getState();
  return wb.phytoryWorkspaceId
    ?? data.questionDraft?.workspaceId
    ?? (wb.projectId ? inheritedCanvasWorkspace(wb.projectId, [nodeId], wb.nodes) : null)
    ?? null;
}

function connectWritingNodeToPaperDraft(sourceNodeId: string): { targetId: string; created: boolean } | null {
  const state = useWorkbench.getState();
  if (state.readOnly) return null;
  const source = state.nodes.find((n) => n.id === sourceNodeId);
  if (!source) return null;

  const existingPaperDraft = state.nodes.find(
    (n) => n.id !== sourceNodeId && !n.data.archived && isPaperDraftCanvasNode(n),
  );
  if (existingPaperDraft) {
    const edge = createWritingToPaperDraftFanInEdge(sourceNodeId, existingPaperDraft.id);
    useWorkbench.setState((current) => {
      if (current.edges.some((e) => e.source === sourceNodeId && e.target === existingPaperDraft.id)) {
        return current;
      }
      return {
        edges: [...current.edges, edge],
        selectedIds: [existingPaperDraft.id],
        selectedId: existingPaperDraft.id,
        dirty: true,
        revision: current.revision + 1,
      };
    });
    return { targetId: existingPaperDraft.id, created: false };
  }

  const newId = `paper-draft-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const newNode: WorkbenchNode = {
    id: newId,
    position: {
      x: Math.round(source.position.x + NODE_WIDTH + 110),
      y: Math.round(source.position.y),
    },
    width: NODE_WIDTH,
    data: {
      kind: 'thought',
      question: '/paper-draft 基于上游背景参考与权威证据起草论文草稿',
      response: '',
      summary: '学术论文草稿（需权威证据源）',
      topic: '/paper-draft',
      isCollapsed: false,
      archived: false,
      tokenCount: 0,
      branchContext: '单向背景参考（非权威证据）',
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
      draftSkill: 'paper-draft',
    },
  };
  const edge = createWritingToPaperDraftFanInEdge(sourceNodeId, newId);
  useWorkbench.setState((current) => ({
    nodes: [...current.nodes, newNode],
    edges: [...current.edges, edge],
    selectedIds: [newId],
    selectedId: newId,
    dirty: true,
    revision: current.revision + 1,
  }));
  return { targetId: newId, created: true };
}

function ConceptGroundingBar({ meta }: { meta: WritingTrilogyNodeMeta }) {
  const prerequisites = meta.conceptGrounding?.prerequisites ?? [];
  const introduced = meta.conceptGrounding?.introduced ?? [];
  return (
    <div className="wb-writing-grounding" data-writing-concept-bar={meta.slug}>
      <div className="wb-writing-grounding-row">
        <span className="wb-writing-grounding-label">Prerequisites 前置前提</span>
        <div className="wb-writing-chip-list">
          {prerequisites.length > 0 ? (
            prerequisites.map((concept) => (
              <span key={`pre:${concept}`} className="wb-writing-chip wb-writing-chip--prereq" data-writing-prereq-chip={concept}>
                {concept}
              </span>
            ))
          ) : (
            <span className="wb-writing-muted">暂未设定</span>
          )}
        </div>
      </div>
      <div className="wb-writing-grounding-row">
        <span className="wb-writing-grounding-label">Introduced 已接地概念</span>
        <div className="wb-writing-chip-list">
          {introduced.length > 0 ? (
            introduced.map((concept) => (
              <span key={`intro:${concept}`} className="wb-writing-chip wb-writing-chip--introduced" data-writing-introduced-chip={concept}>
                {concept}
              </span>
            ))
          ) : (
            <span className="wb-writing-muted">等待首轮引入</span>
          )}
        </div>
      </div>
    </div>
  );
}

export function PhytoryWritingPanel({ nodeId, data }: { nodeId: string; data: WorkbenchNodeData }) {
  const meta = data.writingTrilogy;
  const readOnly = useWorkbench((s) => s.readOnly);
  const nodes = useWorkbench((s) => s.nodes);
  const edges = useWorkbench((s) => s.edges);
  const notify = useWorkbench((s) => s.notify);

  const [busy, setBusy] = useState(false);
  const [appendText, setAppendText] = useState('');
  const [pathDraft, setPathDraft] = useState(meta?.documentPath ?? '');
  const [pathError, setPathError] = useState<string | null>(null);
  const [editingParaIdx, setEditingParaIdx] = useState<number | null>(null);
  const [editingParaText, setEditingParaText] = useState('');
  const [conflict, setConflict] = useState<WritingConflictNotice | null>(null);
  const [showDiff, setShowDiff] = useState(true);

  useEffect(() => {
    if (meta?.documentPath) setPathDraft(meta.documentPath);
  }, [meta?.documentPath]);

  const nearbyThoughts = useMemo(() => {
    if (!meta || meta.skill !== 'writing-fragments' || meta.candidateBeat) return [];
    return collectNearbyThoughtNodes({ anchorNodeId: nodeId, nodes, edges });
  }, [meta, nodeId, nodes, edges]);

  const diffLines = useMemo(
    () => (conflict && showDiff ? computeLineDiff(conflict.diskContent, conflict.pendingContent) : []),
    [conflict, showDiff],
  );

  if (!meta) return null;

  const workspaceId = resolveWritingWorkspaceId(nodeId, data);

  const handleOpenExternal = async (relPath: string) => {
    if (!workspaceId) {
      notify('error', '请先绑定本地工作区，再打开外部 Markdown 编辑器。');
      return;
    }
    try {
      const res = await openPhytoryWorkspaceFile(workspaceId, relPath);
      notify(
        'info',
        res.opened
          ? `已在外部编辑器打开：${res.relativePath}`
          : `请在外部编辑器打开：${res.absolutePath ?? res.relativePath}`,
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    }
  };

  const handleConflictError = (
    err: unknown,
    fallbackPendingContent: string,
    retryKind: WritingConflictNotice['retryKind'],
    retryPayload?: Record<string, unknown>,
  ): boolean => {
    if (err instanceof PhytoryWritingApiError && err.status === 409) {
      const details = err.details;
      setConflict({
        code: err.code ?? 'WRITING_ETAG_CONFLICT',
        message: err.message,
        relativePath: details?.relativePath ?? meta.documentPath,
        diskEtag: details?.diskEtag ?? null,
        diskContent: typeof details?.diskContent === 'string' ? details.diskContent : '',
        diskParagraphs: Array.isArray(details?.diskParagraphs) ? details.diskParagraphs : [],
        pendingContent: fallbackPendingContent,
        retryKind,
        retryPayload,
      });
      notify('error', err.message);
      return true;
    }
    notify('error', err instanceof Error ? err.message : String(err));
    return false;
  };

  const adoptDiskLatest = () => {
    if (!conflict) return;
    const targetNodeId = meta.candidateBeat ? meta.candidateBeat.parentBeatNodeId : nodeId;
    updateNodeWritingMeta(targetNodeId, (prev) => ({
      ...prev,
      etag: conflict.diskEtag,
      paragraphs: conflict.diskParagraphs,
      ...(prev.skill === 'writing-fragments' ? { fragmentCount: conflict.diskParagraphs.length } : {}),
    }));
    if (targetNodeId !== nodeId) {
      updateNodeWritingMeta(nodeId, (prev) => ({
        ...prev,
        etag: conflict.diskEtag,
      }));
    }
    setConflict(null);
    setEditingParaIdx(null);
    notify('info', '已同步磁盘最新版本，作者在外部编辑器的手改已完整保留。');
  };

  const reappendOntoLatestDisk = async () => {
    if (!conflict || !workspaceId || readOnly) return;
    setBusy(true);
    try {
      if (conflict.retryKind === 'beat_select' && meta.candidateBeat) {
        const res = await selectWritingBeatApi({
          workspaceId,
          slug: meta.slug,
          roundId: meta.candidateBeat.roundId,
          beatId: meta.candidateBeat.beatId,
          expectedEtag: conflict.diskEtag,
        });
        const wb = useWorkbench.getState();
        const converged = applyCandidateBeatConvergence({
          beatsNodeId: meta.candidateBeat.parentBeatNodeId,
          round: res.round,
          selectedBeatId: meta.candidateBeat.beatId,
          nextEtag: res.draft.etag,
          nextConceptGrounding: res.runtimeState.conceptGrounding,
          nextParagraphs: res.draft.paragraphs,
          nodes: wb.nodes,
          edges: wb.edges,
        });
        useWorkbench.setState((cur) => ({
          nodes: converged.nodes,
          edges: converged.edges,
          selectedIds: [meta.candidateBeat!.parentBeatNodeId],
          selectedId: meta.candidateBeat!.parentBeatNodeId,
          dirty: true,
          revision: cur.revision + 1,
        }));
        setConflict(null);
        notify('success', '已保留外部手改并在文末追加选定节拍，主线已收束。');
        return;
      }

      const target = meta.skill === 'writing-fragments' ? 'fragments' : 'draft';
      const res = await writeWritingDocumentApi({
        workspaceId,
        slug: meta.slug,
        target,
        mode: 'append',
        expectedEtag: conflict.diskEtag,
        content: conflict.pendingContent,
      });
      updateNodeWritingMeta(nodeId, (prev) => ({
        ...prev,
        etag: res.document.etag,
        paragraphs: res.document.paragraphs,
        ...(target === 'fragments'
          ? { fragmentCount: res.document.fragmentCount, leadingWord: res.runtimeState.leadingWord || res.document.leadingWord }
          : {}),
      }));
      setAppendText('');
      setConflict(null);
      notify('success', '已保留外部手改并基于最新磁盘追加完成。');
    } catch (err) {
      handleConflictError(err, conflict.pendingContent, conflict.retryKind, conflict.retryPayload);
    } finally {
      setBusy(false);
    }
  };

  // ── 1. Temporary Candidate Beat Branch Card ──────────────────────────────
  if (meta.candidateBeat) {
    const cand = meta.candidateBeat;
    const isDimmed = cand.status === 'dimmed';

    const handleSelectBeat = async () => {
      if (readOnly || busy || isDimmed) return;
      if (!workspaceId) {
        notify('error', '未绑定本地工作区，无法落盘节拍。');
        return;
      }
      setBusy(true);
      try {
        const parentNode = useWorkbench.getState().nodes.find((n) => n.id === cand.parentBeatNodeId);
        const expectedEtag = parentNode?.data.writingTrilogy?.etag ?? meta.etag ?? null;
        const res = await selectWritingBeatApi({
          workspaceId,
          slug: meta.slug,
          roundId: cand.roundId,
          beatId: cand.beatId,
          expectedEtag,
        });
        const wb = useWorkbench.getState();
        const converged = applyCandidateBeatConvergence({
          beatsNodeId: cand.parentBeatNodeId,
          round: res.round,
          selectedBeatId: cand.beatId,
          nextEtag: res.draft.etag,
          nextConceptGrounding: res.runtimeState.conceptGrounding,
          nextParagraphs: res.draft.paragraphs,
          nodes: wb.nodes,
          edges: wb.edges,
        });
        useWorkbench.setState((cur) => ({
          nodes: converged.nodes,
          edges: converged.edges,
          selectedIds: [cand.parentBeatNodeId],
          selectedId: cand.parentBeatNodeId,
          dirty: true,
          revision: cur.revision + 1,
        }));
        notify('success', `已选定节拍「${cand.title}」并追加落盘，其余分支已灰化折叠。`);
      } catch (err) {
        handleConflictError(err, cand.markdownAppend, 'beat_select');
      } finally {
        setBusy(false);
      }
    };

    return (
      <section
        className={`wb-writing-panel wb-writing-panel--candidate nodrag nopan${isDimmed ? ' is-beat-dimmed' : ''}`}
        data-writing-candidate-card={cand.beatId}
        data-writing-candidate-status={cand.status}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="wb-writing-header">
          <span className="wb-writing-badge wb-writing-badge--beat">
            {isDimmed ? '未选分支 · 已灰化保留' : '候选节拍分支'}
          </span>
          <span className="wb-writing-path">{meta.documentPath}</span>
        </div>

        <p className="wb-writing-beat-summary">{cand.summary}</p>

        <div className="wb-writing-beat-tags">
          {cand.introducesConcepts.map((c) => (
            <span key={`new:${c}`} className="wb-writing-chip wb-writing-chip--introduced" data-beat-introduces={c}>
              + 新接地：{c}
            </span>
          ))}
          {cand.unlocksDirections.map((d) => (
            <span key={`dir:${d}`} className="wb-writing-chip wb-writing-chip--unlock" data-beat-unlocks={d}>
              解锁方向：{d}
            </span>
          ))}
        </div>

        <p className="wb-writing-beat-preview">{cand.markdownAppend}</p>

        {!isDimmed ? (
          <div className="wb-writing-actions">
            <button
              type="button"
              className="wb-btn wb-btn--primary"
              data-writing-select-beat={cand.beatId}
              disabled={readOnly || busy}
              onClick={() => void handleSelectBeat()}
            >
              {busy ? '正在校验 etag 并落盘…' : '选定并追加落盘'}
            </button>
          </div>
        ) : null}

        {conflict ? (
          <div className="wb-writing-conflict" data-writing-conflict-banner="">
            <div className="wb-writing-conflict-title">检测到外部编辑器手改冲突（已中止覆盖）</div>
            <p className="wb-writing-conflict-desc">{conflict.message}</p>
            <div className="wb-writing-conflict-actions">
              <button
                type="button"
                className="wb-btn wb-btn--secondary"
                data-writing-conflict-adopt-disk=""
                onClick={adoptDiskLatest}
              >
                采用磁盘最新（保留手改）
              </button>
              <button
                type="button"
                className="wb-btn wb-btn--primary"
                data-writing-conflict-reappend=""
                disabled={busy}
                onClick={() => void reappendOntoLatestDisk()}
              >
                基于最新磁盘追加本节拍
              </button>
            </div>
          </div>
        ) : null}
      </section>
    );
  }

  // ── 2. Shared handlers for Mainline Writing Cards ────────────────────────
  const handleSaveCustomPath = async () => {
    setPathError(null);
    const check = validateWritingDocumentPath(pathDraft);
    if (!check.ok) {
      setPathError(check.error);
      notify('error', check.error);
      return;
    }
    if (!workspaceId) {
      updateNodeWritingMeta(nodeId, (prev) => ({
        ...prev,
        documentPath: check.normalizedPath,
        ...(prev.skill === 'writing-fragments' ? { fragmentsPath: check.normalizedPath } : { draftPath: check.normalizedPath }),
      }));
      return;
    }
    setBusy(true);
    try {
      const res = await updateWritingGroundingApi({
        workspaceId,
        slug: meta.slug,
        ...(meta.skill === 'writing-fragments'
          ? { fragmentsPath: check.normalizedPath }
          : { draftPath: check.normalizedPath }),
      });
      const doc = meta.skill === 'writing-fragments' ? res.fragments : res.draft;
      updateNodeWritingMeta(nodeId, (prev) => ({
        ...prev,
        documentPath: doc.relativePath,
        fragmentsPath: res.runtimeState.fragmentsPath,
        draftPath: res.runtimeState.draftPath,
        etag: doc.etag,
        paragraphs: doc.paragraphs,
        ...(prev.skill === 'writing-fragments'
          ? { fragmentCount: doc.fragmentCount, leadingWord: res.runtimeState.leadingWord || doc.leadingWord }
          : {}),
      }));
      notify('success', `输出路径已更新为：${doc.relativePath}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setPathError(msg);
      notify('error', msg);
    } finally {
      setBusy(false);
    }
  };

  const handleGatherNearby = async () => {
    if (readOnly || busy) return;
    if (nearbyThoughts.length === 0) {
      notify('info', '周边暂时没有尚未收集的思维节点。');
      return;
    }
    if (!workspaceId) {
      notify('error', '请先绑定本地工作区，再将周边思维节点落盘到素材池。');
      return;
    }
    setBusy(true);
    try {
      const res = await gatherWritingFragmentsApi({
        workspaceId,
        slug: meta.slug,
        expectedEtag: meta.etag ?? null,
        fragments: nearbyThoughts,
      });
      updateNodeWritingMeta(nodeId, (prev) => ({
        ...prev,
        etag: res.fragments.etag,
        fragmentCount: res.fragments.fragmentCount,
        leadingWord: res.runtimeState.leadingWord || res.fragments.leadingWord,
        paragraphs: res.fragments.paragraphs,
        gatheredSourceNodeIds: res.runtimeState.gatheredSourceNodeIds,
        pathEditable: false,
      }));
      notify('success', `已收集 ${nearbyThoughts.length} 个周边思维节点进入素材池。`);
    } catch (err) {
      handleConflictError(
        err,
        nearbyThoughts.map((t) => `${t.title}：${t.text}`).join('\n\n'),
        'gather',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleAppend = async () => {
    const trimmed = appendText.trim();
    if (!trimmed || readOnly || busy) return;
    if (!workspaceId) {
      notify('error', '未绑定本地工作区，无法写入磁盘。');
      return;
    }
    setBusy(true);
    try {
      const target = meta.skill === 'writing-fragments' ? 'fragments' : 'draft';
      const res = await writeWritingDocumentApi({
        workspaceId,
        slug: meta.slug,
        target,
        mode: 'append',
        expectedEtag: meta.etag ?? null,
        content: trimmed,
      });
      updateNodeWritingMeta(nodeId, (prev) => ({
        ...prev,
        etag: res.document.etag,
        paragraphs: res.document.paragraphs,
        pathEditable: false,
        ...(target === 'fragments'
          ? { fragmentCount: res.document.fragmentCount, leadingWord: res.runtimeState.leadingWord || res.document.leadingWord }
          : {}),
      }));
      setAppendText('');
      setConflict(null);
      notify('success', `已追加写入纯净 Markdown：${res.document.relativePath}`);
    } catch (err) {
      handleConflictError(err, trimmed, 'append');
    } finally {
      setBusy(false);
    }
  };

  const handleReplaceParagraph = async (para: WritingParagraph) => {
    const trimmed = editingParaText.trim();
    if (!trimmed || readOnly || busy || !workspaceId) return;
    setBusy(true);
    try {
      const target = meta.skill === 'writing-fragments' ? 'fragments' : 'draft';
      const res = await writeWritingDocumentApi({
        workspaceId,
        slug: meta.slug,
        target,
        mode: 'replace_paragraph',
        expectedEtag: meta.etag ?? null,
        paragraphIndex: para.index,
        expectedParagraphText: para.text,
        content: trimmed,
      });
      updateNodeWritingMeta(nodeId, (prev) => ({
        ...prev,
        etag: res.document.etag,
        paragraphs: res.document.paragraphs,
      }));
      setEditingParaIdx(null);
      setConflict(null);
      notify('success', `已原地替换第 ${para.index + 1} 段，其余段落保持不变。`);
    } catch (err) {
      handleConflictError(err, trimmed, 'replace_paragraph', { paragraphIndex: para.index });
    } finally {
      setBusy(false);
    }
  };

  const handleProjectActiveBeats = async () => {
    if (!workspaceId || readOnly || busy) return;
    setBusy(true);
    try {
      const stateRes = await fetchWritingState(workspaceId, meta.slug);
      const rounds: CandidateBeatRound[] = stateRes.runtimeState.beatRounds ?? [];
      const activeRound = rounds.find((r) => r.roundId === stateRes.runtimeState.activeBeatRoundId)
        ?? rounds[rounds.length - 1];
      if (!activeRound || activeRound.candidates.length === 0) {
        notify('info', '当前暂无待投影的候选节拍，请先由 /writing-beats 生成本轮候选分支。');
        return;
      }
      const wb = useWorkbench.getState();
      const beatsNode = wb.nodes.find((n) => n.id === nodeId);
      if (!beatsNode) return;
      const syncedBeatsNode: WorkbenchNode = {
        ...beatsNode,
        data: {
          ...beatsNode.data,
          writingTrilogy: {
            ...meta,
            etag: stateRes.draft.etag,
            paragraphs: stateRes.draft.paragraphs,
            conceptGrounding: stateRes.runtimeState.conceptGrounding,
          },
        },
      };
      const projected = projectCandidateBeatBranches({
        beatsNode: syncedBeatsNode,
        round: activeRound,
        existingNodes: wb.nodes.map((n) => (n.id === nodeId ? syncedBeatsNode : n)),
        existingEdges: wb.edges,
      });
      useWorkbench.setState((cur) => ({
        nodes: projected.nodes,
        edges: projected.edges,
        dirty: true,
        revision: cur.revision + 1,
      }));
      notify('success', `已在画布投影 ${activeRound.candidates.length} 个概念可达候选节拍分支卡。`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleFanInToPaperDraft = () => {
    const res = connectWritingNodeToPaperDraft(nodeId);
    if (!res) return;
    notify(
      'info',
      res.created
        ? '已新建 /paper-draft 节点并建立单向背景参考边（不会绕过权威证据与学术门禁）。'
        : '已将本文稿作为单向背景参考连入 /paper-draft（不替代权威证据源）。',
    );
  };

  const paragraphs = meta.paragraphs ?? [];
  const fragmentCount = meta.fragmentCount ?? paragraphs.length;
  const leadingWord = meta.leadingWord ?? '';

  return (
    <section
      className="wb-writing-panel nodrag nopan"
      data-writing-panel={meta.skill}
      data-writing-slug={meta.slug}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wb-writing-header">
        <span className="wb-writing-badge">
          {meta.skill === 'writing-fragments'
            ? '素材池 · 纯净 Markdown'
            : meta.skill === 'writing-beats'
              ? '节拍主线 · 纯净 Markdown'
              : '长文成稿 · 纯净 Markdown'}
        </span>
        {meta.skill === 'writing-fragments' ? (
          <div className="wb-writing-metrics">
            <span className="wb-writing-metric-pill" data-writing-fragment-count={fragmentCount}>
              碎片 {fragmentCount} 条
            </span>
            <span className="wb-writing-metric-pill wb-writing-metric-pill--lead" data-writing-leading-word={leadingWord}>
              leading word：{leadingWord || '待提取'}
            </span>
          </div>
        ) : (
          <span className="wb-writing-non-dag-tag" data-writing-non-dag="true">
            不进阻塞 DAG
          </span>
        )}
      </div>

      {/* Path display & first-round customization */}
      <div className="wb-writing-path-row">
        {meta.pathEditable !== false ? (
          <div className="wb-writing-path-editor">
            <input
              type="text"
              className="wb-writing-input"
              data-writing-path-input=""
              value={pathDraft}
              placeholder="docs/writing/<slug>/fragments.md"
              onChange={(e) => {
                setPathDraft(e.target.value);
                setPathError(null);
              }}
            />
            <button
              type="button"
              className="wb-btn wb-btn--secondary"
              data-writing-path-save=""
              disabled={readOnly || busy}
              onClick={() => void handleSaveCustomPath()}
            >
              应用路径
            </button>
          </div>
        ) : (
          <div className="wb-writing-path-static">
            <code data-writing-doc-path="">{meta.documentPath}</code>
          </div>
        )}
        {pathError ? (
          <div className="wb-writing-error" data-writing-path-error="">
            {pathError}
          </div>
        ) : null}
        {meta.skill !== 'writing-fragments' && meta.fragmentsPath ? (
          <div className="wb-writing-pool-ref" data-writing-pool-ref={meta.fragmentsPath}>
            只读引用素材池：<code>{meta.fragmentsPath}</code>
          </div>
        ) : null}
      </div>

      {/* Concept Grounding inline light bar for writing-beats & writing-shape */}
      {meta.skill === 'writing-beats' || meta.skill === 'writing-shape' ? (
        <ConceptGroundingBar meta={meta} />
      ) : null}

      {/* writing-fragments: one-click gather nearby Thought Nodes */}
      {meta.skill === 'writing-fragments' ? (
        <div className="wb-writing-actions">
          <button
            type="button"
            className="wb-btn wb-btn--primary"
            data-writing-gather-nearby=""
            disabled={readOnly || busy}
            onClick={() => void handleGatherNearby()}
          >
            {busy ? '正在收集入池…' : `一键收集周边思维节点（${nearbyThoughts.length}）`}
          </button>
        </div>
      ) : null}

      {/* writing-beats: project candidate beat branches + show converged mainline beats */}
      {meta.skill === 'writing-beats' ? (
        <div className="wb-writing-beats-block">
          {Array.isArray(meta.selectedBeatHistory) && meta.selectedBeatHistory.length > 0 ? (
            <div className="wb-writing-beat-history" data-writing-beat-history="">
              <span className="wb-writing-grounding-label">已收束主线节拍</span>
              <ul>
                {meta.selectedBeatHistory.map((item) => (
                  <li key={`${item.roundId}:${item.beatId}`}>
                    <span>{item.title}</span>
                    {item.introducesConcepts.length > 0 ? (
                      <em>（+{item.introducesConcepts.join('、')}）</em>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="wb-writing-actions">
            <button
              type="button"
              className="wb-btn wb-btn--primary"
              data-writing-propose-beats=""
              disabled={readOnly || busy}
              onClick={() => void handleProjectActiveBeats()}
            >
              {busy ? '正在同步候选节拍…' : '投影本轮候选节拍（2–3）'}
            </button>
          </div>
        </div>
      ) : null}

      {/* writing-shape: targeted paragraph replacement list */}
      {meta.skill === 'writing-shape' && paragraphs.length > 0 ? (
        <div className="wb-writing-paragraphs" data-writing-paragraph-list="">
          <span className="wb-writing-grounding-label">段落级原地润色（保留其他段落手改）</span>
          {paragraphs.map((para) => (
            <div key={para.index} className="wb-writing-para-item" data-writing-paragraph-item={para.index}>
              {editingParaIdx === para.index ? (
                <div className="wb-writing-para-editor">
                  <textarea
                    className="wb-writing-textarea"
                    data-writing-replace-textarea={para.index}
                    rows={3}
                    value={editingParaText}
                    onChange={(e) => setEditingParaText(e.target.value)}
                  />
                  <div className="wb-writing-actions">
                    <button
                      type="button"
                      className="wb-btn wb-btn--primary"
                      data-writing-replace-confirm={para.index}
                      disabled={busy}
                      onClick={() => void handleReplaceParagraph(para)}
                    >
                      校验 etag 并原地替换
                    </button>
                    <button
                      type="button"
                      className="wb-btn wb-btn--secondary"
                      onClick={() => setEditingParaIdx(null)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <div className="wb-writing-para-row">
                  <p className="wb-writing-para-text">{para.text}</p>
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-writing-replace-para={para.index}
                    disabled={readOnly || busy}
                    onClick={() => {
                      setEditingParaIdx(para.index);
                      setEditingParaText(para.text);
                    }}
                  >
                    原地替换
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      ) : null}

      {/* Clean append input for writing-fragments & writing-shape */}
      {meta.skill !== 'writing-beats' ? (
        <div className="wb-writing-append-box">
          <textarea
            className="wb-writing-textarea"
            data-writing-append-input=""
            rows={2}
            placeholder={
              meta.skill === 'writing-fragments'
                ? '记下一段零散想法，追加进纯净 Markdown 素材池…'
                : '输入要追加的新段落（仅追加，绝不覆盖外部手改）…'
            }
            value={appendText}
            onChange={(e) => setAppendText(e.target.value)}
          />
          <div className="wb-writing-actions">
            <button
              type="button"
              className="wb-btn wb-btn--secondary"
              data-writing-append-submit=""
              disabled={readOnly || busy || !appendText.trim()}
              onClick={() => void handleAppend()}
            >
              {meta.skill === 'writing-fragments' ? '追加碎片' : '追加段落'}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              data-writing-open-external=""
              onClick={() => void handleOpenExternal(meta.documentPath)}
            >
              外部编辑
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              data-writing-fanin-paper-draft=""
              disabled={readOnly}
              onClick={handleFanInToPaperDraft}
            >
              单向参考喂给 /paper-draft
            </button>
          </div>
        </div>
      ) : (
        <div className="wb-writing-actions">
          <button
            type="button"
            className="wb-toolbar-btn"
            data-writing-open-external=""
            onClick={() => void handleOpenExternal(meta.documentPath)}
          >
            外部编辑
          </button>
          <button
            type="button"
            className="wb-toolbar-btn"
            data-writing-fanin-paper-draft=""
            disabled={readOnly}
            onClick={handleFanInToPaperDraft}
          >
            单向参考喂给 /paper-draft
          </button>
        </div>
      )}

      {/* Non-silent etag conflict alert preserving external manual edits */}
      {conflict ? (
        <div className="wb-writing-conflict" data-writing-conflict-banner="" role="alert">
          <div className="wb-writing-conflict-title">
            外部编辑器手改冲突 · 已中止覆盖
          </div>
          <p className="wb-writing-conflict-desc">{conflict.message}</p>
          <div className="wb-writing-conflict-actions">
            <button
              type="button"
              className="wb-btn wb-btn--primary"
              data-writing-conflict-adopt-disk=""
              onClick={adoptDiskLatest}
            >
              采用磁盘最新（保留手改）
            </button>
            {conflict.retryKind !== 'replace_paragraph' ? (
              <button
                type="button"
                className="wb-btn wb-btn--secondary"
                data-writing-conflict-reappend=""
                disabled={busy}
                onClick={() => void reappendOntoLatestDisk()}
              >
                基于最新磁盘追加
              </button>
            ) : null}
            <button
              type="button"
              className="wb-toolbar-btn"
              onClick={() => setShowDiff((v) => !v)}
            >
              {showDiff ? '收起差异' : '查看差异'}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              data-writing-conflict-open-external=""
              onClick={() => void handleOpenExternal(conflict.relativePath)}
            >
              外部打开
            </button>
          </div>
          {showDiff && diffLines.length > 0 ? (
            <pre className="wb-writing-diff" data-writing-conflict-diff="">
              {diffLines.slice(0, 24).map((line, i) => (
                <div key={i} className={`wb-writing-diff-line wb-writing-diff-line--${line.kind}`}>
                  {line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  '}
                  {line.text}
                </div>
              ))}
            </pre>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/**
 * Rendered on `/paper-draft` nodes whenever writing-trilogy artifacts are connected
 * via one-way `fan-in` provenance edges (ADR-0006). Makes the hard isolation boundary
 * unmistakable: writing-trilogy outputs are background narrative reference only and
 * never bypass authoritative evidence, Non-Claims Table, redline header, or 6-layer humanizer.
 */
export function PaperDraftIsolationGateBanner({ nodeId, data }: { nodeId: string; data: WorkbenchNodeData }) {
  const nodes = useWorkbench((s) => s.nodes);
  const edges = useWorkbench((s) => s.edges);

  const isPaperDraft = isPaperDraftCanvasNode({ data });
  const verdict = useMemo(
    () => (isPaperDraft
      ? evaluateCanvasPaperDraftIsolation({ paperDraftNodeId: nodeId, nodes, edges, claimSensitive: true })
      : null),
    [isPaperDraft, nodeId, nodes, edges],
  );

  if (!verdict || verdict.writingBackgroundSources.length === 0) return null;

  return (
    <section
      className={`wb-paper-gate-banner nodrag nopan${verdict.allowed ? ' is-allowed' : ' is-blocked'}`}
      data-paper-draft-isolation-gate={verdict.allowed ? 'allowed' : 'blocked'}
      data-paper-draft-gate-code={verdict.code}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="wb-paper-gate-header">
        <span className="wb-paper-gate-title">
          {verdict.allowed
            ? '/paper-draft 学术门禁：权威证据已就绪（写作素材仅作背景参考）'
            : '/paper-draft 学术门禁已拦截（缺少权威证据源）'}
        </span>
      </div>
      <p className="wb-paper-gate-reason" data-paper-draft-gate-reason="">
        {verdict.reason}
      </p>
      <div className="wb-paper-gate-sources">
        {verdict.writingBackgroundSources.map((src) => (
          <span key={src.sourceId} className="wb-writing-chip wb-writing-chip--background" data-paper-draft-bg-ref={src.sourceId}>
            单向背景参考（非证据）：{src.kind}{src.path ? ` · ${src.path}` : ''}
          </span>
        ))}
      </div>
      <ul className="wb-paper-gate-checklist" data-paper-draft-enforced-gates="">
        {verdict.enforcedGates.map((gateKey) => (
          <li key={gateKey} data-paper-draft-gate-item={gateKey}>
            {GATE_LABELS[gateKey] ?? gateKey}
          </li>
        ))}
      </ul>
    </section>
  );
}
