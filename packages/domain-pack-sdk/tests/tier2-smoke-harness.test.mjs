import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildExternalProvenanceEnvelope,
  formatMcpTextResult,
} from '../src/mcp-stdio-runtime.mjs';
import {
  createInProcessMcpClient,
  createIsolatedMitBaseHost,
  createMockDshRequest,
  invokeDshHandler,
  resolvePhytoryBaseDir,
  verifyStdioMcpContract,
} from '../src/tier2-smoke-harness.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BASE_ROOT = resolve(__dirname, '../../..');

describe('Domain Pack SDK: tier2-smoke-harness.mjs', () => {
  it('verifies MCP protocol contract over in-process streams in both NDJSON and Content-Length framings', async () => {
    const serverOptions = {
      serverInfo: { name: 'harness_demo_mcp', version: '1.0.0' },
      tools: [
        {
          name: 'demo_echo',
          description: 'Echo tool for harness verification.',
          inputSchema: {
            type: 'object',
            properties: { msg: { type: 'string' } },
            required: ['msg'],
            additionalProperties: false,
          },
        },
      ],
      dispatchTool: async (name, args) => {
        if (name === 'demo_echo') {
          return formatMcpTextResult(
            buildExternalProvenanceEnvelope({ source: 'harness_demo_mcp', echoed: args.msg }),
          );
        }
        return { unknownTool: true };
      },
    };

    for (const framing of ['ndjson', 'content-length']) {
      const session = createInProcessMcpClient({ serverOptions, framing });
      try {
        const contract = await verifyStdioMcpContract({
          client: session.client,
          expectedServerName: 'harness_demo_mcp',
          expectedToolNames: ['demo_echo'],
        });
        assert.equal(contract.tools.length, 1);

        const callRes = await session.client.callTool('demo_echo', { msg: `hello-${framing}-中文` });
        const payload = JSON.parse(callRes.result.content[0].text);
        assert.equal(payload.echoed, `hello-${framing}-中文`);
        assert.equal(payload.provenance, 'external/not_evidence');
      } finally {
        const closed = await session.close();
        assert.equal(closed.exitCode, 0);
      }
    }
  });

  it('resolves MIT Base directory and fails closed on missing or invalid base paths', () => {
    const ok = resolvePhytoryBaseDir(BASE_ROOT);
    assert.equal(ok.ok, true);
    assert.equal(ok.baseRoot, BASE_ROOT);

    const missing = resolvePhytoryBaseDir('', { PHYTORY_BASE_DIR: '' });
    assert.equal(missing.ok, false);

    const invalid = resolvePhytoryBaseDir('/nonexistent-phytory-base-path-xyz');
    assert.equal(invalid.ok, false);
  });

  it('creates an isolated MIT Base host, verifies archive admission, panel readiness, and mock dsh handlers', async (t) => {
    const host = await createIsolatedMitBaseHost({
      baseRoot: BASE_ROOT,
      prefix: 'sdk-harness-test-',
    });
    t.after(() => host.dispose());

    const smokeArchive = join(BASE_ROOT, 'fixtures', 'smoke-fixture-pack.phytorypack');
    const archiveCheck = await host.verifyArchive(smokeArchive);
    assert.equal(archiveCheck.verified.manifest.packId, 'smoke-fixture-pack');
    assert.equal(archiveCheck.collisions.ok, true);

    const booted = await host.importAndBootArchive({
      archivePath: smokeArchive,
      checkDryRun: true,
    });
    assert.equal(booted.dryRun.ok, true);
    assert.equal(booted.imported.ok, true);
    assert.equal(booted.overlay.domainExtensions.length, 1);

    const panelCheck = await host.verifyPanelReadiness({
      packVersionDir: booted.packVersionDir,
      entry: 'panel/index.html',
      expectedPanelId: 'smoke-panel',
      sampleReturnEvents: [
        {
          type: 'phytory:stage-select',
          panelId: 'smoke-panel',
          focusEntity: { key: 'item', value: 'demo-1', label: 'Demo Item' },
          readOnly: true,
        },
      ],
    });
    assert.equal(panelCheck.ok, true);

    // Verify unpacked smoke_stub_mcp.mjs + sibling mcp-stdio-runtime.mjs over BOTH NDJSON & Content-Length
    const mcpCheck = await host.verifyUnpackedMcpServer({
      packId: 'smoke-fixture-pack',
      packVersionDir: booted.packVersionDir,
      serverSpec: archiveCheck.verified.resolvedMcpServers[0],
      activePresetId: 'smoke-neutral',
      expectedServerInfoName: 'smoke_stub_mcp',
      expectedToolNames: ['smoke_lookup', 'smoke_undeclared_op'],
      checkBothFramings: true,
      onClient: async (client, { framing }) => {
        const res = await client.callTool('smoke_lookup', { query: `check-${framing}` });
        const payload = JSON.parse(res.result.content[0].text);
        assert.equal(payload.source, 'smoke_stub_mcp');
        assert.equal(payload.query, `check-${framing}`);
        assert.equal(payload.provenance, 'external/not_evidence');
      },
    });
    assert.ok(mcpCheck.contractResults.ndjson);
    assert.ok(mcpCheck.contractResults['content-length']);

    const dshRes = await invokeDshHandler(
      async (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ method: req.method, url: req.url }));
      },
      createMockDshRequest('GET', '/thoughtdag/api/test'),
    );
    assert.equal(dshRes.status, 200);
    assert.deepEqual(JSON.parse(dshRes.body.toString('utf8')), {
      method: 'GET',
      url: '/thoughtdag/api/test',
    });
  });
});
