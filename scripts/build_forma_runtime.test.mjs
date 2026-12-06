import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deflateRawSync, gzipSync } from 'node:zlib';

import {
  assembleFormaRuntime,
  buildFormaRuntimeManifest,
  DEFAULT_FORMA_MANIFEST,
  downloadFormaSourceArchive,
  readAndVerifyFormaRuntime,
  verifyAssembledFormaRuntime,
} from './build_forma_runtime.mjs';
import { setTreeWritable } from './build_python_runtime.mjs';

const THIN_ARM64_MACHO = Buffer.concat([
  Buffer.from([0xcf, 0xfa, 0xed, 0xfe]),
  Buffer.from('fake-forma-arm64-binary-payload'),
]);
const FAT_MACHO = Buffer.concat([
  Buffer.from([0xca, 0xfe, 0xba, 0xbe]),
  Buffer.from('fake-forma-universal-binary'),
]);
const FAKE_PE_EXE = Buffer.concat([
  Buffer.from('MZ'),
  Buffer.from('fake-forma-win32-x64-binary-payload'),
]);
const SAMPLE_LICENSE = 'GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\nEND OF TERMS AND CONDITIONS\n';

function sha256Buf(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function makeTarHeader(name, size, { typeflag = '0', mode = 0o755, linkname = '' } = {}) {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, 100, 'utf8');
  header.write(`${mode.toString(8).padStart(7, '0')}\0`, 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write(typeflag, 156, 1, 'ascii');
  if (linkname) header.write(linkname, 157, 100, 'utf8');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let checksum = 0;
  for (let i = 0; i < 512; i += 1) checksum += header[i];
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
}

function makeTarGzBuffer(entries) {
  const chunks = [];
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content || '', 'utf8');
    chunks.push(makeTarHeader(entry.name, data.length, entry));
    if (data.length > 0) {
      chunks.push(data);
      const rem = data.length % 512;
      if (rem !== 0) chunks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  chunks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(chunks));
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeZipBuffer(entries, { compress = true } = {}) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content || '', 'utf8');
    const crc = crc32(data);
    let method = 0;
    let payload = data;
    if (compress && data.length > 0) {
      method = 8;
      payload = deflateRawSync(data);
    }
    const mode = entry.mode ?? 0o100755;
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x0800, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(data.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lfh, nameBuf, payload);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE((3 << 8) | 20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE((mode << 16) >>> 0, 38);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);
    offset += lfh.length + nameBuf.length + payload.length;
  }
  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function makeFakeFetch(urlToBuffer) {
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(url);
    const buf = urlToBuffer.get(url);
    if (!buf) {
      return new Response(null, { status: 404, statusText: 'Not Found' });
    }
    return new Response(buf, { status: 200 });
  };
  return { fetchFn, calls };
}

function makeTestStandaloneManifest({ darwinBuf, winBuf, sourceBuf }) {
  return {
    schemaVersion: 1,
    upstreamRepo: 'wrong-nebula/forma',
    distributionRepo: 'GoooIce/forma',
    version: '0.4.6',
    tag: 'v0.4.6',
    commit: '8d9642ae39773206580db5689ce049fe3597339b',
    license: 'GPL-3.0-or-later',
    distributionBoundary: 'aggregate-standalone-binary',
    source: {
      url: 'https://fixture.example/forma-v0.4.6-source.tar.gz',
      sha256: sha256Buf(sourceBuf),
      filename: 'forma-v0.4.6-source.tar.gz',
      licenseEntry: 'LICENSE',
    },
    targets: {
      'darwin-arm64': {
        url: 'https://fixture.example/forma-macos-arm64.tar.gz',
        sha256: sha256Buf(darwinBuf),
        archiveFormat: 'tar.gz',
        extractOnly: ['forma'],
        executable: 'forma',
        coreIntegrityFiles: ['forma', 'LICENSE'],
      },
      'win32-x64': {
        url: 'https://fixture.example/forma-windows-x86_64.zip',
        sha256: sha256Buf(winBuf),
        archiveFormat: 'zip',
        extractOnly: ['forma.exe'],
        executable: 'forma.exe',
        coreIntegrityFiles: ['forma.exe', 'LICENSE'],
      },
    },
  };
}

test('forma-standalone.json locks GoooIce/forma@v0.4.6 dual-platform binaries and source archive without forma-mcp', () => {
  const manifest = JSON.parse(readFileSync(DEFAULT_FORMA_MANIFEST, 'utf8'));
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.upstreamRepo, 'wrong-nebula/forma');
  assert.equal(manifest.distributionRepo, 'GoooIce/forma');
  assert.equal(manifest.version, '0.4.6');
  assert.equal(manifest.tag, 'v0.4.6');
  assert.equal(manifest.commit, '8d9642ae39773206580db5689ce049fe3597339b');
  assert.equal(manifest.license, 'GPL-3.0-or-later');
  assert.equal(manifest.distributionBoundary, 'aggregate-standalone-binary');
  assert.match(manifest.source.sha256, /^[0-9a-f]{64}$/);
  assert.equal(manifest.source.filename, 'forma-v0.4.6-source.tar.gz');
  assert.deepEqual(manifest.targets['darwin-arm64'].extractOnly, ['forma']);
  assert.deepEqual(manifest.targets['darwin-arm64'].coreIntegrityFiles, ['forma', 'LICENSE']);
  assert.deepEqual(manifest.targets['win32-x64'].extractOnly, ['forma.exe']);
  assert.deepEqual(manifest.targets['win32-x64'].coreIntegrityFiles, ['forma.exe', 'LICENSE']);
  assert.equal(JSON.stringify(manifest).includes('forma-mcp'), false);
});

test('assembleFormaRuntime (darwin-arm64) extracts only forma + LICENSE, drops forma-mcp, verifies thin Mach-O, locks read-only, and reuses cache', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'phytory-forma-build-mac-'));
  try {
    const darwinBuf = makeTarGzBuffer([
      { name: 'forma', content: THIN_ARM64_MACHO, mode: 0o755 },
      { name: 'forma-mcp', content: THIN_ARM64_MACHO, mode: 0o755 },
    ]);
    const winBuf = makeZipBuffer([
      { name: 'forma.exe', content: FAKE_PE_EXE },
      { name: 'forma-mcp.exe', content: FAKE_PE_EXE },
    ]);
    const sourceBuf = makeTarGzBuffer([
      { name: 'pax_global_header', content: '52 comment=8d9642ae39773206580db5689ce049fe3597339b\n', typeflag: 'g', mode: 0o644 },
      { name: 'forma-8d9642ae39773206580db5689ce049fe3597339b/README.md', content: '# Forma\n', mode: 0o644 },
      { name: 'forma-8d9642ae39773206580db5689ce049fe3597339b/LICENSE', content: SAMPLE_LICENSE, mode: 0o644 },
    ]);
    const manifestObj = makeTestStandaloneManifest({ darwinBuf, winBuf, sourceBuf });
    const manifestPath = join(workDir, 'forma-standalone.json');
    writeFileSync(manifestPath, JSON.stringify(manifestObj, null, 2), 'utf8');

    const outDir = join(workDir, 'runtime');
    const cacheDir = join(workDir, 'cache');
    const { fetchFn, calls } = makeFakeFetch(new Map([
      [manifestObj.targets['darwin-arm64'].url, darwinBuf],
      [manifestObj.source.url, sourceBuf],
    ]));

    const res1 = await assembleFormaRuntime({
      target: 'darwin-arm64',
      outDir,
      cacheDir,
      standaloneManifestPath: manifestPath,
      fetchFn,
    });

    assert.equal(res1.ok, true);
    assert.equal(res1.archiveCached, false);
    assert.equal(res1.sourceCached, false);
    assert.equal(calls.length, 2);
    assert.equal(res1.machOStats.machOCount, 1);
    assert.equal(res1.machOStats.fatCount, 0);
    assert.equal(existsSync(join(res1.formaRoot, 'forma')), true);
    assert.equal(existsSync(join(res1.formaRoot, 'LICENSE')), true);
    assert.equal(existsSync(join(res1.formaRoot, 'runtime.json')), true);
    assert.equal(existsSync(join(res1.formaRoot, 'forma-mcp')), false);
    assert.equal(readFileSync(join(res1.formaRoot, 'LICENSE'), 'utf8'), SAMPLE_LICENSE);
    assert.equal(res1.manifest.files.forma, sha256Buf(THIN_ARM64_MACHO));
    assert.equal(res1.manifest.files.LICENSE, sha256Buf(Buffer.from(SAMPLE_LICENSE, 'utf8')));

    if (process.platform !== 'win32') {
      const exeMode = statSync(join(res1.formaRoot, 'forma')).mode & 0o777;
      assert.equal((exeMode & 0o111) !== 0, true, 'forma binary must remain executable');
      assert.equal(exeMode & 0o222, 0, 'forma binary must be marked read-only');
      const dirMode = statSync(res1.formaRoot).mode & 0o777;
      assert.equal(dirMode & 0o222, 0, 'forma runtime directory must be marked read-only');
    }

    const verified = readAndVerifyFormaRuntime({ runtimeDir: outDir, verifyChecksums: true });
    assert.equal(verified.mode, 'bundled');
    assert.equal(verified.executable, join(res1.formaRoot, 'forma'));
    assert.equal(verified.licensePath, join(res1.formaRoot, 'LICENSE'));

    // Re-running over read-only output reuses verified cache without additional fetches
    const res2 = await assembleFormaRuntime({
      target: 'darwin-arm64',
      outDir,
      cacheDir,
      standaloneManifestPath: manifestPath,
      fetchFn,
    });
    assert.equal(res2.archiveCached, true);
    assert.equal(res2.sourceCached, true);
    assert.equal(calls.length, 2);
  } finally {
    setTreeWritable(workDir);
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('assembleFormaRuntime (win32-x64) extracts only forma.exe from ZIP, drops forma-mcp.exe, and writes valid runtime.json', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'phytory-forma-build-win-'));
  try {
    const darwinBuf = makeTarGzBuffer([{ name: 'forma', content: THIN_ARM64_MACHO }]);
    const winBuf = makeZipBuffer([
      { name: 'forma.exe', content: FAKE_PE_EXE },
      { name: 'forma-mcp.exe', content: FAKE_PE_EXE },
    ], { compress: true });
    const sourceBuf = makeTarGzBuffer([
      { name: 'forma-8d9642ae39773206580db5689ce049fe3597339b/LICENSE', content: SAMPLE_LICENSE, mode: 0o644 },
    ]);
    const manifestObj = makeTestStandaloneManifest({ darwinBuf, winBuf, sourceBuf });
    const manifestPath = join(workDir, 'forma-standalone.json');
    writeFileSync(manifestPath, JSON.stringify(manifestObj, null, 2), 'utf8');

    const outDir = join(workDir, 'runtime');
    const cacheDir = join(workDir, 'cache');
    const { fetchFn } = makeFakeFetch(new Map([
      [manifestObj.targets['win32-x64'].url, winBuf],
      [manifestObj.source.url, sourceBuf],
    ]));

    const res = await assembleFormaRuntime({
      target: 'win32-x64',
      outDir,
      cacheDir,
      standaloneManifestPath: manifestPath,
      fetchFn,
      readOnly: false,
    });

    assert.equal(res.ok, true);
    assert.equal(existsSync(join(res.formaRoot, 'forma.exe')), true);
    assert.equal(existsSync(join(res.formaRoot, 'LICENSE')), true);
    assert.equal(existsSync(join(res.formaRoot, 'forma-mcp.exe')), false);
    assert.equal(res.manifest.executable, 'forma.exe');
    assert.equal(res.manifest.files['forma.exe'], sha256Buf(FAKE_PE_EXE));
    assert.equal(res.manifest.files.LICENSE, sha256Buf(Buffer.from(SAMPLE_LICENSE, 'utf8')));

    const verified = readAndVerifyFormaRuntime({ runtimeDir: outDir, verifyChecksums: true });
    assert.equal(verified.executable, join(res.formaRoot, 'forma.exe'));
  } finally {
    setTreeWritable(workDir);
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('assembleFormaRuntime fails closed on SHA-256 mismatch and deletes partial download file', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'phytory-forma-hash-fail-'));
  try {
    const darwinBuf = makeTarGzBuffer([{ name: 'forma', content: THIN_ARM64_MACHO }]);
    const winBuf = makeZipBuffer([{ name: 'forma.exe', content: FAKE_PE_EXE }]);
    const sourceBuf = makeTarGzBuffer([
      { name: 'forma-8d9642ae39773206580db5689ce049fe3597339b/LICENSE', content: SAMPLE_LICENSE, mode: 0o644 },
    ]);
    const manifestObj = makeTestStandaloneManifest({ darwinBuf, winBuf, sourceBuf });
    const manifestPath = join(workDir, 'forma-standalone.json');
    writeFileSync(manifestPath, JSON.stringify(manifestObj, null, 2), 'utf8');

    const cacheDir = join(workDir, 'cache');
    const outDir = join(workDir, 'runtime');
    const { fetchFn } = makeFakeFetch(new Map([
      [manifestObj.targets['darwin-arm64'].url, Buffer.from('corrupted-payload')],
      [manifestObj.source.url, sourceBuf],
    ]));

    await assert.rejects(
      () => assembleFormaRuntime({
        target: 'darwin-arm64',
        outDir,
        cacheDir,
        standaloneManifestPath: manifestPath,
        fetchFn,
      }),
      /SHA-256 mismatch/i,
    );
    assert.equal(existsSync(join(cacheDir, 'forma-macos-arm64.tar.gz')), false);
    assert.equal(existsSync(join(cacheDir, 'forma-macos-arm64.tar.gz.part')), false);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('assembleFormaRuntime rejects fat Mach-O binaries on darwin-arm64 and verifyAssembledFormaRuntime rejects symlinks or forma-mcp', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'phytory-forma-fat-fail-'));
  try {
    const fatDarwinBuf = makeTarGzBuffer([{ name: 'forma', content: FAT_MACHO }]);
    const winBuf = makeZipBuffer([{ name: 'forma.exe', content: FAKE_PE_EXE }]);
    const sourceBuf = makeTarGzBuffer([
      { name: 'forma-8d9642ae39773206580db5689ce049fe3597339b/LICENSE', content: SAMPLE_LICENSE, mode: 0o644 },
    ]);
    const manifestObj = makeTestStandaloneManifest({ darwinBuf: fatDarwinBuf, winBuf, sourceBuf });
    const manifestPath = join(workDir, 'forma-standalone.json');
    writeFileSync(manifestPath, JSON.stringify(manifestObj, null, 2), 'utf8');

    const { fetchFn } = makeFakeFetch(new Map([
      [manifestObj.targets['darwin-arm64'].url, fatDarwinBuf],
      [manifestObj.source.url, sourceBuf],
    ]));

    await assert.rejects(
      () => assembleFormaRuntime({
        target: 'darwin-arm64',
        outDir: join(workDir, 'runtime'),
        cacheDir: join(workDir, 'cache'),
        standaloneManifestPath: manifestPath,
        fetchFn,
      }),
      /fatCount|thin/i,
    );

    // Direct verification rejects stray forma-mcp and symlinks
    const formaRoot = join(workDir, 'manual-forma');
    mkdirSync(formaRoot, { recursive: true });
    writeFileSync(join(formaRoot, 'forma'), THIN_ARM64_MACHO);
    writeFileSync(join(formaRoot, 'LICENSE'), SAMPLE_LICENSE, 'utf8');
    writeFileSync(join(formaRoot, 'forma-mcp'), THIN_ARM64_MACHO);

    assert.throws(
      () => verifyAssembledFormaRuntime({
        formaRoot,
        target: 'darwin-arm64',
        executable: 'forma',
        coreIntegrityFiles: ['forma', 'LICENSE'],
      }),
      /forma-mcp|Unexpected/i,
    );

    rmSync(join(formaRoot, 'forma-mcp'));
    symlinkSync('forma', join(formaRoot, 'forma-link'));
    assert.throws(
      () => verifyAssembledFormaRuntime({
        formaRoot,
        target: 'darwin-arm64',
        executable: 'forma',
        coreIntegrityFiles: ['forma', 'LICENSE'],
      }),
      /symlink/i,
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('readAndVerifyFormaRuntime fails closed on tampered binary, tampered LICENSE, or path escape', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'phytory-forma-verify-'));
  try {
    const formaRoot = join(workDir, 'forma');
    mkdirSync(formaRoot, { recursive: true });
    writeFileSync(join(formaRoot, 'forma'), THIN_ARM64_MACHO);
    writeFileSync(join(formaRoot, 'LICENSE'), SAMPLE_LICENSE, 'utf8');
    const manifest = buildFormaRuntimeManifest({
      formaRoot,
      target: 'darwin-arm64',
      version: '0.4.6',
      tag: 'v0.4.6',
      commit: '8d9642ae39773206580db5689ce049fe3597339b',
      license: 'GPL-3.0-or-later',
      distributionBoundary: 'aggregate-standalone-binary',
      executable: 'forma',
      coreIntegrityFiles: ['forma', 'LICENSE'],
      machOCount: 1,
      fatCount: 0,
    });
    writeFileSync(join(formaRoot, 'runtime.json'), JSON.stringify(manifest, null, 2), 'utf8');

    assert.equal(readAndVerifyFormaRuntime({ runtimeDir: workDir, verifyChecksums: true }).mode, 'bundled');

    // Tamper LICENSE
    writeFileSync(join(formaRoot, 'LICENSE'), 'tampered', 'utf8');
    assert.throws(
      () => readAndVerifyFormaRuntime({ runtimeDir: workDir, verifyChecksums: true }),
      /integrity mismatch/i,
    );

    // Path escape in runtime.json
    writeFileSync(join(formaRoot, 'LICENSE'), SAMPLE_LICENSE, 'utf8');
    const escaped = { ...manifest, executable: '../outside' };
    writeFileSync(join(formaRoot, 'runtime.json'), JSON.stringify(escaped, null, 2), 'utf8');
    assert.throws(
      () => readAndVerifyFormaRuntime({ runtimeDir: workDir, verifyChecksums: true }),
      /escape|invalid/i,
    );

    // Delegates to canonical resolveManagedFormaRuntime: rejects bad distributionBoundary, stray forma-mcp, and symlinks
    const badBoundary = { ...manifest, distributionBoundary: 'linked-library' };
    writeFileSync(join(formaRoot, 'runtime.json'), JSON.stringify(badBoundary, null, 2), 'utf8');
    assert.throws(
      () => readAndVerifyFormaRuntime({ runtimeDir: workDir, verifyChecksums: true }),
      /distributionBoundary/i,
    );

    writeFileSync(join(formaRoot, 'runtime.json'), JSON.stringify(manifest, null, 2), 'utf8');
    writeFileSync(join(formaRoot, 'forma-mcp'), 'forbidden', 'utf8');
    assert.throws(
      () => readAndVerifyFormaRuntime({ runtimeDir: workDir, verifyChecksums: true }),
      /forma-mcp/i,
    );
    rmSync(join(formaRoot, 'forma-mcp'));

    symlinkSync('forma', join(formaRoot, 'sneaky-link'));
    assert.throws(
      () => readAndVerifyFormaRuntime({ runtimeDir: workDir, verifyChecksums: true }),
      /symbolic link|symlink/i,
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('downloadFormaSourceArchive downloads and SHA-256 verifies pinned corresponding source archive and fails closed on hash mismatch', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'phytory-forma-src-dl-'));
  try {
    const srcTarGz = makeTarGzBuffer([
      { name: 'forma-8d9642ae/LICENSE', content: SAMPLE_LICENSE, mode: 0o644 },
      { name: 'forma-8d9642ae/Cargo.toml', content: '[package]\nname = "forma"\n', mode: 0o644 },
    ]);
    const srcSha = sha256Buf(srcTarGz);
    const manifestPath = join(workDir, 'forma-standalone.json');
    const manifest = {
      schemaVersion: 1,
      version: '0.4.6',
      tag: 'v0.4.6',
      commit: '8d9642ae39773206580db5689ce049fe3597339b',
      license: 'GPL-3.0-or-later',
      source: {
        url: 'https://example.test/forma-source.tar.gz',
        sha256: srcSha,
        filename: 'forma-v0.4.6-source.tar.gz',
        licenseEntry: 'LICENSE',
      },
      targets: {},
    };
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

    const outDir = join(workDir, 'release-assets');
    const result = await downloadFormaSourceArchive({
      destDir: outDir,
      standaloneManifestPath: manifestPath,
      fetchFn: async (url) => {
        assert.equal(url, 'https://example.test/forma-source.tar.gz');
        return { ok: true, status: 200, statusText: 'OK', arrayBuffer: async () => srcTarGz };
      },
    });
    assert.equal(result.filename, 'forma-v0.4.6-source.tar.gz');
    assert.equal(result.destPath, join(outDir, 'forma-v0.4.6-source.tar.gz'));
    assert.equal(result.sha256, srcSha);
    assert.equal(existsSync(result.destPath), true);

    // Corrupted archive fails closed on SHA-256 mismatch
    const badDir = join(workDir, 'release-assets-bad');
    await assert.rejects(
      () => downloadFormaSourceArchive({
        destDir: badDir,
        standaloneManifestPath: manifestPath,
        fetchFn: async () => ({
          ok: true,
          status: 200,
          statusText: 'OK',
          arrayBuffer: async () => Buffer.from('corrupted-source-bytes'),
        }),
      }),
      /SHA-256 mismatch/i,
    );
    assert.equal(existsSync(join(badDir, 'forma-v0.4.6-source.tar.gz')), false);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
