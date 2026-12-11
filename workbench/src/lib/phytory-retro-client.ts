/**
 * Browser-side HTTP client & pure canvas helpers for `/retro` Fresh read-only retrospectives,
 * severity-sorted checkable diff proposal cards, Brake 1 dry-run verification, and domain-pack
 * diagnostic probes (Spec #33, Ticket #44, ADR-0002 / ADR-0004).
 */
import {
  PHYTORY_RETRO_API_BASE,
  retroNodeId,
  sortRetroProposalsBySeverity,
  type RetroProposalItem,
  type RetroReport,
} from '../../../packages/workbench-protocols/src/phytory-retro-contract.mjs';
import type { DomainDiagnosticProbeHook } from '../../../packages/workbench-protocols/src/workflow-hooks-contract.mjs';
import type { Brake1CheckResult } from '../../../packages/workbench-protocols/src/phytory-execution-contract.mjs';
import {
  HostApiError,
  hostRequestJson,
  type HostTransportOption,
} from './host-json-transport.ts';
import type { WorkbenchNode } from './model.ts';

export interface RetroProposalCardData {
  workspaceId: string;
  report: RetroReport;
}

export interface RetroRunResponse {
  workspaceId: string;
  retro: RetroReport;
  artifactPath: string;
  redaction: { redactedCount: number; matches: Array<{ category: string; count: number }> };
  isGitRepo: boolean;
}

export interface RetroApplyResponse {
  workspaceId: string;
  retro: RetroReport;
  applied: Array<{ id: string; targetKind: string; targetPath: string }>;
  skipped: Array<{ id: string; targetPath: string; reason: string }>;
  blocked: Array<{ id: string; targetPath: string; code: string; error: string }>;
  checksDiscovered: Array<{ id: string; name: string; kind: string; source: string }>;
}

export interface RetroBrake1VerifyResponse {
  workspaceId: string;
  passed: boolean;
  status: string;
  summary: string;
  checks: Brake1CheckResult[];
  failureLogs: string[];
  finishedAt: string;
}

export function detectDirectRetroCommand(text: string): { command: 'retro'; arg: string } | null {
  const trimmed = text.trim();
  const match = /^\/retro(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!match) return null;
  return {
    command: 'retro',
    arg: (match[1] ?? '').trim(),
  };
}

export function computeRetroSelectionSummary(
  proposals: RetroProposalItem[],
  checkedMap: Record<string, boolean>,
  secondaryConfirmedMap: Record<string, boolean>,
): {
  totalCount: number;
  checkedCount: number;
  readyToApplyCount: number;
  pendingSecondaryCount: number;
} {
  let checkedCount = 0;
  let readyToApplyCount = 0;
  let pendingSecondaryCount = 0;

  for (const prop of proposals) {
    if (prop.applied) continue;
    if (!checkedMap[prop.id]) continue;
    checkedCount += 1;
    if (prop.requiresSecondaryConfirmation && !secondaryConfirmedMap[prop.id]) {
      pendingSecondaryCount += 1;
    } else {
      readyToApplyCount += 1;
    }
  }

  return {
    totalCount: proposals.length,
    checkedCount,
    readyToApplyCount,
    pendingSecondaryCount,
  };
}

export function buildRetroApplyPayload({
  workspaceId,
  proposals,
  checkedMap,
  secondaryConfirmedMap,
  glossaryAuthMap,
}: {
  workspaceId: string;
  proposals: RetroProposalItem[];
  checkedMap: Record<string, boolean>;
  secondaryConfirmedMap: Record<string, boolean>;
  glossaryAuthMap: Record<string, boolean>;
}): {
  workspaceId: string;
  approvedIds: string[];
  secondaryConfirmedIds: string[];
  authorizeGlossaryRevisionIds: string[];
} {
  const approvedIds: string[] = [];
  const secondaryConfirmedIds: string[] = [];
  const authorizeGlossaryRevisionIds: string[] = [];

  for (const prop of proposals) {
    if (prop.applied) continue;
    if (!checkedMap[prop.id]) continue;
    approvedIds.push(prop.id);
    if (prop.requiresSecondaryConfirmation && secondaryConfirmedMap[prop.id]) {
      secondaryConfirmedIds.push(prop.id);
    }
    if (prop.targetKind === 'glossary' && glossaryAuthMap[prop.id]) {
      authorizeGlossaryRevisionIds.push(prop.id);
    }
  }

  return {
    workspaceId,
    approvedIds,
    secondaryConfirmedIds,
    authorizeGlossaryRevisionIds,
  };
}

const RETRO_ERROR_PREFIX = '复盘服务请求失败';

export async function runPhytoryRetroApi(
  input: {
    workspaceId: string;
    slug?: string;
    title?: string;
    sessionLogs?: string[];
    customProposals?: Array<Record<string, unknown>>;
  },
  options?: HostTransportOption,
): Promise<RetroRunResponse> {
  return hostRequestJson<RetroRunResponse>(`${PHYTORY_RETRO_API_BASE}/run`, {
    method: 'POST',
    json: input,
    fallbackErrorPrefix: RETRO_ERROR_PREFIX,
    transport: options?.transport,
  });
}

export async function listPhytoryRetrosApi(
  workspaceId: string,
  options?: HostTransportOption,
): Promise<{
  workspaceId: string;
  reports: RetroReport[];
  checks: Array<{ id: string; name: string; kind: string; source: string }>;
  isGitRepo: boolean;
}> {
  const qs = new URLSearchParams({ workspaceId }).toString();
  return hostRequestJson(`${PHYTORY_RETRO_API_BASE}/list?${qs}`, {
    fallbackErrorPrefix: RETRO_ERROR_PREFIX,
    transport: options?.transport,
  });
}

export async function readPhytoryRetroApi(
  workspaceId: string,
  slug: string,
  options?: HostTransportOption,
): Promise<{
  workspaceId: string;
  retro: RetroReport;
}> {
  const qs = new URLSearchParams({ workspaceId }).toString();
  return hostRequestJson(`${PHYTORY_RETRO_API_BASE}/${encodeURIComponent(slug)}?${qs}`, {
    fallbackErrorPrefix: RETRO_ERROR_PREFIX,
    transport: options?.transport,
  });
}

export async function applyPhytoryRetroApi(
  slug: string,
  payload: {
    workspaceId: string;
    approvedIds: string[];
    secondaryConfirmedIds?: string[];
    authorizeGlossaryRevisionIds?: string[];
    expectedEtag?: string;
  },
  options?: HostTransportOption,
): Promise<RetroApplyResponse> {
  return hostRequestJson<RetroApplyResponse>(`${PHYTORY_RETRO_API_BASE}/${encodeURIComponent(slug)}/apply`, {
    method: 'POST',
    json: payload,
    fallbackErrorPrefix: RETRO_ERROR_PREFIX,
    transport: options?.transport,
  });
}

export async function verifyRetroBrake1Api(
  workspaceId: string,
  options?: HostTransportOption,
): Promise<RetroBrake1VerifyResponse> {
  return hostRequestJson<RetroBrake1VerifyResponse>(`${PHYTORY_RETRO_API_BASE}/verify-brake1`, {
    method: 'POST',
    json: { workspaceId },
    fallbackErrorPrefix: RETRO_ERROR_PREFIX,
    transport: options?.transport,
  });
}

export async function fetchDiagnosticProbesApi(
  phase?: 1 | 4,
  options?: HostTransportOption,
): Promise<Array<DomainDiagnosticProbeHook & { packName?: string }>> {
  const qs = phase ? `?phase=${phase}` : '';
  try {
    const data = await hostRequestJson<{
      probes?: Array<DomainDiagnosticProbeHook & { packName?: string }>;
    }>(`/thoughtdag/api/phytory/diagnostics/probes${qs}`, {
      transport: options?.transport,
    });
    return Array.isArray(data?.probes) ? data.probes : [];
  } catch (error) {
    if (error instanceof HostApiError) return [];
    throw error;
  }
}

/**
 * Project a `/retro` diff proposal card onto the canvas (non-blocking; never enters work-item DAG).
 */
export function upsertRetroCanvasNode(
  nodes: WorkbenchNode[],
  workspaceId: string,
  rawReport: RetroReport,
): WorkbenchNode[] {
  const report: RetroReport = {
    ...rawReport,
    proposals: sortRetroProposalsBySeverity(rawReport.proposals ?? []),
  };
  const id = retroNodeId(report.slug);
  const existing = nodes.find((n) => n.id === id);
  const now = new Date().toISOString();

  if (existing) {
    return nodes.map((node) =>
      node.id === id
        ? {
            ...node,
            data: {
              ...node.data,
              summary: report.title,
              modifiedAt: now,
              retroProposal: { workspaceId, report },
            },
          }
        : node,
    );
  }

  const maxX = nodes.reduce((acc, n) => Math.max(acc, n.position.x), 0);
  const position = nodes.length === 0 ? { x: 80, y: 80 } : { x: Math.round(maxX + 460), y: 80 };

  const newNode: WorkbenchNode = {
    id,
    position,
    data: {
      kind: 'note',
      question: `/retro ${report.title}`,
      response: '',
      summary: report.title,
      topic: '阶段复盘提案',
      isCollapsed: false,
      archived: false,
      tokenCount: 0,
      branchContext: report.artifactPath,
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
      isBranch: false,
      isEvaluator: false,
      importSource: false,
      retroProposal: { workspaceId, report },
    },
  };

  return [...nodes, newNode];
}
