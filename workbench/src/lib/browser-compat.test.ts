import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import test from 'node:test';
import { cleanInvitationUrl, contentSha256, installUuidFallback } from './browser-compat.ts';

test('invitation cleanup removes only HTTP userinfo and retains the canvas URL', () => {
  assert.equal(cleanInvitationUrl('https://viewer:invite-code@workbench.example/?keep=1#td-view=abc'), 'https://workbench.example/?keep=1#td-view=abc');
  assert.equal(cleanInvitationUrl('http://dev.local:3080/?keep=1'), 'http://dev.local:3080/?keep=1');
});

test('plain HTTP SHA-256 matches native hashes without a SubtleCrypto provider', async () => {
  const plain = { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) } as Crypto;
  for (const text of ['', 'abc', '中文🌾\u0000\ud800', 'x'.repeat(1_000_000)]) {
    const expected = createHash('sha256').update(text).digest('hex');
    assert.equal(await contentSha256(text, plain), expected);
    assert.equal(await contentSha256(text), expected);
  }
  assert.equal(plain.subtle, undefined);
});

test('HTTP UUID fallback preserves random bytes and sets RFC version and variant bits', () => {
  const provider = { getRandomValues: (bytes: Uint8Array) => { bytes.set(Array.from({ length: 16 }, (_, i) => i)); return bytes; } } as unknown as Crypto;
  installUuidFallback(provider);
  assert.equal(provider.randomUUID(), '00010203-0405-4607-8809-0a0b0c0d0e0f');
  const installed = provider.randomUUID;
  installUuidFallback(provider);
  assert.equal(provider.randomUUID, installed);
});
