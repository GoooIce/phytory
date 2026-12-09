/**
 * Zero-dependency Node `stdio` MCP JSON-RPC 2.0 runtime for Phytory Domain Pack
 * MCP Servers (ADR-0019, ADR-0024).
 *
 * Self-contained single file with zero relative or third-party imports so it
 * ships directly as an `integrity.sha256`-verified sibling module inside
 * `.phytorypack/mcp/mcp-stdio-runtime.mjs` under `ELECTRON_RUN_AS_NODE=1` or
 * plain Node 22+.
 *
 * Contracts enforced:
 *  - Dual framing (`Content-Length` LSP headers + newline-delimited NDJSON)
 *    with automatic per-request response framing echo.
 *  - Bounded `stdin` buffering (`maxStdinBufferBytes`) rejecting oversized
 *    frames fail-closed (`-32600`) without unbounded `Buffer.concat`.
 *  - Graceful shutdown: tracks in-flight async calls, drains them before exit
 *    on `stdin` EOF, propagates `AbortSignal` on shutdown/cancellation, and
 *    suppresses `EPIPE` on `stdout` cleanly.
 *  - Canonical JSON-RPC error codes: `-32700` parse error, `-32600` invalid
 *    request / buffer cap, `-32601` unknown method (including `server/discover`),
 *    `-32602` unknown `tools/call` tool name, `-32603` internal error.
 *  - Standardized `external/not_evidence` provenance envelope and UTF-8
 *    byte-capped JSON truncation helpers.
 */
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PROVENANCE_EXTERNAL_NOT_EVIDENCE = 'external/not_evidence';
export const DEFAULT_MAX_STDIN_BUFFER_BYTES = 10 * 1024 * 1024;
export const DEFAULT_MAX_RESPONSE_BYTES = 24 * 1024;

export const SUPPORTED_MCP_PROTOCOL_VERSIONS = Object.freeze([
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
  '2024-10-07',
]);

export const JSONRPC_ERRORS = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Determine whether `import.meta.url` is the direct CLI entrypoint, safe across
 * symlinks and platform path normalizations.
 */
export function isMainModule(importMetaUrl, argv1 = process.argv[1]) {
  if (!importMetaUrl || typeof argv1 !== 'string' || !argv1.trim()) return false;
  try {
    return realpathSync(fileURLToPath(importMetaUrl)) === realpathSync(argv1);
  } catch {
    try {
      return pathToFileURL(resolve(argv1)).href === importMetaUrl;
    } catch {
      return false;
    }
  }
}

/**
 * Negotiate MCP protocol version against supported versions.
 */
export function negotiateProtocolVersion(
  requested,
  supportedVersions = SUPPORTED_MCP_PROTOCOL_VERSIONS,
) {
  const list =
    Array.isArray(supportedVersions) && supportedVersions.length > 0
      ? supportedVersions
      : SUPPORTED_MCP_PROTOCOL_VERSIONS;
  if (typeof requested === 'string') {
    const trimmed = requested.trim();
    if (trimmed && list.includes(trimmed)) {
      return trimmed;
    }
  }
  return list[0];
}

/**
 * Encode a JSON-RPC message using either NDJSON or LSP `Content-Length` framing.
 */
export function encodeFramedMessage(message, framing = 'ndjson') {
  const json = JSON.stringify(message);
  if (framing === 'content-length') {
    const byteLen = Buffer.byteLength(json, 'utf8');
    return `Content-Length: ${byteLen}\r\n\r\n${json}`;
  }
  return `${json}\n`;
}

/**
 * Build a standardized `external/not_evidence` payload envelope.
 * Always enforces `provenance: "external/not_evidence"`.
 */
export function buildExternalProvenanceEnvelope(
  fields = {},
  { source = undefined, includeFetchedAt = false } = {},
) {
  const base = isPlainObject(fields) ? fields : {};
  const resolvedSource = base.source !== undefined ? base.source : source;
  const envelope = {
    ...(resolvedSource !== undefined ? { source: resolvedSource } : {}),
    ...base,
    ...(includeFetchedAt && !base.fetchedAt ? { fetchedAt: new Date().toISOString() } : {}),
    provenance: PROVENANCE_EXTERNAL_NOT_EVIDENCE,
    truncated: Boolean(base.truncated),
  };
  return envelope;
}

function sliceUtf16Safe(str, targetLen) {
  if (targetLen <= 0) return '';
  if (targetLen >= str.length) return str;
  let end = targetLen;
  const lastCode = str.charCodeAt(end - 1);
  // Avoid splitting a UTF-16 surrogate pair
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return str.slice(0, end);
}

function shrinkLongestStringInObject(rootObj, factor = 0.55) {
  let longestPath = null;
  let longestLen = 0;

  function walk(node, path) {
    if (typeof node === 'string') {
      if (node.length > longestLen) {
        longestLen = node.length;
        longestPath = path;
      }
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        walk(node[i], [...path, i]);
      }
      return;
    }
    if (isPlainObject(node)) {
      for (const [k, v] of Object.entries(node)) {
        if (path.length === 0 && (k === 'provenance' || k === 'source' || k === 'fetchedAt' || k === 'generatedAt')) {
          continue;
        }
        walk(v, [...path, k]);
      }
    }
  }

  walk(rootObj, []);
  if (!longestPath || longestLen <= 32) return false;

  let parent = rootObj;
  for (let i = 0; i < longestPath.length - 1; i += 1) {
    parent = parent[longestPath[i]];
  }
  const key = longestPath[longestPath.length - 1];
  const nextLen = Math.max(24, Math.floor(longestLen * factor));
  parent[key] = `${sliceUtf16Safe(parent[key], nextLen)}…`;
  return true;
}

/**
 * Enforce a strict UTF-8 byte cap on a JSON response envelope while preserving
 * valid JSON structure and `provenance: "external/not_evidence"`.
 */
export function truncateUtf8JsonEnvelope(
  envelope,
  {
    maxBytes = DEFAULT_MAX_RESPONSE_BYTES,
    source = 'mcp_server',
    warningMessage = null,
    customCompact = null,
    fallbackNotice = null,
  } = {},
) {
  const limit = Number.isInteger(maxBytes) && maxBytes > 64 ? maxBytes : DEFAULT_MAX_RESPONSE_BYTES;
  let text = JSON.stringify(envelope);
  let byteLength = Buffer.byteLength(text, 'utf8');
  if (byteLength <= limit) {
    return {
      text,
      envelope,
      truncated: Boolean(envelope?.truncated),
      byteLength,
    };
  }

  const copy = JSON.parse(text);
  copy.truncated = true;
  copy.provenance = PROVENANCE_EXTERNAL_NOT_EVIDENCE;

  if (Array.isArray(copy.warnings)) {
    const warn = warningMessage || `Response truncated to ${Math.round(limit / 1024)} KB UTF-8 budget.`;
    if (!copy.warnings.includes(warn)) {
      copy.warnings.push(warn);
    }
  }

  if (typeof customCompact === 'function') {
    customCompact(copy, limit);
    text = JSON.stringify(copy);
    byteLength = Buffer.byteLength(text, 'utf8');
    if (byteLength <= limit) {
      return { text, envelope: copy, truncated: true, byteLength };
    }
  }

  text = JSON.stringify(copy);
  byteLength = Buffer.byteLength(text, 'utf8');

  // 1. Trim trailing items while > 1 item remains
  if (Array.isArray(copy.items)) {
    while (copy.items.length > 1 && byteLength > limit) {
      copy.items.pop();
      text = JSON.stringify(copy);
      byteLength = Buffer.byteLength(text, 'utf8');
    }
  }

  // 2. Progressively shrink longest string fields
  let guard = 0;
  while (byteLength > limit && guard < 64) {
    guard += 1;
    const target = Array.isArray(copy.items) && copy.items.length === 1 ? copy.items[0] : copy;
    let shrunk = shrinkLongestStringInObject(target, 0.55);
    if (!shrunk && target !== copy) {
      shrunk = shrinkLongestStringInObject(copy, 0.55);
    }
    if (!shrunk) break;
    text = JSON.stringify(copy);
    byteLength = Buffer.byteLength(text, 'utf8');
  }

  // 3. Drop remaining items / extra warnings if still over budget
  if (Array.isArray(copy.items)) {
    while (copy.items.length > 0 && byteLength > limit) {
      copy.items.pop();
      text = JSON.stringify(copy);
      byteLength = Buffer.byteLength(text, 'utf8');
    }
  }
  if (Array.isArray(copy.warnings)) {
    while (copy.warnings.length > 1 && byteLength > limit) {
      copy.warnings.pop();
      text = JSON.stringify(copy);
      byteLength = Buffer.byteLength(text, 'utf8');
    }
  }

  if (byteLength <= limit) {
    return { text, envelope: copy, truncated: true, byteLength };
  }

  // 4. Hard minimal fallback guaranteed valid JSON under UTF-8 byte budget
  const fallback = {
    ...(Object.hasOwn(envelope || {}, 'ok') ? { ok: Boolean(envelope.ok) } : {}),
    source: copy.source || source,
    provenance: PROVENANCE_EXTERNAL_NOT_EVIDENCE,
    truncated: true,
    notice:
      fallbackNotice ||
      `Response exceeded ${limit} byte UTF-8 payload cap; refine filters or inspect specific fields.`,
  };
  text = JSON.stringify(fallback);
  byteLength = Buffer.byteLength(text, 'utf8');
  while (byteLength > limit && fallback.notice.length > 8) {
    fallback.notice = sliceUtf16Safe(fallback.notice, Math.floor(fallback.notice.length * 0.6));
    text = JSON.stringify(fallback);
    byteLength = Buffer.byteLength(text, 'utf8');
  }
  if (byteLength > limit) {
    delete fallback.notice;
    text = JSON.stringify(fallback);
    byteLength = Buffer.byteLength(text, 'utf8');
  }

  return { text, envelope: fallback, truncated: true, byteLength };
}

/**
 * Format an MCP `tools/call` text result with UTF-8 byte capping and optional
 * defense-in-depth redaction.
 */
export function formatMcpTextResult(
  payload,
  {
    isError = false,
    includeFalseIsError = false,
    includeStructuredContent = false,
    maxBytes = DEFAULT_MAX_RESPONSE_BYTES,
    source = undefined,
    warningMessage = null,
    customCompact = null,
    fallbackNotice = null,
    redact = null,
  } = {},
) {
  const capped = truncateUtf8JsonEnvelope(payload, {
    maxBytes,
    source: source || payload?.source || 'mcp_server',
    warningMessage,
    customCompact,
    fallbackNotice,
  });
  let finalText = capped.text;
  let finalEnvelope = capped.envelope;
  if (typeof redact === 'function') {
    const redacted = redact(finalText);
    if (redacted !== finalText) {
      finalText = redacted;
      if (includeStructuredContent) {
        try {
          finalEnvelope = JSON.parse(finalText);
        } catch {
          /* keep pre-redaction structured fallback only if parse fails */
        }
      }
    }
  }
  return {
    content: [{ type: 'text', text: finalText }],
    ...(includeStructuredContent ? { structuredContent: finalEnvelope } : {}),
    ...(isError ? { isError: true } : includeFalseIsError ? { isError: false } : {}),
  };
}

function isLeadingWhitespaceByte(byte) {
  return byte === 0x20 || byte === 0x09 || byte === 0x0d || byte === 0x0a;
}

function isContentHeaderPrefix(asciiHead) {
  const lower = asciiHead.toLowerCase();
  if (/^content-(?:length|type)\s*:/i.test(lower)) return true;
  if ('content-length:'.startsWith(lower) || 'content-type:'.startsWith(lower)) return true;
  return false;
}

function findHeaderSeparator(buf) {
  const crlf = buf.indexOf('\r\n\r\n');
  const lf = buf.indexOf('\n\n');
  if (crlf >= 0 && (lf < 0 || crlf < lf)) {
    return { index: crlf, length: 4 };
  }
  if (lf >= 0) {
    return { index: lf, length: 2 };
  }
  return null;
}

/**
 * Create a zero-dependency Node `stdio` MCP server with injectable streams
 * (`input`, `output`, `stderr`, `onExit`) for direct in-process testing.
 */
export function createStdioMcpServer({
  serverInfo,
  instructions = undefined,
  capabilities = { tools: { listChanged: false } },
  supportedProtocolVersions = SUPPORTED_MCP_PROTOCOL_VERSIONS,
  tools = [],
  dispatchTool,
  hasTool = null,
  maxStdinBufferBytes = DEFAULT_MAX_STDIN_BUFFER_BYTES,
  input = process.stdin,
  output = process.stdout,
  stderr = process.stderr,
  onExit = (code) => process.exit(code),
  installSignalHandlers = input === process.stdin,
  sanitizeError = null,
  onShutdown = null,
  activeControllers = new Set(),
  shutdownGraceMs = 250,
  writeLogsToStderr = true,
} = {}) {
  if (!serverInfo || typeof serverInfo.name !== 'string' || !serverInfo.name.trim()) {
    throw new TypeError('createStdioMcpServer requires serverInfo.name');
  }
  if (typeof dispatchTool !== 'function') {
    throw new TypeError('createStdioMcpServer requires a dispatchTool(name, args, ctx) function');
  }

  const maxBufferBytes =
    Number.isInteger(maxStdinBufferBytes) && maxStdinBufferBytes > 0
      ? maxStdinBufferBytes
      : DEFAULT_MAX_STDIN_BUFFER_BYTES;

  let started = false;
  let closed = false;
  let exitCalled = false;
  let outputClosed = false;
  let inputEnded = false;
  let inFlightCount = 0;
  let rawBuf = Buffer.alloc(0);
  let discardingUntilNewline = false;
  let discardingBytesRemaining = 0;

  const requestControllers = new Map();

  let resolveClosed;
  const closedPromise = new Promise((res) => {
    resolveClosed = res;
  });

  function safeSanitize(message) {
    const raw = String(message ?? '');
    if (typeof sanitizeError === 'function') {
      try {
        return String(sanitizeError(raw));
      } catch {
        return raw;
      }
    }
    return raw;
  }

  function logStderr(line) {
    if (!writeLogsToStderr || !stderr || stderr.destroyed || stderr.writableEnded) return;
    try {
      stderr.write(`${line}\n`);
    } catch {
      /* ignore stderr write failure */
    }
  }

  function writeMessage(message, framing = 'ndjson') {
    if (outputClosed || !output || output.destroyed || output.writableEnded) return;
    const wire = encodeFramedMessage(message, framing);
    try {
      output.write(wire);
    } catch (err) {
      if (err && (err.code === 'EPIPE' || err.code === 'ERR_STREAM_DESTROYED')) {
        outputClosed = true;
        abortAllInFlight('Output stream closed');
        finishExit(0);
      }
    }
  }

  function abortAllInFlight(reason = 'Server shutting down') {
    for (const controller of activeControllers) {
      try {
        controller.abort(new Error(reason));
      } catch {
        /* ignore abort errors */
      }
    }
    activeControllers.clear();
    requestControllers.clear();
  }

  function cleanupListeners() {
    input?.off?.('data', onInputData);
    input?.off?.('end', onInputEnd);
    input?.off?.('close', onInputClose);
    output?.off?.('error', onOutputError);
    if (installSignalHandlers) {
      process.off('SIGTERM', onSignalShutdown);
      process.off('SIGINT', onSignalShutdown);
    }
  }

  function finishExit(code = 0) {
    if (closed) return;
    closed = true;
    cleanupListeners();
    if (!exitCalled) {
      exitCalled = true;
      try {
        onExit?.(code);
      } finally {
        resolveClosed({ exitCode: code });
      }
    } else {
      resolveClosed({ exitCode: code });
    }
  }

  function maybeExit(code = 0) {
    if (closed) return;
    if (!inputEnded || inFlightCount > 0) return;
    if (output && !outputClosed && !output.destroyed && output.writableNeedDrain && typeof output.once === 'function') {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        finishExit(code);
      };
      output.once('drain', done);
      output.once('close', done);
      output.once('error', done);
      return;
    }
    finishExit(code);
  }

  async function resolveToolList() {
    const resolved = typeof tools === 'function' ? await tools() : tools;
    return Array.isArray(resolved) ? resolved : [];
  }

  async function isKnownTool(toolName) {
    if (typeof toolName !== 'string' || !toolName) return false;
    if (typeof hasTool === 'function') {
      return Boolean(await hasTool(toolName));
    }
    const list = await resolveToolList();
    return list.some((t) => t && t.name === toolName);
  }

  async function handleRequestObject(msg, { signal = new AbortController().signal } = {}) {
    if (!isPlainObject(msg)) {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: JSONRPC_ERRORS.INVALID_REQUEST, message: 'Invalid Request' },
      };
    }

    const hasId = Object.hasOwn(msg, 'id') && msg.id !== undefined && msg.id !== null;
    const method = msg.method;

    // Notifications carry no request id and must never produce a JSON-RPC reply.
    if (!hasId) {
      if (method === 'notifications/cancelled' && isPlainObject(msg.params)) {
        const targetId = msg.params.requestId;
        const targetCtrl = requestControllers.get(targetId);
        if (targetCtrl) {
          try {
            targetCtrl.abort(new Error('Request cancelled by client'));
          } catch {
            /* ignore */
          }
        }
      }
      return null;
    }

    if (typeof method !== 'string' || !method) {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: JSONRPC_ERRORS.INVALID_REQUEST, message: 'Invalid Request' },
      };
    }

    if (method === 'server/discover') {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: JSONRPC_ERRORS.METHOD_NOT_FOUND, message: 'Method not found' },
      };
    }

    if (method === 'initialize') {
      const protocolVersion = negotiateProtocolVersion(
        msg.params?.protocolVersion,
        supportedProtocolVersions,
      );
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion,
          capabilities,
          serverInfo,
          ...(instructions ? { instructions } : {}),
        },
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id: msg.id, result: {} };
    }

    if (method === 'tools/list') {
      const list = await resolveToolList();
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: { tools: list },
      };
    }

    if (method === 'tools/call') {
      const toolName = msg.params?.name;
      if (typeof toolName !== 'string' || !(await isKnownTool(toolName))) {
        return {
          jsonrpc: '2.0',
          id: msg.id,
          error: {
            code: JSONRPC_ERRORS.INVALID_PARAMS,
            message: `Unknown tool: ${String(toolName)}`,
          },
        };
      }
      const toolArgs = msg.params?.arguments ?? {};
      const outcome = await dispatchTool(toolName, toolArgs, {
        signal,
        requestId: msg.id,
      });
      if (outcome && outcome.unknownTool === true) {
        return {
          jsonrpc: '2.0',
          id: msg.id,
          error: {
            code: JSONRPC_ERRORS.INVALID_PARAMS,
            message: `Unknown tool: ${toolName}`,
          },
        };
      }
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: outcome,
      };
    }

    return {
      jsonrpc: '2.0',
      id: msg.id,
      error: {
        code: JSONRPC_ERRORS.METHOD_NOT_FOUND,
        message: `Method not found: ${method}`,
      },
    };
  }

  function dispatchRawJson(jsonText, framing) {
    let parsed;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      writeMessage(
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: JSONRPC_ERRORS.PARSE_ERROR, message: 'Parse error' },
        },
        framing,
      );
      return;
    }

    const reqController = new AbortController();
    activeControllers.add(reqController);
    const hasTrackableId =
      isPlainObject(parsed) && Object.hasOwn(parsed, 'id') && parsed.id !== undefined && parsed.id !== null;
    if (hasTrackableId) {
      requestControllers.set(parsed.id, reqController);
    }

    inFlightCount += 1;
    Promise.resolve()
      .then(() => handleRequestObject(parsed, { signal: reqController.signal }))
      .then((response) => {
        if (response !== null && response !== undefined) {
          writeMessage(response, framing);
        }
      })
      .catch((err) => {
        const safeMsg = safeSanitize(err instanceof Error ? err.message : String(err));
        logStderr(`[${serverInfo.name}] unhandled error: ${safeMsg}`);
        if (hasTrackableId) {
          writeMessage(
            {
              jsonrpc: '2.0',
              id: parsed.id,
              error: { code: JSONRPC_ERRORS.INTERNAL_ERROR, message: safeMsg },
            },
            framing,
          );
        }
      })
      .finally(() => {
        activeControllers.delete(reqController);
        if (hasTrackableId && requestControllers.get(parsed.id) === reqController) {
          requestControllers.delete(parsed.id);
        }
        inFlightCount -= 1;
        maybeExit(0);
      });
  }

  function drainBuffer() {
    while (rawBuf.length > 0 && !closed && !outputClosed) {
      let start = 0;
      while (start < rawBuf.length && isLeadingWhitespaceByte(rawBuf[start])) {
        start += 1;
      }
      if (start > 0) {
        rawBuf = rawBuf.subarray(start);
      }
      if (rawBuf.length === 0) return;

      const previewLen = Math.min(rawBuf.length, 32);
      const headPreview = rawBuf.subarray(0, previewLen).toString('ascii');

      // Mode A: LSP-style Content-Length framing (including partial header prefix across chunks)
      if (isContentHeaderPrefix(headPreview)) {
        const sep = findHeaderSeparator(rawBuf);
        if (!sep) {
          if (!inputEnded) return;
          // Incomplete header at EOF -> malformed
          rawBuf = Buffer.alloc(0);
          writeMessage(
            {
              jsonrpc: '2.0',
              id: null,
              error: { code: JSONRPC_ERRORS.PARSE_ERROR, message: 'Incomplete Content-Length header' },
            },
            'content-length',
          );
          return;
        }

        const headerText = rawBuf.subarray(0, sep.index).toString('ascii');
        const match = /(?:^|\r?\n)content-length\s*:\s*(\d+)\s*(?:\r?$|\r?\n)/i.exec(headerText);
        if (!match) {
          rawBuf = rawBuf.subarray(sep.index + sep.length);
          writeMessage(
            {
              jsonrpc: '2.0',
              id: null,
              error: { code: JSONRPC_ERRORS.PARSE_ERROR, message: 'Invalid Content-Length header' },
            },
            'content-length',
          );
          continue;
        }

        const contentLen = Number.parseInt(match[1], 10);
        const bodyStart = sep.index + sep.length;

        if (!Number.isSafeInteger(contentLen) || contentLen < 0 || contentLen > maxBufferBytes) {
          const alreadyAvailable = rawBuf.length - bodyStart;
          if (alreadyAvailable >= contentLen && Number.isSafeInteger(contentLen) && contentLen >= 0) {
            rawBuf = rawBuf.subarray(bodyStart + contentLen);
          } else {
            discardingBytesRemaining =
              Number.isSafeInteger(contentLen) && contentLen > alreadyAvailable
                ? contentLen - alreadyAvailable
                : 0;
            rawBuf = Buffer.alloc(0);
          }
          writeMessage(
            {
              jsonrpc: '2.0',
              id: null,
              error: {
                code: JSONRPC_ERRORS.INVALID_REQUEST,
                message: 'Message exceeds maximum buffer size',
              },
            },
            'content-length',
          );
          continue;
        }

        if (rawBuf.length < bodyStart + contentLen) {
          if (!inputEnded) return;
          rawBuf = Buffer.alloc(0);
          writeMessage(
            {
              jsonrpc: '2.0',
              id: null,
              error: { code: JSONRPC_ERRORS.PARSE_ERROR, message: 'Truncated Content-Length body' },
            },
            'content-length',
          );
          return;
        }

        const jsonText = rawBuf.subarray(bodyStart, bodyStart + contentLen).toString('utf8');
        rawBuf = rawBuf.subarray(bodyStart + contentLen);
        dispatchRawJson(jsonText, 'content-length');
        continue;
      }

      // Mode B: Newline-delimited JSON-RPC (NDJSON)
      const nlIdx = rawBuf.indexOf(0x0a);
      if (nlIdx < 0) {
        if (!inputEnded) return;
        const trailing = rawBuf.toString('utf8').replace(/\r$/, '').trim();
        rawBuf = Buffer.alloc(0);
        if (trailing) {
          dispatchRawJson(trailing, 'ndjson');
        }
        return;
      }

      const line = rawBuf.subarray(0, nlIdx).toString('utf8').replace(/\r$/, '').trim();
      rawBuf = rawBuf.subarray(nlIdx + 1);
      if (!line) continue;
      dispatchRawJson(line, 'ndjson');
    }
  }

  function onInputData(chunk) {
    if (closed || outputClosed) return;
    let bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    if (bufChunk.length === 0) return;

    // Drain skipped bytes from a previously rejected oversized Content-Length frame
    if (discardingBytesRemaining > 0) {
      if (bufChunk.length <= discardingBytesRemaining) {
        discardingBytesRemaining -= bufChunk.length;
        return;
      }
      bufChunk = bufChunk.subarray(discardingBytesRemaining);
      discardingBytesRemaining = 0;
    }

    // Drain remainder of a previously rejected oversized NDJSON line
    if (discardingUntilNewline) {
      const nlIdx = bufChunk.indexOf(0x0a);
      if (nlIdx < 0) return;
      bufChunk = bufChunk.subarray(nlIdx + 1);
      discardingUntilNewline = false;
      if (bufChunk.length === 0) return;
    }

    // Enforce bounded stdin buffer cap BEFORE allocating Buffer.concat
    if (rawBuf.length + bufChunk.length > maxBufferBytes) {
      const headSample = (rawBuf.length > 0 ? rawBuf : bufChunk)
        .subarray(0, Math.min(32, rawBuf.length > 0 ? rawBuf.length : bufChunk.length))
        .toString('ascii')
        .trimStart();
      const framing = isContentHeaderPrefix(headSample) ? 'content-length' : 'ndjson';
      rawBuf = Buffer.alloc(0);

      writeMessage(
        {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: JSONRPC_ERRORS.INVALID_REQUEST,
            message: 'Message exceeds maximum buffer size',
          },
        },
        framing,
      );

      if (framing === 'ndjson') {
        const nlIdx = bufChunk.indexOf(0x0a);
        if (nlIdx >= 0) {
          const remainder = bufChunk.subarray(nlIdx + 1);
          if (remainder.length > 0 && remainder.length <= maxBufferBytes) {
            rawBuf = remainder;
            drainBuffer();
          } else if (remainder.length > maxBufferBytes) {
            discardingUntilNewline = true;
          }
        } else {
          discardingUntilNewline = true;
        }
      }
      return;
    }

    rawBuf = rawBuf.length === 0 ? bufChunk : Buffer.concat([rawBuf, bufChunk]);
    drainBuffer();
  }

  function onInputEnd() {
    inputEnded = true;
    drainBuffer();
    maybeExit(0);
  }

  function onInputClose() {
    inputEnded = true;
    maybeExit(0);
  }

  function onOutputError(err) {
    if (err && (err.code === 'EPIPE' || err.code === 'ERR_STREAM_DESTROYED')) {
      outputClosed = true;
      abortAllInFlight('Output stream closed');
      finishExit(0);
    }
  }

  function shutdown({ abortInFlight = true, exitCode = 0 } = {}) {
    if (closed) return closedPromise;
    inputEnded = true;
    if (abortInFlight) {
      abortAllInFlight('Server shutting down');
    }
    try {
      onShutdown?.();
    } catch {
      /* ignore shutdown callback errors */
    }
    if (inFlightCount === 0) {
      finishExit(exitCode);
      return closedPromise;
    }
    const grace = Number.isFinite(shutdownGraceMs) && shutdownGraceMs >= 0 ? shutdownGraceMs : 250;
    const timer = setTimeout(() => finishExit(exitCode), grace);
    timer.unref?.();
    closedPromise.finally(() => clearTimeout(timer));
    return closedPromise;
  }

  function onSignalShutdown() {
    shutdown({ abortInFlight: true, exitCode: 0 });
  }

  function start() {
    if (started) return api;
    started = true;
    output?.on?.('error', onOutputError);
    input?.on?.('data', onInputData);
    input?.on?.('end', onInputEnd);
    input?.on?.('close', onInputClose);
    if (installSignalHandlers) {
      process.once('SIGTERM', onSignalShutdown);
      process.once('SIGINT', onSignalShutdown);
    }
    input?.resume?.();
    return api;
  }

  const api = {
    start,
    shutdown,
    handleRequest: handleRequestObject,
    closed: closedPromise,
    getInFlightCount: () => inFlightCount,
    activeControllers,
  };

  return api;
}
