import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fetchFastDecisionModels,
  mountDynamicDomainSkills,
} from './host-bridge.ts';
import * as hostBridge from './host-bridge.ts';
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

test('fetchFastDecisionModels probes /thoughtdag/api/domain-skills/models (+ ?refresh=1) and retired fetchDynamicSkillAudit is removed', async () => {
  assert.equal('fetchDynamicSkillAudit' in hostBridge, false);

  const seenUrls: string[] = [];
  const okFetch: typeof fetch = async (input) => {
    seenUrls.push(String(input));
    return new Response(JSON.stringify({
      ok: true,
      magpieConnected: true,
      magpieOrigin: 'http://127.0.0.1:3425',
      decisionModels: [
        { id: 'clef-flash', name: 'Clef Flash', provider: 'magpie', isGroup: false, endpoints: ['/v1/decisions'] },
      ],
      llmFallbackAvailable: true,
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const res1 = await fetchFastDecisionModels({}, { fetchImpl: okFetch });
  assert.equal(res1.ok, true);
  if (res1.ok) {
    assert.equal(res1.data.magpieConnected, true);
    assert.equal(res1.data.decisionModels.length, 1);
    assert.equal(res1.data.decisionModels[0]?.id, 'clef-flash');
  }

  const res2 = await fetchFastDecisionModels({ refresh: true }, { fetchImpl: okFetch });
  assert.equal(res2.ok, true);
  assert.deepEqual(seenUrls, [
    '/thoughtdag/api/domain-skills/models',
    '/thoughtdag/api/domain-skills/models?refresh=1',
  ]);

  const offlineRes = await fetchFastDecisionModels({}, {
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
  });
  assert.equal(offlineRes.ok, false);
  if (!offlineRes.ok) assert.equal(offlineRes.offline, true);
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

test('mountDynamicDomainSkills forwards activeStageViews & focusedStageViewId and parses turnUiHint, while parseSessionJsonl ignores phytory-turn-ui-hint injections', async () => {
  const captured: { body: Record<string, unknown> | null } = { body: null };
  const fetchImpl: typeof fetch = async (_input, init) => {
    captured.body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    return new Response(JSON.stringify({
      ok: true,
      phase: 'none',
      routeKind: 'two_stage',
      agentPreset: 'standard',
      mountedSkills: [],
      decisionDurationMs: 18,
      reasonCode: 'no_ready_dynamic_skills',
      driver: 'local',
      injectionToken: 'tok-ui-1',
      turnUiHint: {
        modality: 'artifact',
        placement: 'stage',
        target: {
          mode: 'edit',
          viewId: 'artifact-flow-sim',
          artifactId: 'flow-sim',
        },
        reasonCode: 'ok',
      },
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const res = await mountDynamicDomainSkills(
    {
      sessionId: 'sess-ui-1',
      agentPreset: 'standard',
      prompt: '给这个微应用加个阈值滑块',
      workspaceId: 'ws-flow',
      focusedStageViewId: 'artifact-flow-sim',
      activeStageViews: [
        {
          viewId: 'cohort-overview',
          title: '队列总览',
          surface: 'phytory_ui',
          focused: false,
        },
        {
          viewId: 'artifact-flow-sim',
          artifactId: 'flow-sim',
          title: '二维流场仿真',
          surface: 'artifact',
          focused: true,
        },
      ],
    },
    { fetchImpl },
  );

  assert.ok(captured.body);
  assert.equal(captured.body.focusedStageViewId, 'artifact-flow-sim');
  assert.equal(Array.isArray(captured.body.activeStageViews), true);
  assert.equal((captured.body.activeStageViews as unknown[]).length, 2);
  assert.deepEqual(res.turnUiHint, {
    modality: 'artifact',
    placement: 'stage',
    target: {
      mode: 'edit',
      viewId: 'artifact-flow-sim',
      artifactId: 'flow-sim',
    },
    reasonCode: 'ok',
  });

  // Verify transient <turn_ui_hint> pre-step user/message never pollutes question or Output Citation truth
  const rawQuestion = '给这个微应用加个阈值滑块';
  const jsonlWithHint = [
    JSON.stringify({ type: 'session', seq: 0, data: { id: 'sess-ui-1', cwd: '/tmp/ws' } }),
    JSON.stringify({ type: 'turn/start', seq: 1, data: { turn: 1 } }),
    JSON.stringify({
      type: 'user/message',
      seq: 2,
      data: {
        id: 'u-ui-1',
        source: { kind: 'user', rpcId: 'rpc-ui-1' },
        content: [{ type: 'text', text: rawQuestion }],
      },
    }),
    JSON.stringify({
      type: 'user/message',
      seq: 3,
      data: {
        id: 'hint-ui-1',
        source: { kind: 'phytory-turn-ui-hint', form: 'advisory' },
        content: [{
          type: 'text',
          text: '<turn_ui_hint modality="artifact" placement="stage" target="edit:artifact-flow-sim" artifactId="flow-sim">\nAdvisory hint\n</turn_ui_hint>',
        }],
      },
    }),
    JSON.stringify({
      type: 'assistant/message',
      seq: 4,
      data: {
        message: {
          id: 'a-ui-1',
          role: 'assistant',
          content: [{ type: 'text', text: '已通过增量 edit 更新阈值滑块。' }],
        },
      },
    }),
    JSON.stringify({ type: 'turn/end', seq: 5, data: { turn: 1 } }),
  ].join('\n');

  const parsed = parseSessionJsonl(jsonlWithHint);
  assert.equal(parsed.turns.length, 1);
  assert.equal(parsed.turns[0]?.question, rawQuestion);
  assert.equal(parsed.turns[0]?.question.includes('<turn_ui_hint'), false);
  assert.equal(parsed.turns[0]?.response.includes('<turn_ui_hint'), false);
});

test('mountDynamicDomainSkills forwards fast decision engine config and citedStageViewId in POST body (ADR-0037 T1 #273)', async () => {
  const captured: { body: Record<string, unknown> | null } = { body: null };
  const fetchImpl: typeof fetch = async (_input, init) => {
    captured.body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    return new Response(JSON.stringify({
      ok: true,
      phase: 'none',
      routeKind: 'two_stage',
      agentPreset: 'standard',
      mountedSkills: [],
      decisionDurationMs: 24,
      reasonCode: 'no_ready_dynamic_skills',
      driver: 'systemone',
      turnUiHint: {
        modality: 'phytory_ui',
        target: { mode: 'edit', viewId: 'cohort-overview' },
        reasonCode: 'ok',
      },
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const res = await mountDynamicDomainSkills(
    {
      agentPreset: 'standard',
      prompt: '把引用的视图切换为对数纵轴',
      activeStageViews: [
        { viewId: 'artifact-flow-sim', artifactId: 'flow-sim', title: '二维流场', surface: 'artifact', focused: true },
        { viewId: 'cohort-overview', title: '队列总览', surface: 'phytory_ui' },
      ],
      focusedStageViewId: 'artifact-flow-sim',
      citedStageViewId: 'cohort-overview',
      // Legacy fields cast at runtime must be stripped before POSTing to host
      strategy: 'custom_systemone',
      decisionModel: 'clef-lan-v2',
      customEndpoint: 'http://192.168.1.50:8090',
      fallbackModelOverride: { provider: 'deepseek', model: 'deepseek-chat' },
    } as never,
    { fetchImpl },
  );

  assert.ok(captured.body);
  assert.equal('strategy' in captured.body, false);
  assert.equal('decisionModel' in captured.body, false);
  assert.equal('customEndpoint' in captured.body, false);
  assert.equal('fallbackModelOverride' in captured.body, false);
  assert.equal(captured.body.citedStageViewId, 'cohort-overview');
  assert.equal(captured.body.focusedStageViewId, 'artifact-flow-sim');
  assert.equal((captured.body.activeStageViews as Array<{ viewId: string; cited?: boolean }>)[0]?.viewId, 'cohort-overview');
  assert.equal((captured.body.activeStageViews as Array<{ viewId: string; cited?: boolean }>)[0]?.cited, true);

  assert.equal(res.driver, 'systemone');
  assert.equal(res.decisionDurationMs, 24);
  assert.deepEqual(res.turnUiHint, {
    modality: 'phytory_ui',
    placement: 'stage',
    target: { mode: 'edit', viewId: 'cohort-overview' },
    reasonCode: 'ok',
  });
});
