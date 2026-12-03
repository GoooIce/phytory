import type { CanvasComposerEntry } from '../canvas/canvas-draft-actions.tsx';
import { decodeGraph, type WorkbenchGraph } from './model.ts';
import { evidenceForTurn, identityForTurn, type SessionTurn } from './session-turns.ts';

export type SessionCopyTarget = { projectId: string; sessionId: string; generation?: string; afterIndex?: number };

const TARGETS_STORAGE_KEY = 'thoughtdag:workbench:session-copy-targets:v1';
type StorageAdapter = Pick<Storage, 'getItem' | 'setItem'>;

export function readSessionCopyTargets(storage: StorageAdapter): SessionCopyTarget[] {
  const raw = storage.getItem(TARGETS_STORAGE_KEY);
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
  storage.setItem(TARGETS_STORAGE_KEY, JSON.stringify(targets));
}

export interface SessionCopyVisit {
  projectId: string;
  sessionId: string;
  turn?: number;
  composer?: CanvasComposerEntry;
  draftId?: string;
  caret?: { start: number; end: number };
}
let visit: SessionCopyVisit | null = null;
let returning: SessionCopyVisit | null = null;
let cardReturn: { projectId: string; draftId: string; caret: { start: number; end: number } } | null = null;
export function beginSessionCopyVisit(value: SessionCopyVisit): void { visit = value; }
export function currentSessionCopyVisit(): SessionCopyVisit | null { return visit; }
export function returnFromSessionCopyVisit(): void { returning = visit; visit = null; }
export function takeSessionCopyReturn(): SessionCopyVisit | null { const value = returning; returning = null; return value; }
export function queueCardDraftReturn(value: NonNullable<typeof cardReturn>): void { cardReturn = value; }
export function takeCardDraftReturn(projectId: string, draftId: string): { start: number; end: number } | null {
  if (!cardReturn || cardReturn.projectId !== projectId || cardReturn.draftId !== draftId) return null;
  const caret = cardReturn.caret; cardReturn = null; return caret;
}

/**
 * Weak-clue registry holding the originating external `dsh` session title when
 * turns are imported into a newly created empty canvas (ADR-0013 §4, #130).
 * Never mutates the underlying `dsh` session title; cleared after first canvas naming.
 */
const importedSessionTitleHints = new Map<string, string>();

export function rememberImportedSessionTitleForProject(projectId: string, sessionTitle: string | null | undefined): void {
  const pid = typeof projectId === 'string' ? projectId.trim() : '';
  const title = typeof sessionTitle === 'string' ? sessionTitle.trim() : '';
  if (!pid || !title) return;
  importedSessionTitleHints.set(pid, title);
}

export function peekImportedSessionTitleForProject(projectId: string): string | undefined {
  return importedSessionTitleHints.get(projectId);
}

export function consumeImportedSessionTitleForProject(projectId: string): string | undefined {
  const value = importedSessionTitleHints.get(projectId);
  if (value !== undefined) importedSessionTitleHints.delete(projectId);
  return value;
}

export function clearImportedSessionTitleHints(): void {
  importedSessionTitleHints.clear();
}

/** Adds only the explicitly supplied turns, without creating implicit context edges. */
export function copySessionTurns(
  graph: WorkbenchGraph,
  sessionId: string,
  turns: SessionTurn[],
  options: { restore?: boolean; sessionTitle?: string | null } = {},
): WorkbenchGraph | null {
  const startedEmpty = graph.nodes.filter(node => !node.data.archived).length === 0;
  let nodes = graph.nodes;
  for (const turn of turns) {
    if (!turn.question.trim() || !turn.response.trim()) continue;
    const identity = identityForTurn(turn, sessionId);
    const existing = nodes.find(node => identity
      ? (node.data.canvasAnswer ?? node.data.importIdentity)?.sourceId === identity.sourceId
        || (!node.data.importIdentity && !node.data.canvasAnswer && node.data.importSessionId === sessionId && node.data.importTurnIndex === turn.index)
      : node.data.importSessionId === sessionId && node.data.importTurnIndex === turn.index);
    if (existing) {
      const previous = existing.data.canvasAnswer ?? existing.data.importIdentity;
      if (identity && previous && previous.requestId !== identity.requestId) throw new Error('会话回合身份冲突');
      if (options.restore && existing.data.sessionCopyRemoved === true) {
        nodes = nodes.map(node => node.id === existing.id ? { ...node, data: { ...node.data, sessionCopyRemoved: false } } : node);
      }
      continue;
    }
    const id = identity?.sourceId ?? `mirror-${sessionId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 14)}-${turn.index}`;
    if (nodes.some(node => node.id === id)) throw new Error('会话回合身份与画布节点冲突');
    const { record, validation } = evidenceForTurn(turn, sessionId);
    const node = decodeGraph({ nodes: [{ id, position: { x: 0, y: nodes.length ? Math.max(...nodes.map(n => n.position.y + (n.height ?? 240))) + 100 : 0 },
      data: { question: turn.question, response: turn.response, summary: record?.summary ?? turn.response.slice(0, 120),
        evidence: record, validation, importSource: true, importSessionId: sessionId, importTurnIndex: turn.index,
        ...(identity ? { importIdentity: identity } : {}), ...(turn.turn == null ? {} : { importTurn: turn.turn }),
        createdAt: turn.at ?? new Date().toISOString(), isBranch: true } }] })!.nodes[0];
    nodes = [...nodes, node];
  }
  if (nodes === graph.nodes) return null;
  if (startedEmpty && graph.projectId && options.sessionTitle) {
    rememberImportedSessionTitleForProject(graph.projectId, options.sessionTitle);
  }
  return { ...graph, nodes };
}

export function createSessionCopyCoordinator(adapter: {
  targets: () => SessionCopyTarget[];
  read: (sessionId: string) => Promise<SessionTurn[]>;
  write: (projectId: string, transform: (graph: WorkbenchGraph) => WorkbenchGraph | null) => Promise<unknown>;
}) {
  const inflight = new Map<string, Promise<void>>();
  const refresh = async () => {
    const initial = adapter.targets();
    const sessions = [...new Set(initial.map(target => target.sessionId))];
    await Promise.all(sessions.map(sessionId => {
      const existing = inflight.get(sessionId);
      if (existing) return existing;
      const pending = (async () => {
        const turns = await adapter.read(sessionId);
        const targets = initial.filter(target => target.sessionId === sessionId);
        await Promise.all(targets.map(target => adapter.write(target.projectId, graph => {
          if (!adapter.targets().some(current => current.projectId === target.projectId && current.sessionId === sessionId && current.generation === target.generation)) return null;
          return copySessionTurns(graph, sessionId, turns.filter(turn => turn.index > (target.afterIndex ?? -1)));
        })));
      })();
      inflight.set(sessionId, pending);
      void pending.finally(() => inflight.delete(sessionId)).catch(() => {});
      return pending;
    }));
  };
  const settle = async (sessionId: string) => { await inflight.get(sessionId)?.catch(() => {}); };
  return { refresh, settle };
}
