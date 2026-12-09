import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import {
  DEFAULT_MAX_RESPONSE_BYTES,
  DEFAULT_MAX_STDIN_BUFFER_BYTES,
  JSONRPC_ERRORS,
  PROVENANCE_EXTERNAL_NOT_EVIDENCE,
  buildExternalProvenanceEnvelope,
  createStdioMcpServer,
  encodeFramedMessage,
  formatMcpTextResult,
  isMainModule,
  negotiateProtocolVersion,
  truncateUtf8JsonEnvelope,
} from '../src/mcp-stdio-runtime.mjs';

function makeInMemoryPair() {
  const input = new PassThrough();
  const output = new PassThrough();
  const stderr = new PassThrough();
  const outChunks = [];
  const errChunks = [];
  output.on('data', (c) => outChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c, 'utf8')));
  stderr.on('data', (c) => errChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c, 'utf8')));
  return {
    input,
    output,
    stderr,
    getOutputBuffer: () => Buffer.concat(outChunks),
    getOutputText: () => Buffer.concat(outChunks).toString('utf8'),
    getStderrText: () => Buffer.concat(errChunks).toString('utf8'),
  };
}

function parseNdjsonMessages(text) {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function parseContentLengthMessages(buf) {
  const messages = [];
  let cursor = Buffer.from(buf);
  while (cursor.length > 0) {
    const sep = cursor.indexOf('\r\n\r\n');
    assert.ok(sep >= 0, `Expected Content-Length header separator in: ${cursor.toString('utf8')}`);
    const header = cursor.subarray(0, sep).toString('ascii');
    const match = /^Content-Length:\s*(\d+)$/i.exec(header.trim());
    assert.ok(match, `Malformed Content-Length header: ${header}`);
    const len = Number.parseInt(match[1], 10);
    const start = sep + 4;
    assert.ok(cursor.length >= start + len, `Truncated body: expected ${len} bytes, got ${cursor.length - start}`);
    const body = cursor.subarray(start, start + len).toString('utf8');
    messages.push(JSON.parse(body));
    cursor = cursor.subarray(start + len);
  }
  return messages;
}

describe('Domain Pack SDK: mcp-stdio-runtime.mjs', () => {
  it('handles NDJSON framing, id=0, notifications, server/discover (-32601), unknown method (-32601), unknown tool (-32602), and malformed JSON (-32700)', async () => {
    const { input, output, stderr, getOutputText } = makeInMemoryPair();
    const exitCodes = [];

    const tools = [
      {
        name: 'neutral_echo',
        description: 'Echoes text with external/not_evidence provenance.',
        inputSchema: {
          type: 'object',
          properties: { text: { type: 'string' } },
          required: ['text'],
          additionalProperties: false,
        },
      },
    ];

    const server = createStdioMcpServer({
      serverInfo: { name: 'neutral_test_srv', version: '1.0.0' },
      instructions: 'Neutral test instructions.',
      tools,
      dispatchTool: async (name, args) => {
        if (name === 'neutral_echo') {
          return formatMcpTextResult(
            buildExternalProvenanceEnvelope({ source: 'neutral_test_srv', echoed: args.text }),
          );
        }
        return { unknownTool: true };
      },
      input,
      output,
      stderr,
      installSignalHandlers: false,
      onExit: (code) => exitCodes.push(code),
    });

    server.start();

    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'server/discover', params: {} })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping', params: {} })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'neutral_echo', arguments: { text: '你好世界' } } })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'does_not_exist', arguments: {} } })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'resources/unknown', params: {} })}\n`);
    input.write('{bad-json-payload\n');
    input.end();

    const closed = await server.closed;
    assert.equal(closed.exitCode, 0);
    assert.deepEqual(exitCodes, [0]);

    const raw = getOutputText();
    assert.equal(raw.includes('Content-Length:'), false, 'NDJSON requests must receive NDJSON responses');
    const replies = parseNdjsonMessages(raw);
    assert.equal(replies.length, 8, `Expected 8 replies (no reply for notification), got ${replies.length}`);

    const byId = new Map(replies.map((r) => [r.id, r]));

    assert.equal(byId.get(0)?.error?.code, JSONRPC_ERRORS.METHOD_NOT_FOUND);

    assert.equal(byId.get(1)?.result?.protocolVersion, '2025-03-26');
    assert.equal(byId.get(1)?.result?.serverInfo?.name, 'neutral_test_srv');
    assert.equal(byId.get(1)?.result?.instructions, 'Neutral test instructions.');

    assert.deepEqual(byId.get(2)?.result, {});

    assert.equal(byId.get(3)?.result?.tools?.length, 1);
    assert.equal(byId.get(3)?.result?.tools?.[0]?.name, 'neutral_echo');

    const parsedTool = JSON.parse(byId.get(4).result.content[0].text);
    assert.equal(parsedTool.echoed, '你好世界');
    assert.equal(parsedTool.provenance, PROVENANCE_EXTERNAL_NOT_EVIDENCE);

    // Q6 canonical error code: unknown tool MUST be -32602 (Invalid params)
    assert.equal(byId.get(5)?.error?.code, JSONRPC_ERRORS.INVALID_PARAMS);
    assert.match(byId.get(5)?.error?.message ?? '', /Unknown tool: does_not_exist/);

    // Unknown RPC method MUST stay -32601 (Method not found)
    assert.equal(byId.get(6)?.error?.code, JSONRPC_ERRORS.METHOD_NOT_FOUND);

    // Malformed JSON -> -32700
    assert.equal(byId.get(null)?.error?.code, JSONRPC_ERRORS.PARSE_ERROR);
  });

  it('auto-echoes Content-Length framing across split chunks and multi-byte UTF-8 payloads, and supports mixed framing in one session', async () => {
    const { input, output, stderr, getOutputBuffer } = makeInMemoryPair();
    const server = createStdioMcpServer({
      serverInfo: { name: 'dual_frame_srv', version: '1.0.0' },
      tools: [{ name: 'echo_utf8', description: 'Echo UTF-8', inputSchema: { type: 'object' } }],
      dispatchTool: async (_name, args) =>
        formatMcpTextResult(buildExternalProvenanceEnvelope({ source: 'dual_frame_srv', msg: args.msg })),
      input,
      output,
      stderr,
      installSignalHandlers: false,
      onExit: () => {},
    });
    server.start();

    // Send Content-Length request split right in the middle of the header prefix and multi-byte UTF-8 body
    const clFrame1 = encodeFramedMessage(
      { jsonrpc: '2.0', id: 'cl-1', method: 'tools/call', params: { name: 'echo_utf8', arguments: { msg: '中文载荷🚀' } } },
      'content-length',
    );
    const clBuf1 = Buffer.from(clFrame1, 'utf8');
    input.write(clBuf1.subarray(0, 7)); // "Content"
    input.write(clBuf1.subarray(7, 25));
    input.write(clBuf1.subarray(25));

    // Malformed JSON inside Content-Length frame must reply with Content-Length -32700
    const badBody = '{broken';
    input.write(`Content-Length: ${Buffer.byteLength(badBody, 'utf8')}\r\n\r\n${badBody}`);

    // Unknown tool via Content-Length must reply with Content-Length -32602
    input.write(
      encodeFramedMessage(
        { jsonrpc: '2.0', id: 'cl-unk', method: 'tools/call', params: { name: 'missing_tool', arguments: {} } },
        'content-length',
      ),
    );
    input.end();

    await server.closed;
    const replies = parseContentLengthMessages(getOutputBuffer());
    assert.equal(replies.length, 3);
    const byId = new Map(replies.map((r) => [r.id, r]));
    assert.equal(JSON.parse(byId.get('cl-1').result.content[0].text).msg, '中文载荷🚀');
    assert.equal(byId.get(null)?.error?.code, -32700);
    assert.equal(byId.get('cl-unk')?.error?.code, -32602);
  });

  it('auto-echoes matching framing when NDJSON and Content-Length requests are interleaved', async () => {
    const { input, output, stderr, getOutputText } = makeInMemoryPair();
    const server = createStdioMcpServer({
      serverInfo: { name: 'mixed_srv', version: '1.0.0' },
      tools: [],
      dispatchTool: async () => ({ unknownTool: true }),
      input,
      output,
      stderr,
      installSignalHandlers: false,
      onExit: () => {},
    });
    server.start();

    input.write(encodeFramedMessage({ jsonrpc: '2.0', id: 1, method: 'ping' }, 'ndjson'));
    input.write(encodeFramedMessage({ jsonrpc: '2.0', id: 2, method: 'ping' }, 'content-length'));
    input.end();

    await server.closed;
    const raw = getOutputText();
    const firstNl = raw.indexOf('\n');
    const firstReply = JSON.parse(raw.slice(0, firstNl));
    assert.equal(firstReply.id, 1);

    const rest = raw.slice(firstNl + 1);
    assert.match(rest, /^Content-Length:\s*\d+\r\n\r\n/);
    const secondReplies = parseContentLengthMessages(Buffer.from(rest, 'utf8'));
    assert.equal(secondReplies.length, 1);
    assert.equal(secondReplies[0].id, 2);
  });

  it('enforces bounded stdin buffer cap for both NDJSON and Content-Length frames without crashing', async () => {
    const { input, output, stderr, getOutputText } = makeInMemoryPair();
    const server = createStdioMcpServer({
      serverInfo: { name: 'bounded_srv', version: '1.0.0' },
      tools: [],
      dispatchTool: async () => ({ unknownTool: true }),
      maxStdinBufferBytes: 256,
      input,
      output,
      stderr,
      installSignalHandlers: false,
      onExit: () => {},
    });
    server.start();

    // 1. Oversized NDJSON line (> 256 bytes)
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(400) } })}\n`);
    // 2. Subsequent valid NDJSON frame must still succeed after recovery!
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' })}\n`);
    await new Promise((r) => setImmediate(r));
    // 3. Oversized Content-Length declared header (> 256 bytes)
    input.write('Content-Length: 999999\r\n\r\n');
    input.end();

    await server.closed;
    const raw = getOutputText();
    const clStart = raw.indexOf('Content-Length:');
    assert.ok(clStart > 0, `Expected Content-Length reply after NDJSON replies in: ${raw}`);
    const ndjsonReplies = parseNdjsonMessages(raw.slice(0, clStart));
    assert.equal(ndjsonReplies.length, 2);
    assert.equal(ndjsonReplies[0].id, null);
    assert.equal(ndjsonReplies[0].error?.code, -32600);
    assert.match(ndjsonReplies[0].error?.message ?? '', /maximum buffer size/i);
    assert.equal(ndjsonReplies[1].id, 2);
    assert.deepEqual(ndjsonReplies[1].result, {});

    const clReplies = parseContentLengthMessages(Buffer.from(raw.slice(clStart), 'utf8'));
    assert.equal(clReplies.length, 1);
    assert.equal(clReplies[0].error?.code, -32600);
  });

  it('drains in-flight async tool calls before exiting on stdin end and aborts signal on explicit shutdown', async () => {
    const { input, output, stderr, getOutputText } = makeInMemoryPair();
    let resolveSlow;
    const slowStarted = new Promise((r) => {
      resolveSlow = r;
    });
    let releaseSlow;
    const slowGate = new Promise((r) => {
      releaseSlow = r;
    });

    const exitCodes = [];
    const server = createStdioMcpServer({
      serverInfo: { name: 'drain_srv', version: '1.0.0' },
      tools: [{ name: 'slow_op', description: 'Slow async op', inputSchema: { type: 'object' } }],
      dispatchTool: async (_name, _args, { signal }) => {
        assert.equal(signal.aborted, false);
        resolveSlow();
        await slowGate;
        return formatMcpTextResult(buildExternalProvenanceEnvelope({ source: 'drain_srv', completed: true }));
      },
      input,
      output,
      stderr,
      installSignalHandlers: false,
      onExit: (code) => exitCodes.push(code),
    });
    server.start();

    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 42, method: 'tools/call', params: { name: 'slow_op', arguments: {} } })}\n`);
    await slowStarted;
    // End stdin WHILE slow_op is still in flight!
    input.end();

    await new Promise((r) => setTimeout(r, 30));
    assert.equal(exitCodes.length, 0, 'Server MUST NOT exit while async tool call is in flight');
    assert.equal(server.getInFlightCount(), 1);

    releaseSlow();
    const closed = await server.closed;
    assert.equal(closed.exitCode, 0);
    assert.deepEqual(exitCodes, [0]);

    const replies = parseNdjsonMessages(getOutputText());
    assert.equal(replies.length, 1);
    assert.equal(replies[0].id, 42);
    assert.equal(JSON.parse(replies[0].result.content[0].text).completed, true);
  });

  it('propagates AbortSignal on shutdown() and sanitizes unhandled tool exceptions (-32603)', async () => {
    const { input, output, stderr, getOutputText, getStderrText } = makeInMemoryPair();
    let observedAbort = false;
    let notifyStarted;
    const started = new Promise((r) => {
      notifyStarted = r;
    });

    const server = createStdioMcpServer({
      serverInfo: { name: 'abort_srv', version: '1.0.0' },
      tools: [
        { name: 'boom', description: 'Throws secret', inputSchema: { type: 'object' } },
        { name: 'hang', description: 'Waits for abort', inputSchema: { type: 'object' } },
      ],
      sanitizeError: (msg) => msg.replace(/SECRET_TOKEN_123/g, '[REDACTED]'),
      dispatchTool: async (name, _args, { signal }) => {
        if (name === 'boom') {
          throw new Error('Upstream failed with key SECRET_TOKEN_123');
        }
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            observedAbort = true;
            reject(new Error('aborted'));
          });
          notifyStarted();
        });
      },
      input,
      output,
      stderr,
      installSignalHandlers: false,
      onExit: () => {},
    });
    server.start();

    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'boom', arguments: {} } })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'hang', arguments: {} } })}\n`);
    await started;

    await server.shutdown({ abortInFlight: true, exitCode: 0 });
    assert.equal(observedAbort, true, 'shutdown() must abort active AbortControllers');

    const replies = parseNdjsonMessages(getOutputText());
    const boomReply = replies.find((r) => r.id === 1);
    assert.equal(boomReply?.error?.code, -32603);
    assert.equal(boomReply?.error?.message.includes('SECRET_TOKEN_123'), false);
    assert.match(boomReply?.error?.message ?? '', /\[REDACTED\]/);
    assert.equal(getStderrText().includes('SECRET_TOKEN_123'), false);
  });

  it('suppresses EPIPE on stdout cleanly without throwing uncaught errors', async () => {
    const input = new PassThrough();
    const fakeOutput = new EventEmitter();
    fakeOutput.destroyed = false;
    fakeOutput.writableEnded = false;
    fakeOutput.writableNeedDrain = false;
    fakeOutput.write = () => {
      const err = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
      fakeOutput.emit('error', err);
      return false;
    };

    const exitCodes = [];
    const server = createStdioMcpServer({
      serverInfo: { name: 'epipe_srv', version: '1.0.0' },
      tools: [],
      dispatchTool: async () => ({ unknownTool: true }),
      input,
      output: fakeOutput,
      installSignalHandlers: false,
      onExit: (code) => exitCodes.push(code),
    });
    server.start();

    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`);
    const closed = await server.closed;
    assert.equal(closed.exitCode, 0);
    assert.deepEqual(exitCodes, [0]);
  });

  it('enforces external/not_evidence provenance and UTF-8 byte-capped truncation across ASCII and multi-byte text', () => {
    assert.equal(DEFAULT_MAX_STDIN_BUFFER_BYTES, 10 * 1024 * 1024);
    assert.equal(DEFAULT_MAX_RESPONSE_BYTES, 24 * 1024);
    assert.equal(negotiateProtocolVersion('2025-06-18'), '2025-06-18');
    assert.equal(negotiateProtocolVersion('unknown-version'), '2025-11-25');

    const env = buildExternalProvenanceEnvelope({
      source: 'demo_srv',
      provenance: 'attempted_override',
      items: [{ id: 1, text: '中文测试内容'.repeat(2000) }],
      warnings: [],
    });
    assert.equal(env.provenance, PROVENANCE_EXTERNAL_NOT_EVIDENCE);

    const capped = truncateUtf8JsonEnvelope(env, { maxBytes: 1024, source: 'demo_srv' });
    assert.equal(capped.truncated, true);
    assert.ok(capped.byteLength <= 1024, `Expected <= 1024 UTF-8 bytes, got ${capped.byteLength}`);
    assert.equal(Buffer.byteLength(capped.text, 'utf8'), capped.byteLength);
    const parsed = JSON.parse(capped.text);
    assert.equal(parsed.provenance, PROVENANCE_EXTERNAL_NOT_EVIDENCE);
    assert.equal(parsed.truncated, true);
    assert.equal(capped.text.includes('\uFFFD'), false, 'UTF-8 truncation must never produce replacement characters');

    // Also test isMainModule helper
    assert.equal(isMainModule(import.meta.url, ''), false);
  });
});
