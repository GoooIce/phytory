import { z } from 'zod';
import { isAbsenceCause, type AbsenceCause } from '../evidence/absence.ts';
import { canonicalJson } from '../evidence/audit.ts';
import type {
  ResearchPreviewData,
  ResearchScope,
} from './types.ts';

// ---------------------------------------------------------------------------
// Internal Research Scope Schema & Factory
// ---------------------------------------------------------------------------

const scopeText = z.string().refine(value => value.trim().length > 0);
const optionalScopeText = scopeText.nullable();
const scopeCount = z.number().int().safe().nonnegative().nullable();

export const researchScopeSchema = z.object({
  target: z.object({ type: optionalScopeText, id: optionalScopeText, label: optionalScopeText }).strict(),
  task: z.object({ taskId: scopeText, requestId: scopeText, attemptId: scopeText }).strict().nullable(),
  condition: optionalScopeText,
  datasetVersion: optionalScopeText,
  material: optionalScopeText,
  analysisId: optionalScopeText,
  revision: optionalScopeText,
  confirmed: z.boolean().nullable(),
  filters: z.array(scopeText),
  coverage: optionalScopeText,
  thresholdP: z.number().gt(0).lte(1).nullable(),
  counts: z.object({
    unit: optionalScopeText,
    loaded: scopeCount,
    total: scopeCount,
    effectiveN: z.number().int().safe().positive().nullable(),
  }).strict(),
  absences: z.array(z.object({ cause: z.custom<AbsenceCause>(isAbsenceCause), subject: scopeText }).strict()),
}).strict().refine(({ counts: { loaded, total } }) => loaded === null || total === null || loaded <= total, {
  path: ['counts', 'loaded'],
  message: '已加载数超过记录总数',
});

export function createResearchScope(fields: Partial<ResearchScope> = {}): ResearchScope {
  return {
    target: { type: null, id: null, label: null },
    task: null,
    condition: null,
    datasetVersion: null,
    material: null,
    analysisId: null,
    revision: null,
    confirmed: null,
    filters: [],
    coverage: null,
    thresholdP: null,
    counts: { unit: null, loaded: null, total: null, effectiveN: null },
    absences: [],
    ...fields,
  };
}

// ---------------------------------------------------------------------------
// Bound Research Preview Ownership & Provenance Guard
// ---------------------------------------------------------------------------

const recorded = z.string().refine(value => value.trim().length > 0);
const locatorIds = z.array(recorded).optional();
const entrySchema = z.object({ id: recorded, label: recorded, notes: z.array(z.string()), locatorIds }).strict();
const previewSchema = z.object({
  kind: z.enum(['investigation']),
  scope: researchScopeSchema,
  status: recorded,
  steps: z.array(entrySchema),
  sources: z.array(entrySchema),
  questions: z.array(z.object({ prompt: recorded, reason: recorded, sourceId: recorded, locatorIds }).strict()).max(3),
  figures: z.array(z.object({ sourceId: recorded, label: recorded, issue: recorded.optional() }).strict()).optional(),
}).strict();

/** The selected record owns its preview scope identity. */
export function researchPreviewKey(owner: string, { kind, scope }: ResearchPreviewData): string {
  return JSON.stringify([
    owner,
    kind,
    scope.task?.taskId,
    scope.task?.requestId,
    scope.task?.attemptId,
    scope.target.type,
    scope.target.id,
    scope.condition,
    scope.datasetVersion,
  ]);
}

const sourceSnapshot = (data: ResearchPreviewData) => canonicalJson(data.sources);
const locatorPlacements = (data: ResearchPreviewData) => canonicalJson([
  data.steps.filter(step => step.locatorIds?.length),
  data.questions.filter(question => question.locatorIds?.length),
]);

/**
 * Pure scope, ownership, and locator-immutability validator for ResearchPreview.
 */
export function validateBoundResearchPreview(
  selectedNativeRecord: { owner: string; data: ResearchPreviewData },
  updateOwner: string,
  candidateValue: unknown,
): ResearchPreviewData {
  const selectedKey = researchPreviewKey(selectedNativeRecord.owner, selectedNativeRecord.data);
  if (updateOwner !== selectedNativeRecord.owner) {
    throw new Error('研究记录归属不匹配');
  }
  const data: ResearchPreviewData = previewSchema.parse(candidateValue);
  if (researchPreviewKey(updateOwner, data) !== selectedKey) {
    throw new Error('研究范围或数据版本不匹配');
  }
  if (sourceSnapshot(data) !== sourceSnapshot(selectedNativeRecord.data)) {
    throw new Error('来源与当前原生记录不匹配');
  }
  if (locatorPlacements(data) !== locatorPlacements(selectedNativeRecord.data)) {
    throw new Error('证据定位与当前原生记录不匹配');
  }
  const sourceIds = new Set(data.sources.map(item => item.id));
  if ([...data.questions, ...(data.figures ?? [])].some(item => !sourceIds.has(item.sourceId))) {
    throw new Error('研究引用超出当前范围');
  }
  return data;
}
