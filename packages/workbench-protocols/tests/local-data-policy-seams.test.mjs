import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CAPTURE_FILTER_DECISIONS,
  DEFAULT_CAPTURE_FILTER_HOOK,
  DEFAULT_READ_POLICY_HOOK,
  DEFAULT_STORAGE_CODEC,
  PLAINTEXT_STORAGE_CODEC,
  READ_POLICY_DECISIONS,
  applyCaptureFilter,
  createLocalDataPolicySeams,
  evaluateReadPolicy,
  resolveStorageCodec,
} from '../src/local-data-policy-seams.mjs';

test('default ADR-0041 policy seams allow reads, pass plaintext through, and keep captures without side effects', async () => {
  assert.deepEqual(READ_POLICY_DECISIONS, ['allow', 'deny', 'ask']);
  assert.deepEqual(CAPTURE_FILTER_DECISIONS, ['keep', 'drop', 'redact']);
  assert.equal(DEFAULT_STORAGE_CODEC, PLAINTEXT_STORAGE_CODEC);
  assert.equal(PLAINTEXT_STORAGE_CODEC.codecId, 'plaintext-v1');

  const seams = createLocalDataPolicySeams();
  assert.equal(Object.isFrozen(seams), true);
  assert.equal(seams.readPolicy, DEFAULT_READ_POLICY_HOOK);
  assert.equal(seams.storageCodec, PLAINTEXT_STORAGE_CODEC);
  assert.equal(seams.captureFilter, DEFAULT_CAPTURE_FILTER_HOOK);

  // Default ReadPolicyHook allows any local read context without mutating it
  const readCtx = Object.freeze({
    sourceKind: 'desktop-timeline-memory',
    appId: 'org.zotero.zotero',
    appName: 'Zotero',
    resourceId: 'entry-101',
    timeRange: { start: '2026-12-19T09:00:00Z', end: '2026-12-19T09:30:00Z' },
    sessionId: 'sess-1',
  });
  const readVerdict = await evaluateReadPolicy(seams.readPolicy, readCtx);
  assert.deepEqual(readVerdict, { decision: 'allow' });
  assert.deepEqual(await evaluateReadPolicy(undefined, readCtx), { decision: 'allow' });

  // Default StorageCodec passes text and binary frames through verbatim
  assert.equal(await seams.storageCodec.encodeText('hello 禾络'), 'hello 禾络');
  assert.equal(await seams.storageCodec.decodeText('hello 禾络'), 'hello 禾络');
  const rawBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
  const encodedBytes = await seams.storageCodec.encodeBytes(rawBytes);
  const decodedBytes = await seams.storageCodec.decodeBytes(encodedBytes);
  assert.deepEqual(decodedBytes, rawBytes);

  // Default CaptureFilterHook keeps candidates intact
  const candidate = Object.freeze({
    sourceKind: 'desktop-timeline-memory',
    appName: 'Preview',
    windowTitle: 'paper.pdf',
    text: 'Figure 2 shows significant divergence (p = 0.003).',
    capturedAt: '2026-12-19T09:15:00Z',
  });
  const filterVerdict = await applyCaptureFilter(seams.captureFilter, candidate);
  assert.deepEqual(filterVerdict, {
    decision: 'keep',
    text: 'Figure 2 shows significant divergence (p = 0.003).',
  });
});

test('injected ReadPolicyHook, StorageCodec, and CaptureFilterHook deterministically gate reads, transform persistence, and filter captures without changing caller code', async () => {
  // Simulated business service consuming only the generic policy seam bundle
  async function runSamplePipeline(seams, { captureCandidate, readContext }) {
    const filtered = await applyCaptureFilter(seams.captureFilter, captureCandidate);
    if (filtered.decision === 'drop') {
      return { stored: false, reason: filtered.reason ?? 'dropped' };
    }
    const textToStore = filtered.decision === 'redact' ? (filtered.text ?? '') : (captureCandidate.text ?? '');
    const storedText = await seams.storageCodec.encodeText(textToStore, { purpose: 'timeline-text' });
    const storedFrame = await seams.storageCodec.encodeBytes(new Uint8Array([1, 2, 3, 4]), { purpose: 'timeline-frame' });

    const policy = await evaluateReadPolicy(seams.readPolicy, readContext);
    if (policy.decision !== 'allow') {
      return { stored: true, storedText, storedFrame, readBlocked: true, policy };
    }
    return {
      stored: true,
      storedText,
      storedFrame,
      readBlocked: false,
      loadedText: await seams.storageCodec.decodeText(storedText, { purpose: 'timeline-text' }),
      loadedFrame: await seams.storageCodec.decodeBytes(storedFrame, { purpose: 'timeline-frame' }),
    };
  }

  // Custom reversible XOR codec proving encryption seam works transparently
  const xorCodec = {
    codecId: 'test-xor-v1',
    encodeText: async (plain) => Buffer.from(plain, 'utf8').toString('base64'),
    decodeText: async (stored) => Buffer.from(stored, 'base64').toString('utf8'),
    encodeBytes: async (bytes) => Uint8Array.from(bytes, (b) => b ^ 0x5a),
    decodeBytes: async (bytes) => Uint8Array.from(bytes, (b) => b ^ 0x5a),
  };

  const customSeams = createLocalDataPolicySeams({
    readPolicy: {
      async evaluate(ctx) {
        if (ctx.appName === 'RestrictedApp') {
          return { decision: 'deny', reason: 'policy_blocked_app', policyId: 'enterprise-1' };
        }
        if (ctx.sourceKind === 'sensitive-audit') {
          return { decision: 'ask', reason: 'requires_human_approval', policyId: 'enterprise-2' };
        }
        return { decision: 'allow' };
      },
    },
    storageCodec: xorCodec,
    captureFilter: {
      async filter(candidate) {
        if (candidate.appName === '1Password') {
          return { decision: 'drop', reason: 'password_manager', ruleId: 'drop-vault' };
        }
        if (typeof candidate.text === 'string' && candidate.text.includes('TOKEN-1234')) {
          return {
            decision: 'redact',
            text: candidate.text.replace(/TOKEN-\d+/g, '[REDACTED]'),
            reason: 'token_redacted',
            ruleId: 'redact-token',
          };
        }
        return { decision: 'keep', text: candidate.text };
      },
    },
  });

  // 1. Capture filter drops password manager entry before storage
  const dropped = await runSamplePipeline(customSeams, {
    captureCandidate: { appName: '1Password', text: 'master secret' },
    readContext: { sourceKind: 'desktop-timeline-memory', appName: '1Password' },
  });
  assert.deepEqual(dropped, { stored: false, reason: 'password_manager' });

  // 2. Capture filter redacts token, StorageCodec encodes/decodes transparently, ReadPolicy allows
  const redacted = await runSamplePipeline(customSeams, {
    captureCandidate: { appName: 'Terminal', text: 'export KEY=TOKEN-1234' },
    readContext: { sourceKind: 'desktop-timeline-memory', appName: 'Terminal' },
  });
  assert.equal(redacted.stored, true);
  assert.equal(redacted.readBlocked, false);
  assert.notEqual(redacted.storedText, 'export KEY=[REDACTED]', 'custom codec must transform stored text');
  assert.equal(redacted.loadedText, 'export KEY=[REDACTED]');
  assert.deepEqual(redacted.storedFrame, new Uint8Array([1 ^ 0x5a, 2 ^ 0x5a, 3 ^ 0x5a, 4 ^ 0x5a]));
  assert.deepEqual(redacted.loadedFrame, new Uint8Array([1, 2, 3, 4]));

  // 3. ReadPolicy blocks restricted app deterministically
  const blocked = await runSamplePipeline(customSeams, {
    captureCandidate: { appName: 'RestrictedApp', text: 'internal chart' },
    readContext: { sourceKind: 'desktop-timeline-memory', appName: 'RestrictedApp' },
  });
  assert.equal(blocked.readBlocked, true);
  assert.deepEqual(blocked.policy, {
    decision: 'deny',
    reason: 'policy_blocked_app',
    policyId: 'enterprise-1',
  });

  // 4. ReadPolicy can request approval ('ask')
  const asked = await evaluateReadPolicy(customSeams.readPolicy, {
    sourceKind: 'sensitive-audit',
    appName: 'Browser',
  });
  assert.deepEqual(asked, {
    decision: 'ask',
    reason: 'requires_human_approval',
    policyId: 'enterprise-2',
  });
});

test('custom policy hooks fail closed on thrown errors or malformed verdicts and invalid codecs are rejected', async () => {
  const throwingReadHook = {
    evaluate() {
      throw new Error('policy engine unreachable');
    },
  };
  const malformedReadHook = {
    evaluate() {
      return { decision: 'bypass' };
    },
  };
  const errRead = await evaluateReadPolicy(throwingReadHook, { sourceKind: 'desktop-timeline-memory' });
  assert.equal(errRead.decision, 'deny');
  const badRead = await evaluateReadPolicy(malformedReadHook, { sourceKind: 'desktop-timeline-memory' });
  assert.equal(badRead.decision, 'deny');

  const throwingCaptureHook = {
    filter() {
      throw new Error('regex timeout');
    },
  };
  const malformedCaptureHook = {
    filter() {
      return { decision: 'unknown' };
    },
  };
  assert.equal((await applyCaptureFilter(throwingCaptureHook, { text: 'abc' })).decision, 'drop');
  assert.equal((await applyCaptureFilter(malformedCaptureHook, { text: 'abc' })).decision, 'drop');

  // dropKeyframe boolean is preserved; malformed non-boolean dropKeyframe fails closed
  const dropKfVerdict = await applyCaptureFilter(
    { filter: () => ({ decision: 'redact', text: '[REDACTED]', dropKeyframe: true, ruleId: 'strip-frame' }) },
    { sourceKind: 'desktop-timeline-memory', text: 'secret frame' },
  );
  assert.deepEqual(dropKfVerdict, {
    decision: 'redact',
    text: '[REDACTED]',
    dropKeyframe: true,
    ruleId: 'strip-frame',
  });
  const keepKfVerdict = await applyCaptureFilter(
    { filter: () => ({ decision: 'redact', text: '[REDACTED]', dropKeyframe: false }) },
    { sourceKind: 'desktop-timeline-memory', text: 'redacted text only' },
  );
  assert.deepEqual(keepKfVerdict, {
    decision: 'redact',
    text: '[REDACTED]',
    dropKeyframe: false,
  });
  const badDropKfVerdict = await applyCaptureFilter(
    { filter: () => ({ decision: 'redact', text: '[REDACTED]', dropKeyframe: 'yes' }) },
    { sourceKind: 'desktop-timeline-memory', text: 'malformed flag' },
  );
  assert.equal(badDropKfVerdict.decision, 'drop');
  assert.equal(badDropKfVerdict.reason, 'invalid_capture_filter_verdict');

  assert.throws(() => resolveStorageCodec({ codecId: 'broken' }), TypeError);
});
