import type { SessionCopyTarget } from './session-copies.ts';

const KEY = 'thoughtdag:workbench:session-copy-targets:v1';
type StorageAdapter = Pick<Storage, 'getItem' | 'setItem'>;

export function readSessionCopyTargets(storage: StorageAdapter): SessionCopyTarget[] {
  const raw = storage.getItem(KEY);
  if (raw === null) return [];
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value) || !value.every(row => row && typeof row.projectId === 'string' && row.projectId
    && typeof row.sessionId === 'string' && row.sessionId && typeof row.generation === 'string' && row.generation
    && (row.afterIndex === undefined || Number.isInteger(row.afterIndex) && row.afterIndex >= -1))) {
    throw new Error('自动复制设置无法读取');
  }
  const targets = value as SessionCopyTarget[];
  if (new Set(targets.map(row => JSON.stringify([row.projectId, row.sessionId]))).size !== targets.length) throw new Error('自动复制目标重复');
  return targets;
}

export function setSessionCopyTarget(storage: StorageAdapter, projectId: string, sessionId: string, enabled: boolean, afterIndex = -1): void {
  if (!projectId || !sessionId) throw new Error('请明确选择画布和会话');
  const targets = readSessionCopyTargets(storage).filter(row => row.projectId !== projectId || row.sessionId !== sessionId);
  if (enabled) targets.push({ projectId, sessionId, generation: crypto.randomUUID(), afterIndex });
  storage.setItem(KEY, JSON.stringify(targets));
}
