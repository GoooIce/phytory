export const MAX_EXTERNAL_SET_STATE_CALLS: number;

export interface GraphWriteSeamReport {
  ok: boolean;
  repoRoot: string;
  maxExternalSetState: number;
  externalSetStateCalls: Array<{ file: string; line: number }>;
  directGraphWrites: Array<{ file: string; line: number; snippet: string }>;
  forbiddenApplySnapshots: Array<{ file: string; line: number }>;
  unauthorizedProjectionRefreshes: Array<{ file: string; line: number }>;
  legacyLockHelpers: Array<{ file: string; line: number; name: string }>;
  violations: string[];
}

export function scanGraphWriteSeam(
  repoRoot?: string,
  options?: { maxExternalSetState?: number },
): GraphWriteSeamReport;
