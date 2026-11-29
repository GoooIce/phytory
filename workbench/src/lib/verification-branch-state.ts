import type { ResearchComposition } from './canvas-drafts.ts';
import type { WorkbenchNode } from './model.ts';
import {
  createVerificationScope,
  verificationPair,
  verificationSummary,
  type ResearchRevision,
  type VerificationScope,
} from './research-revision.ts';
import type { VerificationCriterion } from './verification-criterion.ts';

export const SAME_CONDITION_SEMANTIC_BADGE = '同条件复查 · 不填补跨条件缺口';

export type VerificationCriterionSourceInput =
  | { kind: 'public-statement'; text: string; turn?: number; turnSeq: number; endSeq: number }
  | { kind: 'canvas-prediction'; text: string; callId: string; resultSeq: number; targetCondition: string }
  | { kind: 'publication'; text: string; nodeId: string; publicationCallId: string; field: 'narration' | 'caveat'; caveatIndex?: number };

export interface VerificationPickedRange {
  sourceKey: string;
  text: string;
  start: number;
}

export interface VerificationScopeDisplay {
  label: string;
  note: string;
  sameCondition: boolean | undefined;
  pairVerified: boolean;
  semanticBadge: string | null;
  scope: VerificationScope | null;
}

/** Locate the exact UTF-16 start offset of a verbatim excerpt inside the source text. */
export function locateCriterionExcerptRange(
  readableText: string | undefined,
  excerpt: string,
  pickedRange: VerificationPickedRange | null,
  sourceKey: string,
): { start: number; repeated: boolean } {
  const first = readableText && excerpt ? readableText.indexOf(excerpt) : -1;
  const repeated = first >= 0 && readableText!.indexOf(excerpt, first + 1) >= 0;
  const exactRange = pickedRange?.sourceKey === sourceKey
    && pickedRange.text === readableText
    && readableText?.slice(pickedRange.start, pickedRange.start + excerpt.length) === excerpt;
  const start = pickedRange ? (exactRange ? pickedRange.start : -1) : (repeated ? -1 : first);
  return { start, repeated };
}

/** G2: Clicking "引用这段全文" or manually selecting a verbatim passage implicitly
 * confirms the criterion without requiring a secondary confirmation checkbox. */
export function buildImplicitVerificationCriterion(
  source: VerificationCriterionSourceInput | null,
  excerpt: string,
  pickedRange: VerificationPickedRange | null,
  sourceKey: string,
): VerificationCriterion | null {
  if (!source || !excerpt.trim()) return null;
  const { start } = locateCriterionExcerptRange(source.text, excerpt, pickedRange, sourceKey);
  if (start < 0) return null;
  const end = start + excerpt.length;
  if (source.kind === 'public-statement') {
    return {
      version: 1,
      kind: 'public-statement',
      text: source.text,
      turn: source.turn,
      turnSeq: source.turnSeq,
      endSeq: source.endSeq,
      start,
      end,
      selectedByResearcher: true,
    };
  }
  if (source.kind === 'canvas-prediction') {
    return {
      version: 1,
      kind: 'canvas-prediction',
      text: source.text,
      callId: source.callId,
      resultSeq: source.resultSeq,
      targetCondition: source.targetCondition,
      start,
      end,
      selectedByResearcher: true,
    };
  }
  return {
    version: 1,
    kind: 'publication',
    nodeId: source.nodeId,
    publicationCallId: source.publicationCallId,
    field: source.field,
    ...(source.field === 'caveat' ? { caveatIndex: source.caveatIndex } : {}),
    text: source.text,
    start,
    end,
    selectedByResearcher: true,
  };
}

/** G1: Single semantic badge for same-condition rechecks without duplicate
 * checkboxes or punitive reset on prose tweaks. */
export function resolveVerificationScopeDisplay(
  revision: ResearchRevision | undefined,
  composition: ResearchComposition,
  nodes: readonly WorkbenchNode[],
): VerificationScopeDisplay | null {
  const summary = verificationSummary(revision, composition, nodes);
  const reference = revision?.verification;
  if (!summary || !reference) return null;
  const pair = verificationPair(nodes.find(node => node.id === reference.sourceNodeId), revision);
  const pairVerified = pair !== null;
  const scope = pair ? createVerificationScope(pair.condition, composition.condition, true) : null;
  const semanticBadge = pairVerified && summary.sameCondition ? SAME_CONDITION_SEMANTIC_BADGE : null;
  return {
    label: summary.label,
    note: summary.note,
    sameCondition: summary.sameCondition,
    pairVerified,
    semanticBadge,
    scope,
  };
}
