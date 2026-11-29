import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPhytoryQuestionnaireHandler } from './phytory-questionnaire.mjs';
import { createWorkItem, initPhytoryWorkspace, scanPhytoryTruth } from './phytory-store.mjs';
import { deriveQuestionnaireFromTriage } from './phytory-triage-store.mjs';

async function startQuestionnaireServer(wsDir, workspaceId = 'ws-q-test') {
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          get: (id) => (id === workspaceId ? { id: workspaceId, path: wsDir, title: 'Q Test WS' } : undefined),
        };
      }
      return undefined;
    },
  };
  const { handler } = createPhytoryQuestionnaireHandler(ctx, { mountPrefix: '/thoughtdag' });
  const server = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/thoughtdag/api/phytory/questionnaires`;
  const request = async (path, options = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      ...options,
      headers: {
        origin: `http://127.0.0.1:${port}`,
        ...(options.body ? { 'content-type': 'application/json' } : {}),
        ...(options.headers ?? {}),
      },
    });
    const json = await res.json();
    return { status: res.status, json };
  };
  return {
    baseUrl,
    request,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function initGitWorkspace(dir) {
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Phytory Test'], { cwd: dir, stdio: 'ignore' });
}

test('questionnaire lifecycle persists to .phytory/artifacts/questionnaires, parses facts/gaps without silent work-item mutation, and executes explicit promotions atomically', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-q-git-'));
  initGitWorkspace(wsDir);
  await writeFile(join(wsDir, 'README.md'), '# test\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: wsDir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: wsDir, stdio: 'ignore' });

  await initPhytoryWorkspace(wsDir);
  const effort = await createWorkItem(wsDir, {
    kind: 'effort',
    title: '质谱批间校准探索',
    slug: 'ms-calibration',
  });
  const decision = await createWorkItem(wsDir, {
    kind: 'decision',
    title: '决定内标校正口径',
    parentSlug: 'ms-calibration',
    parentId: effort.id,
    body: '待质谱平台确认内标批次与进样针信息。',
  });
  const triage = await createWorkItem(wsDir, {
    kind: 'triage',
    title: '2026-09 批次保留时间整体右移 0.4 min',
    state: 'needs-info',
    body: '外部反馈该批次峰位整体右移，缺少仪器维护日志。',
  });

  const decisionAbs = join(wsDir, decision.relativePath);
  const triageAbs = join(wsDir, triage.relativePath);
  const decisionBefore = await readFile(decisionAbs, 'utf8');
  const triageBefore = await readFile(triageAbs, 'utf8');

  const srv = await startQuestionnaireServer(wsDir);
  try {
    // 1. Draft questionnaire anchored to blocked decision ticket
    const created = await srv.request('', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: 'ws-q-test',
        slug: 'ms-batch-inquiry',
        title: '2026-09 批次维护与内标口径征询',
        recipient: '李工（质谱平台）',
        goal: '核实进样针更换日期与内标批次，解除校准决策阻塞',
        workItemId: decision.id,
        workItemKind: 'decision',
        interviewRounds: 2,
        questions: [
          { id: 'q1', prompt: '进样针是否在 9 月 10 日更换？', required: true },
          { id: 'q2', prompt: '内标批次号是否切换？', required: true },
          { id: 'q3', prompt: '能否提供同日空白对照图谱？', required: false },
        ],
      }),
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.questionnaire.status, 'drafted');
    assert.equal(created.json.questionnaire.relativePath, '.phytory/artifacts/questionnaires/ms-batch-inquiry.md');
    assert.equal(existsSync(join(wsDir, '.phytory/artifacts/questionnaires/ms-batch-inquiry.md')), true);
    assert.match(created.json.exportMarkdown, /李工（质谱平台）/);

    // Invalid jump drafted -> processed must fail
    const badJump = await srv.request('/ms-batch-inquiry/status', {
      method: 'PATCH',
      body: JSON.stringify({ workspaceId: 'ws-q-test', status: 'processed' }),
    });
    assert.equal(badJump.status, 409);

    // 2. Transition drafted -> sent
    const markedSent = await srv.request('/ms-batch-inquiry/status', {
      method: 'PATCH',
      body: JSON.stringify({ workspaceId: 'ws-q-test', status: 'sent' }),
    });
    assert.equal(markedSent.status, 200);
    assert.equal(markedSent.json.questionnaire.status, 'sent');

    // 3. Submit collaborator response -> parses facts & gaps, status -> returned, ZERO silent mutation of work items
    const returned = await srv.request('/ms-batch-inquiry/response', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: 'ws-q-test',
        responseText: [
          'Q1: 是的，9 月 10 日更换了 5 uL 进样针（批次 NJ-910）。',
          'Q2: 内标沿用 IS-2026A，未更换批次。',
          'Q3: 待确认',
        ].join('\n'),
      }),
    });
    assert.equal(returned.status, 200);
    assert.equal(returned.json.questionnaire.status, 'returned');
    assert.equal(returned.json.parsed.facts.length, 2);
    assert.equal(returned.json.parsed.gaps.length, 1);
    assert.equal(returned.json.parsed.mutatedWorkItems, false);

    // CRITICAL: verify zero silent mutation of decision, triage, and wiki before explicit click!
    assert.equal(await readFile(decisionAbs, 'utf8'), decisionBefore);
    assert.equal(await readFile(triageAbs, 'utf8'), triageBefore);
    assert.equal(existsSync(join(wsDir, '.phytory/wiki/collaborator-findings.md')), false);

    // 4a. Explicit promotion: backfill & resolve decision ticket
    const promoDecision = await srv.request('/ms-batch-inquiry/promote', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: 'ws-q-test',
        action: 'decision_resolve',
        targetWorkItemId: decision.id,
      }),
    });
    assert.equal(promoDecision.status, 200);
    assert.equal(promoDecision.json.questionnaire.status, 'processed');
    assert.equal(promoDecision.json.updatedWorkItem.state, 'resolved');
    const decisionAfter = await readFile(decisionAbs, 'utf8');
    assert.match(decisionAfter, /state: resolved/);
    assert.match(decisionAfter, /NJ-910/);

    // 4b. Explicit promotion: advance linked triage item from needs-info -> ready-for-agent with Triage Notes
    const promoTriage = await srv.request('/ms-batch-inquiry/promote', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: 'ws-q-test',
        action: 'triage_advance',
        targetWorkItemId: triage.id,
        nextState: 'ready-for-agent',
      }),
    });
    assert.equal(promoTriage.status, 200);
    assert.equal(promoTriage.json.updatedWorkItem.state, 'ready-for-agent');
    const triageAfter = await readFile(triageAbs, 'utf8');
    assert.match(triageAfter, /state: ready-for-agent/);
    assert.match(triageAfter, /## Triage Notes/);
    assert.match(triageAfter, /IS-2026A/);

    // 4c. Explicit promotion: append dated entry to Workspace Wiki with git_commit anchor
    const promoWiki = await srv.request('/ms-batch-inquiry/promote', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: 'ws-q-test',
        action: 'wiki_append',
        wikiTopic: 'ms-calibration-facts',
        summary: '2026-09 批次进样针与内标核实',
      }),
    });
    assert.equal(promoWiki.status, 200);
    const wikiPath = join(wsDir, '.phytory/wiki/ms-calibration-facts.md');
    assert.equal(existsSync(wikiPath), true);
    const wikiRaw = await readFile(wikiPath, 'utf8');
    assert.match(wikiRaw, /git_commit:/);
    assert.match(wikiRaw, /## \d{4}-\d{2}-\d{2} — 2026-09 批次进样针与内标核实/);
    assert.match(wikiRaw, /NJ-910/);

    // Verify scanPhytoryTruth sees both the questionnaire artifact and the new wiki page cleanly
    const truth = await scanPhytoryTruth(wsDir);
    assert.ok(truth.artifacts.some((a) => a.category === 'questionnaires' && a.relativePath.endsWith('ms-batch-inquiry.md')));
    assert.ok(truth.wikiPages.some((p) => p.slug === 'ms-calibration-facts' && !p.derivedStale));
  } finally {
    await srv.close();
    await rm(wsDir, { recursive: true, force: true });
  }
});

test('cross-seam #38 <-> #47: questionnaire derived from /triage is listed, parsed, and explicitly promoted via /questionnaires/* routes', async () => {
  const wsDir = await mkdtemp(join(tmpdir(), 'phytory-q-triage-seam-'));
  await initPhytoryWorkspace(wsDir);
  const triage = await createWorkItem(wsDir, {
    kind: 'triage',
    title: '合作者批次 4 样本口径待确认',
    state: 'needs-info',
    body: '收到 4 个测序批次，其中批次 4 缺少质控说明。',
  });

  const derived = await deriveQuestionnaireFromTriage(wsDir, triage.id, {
    confirmedFacts: ['当前已收到 4 个测序批次原始表'],
    openQuestions: ['批次 4 是否纳入主分析？', '缺测率高于 20% 的样本如何处理？'],
  });
  assert.ok(derived.artifact.relativePath.startsWith('.phytory/artifacts/questionnaires/'));

  const srv = await startQuestionnaireServer(wsDir);
  try {
    // 1. Listing filtered by triage workItemId finds the triage-derived questionnaire
    const listed = await srv.request(`?workspaceId=ws-q-test&workItemId=${encodeURIComponent(triage.id)}`);
    assert.equal(listed.status, 200);
    assert.equal(listed.json.questionnaires.length, 1);
    const q = listed.json.questionnaires[0];
    assert.equal(q.status, 'drafted');
    assert.equal(q.workItemId, triage.id);
    assert.equal(q.workItemKind, 'triage');
    assert.equal(q.questions.length, 2);
    assert.equal(q.questions[0].prompt, '批次 4 是否纳入主分析？');

    // 2. Transition drafted -> sent -> returned
    const sent = await srv.request(`/${encodeURIComponent(q.slug)}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ workspaceId: 'ws-q-test', status: 'sent' }),
    });
    assert.equal(sent.status, 200);
    assert.equal(sent.json.questionnaire.status, 'sent');

    const returned = await srv.request(`/${encodeURIComponent(q.slug)}/response`, {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: 'ws-q-test',
        responseText: 'Q1: 批次 4 仅作敏感性分析，不纳入主队列。\nQ2: 缺测率超过 20% 直接剔除。',
      }),
    });
    assert.equal(returned.status, 200);
    assert.equal(returned.json.questionnaire.status, 'returned');
    assert.equal(returned.json.parsed.facts.length, 2);

    // 3. Explicit promotion advances the triage item cleanly
    const promoted = await srv.request(`/${encodeURIComponent(q.slug)}/promote`, {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: 'ws-q-test',
        action: 'triage_advance',
        targetWorkItemId: triage.id,
        nextState: 'ready-for-agent',
      }),
    });
    assert.equal(promoted.status, 200);
    assert.equal(promoted.json.questionnaire.status, 'processed');
    assert.equal(promoted.json.updatedWorkItem.state, 'ready-for-agent');

    // 4. Backward compatibility: legacy file with only work_item_ids (no work_item_id) is also matched
    await writeFile(
      join(wsDir, '.phytory', 'artifacts', 'questionnaires', 'legacy-array-only.md'),
      [
        '---',
        'title: 历史数组字段问卷',
        'status: drafted',
        'work_item_ids:',
        `  - ${triage.id}`,
        '---',
        '',
        '# 历史数组字段问卷',
        '',
        '## 待回答问题',
        '',
        '1. 历史问卷问题一',
        '',
      ].join('\n'),
      'utf8',
    );
    const listedWithLegacy = await srv.request(`?workspaceId=ws-q-test&workItemId=${encodeURIComponent(triage.id)}`);
    assert.equal(listedWithLegacy.status, 200);
    assert.equal(listedWithLegacy.json.questionnaires.length, 2);
    const legacy = listedWithLegacy.json.questionnaires.find((item) => item.slug === 'legacy-array-only');
    assert.ok(legacy);
    assert.equal(legacy.workItemId, triage.id);
    assert.equal(legacy.questions.length, 1);
  } finally {
    await srv.close();
    await rm(wsDir, { recursive: true, force: true });
  }
});
