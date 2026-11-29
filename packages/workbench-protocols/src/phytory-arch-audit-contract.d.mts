export declare const ARCH_AUDIT_API_BASE: '/thoughtdag/api/phytory/arch-audit';
export declare const ARCH_AUDIT_SCHEMA_VERSION: 'phytory-arch-audit/1';
export declare const ARCH_AUDIT_TOOL_NAME: 'run_architecture_deepening_audit';

export type CodebaseDesignTerm =
  | 'module'
  | 'interface'
  | 'depth'
  | 'seam'
  | 'adapter'
  | 'leverage'
  | 'locality';

export declare const CODEBASE_DESIGN_VOCABULARY: readonly CodebaseDesignTerm[];

export interface ArchAuditDualOption {
  label: string;
  interfaceSummary: string;
  seamImpact: string;
  tradeoff: string;
}

export interface ArchAuditCandidate {
  id: string;
  title: string;
  severity: 'high' | 'medium' | 'low';
  domain: 'code' | 'pipeline';
  summary: string;
  files: string[];
  vocabularyTags: CodebaseDesignTerm[];
  currentProblem: string;
  deepeningProposal: string;
  dualOptions: {
    optionA: ArchAuditDualOption;
    optionB: ArchAuditDualOption;
  };
  status?: string;
}

export interface CanvasTopologySuggestion {
  id: string;
  kind: string;
  title: string;
  suggestion: string;
  nodeIds: string[];
  autoMutatesCanvas: false;
}

export interface ArchAuditExcludedSummary {
  runtimeExcluded: boolean;
  ignoredDirs: string[];
  skippedLargeFiles: number;
  scannedFiles: number;
}

export interface ArchAuditReport {
  schema_version: 'phytory-arch-audit/1';
  reportId: string;
  createdAt: string;
  workspacePath: string;
  hotspotSource: 'git-log' | 'non-git-fallback';
  storageTier: 'runtime' | 'archived';
  reportPath: string;
  archivedPath?: string;
  mermaidDiagram?: string;
  excludedSummary: ArchAuditExcludedSummary;
  candidates: ArchAuditCandidate[];
  canvasTopologySuggestions: CanvasTopologySuggestion[];
}

export interface AdrThreeConditionsInput {
  hasRealAlternatives?: boolean;
  crossModuleLongTermConstraint?: boolean;
  worthRecordingRationale?: boolean;
}

export interface AdrThreeConditionsEvaluation {
  qualified: boolean;
  conditions: Required<AdrThreeConditionsInput>;
  missingConditions: Array<keyof Required<AdrThreeConditionsInput>>;
}

export declare function normalizeArchAuditCandidate(raw: unknown, index?: number): ArchAuditCandidate;
export declare function normalizeCanvasTopologySuggestion(raw: unknown, index?: number): CanvasTopologySuggestion;
export declare function evaluateAdrThreeConditions(input: AdrThreeConditionsInput): AdrThreeConditionsEvaluation;
export declare function validateArchAuditReport(
  raw: unknown,
): { ok: true; report: ArchAuditReport } | { ok: false; error: string };
