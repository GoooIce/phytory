/**
 * Host-local active task registry bridging workbench/dsh tools/admissions and
 * phytory-desktop-host quit inspection.
 */

const REGISTRY_SYMBOL = Symbol.for('phytory.activeTasks');
const SIDECAR_ENDPOINTS_SYMBOL = Symbol.for('phytory.sidecarEndpoints');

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
