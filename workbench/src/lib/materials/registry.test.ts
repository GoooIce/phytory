import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeGraph } from '../model.ts';
import { formatDshFileMention, isSafeDshMentionPath, tryFormatDshFileMention } from './mention.ts';
import { createDefaultMaterialPluginRegistry, MaterialPluginRegistry } from './registry.ts';
import type { MaterialPlugin } from './types.ts';
import { matchFileReferenceCandidates, resolveNodeWorkspacePath } from './workspace-match.ts';

test('MaterialPluginRegistry resolves built-in plugins by priority and falls back to generic file plugin', () => {
  const registry = createDefaultMaterialPluginRegistry();
  assert.equal(registry.resolve({ name: 'exp1', isDirectory: true }).id, 'folder');
  assert.equal(registry.resolve({ name: 'plot.png', mimeType: 'image/png' }).id, 'image');
  assert.equal(registry.resolve({ name: 'voice.mp3', mimeType: 'audio/mpeg' }).id, 'audio');
  assert.equal(registry.resolve({ name: 'clip.mp4', mimeType: 'video/mp4' }).id, 'video');
  assert.equal(registry.resolve({ name: 'paper.pdf', mimeType: 'application/pdf' }).id, 'pdf');
  assert.equal(registry.resolve({ name: 'counts.csv', mimeType: 'text/csv' }).id, 'table');
  assert.equal(registry.resolve({ name: 'README.md', mimeType: 'text/markdown' }).id, 'markdown');
  assert.equal(registry.resolve({ name: 'notes.txt', mimeType: 'text/plain' }).id, 'text');
  assert.equal(registry.resolve({ name: 'weights.bin', mimeType: 'application/octet-stream' }).id, 'file');
});

test('MaterialPluginRegistry supports replacing existing plugin id and custom priority ordering', () => {
  const registry = new MaterialPluginRegistry();
  const base = createDefaultMaterialPluginRegistry();
  for (const plugin of base.list()) registry.register(plugin);

  const customXlsx: MaterialPlugin = {
    id: 'custom-xlsx',
    kind: 'excel',
    priority: 90,
    label: 'Excel',
    match: candidate => candidate.name.toLowerCase().endsWith('.xlsx'),
    extractSummary: source => ({ kind: 'excel', title: source.file?.name ?? 'book.xlsx' }),
    renderPreview: () => null,
    formatReference: () => ({
      mention: '@book.xlsx',
      summary: '[Excel]',
      isDirectory: false,
      resolvedPath: 'book.xlsx',
      status: 'unmatched',
    }),
  };
  registry.register(customXlsx);
  assert.equal(registry.resolve({ name: 'traits.xlsx' }).id, 'custom-xlsx');
  assert.equal(registry.list()[0].id, 'folder');
  assert.equal(registry.list()[1].id, 'custom-xlsx');
});

test('formatDshFileMention formats plain paths, quoted spaces, closed directory quotes, and rejects unsafe chars', () => {
  assert.equal(formatDshFileMention('data/counts.csv', false), '@data/counts.csv');
  assert.equal(formatDshFileMention('data\\my counts.csv', false), '@"data/my counts.csv"');
  assert.equal(formatDshFileMention('raw/exp1', true), '@raw/exp1/');
  assert.equal(formatDshFileMention('raw/my exp/', true), '@"raw/my exp/"');
  assert.equal(formatDshFileMention(' spaced name .bin', false), '@" spaced name .bin"');
  assert.equal(formatDshFileMention(' dir with space /', true), '@" dir with space /"');
  assert.equal(isSafeDshMentionPath('ok/file.txt'), true);
  assert.equal(isSafeDshMentionPath('bad\nfile.txt'), false);
  assert.equal(isSafeDshMentionPath('bad"file.txt'), false);
  assert.equal(tryFormatDshFileMention('bad\x00file.txt', false), null);
  assert.equal(tryFormatDshFileMention('bad"quote.txt', false), null);
  assert.equal(formatDshFileMention('bad"quote\n.txt', false), '@bad_quote.txt');
  assert.equal(tryFormatDshFileMention('   /', true), null);
  assert.equal(tryFormatDshFileMention('///', true), null);
  assert.throws(() => formatDshFileMention('   ', false), /无效/);
  assert.throws(() => formatDshFileMention('   /', true), /无效/);
});

test('matchFileReferenceCandidates handles matched, ambiguous, unmatched, and folder child resolution', () => {
  assert.deepEqual(
    matchFileReferenceCandidates([{ path: 'data/counts.csv', kind: 'file' }], 'counts.csv', false),
    { workspacePath: 'data/counts.csv', workspacePathStatus: 'matched', workspacePathCandidates: ['data/counts.csv'] },
  );
  assert.deepEqual(
    matchFileReferenceCandidates(
      [{ path: 'a/counts.csv', kind: 'file' }, { path: 'b/counts.csv', kind: 'file' }],
      'counts.csv',
      false,
    ),
    { workspacePath: undefined, workspacePathStatus: 'ambiguous', workspacePathCandidates: ['a/counts.csv', 'b/counts.csv'] },
  );
  assert.deepEqual(
    matchFileReferenceCandidates([{ path: 'data/counts.csv', kind: 'directory' }], 'counts.csv', false),
    { workspacePath: undefined, workspacePathStatus: 'unmatched', workspacePathCandidates: ['data/counts.csv'] },
  );

  const folderNode = decodeGraph({
    nodes: [{
      id: 'folder-1',
      data: {
        kind: 'file',
        question: 'exp1',
        workspacePath: 'raw/exp1',
        workspacePathStatus: 'matched',
        materialPreview: { kind: 'folder', title: 'exp1' },
        entries: [{ id: 'e1', name: 'a.csv', path: 'exp1/sub/a.csv', kind: 'table', size: 10 }],
      },
    }],
    edges: [],
  })!.nodes[0];

  assert.deepEqual(
    resolveNodeWorkspacePath(folderNode, 'exp1'),
    { resolvedPath: 'raw/exp1', status: 'matched', isDirectory: true },
  );
  assert.deepEqual(
    resolveNodeWorkspacePath(folderNode, 'exp1', folderNode.data.entries![0] as never),
    { resolvedPath: 'raw/exp1/sub/a.csv', status: 'matched', isDirectory: false },
  );
});
