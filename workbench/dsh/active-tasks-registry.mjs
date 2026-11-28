/**
 * Host-local active task registry bridging workbench/dsh tools/admissions and
 * phytory-desktop-host IPC (`quit-inspection`, `update-tasks`, `update-task-event`).
 */

const REGISTRY_SYMBOL = Symbol.for('phytory.activeTasks');
const SIDECAR_ENDPOINTS_SYMBOL = Symbol.for('phytory.sidecarEndpoints');

export function createActiveTasksRegistry() {
  let locked = false;
  const tasks = new Map();
  const listeners = new Set();

  function emit(payload) {
    for (const listener of listeners) {
      try {
        listener(payload);
      } catch {
        /* ignore subscriber errors */
      }
    }
  }

  return {
    isLocked() {
      return locked;
    },
    lock() {
      locked = true;
      return this.snapshot();
    },
    unlock() {
      locked = false;
      return this.snapshot();
    },
    begin({ id, kind, label, status = 'running' }) {
      const entry = {
        id: String(id),
        kind: String(kind),
        label: String(label || id),
        status: status === 'awaiting_approval' ? 'awaiting_approval' : 'running',
      };
      tasks.set(entry.id, entry);
      emit({
        type: 'update-task-event',
        taskId: entry.id,
        kind: entry.kind,
        label: entry.label,
        event: 'started',
      });
      return entry;
    },
    setStatus(id, status) {
      const entry = tasks.get(String(id));
      if (!entry) return null;
      const nextStatus = status === 'awaiting_approval' ? 'awaiting_approval' : 'running';
      if (entry.status === nextStatus) return entry;
      entry.status = nextStatus;
      emit({
        type: 'update-task-event',
        taskId: entry.id,
        kind: entry.kind,
        label: entry.label,
        event: nextStatus === 'awaiting_approval' ? 'awaiting_approval' : 'resumed',
      });
      return entry;
    },
    finish(id, terminalEvent = 'completed') {
      const entry = tasks.get(String(id));
      if (!entry) return false;
      tasks.delete(String(id));
      const allowed = ['completed', 'failed', 'aborted'];
      const event = allowed.includes(terminalEvent) ? terminalEvent : 'completed';
      emit({
        type: 'update-task-event',
        taskId: entry.id,
        kind: entry.kind,
        label: entry.label,
        event,
      });
      return true;
    },
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    list() {
      return [...tasks.values()].map((entry) => ({ ...entry }));
    },
    snapshot() {
      const list = this.list();
      return {
        locked,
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

export function getSharedSidecarEndpoints() {
  if (!globalThis[SIDECAR_ENDPOINTS_SYMBOL]) {
    globalThis[SIDECAR_ENDPOINTS_SYMBOL] = new Map();
  }
  return globalThis[SIDECAR_ENDPOINTS_SYMBOL];
}
