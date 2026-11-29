/**
 * Pure canvas state & projection helpers for the Writing Trilogy
 * (`writing-fragments`, `writing-beats`, `writing-shape`) and hard isolation from
 * `/paper-draft` academic gates (Spec #33, Ticket #49, ADR-0006).
 *
 * Strictly zero DOM dependency so all state machines stay directly testable in Node.
 */
import {
  evaluatePaperDraftAcademicGate,
  type CandidateBeat,
  type CandidateBeatRound,
  type ConceptGroundingLedger,
  type PaperDraftGateVerdict,
  type PaperDraftUpstreamSource,
  type WritingParagraph,
  type WritingTrilogySkill,
} from '../../../packages/workbench-protocols/src/phytory-writing-contract.mjs';
import { NODE_WIDTH, isFrameNode, nodeCenter } from './graph.ts';
import type { WorkbenchEdge, WorkbenchNode, WorkbenchNodeData } from './model.ts';
import { isWorkItemProjectionNode } from './phytory-projection.ts';

export interface WritingCandidateBeatCardMeta {
  parentBeatNodeId: string;
  roundId: string;
  beatId: string;
  title: string;
  summary: string;
  requiredConcepts: string[];
  introducesConcepts: string[];
  unlocksDirections: string[];
  markdownAppend: string;
  status: 'candidate' | 'selected' | 'dimmed';
}

export interface WritingTrilogyNodeMeta {
  skill: WritingTrilogySkill;
  slug: string;
  title: string;
  documentPath: string;
  fragmentsPath?: string;
  draftPath?: string;
  pathEditable?: boolean;
  etag?: string | null;
  fragmentCount?: number;
  leadingWord?: string;
  paragraphs?: WritingParagraph[];
  conceptGrounding?: ConceptGroundingLedger;
  gatheredSourceNodeIds?: string[];
  activeBeatRoundId?: string | null;
  selectedBeatHistory?: Array<{ roundId: string; beatId: string; title: string; introducesConcepts: string[] }>;
  candidateBeat?: WritingCandidateBeatCardMeta;
}

export interface GatheredThoughtFragment {
  sourceNodeId: string;
  title: string;
  text: string;
}

const PAPER_DRAFT_CMD_RE = /^\s*\/paper-draft\b/i;
const PAPER_AUDIT_PATH_RE = /research\/paper-audits\/[a-z0-9][a-z0-9._-]*\.md/i;
const NEARBY_GATHER_RADIUS_PX = 950;

export function isWritingTrilogyNode(node: WorkbenchNode | { data: WorkbenchNodeData }): boolean {
  return Boolean(node.data.writingTrilogy);
}

export function isPaperDraftCanvasNode(node: WorkbenchNode | { data: WorkbenchNodeData }): boolean {
  const data = node.data;
  if (data.draftSkill === 'paper-draft') return true;
  if (typeof data.question === 'string' && PAPER_DRAFT_CMD_RE.test(data.question)) return true;
  if (typeof data.topic === 'string' && PAPER_DRAFT_CMD_RE.test(data.topic)) return true;
  return false;
}

export function candidateBeatNodeId(parentBeatNodeId: string, roundId: string, beatId: string): string {
  return `writing-beat:${parentBeatNodeId}:${roundId}:${beatId}`;
}

/**
 * Collect nearby Thought Nodes around a `writing-fragments` anchor node for one-click pooling.
 * Includes directly wired upstream Thought Nodes plus spatially nearby ungathered Thought Nodes,
 * strictly excluding work-item projections, frames, writing nodes, and already gathered nodes.
 */
export function collectNearbyThoughtNodes(input: {
  anchorNodeId: string;
  nodes: readonly WorkbenchNode[];
  edges: readonly WorkbenchEdge[];
  maxDistancePx?: number;
}): GatheredThoughtFragment[] {
  const { anchorNodeId, nodes, edges, maxDistancePx = NEARBY_GATHER_RADIUS_PX } = input;
  const anchor = nodes.find((n) => n.id === anchorNodeId);
  if (!anchor) return [];
  const alreadyGathered = new Set(anchor.data.writingTrilogy?.gatheredSourceNodeIds ?? []);
  const anchorCenter = nodeCenter(anchor);

  const connectedUpstream = new Set(
    edges
      .filter((e) => e.target === anchorNodeId && e.data.edgeRole !== 'dependency' && !e.data.isWatch)
      .map((e) => e.source),
  );

  const candidates: Array<{ node: WorkbenchNode; priority: number; distance: number }> = [];
  for (const node of nodes) {
    if (node.id === anchorNodeId) continue;
    if (node.data.archived || node.data.sessionCopyRemoved) continue;
    if (isFrameNode(node) || isWorkItemProjectionNode(node) || isWritingTrilogyNode(node) || isPaperDraftCanvasNode(node)) continue;
    if (alreadyGathered.has(node.id)) continue;
    if (node.data.kind !== 'thought' && node.data.kind !== 'note') continue;

    const text = (node.data.response || node.data.summary || node.data.question || '').trim();
    if (!text) continue;

    const c = nodeCenter(node);
    const distance = Math.hypot(c.x - anchorCenter.x, c.y - anchorCenter.y);
    const isConnected = connectedUpstream.has(node.id);
    if (!isConnected && distance > maxDistancePx) continue;

    candidates.push({ node, priority: isConnected ? 0 : 1, distance });
  }

  candidates.sort((a, b) => (a.priority - b.priority) || (a.distance - b.distance));

  return candidates.map(({ node }) => {
    const title = (node.data.summary || node.data.topic || node.data.question || '思维碎片')
      .replace(/^#+\s*/, '')
      .split('\n')[0]
      .trim()
      .slice(0, 60);
    const text = (node.data.response || node.data.question || '').trim();
    return { sourceNodeId: node.id, title, text };
  });
}

/**
 * Create a read-only non-blocking provenance reference edge from a `writing-fragments`
 * pool to a `writing-beats` or `writing-shape` node (never a work-item dependency edge).
 */
export function createWritingPoolReferenceEdge(poolNodeId: string, targetWritingNodeId: string): WorkbenchEdge {
  return {
    id: `writing-pool-ref:${poolNodeId}->${targetWritingNodeId}`,
    source: poolNodeId,
    target: targetWritingNodeId,
    data: {
      isCrossLink: true,
      edgeRole: 'provenance',
      writingEdgeKind: 'pool-reference',
      createdAt: new Date().toISOString(),
    },
  };
}

/**
 * Create a one-way non-blocking `fan-in` provenance edge from a writing-trilogy node
 * into a `/paper-draft` node (background narrative reference only, ADR-0006).
 */
export function createWritingToPaperDraftFanInEdge(
  writingNodeId: string,
  paperDraftNodeId: string,
): WorkbenchEdge {
  return {
    id: `writing-fanin:${writingNodeId}->${paperDraftNodeId}`,
    source: writingNodeId,
    target: paperDraftNodeId,
    data: {
      isCrossLink: true,
      edgeRole: 'provenance',
      writingEdgeKind: 'paper-draft-background',
      createdAt: new Date().toISOString(),
    },
  };
}

function emptyWritingCardData(meta: WritingTrilogyNodeMeta, question: string, summary: string, collapsed = false): WorkbenchNodeData {
  return {
    kind: 'thought',
    question,
    response: '',
    summary,
    topic: `/${meta.skill}`,
    isCollapsed: collapsed,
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
    frameCarry: true,
    highlights: [],
    highlightCount: 0,
    isRoot: false,
    isBranch: true,
    isEvaluator: false,
    importSource: false,
    writingTrilogy: meta,
  };
}

/**
 * Project 2-3 concept-reachable candidate beats as temporary candidate branch cards
 * to the right of the `writing-beats` mainline node (never exploding per-paragraph nodes).
 */
export function projectCandidateBeatBranches(input: {
  beatsNode: WorkbenchNode;
  round: CandidateBeatRound;
  existingNodes: readonly WorkbenchNode[];
  existingEdges: readonly WorkbenchEdge[];
}): { nodes: WorkbenchNode[]; edges: WorkbenchEdge[]; candidateNodeIds: string[] } {
  const { beatsNode, round, existingNodes, existingEdges } = input;
  const meta = beatsNode.data.writingTrilogy;
  if (!meta) {
    return { nodes: [...existingNodes], edges: [...existingEdges], candidateNodeIds: [] };
  }

  const nextNodes = [...existingNodes];
  const nextEdges = [...existingEdges];
  const existingNodeMap = new Map(nextNodes.map((n, i) => [n.id, i]));
  const existingEdgeIds = new Set(nextEdges.map((e) => e.id));
  const candidateNodeIds: string[] = [];

  const spacingY = 230;
  const startY = Math.round(beatsNode.position.y - ((round.candidates.length - 1) * spacingY) / 2);
  const targetX = Math.round(beatsNode.position.x + NODE_WIDTH + 96);

  round.candidates.forEach((beat: CandidateBeat, idx: number) => {
    const nodeId = candidateBeatNodeId(beatsNode.id, round.roundId, beat.id);
    candidateNodeIds.push(nodeId);
    const candidateMeta: WritingTrilogyNodeMeta = {
      skill: 'writing-beats',
      slug: meta.slug,
      title: beat.title,
      documentPath: meta.documentPath,
      fragmentsPath: meta.fragmentsPath,
      etag: meta.etag,
      conceptGrounding: meta.conceptGrounding,
      candidateBeat: {
        parentBeatNodeId: beatsNode.id,
        roundId: round.roundId,
        beatId: beat.id,
        title: beat.title,
        summary: beat.summary,
        requiredConcepts: [...beat.requiredConcepts],
        introducesConcepts: [...beat.introducesConcepts],
        unlocksDirections: [...beat.unlocksDirections],
        markdownAppend: beat.markdownAppend,
        status: beat.status,
      },
    };

    const node: WorkbenchNode = {
      id: nodeId,
      position: { x: targetX, y: Math.max(40, startY + idx * spacingY) },
      width: NODE_WIDTH,
      data: emptyWritingCardData(
        candidateMeta,
        `候选节拍 ${idx + 1}：${beat.title}`,
        beat.summary,
        beat.status === 'dimmed' || beat.collapsed,
      ),
    };

    const existingIdx = existingNodeMap.get(nodeId);
    if (existingIdx !== undefined) {
      nextNodes[existingIdx] = {
        ...nextNodes[existingIdx],
        data: { ...nextNodes[existingIdx].data, ...node.data },
      };
    } else {
      existingNodeMap.set(nodeId, nextNodes.length);
      nextNodes.push(node);
    }

    const edgeId = `writing-beat-branch:${beatsNode.id}->${nodeId}`;
    if (!existingEdgeIds.has(edgeId)) {
      existingEdgeIds.add(edgeId);
      nextEdges.push({
        id: edgeId,
        source: beatsNode.id,
        target: nodeId,
        data: {
          isCrossLink: false,
          edgeRole: 'thought',
          writingEdgeKind: 'candidate-beat',
          createdAt: new Date().toISOString(),
        },
      });
    }
  });

  // Update activeBeatRoundId on mainline beats node
  const mainIdx = existingNodeMap.get(beatsNode.id);
  if (mainIdx !== undefined) {
    nextNodes[mainIdx] = {
      ...nextNodes[mainIdx],
      data: {
        ...nextNodes[mainIdx].data,
        writingTrilogy: {
          ...meta,
          activeBeatRoundId: round.roundId,
        },
      },
    };
  }

  return { nodes: nextNodes, edges: nextEdges, candidateNodeIds };
}

/**
 * Converge the canvas after a candidate beat is selected and appended to disk:
 * - Absorbs the chosen beat into the mainline `writing-beats` node (updates `etag`,
 *   `conceptGrounding`, and beat history; removes the temporary chosen branch card so
 *   the canvas does not explode into per-paragraph fragment nodes).
 * - Keeps unselected sibling candidate cards grayed (`status: 'dimmed'`) and collapsed
 *   (`isCollapsed: true`).
 */
export function applyCandidateBeatConvergence(input: {
  beatsNodeId: string;
  round: CandidateBeatRound;
  selectedBeatId: string;
  nextEtag: string | null;
  nextConceptGrounding: ConceptGroundingLedger;
  nextParagraphs?: WritingParagraph[];
  nodes: readonly WorkbenchNode[];
  edges: readonly WorkbenchEdge[];
}): { nodes: WorkbenchNode[]; edges: WorkbenchEdge[] } {
  const {
    beatsNodeId,
    round,
    selectedBeatId,
    nextEtag,
    nextConceptGrounding,
    nextParagraphs,
    nodes,
    edges,
  } = input;

  const chosenBeat = round.candidates.find((b) => b.id === selectedBeatId);
  const chosenNodeId = candidateBeatNodeId(beatsNodeId, round.roundId, selectedBeatId);
  const nextNodes: WorkbenchNode[] = [];

  for (const node of nodes) {
    // Absorb selected temp card into mainline
    if (node.id === chosenNodeId) continue;

    if (node.id === beatsNodeId && node.data.writingTrilogy) {
      const prevMeta = node.data.writingTrilogy;
      const history = Array.isArray(prevMeta.selectedBeatHistory) ? [...prevMeta.selectedBeatHistory] : [];
      if (chosenBeat && !history.some((h) => h.roundId === round.roundId && h.beatId === chosenBeat.id)) {
        history.push({
          roundId: round.roundId,
          beatId: chosenBeat.id,
          title: chosenBeat.title,
          introducesConcepts: [...chosenBeat.introducesConcepts],
        });
      }
      nextNodes.push({
        ...node,
        data: {
          ...node.data,
          writingTrilogy: {
            ...prevMeta,
            etag: nextEtag,
            conceptGrounding: nextConceptGrounding,
            ...(nextParagraphs ? { paragraphs: nextParagraphs } : {}),
            selectedBeatHistory: history,
          },
        },
      });
      continue;
    }

    const cand = node.data.writingTrilogy?.candidateBeat;
    if (cand && cand.parentBeatNodeId === beatsNodeId && cand.roundId === round.roundId) {
      nextNodes.push({
        ...node,
        data: {
          ...node.data,
          isCollapsed: true,
          writingTrilogy: {
            ...node.data.writingTrilogy!,
            etag: nextEtag,
            conceptGrounding: nextConceptGrounding,
            candidateBeat: {
              ...cand,
              status: 'dimmed',
            },
          },
        },
      });
      continue;
    }

    nextNodes.push(node);
  }

  const nextEdges = edges.filter((e) => e.source !== chosenNodeId && e.target !== chosenNodeId);
  return { nodes: nextNodes, edges: nextEdges };
}

/**
 * Inspect all upstream nodes wired into a `/paper-draft` canvas node and evaluate
 * the strict ADR-0006 academic isolation gate.
 */
export function evaluateCanvasPaperDraftIsolation(input: {
  paperDraftNodeId: string;
  nodes: readonly WorkbenchNode[];
  edges: readonly WorkbenchEdge[];
  claimSensitive?: boolean;
}): PaperDraftGateVerdict {
  const { paperDraftNodeId, nodes, edges, claimSensitive = true } = input;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const incoming = edges.filter(
    (e) => e.target === paperDraftNodeId && !e.data.isWatch && !e.data.isEvidenceLineage,
  );

  const upstreamSources: PaperDraftUpstreamSource[] = [];
  for (const edge of incoming) {
    const src = byId.get(edge.source);
    if (!src) continue;
    const wt = src.data.writingTrilogy;
    if (wt) {
      upstreamSources.push({
        sourceId: src.id,
        kind: wt.skill,
        skill: wt.skill,
        path: wt.documentPath,
        edgeRole: edge.data.edgeRole,
      });
      continue;
    }
    if (src.data.record) {
      const rec = src.data.record as unknown as { id?: string; fixture?: boolean; validation?: { status?: string } };
      upstreamSources.push({
        sourceId: src.id,
        kind: 'evidence-record',
        recordId: rec.id ?? src.id,
        fixture: rec.fixture === true,
        citable: rec.fixture !== true && rec.validation?.status !== 'failed',
        edgeRole: edge.data.edgeRole,
      });
      continue;
    }
    const auditFromPath = typeof src.data.workspacePath === 'string' && PAPER_AUDIT_PATH_RE.test(src.data.workspacePath)
      ? src.data.workspacePath
      : null;
    const auditFromArtifacts = Array.isArray(src.data.academicArtifacts)
      ? src.data.academicArtifacts.find((a) => typeof a?.workspace_path === 'string' && PAPER_AUDIT_PATH_RE.test(a.workspace_path))?.workspace_path ?? null
      : null;
    const auditFromText = [src.data.question, src.data.response].join('\n').match(PAPER_AUDIT_PATH_RE)?.[0] ?? null;
    const auditPath = auditFromPath ?? auditFromArtifacts ?? auditFromText;
    if (auditPath) {
      upstreamSources.push({
        sourceId: src.id,
        kind: 'paper-audit',
        path: auditPath,
        edgeRole: edge.data.edgeRole,
      });
      continue;
    }
    upstreamSources.push({
      sourceId: src.id,
      kind: src.data.kind,
      edgeRole: edge.data.edgeRole,
    });
  }

  return evaluatePaperDraftAcademicGate({
    claimSensitive,
    upstreamSources,
  });
}
