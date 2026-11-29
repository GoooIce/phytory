/**
 * Typed browser HTTP client and pure UI helper builders for the six-phase Diagnostic Loop
 * (`/thoughtdag/api/phytory/diagnostics*`).
 *
 * Strictly communicates only with `/thoughtdag/api/phytory/diagnostics*` (isolated from
 * append-only human & hypothesis ledgers per ADR-0002).
 */
import {
  PHYTORY_WORK_API_BASE,
  type PhytoryWorkspaceSnapshot,
  type WorkItemRecord,
} from '../../../packages/workbench-protocols/src/phytory-work-contract.mjs';
import type {
  DiagnosticHypothesisStatus,
  DiagnosticPhaseNumber,
  DiagnosticProbeVerdict,
  DiagnosticReproKind,
} from '../../../packages/workbench-protocols/src/phytory-diagnostics-contract.mjs';
import {
  redactSensitiveText,
  type RedactionMatch,
} from '../../../packages/workbench-protocols/src/redaction.mjs';
import { PhytoryApiError } from './phytory-work-client.ts';

export interface DiagnosticRedactionSummary {
  redactedCount: number;
  matches: RedactionMatch[];
}

export interface DiagnosticMutationResponse {
  item: WorkItemRecord;
  snapshot: PhytoryWorkspaceSnapshot;
  redaction: DiagnosticRedactionSummary;
}

export interface CreateDiagnosticLoopInput {
  title: string;
  slug?: string;
  symptom?: string;
  body?: string;
  sourceTriageId?: string;
}

export type DiagnosticActionInput =
  | {
      action: 'record-red-repro';
      kind: DiagnosticReproKind;
      command: string;
      exitCode: number;
      output: string;
      advanceToPhase2?: boolean;
      expectedEtag?: string;
    }
  | {
      action: 'advance-phase';
      targetPhase: DiagnosticPhaseNumber;
      expectedEtag?: string;
    }
  | {
      action: 'update-minimization';
      command: string;
      inputSummary: string;
      notes: string;
      expectedEtag?: string;
    }
  | {
      action: 'set-hypotheses';
      hypotheses: Array<{
        id?: string;
        statement: string;
        falsificationTest?: string;
        status?: DiagnosticHypothesisStatus;
        excluded?: boolean;
      }>;
      expectedEtag?: string;
    }
  | {
      action: 'reorder-hypotheses';
      orderedIds?: string[];
      fromIndex?: number;
      toIndex?: number;
      expectedEtag?: string;
    }
  | {
      action: 'toggle-hypothesis-excluded';
      hypothesisId: string;
      excluded?: boolean;
      expectedEtag?: string;
    }
  | {
      action: 'record-probe';
      tag: string;
      hypothesisId?: string | null;
      variable: string;
      observation: string;
      verdict: DiagnosticProbeVerdict;
      expectedEtag?: string;
    }
  | {
      action: 'record-regression';
      command: string;
      exitCode: number;
      output: string;
      summary: string;
      expectedEtag?: string;
    }
  | {
      action: 'record-missing-seam';
      summary: string;
      targetPath?: string;
      expectedEtag?: string;
    }
  | {
      action: 'toggle-cleanup-item';
      itemId: string;
      checked?: boolean;
      expectedEtag?: string;
    }
  | {
      action: 'complete-loop';
      expectedEtag?: string;
    };

async function requestDiagnosticJson<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(`${PHYTORY_WORK_API_BASE}${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok) {
    const message = typeof payload?.error === 'string' ? payload.error : `请求失败（HTTP ${response.status}）`;
    const code = typeof payload?.code === 'string' ? payload.code : undefined;
    throw new PhytoryApiError(response.status, message, code, payload ?? undefined);
  }
  return payload as T;
}

export async function createPhytoryDiagnosticLoop(
  workspaceId: string,
  input: CreateDiagnosticLoopInput,
): Promise<DiagnosticMutationResponse> {
  return requestDiagnosticJson<DiagnosticMutationResponse>('/diagnostics', {
    workspaceId,
    ...input,
  });
}

export async function performPhytoryDiagnosticAction(
  workspaceId: string,
  workItemId: string,
  action: DiagnosticActionInput,
): Promise<DiagnosticMutationResponse> {
  return requestDiagnosticJson<DiagnosticMutationResponse>(
    `/diagnostics/${encodeURIComponent(workItemId)}/actions`,
    {
      workspaceId,
      ...action,
    },
  );
}

/**
 * Defensive UI-layer redaction before rendering diagnostic strings in the DOM.
 */
export function sanitizeDiagnosticDisplayText(text: string): string {
  return redactSensitiveText(text).text;
}

/**
 * Build a sanitized `/improve-codebase-architecture` prefilled prompt for a Phase 5
 * "missing verification seam" finding.
 */
export function buildArchitectureAuditJumpPrompt(input: {
  workItemId: string;
  relativePath: string;
  title: string;
  summary: string;
  targetPath?: string;
}): string {
  const safeTitle = sanitizeDiagnosticDisplayText(input.title);
  const safeSummary = sanitizeDiagnosticDisplayText(input.summary);
  const safeTarget = input.targetPath ? sanitizeDiagnosticDisplayText(input.targetPath) : '';
  const parts = [
    `/improve-codebase-architecture 针对故障诊断环「${safeTitle}」(${input.workItemId}) 发现的验证接缝缺失进行只读架构深化审计。`,
    `接缝缺失说明：${safeSummary}`,
    ...(safeTarget ? [`重点关注路径：\`${safeTarget}\``] : []),
    `来源诊断真源：\`${input.relativePath}\``,
  ];
  return parts.join('\n');
}

/**
 * Build a sanitized prompt for a manual side-experiment Thought Node pulled out to the right
 * of a Diagnostic Loop card (strictly outside the work-item dependency DAG).
 */
export function buildDiagnosticSideThoughtPrompt(input: {
  workItemId: string;
  title: string;
  phase: DiagnosticPhaseNumber;
}): string {
  const safeTitle = sanitizeDiagnosticDisplayText(input.title);
  return `针对故障诊断环 ${input.workItemId}（${safeTitle} · Phase ${input.phase}）发起旁路实验或对比讨论：`;
}
