/**
 * Settings Domain Slice 4: Role Library Dual-Persistence Store (ADR-0024).
 *
 * Synchronizes localStorage (`phytory.roleLib`, with legacy `thoughtdag.roleLib`
 * read fallback) and host state (`WORKBENCH_STATE_PATHS.roleLibrary`), merging
 * host + local custom/hidden roles and backfilling host state when local extras exist.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  WORKBENCH_STATE_PATHS,
  WORKBENCH_STATE_SCHEMA_VERSION,
} from '../../../../packages/workbench-protocols/src/workbench-state-contract.mjs';
import {
  getDefaultHostEnvironmentPort,
  type HostEnvironmentPort,
  type StorageLike,
} from '../host-environment-port.ts';
import {
  EMPTY_ROLE_LIB,
  effectiveRoles,
  parseRoleLib,
  removeCustomRole,
  setRoleHidden,
  upsertCustomRole,
  type RoleLib,
} from '../roles.ts';
import type { AgentRoleChoice } from '../settings.ts';

export const ROLE_LIB_KEY = 'phytory.roleLib';
export const LEGACY_ROLE_LIB_KEY = 'thoughtdag.roleLib';
export const ROLE_LIB_STATE_API = WORKBENCH_STATE_PATHS.roleLibrary;

export type EffectiveRoleEntry = ReturnType<typeof effectiveRoles>[number];

export interface RoleLibrarySnapshot {
  readonly roleLib: RoleLib;
  readonly roles: readonly EffectiveRoleEntry[];
  readonly status: string | null;
}

export interface RoleLibraryController {
  getSnapshot(): RoleLibrarySnapshot;
  subscribe(listener: () => void): () => void;
  hydrateFromHost(): Promise<RoleLib>;
  saveRoleLib(next: RoleLib): Promise<void>;
  addCustomRole(draft: { id: string; name: string; prompt: string }): {
    ok: boolean;
    role?: AgentRoleChoice;
    status: string;
  };
  toggleBuiltin(id: string, visible: boolean, currentAgentRoleId?: string | null): {
    clearActiveRole: boolean;
  };
  deleteCustom(id: string, currentAgentRoleId?: string | null): {
    clearActiveRole: boolean;
  };
}

export function readLocalRoleLib(storage: StorageLike | null): RoleLib {
  if (!storage) return EMPTY_ROLE_LIB;
  try {
    const raw = storage.getItem(ROLE_LIB_KEY) ?? storage.getItem(LEGACY_ROLE_LIB_KEY);
    return raw === null ? EMPTY_ROLE_LIB : parseRoleLib(JSON.parse(raw));
  } catch {
    return EMPTY_ROLE_LIB;
  }
}

export function mergeRoleLibs(hostLib: RoleLib, localLib: RoleLib): {
  merged: RoleLib;
  hostNeedsBackfill: boolean;
} {
  const hostIds = new Set(hostLib.custom.map((entry) => entry.id));
  const mergedCustom = [...hostLib.custom, ...localLib.custom.filter((entry) => !hostIds.has(entry.id))];
  const mergedHidden = [...new Set([...hostLib.hidden, ...localLib.hidden])];
  const merged: RoleLib = { custom: mergedCustom, hidden: mergedHidden };
  const hostNeedsBackfill = mergedCustom.length > hostLib.custom.length
    || mergedHidden.length > hostLib.hidden.length;
  return { merged, hostNeedsBackfill };
}

export function createRoleLibraryController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): RoleLibraryController {
  const listeners = new Set<() => void>();

  const buildSnapshot = (roleLib: RoleLib, status: string | null): RoleLibrarySnapshot => Object.freeze({
    roleLib,
    roles: Object.freeze(effectiveRoles('zh', roleLib)),
    status,
  });

  let snapshot: RoleLibrarySnapshot = buildSnapshot(readLocalRoleLib(env.runtime.storage), null);

  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* subscriber owns errors */
      }
    }
  };

  const persistLocal = (next: RoleLib) => {
    try {
      env.runtime.storage?.setItem(ROLE_LIB_KEY, JSON.stringify(next));
    } catch {
      /* private mode */
    }
  };

  const putHostRoleLib = async (payload: unknown): Promise<void> => {
    const fetchFn = env.runtime.fetch;
    if (typeof fetchFn !== 'function') return;
    try {
      await fetchFn(ROLE_LIB_STATE_API, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch {
      /* offline or unavailable */
    }
  };

  const saveRoleLib = async (next: RoleLib): Promise<void> => {
    snapshot = buildSnapshot(next, snapshot.status);
    persistLocal(next);
    emit();
    await putHostRoleLib(next);
  };

  const hydrateFromHost = async (): Promise<RoleLib> => {
    const fetchFn = env.runtime.fetch;
    if (typeof fetchFn !== 'function') return snapshot.roleLib;
    try {
      const res = await fetchFn(ROLE_LIB_STATE_API, { credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) return snapshot.roleLib;
      const hostLib = parseRoleLib(await res.json());
      const localLib = readLocalRoleLib(env.runtime.storage);
      const { merged, hostNeedsBackfill } = mergeRoleLibs(hostLib, localLib);
      snapshot = buildSnapshot(merged, snapshot.status);
      persistLocal(merged);
      emit();
      if (hostNeedsBackfill) {
        await putHostRoleLib({ schemaVersion: WORKBENCH_STATE_SCHEMA_VERSION, ...merged });
      }
      return merged;
    } catch {
      return snapshot.roleLib;
    }
  };

  const addCustomRole = (draft: { id: string; name: string; prompt: string }) => {
    const next = upsertCustomRole(snapshot.roleLib, draft);
    if (next === snapshot.roleLib) {
      const status = '角色 ID、名称和 prompt 都不能为空。';
      snapshot = buildSnapshot(snapshot.roleLib, status);
      emit();
      return { ok: false, status };
    }
    const role: AgentRoleChoice = {
      id: draft.id.trim(),
      name: draft.name.trim(),
      prompt: draft.prompt.trim(),
    };
    const status = '自定义角色已添加，并选为下一次 chat 的角色。';
    snapshot = buildSnapshot(next, status);
    persistLocal(next);
    emit();
    void putHostRoleLib(next);
    return { ok: true, role, status };
  };

  const toggleBuiltin = (id: string, visible: boolean, currentAgentRoleId?: string | null) => {
    const next = setRoleHidden(snapshot.roleLib, id, !visible);
    void saveRoleLib(next);
    return { clearActiveRole: !visible && currentAgentRoleId === id };
  };

  const deleteCustom = (id: string, currentAgentRoleId?: string | null) => {
    const next = removeCustomRole(snapshot.roleLib, id);
    void saveRoleLib(next);
    return { clearActiveRole: currentAgentRoleId === id };
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    hydrateFromHost,
    saveRoleLib,
    addCustomRole,
    toggleBuiltin,
    deleteCustom,
  };
}

export function useRoleLibraryController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): {
  snapshot: RoleLibrarySnapshot;
  controller: RoleLibraryController;
} {
  const controller = useMemo(() => createRoleLibraryController(env), [env]);
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  useEffect(() => {
    void controller.hydrateFromHost();
  }, [controller]);
  return { snapshot, controller };
}
