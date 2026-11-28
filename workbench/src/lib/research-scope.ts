import { z } from 'zod';
import { isAbsenceCause, type AbsenceCause } from './evidence/absence.ts';

const text = z.string().refine(value => value.trim().length > 0);
const optionalText = text.nullable();
const count = z.number().int().safe().nonnegative().nullable();

export const researchScopeSchema = z.object({
  target: z.object({ type: optionalText, id: optionalText, label: optionalText }).strict(),
  task: z.object({ taskId: text, requestId: text, attemptId: text }).strict().nullable(),
  condition: optionalText, datasetVersion: optionalText, material: optionalText, analysisId: optionalText, revision: optionalText,
  confirmed: z.boolean().nullable(), filters: z.array(text), coverage: optionalText,
  thresholdP: z.number().gt(0).lte(1).nullable(),
  counts: z.object({ unit: optionalText, loaded: count, total: count, effectiveN: z.number().int().safe().positive().nullable() }).strict(),
  absences: z.array(z.object({ cause: z.custom<AbsenceCause>(isAbsenceCause), subject: text }).strict()),
}).strict().refine(({ counts: { loaded, total } }) => loaded === null || total === null || loaded <= total,
  { path: ['counts', 'loaded'], message: '已加载数超过记录总数' });

export type ResearchScope = z.infer<typeof researchScopeSchema>;

export function researchScope(fields: Partial<ResearchScope> = {}): ResearchScope {
  return {
    target: { type: null, id: null, label: null },
    task: null,
    condition: null, datasetVersion: null, material: null, analysisId: null, revision: null, confirmed: null,
    filters: [], coverage: null, thresholdP: null,
    counts: { unit: null, loaded: null, total: null, effectiveN: null },
    absences: [],
    ...fields,
  };
}
