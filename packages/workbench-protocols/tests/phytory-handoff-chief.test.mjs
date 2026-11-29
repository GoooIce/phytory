import assert from 'node:assert/strict'
import test from 'node:test'
import {
  HANDOFF_PACKET_SCHEMA_VERSION,
  PHYTORY_HANDOFF_API_BASE,
  buildHandoffPacket,
  buildWaitWhatExplanation,
  parseGlossaryMarkdown,
  parseHandoffMarkdown,
  phytoryHandoffBasePath,
  redactSensitiveText,
  renderHandoffMarkdown,
  validateHandoffPacket,
} from '../src/phytory-handoff-contract.mjs'
import {
  CHIEF_AUTONOMOUS_TASK_KINDS,
  DECISION_BRIEF_SCHEMA_VERSION,
  MAP_CHIEF_NODE_PREFIX,
  PHYTORY_CHIEF_API_BASE,
  RETRO_SAMPLE_INTERVAL,
  WORKSPACE_CHIEF_NODE_PREFIX,
  buildWikiDigestEntry,
  createDecisionBrief,
  evaluateChiefActionPolicy,
  formatDecisionBriefMarkdown,
  isChiefOfStaffNodeId,
  mapChiefNodeId,
  phytoryChiefBasePath,
  shouldAutoTriggerReadonlyRetro,
  validateDecisionBrief,
  workspaceChiefNodeId,
} from '../src/phytory-chief-contract.mjs'

test('phytory-handoff-contract: API base path normalization', () => {
  assert.equal(PHYTORY_HANDOFF_API_BASE, '/thoughtdag/api/phytory-handoff')
  assert.equal(phytoryHandoffBasePath('/custom/'), '/custom/api/phytory-handoff')
  assert.equal(PHYTORY_CHIEF_API_BASE, '/thoughtdag/api/phytory-chief')
  assert.equal(phytoryChiefBasePath('/custom/'), '/custom/api/phytory-chief')
})

test('redactSensitiveText delegates to shared redaction.mjs and masks secrets, PEM keys, URL creds, headers, tokens, internal hosts, IPv6 ULA, and workspacePath while preserving $ENV_VAR', () => {
  const raw = [
    'OPENAI_API_KEY=sk-proj-abc1234567890XYZ987654321',
    'ANTHROPIC_KEY=sk-ant-api03-1234567890abcdefghij',
    'SAFE_KEY=$OPENAI_API_KEY',
    'SAFE_TOKEN=${LAB_API_TOKEN}',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc1234567890xyz',
    'X-Api-Key: secret-header-value-99',
    'Cookie: session_id=supersecretcookie123',
    'Database: postgresql://admin:hunter2@db.cluster.internal:5432/prod',
    'GitHub token ghp_1234567890abcdefghijklmnopQRSTUV and AWS ASIA1234567890ABCDEF',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAtestkeymaterial\n-----END RSA PRIVATE KEY-----',
    'Host: http://10.0.4.22:8080, https://internal-box.local/api, https://nas.lan/data, fd12:3456:789a::1',
    'Local file: /Users/alice/projects/phytory/.env, C:\\Users\\bob\\secrets.txt, and /srv/custom-lab/repo/config.json',
  ].join('\n')

  const result = redactSensitiveText(raw, { workspacePath: '/srv/custom-lab/repo' })
  assert.ok(result.totalRedacted >= 10, `expected >= 10 redactions, got ${result.totalRedacted}`)
  assert.doesNotMatch(result.text, /sk-proj-abc123/)
  assert.doesNotMatch(result.text, /sk-ant-api03/)
  assert.doesNotMatch(result.text, /eyJhbGciOiJIUzI1NiJ9/)
  assert.doesNotMatch(result.text, /secret-header-value-99/)
  assert.doesNotMatch(result.text, /supersecretcookie123/)
  assert.doesNotMatch(result.text, /admin:hunter2/)
  assert.doesNotMatch(result.text, /db\.cluster\.internal/)
  assert.doesNotMatch(result.text, /ghp_1234567890/)
  assert.doesNotMatch(result.text, /ASIA1234567890ABCDEF/)
  assert.doesNotMatch(result.text, /BEGIN RSA PRIVATE KEY/)
  assert.doesNotMatch(result.text, /10\.0\.4\.22/)
  assert.doesNotMatch(result.text, /internal-box\.local/)
  assert.doesNotMatch(result.text, /nas\.lan/)
  assert.doesNotMatch(result.text, /fd12:3456:789a::1/)
  assert.doesNotMatch(result.text, /\/Users\/alice\//)
  assert.doesNotMatch(result.text, /C:\\Users\\bob\\/)
  assert.doesNotMatch(result.text, /\/srv\/custom-lab\/repo/)
  assert.match(result.text, /SAFE_KEY=\$OPENAI_API_KEY/)
  assert.match(result.text, /SAFE_TOKEN=\$\{LAB_API_TOKEN\}/)
  assert.match(result.text, /<REDACTED>/)
})

test('buildHandoffPacket builds pointer-only redacted envelope with Suggested skills and Markdown round-trip', () => {
  const packet = buildHandoffPacket({
    id: 'ho-20260401-01',
    title: '交接：完成工作区百科锚点检查',
    sourceNodeId: 'thought-42',
    sourceSessionId: 'sess-alpha-1',
    workspaceId: 'ws-demo',
    storageTier: 'runtime',
    relativePath: '.phytory/runtime/handoffs/01-wiki-anchors.md',
    summary: '已完成百科索引核对，清理了 /Users/alice/secret.env 中的临时 token sk-test-99999999999999999999。',
    currentState: ['决策票 dec-11 已结案', '百科索引 .phytory/wiki/index.md 已更新'],
    nextSteps: ['在 Fresh 窗口读取 .phytory/wiki/index.md 后进入 /to-spec'],
    pointers: [
      { label: '工作区百科索引', ref: '.phytory/wiki/index.md', kind: 'wiki' },
      { label: '决策票 dec-11', ref: '.phytory/work/efforts/e1/issues/01-auth.md', kind: 'work-item' },
    ],
    suggestedSkills: [
      { skill: 'to-spec', reason: '全部前置决策票已结案，可冻结规格' },
      { skill: 'claude-handoff', reason: '重复交接应归一化到 handoff' },
    ],
  })

  assert.equal(packet.schemaVersion, HANDOFF_PACKET_SCHEMA_VERSION)
  assert.equal(validateHandoffPacket(packet).ok, true)
  assert.ok(packet.redactionSummary.totalRedacted >= 2)
  assert.doesNotMatch(packet.summary, /sk-test-9999/)
  assert.doesNotMatch(packet.summary, /\/Users\/alice\//)
  assert.deepEqual(
    packet.suggestedSkills.map(s => s.skill),
    ['to-spec', 'handoff'],
    'claude-handoff must normalize to canonical handoff',
  )

  const md = renderHandoffMarkdown(packet)
  assert.match(md, /## Suggested skills/)
  assert.match(md, /\/to-spec/)
  assert.match(md, /## Context Pointers/)
  assert.doesNotMatch(md, /sk-test-9999/)

  const parsed = parseHandoffMarkdown(md)
  assert.equal(parsed.ok, true)
  assert.equal(parsed.packet.id, 'ho-20260401-01')
  assert.equal(parsed.packet.storageTier, 'runtime')
  assert.equal(parsed.packet.sourceNodeId, 'thought-42')
  assert.equal(parsed.packet.suggestedSkills[0].skill, 'to-spec')
})

test('parseGlossaryMarkdown and buildWaitWhatExplanation align with GLOSSARY.md and flag learning track diffs', () => {
  const rootGlossary = [
    '# Phytory',
    '',
    '### 规划与流转概念',
    '',
    '**前沿（Frontier）**:',
    '在探索地图或执行切片依赖图中，前置条件已全部结案、尚未认领且当前可直接推进的开放项集合。',
    '_Avoid_: 待办列表、活跃任务全集',
    '',
    '**阶段边界（Phase Boundary）**:',
    '会话内连续工作阶段之间的切换节点，是决定延续会话、新开空白窗口、交接或压缩上下文的唯一时机。',
    '_Avoid_: 随时压缩',
  ].join('\n')

  const localGlossary = [
    '# Learning Track Glossary',
    '',
    '**前沿（Frontier）**:',
    '在本门课程的实验图里，特指已完成前置数据清洗、可直接跑统计检验的样本批次。',
  ].join('\n')

  const rootTerms = parseGlossaryMarkdown(rootGlossary)
  assert.equal(rootTerms.length, 2)
  assert.equal(rootTerms[0].termZh, '前沿')
  assert.equal(rootTerms[0].termEn, 'Frontier')
  assert.ok(rootTerms[0].avoid.includes('待办列表'))

  const standardExplain = buildWaitWhatExplanation({
    query: '前沿是什么意思？',
    contextText: '当前节点处于前沿（Frontier），可以直接推进。',
    rootGlossaryMarkdown: rootGlossary,
  })
  assert.equal(standardExplain.zeroDiskWrite, true)
  assert.equal(standardExplain.matchedTerms.length, 1)
  assert.equal(standardExplain.matchedTerms[0].source, 'root-glossary')
  assert.match(standardExplain.explanation, /前沿（Frontier）/)
  assert.match(standardExplain.explanation, /前置条件已全部结案/)
  assert.equal(standardExplain.localDiffs.length, 0)

  const learningExplain = buildWaitWhatExplanation({
    query: '这里说的前沿是什么意思？',
    contextText: '请检查当前前沿。',
    rootGlossaryMarkdown: rootGlossary,
    localGlossaryMarkdown: localGlossary,
    learningTrackSlug: 'stats-101',
  })
  assert.equal(learningExplain.learningTrackSlug, 'stats-101')
  assert.equal(learningExplain.matchedTerms[0].source, 'learning-glossary')
  assert.equal(learningExplain.localDiffs.length, 1)
  assert.equal(learningExplain.localDiffs[0].term, '前沿')
  assert.match(learningExplain.explanation, /局部学习词表/)
  assert.match(learningExplain.explanation, /与项目术语表.*差异/)
})

test('phytory-chief-contract: Decision Brief schema, non-DAG node IDs, and Wiki digest entry formatting', () => {
  const wsNode = workspaceChiefNodeId('ws-alpha')
  const mapNode = mapChiefNodeId('ws-alpha', 'batch-drift')
  assert.ok(wsNode.startsWith(WORKSPACE_CHIEF_NODE_PREFIX))
  assert.ok(mapNode.startsWith(MAP_CHIEF_NODE_PREFIX))
  assert.equal(isChiefOfStaffNodeId(wsNode), true)
  assert.equal(isChiefOfStaffNodeId(mapNode), true)
  assert.equal(isChiefOfStaffNodeId('work-item:dec-1234'), false)

  const brief = createDecisionBrief({
    source: 'chief-of-staff',
    sourceId: wsNode,
    title: 'Wiki Lint 巡检简报',
    status: 'needs_decision',
    headline: '发现 1 个过期锚点页，已汇总建议供拍板。',
    findings: ['architecture.md 的 git_commit 锚点落后 3 次提交'],
    decisionsNeeded: [
      { id: 'd1', prompt: '是否更新 architecture.md 锚点？', recommended: '批准更新', targetSkill: null },
    ],
    pointers: [{ label: '百科索引', ref: '.phytory/wiki/index.md', kind: 'wiki' }],
    wikiIndexReadAt: '2026-04-01T10:00:00.000Z',
  })

  assert.equal(brief.schemaVersion, DECISION_BRIEF_SCHEMA_VERSION)
  assert.equal(validateDecisionBrief(brief).ok, true)
  const md = formatDecisionBriefMarkdown(brief)
  assert.match(md, /Wiki Lint 巡检简报/)
  assert.match(md, /待你拍板/)

  const entry = buildWikiDigestEntry({
    date: '2026-04-01',
    summary: '确认跨会话滚动接续采用 Wiki 沉淀 + /handoff',
    bullets: ['超 150k tokens 时触发滚动接续', '不依赖有损 /compact'],
    workItemIds: ['dec-01ab'],
    gitCommit: '8ea15900fe47645af3f31accd2912dbf91d64e9c',
  })
  assert.match(entry, /^## 2026-04-01 — 确认跨会话滚动接续采用 Wiki 沉淀 \+ \/handoff/)
  assert.match(entry, /8ea1590/)
})

test('evaluateChiefActionPolicy enforces read-only AFK auto-delegation, user-only/write gating, and loop/factory routing', () => {
  assert.deepEqual([...CHIEF_AUTONOMOUS_TASK_KINDS], ['fact-research', 'wiki-lint', 'retro-readonly'])
  assert.equal(RETRO_SAMPLE_INTERVAL, 5)
  assert.equal(shouldAutoTriggerReadonlyRetro({ sessionFailed: true, completedSubagentCount: 1 }), true)
  assert.equal(shouldAutoTriggerReadonlyRetro({ sessionFailed: false, completedSubagentCount: 4 }), false)
  assert.equal(shouldAutoTriggerReadonlyRetro({ sessionFailed: false, completedSubagentCount: 5 }), true)

  // Read-only AFK tasks allowed autonomously
  const lintDecision = evaluateChiefActionPolicy({ kind: 'wiki-lint', readOnly: true })
  assert.equal(lintDecision.allowedAutonomous, true)
  assert.equal(lintDecision.requiresHumanApproval, false)

  const researchDecision = evaluateChiefActionPolicy({ kind: 'fact-research', readOnly: true, targetSkill: 'research' })
  assert.equal(researchDecision.allowedAutonomous, true)

  const retroReadonly = evaluateChiefActionPolicy({ kind: 'retro-readonly', readOnly: true })
  assert.equal(retroReadonly.allowedAutonomous, true)

  // Write actions & After friction & retro writeback MUST require human approval
  const afterFriction = evaluateChiefActionPolicy({ kind: 'after-friction', readOnly: false })
  assert.equal(afterFriction.allowedAutonomous, false)
  assert.equal(afterFriction.requiresHumanApproval, true)

  const retroWrite = evaluateChiefActionPolicy({ kind: 'retro-writeback', readOnly: false })
  assert.equal(retroWrite.allowedAutonomous, false)
  assert.equal(retroWrite.requiresHumanApproval, true)

  // user-only workflow skills MUST NOT be silently executed
  for (const skill of ['to-spec', 'to-tickets', 'implement-spec', 'implement', 'lit-review', 'paper-draft']) {
    const res = evaluateChiefActionPolicy({ kind: 'workflow-advance', targetSkill: skill, readOnly: false })
    assert.equal(res.allowedAutonomous, false, `${skill} must never auto-execute`)
    assert.equal(res.requiresHumanApproval, true, `${skill} must require human click`)
  }

  // Recurring schedule proposals route to /loop-me (read-only) or /software-factory (write/batch)
  const loopProposal = evaluateChiefActionPolicy({ kind: 'schedule-loop', readOnly: true, recurring: true })
  assert.equal(loopProposal.allowedAutonomous, false)
  assert.equal(loopProposal.requiresHumanApproval, true)
  assert.equal(loopProposal.routeSuggestion?.targetSkill, 'loop-me')

  const factoryProposal = evaluateChiefActionPolicy({ kind: 'schedule-factory', readOnly: false, recurring: true })
  assert.equal(factoryProposal.allowedAutonomous, false)
  assert.equal(factoryProposal.requiresHumanApproval, true)
  assert.equal(factoryProposal.routeSuggestion?.targetSkill, 'software-factory')
})
