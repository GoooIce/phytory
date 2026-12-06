import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buildFormaRuntimeManifest } from './build_forma_runtime.mjs';
import { setTreeWritable } from './build_python_runtime.mjs';
import {
  GLB_MAGIC,
  PNG_MAGIC,
  runFormaRuntimeSmoke,
  SMOKE_FORMA_SCRIPT,
} from './smoke_forma_runtime.mjs';

const THIN_ARM64_MACHO = Buffer.concat([
  Buffer.from([0xcf, 0xfa, 0xed, 0xfe]),
  Buffer.from('fake-forma-thin-arm64'),
]);
const SAMPLE_LICENSE = 'GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\nEND OF TERMS AND CONDITIONS\n';

function makeValidGlbBuffer() {
  const buf = Buffer.alloc(24, 0);
  GLB_MAGIC.copy(buf, 0);
  buf.writeUInt32LE(2, 4); // glTF 2.0
  buf.writeUInt32LE(24, 8); // total length
  return buf;
}

function makeValidPngBuffer() {
  return Buffer.concat([PNG_MAGIC, Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44])]);
}

function createFixtureRuntime({ target = 'darwin-arm64', executable = 'forma', binBytes = THIN_ARM64_MACHO } = {}) {
  const runtimeDir = mkdtempSync(join(tmpdir(), 'phytory-forma-smoke-test-'));
  const formaRoot = join(runtimeDir, 'forma');
  mkdirSync(formaRoot, { recursive: true });
  const exePath = join(formaRoot, executable);
  writeFileSync(exePath, binBytes);
  if (process.platform !== 'win32') chmodSync(exePath, 0o755);
  writeFileSync(join(formaRoot, 'LICENSE'), SAMPLE_LICENSE, 'utf8');
  const manifest = buildFormaRuntimeManifest({
    formaRoot,
    target,
    version: '0.4.6',
    tag: 'v0.4.6',
    commit: '8d9642ae39773206580db5689ce049fe3597339b',
    license: 'GPL-3.0-or-later',
    distributionBoundary: 'aggregate-standalone-binary',
    executable,
    coreIntegrityFiles: [executable, 'LICENSE'],
    machOCount: target === 'darwin-arm64' ? 1 : 0,
    fatCount: 0,
  });
  writeFileSync(join(formaRoot, 'runtime.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { runtimeDir, formaRoot, exePath };
}

function makeFakeExec({ glbBuf = makeValidGlbBuffer(), pngBuf = makeValidPngBuffer(), onEval } = {}) {
  const invocations = [];
  const execFileSyncFn = (file, args, opts) => {
    invocations.push({ file, args, opts });
    if (args[0] === '--version') {
      return 'forma 0.4.6\n';
    }
    if (args[0] === 'eval') {
      assert.equal(opts.input, SMOKE_FORMA_SCRIPT);
      const outIdx = args.indexOf('--out');
      const renderIdx = args.indexOf('--render');
      assert.ok(outIdx > 0 && renderIdx > 0);
      writeFileSync(args[outIdx + 1], glbBuf);
      writeFileSync(args[renderIdx + 1], pngBuf);
      if (onEval) onEval({ file, args, opts });
      return JSON.stringify({ ok: true, parts: ['cube'] });
    }
    throw new Error(`Unexpected forma invocation: ${args.join(' ')}`);
  };
  return { execFileSyncFn, invocations };
}

test('runFormaRuntimeSmoke verifies integrity, enforces read-only during eval, validates glTF + PNG magic, and restores writable when requested', () => {
  const { runtimeDir, formaRoot } = createFixtureRuntime();
  try {
    let dirModeDuringEval = null;
    const { execFileSyncFn, invocations } = makeFakeExec({
      onEval: () => {
        if (process.platform !== 'win32') {
          dirModeDuringEval = statSync(formaRoot).mode & 0o777;
        }
      },
    });

    const report = runFormaRuntimeSmoke({
      runtimeDir,
      restoreWritable: true,
      execFileSyncFn,
    });

    assert.equal(report.ok, true);
    assert.equal(report.version, '0.4.6');
    assert.equal(report.zeroWrites, true);
    assert.equal(report.machOCount, 1);
    assert.equal(report.fatCount, 0);
    assert.ok(report.glbBytes >= 12);
    assert.ok(report.pngBytes >= 8);
    assert.equal(invocations.length, 2);

    if (process.platform !== 'win32') {
      assert.equal(dirModeDuringEval & 0o222, 0, 'runtime dir must be read-only during eval');
      const modeAfter = statSync(formaRoot).mode & 0o777;
      assert.equal((modeAfter & 0o200) !== 0, true, 'restoreWritable should make runtime dir writable again');
    }
  } finally {
    setTreeWritable(runtimeDir);
    rmSync(runtimeDir, { recursive: true, force: true });
  }
});

test('runFormaRuntimeSmoke rejects stray forma-mcp or tampered binary before invoking executable', () => {
  const { runtimeDir, formaRoot } = createFixtureRuntime();
  try {
    let invoked = false;
    const execFileSyncFn = () => {
      invoked = true;
      return '';
    };
    writeFileSync(join(formaRoot, 'forma-mcp'), THIN_ARM64_MACHO);
    assert.throws(
      () => runFormaRuntimeSmoke({ runtimeDir, restoreWritable: true, execFileSyncFn }),
      /forma-mcp/i,
    );
    assert.equal(invoked, false);
  } finally {
    setTreeWritable(runtimeDir);
    rmSync(runtimeDir, { recursive: true, force: true });
  }
});

test('runFormaRuntimeSmoke rejects invalid GLB or PNG magic headers and detects runtime directory writes', () => {
  const { runtimeDir, formaRoot } = createFixtureRuntime();
  try {
    // Bad GLB magic
    const badGlb = makeFakeExec({ glbBuf: Buffer.from('not-a-valid-glb-file') });
    assert.throws(
      () => runFormaRuntimeSmoke({ runtimeDir, restoreWritable: true, execFileSyncFn: badGlb.execFileSyncFn }),
      /glTF|GLB/i,
    );

    // Bad PNG magic
    const badPng = makeFakeExec({ pngBuf: Buffer.from('not-a-valid-png-file') });
    assert.throws(
      () => runFormaRuntimeSmoke({ runtimeDir, restoreWritable: true, execFileSyncFn: badPng.execFileSyncFn }),
      /PNG/i,
    );

    // Mutation in runtime dir caught by zero-write snapshot invariant
    const mutating = makeFakeExec({
      onEval: () => {
        setTreeWritable(formaRoot);
        writeFileSync(join(formaRoot, 'stray-write.tmp'), 'oops', 'utf8');
      },
    });
    assert.throws(
      () => runFormaRuntimeSmoke({ runtimeDir, restoreWritable: true, execFileSyncFn: mutating.execFileSyncFn }),
      /mutated|zero-write|wrote/i,
    );
  } finally {
    setTreeWritable(runtimeDir);
    rmSync(runtimeDir, { recursive: true, force: true });
  }
});
