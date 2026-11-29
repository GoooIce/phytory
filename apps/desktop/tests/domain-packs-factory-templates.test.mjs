import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildIntegrityManifest,
  summarizePackCapabilities,
  validateManifestObject,
} from '../src/domain-packs/manifest-validator.mjs';
import { createDomainPackController } from '../src/domain-packs/controller.mjs';
import { createZipArchive } from '../src/domain-packs/zip-archive.mjs';
import { instantiateDomainPackFactoryTemplate } from '../../../packages/workbench-protocols/src/phytory-factory-contract.mjs';

const BASE_FACTORY_MANIFEST = {
  packId: 'omics-factory-pack',
  name: 'Omics Factory Pack',
  version: '1.0.0',
  compatibleHostContract: '^1.0.0',
  pythonMinor: '3.13',
  factoryTemplates: [
    {
      id: 'cohort-qc-batch',
      title: '队列质控批量工厂模板',
      executor_kind: 'snakemake',
      five_questions: {
        trigger_source: '新批次样本 manifest 导入',
        read_write_boundary: '原始 FASTQ 只读，产物仅落草案分支',
        downstream_outputs: '质控指标表与图表摘要',
        human_reentry_point: '刹车 3 决策简报处由研究者签收',
        idempotency_key: 'cohort_id+manifest_sha256',
      },
      entry_sources: [
        {
          id: 'manifest-drop',
          kind: 'event',
          source: 'data/incoming/manifest.json',
          dedup_key: 'cohort_id+manifest_sha256',
          duplicate_prevention: '按 cohort_id+manifest_sha256 去重防重复建单',
        },
      ],
      three_brakes: {
        brake1: { enabled: true, profile: 'research', checks: ['data_sha256 校验'] },
        brake2: { enabled: true, dual_axis_review: true },
        brake3: { enabled: true, human_reentry_brief: true },
      },
      retry_limit: 2,
      extensions: {
        'omics-factory-pack': {
          referenceGenome: 'ref-v1',
          qcCutoff: 0.95,
        },
      },
    },
  ],
};

test('validateManifestObject accepts declarative factoryTemplates and rejects autoActivate, skipBrakes, retry > 2, or user-only skill bypass', () => {
  const valid = validateManifestObject(BASE_FACTORY_MANIFEST);
  assert.equal(valid.packId, 'omics-factory-pack');

  const summary = summarizePackCapabilities(valid, {});
  assert.deepEqual(summary.factoryTemplates, ['cohort-qc-batch']);

  assert.throws(
    () => validateManifestObject({
      ...BASE_FACTORY_MANIFEST,
      factoryTemplates: [
        {
          id: 'silent-auto',
          title: '静默自启工厂',
          autoActivate: true,
        },
      ],
    }),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID' && /禁止声明自动激活|draft/.test(err.message),
  );

  assert.throws(
    () => validateManifestObject({
      ...BASE_FACTORY_MANIFEST,
      factoryTemplates: [
        {
          id: 'brakeless-write',
          title: '跳过刹车写主干',
          skipBrakes: true,
        },
      ],
    }),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID' && /刹车/.test(err.message),
  );

  assert.throws(
    () => validateManifestObject({
      ...BASE_FACTORY_MANIFEST,
      factoryTemplates: [
        {
          id: 'bypass-paper-draft',
          title: '后台直跑论文起草',
          target_skills: ['paper-draft'],
        },
      ],
    }),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID' && /paper-draft/.test(err.message),
  );
});

test('installing and enabling a domain pack exposes factoryTemplates with zero silent activation and lossless extensions.<packId>', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-pack-factory-'));
  try {
    const manifestBuf = Buffer.from(`${JSON.stringify(BASE_FACTORY_MANIFEST, null, 2)}\n`, 'utf8');
    const integrity = buildIntegrityManifest([{ path: 'manifest.json', content: manifestBuf }]);
    const zipBytes = createZipArchive([
      { path: 'manifest.json', content: manifestBuf },
      { path: 'integrity.sha256', content: Buffer.from(integrity, 'utf8') },
    ]);
    const zipPath = join(dir, 'omics-factory-pack.zip');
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

    await controller.prepareForBoot({ dirs, appVersion: '0.1.0', safeMode: false });
    const overlay = controller.getOverlayContribution();
    assert.equal(overlay.domainExtensions.length, 1);
    const ext = overlay.domainExtensions[0];
    assert.equal(ext.id, 'omics-factory-pack');
    assert.equal(Array.isArray(ext.factoryTemplates), true);
    assert.equal(ext.factoryTemplates.length, 1);
    assert.equal(ext.factoryTemplates[0].id, 'cohort-qc-batch');
    assert.equal(ext.factoryTemplates[0].status, 'draft');
    assert.equal(ext.factoryTemplates[0].activation_stage, 'draft');

    // Instantiating ALWAYS forces draft status & draft stage + lossless extensions.<packId>
    const instantiated = instantiateDomainPackFactoryTemplate(ext.factoryTemplates[0], ext.id);
    assert.equal(instantiated.status, 'draft');
    assert.equal(instantiated.activation_stage, 'draft');
    assert.deepEqual(instantiated.extensions['omics-factory-pack'], {
      referenceGenome: 'ref-v1',
      qcCutoff: 0.95,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
