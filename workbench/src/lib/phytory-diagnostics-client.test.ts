import assert from 'node:assert/strict';
import test from 'node:test';
import { HostApiError, createMemoryHostJsonTransport } from './host-json-transport.ts';
import {
  buildDiagnosticSideThoughtPrompt,
  createPhytoryDiagnosticLoop,
  performPhytoryDiagnosticAction,
  sanitizeDiagnosticDisplayText,
} from './phytory-diagnostics-client.ts';

test('buildDiagnosticSideThoughtPrompt builds a side experiment thought prompt without leaking secrets', () => {
  const prompt = buildDiagnosticSideThoughtPrompt({
    workItemId: 'dia-87654321',
    title: '排查接口超时（192.168.12.34）',
    phase: 3,
  });

  assert.match(prompt, /dia-87654321/);
  assert.match(prompt, /Phase 3/);
  assert.doesNotMatch(prompt, /192\.168\.12\.34/);
  assert.match(prompt, /<REDACTED>/);
});

test('sanitizeDiagnosticDisplayText defensively masks secrets and paths before UI render', () => {
  const raw = 'Authorization: Bearer tok_ui_leak_9999 at /home/bob/work/app.py';
  const clean = sanitizeDiagnosticDisplayText(raw);
  assert.doesNotMatch(clean, /tok_ui_leak_9999|\/home\/bob/);
  assert.match(clean, /<REDACTED>/);
});

test('diagnostic HTTP calls route through injected HostJsonTransport and preserve HostApiError metadata', async () => {
  const transport = createMemoryHostJsonTransport({
    'POST /thoughtdag/api/phytory/diagnostics': {
      body: {
        item: { id: 'dia-1', title: '超时排查' },
        snapshot: { initialized: true, workspaceId: 'ws-1', workItems: [], edges: [], regions: [], artifacts: [], frontierIds: [] },
        redaction: { redactedCount: 0, matches: [] },
      },
    },
    'POST /thoughtdag/api/phytory/diagnostics/dia-1/actions': {
      status: 409,
      body: {
        error: '需先记录红灯复现',
        code: 'RED_REPRO_REQUIRED',
        requiredPhase: 1,
      },
    },
  });

  const created = await createPhytoryDiagnosticLoop('ws-1', { title: '超时排查' }, { transport });
  assert.equal(created.item.id, 'dia-1');
  assert.equal(transport.requests[0].pathname, '/thoughtdag/api/phytory/diagnostics');

  await assert.rejects(
    () => performPhytoryDiagnosticAction('ws-1', 'dia-1', { action: 'advance-phase', targetPhase: 2 }, { transport }),
    (error: unknown) => {
      assert.ok(error instanceof HostApiError);
      assert.equal(error.status, 409);
      assert.equal(error.code, 'RED_REPRO_REQUIRED');
      assert.equal(error.details?.requiredPhase, 1);
      return true;
    },
  );
});
