import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DOMAIN_DOC_API_BASE,
  DOMAIN_DOC_PROPOSAL_SCHEMA,
  DOMAIN_DOC_RECEIPT_SCHEMA,
  applyGlossaryProposalToMarkdown,
  buildAdrDocument,
  computeDomainDocDiff,
  evaluateAdrProposal,
  evaluateGlossaryProposal,
  markAdrAsSuperseded,
  parseAdrDocument,
  parseGlossaryMarkdown,
  validateDomainDocProposal,
} from '../src/phytory-domain-docs.mjs'

const SAMPLE_GLOSSARY = `# Phytory

Phytory（禾络）是本地优先的科研画布工作台。

## Language

### 规划与流转概念

**前沿（Frontier）**:
在探索地图或执行切片依赖图中，前置条件已全部结案、尚未认领且当前可直接推进的开放项集合。
_Avoid_: 待办列表、活跃任务全集

**验证接缝（Verification Seam）**:
隔离外部行为验收边界与内部实现的最高层检验切面。
_Avoid_: 单元测试文件、实现细节断言
`

test('parses GLOSSARY.md entries with definitions, Avoid lists, and line numbers', () => {
  const entries = parseGlossaryMarkdown(SAMPLE_GLOSSARY)
  assert.equal(entries.length, 2)
  assert.equal(entries[0].term, '前沿（Frontier）')
  assert.equal(entries[0].section, '规划与流转概念')
  assert.match(entries[0].definition, /前置条件已全部结案/)
  assert.deepEqual(entries[0].avoid, ['待办列表', '活跃任务全集'])
  assert.equal(entries[0].lineNumber, 9)
  assert.equal(entries[1].term, '验证接缝（Verification Seam）')
  assert.equal(entries[1].lineNumber, 13)
})

test('validates domain doc proposals and rejects empty definitions or missing Avoid terms for glossary', () => {
  const bad = validateDomainDocProposal({
    target: 'glossary',
    action: 'add',
    term: '语义锚点',
    definition: '',
  })
  assert.equal(bad.ok, false)

  const good = validateDomainDocProposal({
    target: 'glossary',
    action: 'add',
    term: '决策回执（Decision Receipt）',
    definition: '记录本轮拍板后写入领域文档的摘要、差异与撤回快照。',
    avoid: ['变更流水', '日志弹窗'],
  })
  assert.equal(good.ok, true)
  assert.equal(DOMAIN_DOC_PROPOSAL_SCHEMA, 'domain-doc-proposal/1')
  assert.equal(DOMAIN_DOC_RECEIPT_SCHEMA, 'domain-doc-receipt/1')
  assert.equal(DOMAIN_DOC_API_BASE, '/thoughtdag/api/phytory/domain-docs')
})

test('adds a brand-new glossary term without conflict and produces a deterministic diff', () => {
  const proposal = {
    id: 'prop-1',
    target: 'glossary',
    action: 'add',
    section: '规划与流转概念',
    term: '破雾快照（Fog Snapshot）',
    definition: '记录探索地图当前待明确条目与超出范围边界的结构化清单。',
    avoid: ['虚线草稿卡', '待办堆'],
  }
  const evalResult = evaluateGlossaryProposal(SAMPLE_GLOSSARY, proposal)
  assert.equal(evalResult.hasConflict, false)
  assert.equal(evalResult.conflicts.length, 0)

  const updated = applyGlossaryProposalToMarkdown(SAMPLE_GLOSSARY, proposal)
  assert.match(updated, /\*\*破雾快照（Fog Snapshot）\*\*:/)
  assert.match(updated, /_Avoid_: 虚线草稿卡、待办堆/)

  const diff = computeDomainDocDiff(SAMPLE_GLOSSARY, updated)
  assert.ok(diff.addedCount >= 3)
  assert.ok(diff.lines.some(line => line.kind === 'added' && line.text.includes('破雾快照')))
})

test('detects hard conflict when redefining an existing glossary term or colliding with its canonical alias', () => {
  const conflictByExact = evaluateGlossaryProposal(SAMPLE_GLOSSARY, {
    target: 'glossary',
    action: 'add',
    term: '前沿（Frontier）',
    definition: '所有尚未关闭的任务全集。',
    avoid: ['已完成项'],
  })
  assert.equal(conflictByExact.hasConflict, true)
  assert.equal(conflictByExact.conflicts[0].kind, 'glossary_term_conflict')
  assert.equal(conflictByExact.conflicts[0].filePath, 'GLOSSARY.md')
  assert.equal(conflictByExact.conflicts[0].lineNumber, 9)
  assert.equal(conflictByExact.conflicts[0].existingTerm, '前沿（Frontier）')

  const conflictByAlias = evaluateGlossaryProposal(SAMPLE_GLOSSARY, {
    target: 'glossary',
    action: 'revise',
    term: '前沿',
    definition: '新的前沿口径。',
    avoid: ['待办列表'],
  })
  assert.equal(conflictByAlias.hasConflict, true)
  assert.equal(conflictByAlias.conflicts[0].existingTerm, '前沿（Frontier）')

  // Authorized revision replaces the existing entry in-place without duplicating it
  const revised = applyGlossaryProposalToMarkdown(SAMPLE_GLOSSARY, {
    target: 'glossary',
    action: 'revise',
    term: '前沿（Frontier）',
    definition: '前置全部结案且未认领的可直接推进开放项集合（修订版）。',
    avoid: ['待办列表', '活跃任务全集'],
  }, { authorizeRevision: true })
  const parsedAfter = parseGlossaryMarkdown(revised)
  assert.equal(parsedAfter.length, 2)
  assert.match(parsedAfter[0].definition, /修订版/)
})

test('detects ADR conflicts against accepted ADRs and marks old ADR superseded on authorized supersede', () => {
  const existingAdrRaw = `---
status: accepted
---

# 同画布双层融合与本地真源确定性投影

我们决定在同画布共存思维节点与工作项投影节点。
`
  const existingAdr = parseAdrDocument('0001-dual-layer-canvas-truth-projection.md', existingAdrRaw)
  assert.equal(existingAdr.number, 1)
  assert.equal(existingAdr.status, 'accepted')
  assert.equal(existingAdr.title, '同画布双层融合与本地真源确定性投影')

  const proposal = {
    target: 'adr',
    action: 'add',
    adrTitle: '拆分双页签视图承载工作项',
    adrDecision: '把工作项 DAG 从思维导图画布拆到独立页签。',
    consideredOptions: ['保留同画布双层融合', '拆分双页签视图'],
    consequences: ['割裂空间探索上下文'],
    conflictsWithAdr: '0001-dual-layer-canvas-truth-projection.md',
  }

  const evalResult = evaluateAdrProposal([existingAdr], proposal)
  assert.equal(evalResult.hasConflict, true)
  assert.equal(evalResult.conflicts[0].kind, 'adr_conflict')
  assert.equal(evalResult.conflicts[0].adrFileName, '0001-dual-layer-canvas-truth-projection.md')
  assert.equal(evalResult.conflicts[0].adrTitle, existingAdr.title)

  const newAdrContent = buildAdrDocument({
    title: proposal.adrTitle,
    decision: proposal.adrDecision,
    consideredOptions: proposal.consideredOptions,
    consequences: proposal.consequences,
    supersedes: existingAdr.fileName,
  })
  assert.match(newAdrContent, /status: accepted/)
  assert.match(newAdrContent, /supersedes: 0001-dual-layer-canvas-truth-projection\.md/)

  const supersededOld = markAdrAsSuperseded(existingAdrRaw, '0007-split-tabs.md')
  assert.match(supersededOld, /status: superseded/)
  assert.match(supersededOld, /superseded_by: 0007-split-tabs\.md/)
})
