import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WorkspaceBytesReadResult } from '../host-bridge.ts';
import { decodeGraph } from '../model.ts';
import {
  loadChunksUntilLine,
  loadInitialTextChunk,
  loadNextTextChunk,
} from './text-chunks.ts';
import { sha256Hex } from './workspace-reference.ts';

function makeWorkspaceTextNode(path = 'logs/large.log', name = 'large.log') {
  return decodeGraph({
    nodes: [{
      id: 'txt-chunk-1',
      data: {
        kind: 'file',
        question: name,
        sourceOrigin: 'workspace-ref',
        workspacePath: path,
        workspacePathStatus: 'matched',
        materialPreview: { kind: 'text', title: name },
      },
    }],
    edges: [],
  })!.nodes[0];
}

function createSliceReader(bytes: Uint8Array) {
  const digest = sha256Hex(bytes);
  return async (input: {
    workspaceId: string;
    path: string;
    offset?: number;
    length?: number;
  }): Promise<WorkspaceBytesReadResult> => {
    const offset = input.offset ?? 0;
    const length = input.length ?? bytes.byteLength;
    const end = Math.min(bytes.byteLength, offset + length);
    const slice = bytes.subarray(offset, end);
    return {
      ok: true,
      path: input.path,
      size: bytes.byteLength,
      offset,
      bytesRead: slice.byteLength,
      truncated: end < bytes.byteLength,
      sha256: digest,
      fingerprint: digest,
      bytes: slice,
    };
  };
}

test('loadInitialTextChunk and loadNextTextChunk stitch multibyte UTF-8 chunks without replacement chars or split lines', async () => {
  const fullText = Array.from({ length: 12 }, (_v, idx) => `第${idx + 1}行：玉米低氮响应记录`).join('\n');
  const fullBytes = new TextEncoder().encode(fullText);
  const node = makeWorkspaceTextNode();
  const readWorkspaceBytesFn = createSliceReader(fullBytes);

  // Choose chunkSize = 47 bytes so it cuts straight through a 3-byte UTF-8 Chinese character!
  const chunk1 = await loadInitialTextChunk(
    { node, workspaceId: 'ws-1' },
    { chunkBytes: 47, readWorkspaceBytesFn },
  );
  assert.equal(chunk1.ok, true);
  if (!chunk1.ok) return;
  assert.equal(chunk1.state.hasMoreBytes, true);
  assert.equal(chunk1.state.text.includes('\uFFFD'), false);

  let current = chunk1.state;
  let guard = 0;
  while (current.hasMoreBytes && guard < 20) {
    guard += 1;
    const next = await loadNextTextChunk(
      { node, workspaceId: 'ws-1' },
      current,
      { chunkBytes: 47, readWorkspaceBytesFn },
    );
    assert.equal(next.ok, true);
    if (!next.ok) return;
    current = next.state;
  }

  assert.equal(current.hasMoreBytes, false);
  assert.equal(current.text, fullText);
  assert.equal(current.text.includes('\uFFFD'), false);
});

test('loadChunksUntilLine auto-advances bounded chunks until target line is loaded for jump-back', async () => {
  const lines = Array.from({ length: 40 }, (_v, idx) => `line-${idx + 1}: value=${idx * 3}`);
  const fullBytes = new TextEncoder().encode(lines.join('\n'));
  const node = makeWorkspaceTextNode();
  const readWorkspaceBytesFn = createSliceReader(fullBytes);

  const initial = await loadInitialTextChunk(
    { node, workspaceId: 'ws-1' },
    { chunkBytes: 80, readWorkspaceBytesFn },
  );
  assert.equal(initial.ok, true);
  if (!initial.ok) return;
  assert.ok(initial.state.text.split('\n').length < 25, 'initial chunk only covers early lines');

  const reached = await loadChunksUntilLine(
    { node, workspaceId: 'ws-1' },
    initial.state,
    30,
    { chunkBytes: 80, maxAutoChunks: 12, readWorkspaceBytesFn },
  );
  assert.equal(reached.ok, true);
  if (!reached.ok) return;
  const loadedLines = reached.state.text.split('\n');
  assert.ok(loadedLines.length >= 30);
  assert.equal(loadedLines[29], 'line-30: value=87');
});
