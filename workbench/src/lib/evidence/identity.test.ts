import { test } from 'node:test';
import assert from 'node:assert/strict';
import { corpusGraph } from '../corpus.ts';
import { evidenceAnatomy } from './anatomy.ts';
import { evidenceFindingGroups } from './index.ts';
import { findingKeyFor, recordFromAnswer } from './record.ts';
import type { EvidenceRecord, EvidenceValidation } from './types.ts';

function recordOf(id: string): EvidenceRecord {
  const node = corpusGraph('evidence-kinds').nodes.find((candidate) => candidate.id === id);
  assert.ok(node?.data.record, `${id} carries a record`);
  return node.data.record;
}

const validation: EvidenceValidation = {
  state: 'validated',
  attempts: [{ index: 1, ok: true, raw: '{"ok":true}' }],
};

const pairAnswer = {
  answer_type: 'evidence_bundle',
  dataset_version: 'ds20261017.0',
  condition: 'ln',
  pair: {
    src: { type: 'gene', id: 'g1', label: 'G1' },
    dst: { type: 'metabolite', id: 'm1', label: 'M1' },
  },
  direct: {
    status: 'available',
    total: 1,
    returned: 1,
    edges: [{
      edge_id: 'edge-1',
      src: { type: 'gene', id: 'g1' },
      dst: { type: 'metabolite', id: 'm1' },
      evidence: { stat_name: 'spearman_rho', stat_value: -0.31, direction: '-', n_eff: 94, p_raw: 0.001, p_adj: 0.004 },
    }],
  },
  confounder: {
    status: 'available',
    confounder: { type: 'metabolite', id: 'm2' },
    rho: -0.12,
    n: 94,
    ci_low: -0.2,
    ci_high: -0.04,
    outcome: 'yield',
    hypothesis_id: 'H-1',
    revision: 2,
  },
  family: { status: 'available', q_value: 0.04, family_size: 20, q_batch: 'batch-1', q_outcome: 'yield' },
};

function turnRecord(turn: number, answer: Record<string, any> = pairAnswer, branch?: string): EvidenceRecord {
  return recordFromAnswer(answer, '{"ok":true}', validation, {
    sessionId: 'sess-1',
    turn,
    ...(branch === undefined ? {} : { branch }),
  });
}

function entry(record: EvidenceRecord, nodeId: string, at: string | null = null) {
  return { record, meta: { nodeId, projectId: 'p1', projectName: 'Canvas', at } };
}

test('four turns of one answer share a findingKey but keep distinct record ids', () => {
  const records = [1, 2, 3, 4].map((turn) => turnRecord(turn));
  const keys = new Set(records.map((record) => record.findingKey ?? findingKeyFor(record)));
  assert.equal(keys.size, 1, 'retries group under one key');
  assert.equal(new Set(records.map((record) => record.id)).size, 4, 'each turn keeps its own id');
  assert.deepEqual(records.map((record) => record.turn), [1, 2, 3, 4]);
  assert.equal(records.every((record) => record.attemptCount === 1), true);
  assert.equal(records[0].id.endsWith('_t1'), true);
  assert.equal(records[3].id.endsWith('_t4'), true);
});

test('a branch outranks the parent turn for identity', () => {
  const left = turnRecord(1, pairAnswer, 'branch-left');
  const right = turnRecord(1, pairAnswer, 'branch-right');
  assert.notEqual(left.id, right.id);
  assert.equal(left.findingKey, right.findingKey);
  assert.equal(left.branch, 'branch-left');
  assert.equal(left.provenance.branch, 'branch-left');
});

test('four turns of two findings become two groups with per-turn attempts kept', () => {
  const second = structuredClone(pairAnswer);
  second.pair.dst = { type: 'metabolite', id: 'm9', label: 'M9' };
  second.direct.edges[0].dst = { type: 'metabolite', id: 'm9' };
  const groups = evidenceFindingGroups([
    entry(turnRecord(1), 'n1', '2026-10-20T09:00:00.000Z'),
    entry(turnRecord(1, second), 'n2', '2026-10-20T09:10:00.000Z'),
    entry(turnRecord(2), 'n3', '2026-10-20T09:20:00.000Z'),
    entry(turnRecord(2, second), 'n4', '2026-10-20T09:30:00.000Z'),
  ]);
  assert.equal(groups.length, 2, 'two findings, not four nodes');
  assert.equal(groups.reduce((sum, group) => sum + group.turns, 0), 4);
  assert.equal(groups.every((group) => group.turns === 2 && group.attempts === 2 && group.failures === 0), true);
  assert.deepEqual(groups.map((group) => group.rows.map((row) => row.turn)), [[1, 2], [1, 2]]);
  assert.equal(groups.every((group) => group.records.length === 2), true);
});

test('one collection finding is not merged with a different edge on the same subject', () => {
  const left = recordOf('ek-relations');
  const right = recordOf('ek-bootstrap');
  const groups = evidenceFindingGroups([entry(left, 'n1'), entry(right, 'n2')]);
  assert.equal(groups.length, 2, 'edge identity keeps two entity_relations findings apart');
});

test('module pair prints split sample sizes; module scope prints tested', () => {
  const pair = structuredClone(recordOf('ek-module-pair'));
  pair.payload.n_holdout = 91;
  pair.payload.n_discovery = 114;
  if (pair.stats) pair.stats.nEff = 91;
  const pairAnatomy = evidenceAnatomy(pair);
  assert.equal(pairAnatomy.primary.nEffLabel, 'n（holdout / discovery）');
  assert.equal(pairAnatomy.primary.nEffText, '91 / 114');
  assert.equal(pairAnatomy.primary.note, 'estimate / p 取 holdout；discovery 见核验行');

  const scope = evidenceAnatomy(recordOf('ek-module-summary'));
  assert.equal(scope.primary.nEffLabel, 'n（tested）');
  assert.equal(scope.primary.nEffText, '20');
});

test('a not_found primary band is a negative finding, not a missing statistic', () => {
  const notFound = structuredClone(pairAnswer);
  notFound.direct = { status: 'not_found', total: 0, returned: 0, edges: [] };
  const anatomy = evidenceAnatomy(recordFromAnswer(notFound, '{}', validation, { turn: 1 }));
  assert.equal(anatomy.primary.available, false);
  assert.equal(anatomy.primary.negative?.headline, '未找到直接关系');
  assert.match(anatomy.primary.negative?.searchedText ?? '', /total 0/);
  assert.equal(anatomy.primary.confidenceReasons[0], '负结果，未计算统计置信度');
});

test('an empty relation publication does not assert a dataset query found nothing', () => {
  const answer = {
    answer_type: 'entity_relations',
    dataset_version: 'ds20261017.0',
    entity: { type: 'gene', id: 'g1', label: 'G1' },
    relations: [],
  };
  const anatomy = evidenceAnatomy(recordFromAnswer(answer, '{}', validation, { turn: 1 }));
  assert.equal(anatomy.primary.negative?.headline, '本卡选登 0 条关系');
  assert.match(anatomy.primary.negative?.detail ?? '', /选登数不等于查询匹配数或返回数/);
});
