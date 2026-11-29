import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDomainPackController } from '../src/domain-packs/controller.mjs';
import {
  buildIntegrityManifest,
  summarizePackCapabilities,
  validateAndVerifyPackEntries,
  validateManifestObject,
} from '../src/domain-packs/manifest-validator.mjs';
import { createZipArchive } from '../src/domain-packs/zip-archive.mjs';

const WORKFLOW_PACK_MANIFEST = {
  packId: 'spectro-qc-pack',
  name: 'Spectro QC Pack',
  version: '1.0.0',
  compatibleHostContract: '^1.0.0',
  pythonMinor: '3.13',
  sidecar: {
    module: 'spectro_qc.server',
    healthPath: '/health',
  },
  workflowHooks: {
    triageMatchers: [
      {
        id: 'baseline-drift',
        category: 'research-lead',
        keywords: ['spectral baseline', 'calibration drift'],
        hint: '光谱基线漂移线索，建议归入科研线索并先复核标定样本。',
      },
    ],
    brake1Validators: [
      {
        id: 'qc-no-unverified-tag',
        name: '禁止光谱结果残留 UNVERIFIED_CALIBRATION',
        mode: 'declarative-check',
        kind: 'file-no-pattern',
        pattern: 'UNVERIFIED_CALIBRATION',
        targets: ['results/qc.csv'],
        readOnly: true,
      },
      {
        id: 'sidecar-qc-check',
        name: 'Sidecar 光谱质控只读核验',
        mode: 'sidecar',
        endpoint: '/validate/qc',
        method: 'POST',
        readOnly: true,
      },
    ],
    diagnosticProbes: [
      {
        id: 'repro-baseline-drift',
        title: '基线漂移复现命令',
        phase: 1,
        kind: 'numeric-drift',
        commandTemplate: 'python3 scripts/repro_baseline.py --input $SPECTRUM_FILE',
        description: '验证基线偏移是否稳定复现。',
      },
      {
        id: 'probe-peak-window',
        title: '峰窗口只读探针',
        phase: 4,
        probeTag: '[DEBUG-peak-window]',
        commandTemplate: 'python3 scripts/probe_peaks.py --readonly --input $SPECTRUM_FILE',
        description: '只读输出峰宽与信噪比指标。',
      },
    ],
  },
};

test('validateManifestObject validates declarative workflowHooks and rejects non-read-only or state-overriding hooks', () => {
  const valid = validateManifestObject(WORKFLOW_PACK_MANIFEST);
  assert.equal(valid.packId, 'spectro-qc-pack');

  const summary = summarizePackCapabilities(valid, {});
  assert.deepEqual(summary.workflowHooks, {
    triageMatchers: ['baseline-drift'],
    brake1Validators: ['qc-no-unverified-tag', 'sidecar-qc-check'],
    diagnosticProbes: ['repro-baseline-drift', 'probe-peak-window'],
  });

  // Rejects triageMatcher trying to override 5-state role
  assert.throws(
    () => validateManifestObject({
      ...WORKFLOW_PACK_MANIFEST,
      workflowHooks: {
        triageMatchers: [
          { id: 'bad-state', category: 'bug', keywords: ['err'], overrideState: 'wontfix' },
        ],
      },
    }),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID',
  );

  // Rejects brake1Validator with readOnly: false
  assert.throws(
    () => validateManifestObject({
      ...WORKFLOW_PACK_MANIFEST,
      workflowHooks: {
        brake1Validators: [
          { id: 'bad-write', name: 'Mutable', mode: 'command', command: 'echo', args: ['1'], readOnly: false },
        ],
      },
    }),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID',
  );

  // Rejects sidecar brake1Validator when pack declares no sidecar
  assert.throws(
    () => validateManifestObject({
      ...WORKFLOW_PACK_MANIFEST,
      sidecar: undefined,
      workflowHooks: {
        brake1Validators: [
          { id: 'orphan-sidecar', name: 'Orphan', mode: 'sidecar', endpoint: '/validate', readOnly: true },
        ],
      },
    }),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID',
  );
});

test('validateAndVerifyPackEntries enforces integrity.sha256 over manifest.json containing workflowHooks', () => {
  const manifestBuf = Buffer.from(`${JSON.stringify(WORKFLOW_PACK_MANIFEST, null, 2)}\n`, 'utf8');
  const integrity = buildIntegrityManifest([{ path: 'manifest.json', content: manifestBuf }]);

  const ok = validateAndVerifyPackEntries([
    { path: 'manifest.json', content: manifestBuf },
    { path: 'integrity.sha256', content: Buffer.from(integrity, 'utf8') },
  ]);
  assert.equal(ok.manifest.packId, 'spectro-qc-pack');

  // Tampering manifest.json after integrity.sha256 is built must fail
  const tamperedBuf = Buffer.from(
    `${JSON.stringify({ ...WORKFLOW_PACK_MANIFEST, name: 'Tampered' }, null, 2)}\n`,
    'utf8',
  );
  assert.throws(
    () => validateAndVerifyPackEntries([
      { path: 'manifest.json', content: tamperedBuf },
      { path: 'integrity.sha256', content: Buffer.from(integrity, 'utf8') },
    ]),
    (err) => err && err.code === 'ERR_INTEGRITY_MISMATCH',
  );
});

test('DomainPackController exposes validated workflowHooks via overlayContribution without silently activating anything', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-pack-hooks-'));
  try {
    const manifestBuf = Buffer.from(`${JSON.stringify(WORKFLOW_PACK_MANIFEST, null, 2)}\n`, 'utf8');
    const integrity = buildIntegrityManifest([{ path: 'manifest.json', content: manifestBuf }]);
    const zipBytes = createZipArchive([
      { path: 'manifest.json', content: manifestBuf },
      { path: 'integrity.sha256', content: Buffer.from(integrity, 'utf8') },
    ]);
    const zipPath = join(dir, 'spectro-qc-pack.zip');
    await writeFile(zipPath, zipBytes);

    const dirs = {
      packagesDir: join(dir, 'packages'),
      cacheDir: join(dir, 'cache'),
      dataDir: join(dir, 'data'),
      logsDir: join(dir, 'logs'),
    };
    const controller = createDomainPackController({ dirs });
    await controller.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });

    const imported = await controller.importArchive({ archivePath: zipPath, confirmed: true });
    assert.equal(imported.ok, true);
    assert.deepEqual(imported.summary.workflowHooks, {
      triageMatchers: ['baseline-drift'],
      brake1Validators: ['qc-no-unverified-tag', 'sidecar-qc-check'],
      diagnosticProbes: ['repro-baseline-drift', 'probe-peak-window'],
    });

    await controller.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
    const overlay = controller.getOverlayContribution();
    assert.equal(overlay.domainExtensions.length, 1);
    const ext = overlay.domainExtensions[0];
    assert.equal(ext.id, 'spectro-qc-pack');
    assert.equal(ext.workflowHooks.triageMatchers.length, 1);
    assert.equal(ext.workflowHooks.brake1Validators.length, 2);
    assert.equal(ext.workflowHooks.diagnosticProbes.length, 2);
    assert.equal(ext.descriptor.workflowHooks.diagnosticProbes[1].probeTag, '[DEBUG-peak-window]');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
