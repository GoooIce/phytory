import { validateResearchLimits, type ResearchGoal } from './research-task.ts';
import type { ExecutionIntent } from './execution-context.ts';
import type { ResearchEntryMode } from './research-entry-mode.ts';

export interface GoalBuffer {
  version: 1;
  goal: ResearchGoal;
  intent: ExecutionIntent;
  sourceNodeIds: string[];
  /** Unsent input can be incomplete; URL policy is checked only before execution. */
  entryMode?: ResearchEntryMode;
  sourceUrl?: string;
}
interface Owner { projectId: string | null; draftId?: string; intent: ExecutionIntent; sourceNodeIds: string[]; entryPoint?: 'canvas' | 'research' | 'wire' | 'hypothesis'; verificationScope?: readonly string[]; hypothesisScope?: readonly string[] }
type Reader = Pick<Storage, 'getItem'>;

/** Draft recovery is scoped to the entry that received the input. It never
 * searches another project or consults a native session. */
export function goalBufferKey(owner: Owner): string {
  return `genieyumi.goal-buffer.v1:${JSON.stringify([owner.projectId, owner.draftId ?? null, owner.intent, owner.sourceNodeIds, owner.entryPoint ?? 'canvas', ...(owner.verificationScope ? [owner.verificationScope] : []), ...(owner.hypothesisScope ? [{ hypothesisScope: owner.hypothesisScope }] : [])])}`;
}

/** Changing an auxiliary goal does not authorize its previous canvas context. */
export function recoverGoalBufferForEntry(buffer: GoalBuffer | null,
  entry: Pick<Owner, 'entryPoint'> & { initialGoal?: string }): GoalBuffer | null {
  if (!buffer || entry.entryPoint !== 'research' || entry.initialGoal === undefined || buffer.goal.text === entry.initialGoal) return buffer;
  if (buffer.entryMode !== 'opportunity') return null;
  return { ...buffer, goal: { ...buffer.goal, text: entry.initialGoal }, intent: 'root', sourceNodeIds: [] };
}
function validBuffer(value: unknown): asserts value is GoalBuffer {
  const buffer = value as GoalBuffer | null;
  if (!buffer || buffer.version !== 1 || !buffer.goal || typeof buffer.goal.text !== 'string' || buffer.goal.text.length > 24000
    || !['root', 'continue', 'branch', 'fan-in'].includes(buffer.intent) || !Array.isArray(buffer.sourceNodeIds)
    || buffer.sourceNodeIds.some(id => typeof id !== 'string') || new Set(buffer.sourceNodeIds).size !== buffer.sourceNodeIds.length
    || (buffer.entryMode !== undefined && !['consultation', 'evidence', 'opportunity', 'precise'].includes(buffer.entryMode))
    || (buffer.sourceUrl !== undefined && typeof buffer.sourceUrl !== 'string')
    || (buffer.entryMode === 'opportunity' && typeof buffer.sourceUrl !== 'string')) {
    throw new Error('本地目标输入无法恢复；原内容仍保留在浏览器中');
  }
  validateResearchLimits(buffer.goal);
}
export function readGoalBuffer(storage: Reader, key: string): GoalBuffer | null {
  const raw = storage.getItem(key);
  if (raw === null) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error('本地目标输入无法恢复；原内容仍保留在浏览器中'); }
  validBuffer(value);
  return value;
}
export function writeGoalBuffer(storage: Pick<Storage, 'setItem'>, key: string, buffer: GoalBuffer): void {
  validBuffer(buffer);
  storage.setItem(key, JSON.stringify(buffer));
}
export function clearGoalBuffer(storage: Pick<Storage, 'removeItem'>, key: string): void {
  storage.removeItem(key);
}
