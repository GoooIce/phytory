import assert from 'node:assert/strict';
import test from 'node:test';
import { evidenceAnatomy } from './anatomy.ts';
import { inspectorSelection } from './inspector.ts';
import { normalizeEvidenceRecord, recordFromAnswer, statLabel } from './record.ts';

function toolRecord() {
  return recordFromAnswer({
    answer_type: 'tool_result', tool: 'cohort_summary',
    data: { analysis_id: 'cohort-1', rows: [{ estimate: 0.4 }] },
    narration: 'Recorded cohort summary.', caveats: [], dataset_version: 'dataset-1',
  }, '{"archived":true}');
}

test('evidence and inspector show only explicitly recorded genome provenance', () => {
  const record = toolRecord();
  assert.equal(record.provenance.analysisId, 'cohort-1');
  for (const genomeVersion of [undefined, null, '', '  ', 'reference-v2']) {
    record.provenance.genomeVersion = genomeVersion;
    const expected = genomeVersion === 'reference-v2' ? genomeVersion : 'not_recorded';
    assert.equal(evidenceAnatomy(record).header.genomeVersion, expected);
    assert.equal(inspectorSelection({ id: 'node-1', data: { evidence: record } })?.genomeVersion, expected);
  }
  assert.equal(inspectorSelection({
    id: 'failed', data: { validation: { state: 'failed', attempts: [] } },
  })?.genomeVersion, 'not_recorded');
});

test('reading frozen evidence preserves its payload, declaration and explicit provenance', () => {
  const record = toolRecord();
  const archived = {
    ...record,
    subject: { type: 'archived-subject', id: 'subject-1' },
    provenance: { ...record.provenance, genomeVersion: 'archived-reference', privateField: { value: 1 } },
    figureSpec: { schema_version: 'figure-spec/1', chart_type: 'retired-domain-chart', privateField: true },
  };
  const before = JSON.stringify(archived);
  // Loading a saved record does not revalidate it as a newly published figure.
  const snapshot = JSON.parse(before);
  const normalized = normalizeEvidenceRecord(snapshot);
  evidenceAnatomy(normalized);
  inspectorSelection({ id: 'archived-node', data: { evidence: normalized } });
  assert.deepEqual(normalized.payload, archived.payload);
  assert.deepEqual(normalized.subject, archived.subject);
  assert.deepEqual(normalized.figureSpec, archived.figureSpec);
  assert.deepEqual(normalized.provenance, JSON.parse(before).provenance);
  assert.equal(normalized.raw, archived.raw);
  assert.equal(JSON.stringify(archived), before);
  assert.deepEqual(statLabel('lmm_beta'), { label: 'LMM β', symbol: 'β' });
});
