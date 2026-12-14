import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fetchDynamicSkillAudit,
  mountDynamicDomainSkills,
} from './host-bridge.ts';
import { parseSessionJsonl } from './session-turns.ts';

test('mountDynamicDomainSkills posts under built-in general presets to /thoughtdag/api/domain-skills/mount and parses sanitized result', async () => {
  const seenPresets: string[] = [];
  const captured: { url: string; body: Record<string, unknown> | null } = { url: '', body: null };
  const fetchImpl: typeof fetch = async (input, init) => {
    captured.url = String(input);
    const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    captured.body = parsed;
    seenPresets.push(String(parsed.agentPreset ?? ''));
    return new Response(JSON.stringify({
      ok: true,
      phase: 'mounted',
      routeKind: 'two_stage',
      agentPreset: parsed.agentPreset ?? 'standard',
      mountedSkills: [
        {
          id: 'smoke-check',
          subdomain: '诊断核查',
          source: 'workspace',
          summary: '运行中性冒烟基线检查清单',
        },
      ],
      decisionDurationMs: 42,
      reasonCode: 'ok',
      driver: 'decisions',
      injectionToken: 'tok-123',
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  for (const preset of ['standard', 'ptc', 'minimal', 'cordis']) {
    const res = await mountDynamicDomainSkills(
      {
        sessionId: 'sess-1',
        turnKey: 'req-1',
        agentPreset: preset,
        prompt: '请执行中性冒烟核查',
        workspaceId: 'ws-1',
      },
      { fetchImpl },
    );
    assert.equal(res.ok, true);
    assert.equal(res.phase, 'mounted');
    assert.equal(res.routeKind, 'two_stage');
    assert.equal(res.mountedSkills.length, 1);
    assert.equal(res.mountedSkills[0]?.id, 'smoke-check');
    assert.equal(res.mountedSkills[0]?.source, 'workspace');
    assert.equal(res.injectionToken, 'tok-123');
  }

  assert.equal(captured.url, '/thoughtdag/api/domain-skills/mount');
  assert.deepEqual(seenPresets, ['standard', 'ptc', 'minimal', 'cordis']);
});

test('mountDynamicDomainSkills fails open on network failure or HTTP 500 without throwing', async () => {
  const networkErrFetch: typeof fetch = async () => {
    throw new Error('ECONNREFUSED');
  };
  const netRes = await mountDynamicDomainSkills(
    { agentPreset: 'standard', prompt: 'Compare two datasets' },
    { fetchImpl: networkErrFetch },
  );
  assert.equal(netRes.ok, true);
  assert.equal(netRes.phase, 'fail_open');
  assert.equal(netRes.routeKind, 'two_stage');
  assert.deepEqual(netRes.mountedSkills, []);
  assert.equal(netRes.driver, 'fallback');

  const http500Fetch: typeof fetch = async () => new Response('boom', { status: 500 });
  const errRes = await mountDynamicDomainSkills(
    { agentPreset: 'ptc', prompt: 'Run multi-step check' },
    { fetchImpl: http500Fetch },
  );
  assert.equal(errRes.ok, true);
  assert.equal(errRes.phase, 'fail_open');
  assert.equal(errRes.routeKind, 'two_stage');
  assert.deepEqual(errRes.mountedSkills, []);
});

test('fetchDynamicSkillAudit reads redacted audit entries and fails open on error', async () => {
  const okFetch: typeof fetch = async () => new Response(JSON.stringify({
    ok: true,
    entries: [
      {
        timestamp: '2026-12-05T10:00:00.000Z',
        agentPreset: 'standard',
        routeKind: 'two_stage',
        driver: 'decisions',
        durationMs: 120,
        mountedSkillIds: ['smoke-check'],
        phase: 'mounted',
        reasonCode: 'ok',
      },
    ],
  }), { status: 200, headers: { 'content-type': 'application/json' } });

  const audit = await fetchDynamicSkillAudit(10, { fetchImpl: okFetch });
  assert.equal(audit.ok, true);
  assert.equal(audit.entries.length, 1);
  assert.equal(audit.entries[0]?.agentPreset, 'standard');
});

test('parseSessionJsonl ignores skill-invocation messages so original prompt & Output Citation stay byte-for-byte unpolluted', () => {
  const originalPrompt = '请分析样本队列方差，不要改写本提问。';
  const jsonl = [
    JSON.stringify({ type: 'session', seq: 0, data: { id: 'sess-cite-1', cwd: '/tmp/ws' } }),
    JSON.stringify({ type: 'turn/start', seq: 1, data: { turn: 1 } }),
    JSON.stringify({
      type: 'user/message',
      seq: 2,
      data: {
        id: 'u-1',
        source: { kind: 'user', rpcId: 'rpc-cite-1' },
        content: [{ type: 'text', text: originalPrompt }],
      },
    }),
    JSON.stringify({
      type: 'user/message',
      seq: 3,
      data: {
        id: 'inj-1',
        source: { kind: 'skill-invocation', name: 'smoke-check', form: 'instructions' },
        content: [{
          type: 'text',
          text: '<skill_content name="smoke-check">\n<skill_instructions>\n# Smoke Check\n</skill_instructions>\n</skill_content>',
        }],
      },
    }),
    JSON.stringify({
      type: 'assistant/message',
      seq: 4,
      data: {
        message: {
          id: 'a-1',
          role: 'assistant',
          content: [{ type: 'text', text: '队列方差分析已完成，关键指标见表 1。' }],
        },
      },
    }),
    JSON.stringify({ type: 'turn/end', seq: 5, data: { turn: 1 } }),
  ].join('\n');

  const parsed = parseSessionJsonl(jsonl);
  assert.equal(parsed.turns.length, 1);
  assert.equal(parsed.turns[0]?.question, originalPrompt);
  assert.equal(parsed.turns[0]?.response, '队列方差分析已完成，关键指标见表 1。');
  assert.equal(parsed.turns[0]?.question.includes('<skill_content'), false);
  assert.equal(parsed.turns[0]?.response.includes('<skill_content'), false);
});
