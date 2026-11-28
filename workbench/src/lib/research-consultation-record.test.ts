import test from 'node:test';
import assert from 'node:assert/strict';
import type { ConsultationReceipt } from '../../../packages/workbench-protocols/src/research-consultation-schema.mjs';
import { consultationCaptureId, consultationContext, decodeConsultationCapture, type ConsultationCapture } from './research-consultation-record.ts';

function receipt(): ConsultationReceipt {
  return { ok: true, protocol: 'research-consultation.v1', kind: 'research-consultation-receipt.v1',
    binding: { taskId: 'attempt', sessionId: 'session', requestId: 'rpc', userMessageId: 'user', turn: 1, turnSeq: 1, publicationCallId: 'finish:one/two' },
    result: { summary: '明确品种选择目标。', limitations: ['未读取数据库。', '没有公开来源。'], nextSteps: [
      { kind: 'consultation', label: '补充条件', goal: '描述播期。' },
      { kind: 'local_evidence', label: '本地证据', goal: '核对本地覆盖。' },
      { kind: 'public_source', label: '公开资料', goal: '提供公开 URL。' },
    ] }, validation: { schema: 'consultation-control-validation.v1', ok: true } };
}
function capture(): ConsultationCapture {
  const value = receipt();
  return { version: 1, identity: { projectId: 'project', requestNodeId: 'request', attemptId: 'attempt', sourceId: consultationCaptureId(value) }, receipt: value };
}

test('capture ids encode delimiters and distinguish separate native publications', () => {
  const first = receipt(), second = receipt();
  assert.equal(consultationCaptureId(first), 'consultation:session:finish%3Aone%2Ftwo');
  second.binding.publicationCallId = 'different';
  assert.notEqual(consultationCaptureId(first), consultationCaptureId(second));
});

test('capture decoding requires a valid receipt and exact derived source id', () => {
  const value = capture();
  assert.equal(decodeConsultationCapture(value), value);
  assert.equal(decodeConsultationCapture(JSON.parse(JSON.stringify(value)))?.receipt.result.summary, value.receipt.result.summary);
  for (const bad of [null, [], 'text', {}, { ...value, version: 2 }, { ...value, identity: [] },
    { ...value, identity: { ...value.identity, projectId: ' ' } },
    { ...value, identity: { ...value.identity, sourceId: 'foreign' } },
    { ...value, receipt: { ...value.receipt, validation: { schema: 'scientific-validation', ok: true } } },
    { ...value, receipt: { ...value.receipt, extra: true } }]) {
    assert.equal(decodeConsultationCapture(bad), undefined);
  }
});

test('capture-local unknown fields survive decoding without relaxing the receipt schema', () => {
  const value = { ...capture(), futureCapture: { keep: true }, identity: { ...capture().identity, futureIdentity: 'keep' } };
  assert.equal(decodeConsultationCapture(value), value);
});

test('selected consultation context preserves every summary, limitation and next step without mutating receipt', () => {
  const value = receipt(), before = structuredClone(value);
  const context = consultationContext(value);
  assert.match(context, /研究咨询 · 未经科学校验/);
  assert.match(context, /不是科学证据/);
  assert.match(context, /不构成执行授权/);
  assert.ok(context.includes(value.result.summary));
  for (const limitation of value.result.limitations) assert.ok(context.includes(limitation));
  for (const step of value.result.nextSteps) {
    assert.ok(context.includes(step.label));
    assert.ok(context.includes(step.goal));
  }
  assert.match(context, /查询本地证据/);
  assert.match(context, /研究公开来源/);
  assert.deepEqual(value, before);
});
