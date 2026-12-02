import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  OoxmlZipError,
  collectText,
  findChildren,
  findDescendants,
  findFirstChild,
  getZipEntry,
  hasOle2Magic,
  inferImageMimeType,
  parseRelationships,
  parseXmlDocument,
  readZipEntries,
  resolveZipRelativePath,
} from './ooxml-zip.ts';
import { buildTestZip } from './ooxml-test-zip.ts';

test('readZipEntries unpacks deflate and store archives from ArrayBuffer and Uint8Array with case-insensitive lookup', async () => {
  for (const method of [8, 0] as const) {
    const buf = await buildTestZip({
      'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Hello</w:t></w:r></w:p></w:body></w:document>',
      'word/media/Image1.PNG': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    }, { method });

    const fromBuf = await readZipEntries(buf);
    const fromU8 = await readZipEntries(new Uint8Array(buf));
    assert.equal(fromBuf.size, 2);
    assert.equal(fromU8.size, 2);
    assert.ok(getZipEntry(fromBuf, 'word/document.xml'));
    assert.ok(getZipEntry(fromBuf, 'word/media/image1.png'), 'case-insensitive fallback lookup');
  }
});

test('readZipEntries rejects OLE2 binary, encrypted ZIP/OOXML, Zip Bomb limits, unsupported method, and corrupt input with neutral messages', async () => {
  const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
  assert.equal(hasOle2Magic(ole2), true);
  await assert.rejects(
    readZipEntries(ole2),
    (err: unknown) => err instanceof OoxmlZipError && err.code === 'ole2-legacy' && !err.message.includes('表格'),
  );

  const encFlagZip = await buildTestZip({ 'word/document.xml': '<w:document/>' }, { method: 0, flags: 0x0001 });
  await assert.rejects(
    readZipEntries(encFlagZip),
    (err: unknown) => err instanceof OoxmlZipError && err.code === 'encrypted' && /密码保护/.test(err.message) && !err.message.includes('表格'),
  );

  const encPkgZip = await buildTestZip({ EncryptionInfo: 'info', EncryptedPackage: 'secret' }, { method: 0 });
  await assert.rejects(
    readZipEntries(encPkgZip),
    (err: unknown) => err instanceof OoxmlZipError && err.code === 'encrypted' && /密码保护/.test(err.message),
  );

  // Zip Bomb: single entry exceeds maxEntryBytes (deflated stream check even if header is spoofed)
  const bigChunk = 'A'.repeat(4096);
  const bombZip = await buildTestZip({ 'word/document.xml': bigChunk }, { method: 8, spoofUncompressedSize: 100 });
  await assert.rejects(
    readZipEntries(bombZip, { maxEntryBytes: 1024, maxTotalBytes: 8192 }),
    (err: unknown) => err instanceof OoxmlZipError && err.code === 'zip-bomb' && !err.message.includes('表格'),
  );

  // Zip Bomb: total archive decompressed bytes exceed maxTotalBytes
  const multiZip = await buildTestZip({
    'ppt/slides/slide1.xml': 'B'.repeat(800),
    'ppt/slides/slide2.xml': 'C'.repeat(800),
  }, { method: 8 });
  await assert.rejects(
    readZipEntries(multiZip, { maxEntryBytes: 1024, maxTotalBytes: 1200 }),
    (err: unknown) => err instanceof OoxmlZipError && err.code === 'zip-bomb',
  );

  // Unsupported compression method
  const badMethodZip = await buildTestZip({ 'a.xml': '<a/>' }, { method: 99 });
  await assert.rejects(
    readZipEntries(badMethodZip),
    (err: unknown) => err instanceof OoxmlZipError && err.code === 'unsupported-compression' && !err.message.includes('表格'),
  );

  // Corrupt archive
  await assert.rejects(
    readZipEntries(new TextEncoder().encode('not-a-zip')),
    (err: unknown) => err instanceof OoxmlZipError && err.code === 'corrupted' && /无效或已损坏/.test(err.message) && !err.message.includes('表格'),
  );
});

test('XML helpers, relative path resolution, relationships, and safe image MIME detection handle OOXML conventions safely', () => {
  const xmlBytes = new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <w:body>
        <w:p><w:r><w:t xml:space="preserve"> Alpha &amp; &#x4E2D;&#99999999; </w:t></w:r><w:del><w:r><w:t>deleted</w:t></w:r></w:del><w:hyperlink r:id="rId2"><w:r><w:t>Link</w:t></w:r></w:hyperlink></w:p>
      </w:body>
    </w:document>`);

  const root = parseXmlDocument(xmlBytes);
  assert.equal(root.tag, 'document');
  const body = findFirstChild(root, 'body')!;
  const p = findChildren(body, 'p')[0];
  assert.equal(collectText(p, new Set(['del'])), ' Alpha & 中 Link');
  const links = findDescendants(root, 'hyperlink');
  assert.equal(links.length, 1);
  assert.equal(links[0].attrs['r:id'], 'rId2');

  assert.equal(resolveZipRelativePath('ppt/slides/', '../media/image1.png'), 'ppt/media/image1.png');
  assert.equal(resolveZipRelativePath('word/', '/word/media/pic.jpg'), 'word/media/pic.jpg');
  assert.equal(resolveZipRelativePath('word/', 'media/pic.jpg'), 'word/media/pic.jpg');
  assert.equal(resolveZipRelativePath('ppt/slides/', '../../../etc/passwd'), '');

  const relsBytes = new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>
    <Relationships>
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/photo.png"/>
      <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org" TargetMode="External"/>
    </Relationships>`);
  const entries = new Map<string, Uint8Array>([['ppt/slides/_rels/slide1.xml.rels', relsBytes]]);
  const rels = parseRelationships(entries, 'ppt/slides/_rels/slide1.xml.rels', 'ppt/slides/');
  assert.equal(rels.get('rId1')?.resolvedPath, 'ppt/media/photo.png');
  assert.equal(rels.get('rId1')?.isExternal, false);
  assert.equal(rels.get('rId2')?.isExternal, true);
  assert.equal(rels.get('rId2')?.resolvedPath, '');

  assert.equal(inferImageMimeType('word/media/pic.PNG'), 'image/png');
  assert.equal(inferImageMimeType('word/media/pic.jpg'), 'image/jpeg');
  assert.equal(inferImageMimeType('word/media/vector.emf'), null);
  assert.equal(inferImageMimeType('word/media/scripted.svg'), null);
  assert.equal(
    inferImageMimeType('word/media/noext', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    'image/png',
  );
});
