/**
 * Host-local active task registry bridging workbench/dsh tools/admissions and
 * phytory-desktop-host quit inspection.
 */

const REGISTRY_SYMBOL = Symbol.for('phytory.activeTasks');
const SIDECAR_ENDPOINTS_SYMBOL = Symbol.for('phytory.sidecarEndpoints');
const SIDECAR_LISTENERS_SYMBOL = Symbol.for('phytory.sidecarListeners');
const PACK_BINDINGS_SYMBOL = Symbol.for('phytory.packBindings');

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

export function getSharedSidecarEndpoints() {
  if (!globalThis[SIDECAR_ENDPOINTS_SYMBOL]) {
    globalThis[SIDECAR_ENDPOINTS_SYMBOL] = new Map();
  }
  return globalThis[SIDECAR_ENDPOINTS_SYMBOL];
}

function getSharedSidecarListeners() {
  if (!globalThis[SIDECAR_LISTENERS_SYMBOL]) {
    globalThis[SIDECAR_LISTENERS_SYMBOL] = new Map();
  }
  return globalThis[SIDECAR_LISTENERS_SYMBOL];
}

export function getSharedPackBindings() {
  if (!globalThis[PACK_BINDINGS_SYMBOL]) {
    globalThis[PACK_BINDINGS_SYMBOL] = new Map();
  }
  return globalThis[PACK_BINDINGS_SYMBOL];
}

function cloneBindingsObject(rawBindings) {
  if (!rawBindings || typeof rawBindings !== 'object' || Array.isArray(rawBindings)) {
    return {};
  }
  const copy = {};
  for (const [slotId, slot] of Object.entries(rawBindings)) {
    if (!slot || typeof slot !== 'object' || Array.isArray(slot)) continue;
    copy[slotId] = {
      path: typeof slot.path === 'string' ? slot.path : '',
      schemaVersion: typeof slot.schemaVersion === 'string' ? slot.schemaVersion : null,
      required: Boolean(slot.required),
    };
  }
  return copy;
}

export function setSharedPackBindings(bindingsByPack) {
  const map = getSharedPackBindings();
  map.clear();
  if (!bindingsByPack || typeof bindingsByPack !== 'object' || Array.isArray(bindingsByPack)) {
    return map;
  }
  for (const [packId, slots] of Object.entries(bindingsByPack)) {
    if (typeof packId !== 'string' || !packId.trim()) continue;
    map.set(packId.trim(), cloneBindingsObject(slots));
  }
  return map;
}

export function getSharedPackBindingsForPack(packId) {
  if (typeof packId !== 'string' || !packId.trim()) return {};
  const existing = getSharedPackBindings().get(packId.trim());
  return cloneBindingsObject(existing);
}

export function getSharedSidecarEndpoint(packId) {
  if (typeof packId !== 'string' || !packId.trim()) return null;
  const raw = getSharedSidecarEndpoints().get(packId.trim());
  if (!raw) return null;
  if (typeof raw === 'string') {
    return {
      packId: packId.trim(),
      baseUrl: raw,
      status: 'ready',
      updatedAt: null,
    };
  }
  if (typeof raw === 'object') {
    return {
      packId: typeof raw.packId === 'string' ? raw.packId : packId.trim(),
      baseUrl: typeof raw.baseUrl === 'string' && raw.baseUrl.trim() ? raw.baseUrl.trim() : null,
      status: typeof raw.status === 'string' ? raw.status : (raw.baseUrl ? 'ready' : 'stopped'),
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    };
  }
  return null;
}

/**
 * Update a sidecar endpoint record in-place, always retaining `{ packId, baseUrl, status, updatedAt }`
 * even when `baseUrl` is `null` (starting / restarting / degraded / stopped), and notify subscribers.
 */
export function updateSharedSidecarEndpoint({
  packId,
  baseUrl = null,
  status = undefined,
  updatedAt = new Date().toISOString(),
} = {}) {
  if (typeof packId !== 'string' || !packId.trim()) {
    throw new TypeError('packId must be a non-empty string');
  }
  const cleanId = packId.trim();
  const cleanUrl = typeof baseUrl === 'string' && baseUrl.trim() ? baseUrl.trim() : null;
  const cleanStatus = typeof status === 'string' && status.trim()
    ? status.trim()
    : (cleanUrl ? 'ready' : 'stopped');
  const record = {
    packId: cleanId,
    baseUrl: cleanUrl,
    status: cleanStatus,
    updatedAt: typeof updatedAt === 'string' ? updatedAt : new Date().toISOString(),
  };
  getSharedSidecarEndpoints().set(cleanId, record);

  const listenersMap = getSharedSidecarListeners();
  const direct = listenersMap.get(cleanId);
  if (direct) {
    for (const listener of [...direct]) {
      try {
        listener({ ...record });
      } catch {
        /* isolate subscriber failures */
      }
    }
  }
  return { ...record };
}

export function subscribeSharedSidecarEndpoint(packId, listener) {
  if (typeof packId !== 'string' || !packId.trim() || typeof listener !== 'function') {
    return () => {};
  }
  const cleanId = packId.trim();
  const listenersMap = getSharedSidecarListeners();
  let bucket = listenersMap.get(cleanId);
  if (!bucket) {
    bucket = new Set();
    listenersMap.set(cleanId, bucket);
  }
  bucket.add(listener);
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    bucket.delete(listener);
    if (bucket.size === 0) {
      listenersMap.delete(cleanId);
    }
  };
}

const SECRET_ENV_EXACT = new Set([
  'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
]);
const SECRET_ENV_RE = /(?:_API_KEY|_SECRET(?:_KEY)?|_ACCESS_TOKEN|_AUTH_TOKEN|_TOKEN)$/i;

export function isSecretEnvKey(key) {
  return SECRET_ENV_EXACT.has(key) || SECRET_ENV_RE.test(key);
}

export function buildSanitizedPythonEnv(envOverride = null) {
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    LANG: process.env.LANG ?? 'C.UTF-8',
    LC_ALL: process.env.LC_ALL ?? 'C.UTF-8',
    PYTHONDONTWRITEBYTECODE: '1',
    OMP_NUM_THREADS: '2',
    OPENBLAS_NUM_THREADS: '2',
    MKL_NUM_THREADS: '2',
    VECLIB_MAXIMUM_THREADS: '2',
    NUMEXPR_NUM_THREADS: '2',
  };
  if (typeof process.env.TMPDIR === 'string' && process.env.TMPDIR) {
    env.TMPDIR = process.env.TMPDIR;
  }
  if (typeof process.env.PHYTORY_FORMA_BIN === 'string' && process.env.PHYTORY_FORMA_BIN.trim()) {
    env.PHYTORY_FORMA_BIN = process.env.PHYTORY_FORMA_BIN.trim();
  }
  if (envOverride && typeof envOverride === 'object') {
    for (const [key, value] of Object.entries(envOverride)) {
      if (value === undefined) delete env[key];
      else env[key] = String(value);
    }
  }
  for (const key of Object.keys(env)) {
    if (isSecretEnvKey(key)) delete env[key];
  }
  return env;
}
