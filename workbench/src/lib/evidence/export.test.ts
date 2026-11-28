import { test } from 'node:test';
import assert from 'node:assert/strict';
import { corpusGraph } from '../corpus.ts';
import { evidenceFindingGroups } from './index.ts';
import { evidenceCsvText, evidenceJsonEnvelope } from './export.ts';
import { EMPTY_INDEX_FILTER } from './query.ts';

const graph = corpusGraph('evidence-kinds');
const groups = evidenceFindingGroups(
  graph.nodes
    .filter((node) => node.data.record)
    .map((node) => ({
      record: node.data.record!,
      meta: { nodeId: node.id, projectId: 'p1', projectName: 'P1', at: node.data.createdAt ?? null },
    })),
);

function headerOf(text: string): string {
  const lines = text.replace(/^\uFEFF/, '').split('\r\n');
  return lines[0].replace(/"/g, '');
}

test('investigation publication attempts retain their protocol rather than being labelled submit_answer', () => {
  const record = structuredClone(groups.find(group => !group.record.provenance.fixture)!.record);
  record.provenance.research = { protocol: 'investigation.v1', taskId: 't', requestId: 'r', userMessageId: 'u', stepId: 'step:c',
    publicationCallId: 'p', inputCallIds: ['d'], scopeDigest: '0'.repeat(64), turnSeq: 1, publicationCallSeq: 4, publicationResultSeq: 5 };
  record.validation = { state: 'validated', attempts: [{ index: 1, ok: true, code: null, message: null, raw: '{"ok":true}' }] };
  const own = evidenceFindingGroups([{ record, meta: { nodeId: 'n', projectId: 'p', projectName: 'P', at: null } }]);
  const exported = (evidenceJsonEnvelope(own, false, 'task').envelope.records as Array<Record<string, any>>)[0];
  assert.equal(exported.submit_answers, 0);
  assert.equal(exported.research_publications, 1);
  assert.equal(exported.attempt_count, 1);
  assert.equal(exported.turns_detail[0].submit_answers, 0);
});

test('CSV uses the stable Phase 2 column contract', () => {
  const { text, selected } = evidenceCsvText(groups, false);
  assert.equal(selected.length, 5, 'fixtures are excluded by default');
  assert.equal(headerOf(text), [
    'finding_key',
    'project_id',
    'project_name',
    'node_id',
    'record_id',
    'record_ids',
    'turn',
    'branch',
    'attempt_count',
    'kind',
    'finding',
    'src_type',
    'src_label',
    'src_id',
    'dst_type',
    'dst_label',
    'dst_id',
    'condition',
    'dataset_version',
    'stat_name',
    'stat_label',
    'estimate',
    'direction',
    'ci_low',
    'ci_high',
    'n_eff',
    'n_denominator',
    'p_raw',
    'p_adj',
    'q',
    'family_unit',
    'family_size',
    'family_batch',
    'method',
    'analysis_id',
    'hypothesis_id',
    'hypothesis_revision',
    'hypothesis_status',
    'validation_state',
    'confidence_level',
    'confidence_reasons',
    'staleness',
    'fixture',
    'citable',
    'missing_reason',
    'scan_coverage',
    'relation_count',
    'replay_of',
    'superseded_by',
  ].join(','));
  assert.equal(text.split('\r\n').filter((line) => line !== '').length, 6, 'header plus one row per finding');
  assert.ok(text.includes('rec-w2-relations'));
  assert.equal(text.includes('rec-w2-bundle'), false);
});

test('CSV escapes formulas, keeps negative numbers numeric and writes explicit missing tokens', () => {
  const target = groups.find((group) => group.row.recordId === 'rec-w2-bootstrap');
  assert.ok(target);
  const injected = groups.map((group) => group === target
    ? { ...group, row: { ...group.row, finding: '=cmd()' } }
    : group);
  const { text } = evidenceCsvText(injected, false);
  assert.ok(text.includes(`"'=cmd()"`), 'a formula-like finding is prefixed');
  assert.ok(text.includes('"-0.11"'), 'a negative estimate stays numeric');

  const missing = groups.map((group) => group === target
    ? { ...group, row: { ...group.row, estimate: null, ciLow: null, ciHigh: null, q: null } }
    : group);
  const missingText = evidenceCsvText(missing, false).text;
  assert.ok(missingText.includes('"not_recorded"'));
  assert.ok(missingText.includes('"not_computed"'));
});

test('a fixture-only view exports zero rows', () => {
  const fixtures = groups.filter((group) => group.row.fixture);
  assert.equal(evidenceCsvText(fixtures, false).selected.length, 0);
  assert.equal(evidenceJsonEnvelope(fixtures, false, 'view').selected.length, 0);
});

test('JSON envelope is self-describing and never includes raw attempts or paths', () => {
  const { envelope, selected } = evidenceJsonEnvelope(groups, false, '5 个画布 · 7 个 finding', {
    filter: { ...EMPTY_INDEX_FILTER, kind: ['entity_relations'] },
    sortKey: 'q',
    sortDirection: 'asc',
    currentVersion: 'ds20261017.0',
  });
  assert.equal(selected.length, 5);
  assert.equal(envelope.export_schema_version, 2);
  assert.equal(envelope.scope, 'view');
  assert.equal(envelope.current_dataset_version, 'ds20261017.0');
  assert.equal(envelope.excluded_fixture_count, 2);
  assert.deepEqual(envelope.filters, { ...EMPTY_INDEX_FILTER, kind: ['entity_relations'] });
  assert.deepEqual(envelope.sort, { key: 'q', direction: 'asc' });
  assert.equal(envelope.findings, 5);
  const serialized = JSON.stringify(envelope);
  assert.equal(/\\"raw\\"|tool trace|\/Users\/|\/home\//.test(serialized), false, 'no raw attempts or absolute paths');
  const records = envelope.records as Array<Record<string, any>>;
  assert.ok(records.every((record) => typeof record.citation === 'string' && record.lineage !== undefined));
});

test('including fixtures keeps them marked and counted', () => {
  const { envelope, selected } = evidenceJsonEnvelope(groups, true, 'all');
  assert.equal(selected.length, 7);
  assert.equal(envelope.excluded_fixture_count, 0);
  const records = envelope.records as Array<Record<string, any>>;
  assert.equal(records.filter((record) => record.fixture === true).length, 2);
});
