import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractNodeWorkspaceArtifactPaths } from './execution-context.ts';
import { decodeGraph, encodeGraph } from './model.ts';
import { createSessionLogDecoder } from './session-turns.ts';
import {
  commandEntryReferencesWorkspacePath,
  extractToolReadReceiptFromLog,
  hasVerifiedCommandFileRead,
  hasVerifiedFileRead,
  hasVerifiedMemoryRead,
  hasVerifiedScreenInkSnapshot,
  normalizeReceiptWorkspacePath,
  sanitizeToolReadReceipt,
  type TurnToolReadReceipt,
} from './tool-read-receipt.ts';

function jsonl(events: unknown[]): string {
  return events.map(ev => JSON.stringify(ev)).join('\n');
}

test('normalizeReceiptWorkspacePath strips workspace root, normalizes separators, and keeps external absolute paths readable', () => {
  assert.equal(
    normalizeReceiptWorkspacePath('/Users/lab/study/data/exp.csv', '/Users/lab/study'),
    'data/exp.csv',
  );
  assert.equal(
    normalizeReceiptWorkspacePath('/Users/lab/study/data/exp.csv', '/Users/lab/study/'),
    'data/exp.csv',
  );
  assert.equal(
    normalizeReceiptWorkspacePath('./docs//nested/../protocol.md', '/Users/lab/study'),
    'docs/protocol.md',
  );
  assert.equal(
    normalizeReceiptWorkspacePath('reports\\summary.md'),
    'reports/summary.md',
  );
  assert.equal(
    normalizeReceiptWorkspacePath('/tmp/scratch/out.txt', '/Users/lab/study'),
    '/tmp/scratch/out.txt',
  );
  assert.equal(normalizeReceiptWorkspacePath('   '), undefined);
});

test('extractToolReadReceiptFromLog parses real dsh file-read, command, artifact-write, and evidence events while ignoring glob/grep', () => {
  const log = jsonl([
    { type: 'session', id: 'sess-receipt-1', cwd: '/work/project' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    {
      type: 'user/message',
      seq: 2,
      data: { id: 'u1', source: { kind: 'user', rpcId: 'req-1' }, content: '请检查数据并生成报告' },
    },
    // 1. dsh built-in `read` with absolute path + offset/limit + meta.lines tightening
    {
      type: 'tool/call',
      seq: 3,
      data: {
        callId: 'c-read-1',
        name: 'read',
        arguments: JSON.stringify({ file_path: '/work/project/data/exp.csv', offset: 10, limit: 100 }),
      },
    },
    {
      type: 'tool/result',
      seq: 4,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-read-1' },
          isError: false,
          content: [{ type: 'text', text: '<path>/work/project/data/exp.csv</path>\n<content>\n10: a,1\n11: b,2\n42: z,9\n\n(End of file - total 42 lines)\n</content>' }],
        },
        meta: {
          path: '/work/project/data/exp.csv',
          offset: 10,
          lines: [{ number: 10, text: 'a,1' }, { number: 42, text: 'z,9' }],
          totalLines: 42,
        },
      },
    },
    // 2. str_replace_editor view with view_range -> file-read
    {
      type: 'tool/call',
      seq: 5,
      data: {
        callId: 'c-editor-view',
        name: 'str_replace_editor',
        arguments: JSON.stringify({ command: 'view', path: '/work/project/docs/notes.md', view_range: [5, 18] }),
      },
    },
    {
      type: 'tool/result',
      seq: 6,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-editor-view' },
          isError: false,
          content: [{ type: 'text', text: '5: ## Methods' }],
        },
      },
    },
    // 3. PDF page read tool -> file-read with pageRange
    {
      type: 'tool/call',
      seq: 7,
      data: {
        callId: 'c-pdf-read',
        name: 'read_pdf',
        arguments: JSON.stringify({ path: 'papers/study.pdf', start_page: 3, end_page: 5 }),
      },
    },
    {
      type: 'tool/result',
      seq: 8,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-pdf-read' },
          isError: false,
          content: [{ type: 'text', text: 'Page 3-5 extracted' }],
        },
      },
    },
    // 4. glob & grep must NOT become verified file-read entries
    {
      type: 'tool/call',
      seq: 9,
      data: { callId: 'c-glob', name: 'glob', arguments: JSON.stringify({ pattern: 'data/*.csv' }) },
    },
    {
      type: 'tool/result',
      seq: 10,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-glob' },
          isError: false,
          content: [{ type: 'text', text: 'data/unread-file.csv' }],
        },
      },
    },
    {
      type: 'tool/call',
      seq: 11,
      data: { callId: 'c-grep', name: 'grep', arguments: JSON.stringify({ pattern: 'p-value', path: 'data/unread-file.csv' }) },
    },
    {
      type: 'tool/result',
      seq: 12,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-grep' },
          isError: false,
          content: [{ type: 'text', text: 'data/unread-file.csv:3: p-value=0.01' }],
        },
      },
    },
    // 5. bash command succeeding
    {
      type: 'tool/call',
      seq: 13,
      data: {
        callId: 'c-bash-ok',
        name: 'bash',
        arguments: JSON.stringify({ description: 'Run stats script', command: 'python3 scripts/stats.py --in data/exp.csv' }),
      },
    },
    {
      type: 'tool/result',
      seq: 14,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-bash-ok' },
          isError: false,
          content: [{ type: 'text', text: 'mean=3.42' }],
        },
        meta: { exitCode: 0 },
      },
    },
    // 6. write artifact
    {
      type: 'tool/call',
      seq: 15,
      data: {
        callId: 'c-write-1',
        name: 'write',
        arguments: JSON.stringify({ file_path: '/work/project/reports/summary.md', content: '# Summary' }),
      },
    },
    {
      type: 'tool/result',
      seq: 16,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-write-1' },
          isError: false,
          content: [{ type: 'text', text: 'Wrote /work/project/reports/summary.md' }],
        },
      },
    },
    // 7. str_replace_editor edit -> artifact-write
    {
      type: 'tool/call',
      seq: 17,
      data: {
        callId: 'c-editor-edit',
        name: 'str_replace_editor',
        arguments: JSON.stringify({ command: 'str_replace', path: '/work/project/scripts/stats.py', old_str: 'a', new_str: 'b' }),
      },
    },
    {
      type: 'tool/result',
      seq: 18,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-editor-edit' },
          isError: false,
          content: [{ type: 'text', text: 'Updated' }],
        },
      },
    },
    // 8. submit_answer evidence
    {
      type: 'tool/call',
      seq: 19,
      data: {
        callId: 'c-ev-1',
        name: 'submit_answer',
        arguments: JSON.stringify({ summary: '均值显著升高 (p=0.002)' }),
      },
    },
    {
      type: 'tool/result',
      seq: 20,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-ev-1' },
          isError: false,
          content: [{ type: 'text', text: JSON.stringify({ id: 'ev-rec-42', summary: '均值显著升高 (p=0.002)' }) }],
        },
      },
    },
    { type: 'turn/end', seq: 21, data: { turn: 1, reason: { kind: 'completed' } } },
  ]);

  const receipt = extractToolReadReceiptFromLog(log, {
    requestId: 'req-1',
    extractedAt: '2026-12-02T08:20:00.000Z',
  });

  assert.equal(receipt.version, 1);
  assert.equal(receipt.sessionId, 'sess-receipt-1');
  assert.equal(receipt.turn, 1);
  assert.equal(receipt.extractedAt, '2026-12-02T08:20:00.000Z');
  assert.equal(receipt.entries.length, 7);

  assert.deepEqual(receipt.entries[0], {
    id: 'c-read-1',
    kind: 'file-read',
    tool: 'read',
    status: 'ok',
    path: 'data/exp.csv',
    lineRange: { start: 10, end: 42 },
  });
  assert.deepEqual(receipt.entries[1], {
    id: 'c-editor-view',
    kind: 'file-read',
    tool: 'str_replace_editor',
    status: 'ok',
    path: 'docs/notes.md',
    lineRange: { start: 5, end: 18 },
  });
  assert.deepEqual(receipt.entries[2], {
    id: 'c-pdf-read',
    kind: 'file-read',
    tool: 'read_pdf',
    status: 'ok',
    path: 'papers/study.pdf',
    pageRange: { start: 3, end: 5 },
  });
  assert.deepEqual(receipt.entries[3], {
    id: 'c-bash-ok',
    kind: 'command',
    tool: 'bash',
    status: 'ok',
    summary: 'python3 scripts/stats.py --in data/exp.csv',
  });
  assert.deepEqual(receipt.entries[4], {
    id: 'c-write-1',
    kind: 'artifact-write',
    tool: 'write',
    status: 'ok',
    path: 'reports/summary.md',
  });
  assert.deepEqual(receipt.entries[5], {
    id: 'c-editor-edit',
    kind: 'artifact-write',
    tool: 'str_replace_editor',
    status: 'ok',
    path: 'scripts/stats.py',
  });
  assert.deepEqual(receipt.entries[6], {
    id: 'c-ev-1',
    kind: 'evidence',
    tool: 'submit_answer',
    status: 'ok',
    evidenceRecordId: 'ev-rec-42',
    summary: '均值显著升高 (p=0.002)',
  });

  assert.equal(hasVerifiedFileRead(receipt, 'data/exp.csv'), true);
  assert.equal(hasVerifiedFileRead(receipt, './docs/notes.md'), true);
  assert.equal(hasVerifiedFileRead(receipt, 'data/unread-file.csv'), false);
});

test('failed, non-zero exit, and approval-denied tool calls are marked error and NEVER grant verified file-read status', () => {
  const log = jsonl([
    { type: 'session', id: 'sess-err-1', cwd: '/work' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: 'req-err' }, content: '读取缺失文件' } },
    // 1. read with isError: true
    { type: 'tool/call', seq: 3, data: { callId: 'c-read-fail', name: 'read', arguments: JSON.stringify({ file_path: 'data/missing.csv' }) } },
    {
      type: 'tool/result',
      seq: 4,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-read-fail' },
          isError: true,
          content: [{ type: 'text', text: 'ENOENT: no such file or directory' }],
        },
      },
    },
    // 2. bash exiting non-zero via [exit code: 2] even when isError is false
    { type: 'tool/call', seq: 5, data: { callId: 'c-bash-fail', name: 'bash', arguments: JSON.stringify({ command: 'python3 broken.py' }) } },
    {
      type: 'tool/result',
      seq: 6,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-bash-fail' },
          isError: false,
          content: [{ type: 'text', text: 'Traceback...\n[exit code: 2]' }],
        },
      },
    },
    // 3. write denied by runtime host approval
    { type: 'tool/call', seq: 7, data: { callId: 'c-write-denied', name: 'write', arguments: JSON.stringify({ file_path: 'reports/out.md', content: 'x' }) } },
    { type: 'approval/asked', seq: 8, data: { id: 'apr-1', toolName: 'write', callId: 'c-write-denied' } },
    { type: 'approval/decided', seq: 9, data: { id: 'apr-1', outcome: 'deny' } },
    {
      type: 'tool/result',
      seq: 10,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-write-denied' },
          isError: false,
          content: [{ type: 'text', text: 'Permission denied by user' }],
        },
      },
    },
    // 4. rejected submit_answer
    { type: 'tool/call', seq: 11, data: { callId: 'c-ev-fail', name: 'submit_answer', arguments: '{}' } },
    {
      type: 'tool/result',
      seq: 12,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-ev-fail' },
          isError: false,
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'schema invalid' }) }],
        },
      },
    },
    { type: 'turn/end', seq: 13, data: { turn: 1, reason: { kind: 'completed' } } },
  ]);

  const receipt = extractToolReadReceiptFromLog(log, { requestId: 'req-err' });
  assert.equal(receipt.entries.length, 4);
  for (const entry of receipt.entries) {
    assert.equal(entry.status, 'error', `Expected ${entry.id} to have status error`);
  }
  assert.equal(hasVerifiedFileRead(receipt, 'data/missing.csv'), false);
});

test('multi-turn session strictly scopes receipts to the requested turn without leaking parent turn reads', () => {
  const log = jsonl([
    { type: 'session', id: 'sess-carry-1', cwd: '/work' },
    // Turn 1 (parent): reads data/parent.csv and runs a script
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: 'req-parent' }, content: '分析父文件' } },
    { type: 'tool/call', seq: 3, data: { callId: 'c-p1', name: 'read', arguments: JSON.stringify({ file_path: 'data/parent.csv' }) } },
    { type: 'tool/result', seq: 4, data: { message: { source: { kind: 'tool', callId: 'c-p1' }, isError: false, content: [{ type: 'text', text: '1: ok' }] } } },
    { type: 'assistant/message', seq: 5, data: { message: { id: 'a1', content: '父回复' } } },
    { type: 'turn/end', seq: 6, data: { turn: 1, reason: { kind: 'completed' } } },
    // Turn 2 (child 1): zero tool calls!
    { type: 'turn/start', seq: 7, data: { turn: 2 } },
    { type: 'user/message', seq: 8, data: { id: 'u2', source: { kind: 'user', rpcId: 'req-child-no-tools' }, content: '直接总结上文' } },
    { type: 'assistant/message', seq: 9, data: { message: { id: 'a2', content: '无需读盘直接总结。' } } },
    { type: 'turn/end', seq: 10, data: { turn: 2, reason: { kind: 'completed' } } },
    // Turn 3 (child 2): reads only docs/child.md
    { type: 'turn/start', seq: 11, data: { turn: 3 } },
    { type: 'user/message', seq: 12, data: { id: 'u3', source: { kind: 'user', rpcId: 'req-child-read' }, content: '读取子文档' } },
    { type: 'tool/call', seq: 13, data: { callId: 'c-c3', name: 'read_file', arguments: JSON.stringify({ path: 'docs/child.md', start_line: 1, end_line: 20 }) } },
    { type: 'tool/result', seq: 14, data: { message: { source: { kind: 'tool', callId: 'c-c3' }, isError: false, content: [{ type: 'text', text: '# Child' }] } } },
    { type: 'assistant/message', seq: 15, data: { message: { id: 'a3', content: '子回复' } } },
    { type: 'turn/end', seq: 16, data: { turn: 3, reason: { kind: 'completed' } } },
  ]);

  const turn2Receipt = extractToolReadReceiptFromLog(log, { requestId: 'req-child-no-tools' });
  assert.equal(turn2Receipt.turn, 2);
  assert.deepEqual(turn2Receipt.entries, []);
  assert.equal(hasVerifiedFileRead(turn2Receipt, 'data/parent.csv'), false);

  const turn3Receipt = extractToolReadReceiptFromLog(log, { turnNumber: 3 });
  assert.equal(turn3Receipt.turn, 3);
  assert.equal(turn3Receipt.entries.length, 1);
  assert.equal(turn3Receipt.entries[0].path, 'docs/child.md');
  assert.deepEqual(turn3Receipt.entries[0].lineRange, { start: 1, end: 20 });
  assert.equal(hasVerifiedFileRead(turn3Receipt, 'data/parent.csv'), false);
  assert.equal(hasVerifiedFileRead(turn3Receipt, 'docs/child.md'), true);

  // Explicit unknown requestId fails closed with empty entries (never leaks earlier turns)
  const missingReceipt = extractToolReadReceiptFromLog(log, { requestId: 'req-does-not-exist' });
  assert.deepEqual(missingReceipt.entries, []);
});

test('missing or corrupt JSONL logs degrade cleanly without throwing and toolReadReceipt round-trips through decodeGraph/encodeGraph', () => {
  const emptyReceipt = extractToolReadReceiptFromLog('', { sessionId: 'sess-empty' });
  assert.equal(emptyReceipt.version, 1);
  assert.equal(emptyReceipt.sessionId, 'sess-empty');
  assert.deepEqual(emptyReceipt.entries, []);

  const corruptLog = [
    '{"type":"session","id":"sess-corrupt","cwd":"/work"}',
    '{truncated-json-line',
    'not json at all',
    JSON.stringify({ type: 'turn/start', seq: 1, data: { turn: 1 } }),
    JSON.stringify({ type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: 'r1' }, content: 'hi' } }),
    JSON.stringify({ type: 'tool/call', seq: 3, data: { callId: 'c1', name: 'read', arguments: '{bad-json' } }),
    JSON.stringify({ type: 'tool/result', seq: 4, data: { message: { source: { kind: 'tool', callId: 'c1' }, isError: false, content: [{ type: 'text', text: '<path>/work/data/ok.csv</path>\n<content>\n1: x\n</content>' }] } } }),
    JSON.stringify({ type: 'turn/end', seq: 5, data: { turn: 1, reason: { kind: 'completed' } } }),
  ].join('\n');

  const recovered = extractToolReadReceiptFromLog(corruptLog, { requestId: 'r1' });
  assert.equal(recovered.sessionId, 'sess-corrupt');
  assert.equal(recovered.entries.length, 1);
  assert.equal(recovered.entries[0].path, 'data/ok.csv');
  assert.equal(recovered.entries[0].status, 'ok');

  const persistedReceipt: TurnToolReadReceipt = {
    version: 1,
    sessionId: 'sess-rt-1',
    turn: 2,
    extractedAt: '2026-12-02T08:30:00.000Z',
    entries: [
      {
        id: 'c1',
        kind: 'file-read',
        tool: 'read',
        status: 'ok',
        path: 'data/exp.csv',
        lineRange: { start: 1, end: 50 },
      },
      {
        id: 'c2',
        kind: 'command',
        tool: 'bash',
        status: 'error',
        summary: 'python3 fail.py',
        errorDetail: 'exit code 1',
      },
    ],
  };

  const decoded = decodeGraph({
    version: 1,
    state: {
      nodes: [
        {
          id: 'n1',
          position: { x: 0, y: 0 },
          data: {
            kind: 'thought',
            question: 'Q',
            response: 'A',
            dshTurnState: 'completed',
            toolReadReceipt: persistedReceipt,
          },
        },
      ],
      edges: [],
    },
  })!;

  assert.deepEqual(decoded.nodes[0].data.toolReadReceipt, persistedReceipt);
  const encoded = encodeGraph(decoded, decoded);
  const redecoded = decodeGraph(encoded)!;
  assert.deepEqual(redecoded.nodes[0].data.toolReadReceipt, persistedReceipt);

  // Clearing toolReadReceipt deletes cleanly
  const cleared = {
    ...redecoded,
    nodes: redecoded.nodes.map(n => ({ ...n, data: { ...n.data, toolReadReceipt: undefined } })),
  };
  const redecodedCleared = decodeGraph(encodeGraph(cleared, redecoded))!;
  assert.equal(redecodedCleared.nodes[0].data.toolReadReceipt, undefined);
  assert.equal(sanitizeToolReadReceipt({ version: 99, entries: [] }), undefined);
});

test('commandEntryReferencesWorkspacePath and hasVerifiedCommandFileRead recognize genuine ok script/command reads while rejecting substrings, ls/directory listings, and failed commands', () => {
  const receipt: TurnToolReadReceipt = {
    version: 1,
    sessionId: 'sess-script-1',
    turn: 1,
    extractedAt: '2026-12-02T09:00:00Z',
    entries: [
      { id: 'c1', kind: 'command', tool: 'bash', status: 'ok', summary: 'python3 -c "import pandas as pd; df = pd.read_csv(\'data/exp.csv\'); print(df.shape)"' },
      { id: 'c2', kind: 'command', tool: 'bash', status: 'ok', summary: 'python3 scripts/parse.py --input=/work/project/docs/assay-protocol.pdf --pages 1-5' },
      { id: 'c3', kind: 'command', tool: 'python', status: 'ok', summary: 'import openpyxl; wb = openpyxl.load_workbook("./data/my cohort.xlsx")' },
      // Substring trap (must NOT match data/exp.csv or data/notes.md!)
      { id: 'c4', kind: 'command', tool: 'bash', status: 'ok', summary: 'python3 scripts/check.py data/exp.csv.bak backup/data/notes.md' },
      // Directory-only ls / find / stat / echo (must NOT count as reading contents!)
      { id: 'c5', kind: 'command', tool: 'bash', status: 'ok', summary: 'ls -la data/ && ls -lh data/unlisted.csv && stat data/unlisted.csv && echo data/unlisted.csv' },
      // Chained cd + ls + actual python read (the python segment DOES match!)
      { id: 'c6', kind: 'command', tool: 'bash', status: 'ok', summary: 'cd /work/project && ls data/ && python3 -c "open(\'data/chained.csv\').read()"' },
      // Failed / non-zero exit command (NEVER verifies!)
      { id: 'c7', kind: 'command', tool: 'bash', status: 'error', summary: 'python3 scripts/fail.py data/failed.csv', errorDetail: 'exit code 1' },
    ],
  };

  assert.equal(hasVerifiedCommandFileRead(receipt, 'data/exp.csv', '/work/project'), true);
  assert.equal(hasVerifiedCommandFileRead(receipt, 'docs/assay-protocol.pdf', '/work/project'), true);
  assert.equal(hasVerifiedCommandFileRead(receipt, 'data/my cohort.xlsx', '/work/project'), true);
  assert.equal(hasVerifiedCommandFileRead(receipt, 'data/chained.csv', '/work/project'), true);

  // Strict negatives: substrings, directory listings, and failed commands MUST return false
  assert.equal(hasVerifiedCommandFileRead(receipt, 'data/notes.md', '/work/project'), false);
  assert.equal(hasVerifiedCommandFileRead(receipt, 'data/unlisted.csv', '/work/project'), false);
  assert.equal(hasVerifiedCommandFileRead(receipt, 'data/failed.csv', '/work/project'), false);

  // Direct entry-level check on substring vs exact token
  assert.equal(
    commandEntryReferencesWorkspacePath(receipt.entries[3], 'data/exp.csv', { workspaceRoot: '/work/project' }),
    false,
  );
  assert.equal(
    commandEntryReferencesWorkspacePath(receipt.entries[3], 'data/exp.csv.bak', { workspaceRoot: '/work/project' }),
    true,
  );
  assert.equal(
    commandEntryReferencesWorkspacePath(receipt.entries[4], 'data/unlisted.csv', { workspaceRoot: '/work/project' }),
    false,
  );
});

test('extractToolReadReceiptFromLog projects directly from ParsedSession (first arg or options.parsed) with canonical callId and denied-approval exclusion', () => {
  const decoder = createSessionLogDecoder();
  decoder.appendEvents([
    { type: 'session', id: 'sess-parsed-rcpt', cwd: '/repo/app' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: 'rpc-parsed' }, content: '检查文件' } },
    // toolCallId-only result with meta.lines
    { type: 'tool/call', seq: 3, data: { callId: 'c-msg-id', name: 'read', arguments: JSON.stringify({ file_path: '/repo/app/src/index.ts' }) } },
    { type: 'tool/result', seq: 4, data: { message: { toolCallId: 'c-msg-id', isError: false, content: [{ type: 'text', text: '1: export {}' }] }, meta: { path: '/repo/app/src/index.ts', lines: [{ number: 1, text: 'export {}' }, { number: 8, text: 'end' }], totalLines: 20 } } },
    // data.callId-only result denied by approval/decided (outcome 'rejected')
    { type: 'tool/call', seq: 5, data: { callId: 'c-denied-data', name: 'read', arguments: JSON.stringify({ file_path: '/repo/app/src/secret.ts' }) } },
    { type: 'approval/asked', seq: 6, data: { id: 'apr-sec', toolName: 'read', callId: 'c-denied-data' } },
    { type: 'approval/decided', seq: 7, data: { id: 'apr-sec', outcome: 'rejected' } },
    { type: 'tool/result', seq: 8, data: { callId: 'c-denied-data', message: { source: { kind: 'tool' }, isError: false, content: [{ type: 'text', text: 'denied' }] } } },
    // non-zero meta.exitCode without text marker
    { type: 'tool/call', seq: 9, data: { callId: 'c-cmd-exit', name: 'bash', arguments: JSON.stringify({ command: 'npm test' }) } },
    { type: 'tool/result', seq: 10, data: { message: { source: { kind: 'tool', callId: 'c-cmd-exit' }, isError: false, content: [{ type: 'text', text: 'failed' }] }, meta: { exitCode: 3 } } },
    { type: 'turn/end', seq: 11, data: { turn: 1, reason: { kind: 'completed' } } },
  ]);
  const parsed = decoder.finish();

  const fromFirstArg = extractToolReadReceiptFromLog(parsed, {
    requestId: 'rpc-parsed',
    extractedAt: '2026-12-03T00:00:00.000Z',
  });
  const fromOption = extractToolReadReceiptFromLog('', {
    parsed,
    turn: parsed.turns[0],
    extractedAt: '2026-12-03T00:00:00.000Z',
  });

  assert.deepEqual(fromFirstArg, fromOption);
  assert.equal(fromFirstArg.entries.length, 3);
  assert.deepEqual(fromFirstArg.entries[0], {
    id: 'c-msg-id',
    kind: 'file-read',
    tool: 'read',
    status: 'ok',
    path: 'src/index.ts',
    lineRange: { start: 1, end: 8 },
  });
  assert.deepEqual(fromFirstArg.entries[1], {
    id: 'c-denied-data',
    kind: 'file-read',
    tool: 'read',
    status: 'error',
    path: 'src/secret.ts',
    errorDetail: '审批已拒绝',
  });
  assert.deepEqual(fromFirstArg.entries[2], {
    id: 'c-cmd-exit',
    kind: 'command',
    tool: 'bash',
    status: 'error',
    summary: 'npm test',
    errorDetail: 'exit code 3',
  });
  assert.equal(hasVerifiedFileRead(fromFirstArg, 'src/index.ts'), true);
  assert.equal(hasVerifiedFileRead(fromFirstArg, 'src/secret.ts'), false);
});

test('extractToolReadReceiptFromLog classifies mcp__* calls as mcp-read with external/not_evidence provenance, never grants file-read or evidence status, and round-trips through graph persistence', () => {
  const log = jsonl([
    { type: 'session', id: 'sess-mcp-rcpt', cwd: '/work/project' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: 'req-mcp-1' }, content: '查询外部参考信息' } },
    {
      type: 'tool/call',
      seq: 3,
      data: {
        callId: 'c-mcp-ok',
        name: 'mcp__smoke_stub__smoke_lookup',
        arguments: JSON.stringify({ query: 'baseline-record-42' }),
      },
    },
    {
      type: 'tool/result',
      seq: 4,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-mcp-ok' },
          isError: false,
          content: [{
            type: 'text',
            text: JSON.stringify({
              source: 'smoke_stub_mcp',
              query: 'baseline-record-42',
              provenance: 'external/not_evidence',
              items: [{ id: 'smoke-item-1' }],
            }),
          }],
        },
      },
    },
    // Approval-rejected undeclared MCP tool -> status: 'error', provenance: 'external/not_evidence'
    {
      type: 'tool/call',
      seq: 5,
      data: {
        callId: 'c-mcp-denied',
        name: 'mcp__smoke_stub__smoke_undeclared_op',
        arguments: JSON.stringify({ action: 'mutate' }),
      },
    },
    { type: 'approval/asked', seq: 6, data: { id: 'apr-mcp', toolName: 'mcp__smoke_stub__smoke_undeclared_op', callId: 'c-mcp-denied' } },
    { type: 'approval/decided', seq: 7, data: { id: 'apr-mcp', outcome: 'rejected' } },
    {
      type: 'tool/result',
      seq: 8,
      data: {
        callId: 'c-mcp-denied',
        message: {
          source: { kind: 'tool', callId: 'c-mcp-denied' },
          isError: true,
          content: [{ type: 'text', text: 'Error: the user rejected tool "mcp__smoke_stub__smoke_undeclared_op"' }],
        },
      },
    },
    { type: 'turn/end', seq: 9, data: { turn: 1, reason: { kind: 'completed' } } },
  ]);

  const receipt = extractToolReadReceiptFromLog(log, {
    requestId: 'req-mcp-1',
    extractedAt: '2026-12-05T10:00:00.000Z',
  });
  assert.equal(receipt.entries.length, 2);
  assert.equal(receipt.entries[0].kind, 'mcp-read');
  assert.equal(receipt.entries[0].tool, 'mcp__smoke_stub__smoke_lookup');
  assert.equal(receipt.entries[0].mcpServer, 'smoke_stub');
  assert.equal(receipt.entries[0].mcpTool, 'smoke_lookup');
  assert.equal(receipt.entries[0].provenance, 'external/not_evidence');
  assert.equal(receipt.entries[0].status, 'ok');
  assert.match(receipt.entries[0].summary ?? '', /baseline-record-42/);

  assert.equal(receipt.entries[1].kind, 'mcp-read');
  assert.equal(receipt.entries[1].status, 'error');
  assert.equal(receipt.entries[1].provenance, 'external/not_evidence');
  assert.equal(receipt.entries[1].errorDetail, '审批已拒绝');

  // External MCP reads NEVER verify workspace file reads
  assert.equal(hasVerifiedFileRead(receipt, 'baseline-record-42', '/work/project'), false);
  assert.equal(hasVerifiedCommandFileRead(receipt, 'baseline-record-42', '/work/project'), false);

  // Persistence round-trip & automatic external/not_evidence enforcement in sanitizeToolReadReceipt
  const sanitized = sanitizeToolReadReceipt({
    version: 1,
    sessionId: 'sess-mcp-rcpt',
    extractedAt: '2026-12-05T10:00:00.000Z',
    entries: [{ id: 'c1', kind: 'mcp-read', tool: 'mcp__smoke_stub__smoke_lookup', status: 'ok', mcpServer: 'smoke_stub', mcpTool: 'smoke_lookup' }],
  });
  assert.equal(sanitized?.entries[0].provenance, 'external/not_evidence');

  const decoded = decodeGraph({
    version: 1,
    state: {
      nodes: [{
        id: 'n-mcp',
        position: { x: 0, y: 0 },
        data: { kind: 'thought', question: 'Q', response: 'A', dshTurnState: 'completed', toolReadReceipt: receipt },
      }],
      edges: [],
    },
  })!;
  assert.deepEqual(decoded.nodes[0].data.toolReadReceipt, receipt);
  const redecoded = decodeGraph(encodeGraph(decoded, decoded))!;
  assert.deepEqual(redecoded.nodes[0].data.toolReadReceipt, receipt);
});

test('extractToolReadReceiptFromLog extracts command, file-read, and artifact-write entries from ok run_forma calls and feeds Output Citation while rejecting failed, denied, non-JSON, or escaping paths', () => {
  const log = jsonl([
    { type: 'session', id: 'sess-forma-rcpt', cwd: '/work/lab' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, data: { id: 'u1', source: { kind: 'user', rpcId: 'req-forma-1' }, content: '建一个实验支架并检查旧模型' } },
    // 1. Successful run_forma eval reading script + exporting glb/png/svg (also contains out-of-workspace trap to verify filtering)
    {
      type: 'tool/call',
      seq: 3,
      data: {
        callId: 'c-forma-eval',
        name: 'run_forma',
        arguments: JSON.stringify({
          subcommand: 'eval',
          file: 'models/bracket.forma',
          out: 'models/bracket.glb',
          render: 'models/bracket_iso.png',
          draw: 'models/bracket.svg',
        }),
      },
    },
    {
      type: 'tool/result',
      seq: 4,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-forma-eval' },
          isError: false,
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              subcommand: 'eval',
              command: 'forma eval --out models/bracket.glb --render models/bracket_iso.png --draw models/bracket.svg --json models/bracket.forma',
              workspaceBound: true,
              exitCode: 0,
              artifacts: [
                { path: 'models/bracket.glb', kind: 'mesh', format: 'glb' },
                { path: 'models/bracket_iso.png', kind: 'render', format: 'png' },
                { path: 'models/bracket.svg', kind: 'drawing', format: 'svg' },
                { path: '../outside/escape.glb', kind: 'mesh', format: 'glb' },
              ],
              exportedPaths: ['models/bracket.glb', '/etc/passwd'],
              readFiles: ['models/bracket.forma', '../secret.forma'],
              provenance: { engine: 'forma', binaryMode: 'configured' },
            }),
          }],
        },
      },
    },
    // 2. Successful run_forma inspect (inspectedPath + readFiles deduplicated)
    {
      type: 'tool/call',
      seq: 5,
      data: {
        callId: 'c-forma-inspect',
        name: 'run_forma',
        arguments: JSON.stringify({ subcommand: 'inspect', file: 'models/existing.stl' }),
      },
    },
    {
      type: 'tool/result',
      seq: 6,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-forma-inspect' },
          isError: false,
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              subcommand: 'inspect',
              command: 'forma inspect --json models/existing.stl',
              workspaceBound: true,
              exitCode: 0,
              inspectedPath: 'models/existing.stl',
              readFiles: ['models/existing.stl'],
              artifacts: [],
              exportedPaths: [],
              provenance: { engine: 'forma', binaryMode: 'configured' },
            }),
          }],
        },
      },
    },
    // 3. Failed run_forma (ok: false, exitCode: 1) MUST emit ONLY error command entry, zero writes/reads
    {
      type: 'tool/call',
      seq: 7,
      data: {
        callId: 'c-forma-fail',
        name: 'run_forma',
        arguments: JSON.stringify({ subcommand: 'eval', file: 'models/broken.forma', out: 'models/broken.glb' }),
      },
    },
    {
      type: 'tool/result',
      seq: 8,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-forma-fail' },
          isError: false,
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: false,
              code: 'FORMA_NONZERO_EXIT',
              subcommand: 'eval',
              command: 'forma eval --out models/broken.glb --json models/broken.forma',
              workspaceBound: true,
              exitCode: 1,
              error: 'syntax error at line 3',
              artifacts: [{ path: 'models/broken.glb', kind: 'mesh', format: 'glb' }],
              exportedPaths: ['models/broken.glb'],
              readFiles: ['models/broken.forma'],
            }),
          }],
        },
      },
    },
    // 4. Approval-denied run_forma MUST emit ONLY error command entry, zero writes/reads
    {
      type: 'tool/call',
      seq: 9,
      data: {
        callId: 'c-forma-denied',
        name: 'run_forma',
        arguments: JSON.stringify({ subcommand: 'render', code: 'box(1,1,1)', out: 'models/denied.png' }),
      },
    },
    { type: 'approval/asked', seq: 10, data: { id: 'apr-forma', toolName: 'run_forma', callId: 'c-forma-denied' } },
    { type: 'approval/decided', seq: 11, data: { id: 'apr-forma', outcome: 'deny' } },
    {
      type: 'tool/result',
      seq: 12,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-forma-denied' },
          isError: true,
          content: [{ type: 'text', text: 'denied by user' }],
        },
      },
    },
    // 5. Thrown confinement error (isError: true, plain text)
    {
      type: 'tool/call',
      seq: 13,
      data: {
        callId: 'c-forma-throw',
        name: 'run_forma',
        arguments: JSON.stringify({ subcommand: 'eval', code: 'box(1,1,1)', out: '../evil.glb' }),
      },
    },
    {
      type: 'tool/result',
      seq: 14,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-forma-throw' },
          isError: true,
          content: [{ type: 'text', text: 'out escapes workspace root' }],
        },
      },
    },
    // 6. Malformed / non-JSON output with isError: false MUST fail closed to status: 'error'
    {
      type: 'tool/call',
      seq: 15,
      data: {
        callId: 'c-forma-nonjson',
        name: 'run_forma',
        arguments: JSON.stringify({ subcommand: 'eval', file: 'models/corrupt.forma', out: 'models/corrupt.glb' }),
      },
    },
    {
      type: 'tool/result',
      seq: 16,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-forma-nonjson' },
          isError: false,
          content: [{ type: 'text', text: 'unexpected non-json crash output' }],
        },
      },
    },
    { type: 'turn/end', seq: 17, data: { turn: 1, reason: { kind: 'completed' } } },
  ]);

  const receipt = extractToolReadReceiptFromLog(log, {
    requestId: 'req-forma-1',
    extractedAt: '2026-12-06T14:50:00.000Z',
  });

  // Expected entries:
  // eval: 1 command + 1 file-read + 3 artifact-write = 5
  // inspect: 1 command + 1 file-read = 2
  // fail: 1 command (error)
  // denied: 1 command (error)
  // throw: 1 command (error)
  // nonjson: 1 command (error)
  // total = 11
  assert.equal(receipt.entries.length, 11);

  assert.deepEqual(receipt.entries[0], {
    id: 'c-forma-eval',
    kind: 'command',
    tool: 'run_forma',
    status: 'ok',
    summary: 'forma eval --out models/bracket.glb --render models/bracket_iso.png --draw models/bracket.svg --json models/bracket.forma',
  });
  assert.deepEqual(receipt.entries[1], {
    id: 'c-forma-eval:read:1',
    kind: 'file-read',
    tool: 'run_forma',
    status: 'ok',
    path: 'models/bracket.forma',
  });
  assert.deepEqual(receipt.entries.slice(2, 5), [
    { id: 'c-forma-eval:artifact:1', kind: 'artifact-write', tool: 'run_forma', status: 'ok', path: 'models/bracket.glb' },
    { id: 'c-forma-eval:artifact:2', kind: 'artifact-write', tool: 'run_forma', status: 'ok', path: 'models/bracket_iso.png' },
    { id: 'c-forma-eval:artifact:3', kind: 'artifact-write', tool: 'run_forma', status: 'ok', path: 'models/bracket.svg' },
  ]);

  assert.deepEqual(receipt.entries[5], {
    id: 'c-forma-inspect',
    kind: 'command',
    tool: 'run_forma',
    status: 'ok',
    summary: 'forma inspect --json models/existing.stl',
  });
  assert.deepEqual(receipt.entries[6], {
    id: 'c-forma-inspect:read:1',
    kind: 'file-read',
    tool: 'run_forma',
    status: 'ok',
    path: 'models/existing.stl',
  });

  assert.equal(receipt.entries[7].kind, 'command');
  assert.equal(receipt.entries[7].status, 'error');
  assert.equal(receipt.entries[7].errorDetail, 'syntax error at line 3');

  assert.equal(receipt.entries[8].kind, 'command');
  assert.equal(receipt.entries[8].status, 'error');
  assert.equal(receipt.entries[8].errorDetail, '审批已拒绝');

  assert.equal(receipt.entries[9].kind, 'command');
  assert.equal(receipt.entries[9].status, 'error');
  assert.equal(receipt.entries[9].errorDetail, 'out escapes workspace root');

  assert.equal(receipt.entries[10].id, 'c-forma-nonjson');
  assert.equal(receipt.entries[10].kind, 'command');
  assert.equal(receipt.entries[10].status, 'error');
  assert.equal(receipt.entries[10].summary, 'forma eval --out models/corrupt.glb models/corrupt.forma');
  assert.equal(receipt.entries[10].errorDetail, 'unexpected non-json crash output');

  // run_forma command summary write paths (--out/--render/--draw) MUST NOT grant command-read credit
  assert.equal(commandEntryReferencesWorkspacePath(receipt.entries[0], 'models/bracket.glb'), false);
  assert.equal(commandEntryReferencesWorkspacePath(receipt.entries[0], 'models/bracket_iso.png'), false);
  assert.equal(commandEntryReferencesWorkspacePath(receipt.entries[0], 'models/bracket.svg'), false);
  assert.equal(hasVerifiedCommandFileRead(receipt, 'models/bracket.glb'), false);
  assert.equal(hasVerifiedCommandFileRead(receipt, 'models/bracket_iso.png'), false);
  assert.equal(hasVerifiedCommandFileRead(receipt, 'models/bracket.svg'), false);
  assert.equal(hasVerifiedFileRead(receipt, 'models/bracket.glb'), false);

  // Verified file-reads come strictly from explicit `file-read` entries
  assert.equal(hasVerifiedFileRead(receipt, 'models/bracket.forma'), true);
  assert.equal(hasVerifiedFileRead(receipt, 'models/existing.stl'), true);
  assert.equal(hasVerifiedFileRead(receipt, 'models/broken.forma'), false);
  assert.equal(hasVerifiedFileRead(receipt, 'models/corrupt.forma'), false);
  assert.equal(hasVerifiedFileRead(receipt, '../secret.forma'), false);

  const decoded = decodeGraph({
    version: 1,
    state: {
      nodes: [{
        id: 'n-forma',
        position: { x: 0, y: 0 },
        data: { kind: 'thought', question: 'Q', response: 'A', dshTurnState: 'completed', toolReadReceipt: receipt },
      }],
      edges: [],
    },
  })!;
  assert.deepEqual(extractNodeWorkspaceArtifactPaths(decoded.nodes[0]), [
    'models/bracket.glb',
    'models/bracket_iso.png',
    'models/bracket.svg',
  ]);
  const redecoded = decodeGraph(encodeGraph(decoded, decoded))!;
  assert.deepEqual(redecoded.nodes[0].data.toolReadReceipt, receipt);
});

test('extractToolReadReceiptFromLog deterministically extracts Desktop Timeline Memory reads and Screen Ink snapshots alongside existing receipts and round-trips through graph persistence', () => {
  const log = jsonl([
    { type: 'session', id: 'sess-adr0041-1', cwd: '/work/project' },
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    {
      type: 'user/message',
      seq: 2,
      data: {
        id: 'u-ink-1',
        source: { kind: 'user', rpcId: 'req-ink-1' },
        content: [
          { type: 'text', text: '看看我刚才在 Zotero 圈出来的那张曲线异常点' },
          {
            type: 'image',
            screenInk: {
              snapshotId: 'ink-snap-001',
              source: 'user-ink-composite',
              appName: 'Zotero',
              capturedAt: '2026-12-19T10:12:05Z',
              keyframeId: 'kf-ink-001',
            },
          },
        ],
      },
    },
    // 1. Existing file read stays unaffected
    {
      type: 'tool/call',
      seq: 3,
      data: { callId: 'c-file-1', name: 'read', arguments: JSON.stringify({ file_path: '/work/project/data/curve.csv' }) },
    },
    {
      type: 'tool/result',
      seq: 4,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-file-1' },
          isError: false,
          content: [{ type: 'text', text: '<path>/work/project/data/curve.csv</path>\n1: x,y' }],
        },
      },
    },
    // 2. Timeline memory search -> memory-read with apps, timeRange, entryIds, keyframeIds
    {
      type: 'tool/call',
      seq: 5,
      data: {
        callId: 'c-mem-search',
        name: 'timeline_memory_search',
        arguments: JSON.stringify({
          query: 'dose response curve',
          apps: ['Zotero', 'Preview'],
          startTime: '2026-12-19T10:00:00Z',
          endTime: '2026-12-19T10:15:00Z',
        }),
      },
    },
    {
      type: 'tool/result',
      seq: 6,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-mem-search' },
          isError: false,
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              apps: ['Zotero', 'Preview'],
              timeRange: { start: '2026-12-19T10:00:00Z', end: '2026-12-19T10:15:00Z' },
              entries: [
                { id: 'mem-101', appName: 'Zotero', keyframeId: 'kf-201' },
                { id: 'mem-102', appName: 'Preview' },
              ],
            }),
          }],
        },
      },
    },
    // 3. Timeline memory frame read -> memory-read with single keyframeId
    {
      type: 'tool/call',
      seq: 7,
      data: {
        callId: 'c-mem-frame',
        name: 'timeline_memory_get_frame',
        arguments: JSON.stringify({ keyframeId: 'kf-201' }),
      },
    },
    {
      type: 'tool/result',
      seq: 8,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-mem-frame' },
          isError: false,
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              appName: 'Zotero',
              entryId: 'mem-101',
              keyframeId: 'kf-201',
              capturedAt: '2026-12-19T10:08:30Z',
            }),
          }],
        },
      },
    },
    // 4. Policy-denied memory read -> status: 'error', never verified
    {
      type: 'tool/call',
      seq: 9,
      data: {
        callId: 'c-mem-denied',
        name: 'timeline_memory_search',
        arguments: JSON.stringify({ appName: 'RestrictedApp' }),
      },
    },
    {
      type: 'tool/result',
      seq: 10,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-mem-denied' },
          isError: false,
          content: [{
            type: 'text',
            text: JSON.stringify({ ok: false, policyDecision: 'deny', error: 'blocked by ReadPolicyHook' }),
          }],
        },
      },
    },
    // 5. Screen ink snapshot tool read -> screen-ink-snapshot
    {
      type: 'tool/call',
      seq: 11,
      data: {
        callId: 'c-ink-tool',
        name: 'screen_ink_read_snapshot',
        arguments: JSON.stringify({ snapshotId: 'ink-snap-002' }),
      },
    },
    {
      type: 'tool/result',
      seq: 12,
      data: {
        message: {
          source: { kind: 'tool', callId: 'c-ink-tool' },
          isError: false,
          content: [{
            type: 'text',
            text: JSON.stringify({
              ok: true,
              snapshotId: 'ink-snap-002',
              source: 'display:1',
              appName: 'GraphPad Prism',
              capturedAt: '2026-12-19T10:12:40Z',
              keyframeId: 'kf-ink-002',
            }),
          }],
        },
      },
    },
    { type: 'turn/end', seq: 13, data: { turn: 1, reason: { kind: 'completed' } } },
  ]);

  const receipt = extractToolReadReceiptFromLog(log, {
    requestId: 'req-ink-1',
    extractedAt: '2026-12-19T10:13:00.000Z',
  });

  // Existing file-read preserved
  assert.equal(hasVerifiedFileRead(receipt, 'data/curve.csv'), true);

  // User-attached Screen Ink snapshot extracted deterministically
  const userInk = receipt.entries.find(e => e.kind === 'screen-ink-snapshot' && e.snapshotId === 'ink-snap-001');
  assert.ok(userInk, 'expected user-attached screen-ink-snapshot receipt');
  assert.equal(userInk.status, 'ok');
  assert.equal(userInk.provenance, 'screen-ink');
  assert.equal(userInk.snapshotSource, 'user-ink-composite');
  assert.deepEqual(userInk.apps, ['Zotero']);
  assert.deepEqual(userInk.timeRange, { start: '2026-12-19T10:12:05Z', end: '2026-12-19T10:12:05Z' });
  assert.deepEqual(userInk.keyframeIds, ['kf-ink-001']);
  assert.match(userInk.summary ?? '', /Zotero/);
  assert.match(userInk.summary ?? '', /ink-snap-001/);

  // Tool-read Screen Ink snapshot extracted
  const toolInk = receipt.entries.find(e => e.kind === 'screen-ink-snapshot' && e.snapshotId === 'ink-snap-002');
  assert.ok(toolInk, 'expected tool screen-ink-snapshot receipt');
  assert.equal(toolInk.provenance, 'screen-ink');
  assert.equal(toolInk.snapshotSource, 'display:1');
  assert.deepEqual(toolInk.apps, ['GraphPad Prism']);

  // Timeline memory search & frame read extracted
  const memSearch = receipt.entries.find(e => e.id === 'c-mem-search');
  assert.ok(memSearch);
  assert.equal(memSearch.kind, 'memory-read');
  assert.equal(memSearch.status, 'ok');
  assert.equal(memSearch.provenance, 'desktop-timeline-memory');
  assert.deepEqual(memSearch.apps, ['Zotero', 'Preview']);
  assert.deepEqual(memSearch.timeRange, { start: '2026-12-19T10:00:00Z', end: '2026-12-19T10:15:00Z' });
  assert.deepEqual(memSearch.memoryEntryIds, ['mem-101', 'mem-102']);
  assert.deepEqual(memSearch.keyframeIds, ['kf-201']);
  assert.match(memSearch.summary ?? '', /Zotero/);
  assert.match(memSearch.summary ?? '', /Preview/);

  const memFrame = receipt.entries.find(e => e.id === 'c-mem-frame');
  assert.ok(memFrame);
  assert.equal(memFrame.kind, 'memory-read');
  assert.equal(memFrame.status, 'ok');
  assert.deepEqual(memFrame.apps, ['Zotero']);
  assert.deepEqual(memFrame.memoryEntryIds, ['mem-101']);
  assert.deepEqual(memFrame.keyframeIds, ['kf-201']);

  const memDenied = receipt.entries.find(e => e.id === 'c-mem-denied');
  assert.ok(memDenied);
  assert.equal(memDenied.kind, 'memory-read');
  assert.equal(memDenied.status, 'error');
  assert.equal(memDenied.errorDetail, 'blocked by ReadPolicyHook');

  // Verification helpers distinguish verified reads vs denied/unmatched
  assert.equal(hasVerifiedMemoryRead(receipt, { appName: 'Zotero', entryId: 'mem-101', keyframeId: 'kf-201' }), true);
  assert.equal(hasVerifiedMemoryRead(receipt, { appName: 'RestrictedApp' }), false);
  assert.equal(hasVerifiedMemoryRead(receipt, { entryId: 'mem-999' }), false);
  assert.equal(hasVerifiedScreenInkSnapshot(receipt, 'ink-snap-001'), true);
  assert.equal(hasVerifiedScreenInkSnapshot(receipt, 'ink-snap-002'), true);
  assert.equal(hasVerifiedScreenInkSnapshot(receipt, 'ink-snap-missing'), false);

  // Sanitization & graph persistence round-trip preserves all new fields
  const sanitized = sanitizeToolReadReceipt(receipt);
  assert.deepEqual(sanitized, receipt);
  const decoded = decodeGraph({
    version: 1,
    state: {
      nodes: [{
        id: 'n-mem',
        position: { x: 0, y: 0 },
        data: { kind: 'thought', question: 'Q', response: 'A', dshTurnState: 'completed', toolReadReceipt: receipt },
      }],
      edges: [],
    },
  })!;
  const redecoded = decodeGraph(encodeGraph(decoded, decoded))!;
  assert.deepEqual(redecoded.nodes[0].data.toolReadReceipt, receipt);
});
