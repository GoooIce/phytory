import { test } from 'node:test';
import assert from 'node:assert/strict';
import { corpusGraph } from '../corpus.ts';
import {
  SensitiveAuditError,
  AuditHashUnavailableError,
  assertAuditExportAllowed,
  buildAuditBundle,
  canonicalJson,
  scanSensitivePaths,
  verifyAuditBundle,
} from './audit.ts';
import type { EvidenceRecord } from './types.ts';

function liveRecord(): EvidenceRecord {
  const node = corpusGraph('evidence-kinds').nodes.find((candidate) => candidate.id === 'ek-relations');
  assert.ok(node?.data.record);
  return structuredClone(node.data.record);
}

test('the audit bundle is SHA-256 signed and independently verifiable', async () => {
  const bundle = await buildAuditBundle(liveRecord(), {
    createdAt: '2026-10-25T00:00:00.000Z',
    node: { id: 'n1', question: 'q', response: 'r' },
  });
  assert.equal(bundle.schema, 'genieyumi.workbench.evidence-audit/1');
  assert.equal(bundle.hashAlgorithm, 'SHA-256');
  assert.match(bundle.hash, /^[0-9a-f]{64}$/);
  assert.equal(bundle.id, `audit_${bundle.hash.slice(0, 16)}`);
  assert.equal(bundle.privacy.sensitivePathScan.status, 'clean');
  const verified = await verifyAuditBundle(bundle);
  assert.equal(verified.ok, true, JSON.stringify(verified));
  assert.equal(verified.idMatchesHash, true);
});

test('the same canonical body hashes the same regardless of key order', async () => {
  assert.equal(
    canonicalJson({ b: 1, a: [{ d: 2, c: undefined, e: 3 }] }),
    canonicalJson({ a: [{ e: 3, d: 2 }], b: 1 }),
  );
  const first = await buildAuditBundle(liveRecord(), { createdAt: '2026-10-25T00:00:00.000Z' });
  const second = await buildAuditBundle(liveRecord(), { createdAt: '2026-10-25T00:00:00.000Z' });
  assert.equal(first.hash, second.hash);
});

test('a tampered audit bundle fails verification', async () => {
  const bundle = await buildAuditBundle(liveRecord(), { createdAt: '2026-10-25T00:00:00.000Z' });
  const tampered = structuredClone(bundle);
  tampered.record.summary = 'tampered finding';
  const verified = await verifyAuditBundle(tampered);
  assert.equal(verified.ok, false);
  assert.equal(verified.reason, 'hash_mismatch');
  assert.notEqual(verified.actualHash, verified.expectedHash);
});

test('absolute paths are reported by field path and never rewritten', async () => {
  const record = liveRecord();
  record.raw = 'trace wrote /Users/operator/secret.txt';
  if (record.validation?.attempts[0]) record.validation.attempts[0].raw = 'file:///home/operator/answer.json';
  const findings = scanSensitivePaths(record);
  assert.equal(findings.some((finding) => finding.path === 'raw' && finding.pattern === '/Users/'), true);
  assert.equal(findings.some((finding) => finding.path.includes('validation.attempts[0].raw') && finding.pattern === 'file://'), true);

  const blocked = await buildAuditBundle(record, { createdAt: '2026-10-25T00:00:00.000Z' });
  assert.equal(blocked.privacy.sensitivePathScan.status, 'found');
  assert.equal(blocked.privacy.sensitivePathScan.findings.length >= 2, true);
  assert.throws(() => assertAuditExportAllowed(blocked), SensitiveAuditError);
  assert.equal((blocked.record.raw ?? '').includes('/Users/operator/secret.txt'), true, 'evidence text is not rewritten');

  const acknowledged = await buildAuditBundle(record, {
    createdAt: '2026-10-25T00:00:00.000Z',
    acknowledgeSensitivePaths: true,
  });
  assert.equal(acknowledged.privacy.sensitivePathScan.status, 'acknowledged');
  assert.equal((await verifyAuditBundle(acknowledged)).ok, true);
});

test('windows user and UNC paths are scanned too', () => {
  const findings = scanSensitivePaths({
    model: 'C:\\Users\\operator\\evidence.json',
    trace: '\\\\build-host\\Users\\operator\\cache',
  });
  assert.deepEqual(findings.map((finding) => finding.pattern).sort(), ['Windows UNC user path', 'Windows user path']);
});

test('a non-SHA-256 audit file is not audit grade', async () => {
  const bundle = await buildAuditBundle(liveRecord(), { createdAt: '2026-10-25T00:00:00.000Z' });
  const legacy = { ...bundle, hashAlgorithm: 'FNV-1a-32' };
  const verified = await verifyAuditBundle(legacy);
  assert.equal(verified.ok, false);
  assert.equal(verified.reason, 'not_audit_grade');
});

test('HTTP audit export preserves native canonical hashes and still detects tampering without SubtleCrypto', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const options = { createdAt: '2026-10-25T00:00:00.000Z' };
  const native = await buildAuditBundle(liveRecord(), options);
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: {} });
  t.after(() => { if (original) Object.defineProperty(globalThis, 'crypto', original); else Reflect.deleteProperty(globalThis, 'crypto'); });
  const plain = await buildAuditBundle(liveRecord(), options);
  assert.equal(plain.hash, native.hash);
  assert.equal((await verifyAuditBundle(plain)).ok, true);
  plain.record.summary = 'tampered HTTP finding';
  assert.equal((await verifyAuditBundle(plain)).reason, 'hash_mismatch');
});

test('an actual hashing failure never produces or validates an audit hash', async t => {
  const bundle = await buildAuditBundle(liveRecord(), { createdAt: '2026-10-25T00:00:00.000Z' });
  const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { subtle: { digest: async () => { throw new Error('digest failed'); } } } });
  t.after(() => { if (original) Object.defineProperty(globalThis, 'crypto', original); else Reflect.deleteProperty(globalThis, 'crypto'); });
  await assert.rejects(buildAuditBundle(liveRecord()), AuditHashUnavailableError);
  const result = await verifyAuditBundle(bundle);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'hash_unavailable');
  assert.equal(result.actualHash, null);
});
