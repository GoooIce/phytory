import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ARCH_AUDIT_API_BASE,
  ARCH_AUDIT_SCHEMA_VERSION,
  CODEBASE_DESIGN_VOCABULARY,
  evaluateAdrThreeConditions,
  normalizeArchAuditCandidate,
  validateArchAuditReport,
} from '../src/phytory-arch-audit-contract.mjs'

test('exports canonical codebase-design vocabulary and API base', () => {
  assert.equal(ARCH_AUDIT_API_BASE, '/thoughtdag/api/phytory/arch-audit')
  assert.equal(ARCH_AUDIT_SCHEMA_VERSION, 'phytory-arch-audit/1')
  assert.deepEqual(
    [...CODEBASE_DESIGN_VOCABULARY],
    ['module', 'interface', 'depth', 'seam', 'adapter', 'leverage', 'locality'],
  )
})

test('evaluateAdrThreeConditions requires all three ADR conditions before proposing a new ADR', () => {
  const pass = evaluateAdrThreeConditions({
    hasRealAlternatives: true,
    crossModuleLongTermConstraint: true,
    worthRecordingRationale: true,
  })
  assert.equal(pass.qualified, true)
  assert.deepEqual(pass.missingConditions, [])

  const fail = evaluateAdrThreeConditions({
    hasRealAlternatives: true,
    crossModuleLongTermConstraint: false,
    worthRecordingRationale: true,
  })
  assert.equal(fail.qualified, false)
  assert.deepEqual(fail.missingConditions, ['crossModuleLongTermConstraint'])
})

test('normalizeArchAuditCandidate filters vocabulary tags and guarantees dual options for design-it-twice discussion', () => {
  const cand = normalizeArchAuditCandidate({
    id: 'cand-shallow-io',
    title: '收口分散的 CSV 读取与清洗适配器',
    severity: 'high',
    domain: 'pipeline',
    summary: '4 个分析脚本各自手写缺失值填充与编码兜底。',
    files: ['pipeline/step1.py', 'pipeline/step2.py'],
    vocabularyTags: ['module', 'seam', 'not-a-valid-term', 'depth'],
    dualOptions: {
      optionA: {
        label: '方案 A：统一只读数据加载深模块',
        interfaceSummary: '暴露 loadCohortTable(path, schema) 单一入口，隐藏编码与缺失值细节。',
        seamImpact: '在 loader 边界建立确定性单测接缝。',
        tradeoff: '初期需调整 4 个脚本的导入入口。',
      },
      optionB: {
        label: '方案 B：保留各自脚本，仅抽公共校验钩子',
        interfaceSummary: '在写入前调用 validateTableColumns(df)。',
        seamImpact: '接缝较浅，读取逻辑仍分散。',
        tradeoff: '改动面更小，但长期维护成本高。',
      },
    },
  })

  assert.equal(cand.id, 'cand-shallow-io')
  assert.deepEqual(cand.vocabularyTags, ['module', 'seam', 'depth'])
  assert.equal(cand.dualOptions.optionA.label, '方案 A：统一只读数据加载深模块')
  assert.equal(cand.dualOptions.optionB.label, '方案 B：保留各自脚本，仅抽公共校验钩子')
})

test('validateArchAuditReport validates full audit payload and rejects canvas-mutating topology suggestions', () => {
  const valid = validateArchAuditReport({
    schema_version: ARCH_AUDIT_SCHEMA_VERSION,
    reportId: 'audit-20260401-demo',
    createdAt: '2026-04-01T10:00:00.000Z',
    workspacePath: '/Users/example/project',
    hotspotSource: 'non-git-fallback',
    storageTier: 'runtime',
    reportPath: '.phytory/runtime/audits/audit-20260401-demo.html',
    candidates: [
      {
        id: 'cand-1',
        title: '合并重复配置解析层',
        severity: 'medium',
        domain: 'code',
        summary: '配置读取与默认值散落在 3 个浅模块。',
        files: ['src/a.ts', 'src/b.ts'],
        vocabularyTags: ['module', 'depth', 'locality'],
      },
    ],
    canvasTopologySuggestions: [
      {
        id: 'topo-1',
        kind: 'fragmented-cluster',
        title: '有 5 张零散思维节点未收进探索地图',
        suggestion: '可手动归并到同一主题框，系统不会自动改动坐标。',
        nodeIds: ['n1', 'n2'],
      },
    ],
  })
  assert.equal(valid.ok, true)
  assert.equal(valid.report.hotspotSource, 'non-git-fallback')
  assert.equal(valid.report.canvasTopologySuggestions.length, 1)

  const invalid = validateArchAuditReport({ reportId: '', candidates: 'bad' })
  assert.equal(invalid.ok, false)
})
