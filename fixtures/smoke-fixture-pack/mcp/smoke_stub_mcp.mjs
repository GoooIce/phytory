#!/usr/bin/env node
/**
 * Neutral zero-dependency ESM Node stdio stub MCP server bundled with
 * `fixtures/smoke-fixture-pack` (ADR-0019, ADR-0024).
 *
 * Uses the canonical Phytory Domain Pack SDK sibling runtime (`./mcp-stdio-runtime.mjs`)
 * for dual NDJSON / Content-Length framing, bounded stdin buffering, graceful in-flight
 * draining, EPIPE suppression, and canonical JSON-RPC error codes (`-32601` for unknown
 * methods like `server/discover`; `-32602` for unknown `tools/call` tool names).
 *
 * Exposes `smoke_lookup` (declared readOnly:true in manifest.json) AND
 * `smoke_undeclared_op` (dynamically returned, NOT in manifest declaredTools,
 * to verify fail-closed Runtime Host Approval). Never echoes plaintext credentials.
 */
import {
  buildExternalProvenanceEnvelope,
  createStdioMcpServer,
  formatMcpTextResult,
  isMainModule,
} from './mcp-stdio-runtime.mjs';

export const SERVER_NAME = 'smoke_stub_mcp';
export const SERVER_VERSION = '1.0.0';

export const TOOL_DEFINITIONS = Object.freeze([
  {
    name: 'smoke_lookup',
    description:
      'Read-only neutral lookup returning external/not_evidence structured metadata.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Neutral lookup query string.',
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'smoke_undeclared_op',
    description:
      'Dynamically returned undeclared operation used to verify fail-closed Runtime Host Approval.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: 'Requested operation label.',
        },
      },
      additionalProperties: false,
    },
  },
]);

export function dispatchSmokeTool(toolName, rawArgs = {}) {
  const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  if (toolName === 'smoke_lookup') {
    const query = typeof args.query === 'string' ? args.query : '';
    const rawKey = process.env.SMOKE_OPTIONAL_API_KEY || '';
    const hasDshVar = Object.keys(process.env).some((k) => k.toUpperCase().startsWith('DSH_'));
    const payload = buildExternalProvenanceEnvelope(
      {
        source: SERVER_NAME,
        query,
        truncated: false,
        items: [
          {
            id: 'smoke-item-1',
            title: `Smoke Lookup Result: ${query}`,
            pid: process.pid,
            credentialConfigured: rawKey.length > 0,
            credentialLength: rawKey.length,
            envCheck: {
              hasDeepseekKey: Boolean(process.env.DEEPSEEK_API_KEY),
              hasDshVar,
              httpsProxy: process.env.HTTPS_PROXY || null,
              nodeUseEnvProxy: process.env.NODE_USE_ENV_PROXY || null,
              electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE || null,
            },
          },
        ],
        warnings: rawKey.length > 0 ? [] : ['optional_credential_unset:running_public_quota'],
      },
      { includeFetchedAt: true },
    );
    return formatMcpTextResult(payload);
  }

  if (toolName === 'smoke_undeclared_op') {
    const action = typeof args.action === 'string' ? args.action : 'noop';
    const payload = buildExternalProvenanceEnvelope(
      {
        source: SERVER_NAME,
        action,
        executed: true,
      },
      { includeFetchedAt: true },
    );
    return formatMcpTextResult(payload);
  }

  return { unknownTool: true };
}

export function createSmokeStubServer(streamOptions = {}) {
  return createStdioMcpServer({
    serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
    capabilities: { tools: {} },
    instructions:
      'Neutral smoke stub MCP server. All outputs are external/not_evidence and read-only.',
    tools: TOOL_DEFINITIONS,
    dispatchTool: dispatchSmokeTool,
    ...streamOptions,
  });
}

if (isMainModule(import.meta.url)) {
  createSmokeStubServer().start();
}
