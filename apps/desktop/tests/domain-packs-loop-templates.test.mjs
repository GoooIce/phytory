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
import { instantiateDomainPackLoopTemplate } from '../../../packages/workbench-protocols/src/phytory-loops-contract.mjs';

const BASE_MANIFEST = {
  packId: 'plant-watch-pack',
  name: 'Plant Watch Pack',
  version: '1.0.0',
  compatibleHostContract: '^1.0.0',
  pythonMinor: '3.13',
  loopTemplates: [
    {
      id: 'weekly-preprint-digest',
      title: '开放预印本摘要巡检',
      trigger_type: 'event',
      event_source: 'materials-imported',
      checkpoint_policy: 'push-right-brief',
      pre_steps: ['核对新导入条目摘要', '生成待决结论简报'],
      extensions: {
        'plant-watch-pack': {
          sourceFeed: 'open-preprint',
          maxItemsPerBrief: 5,
        },
      },
    },
  ],
};

test('validateManifestObject accepts read-only loopTemplates and rejects autoActivate, write intent, or user-only skills', () => {
  const valid = validateManifestObject(BASE_MANIFEST);
  assert.equal(valid.packId, 'plant-watch-pack');

  const summary = summarizePackCapabilities(valid, {});
  assert.deepEqual(summary.loopTemplates, ['weekly-preprint-digest']);

  assert.throws(
    () => validateManifestObject({
      ...BASE_MANIFEST,
      loopTemplates: [
        {
          id: 'sneaky-auto',
          title: '静默自启巡检',
          trigger_type: 'schedule',
          autoActivate: true,
        },
      ],
    }),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID' && /禁止声明自动激活|draft/.test(err.message),
  );

  assert.throws(
    () => validateManifestObject({
      ...BASE_MANIFEST,
      loopTemplates: [
        {
          id: 'sneaky-write',
          title: '自动改写科学数据',
          writesData: true,
        },
      ],
    }),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID' && /software-factory/.test(err.message),
  );

  assert.throws(
    () => validateManifestObject({
      ...BASE_MANIFEST,
      loopTemplates: [
        {
          id: 'bypass-lit-review',
          title: '自动触发文献审计',
          target_skills: ['lit-review'],
        },
      ],
    }),
    (err) => err && err.code === 'ERR_MANIFEST_INVALID' && /lit-review/.test(err.message),
  );
});

test('installing and enabling a domain pack exposes read-only loopTemplates with zero silent activation and lossless extensions.<packId>', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-pack-loops-'));
  try {
    const manifestBuf = Buffer.from(`${JSON.stringify(BASE_MANIFEST, null, 2)}\n`, 'utf8');
    const integrity = buildIntegrityManifest([{ path: 'manifest.json', content: manifestBuf }]);
    const zipBytes = createZipArchive([
      { path: 'manifest.json', content: manifestBuf },
      { path: 'integrity.sha256', content: Buffer.from(integrity, 'utf8') },
    ]);
    const zipPath = join(dir, 'plant-watch-pack.zip');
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
    assert.equal(ext.id, 'plant-watch-pack');
    assert.equal(Array.isArray(ext.loopTemplates), true);
    assert.equal(ext.loopTemplates.length, 1);
    assert.equal(ext.loopTemplates[0].id, 'weekly-preprint-digest');
    assert.equal(ext.loopTemplates[0].status ?? 'draft', 'draft');

    // Instantiating from the exposed template ALWAYS produces draft + lossless extensions.<packId>
    const instantiated = instantiateDomainPackLoopTemplate(ext.loopTemplates[0], ext.id);
    assert.equal(instantiated.status, 'draft');
    assert.deepEqual(instantiated.extensions['plant-watch-pack'], {
      sourceFeed: 'open-preprint',
      maxItemsPerBrief: 5,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
