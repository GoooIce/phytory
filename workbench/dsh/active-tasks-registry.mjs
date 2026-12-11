/**
 * Host-local active task registry bridging workbench/dsh tools/admissions and
 * phytory-desktop-host quit inspection.
 */

import {
  buildSanitizedPythonEnv as buildSharedSanitizedPythonEnv,
  isSecretEnvKey as isSharedSecretEnvKey,
} from '../../packages/workbench-protocols/src/host-runtime-env.mjs';

const REGISTRY_SYMBOL = Symbol.for('phytory.activeTasks');

export function createActiveTasksRegistry() {
  const tasks = new Map();
  return {
    begin({ id, kind, label, status = 'running' }) {
      const entry = {
        id: String(id),
        kind: String(kind),
        label: String(label || id),
        status: status === 'awaiting_approval' ? 'awaiting_approval' : 'running',
      };
      tasks.set(entry.id, entry);
      return entry;
    },
    setStatus(id, status) {
      const entry = tasks.get(String(id));
      if (!entry) return null;
      const nextStatus = status === 'awaiting_approval' ? 'awaiting_approval' : 'running';
      if (entry.status === nextStatus) return entry;
      entry.status = nextStatus;
      return entry;
    },
    finish(id) {
      const entry = tasks.get(String(id));
      if (!entry) return false;
      tasks.delete(String(id));
      return true;
    },
    list() {
      return [...tasks.values()].map((entry) => ({ ...entry }));
    },
    snapshot() {
      const list = this.list();
      return {
        active: list.length > 0,
        tasks: list,
      };
    },
  };
}

export function getSharedActiveTasksRegistry() {
  if (!globalThis[REGISTRY_SYMBOL]) {
    globalThis[REGISTRY_SYMBOL] = createActiveTasksRegistry();
  }
  return globalThis[REGISTRY_SYMBOL];
}

export function isSecretEnvKey(key) {
  return isSharedSecretEnvKey(key);
}

export function buildSanitizedPythonEnv(envOverride = null, options = {}) {
  return buildSharedSanitizedPythonEnv(envOverride, options);
}
