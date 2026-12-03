type JsonObject = Record<string, unknown>;
const MISSING = Symbol('missing');
type Value = unknown | typeof MISSING;

/** Conflicts use JSON Pointer paths; keyed array entries use their identity. */
export class SharedCanvasConflictError extends Error {
  readonly paths: string[];

  constructor(paths: string[]) {
    const uniquePaths = [...new Set(paths)].sort();
    super(`Shared canvas conflicts: ${uniquePaths.join(', ')}`);
    this.name = 'SharedCanvasConflictError';
    this.paths = uniquePaths;
  }
}

function isObject(value: unknown): value is JsonObject {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function equal(left: Value, right: Value): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => equal(value, right[index]));
  }
  if (!isObject(left) || !isObject(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length
    && keys.every(key => Object.hasOwn(right, key) && equal(left[key], right[key]));
}

function childPath(path: string, key: string): string {
  return `${path}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`;
}

function read(object: JsonObject, key: string): Value {
  return Object.hasOwn(object, key) ? object[key] : MISSING;
}

/** Accept ISO calendar timestamps with an explicit zone and millisecond precision.
 * Locale-dependent strings and dates that Date.parse silently rolls over fail
 * closed. Return only a comparison value; the original string is preserved.
 */
function timestamp(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (match === null) return null;
  const calendar = `${match[1]}.${(match[2] ?? '').padEnd(3, '0')}Z`;
  const calendarTime = Date.parse(calendar);
  const time = Date.parse(value);
  if (!Number.isFinite(time) || !Number.isFinite(calendarTime)
    || new Date(calendarTime).toISOString() !== calendar) return null;
  return time;
}

/** Generated edit metadata only, never a blanket timestamp/number heuristic. */
function mergeEditTimestamp(local: Value, remote: Value, path: string): Value {
  if (/^\/thoughtdag:projects\/projects\/[^/]+\/updatedAt$/.test(path)
    && typeof local === 'number' && Number.isFinite(local)
    && typeof remote === 'number' && Number.isFinite(remote)) return Math.max(local, remote);

  if (/^\/thoughtdag:project:[^/]+\/(?:state\/)?nodes\/[^/]+\/data\/(?:modifiedAt|cardInteractiveView\/decidedAt)$/.test(path)) {
    const localTime = timestamp(local);
    const remoteTime = timestamp(remote);
    if (localTime !== null && remoteTime !== null) return localTime >= remoteTime ? local : remote;
  }
  return MISSING;
}

/** Use one identity field across all versions, never indices or mixed keys. */
function identityKey(arrays: unknown[][]): 'id' | 'projectId' | null {
  for (const key of ['id', 'projectId'] as const) {
    if (arrays.every(array => {
      const ids = new Set<string>();
      return array.every(row => {
        if (!isObject(row) || !Object.hasOwn(row, key) || typeof row[key] !== 'string' || ids.has(row[key])) return false;
        ids.add(row[key]);
        return true;
      });
    })) return key;
  }
  return null;
}

function indexRows(array: unknown[], key: string): Map<string, JsonObject> {
  return new Map(array.map(row => [(row as JsonObject)[key] as string, row as JsonObject]));
}

function mergeArray(base: unknown[], local: unknown[], remote: unknown[], key: string,
  path: string, conflicts: string[]): unknown[] {
  const before = indexRows(base, key);
  const ours = indexRows(local, key);
  const theirs = indexRows(remote, key);
  const merged = new Map<string, unknown>();
  for (const id of new Set([...before.keys(), ...ours.keys(), ...theirs.keys()])) {
    const value = merge(before.has(id) ? before.get(id) : MISSING,
      ours.has(id) ? ours.get(id) : MISSING, theirs.has(id) ? theirs.get(id) : MISSING,
      childPath(path, id), conflicts);
    if (value !== MISSING) merged.set(id, value);
  }

  // Order is a separate three-way value over surviving base identities.
  // Additions/deletions alone are not reorders. Divergent concurrent reorders
  // need reconciliation rather than a silent local or remote preference.
  const survivingBase = new Set([...before.keys()].filter(id => merged.has(id) && ours.has(id) && theirs.has(id)));
  const order = (rows: Map<string, JsonObject>) => [...rows.keys()].filter(id => survivingBase.has(id));
  const baseOrder = order(before);
  const localOrder = order(ours);
  const remoteOrder = order(theirs);
  const localReordered = !equal(baseOrder, localOrder);
  const remoteReordered = !equal(baseOrder, remoteOrder);
  if (localReordered && remoteReordered && !equal(localOrder, remoteOrder)) conflicts.push(path);

  // Remote rows retain their order and insertion positions; local-only new
  // identities append in local order. A local-only reorder replaces just the
  // surviving base slots, leaving remote additions in their original slots.
  let cursor = 0;
  const ids = [...theirs.keys()].filter(id => merged.has(id)).map(id =>
    localReordered && !remoteReordered && survivingBase.has(id) ? localOrder[cursor++] : id);
  for (const id of ours.keys()) {
    if (!theirs.has(id) && merged.has(id)) ids.push(id);
  }
  return ids.map(id => merged.get(id));
}

function merge(base: Value, local: Value, remote: Value, path: string, conflicts: string[]): Value {
  if (equal(local, base)) return remote;
  if (equal(remote, base) || equal(local, remote)) return local;
  const editTimestamp = mergeEditTimestamp(local, remote, path);
  if (editTimestamp !== MISSING) return editTimestamp;

  if (isObject(local) && isObject(remote) && (base === MISSING || isObject(base))) {
    const before = base === MISSING ? {} : base;
    const entries: [string, unknown][] = [];
    for (const key of new Set([...Object.keys(before), ...Object.keys(local), ...Object.keys(remote)])) {
      const value = merge(read(before, key), read(local, key), read(remote, key), childPath(path, key), conflicts);
      if (value !== MISSING) entries.push([key, value]);
    }
    return Object.fromEntries(entries);
  }

  if (Array.isArray(local) && Array.isArray(remote) && (base === MISSING || Array.isArray(base))) {
    const before = base === MISSING ? [] : base;
    const key = identityKey([before, local, remote]);
    if (key !== null) return mergeArray(before, local, remote, key, path, conflicts);
  }

  // Includes delete versus edit: never recurse into an absent side and thereby
  // resurrect a removed project, row or field. Non-keyed arrays are atomic.
  conflicts.push(path);
  return MISSING;
}

/** Merge raw JSON maps without codecs, scientific projections or input writes.
 * Strings (including legacy serialized envelopes) remain atomic JSON scalars.
 * Concurrent catalog projects[].updatedAt numbers take the maximum; persisted
 * nodes[].data.modifiedAt ISO timestamps take the latest original string.
 * Invalid/ambiguous timestamp strings and all other fields use normal conflicts.
 * The result is detached from all inputs; conflicts never return a partial map.
 */
export function mergeCanvasValues(base: JsonObject, local: JsonObject, remote: JsonObject): JsonObject {
  const conflicts: string[] = [];
  const result = merge(base, local, remote, '', conflicts);
  if (conflicts.length > 0) throw new SharedCanvasConflictError(conflicts);
  return structuredClone(result) as JsonObject;
}
