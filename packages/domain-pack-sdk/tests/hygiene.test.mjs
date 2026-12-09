import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';

import { runPackHygieneCheck, verifyVendoredSdkIntegrity } from '../src/hygiene.mjs';
import { sha256Hex } from '../src/zip-writer.mjs';

function cleanGitEnv() {
  const env = { ...process.env };
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ]) {
    delete env[key];
  }
  return env;
}

function writeText(root, rel, content) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, 'utf8');
}

function initTempGitRepo(prefix = 'sdk-hygiene-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const env = cleanGitEnv();
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, env });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, env });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, env });
  return { dir, env };
}

describe('Domain Pack SDK: unified hygiene gate', () => {
  it('passes on a clean offline domain pack repository with sibling MCP modules and verified vendored SDK snapshot', () => {
    const { dir, env } = initTempGitRepo('sdk-hygiene-clean-');
    try {
      writeText(dir, 'package.json', JSON.stringify({ name: 'demo-pack', type: 'module', dependencies: {}, exports: { './mcp': './src/mcp/server.mjs' } }));
      writeText(dir, 'docs/GLOSSARY.md', '# Glossary\n');
      writeText(dir, '.github/workflows/ci.yml', 'name: CI\n');
      writeText(dir, 'pack/skills/demo-check/SKILL.md', '---\nname: demo-check\ndescription: Neutral skill\n---\n');
      writeText(dir, 'pack/panel/index.html', '<!doctype html><script defer src="./panel.js"></script>\n');
      writeText(dir, 'pack/panel/panel.js', '(function () { window.addEventListener("message", (e) => { if (e.source !== window.parent) return; }); })();\n');
      writeText(dir, 'pack/panel/vendor/lib.js', '(function () { globalThis.DEMO_LIB = 1; })();\n');
      writeText(dir, 'src/mcp/helper.mjs', 'export const TAG = "ok";\n');
      writeText(dir, 'src/mcp/server.mjs', 'import { TAG } from "./helper.mjs";\nimport { resolve } from "node:path";\nexport const OK = Boolean(TAG && resolve);\n');

      const sdkSample = 'export const SDK_VER = 1;\n';
      writeText(dir, 'vendor/phytory-pack-sdk/sample.mjs', sdkSample);
      writeText(dir, 'vendor/phytory-pack-sdk/sdk-manifest.sha256', `${sha256Hex(sdkSample)}  sample.mjs\n`);

      execFileSync('git', ['add', '.'], { cwd: dir, env });

      const res = runPackHygieneCheck({
        repoRoot: dir,
        requiredFiles: ['docs/GLOSSARY.md', '.github/workflows/ci.yml'],
        requireVendoredSdk: true,
      });
      assert.equal(res.ok, true, JSON.stringify(res.violations));
      assert.ok(res.checkedMjs >= 3);
      assert.ok(res.checkedJs >= 2);
      assert.ok(res.checkedTracked >= 8);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('catches .js/.mjs syntax errors, tracked artifacts & symlinks, native binaries, private hosts, CDN (incl. fonts & vendor), localStorage, opaque-origin, type="module", reserved skill names, bad MCP imports, non-zero deps, and tampered SDK snapshot', () => {
    const { dir, env } = initTempGitRepo('sdk-hygiene-fail-');
    try {
      writeText(
        dir,
        'package.json',
        JSON.stringify({
          name: 'bad-pack',
          dependencies: { lodash: '^4.0.0' },
          devDependencies: { vitest: '^1.0.0' },
          exports: { './missing': './src/missing.mjs' },
        }),
      );
      writeText(dir, 'src/bad.mjs', 'export const x = (;\n');
      writeText(dir, 'pack/panel/bad.js', 'function broken( {\n');
      writeText(dir, 'pack/panel/index.html', '<script type="module" src="./panel.mjs"></script>\n<link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet" />\n');
      writeText(dir, 'pack/panel/panel.js', 'if (event.origin !== window.location.origin) { localStorage.setItem("a", "b"); }\n');
      writeText(dir, 'pack/panel/vendor/cdn.js', 'const u = "https://unpkg.com/three";\n');
      writeText(dir, 'src/leak.mjs', 'export const p = "/Users/realperson/secret";\nexport const h = "http://192.168.1.10/api";\n');
      writeText(dir, 'src/native.dylib', 'fake-bin');
      writeText(dir, 'dist/sample.phytorypack', 'zip');
      writeText(dir, 'pack/skills/forma/SKILL.md', '---\nname: forma\ndescription: Collides with base companion\n---\n');
      writeText(dir, 'src/mcp/escape.mjs', 'import { x } from "../leak.mjs";\nimport _ from "lodash";\nexport const y = [x, _];\n');
      writeText(dir, 'vendor/phytory-pack-sdk/sample.mjs', 'export const TAMPERED = true;\n');
      writeText(dir, 'vendor/phytory-pack-sdk/sdk-manifest.sha256', `${'0'.repeat(64)}  sample.mjs\n`);
      symlinkSync(join(dir, 'package.json'), join(dir, 'src', 'tracked-link.json'));

      execFileSync('git', ['add', '.'], { cwd: dir, env });

      const res = runPackHygieneCheck({
        repoRoot: dir,
        requiredFiles: ['docs/GLOSSARY.md'],
        requireVendoredSdk: true,
      });
      assert.equal(res.ok, false);
      const rules = new Set(res.violations.map((v) => v.rule));
      for (const expected of [
        'missing-guardrail',
        'zero-dep-violation',
        'broken-package-export',
        'syntax-error',
        'forbidden-native-binary',
        'tracked-symlink',
        'forbidden-tracked-file',
        'path-or-host-hygiene',
        'panel-offline-cdn',
        'panel-opaque-origin-bug',
        'panel-localstorage-forbidden',
        'panel-module-script-forbidden',
        'reserved-skill-name',
        'mcp-import-violation',
        'sdk-snapshot-tampered',
      ]) {
        assert.ok(rules.has(expected), `Expected violation rule "${expected}", got: ${JSON.stringify([...rules])}`);
      }

      // Specifically verify BOTH .mjs and .js syntax errors were caught
      assert.ok(res.violations.some((v) => v.rule === 'syntax-error' && v.file === 'src/bad.mjs'));
      assert.ok(res.violations.some((v) => v.rule === 'syntax-error' && v.file === 'pack/panel/bad.js'));
      // Verify vendor CDN was caught
      assert.ok(res.violations.some((v) => v.rule === 'panel-offline-cdn' && v.file === 'pack/panel/vendor/cdn.js'));
      // Verify fonts.googleapis.com CDN was caught
      assert.ok(res.violations.some((v) => v.rule === 'panel-offline-cdn' && v.file === 'pack/panel/index.html'));
      // Verify explicit legacy opt-out suppresses ONLY panel-module-script-forbidden
      const resOptOut = runPackHygieneCheck({
        repoRoot: dir,
        allowLegacyModulePanelScript: true,
      });
      assert.equal(resOptOut.violations.some((v) => v.rule === 'panel-module-script-forbidden'), false);
      assert.equal(resOptOut.violations.some((v) => v.rule === 'panel-localstorage-forbidden'), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('verifyVendoredSdkIntegrity detects unlisted extra files in vendor/phytory-pack-sdk', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sdk-vendor-int-'));
    try {
      const content = 'export const A = 1;\n';
      writeText(dir, 'a.mjs', content);
      writeText(dir, 'extra.mjs', 'export const EXTRA = 2;\n');
      writeText(dir, 'sdk-manifest.sha256', `${sha256Hex(content)}  a.mjs\n`);
      const check = verifyVendoredSdkIntegrity(dir);
      assert.equal(check.ok, false);
      assert.ok(check.errors.some((e) => e.includes('extra.mjs')));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('catches sibling src/mcp/mcp-stdio-runtime.mjs drift against vendor/phytory-pack-sdk/mcp-stdio-runtime.mjs', () => {
    const { dir, env } = initTempGitRepo('sdk-hygiene-mcprt-');
    try {
      const canonical = 'export function createStdioMcpServer() { return 1; }\n';
      writeText(dir, 'package.json', JSON.stringify({ name: 'demo', type: 'module', dependencies: {} }));
      writeText(dir, 'vendor/phytory-pack-sdk/mcp-stdio-runtime.mjs', canonical);
      writeText(dir, 'vendor/phytory-pack-sdk/sdk-manifest.sha256', `${sha256Hex(canonical)}  mcp-stdio-runtime.mjs\n`);
      writeText(dir, 'src/mcp/mcp-stdio-runtime.mjs', 'export function createStdioMcpServer() { return 2; }\n');
      writeText(dir, 'src/mcp/server.mjs', "import { createStdioMcpServer } from './mcp-stdio-runtime.mjs';\nexport const f = createStdioMcpServer;\n");
      execFileSync('git', ['add', '.'], { cwd: dir, env });

      const res = runPackHygieneCheck({ repoRoot: dir, requireVendoredSdk: true });
      assert.equal(res.ok, false);
      assert.ok(res.violations.some((v) => v.rule === 'mcp-runtime-drift' && v.file === 'src/mcp/mcp-stdio-runtime.mjs'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
