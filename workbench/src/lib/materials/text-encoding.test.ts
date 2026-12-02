import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  countLinesInText,
  decodeTextBytes,
  detectTextEncoding,
  formatEncodingDisplayLabel,
  isProbablyBinaryBytes,
} from './text-encoding.ts';

function encodeUtf16Le(text: string, withBom = false): Uint8Array {
  const offset = withBom ? 2 : 0;
  const out = new Uint8Array(offset + text.length * 2);
  if (withBom) {
    out[0] = 0xff;
    out[1] = 0xfe;
  }
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out[offset + i * 2] = code & 0xff;
    out[offset + i * 2 + 1] = (code >> 8) & 0xff;
  }
  return out;
}

function encodeUtf16Be(text: string, withBom = false): Uint8Array {
  const offset = withBom ? 2 : 0;
  const out = new Uint8Array(offset + text.length * 2);
  if (withBom) {
    out[0] = 0xfe;
    out[1] = 0xff;
  }
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out[offset + i * 2] = (code >> 8) & 0xff;
    out[offset + i * 2 + 1] = code & 0xff;
  }
  return out;
}

test('detectTextEncoding and decodeTextBytes handle UTF-8 with and without BOM', () => {
  const raw = new TextEncoder().encode('样本,根长\nS01,12.5\n');
  const plain = decodeTextBytes(raw);
  assert.equal(plain.encoding, 'utf-8');
  assert.equal(plain.isUtf8, true);
  assert.equal(plain.hasBom, false);
  assert.equal(plain.truncated, false);
  assert.equal(plain.text, '样本,根长\nS01,12.5\n');

  const withBom = new Uint8Array(3 + raw.byteLength);
  withBom.set([0xef, 0xbb, 0xbf], 0);
  withBom.set(raw, 3);
  const bomResult = decodeTextBytes(withBom);
  assert.equal(bomResult.encoding, 'utf-8-bom');
  assert.equal(bomResult.isUtf8, true);
  assert.equal(bomResult.hasBom, true);
  assert.equal(bomResult.text, '样本,根长\nS01,12.5\n');
  assert.equal(bomResult.text.startsWith('\uFEFF'), false);
});

test('decodeTextBytes detects and decodes UTF-16LE and UTF-16BE (BOM and BOM-less)', () => {
  const sample = 'gene,root_length\nZm01,14.2\n';

  const leBom = decodeTextBytes(encodeUtf16Le(sample, true));
  assert.equal(leBom.encoding, 'utf-16le');
  assert.equal(leBom.isUtf8, false);
  assert.equal(leBom.hasBom, true);
  assert.equal(leBom.text, sample);

  const beBom = decodeTextBytes(encodeUtf16Be(sample, true));
  assert.equal(beBom.encoding, 'utf-16be');
  assert.equal(beBom.isUtf8, false);
  assert.equal(beBom.hasBom, true);
  assert.equal(beBom.text, sample);

  const leNoBom = decodeTextBytes(encodeUtf16Le(sample, false));
  assert.equal(leNoBom.encoding, 'utf-16le');
  assert.equal(leNoBom.isUtf8, false);
  assert.equal(leNoBom.hasBom, false);
  assert.equal(leNoBom.text, sample);

  const beNoBom = decodeTextBytes(encodeUtf16Be(sample, false));
  assert.equal(beNoBom.encoding, 'utf-16be');
  assert.equal(beNoBom.isUtf8, false);
  assert.equal(beNoBom.hasBom, false);
  assert.equal(beNoBom.text, sample);
});

test('decodeTextBytes detects and decodes GBK and GB18030 Chinese byte streams', () => {
  // GBK bytes for: "样本,根长\n玉米,12.5"
  // 样=D1 F9, 本=B1 BE, 根=B8 F9, 长=B3 A4, 玉=D3 F1, 米=C3 D7
  const gbkBytes = new Uint8Array([
    0xd1, 0xf9, 0xb1, 0xbe, 0x2c, 0xb8, 0xf9, 0xb3, 0xa4, 0x0a,
    0xd3, 0xf1, 0xc3, 0xd7, 0x2c, 0x31, 0x32, 0x2e, 0x35,
  ]);
  const gbk = decodeTextBytes(gbkBytes);
  assert.equal(gbk.encoding, 'gbk');
  assert.equal(gbk.isUtf8, false);
  assert.equal(gbk.text, '样本,根长\n玉米,12.5');

  // GB18030 4-byte sequence for U+20000 (𠀀 = 95 32 82 36) combined with GBK Chinese "样本"
  const gb18030Bytes = new Uint8Array([
    0xd1, 0xf9, 0xb1, 0xbe, 0x3a, 0x95, 0x32, 0x82, 0x36,
  ]);
  const gb18030 = decodeTextBytes(gb18030Bytes);
  assert.equal(gb18030.encoding, 'gb18030');
  assert.equal(gb18030.isUtf8, false);
  assert.equal(gb18030.text, '样本:\u{20000}');
});

test('decodeTextBytes handles bounded slices without misdetecting split multi-byte UTF-8 characters', () => {
  // Each Chinese char is 3 bytes in UTF-8: "玉米低氮实验结果" = 24 bytes.
  const full = new TextEncoder().encode('玉米低氮实验结果');
  // Cutting at 10 bytes splits the 4th character ("氮") mid-sequence.
  const sliced = decodeTextBytes(full, { maxBytes: 10 });
  assert.equal(sliced.encoding, 'utf-8');
  assert.equal(sliced.isUtf8, true);
  assert.equal(sliced.truncated, true);
  assert.equal(sliced.text, '玉米低');
  assert.equal(sliced.text.includes('\uFFFD'), false);

  // Also works when caller passes an already-truncated byte chunk with sourceTruncated: true.
  const preSliced = decodeTextBytes(full.subarray(0, 11), { sourceTruncated: true });
  assert.equal(preSliced.encoding, 'utf-8');
  assert.equal(preSliced.truncated, true);
  assert.equal(preSliced.text, '玉米低');
});

test('isProbablyBinaryBytes distinguishes PNG/binary payloads from UTF-16 and UTF-8 text', () => {
  const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  assert.equal(isProbablyBinaryBytes(pngHeader), true);

  const utf16 = encodeUtf16Le('line1\nline2\n', true);
  const detectedUtf16 = detectTextEncoding(utf16);
  assert.equal(isProbablyBinaryBytes(utf16, detectedUtf16), false);

  const utf8 = new TextEncoder().encode('Hello 世界\n第二行');
  assert.equal(isProbablyBinaryBytes(utf8), false);
});

test('countLinesInText and formatEncodingDisplayLabel produce consistent skeleton metadata', () => {
  assert.equal(countLinesInText(''), 0);
  assert.equal(countLinesInText('single'), 1);
  assert.equal(countLinesInText('a\nb\n'), 2);
  assert.equal(countLinesInText('a\r\nb\r\nc'), 3);

  assert.equal(formatEncodingDisplayLabel('utf-8'), undefined);
  assert.equal(formatEncodingDisplayLabel('utf-8-bom'), undefined);
  assert.equal(formatEncodingDisplayLabel('gbk'), 'GBK');
  assert.equal(formatEncodingDisplayLabel('gb18030'), 'GB18030');
  assert.equal(formatEncodingDisplayLabel('utf-16le'), 'UTF-16 LE');
  assert.equal(formatEncodingDisplayLabel('utf-16be'), 'UTF-16 BE');
});
