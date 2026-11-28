import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveManagedPythonRuntime } from '../apps/desktop/src/python-runtime.mjs';
import {
  applyL1Prune,
  buildRuntimeManifest,
  DEFAULT_STANDALONE_MANIFEST,
  detectMachOMagic,
  findPycArtifacts,
  rewriteDistInfoRecord,
} from './build_python_runtime.mjs';

describe('build_python_runtime helpers', () => {
  it('detects thin and fat Mach-O 4-byte headers cleanly', () => {
    const dir = mkdtempSync(join(tmpdir(), 'phytory-macho-test-'));
    try {
      const thin = join(dir, 'thin.so');
      const fat = join(dir, 'fat.so');
      const text = join(dir, 'plain.py');
      writeFileSync(thin, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x00, 0x00]));
      writeFileSync(fat, Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00]));
      writeFileSync(text, 'print("hello")\n', 'utf8');

      assert.deepEqual(detectMachOMagic(thin), { isMachO: true, isThin: true, magic: 'cffaedfe' });
      assert.deepEqual(detectMachOMagic(fat), { isMachO: true, isThin: false, magic: 'cafebabe' });
      assert.equal(detectMachOMagic(text).isMachO, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rewrites .dist-info/RECORD dropping removed files and __pycache__/*.pyc', () => {
    const input = [
      'pkg/__init__.py,sha256=abc,12',
      'pkg/__pycache__/__init__.cpython-313.pyc,,',
      'pkg/tests/test_pkg.py,sha256=def,45',
      'pkg/header.h,sha256=ghi,10',
      'pkg/native.pyi,sha256=jkl,10',
      'pkg-1.0.dist-info/RECORD,,',
    ].join('\n');

    const keptSet = new Set(['pkg/__init__.py', 'pkg-1.0.dist-info/RECORD']);
    const rewritten = rewriteDistInfoRecord(input, (rel) => keptSet.has(rel));
    assert.equal(
      rewritten,
      'pkg/__init__.py,sha256=abc,12\npkg-1.0.dist-info/RECORD,,\n',
    );
  });

  it('prunes __pycache__, site tests/headers, extra macOS symlinks, and emits valid runtime.json', () => {
    const runtimeRoot = mkdtempSync(join(tmpdir(), 'phytory-l1-prune-'));
    const pyRoot = join(runtimeRoot, 'python');
    try {
      mkdirSync(join(pyRoot, 'bin'), { recursive: true });
      mkdirSync(join(pyRoot, 'lib', 'pkgconfig'), { recursive: true });
      mkdirSync(join(pyRoot, 'share', 'man', 'man1'), { recursive: true });
      mkdirSync(join(pyRoot, 'lib', 'python3.13', 'site-packages', 'demo', 'tests'), { recursive: true });
      mkdirSync(join(pyRoot, 'lib', 'python3.13', 'site-packages', 'demo', '__pycache__'), { recursive: true });
      mkdirSync(join(pyRoot, 'lib', 'python3.13', 'site-packages', 'demo-1.0.dist-info'), { recursive: true });

      const exe = join(pyRoot, 'bin', 'python3.13');
      const dylib = join(pyRoot, 'lib', 'libpython3.13.dylib');
      writeFileSync(exe, '#!/bin/sh\necho ok\n', 'utf8');
      chmodSync(exe, 0o755);
      writeFileSync(dylib, 'dylib-placeholder', 'utf8');
      symlinkSync('python3.13', join(pyRoot, 'bin', 'python'));
      symlinkSync('python3.13', join(pyRoot, 'bin', 'python3'));
      symlinkSync('python3.13-config', join(pyRoot, 'bin', 'python3-config'));
      writeFileSync(join(pyRoot, 'bin', 'idle3.13'), 'idle', 'utf8');
      writeFileSync(join(pyRoot, 'lib', 'pkgconfig', 'python.pc'), 'pc', 'utf8');
      writeFileSync(join(pyRoot, 'share', 'man', 'man1', 'python.1'), 'man', 'utf8');
      writeFileSync(join(pyRoot, 'lib', 'python3.13', 'site-packages', 'demo', '__init__.py'), 'x=1\n', 'utf8');
      writeFileSync(join(pyRoot, 'lib', 'python3.13', 'site-packages', 'demo', 'api.pyi'), 'x: int\n', 'utf8');
      writeFileSync(join(pyRoot, 'lib', 'python3.13', 'site-packages', 'demo', 'tests', 't.py'), '', 'utf8');
      writeFileSync(
        join(pyRoot, 'lib', 'python3.13', 'site-packages', 'demo', '__pycache__', 'a.pyc'),
        'pyc',
        'utf8',
      );
      writeFileSync(
        join(pyRoot, 'lib', 'python3.13', 'site-packages', 'demo-1.0.dist-info', 'RECORD'),
        [
          'demo/__init__.py,sha256=1,4',
          'demo/api.pyi,sha256=2,6',
          'demo/tests/t.py,sha256=3,0',
          'demo/__pycache__/a.pyc,,',
          'demo-1.0.dist-info/RECORD,,',
        ].join('\n'),
        'utf8',
      );

      const pruneRes = applyL1Prune({
        pyRoot,
        sitePackagesRel: 'lib/python3.13/site-packages',
        target: 'darwin-arm64',
      });
      assert.ok(pruneRes.removedDirs >= 4);
      assert.ok(pruneRes.removedFiles >= 2);
      assert.equal(pruneRes.rewrittenRecords, 1);
      assert.equal(existsSync(join(pyRoot, 'bin', 'python3-config')), false);
      assert.equal(existsSync(join(pyRoot, 'bin', 'idle3.13')), false);
      assert.equal(existsSync(join(pyRoot, 'lib', 'pkgconfig')), false);
      assert.equal(existsSync(join(pyRoot, 'share', 'man')), false);
      assert.equal(existsSync(join(pyRoot, 'bin', 'python')), true);
      assert.equal(existsSync(join(pyRoot, 'bin', 'python3')), true);
      assert.equal(findPycArtifacts(pyRoot).length, 0);

      const recordAfter = readFileSync(
        join(pyRoot, 'lib', 'python3.13', 'site-packages', 'demo-1.0.dist-info', 'RECORD'),
        'utf8',
      );
      assert.equal(recordAfter, 'demo/__init__.py,sha256=1,4\ndemo-1.0.dist-info/RECORD,,\n');

      const manifest = buildRuntimeManifest({
        pyRoot,
        target: 'darwin-arm64',
        standaloneTag: '20261124',
        pythonMinor: '3.13',
        pythonVersion: '3.13.18',
        executable: 'bin/python3.13',
        coreIntegrityFiles: ['bin/python3.13', 'lib/libpython3.13.dylib'],
        machOCount: 0,
        fatCount: 0,
        symlinks: ['bin/python', 'bin/python3'],
        lockSha256: 'deadbeef',
      });
      writeFileSync(join(pyRoot, 'runtime.json'), JSON.stringify(manifest), 'utf8');

      const resolved = resolveManagedPythonRuntime({
        runtimeDir: runtimeRoot,
        allowDevFallback: false,
        verifyChecksums: true,
      });
      assert.equal(resolved.mode, 'bundled');
      assert.equal(resolved.executable, exe);
      assert.deepEqual(resolved.flags, ['-I', '-B']);
    } finally {
      rmSync(runtimeRoot, { recursive: true, force: true });
    }
  });

  it('pins both macOS arm64 and Windows x64 in python-standalone.json without pyarrow', () => {
    const standalone = JSON.parse(readFileSync(DEFAULT_STANDALONE_MANIFEST, 'utf8'));
    assert.equal(standalone.pythonMinor, '3.13');
    assert.ok(standalone.targets['darwin-arm64']?.sha256);
    assert.ok(standalone.targets['win32-x64']?.sha256);
    for (const lockName of ['requirements-darwin-arm64.lock', 'requirements-win32-x64.lock']) {
      const text = readFileSync(join(DEFAULT_STANDALONE_MANIFEST, '..', lockName), 'utf8');
      assert.equal(/\bpyarrow==/i.test(text), false, `${lockName} must not contain pyarrow`);
      assert.equal(/\bpytest==/i.test(text), false, `${lockName} must not contain pytest`);
    }
  });
});
