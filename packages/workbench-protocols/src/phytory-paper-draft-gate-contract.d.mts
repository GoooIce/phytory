export const PAPER_DRAFT_REDLINE_HEADER: string;
export const PAPER_DRAFT_ENFORCED_GATES: readonly string[];

export interface PaperDraftUpstreamSource {
  sourceId?: string;
  kind?: string;
  path?: string;
  recordId?: string;
  citable?: boolean;
  fixture?: boolean;
  edgeRole?: string;
}

export interface PaperDraftGateVerdict {
  allowed: boolean;
  code: string;
  reason: string;
  authoritativeEvidenceSources: Array<{
    sourceId: string;
    kind: 'evidence-record' | 'paper-audit';
    recordId?: string;
    path?: string;
  }>;
  otherContextSources: Array<{
    sourceId: string;
    kind: string;
    path?: string;
  }>;
  enforcedGates: string[];
}

export function evaluatePaperDraftAcademicGate(input?: {
  claimSensitive?: boolean;
  upstreamSources?: PaperDraftUpstreamSource[];
}): PaperDraftGateVerdict;
export function validatePaperDraftDeliverables(input?: {
  draftMarkdown?: string;
  humanizedMarkdown?: string;
}): { ok: boolean; missingGates: string[]; enforcedGates: string[] };
