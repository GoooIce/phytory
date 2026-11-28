import { createContext, useContext } from 'react';
import type { ExecutionIntent } from '../lib/execution-context.ts';
import type { ResearchRevision } from '../lib/research-revision.ts';
import type { HypothesisGoalScope } from '../lib/hypothesis-goal-scope.ts';
import type { ResearchComposition } from '../lib/canvas-drafts.ts';

export interface CanvasComposerEntry {
  sessionCopyCaret?: { start: number; end: number };
  sessionCopyRequestId?: string;
  draftId?: string;
  intent?: ExecutionIntent;
  sourceNodeIds?: string[];
  position?: { x: number; y: number };
  initialGoal?: string;
  initialComposition?: ResearchComposition;
  initialSourceUrl?: string;
  researchMode?: 'consultation' | 'evidence' | 'opportunity';
  initialLimits?: { maxCalls: number; deadlineMs: number };
  entryPoint?: 'canvas' | 'research' | 'wire' | 'hypothesis';
  researchRevision?: ResearchRevision;
  hypothesisScope?: HypothesisGoalScope;
  /** Unsent retry input belongs to one immutable failed native attempt. */
  verificationRecoveryScope?: string;
}
export const CanvasDraftActions = createContext<(entry?: CanvasComposerEntry) => void>(() => {});
export const useCanvasDraftComposer = () => useContext(CanvasDraftActions);
