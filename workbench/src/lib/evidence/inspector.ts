// Ported from vendor/thoughtdag/src/lib/evidence/inspector.ts at ThoughtDAG 0.5.22
// (MIT). Keep this the single evidence projection: the canvas, index,
// inspector and compare views all read it.

import type {
  EvidenceRecord,
  EvidenceValidation,
} from './types.ts';
import { BOUNDARY_STATEMENT, isCitable, methodsCitation, normalizeEvidenceRecord } from './record.ts';
import { evidenceAnatomy, validationWord } from './anatomy.ts';

/** The selected node as the native inspector needs it. Kept structural so a
 *  ThoughtNode can be passed without importing the whole node type. */
export interface InspectorNodeInput {
  id: string;
  data: {
    question?: string;
    evidence?: EvidenceRecord;
    validation?: EvidenceValidation;
  };
}

export interface InspectorAttemptView {
  index: number;
  ok: boolean;
  code: string | null;
  message: string | null;
  raw: string;
  attemptedAnswer: unknown;
  diff: Array<{ path: string; before: unknown; after: unknown }>;
}

export interface InspectorSelection {
  nodeId: string;
  question: string;
  recordId: string | null;
  kind: string | null;
  finding: string;
  boundary: string;
  pairText: string;
  conditionText: string;
  datasetVersion: string;
  genomeVersion: string;
  fixture: boolean;
  citable: boolean;
  staleness: string;
  validationState: string | null;
  validationText: string;
  primary: {
    available: boolean;
    statText: string;
    estimateText: string;
    ciText: string;
    nEffLabel: string;
    nEffText: string;
    pRawText: string;
    pAdjText: string;
    pAdjDetail: string;
    qText: string;
    qDetail: string;
    familyText: string;
    confidenceText: string;
    confidenceReasons: string[];
    missing: string[];
    directionWord: string;
  } | null;
  provenance: {
    analysisId: string;
    method: string;
    condition: string;
    datasetVersion: string;
    hypothesisId: string;
    hypothesisRevision: string;
  };
  attempts: InspectorAttemptView[];
  citation: string;
  hypothesis: EvidenceRecord['hypothesis'] | null;
  actions: {
    canCheck: boolean;
    canReplay: boolean;
    canExport: boolean;
    canCopy: boolean;
  };
}

function attemptsOf(validation: EvidenceValidation | undefined): InspectorAttemptView[] {
  return (validation?.attempts ?? []).map((attempt) => ({
    index: attempt.index,
    ok: attempt.ok,
    code: attempt.code ?? null,
    message: attempt.message ?? null,
    raw: attempt.raw,
    attemptedAnswer: attempt.attemptedAnswer ?? null,
    diff: (attempt.diff ?? []).map((entry) => ({
      path: entry.path,
      before: entry.before,
      after: entry.after,
    })),
  }));
}

const EMPTY_PROVENANCE: InspectorSelection['provenance'] = {
  analysisId: 'analysis not_recorded',
  method: 'method not_recorded',
  condition: 'not_recorded',
  datasetVersion: 'not_recorded',
  hypothesisId: 'not_linked',
  hypothesisRevision: 'r—',
};

/** The one view model the native right-sidebar inspector renders. It is built
 *  from the same anatomy/citation projections as the canvas, so the host never
 *  formats numbers or reinterprets a status. */
export function inspectorSelection(
  node: InspectorNodeInput | undefined,
): InspectorSelection | null {
  if (!node) return null;
  const record = node.data.evidence ? normalizeEvidenceRecord(node.data.evidence) : undefined;
  const validation = record?.validation ?? node.data.validation;
  const attempts = attemptsOf(validation);
  const question = node.data.question ?? '';

  if (!record) {
    if (!validation) return null;
    return {
      nodeId: node.id,
      question,
      recordId: null,
      kind: null,
      finding: '未通过回答校验，不可作为证据',
      boundary: BOUNDARY_STATEMENT,
      pairText: question || '未记录问题',
      conditionText: '条件 not_recorded',
      datasetVersion: 'not_recorded',
      genomeVersion: 'not_recorded',
      fixture: false,
      citable: false,
      staleness: 'unknown',
      validationState: validation.state,
      validationText: validationWord(validation),
      primary: null,
      provenance: EMPTY_PROVENANCE,
      attempts,
      citation: '',
      hypothesis: null,
      actions: { canCheck: false, canReplay: false, canExport: false, canCopy: false },
    };
  }

  const anatomy = evidenceAnatomy(record);
  const fixture = anatomy.header.fixture;
  const citable = isCitable(record);
  const primary = anatomy.primary;
  return {
    nodeId: node.id,
    question,
    recordId: record.id,
    kind: record.kind,
    finding: anatomy.finding.sentence,
    boundary: anatomy.finding.boundary,
    pairText: anatomy.header.pairText,
    conditionText: anatomy.header.conditionText,
    datasetVersion: anatomy.header.datasetVersion,
    genomeVersion: anatomy.header.genomeVersion,
    fixture,
    citable,
    staleness: anatomy.header.staleness,
    validationState: record.validation?.state ?? null,
    validationText: anatomy.header.validationText,
    primary: {
      available: primary.available,
      statText: primary.statText,
      estimateText: primary.estimateText,
      ciText: primary.ciText,
      nEffLabel: primary.nEffLabel,
      nEffText: primary.nEffText,
      pRawText: primary.pRawText,
      pAdjText: primary.pAdjText,
      pAdjDetail: primary.pAdjDetail,
      qText: primary.qText,
      qDetail: primary.qDetail,
      familyText: primary.familyText,
      confidenceText: primary.confidenceText,
      confidenceReasons: primary.confidenceReasons,
      missing: primary.missing,
      directionWord: primary.directionWord,
    },
    provenance: anatomy.provenance,
    attempts,
    citation: methodsCitation(record, 'methods'),
    hypothesis: record.hypothesis ?? null,
    actions: {
      canCheck: !fixture,
      canReplay: !fixture,
      canExport: citable,
      canCopy: citable,
    },
  };
}
