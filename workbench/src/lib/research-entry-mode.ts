import type { ResearchGoal } from './research-task.ts';

export type ResearchEntryMode = 'consultation' | 'evidence' | 'opportunity' | 'precise';
interface SavedInput { goal: ResearchGoal; entryMode?: ResearchEntryMode }

/** One mode owns both the visible selection and the protocol saved on the draft. */
export function resolveResearchEntryMode(input: {
  explicit?: Exclude<ResearchEntryMode, 'precise'>;
  buffer?: SavedInput | null;
  original?: { researchGoal?: ResearchGoal };
  sourceEntry?: boolean;
}): ResearchEntryMode {
  if (input.explicit) return input.explicit;
  if (input.buffer?.entryMode) return input.buffer.entryMode;
  const goal = input.buffer?.goal ?? input.original?.researchGoal;
  if (goal) return goal.protocol === 'research-consultation.v1' ? 'consultation'
    : goal.protocol === 'research-opportunity.v1' ? 'opportunity' : 'evidence';
  if (input.original) return 'precise';
  return input.sourceEntry ? 'opportunity' : 'consultation';
}
