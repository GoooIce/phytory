import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeCanvasValues, SharedCanvasConflictError } from './shared-canvas-merge.ts';

type JsonObject = Record<string, unknown>;
const projectKey = 'thoughtdag:project:p';
const nodesPath = `/${projectKey}/state/nodes`;
const node = (id: string, x = 0, data: JsonObject = {}) => ({ id, position: { x, y: 0 }, data });
const canvas = (nodes: unknown[], state: JsonObject = {}, envelope: JsonObject = {}): JsonObject => ({
  [projectKey]: { version: 7, unknownEnvelope: { keep: null }, ...envelope,
    state: { nodes, edges: [], unknownState: ['verbatim'], ...state } },
});
const graph = (map: JsonObject) => map[projectKey] as { state: { nodes: ReturnType<typeof node>[]; edges: unknown[] } };

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
  return value;
}

function conflict(base: JsonObject, local: JsonObject, remote: JsonObject, paths: string[]): void {
  const inputs = structuredClone([base, local, remote]);
  [base, local, remote].forEach(freeze);
  assert.throws(() => mergeCanvasValues(base, local, remote), (error: unknown) => {
    assert.ok(error instanceof SharedCanvasConflictError);
    assert.equal(error.name, 'SharedCanvasConflictError');
    assert.deepEqual(error.paths, [...paths].sort());
    return true;
  });
  assert.deepEqual([base, local, remote], inputs);
}

test('different-node edits merge within raw envelopes without losing unknown fields', () => {
  const base = canvas([node('a'), node('b')]);
  const local = canvas([node('a', 40), node('b')]);
  const remote = canvas([node('a'), node('b', 80)], {}, { future: { exact: '保留\n' } });
  [base, local, remote].forEach(freeze);
  const result = mergeCanvasValues(base, local, remote);
  assert.deepEqual(result, canvas([node('a', 40), node('b', 80)], {}, { future: { exact: '保留\n' } }));
  graph(result).state.nodes[0].position.x = 999;
  assert.equal(graph(local).state.nodes[0].position.x, 40, 'output is detached from inputs');
});

test('different fields of the same node merge recursively', () => {
  const base = canvas([node('a', 0, { title: 'before', collapsed: false })]);
  const local = canvas([node('a', 20, { title: 'before', collapsed: false })]);
  const remote = canvas([node('a', 0, { title: 'after', collapsed: true })]);
  assert.deepEqual(mergeCanvasValues(base, local, remote),
    canvas([node('a', 20, { title: 'after', collapsed: true })]));
});

test('disjoint edits on the same project merge despite divergent generated catalog timestamps', () => {
  const snapshot = (nodes: unknown[], updatedAt: number): JsonObject => ({
    ...canvas(nodes),
    'thoughtdag:projects': { activeId: 'p', projects: [{ id: 'p', name: 'Project', updatedAt,
      future: { preserve: null } }] },
  });
  const base = snapshot([node('a'), node('b')], 100);
  const local = snapshot([node('a', 12), node('b')], 300);
  const remote = snapshot([node('a'), node('b', 24)], 200);
  [base, local, remote].forEach(freeze);
  const expected = snapshot([node('a', 12), node('b', 24)], 300);
  assert.deepEqual(mergeCanvasValues(base, local, remote), expected);
  assert.deepEqual(mergeCanvasValues(base, remote, local), expected);
});

test('same-node independent fields reconcile only generated modifiedAt by actual ISO instant', () => {
  const base = canvas([node('a', 0, { title: 'Before', modifiedAt: '2026-11-09T00:00:00.000Z' })]);
  const local = canvas([node('a', 12, { title: 'Before', modifiedAt: '2026-11-09T02:00:00.123Z' })]);
  const remote = canvas([node('a', 0, { title: 'After', modifiedAt: '2026-11-09T09:00:00.456+08:00' })]);
  const expected = canvas([node('a', 12, { title: 'After', modifiedAt: '2026-11-09T02:00:00.123Z' })]);
  assert.deepEqual(mergeCanvasValues(base, local, remote), expected);
  assert.deepEqual(mergeCanvasValues(base, remote, local), expected);
  const unwrapped = (map: JsonObject): JsonObject => ({ [projectKey]: graph(map).state });
  assert.deepEqual(mergeCanvasValues(unwrapped(base), unwrapped(local), unwrapped(remote)), unwrapped(expected));
});

test('metadata timestamp policy does not hide edits, deletes, malformed dates or scientific disagreements', () => {
  const at = (modifiedAt: unknown) => canvas([node('a', 0, { modifiedAt })]);
  for (const invalid of ['2026-02-30T00:00:00.000Z', '2026-11-09T25:00:00Z', '11/09/2026', 'unknown', null, 123]) {
    conflict(at('2026-01-01T00:00:00Z'), at(invalid), at('2026-11-09T00:00:00Z'), [`${nodesPath}/a/data/modifiedAt`]);
  }
  conflict(at('2026-01-01T00:00:00Z'), canvas([node('a')]), at('2026-11-09T00:00:00Z'),
    [`${nodesPath}/a/data/modifiedAt`]);
  const scientific = (value: number, modifiedAt: string) => canvas([node('a', 0, {
    evidence: { updatedAt: value, modifiedAt }, modifiedAt,
  })]);
  conflict(scientific(1, '2026-01-01T00:00:00Z'), scientific(2, '2026-02-01T00:00:00Z'),
    scientific(3, '2026-03-01T00:00:00Z'), [`${nodesPath}/a/data/evidence/updatedAt`, `${nodesPath}/a/data/evidence/modifiedAt`]);
  conflict({ updatedAt: 1 }, { updatedAt: 2 }, { updatedAt: 3 }, ['/updatedAt']);
  const catalog = (updatedAt: unknown): JsonObject => ({ 'thoughtdag:projects': { projects: [{ id: 'p', updatedAt }] } });
  conflict(catalog(1), catalog('2'), catalog(3), ['/thoughtdag:projects/projects/p/updatedAt']);
  conflict(catalog(1), { 'thoughtdag:projects': { projects: [] } }, catalog(3), ['/thoughtdag:projects/projects/p']);
});

test('same scalar disagreements collect precise, sorted paths without changing inputs', () => {
  conflict(canvas([node('a')], {}, { revision: 1 }),
    canvas([node('a', 10)], {}, { revision: 2 }),
    canvas([node('a', 20)], {}, { revision: 3 }),
    [`${nodesPath}/a/position/x`, `/${projectKey}/revision`]);
});

test('equal concurrent edits succeed, independent of object property order', () => {
  const base = canvas([node('a')]);
  const local = canvas([node('a', 5, { opaque: { one: 1, two: 2 } })]);
  const remote = canvas([{ data: { opaque: { two: 2, one: 1 } }, position: { y: 0, x: 5 }, id: 'a' }]);
  assert.deepEqual(mergeCanvasValues(base, local, remote), local);
  assert.deepEqual(mergeCanvasValues(base, base, remote), remote);
  assert.deepEqual(mergeCanvasValues(base, local, base), local);
});

test('node edit/delete conflicts in both directions and unchanged deleted nodes stay absent', () => {
  const base = canvas([node('a'), node('b')]);
  const deleted = canvas([node('b')]);
  const edited = canvas([node('a', 8), node('b')]);
  conflict(base, deleted, edited, [`${nodesPath}/a`]);
  conflict(base, edited, deleted, [`${nodesPath}/a`]);
  assert.deepEqual(mergeCanvasValues(base, deleted, canvas([node('a'), node('b', 4)])), canvas([node('b', 4)]));
  assert.deepEqual(mergeCanvasValues(base, canvas([node('a'), node('b', 4)]), deleted), canvas([node('b', 4)]));
  assert.deepEqual(mergeCanvasValues(base, deleted, deleted), deleted);
});

test('whole-project delete/edit conflicts and deletions do not resurrect raw envelopes', () => {
  const base = { ...canvas([node('a')]), other: { keep: 1 } };
  const deleted = { other: { keep: 1 } };
  conflict(base, deleted, { ...canvas([node('a', 9)]), other: { keep: 1 } }, [`/${projectKey}`]);
  assert.deepEqual(mergeCanvasValues(base, deleted, { ...base, other: { keep: 2 } }), { other: { keep: 2 } });
});

test('independent new nodes and edges retain remote order and append local new identities', () => {
  const base = canvas([node('a')]);
  const localEdge = { id: 'edge-local', source: 'a', target: 'local', opaque: null };
  const remoteEdge = { id: 'edge-remote', source: 'a', target: 'remote', opaque: ['keep'] };
  const local = canvas([node('local'), node('a')], { edges: [localEdge] });
  const remote = canvas([node('remote'), node('a')], { edges: [remoteEdge] });
  assert.deepEqual(mergeCanvasValues(base, local, remote),
    canvas([node('remote'), node('a'), node('local')], { edges: [remoteEdge, localEdge] }));
  assert.deepEqual(mergeCanvasValues({}, { local: { raw: true } }, { remote: { raw: null } }),
    { local: { raw: true }, remote: { raw: null } });
});

test('same new identity can combine disjoint fields but conflicting creation values fail', () => {
  assert.deepEqual(mergeCanvasValues(canvas([]), canvas([{ id: 'new', left: 1 }]), canvas([{ id: 'new', right: 2 }])),
    canvas([{ id: 'new', left: 1, right: 2 }]));
  conflict(canvas([]), canvas([node('new', 1)]), canvas([node('new', 2)]), [`${nodesPath}/new/position/x`]);
});

test('catalog and projectId lifecycle changes retain all unknown metadata', () => {
  const catalog = (name: string, archived: boolean, lifecycle: string) => ({ 'thoughtdag:projects': {
    activeId: 'p', futureCatalog: { version: 17 },
    projects: [{ id: 'p', name, archived, extra: { exact: null } }],
    canvasLifecycle: { version: 1, futureLifecycle: ['keep'], projects: [
      { projectId: 'p', projectName: name, lifecycle, unknownRow: { scientific: [0.000123, null] } },
    ] },
  } });
  const base = catalog('Before', false, 'active');
  const local = catalog('After', false, 'active');
  const remote = catalog('Before', true, 'archived');
  assert.deepEqual(mergeCanvasValues(base, local, remote), catalog('After', true, 'archived'));
  const changed = structuredClone(remote);
  changed['thoughtdag:projects'].canvasLifecycle.projects[0].projectName = 'Other';
  conflict(base, local, changed, ['/thoughtdag:projects/canvasLifecycle/projects/p/projectName']);
});

test('missing, null and nested deletion are distinct', () => {
  assert.deepEqual(mergeCanvasValues({ a: 1, b: 1 }, { a: null }, { a: 1, b: 1, c: null }), { a: null, c: null });
  assert.deepEqual(mergeCanvasValues({ a: null, b: 1 }, { b: 1 }, { a: null, b: 2 }), { b: 2 });
  assert.deepEqual(mergeCanvasValues({}, { a: { left: null } }, { a: { right: 1 } }), { a: { left: null, right: 1 } });
  conflict({ a: 1 }, {}, { a: null }, ['/a']);
  conflict({}, { a: null }, { a: {} }, ['/a']);
  conflict({ a: { nested: 1 } }, { a: {} }, { a: { nested: 2 } }, ['/a/nested']);
});

test('scientific arrays and unknown evidence content survive canvas edits exactly', () => {
  const evidence = { kind: 'tool_result', payload: {
    pValues: [0, 1e-24, null], rows: [{ gene: 'Zm00001', q: 0.003, missing: null }],
    records: [{ id: 'record', raw: ['literal\ntext', { provider: 'unknown' }] }],
    provenance: { recorded: false, coverage: 'significant_only' },
  } };
  const base = canvas([node('a', 0, { evidence })]);
  const local = canvas([node('a', 15, { evidence })]);
  const remote = canvas([node('a', 0, { evidence, display: 'expanded' })]);
  [base, local, remote].forEach(freeze);
  assert.deepEqual(graph(mergeCanvasValues(base, local, remote)).state.nodes[0], node('a', 15, { evidence, display: 'expanded' }));
});

test('non-keyed scientific arrays are atomic, even for edits to different indices', () => {
  conflict({ evidence: [{ p: 0.01 }, { p: 0.02 }] },
    { evidence: [{ p: 0.03 }, { p: 0.02 }] }, { evidence: [{ p: 0.01 }, { p: 0.04 }] }, ['/evidence']);
  conflict({ values: [1, null] }, { values: [2, null] }, { values: [1, 3] }, ['/values']);
  assert.deepEqual(mergeCanvasValues({ values: [1, null] }, { values: [1, null] }, { values: [1, 0] }), { values: [1, 0] });
});

test('duplicate, non-string or mixed identity arrays remain atomic', () => {
  for (const rows of [[{ id: 'same' }, { id: 'same' }], [{ id: 1 }, { id: 2 }], [{ id: 'a' }, { projectId: 'b' }]]) {
    conflict({ rows }, { rows: [...rows, { id: 'local' }] }, { rows: [...rows, { id: 'remote' }] }, ['/rows']);
  }
});

test('one-sided reorder survives simultaneous field edits and remote additions', () => {
  const base = canvas([node('a'), node('b'), node('c')]);
  const local = canvas([node('c'), node('b'), node('a')]);
  const remote = canvas([node('a', 9), node('remote'), node('b'), node('c')]);
  assert.deepEqual(mergeCanvasValues(base, local, remote), canvas([node('c'), node('remote'), node('b'), node('a', 9)]));
  assert.deepEqual(mergeCanvasValues(base, canvas([node('a', 9), node('b'), node('c')]), local),
    canvas([node('c'), node('b'), node('a', 9)]));
});

test('identical concurrent reorders reconcile and divergent concurrent reorders conflict', () => {
  const base = canvas([node('a'), node('b'), node('c')]);
  const local = canvas([node('b', 3), node('a'), node('c')]);
  assert.deepEqual(mergeCanvasValues(base, local, canvas([node('b'), node('a'), node('c', 6)])),
    canvas([node('b', 3), node('a'), node('c', 6)]));
  conflict(base, local, canvas([node('a'), node('c'), node('b')]), [nodesPath]);
});

test('deletion and insertions do not falsely count as reorders', () => {
  const base = canvas([node('a'), node('b'), node('c')]);
  const local = canvas([node('local-1'), node('a'), node('local-2'), node('c')]);
  const remote = canvas([node('a', 8), node('remote'), node('b'), node('c')]);
  assert.deepEqual(mergeCanvasValues(base, local, remote),
    canvas([node('a', 8), node('remote'), node('c'), node('local-1'), node('local-2')]));
});

test('JSON Pointer paths escape object keys and row identities', () => {
  conflict({ 'a/b~': [{ id: 'x/y~', value: 1 }] },
    { 'a/b~': [{ id: 'x/y~', value: 2 }] }, { 'a/b~': [{ id: 'x/y~', value: 3 }] },
    ['/a~1b~0/x~1y~0/value']);
});

test('own JSON keys cannot pollute prototypes or accidentally read inherited fields', () => {
  const base = JSON.parse('{"__proto__":{"original":1},"constructor":null}');
  const local = JSON.parse('{"__proto__":{"original":1,"left":2},"constructor":null}');
  const remote = JSON.parse('{"__proto__":{"original":1,"right":3},"constructor":null}');
  const result = mergeCanvasValues(base, local, remote);
  assert.deepEqual(result, JSON.parse('{"__proto__":{"original":1,"left":2,"right":3},"constructor":null}'));
  assert.equal(Object.getPrototypeOf(result), Object.prototype);
  assert.deepEqual(mergeCanvasValues({}, { toString: null }, {}), { toString: null });
});

test('legacy serialized envelopes are preserved as atomic strings', () => {
  const original = '{ "state": { "nodes": [] } }';
  const local = '{"state":{"nodes":[{"id":"a"}]}}';
  const remote = '{"state":{"nodes":[{"id":"b"}]}}';
  assert.deepEqual(mergeCanvasValues({ raw: original }, { raw: local }, { raw: original }), { raw: local });
  conflict({ raw: original }, { raw: local }, { raw: remote }, ['/raw']);
});

test('results and conflict ordering are deterministic across repeated calls', () => {
  const base = canvas([node('a'), node('b')]);
  const local = canvas([node('b'), node('a', 4), node('local')]);
  const remote = canvas([node('a'), node('remote'), node('b', 7)]);
  const first = JSON.stringify(mergeCanvasValues(base, local, remote));
  for (let index = 0; index < 5; index++) assert.equal(JSON.stringify(mergeCanvasValues(base, local, remote)), first);
  conflict({ z: 0, a: 0 }, { z: 1, a: 1 }, { a: 2, z: 2 }, ['/a', '/z']);
});
