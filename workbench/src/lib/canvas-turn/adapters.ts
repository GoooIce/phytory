import { defaultWorkbench, type WorkbenchStoreInstance } from '../../store.ts';
import { defaultMaterialsHost } from '../host-bridge.ts';
import type { StorageLike } from '../host-environment-port.ts';
import {
  getDefaultHostTurnPort,
  type HostTurnRuntimePort,
} from '../host-turn-runtime.ts';
import type { CanvasTurnDeps, TurnGraphContextSnapshot } from './types.ts';

const isolatedStoreJournals = new WeakMap<WorkbenchStoreInstance, StorageLike>();

function getOrCreateIsolatedJournal(store: WorkbenchStoreInstance): StorageLike {
  let journal = isolatedStoreJournals.get(store);
  if (!journal) {
    const map = new Map<string, string>();
    journal = {
      getItem: (key) => (map.has(key) ? (map.get(key) ?? null) : null),
      setItem: (key, value) => { map.set(key, String(value)); },
      removeItem: (key) => { map.delete(key); },
    };
    isolatedStoreJournals.set(store, journal);
  }
  return journal;
}

export async function readSessionExecutionLog(
  sessionId: string,
  host: Pick<HostTurnRuntimePort, 'readSessionLog'> = getDefaultHostTurnPort(),
): Promise<string> {
  return host.readSessionLog(sessionId);
}

export function snapshotStoreTurnContext(
  store: WorkbenchStoreInstance = defaultWorkbench,
): TurnGraphContextSnapshot {
  const state = store.store.getState();
  return {
    ready: state.ready,
    source: state.source,
    projectId: state.projectId,
    projectName: state.projectName,
    readOnly: state.readOnly,
    recordPresentation: state.recordPresentation,
    switchingProject: state.switchingProject,
    projectRecovery: state.projectRecovery,
    nodes: state.nodes,
    edges: state.edges,
    phytoryWorkspaceId: state.phytoryWorkspaceId,
    agentPreset: state.agentPreset,
    agentModel: state.agentModel,
    agentReasoningEffort: state.agentReasoningEffort,
    agentRole: state.agentRole,
  };
}

export function resolveCanvasTurnDeps(deps?: Partial<CanvasTurnDeps>): CanvasTurnDeps {
  const store = deps?.store ?? defaultWorkbench;
  const executionJournal = deps?.executionJournal
    ?? (store !== defaultWorkbench && typeof globalThis.localStorage === 'undefined'
      ? getOrCreateIsolatedJournal(store)
      : undefined);
  return {
    store,
    host: deps?.host ?? getDefaultHostTurnPort(),
    materials: deps?.materials ?? defaultMaterialsHost,
    ...(executionJournal ? { executionJournal } : {}),
  };
}
