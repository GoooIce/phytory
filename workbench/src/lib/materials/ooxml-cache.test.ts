import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseDocx, renderDocxToMarkdown } from './docx-parser.ts';

async function loadMaterialsHandlerFactory(): Promise<
  (ctx: unknown, config?: unknown) => (req: IncomingMessage, res: ServerResponse) => Promise<void>
> {
  const modPath = '../../../dsh/materials.mjs';
  const mod = await import(modPath) as {
    createMaterialsHandler: (ctx: unknown, config?: unknown) => (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  };
  return mod.createMaterialsHandler;
}
import { syncCompanionMarkdownCache } from './ooxml-cache.ts';
import { buildTestZip } from './ooxml-test-zip.ts';
import { docxMaterialPlugin } from './plugins/docx.ts';
import { pptxMaterialPlugin } from './plugins/pptx.ts';
import { parsePptx, renderPptxToMarkdown } from './pptx-parser.ts';
import { sha256Hex } from './workspace-reference.ts';

async function buildDocxWithBody(paragraphText: string): Promise<Uint8Array> {
  const buf = await buildTestZip({
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:r><w:t>方案说明</w:t></w:r></w:p>
          <w:p><w:r><w:t>${paragraphText}</w:t></w:r></w:p>
        </w:body>
      </w:document>`,
  });
  return new Uint8Array(buf);
}

async function buildPptxWithNotes(notesText: string): Promise<Uint8Array> {
  const buf = await buildTestZip({
    'ppt/presentation.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
      </p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships>
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
      </Relationships>`,
    'ppt/slides/slide1.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:p><a:r><a:t>实验总结</a:t></a:r></a:p></p:txBody></p:sp>
        </p:spTree></p:cSld>
      </p:sld>`,
    'ppt/slides/_rels/slide1.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships>
        <Relationship Id="rIdN1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
      </Relationships>`,
    'ppt/notesSlides/notesSlide1.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:p><a:r><a:t>${notesText}</a:t></a:r></a:p></p:txBody></p:sp>
        </p:spTree></p:cSld>
      </p:notes>`,
  });
  return new Uint8Array(buf);
}

test('syncCompanionMarkdownCache skips unbound workspaces and fails gracefully when host cache is offline', async () => {
  let readCalls = 0;
  let writeCalls = 0;
  const sha = 'a'.repeat(64);

  const unbound = await syncCompanionMarkdownCache({
    workspaceId: null,
    sourceSha256: sha,
    format: 'docx',
    markdown: '# Title\n',
    readCacheFn: async () => { readCalls += 1; return { ok: true, hit: false, stale: false }; },
    writeCacheFn: async () => { writeCalls += 1; return { ok: true }; },
  });
  assert.equal(unbound.synced, false);
  assert.equal(readCalls, 0);
  assert.equal(writeCalls, 0);

  const offline = await syncCompanionMarkdownCache({
    workspaceId: 'ws-1',
    sourceSha256: sha,
    format: 'docx',
    markdown: '# Title\n',
    readCacheFn: async () => { throw new Error('network down'); },
    writeCacheFn: async () => { throw new Error('network down'); },
  });
  assert.equal(offline.synced, false);
});

test('syncCompanionMarkdownCache writes real .phytory/runtime/source-cache/*.md via dsh host and invalidates/rebuilds on source sha256 change', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'phytory-ooxml-cache-'));
  const workspaceId = 'ws-ooxml';
  const createMaterialsHandler = await loadMaterialsHandlerFactory();
  const handler = createMaterialsHandler({
    workspaceRegistry: {
      get: (id: string) => (id === workspaceId ? { workspaceId, path: dir } : null),
    },
  });
  const server = createServer((req, res) => { void handler(req, res); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}/thoughtdag/api/materials/source-cache`;

  const readCacheFn = async (input: { workspaceId: string; sha256?: string; sourcePath?: string }) => {
    const params = new URLSearchParams({ workspaceId: input.workspaceId });
    if (input.sha256) params.set('sha256', input.sha256);
    if (input.sourcePath) params.set('sourcePath', input.sourcePath);
    const res = await fetch(`${baseUrl}?${params.toString()}`);
    const payload = await res.json() as Record<string, unknown>;
    return {
      ok: res.ok,
      status: res.status,
      hit: payload.hit === true,
      stale: payload.stale === true,
      sha256: typeof payload.sha256 === 'string' ? payload.sha256 : undefined,
      relativePath: typeof payload.relativePath === 'string' ? payload.relativePath : undefined,
      content: typeof payload.content === 'string' ? payload.content : undefined,
    };
  };
  const writeCacheFn = async (input: { workspaceId: string; sourceSha256: string; sourcePath?: string; content: string; format?: string }) => {
    const res = await fetch(baseUrl, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify(input),
    });
    const payload = await res.json() as Record<string, unknown>;
    return {
      ok: res.ok,
      status: res.status,
      sha256: typeof payload.sha256 === 'string' ? payload.sha256 : undefined,
      relativePath: typeof payload.relativePath === 'string' ? payload.relativePath : undefined,
    };
  };

  try {
    // 1. Write DOCX v1 to disk and sync companion cache
    const docxV1 = await buildDocxWithBody('第一版实验记录');
    await writeFile(join(dir, 'plan.docx'), docxV1);
    const shaV1 = sha256Hex(docxV1);
    const parsedV1 = await parseDocx(docxV1);
    const firstSync = await syncCompanionMarkdownCache({
      workspaceId,
      sourceSha256: shaV1,
      sourcePath: 'plan.docx',
      format: 'docx',
      markdown: renderDocxToMarkdown(parsedV1, 'plan.docx'),
      readCacheFn,
      writeCacheFn,
    });
    assert.equal(firstSync.synced, true);
    assert.equal(firstSync.rebuilt, true);
    assert.equal(firstSync.cacheHit, false);
    assert.equal(firstSync.relativePath, `.phytory/runtime/source-cache/${shaV1}.md`);

    // Verify file on disk + .phytory/.gitignore covers runtime/
    const mdV1 = await readFile(join(dir, firstSync.relativePath!), 'utf8');
    assert.match(mdV1, /第一版实验记录/);
    const gitignore = await readFile(join(dir, '.phytory', '.gitignore'), 'utf8');
    assert.match(gitignore, /runtime\//);

    // 2. Second sync with identical sha256 is a cache hit (no rewrite)
    const secondSync = await syncCompanionMarkdownCache({
      workspaceId,
      sourceSha256: shaV1,
      sourcePath: 'plan.docx',
      format: 'docx',
      markdown: renderDocxToMarkdown(parsedV1, 'plan.docx'),
      readCacheFn,
      writeCacheFn,
    });
    assert.equal(secondSync.synced, true);
    assert.equal(secondSync.cacheHit, true);
    assert.equal(secondSync.rebuilt, false);

    // 3. Overwrite plan.docx on disk (v2) -> old sha256 is stale -> rebuild under new sha256
    const docxV2 = await buildDocxWithBody('第二版修订结论');
    await writeFile(join(dir, 'plan.docx'), docxV2);
    const shaV2 = sha256Hex(docxV2);
    assert.notEqual(shaV2, shaV1);

    const staleCheck = await readCacheFn({ workspaceId, sha256: shaV1, sourcePath: 'plan.docx' });
    assert.equal(staleCheck.hit, false);
    assert.equal(staleCheck.stale, true);

    const parsedV2 = await parseDocx(docxV2);
    const rebuiltSync = await syncCompanionMarkdownCache({
      workspaceId,
      sourceSha256: shaV2,
      sourcePath: 'plan.docx',
      format: 'docx',
      markdown: renderDocxToMarkdown(parsedV2, 'plan.docx'),
      readCacheFn,
      writeCacheFn,
    });
    assert.equal(rebuiltSync.synced, true);
    assert.equal(rebuiltSync.rebuilt, true);
    assert.equal(rebuiltSync.relativePath, `.phytory/runtime/source-cache/${shaV2}.md`);
    const mdV2 = await readFile(join(dir, rebuiltSync.relativePath!), 'utf8');
    assert.match(mdV2, /第二版修订结论/);

    // 4. Verify PPTX companion cache includes Speaker Notes
    const pptxBytes = await buildPptxWithNotes('重点回应审稿人关于样本量的提问');
    await writeFile(join(dir, 'review.pptx'), pptxBytes);
    const pptSha = sha256Hex(pptxBytes);
    const parsedDeck = await parsePptx(pptxBytes);
    const pptSync = await syncCompanionMarkdownCache({
      workspaceId,
      sourceSha256: pptSha,
      sourcePath: 'review.pptx',
      format: 'pptx',
      markdown: renderPptxToMarkdown(parsedDeck, 'review.pptx'),
      readCacheFn,
      writeCacheFn,
    });
    assert.equal(pptSync.synced, true);
    const pptMd = await readFile(join(dir, pptSync.relativePath!), 'utf8');
    assert.match(pptMd, /演讲者备注/);
    assert.match(pptMd, /重点回应审稿人关于样本量的提问/);

    // 5. Verify plugins attach companionCachePath when extractSummary is invoked with bound workspaceId
    const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        __dshThoughtDagHost: {
          researchMaterials: {
            readSourceCache: readCacheFn,
            writeSourceCache: writeCacheFn,
          },
        },
      },
    });
    try {
      const docxCopy = new Uint8Array(docxV2.byteLength);
      docxCopy.set(docxV2);
      const docxSummary = await docxMaterialPlugin.extractSummary(
        { file: new File([docxCopy], 'plan.docx') },
        { workspaceId, sourcePath: 'plan.docx', fileVersion: shaV2 },
      );
      assert.equal(docxSummary.companionCachePath, `.phytory/runtime/source-cache/${shaV2}.md`);

      const pptCopy = new Uint8Array(pptxBytes.byteLength);
      pptCopy.set(pptxBytes);
      const pptSummary = await pptxMaterialPlugin.extractSummary(
        { file: new File([pptCopy], 'review.pptx') },
        { workspaceId, sourcePath: 'review.pptx', fileVersion: pptSha },
      );
      assert.equal(pptSummary.companionCachePath, `.phytory/runtime/source-cache/${pptSha}.md`);
    } finally {
      if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
      else Reflect.deleteProperty(globalThis, 'window');
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});
