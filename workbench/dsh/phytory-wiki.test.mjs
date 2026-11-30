import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { parseMarkdownFrontmatter } from '../../packages/workbench-protocols/src/frontmatter.mjs'
import { readWorkspaceWikiIndex, writeWorkspaceWikiDigest } from './phytory-wiki.mjs'
import { initPhytoryWorkspace, scanPhytoryTruth } from './phytory-store.mjs'

test('workspace scans leave retired automation artifacts and runtime files intact and unprojected', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'phytory-retired-files-'))
  try {
    const paths = ['artifacts/loops', 'artifacts/factories', 'runtime/chief', 'runtime/loops', 'runtime/factories']
    for (const path of paths) {
      const dir = join(workspace, '.phytory', path)
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'existing.md'), 'Existing user-owned content\n')
    }
    await initPhytoryWorkspace(workspace)
    const truth = await scanPhytoryTruth(workspace)
    assert.deepEqual(truth.artifacts, [])
    for (const path of paths) {
      assert.equal(await readFile(join(workspace, '.phytory', path, 'existing.md'), 'utf8'), 'Existing user-owned content\n')
    }
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('Workspace Wiki preserves hand edits, redacts digests, and anchors non-Git files through repeated writes', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'phytory-wiki-'))
  try {
    await writeFile(join(workspace, 'result.txt'), 'abc')
    const input = {
      topicSlug: 'retro-lessons',
      topicTitle: '复盘经验',
      summary: '首轮共识',
      bullets: ['Authorization: Bearer private-test-token'],
      workItemIds: ['slice-1', 'slice-1'],
      anchorFiles: ['result.txt', '../outside.txt', 'missing.txt'],
    }
    const first = await writeWorkspaceWikiDigest(workspace, input)
    assert.deepEqual(first.anchors, {
      work_item_ids: ['slice-1'],
      files: [{ path: 'result.txt', sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' }],
    })
    const path = join(workspace, first.relativePath)
    const initial = await readFile(path, 'utf8')
    assert.doesNotMatch(initial, /private-test-token/)
    await writeFile(path, `${initial}\n人工补充：保留这个结论。\n`)
    await writeWorkspaceWikiDigest(workspace, { ...input, summary: '后续共识', supersededBy: 'slice-2' })
    const page = await readFile(path, 'utf8')
    assert.ok(page.indexOf('后续共识') < page.indexOf('首轮共识'))
    assert.match(page, /人工补充：保留这个结论/)
    assert.match(page, /superseded_by: `slice-2`/)
    assert.equal(parseMarkdownFrontmatter(page).frontmatter.status, 'current')
    const wiki = await readWorkspaceWikiIndex(workspace)
    assert.equal(wiki.wikiPageCount, 2)
    assert.equal(wiki.content.split('\n').filter(line => line.includes('retro-lessons.md')).length, 1)
    assert.match(wiki.content, /后续共识/)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})
