import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DESKTOP_HOST_CONTRACT_VERSION,
  DESKTOP_PYTHON_MINOR,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import {
  DEFAULT_HOST_CONTRACT_VERSION,
  DEFAULT_PYTHON_MINOR,
  SEMVER_RE,
  checkPackCompatibility,
  compareSemver,
  parseSemver,
  satisfiesSemverRange,
} from '../src/domain-packs/semver-contract.mjs';

test('semver-contract defaults match desktop-ipc-contract constants and export SEMVER_RE', () => {
  assert.equal(DEFAULT_HOST_CONTRACT_VERSION, DESKTOP_HOST_CONTRACT_VERSION);
  assert.equal(DEFAULT_PYTHON_MINOR, DESKTOP_PYTHON_MINOR);
  assert.equal(SEMVER_RE.test('2.0.0'), true);
  assert.equal(SEMVER_RE.test('v2.0.0'), false);
});

test('parseSemver parses valid SemVer 2.0 strings and rejects invalid ones', () => {
  assert.deepEqual(parseSemver('1.2.3'), {
    major: 1,
    minor: 2,
    patch: 3,
    prerelease: [],
    raw: '1.2.3',
  });
  assert.deepEqual(parseSemver('0.1.0-beta.1'), {
    major: 0,
    minor: 1,
    patch: 0,
    prerelease: ['beta', 1],
    raw: '0.1.0-beta.1',
  });
  assert.equal(parseSemver('1.2'), null);
  assert.equal(parseSemver('v1.2.3'), null);
  assert.equal(parseSemver('01.2.3'), null);
  assert.equal(parseSemver(''), null);
});

test('compareSemver orders major, minor, patch, and prerelease tags', () => {
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0);
  assert.equal(compareSemver('1.0.0', '1.0.1'), -1);
  assert.equal(compareSemver('1.1.0', '1.0.9'), 1);
  assert.equal(compareSemver('2.0.0', '1.9.9'), 1);
  assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0'), -1);
  assert.equal(compareSemver('1.0.0-alpha.2', '1.0.0-alpha.10'), -1);
  assert.equal(compareSemver('1.0.0-beta', '1.0.0-alpha.9'), 1);
});

test('satisfiesSemverRange evaluates caret, tilde, comparators, AND, and OR ranges', () => {
  assert.equal(satisfiesSemverRange('1.0.0', '^1.0.0'), true);
  assert.equal(satisfiesSemverRange('1.5.2', '^1.0.0'), true);
  assert.equal(satisfiesSemverRange('2.0.0', '^1.0.0'), false);
  assert.equal(satisfiesSemverRange('0.9.9', '^1.0.0'), false);
  assert.equal(satisfiesSemverRange('0.2.5', '^0.2.3'), true);
  assert.equal(satisfiesSemverRange('0.3.0', '^0.2.3'), false);

  assert.equal(satisfiesSemverRange('1.2.9', '~1.2.3'), true);
  assert.equal(satisfiesSemverRange('1.3.0', '~1.2.3'), false);

  assert.equal(satisfiesSemverRange('1.2.0', '>=1.0.0 <2.0.0'), true);
  assert.equal(satisfiesSemverRange('2.0.0', '>=1.0.0 <2.0.0'), false);
  assert.equal(satisfiesSemverRange('2.0.0', '^1.0.0 || ^2.0.0'), true);
  assert.equal(satisfiesSemverRange('1.0.0-rc.1', '^1.0.0'), false);
});

test('checkPackCompatibility gates on hostContractVersion 2.0.0 and conditional pythonMinor while treating minAppVersion as soft', () => {
  const ok = checkPackCompatibility({
    manifest: {
      packId: 'smoke-fixture-pack',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      pythonMinor: '3.13',
      sidecar: { entry: 'sidecar/app.py' },
      minAppVersion: '0.2.0',
    },
    pythonMinor: '3.13',
    appVersion: '0.1.0',
  });
  assert.equal(ok.compatible, true);
  assert.equal(ok.reasons.length, 0);
  assert.ok(ok.warnings.some((w) => w.includes('minAppVersion')));

  // Default hostContractVersion 2.0.0 rejects legacy ^1.0.0 fail-closed
  const legacyContract = checkPackCompatibility({
    manifest: {
      packId: 'legacy-pack',
      version: '1.0.0',
      compatibleHostContract: '^1.0.0',
    },
  });
  assert.equal(legacyContract.compatible, false);
  assert.ok(legacyContract.reasons.some((r) => r.includes('hostContract')));

  const badContract = checkPackCompatibility({
    manifest: {
      packId: 'smoke-fixture-pack',
      version: '1.0.0',
      compatibleHostContract: '^3.0.0',
      pythonMinor: '3.13',
      sidecar: { entry: 'sidecar/app.py' },
    },
    hostContractVersion: '2.0.0',
    pythonMinor: '3.13',
  });
  assert.equal(badContract.compatible, false);
  assert.ok(badContract.reasons.some((r) => r.includes('hostContract')));

  // Sidecar pack with wrong pythonMinor is rejected
  const badPythonSidecar = checkPackCompatibility({
    manifest: {
      packId: 'smoke-fixture-pack',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      pythonMinor: '3.12',
      sidecar: { entry: 'sidecar/app.py' },
    },
    hostContractVersion: '2.0.0',
    pythonMinor: '3.13',
  });
  assert.equal(badPythonSidecar.compatible, false);
  assert.ok(badPythonSidecar.reasons.some((r) => r.includes('pythonMinor')));

  // Python-runtime MCP pack with missing or mismatched pythonMinor is rejected
  const badPythonMcp = checkPackCompatibility({
    manifest: {
      packId: 'py-mcp-pack',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      mcpServers: [{ serverName: 'py_srv', transport: 'stdio', runtime: 'python', entry: 'mcp/srv.py' }],
    },
    hostContractVersion: '2.0.0',
    pythonMinor: '3.13',
  });
  assert.equal(badPythonMcp.compatible, false);
  assert.ok(badPythonMcp.reasons.some((r) => r.includes('pythonMinor')));

  // Pure-skill or Node-only MCP pack may omit pythonMinor and stays compatible across Python upgrades
  const pureSkillOk = checkPackCompatibility({
    manifest: {
      packId: 'pure-skill-pack',
      version: '1.0.0',
      compatibleHostContract: '^2.0.0',
      mcpServers: [{ serverName: 'node_srv', transport: 'stdio', runtime: 'node', entry: 'mcp/srv.mjs' }],
    },
    hostContractVersion: '2.0.0',
    pythonMinor: '3.14',
  });
  assert.equal(pureSkillOk.compatible, true);
  assert.equal(pureSkillOk.reasons.length, 0);
});
