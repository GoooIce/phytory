export const SPEC_TICKETS_API_BASE: '/thoughtdag/api/phytory/spec-tickets';
export type SlicePattern = 'vertical' | 'expand' | 'migrate' | 'contract';
export type SpecEntryMode = 'session' | 'map';
export type SlicePlanMode = 'vertical' | 'wide-refactor';

export const SLICE_PATTERNS: readonly SlicePattern[];
export const SPEC_ENTRY_MODES: readonly SpecEntryMode[];
export const SLICE_PLAN_MODES: readonly SlicePlanMode[];

export interface HandedOffSpecPointer {
  specId: string;
  specSlug: string;
  title: string;
  relativePath: string;
  state: string;
  handedOffAt: string;
}

export interface SliceDraftInput {
  draftKey: string;
  title: string;
  delivery: string;
  slicePattern: SlicePattern;
  blockedByDraftKeys: string[];
  requireHumanGate?: boolean;
  acceptanceCriteria?: string[];
  body?: string;
}

export interface NumberedSliceDraft extends SliceDraftInput {
  number: number;
  layer: number;
  originalIndex: number;
}

export interface WayfinderSpecGateResult {
  blocked: boolean;
  code: 'OPEN_DECISIONS_REMAIN' | null;
  isPartialSpec: boolean;
  openTickets: Array<{
    id: string;
    title: string;
    decisionType: string;
    claimedBy: string | null;
  }>;
  fogItems: Array<{ id: string; text: string }>;
  deferredOutOfScope: string[];
  message: string;
}

export type ValidateSliceDraftPlanResult =
  | {
      ok: true;
      planMode: SlicePlanMode;
      orderedSlices: NumberedSliceDraft[];
      layerByDraftKey: Record<string, number>;
      maxLayer: number;
    }
  | {
      ok: false;
      code:
        | 'EMPTY_SLICE_PLAN'
        | 'INVALID_SLICE_ITEM'
        | 'TRIAGE_LABEL_FORBIDDEN'
        | 'DUPLICATE_DRAFT_KEY'
        | 'MISSING_SLICE_TITLE'
        | 'MISSING_SLICE_DELIVERY'
        | 'INVALID_SLICE_PATTERN'
        | 'DEPENDENCY_CYCLE'
        | 'UNKNOWN_BLOCKER_KEY'
        | 'INVALID_WIDE_REFACTOR_ORDER';
      error: string;
      cycleKeys?: string[];
    };

export interface TopologicalLayersResult {
  hasCycle: boolean;
  orderedIds: string[];
  layerById: Record<string, number>;
  maxLayer: number;
}

export function isValidSlicePattern(value: unknown): value is SlicePattern;
export function normalizeHandedOffSpecs(raw: unknown): HandedOffSpecPointer[];
export function evaluateWayfinderSpecGate(
  readiness: {
    openTickets?: ReadonlyArray<{ id: string; title: string; decisionType?: string; claimedBy?: string | null }>;
    fogItems?: ReadonlyArray<{ id: string; text: string }>;
  },
  options?: { allowPartial?: boolean },
): WayfinderSpecGateResult;
export function buildSpecMarkdownBody(input: {
  title?: string;
  sourceMode?: SpecEntryMode;
  sourceSummary?: string;
  problemStatement?: string;
  resolvedDecisions?: ReadonlyArray<{ id?: string; title?: string; decisionType?: string; body?: string; summary?: string }>;
  researchExcerpts?: ReadonlyArray<{ relativePath?: string; title?: string; content?: string }>;
  prototypeExcerpts?: ReadonlyArray<string | { title?: string; summary?: string; content?: string; relativePath?: string }>;
  outOfScopeItems?: ReadonlyArray<string | { id?: string; text: string }>;
  deferredOutOfScope?: ReadonlyArray<string>;
  verificationSeam?: string;
  verificationNotes?: string;
  isPartialSpec?: boolean;
}): string;
export function updateSpecVerificationSeamSection(
  body: string,
  verificationSeam: string,
  verificationNotes?: string,
): string;
export function validateSliceDraftPlan(
  rawSlices: readonly SliceDraftInput[],
  options?: { planMode?: SlicePlanMode },
): ValidateSliceDraftPlanResult;
export function computeSliceTopologicalLayers(
  items: ReadonlyArray<{ id: string; blockedBy?: readonly string[]; relativePath?: string }>,
): TopologicalLayersResult;
export function buildSliceMarkdownBody(
  sliceDraft: Pick<SliceDraftInput, 'title' | 'delivery' | 'slicePattern' | 'acceptanceCriteria' | 'body'>,
  context?: { specId?: string; specSlug?: string; specTitle?: string; verificationSeam?: string },
): string;
