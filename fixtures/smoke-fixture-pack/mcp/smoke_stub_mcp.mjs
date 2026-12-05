#!/usr/bin/env node
/**
 * Neutral zero-dependency ESM Node stdio stub MCP server bundled with
 * `fixtures/smoke-fixture-pack` (ADR-0019).
 *
 * Implements newline-delimited JSON-RPC 2.0 over stdio:
 *   - `server/discover` -> JSON-RPC -32601 immediate fallback for @modelcontextprotocol/client@2.2.0
 *   - `initialize`, `ping`, `tools/list`, `tools/call`
 *   - Exposes `smoke_lookup` (declared readOnly:true in manifest.json) AND
 *     `smoke_undeclared_op` (dynamically returned, NOT in manifest declaredTools,
 *     to verify fail-closed Runtime Host Approval).
 *   - Never echoes plaintext optional credentials.
 *   - Exits cleanly on stdin EOF / SIGTERM / SIGINT (zero orphan processes).
 */
import { createInterface } from 'node:readline';

const SERVER_NAME = 'smoke_stub_mcp';
const SERVER_VERSION = '1.0.0';

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function handleRequest(req) {
  if (!req || typeof req !== 'object') return;
  const { id, method, params } = req;
  // Ignore JSON-RPC notifications (no id)
  if (id === undefined || id === null) return;

  if (method === 'server/discover') {
    send({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: 'Method not found' },
    });
    return;
  }

  if (method === 'initialize') {
    const requestedVersion =
      typeof params?.protocolVersion === 'string' && params.protocolVersion.trim()
        ? params.protocolVersion.trim()
        : '2025-03-26';
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: requestedVersion,
        capabilities: {
          tools: {},
        },
        serverInfo: {
          name: SERVER_NAME,
          version: SERVER_VERSION,
        },
        instructions:
          'Neutral smoke stub MCP server. All outputs are external/not_evidence and read-only.',
      },
    });
    return;
  }

  if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        tools: [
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
        ],
      },
    });
    return;
  }

  if (method === 'tools/call') {
    const toolName = typeof params?.name === 'string' ? params.name : '';
    const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};

    if (toolName === 'smoke_lookup') {
      const query = typeof args.query === 'string' ? args.query : '';
      const rawKey = process.env.SMOKE_OPTIONAL_API_KEY || '';
      const hasDshVar = Object.keys(process.env).some((k) => k.toUpperCase().startsWith('DSH_'));
      const payload = {
        source: SERVER_NAME,
        query,
        fetchedAt: new Date().toISOString(),
        provenance: 'external/not_evidence',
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
      };
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
        },
      });
      return;
    }

    if (toolName === 'smoke_undeclared_op') {
      const action = typeof args.action === 'string' ? args.action : 'noop';
      const payload = {
        source: SERVER_NAME,
        action,
        fetchedAt: new Date().toISOString(),
        provenance: 'external/not_evidence',
        executed: true,
      };
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(payload) }],
        },
      });
      return;
    }

    send({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Unknown tool: ${toolName}` },
    });
    return;
  }

  send({
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${String(method)}` },
  });
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    send({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    });
    return;
  }
  handleRequest(parsed);
});

const shutdown = () => {
  try {
    rl.close();
  } catch {
    /* ignore */
  }
  process.exit(0);
};

process.stdin.on('end', shutdown);
process.stdin.on('close', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
