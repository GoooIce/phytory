import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createZipArchive,
  parseZipArchive,
} from '../src/domain-packs/zip-archive.mjs';

test('createZipArchive + parseZipArchive round-trips pure text and binary assets cleanly', () => {
  const zipBuf = createZipArchive([
    { path: 'manifest.json', content: Buffer.from('{"packId":"demo"}\n', 'utf8') },
    { path: 'sidecar/app.py', content: Buffer.from('print("ok")\n', 'utf8'), mode: 0o755 },
    { path: 'panel/index.html', content: Buffer.from('<!doctype html><html></html>', 'utf8') },
  ]);

  const entries = parseZipArchive(zipBuf);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].path, 'manifest.json');
  assert.equal(entries[0].content.toString('utf8'), '{"packId":"demo"}\n');
  assert.equal(entries[1].path, 'sidecar/app.py');
  assert.equal(entries[2].path, 'panel/index.html');
});

test('parseZipArchive rejects path traversal, absolute paths, backslash, and NUL bytes', () => {
  const unsafeNames = [
    '../evil.txt',
    'sub/../../evil.txt',
    '/etc/passwd',
    'C:\\Windows\\system32\\cmd.exe',
    'sub\\file.txt',
    'bad\0name.txt',
  ];

  for (const unsafeName of unsafeNames) {
    const zipBuf = createZipArchive(
      [{ path: unsafeName, content: Buffer.from('x') }],
      { unsafeAllowRawNames: true },
    );
    assert.throws(
      () => parseZipArchive(zipBuf),
      (err) => err && (err.code === 'ERR_ZIP_UNSAFE_PATH' || err.code === 'ERR_ZIP_TRAVERSAL'),
      `Expected unsafe path rejection for ${JSON.stringify(unsafeName)}`,
    );
  }
});

test('parseZipArchive rejects Unix symlinks via Central Directory external attributes', () => {
  const zipBuf = createZipArchive(
    [{ path: 'panel/link.html', content: Buffer.from('/etc/passwd'), mode: 0o120777 }],
    { unsafeAllowRawMode: true },
  );
  assert.throws(
    () => parseZipArchive(zipBuf),
    (err) => err && err.code === 'ERR_ZIP_SYMLINK',
  );
});

test('parseZipArchive rejects compiled native binary extensions across platforms', () => {
  const forbidden = [
    'lib/native.so',
    'lib/native.so.1.2',
    'lib/native.dylib',
    'lib/native.pyd',
    'lib/native.dll',
    'bin/tool.exe',
    'native/addon.node',
    'lib/UPPER.DLL',
  ];

  for (const name of forbidden) {
    const zipBuf = createZipArchive(
      [{ path: name, content: Buffer.from('MZ') }],
      { unsafeAllowRawNames: true },
    );
    assert.throws(
      () => parseZipArchive(zipBuf),
      (err) => err && err.code === 'ERR_NATIVE_BINARY',
      `Expected native binary rejection for ${name}`,
    );
  }
});

test('parseZipArchive rejects tampered CRC32 and duplicate entries', () => {
  const zipBuf = createZipArchive([
    { path: 'manifest.json', content: Buffer.from('{"ok":true}') },
  ]);
  const tampered = Buffer.from(zipBuf);
  const idx = tampered.indexOf('{"ok":true}');
  assert.ok(idx > 0);
  tampered[idx] = 0x58; // corrupt payload byte without updating CRC32
  assert.throws(
    () => parseZipArchive(tampered),
    (err) => err && err.code === 'ERR_ZIP_CRC_MISMATCH',
  );

  const dupZip = createZipArchive(
    [
      { path: 'manifest.json', content: Buffer.from('a') },
      { path: 'manifest.json', content: Buffer.from('b') },
    ],
    { unsafeAllowDuplicates: true },
  );
  assert.throws(
    () => parseZipArchive(dupZip),
    (err) => err && err.code === 'ERR_ZIP_DUPLICATE_ENTRY',
  );
});
