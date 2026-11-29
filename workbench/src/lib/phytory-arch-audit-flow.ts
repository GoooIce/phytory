/**
 * Pure frontend state & flow helpers for `/improve-codebase-architecture`,
 * `/codebase-design` inline deepening discussion, and `/setup-ts-deep-modules`
 * (Spec #33, Ticket #45).
 */
import type { ArchAuditReport } from '../../../packages/workbench-protocols/src/phytory-arch-audit-contract.mjs';
import type { AuditSelectCandidateMessage } from '../../../packages/workbench-protocols/src/phytory-offline-sandbox-contract.mjs';
import type { WorkbenchEdge, WorkbenchNode } from './model.ts';

export interface ArchAuditNodeState {
  report: ArchAuditReport;
  assembledHtml: string;
  bridgeNonce: string;
  workspaceSignals: string[];
  tsDeepModulesAvailable: boolean;
  selectedCandidateId: string | null;
  selectedOption: 'optionA' | 'optionB';
  discussionOpen: boolean;
  discussionNotes: string;
  promotedWorkItemIds: string[];
  rejectedCandidateIds: string[];
}

export interface PinnedOfflineSandboxData {
  mode: 'audit' | 'teach';
  title: string;
  reportId: string;
  relativePath: string;
  assembledHtml: string;
  bridgeNonce: string;
  sourceNodeId?: string;
}

const ARCH_AUDIT_SLASH_RE = /^\s*\/improve-codebase-architecture\b/i;
const SETUP_TS_SLASH_RE = /^\s*\/setup-ts-deep-modules\b/i;

export function detectArchAuditSlashIntent(text: string | null | undefined): 'audit' | 'setup-ts' | null {
  if (typeof text !== 'string' || !text.trim()) return null;
  if (ARCH_AUDIT_SLASH_RE.test(text)) return 'audit';
  if (SETUP_TS_SLASH_RE.test(text)) return 'setup-ts';
  return null;
}

export function shouldShowArchAuditPanel(nodeData: {
  question?: string;
  topic?: string;
  draftSkill?: string;
  archAudit?: ArchAuditNodeState | null;
  questionDraft?: { question?: string; branchDraftText?: string } | null;
}): boolean {
  if (nodeData.archAudit) return true;
  if (
    nodeData.draftSkill === 'improve-codebase-architecture'
    || nodeData.draftSkill === 'setup-ts-deep-modules'
  ) {
    return true;
  }
  if (detectArchAuditSlashIntent(nodeData.question) !== null) return true;
  if (detectArchAuditSlashIntent(nodeData.topic) !== null) return true;
  if (detectArchAuditSlashIntent(nodeData.questionDraft?.question) !== null) return true;
  if (detectArchAuditSlashIntent(nodeData.questionDraft?.branchDraftText) !== null) return true;
  return false;
}

/**
 * Build a clean non-draft node data patch that routes `/improve-codebase-architecture`
 * or `/setup-ts-deep-modules` directly into `<ArchAuditPanel>`.
 */
export function buildArchAuditNodeDataPatch(input: {
  text: string;
  intent: 'audit' | 'setup-ts';
  summary?: string;
}) {
  const isSetupTs = input.intent === 'setup-ts';
  const topic = isSetupTs ? '/setup-ts-deep-modules' : '/improve-codebase-architecture';
  const draftSkill = isSetupTs ? 'setup-ts-deep-modules' : 'improve-codebase-architecture';
  const trimmed = input.text.trim();
  const detail = trimmed.replace(/^\/(?:improve-codebase-architecture|setup-ts-deep-modules)\b\s*/i, '').trim();
  const summary = input.summary?.trim()
    || (detail
      ? `${isSetupTs ? 'TS 深模块约束' : '架构深化审计'}：${detail.slice(0, 48)}`
      : (isSetupTs ? 'TS 深模块边界约束（/setup-ts-deep-modules）' : '架构深化只读审计（/improve-codebase-architecture）'));

  return {
    question: trimmed || topic,
    topic,
    draftSkill,
    summary,
    questionDraft: undefined,
    dshTurnState: undefined,
  };
}

export function createInitialArchAuditNodeState(
  report: ArchAuditReport,
  meta: {
    assembledHtml: string;
    bridgeNonce: string;
    workspaceSignals?: string[];
  },
): ArchAuditNodeState {
  const workspaceSignals = Array.isArray(meta.workspaceSignals) ? [...meta.workspaceSignals] : [];
  return {
    report,
    assembledHtml: meta.assembledHtml,
    bridgeNonce: meta.bridgeNonce,
    workspaceSignals,
    tsDeepModulesAvailable: workspaceSignals.includes('typescript'),
    selectedCandidateId: null,
    selectedOption: 'optionA',
    discussionOpen: false,
    discussionNotes: '',
    promotedWorkItemIds: [],
    rejectedCandidateIds: [],
  };
}

export function applySelectedAuditCandidate(
  state: ArchAuditNodeState,
  message: AuditSelectCandidateMessage,
): ArchAuditNodeState {
  const matched = state.report.candidates.find((c) => c.id === message.candidateId);
  const nextReport = matched
    ? state.report
    : {
        ...state.report,
        candidates: [
          ...state.report.candidates,
          {
            id: message.candidateId,
            title: message.title,
            severity: message.severity,
            domain: message.domain,
            summary: message.summary ?? message.title,
            files: message.files,
            vocabularyTags: message.vocabularyTags,
            currentProblem: message.summary ?? message.title,
            deepeningProposal: '收敛浅层透传边界并建立明确验证接缝。',
            dualOptions: {
              optionA: {
                label: '方案 A：合并为单一深模块并建立验证接缝',
                interfaceSummary: '收敛为窄公共接口并隐藏内部细节。',
                seamImpact: '在模块边界建立黑盒行为测试。',
                tradeoff: '改动面略宽，长期局部性更高。',
              },
              optionB: {
                label: '方案 B：保留现有结构，先补只读适配器与门禁',
                interfaceSummary: '通过薄适配器稳定调用边界。',
                seamImpact: '按分期迁移节奏降低风险。',
                tradeoff: '短期存在过渡层。',
              },
            },
          },
        ],
      };

  return {
    ...state,
    report: nextReport,
    selectedCandidateId: message.candidateId,
    selectedOption: 'optionA',
    discussionOpen: true,
  };
}

/**
 * Read-only snapshot of current canvas nodes & edges for the optional Canvas Topology Lens.
 * Never mutates node coordinates or canvas layout.
 */
export function buildCanvasTopologySnapshot(
  nodes: readonly WorkbenchNode[],
  edges: readonly WorkbenchEdge[],
): {
  nodes: Array<{ id: string; kind: string; title: string }>;
  edges: Array<{ source: string; target: string; role?: string }>;
} {
  return {
    nodes: nodes.map((n) => ({
      id: n.id,
      kind: n.data.workItemId ? 'work-item' : n.data.kind,
      title: String(n.data.question || n.data.summary || n.data.topic || n.id).slice(0, 80),
    })),
    edges: edges.map((e) => ({
      source: e.source,
      target: e.target,
      ...(e.data.edgeRole ? { role: e.data.edgeRole } : {}),
    })),
  };
}
