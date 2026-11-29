import assert from 'node:assert/strict'
import test from 'node:test'
import type { LearningTrackSummary } from '../../../packages/workbench-protocols/src/phytory-teach-contract.mjs'
import { isProvenanceEdge, isWorkDependencyEdge, isWorkItemProjectionNode } from './phytory-projection.ts'
import type { WorkbenchEdge, WorkbenchNode } from './model.ts'
import {
  buildLearningTrackCanvasNode,
  detectDirectTeachCommand,
  isLearningTrackCanvasNode,
  linkLearningTrackProvenanceEdge,
  upsertLearningTrackCanvasNode,
} from './phytory-teach-client.ts'

function sampleTrack(overrides: Partial<LearningTrackSummary> = {}): LearningTrackSummary {
  return {
    schemaVersion: 'phytory-learning-track/1',
    workspaceId: 'ws-1',
    slug: 'bayesian-mcmc',
    nodeId: 'learning-track:bayesian-mcmc',
    title: '贝叶斯 MCMC 采样',
    mission: '理解后验分布与收敛诊断',
    nextLessonSuggestion: '先完成第 1 课《基础概念与直觉》',
    sourceNodeId: 'n-source-1',
    rootRelativePath: '.phytory/artifacts/learning/bayesian-mcmc',
    glossaryRelativePath: '.phytory/artifacts/learning/bayesian-mcmc/glossary.md',
    createdAt: '2026-11-29T10:00:00.000Z',
    updatedAt: '2026-11-29T10:00:00.000Z',
    lessons: [
      {
        id: '0001-foundations',
        fileName: '0001-foundations.html',
        targetPath: 'lessons/0001-foundations.html',
        relativePath: '.phytory/artifacts/learning/bayesian-mcmc/lessons/0001-foundations.html',
        title: '第 1 课：基础概念与直觉',
        kind: 'lesson',
      },
    ],
    references: [
      {
        id: 'cheat-sheet',
        fileName: 'cheat-sheet.html',
        targetPath: 'reference/cheat-sheet.html',
        relativePath: '.phytory/artifacts/learning/bayesian-mcmc/reference/cheat-sheet.html',
        title: '离线速查卡',
        kind: 'reference',
      },
    ],
    records: [
      {
        id: '0001-baseline',
        fileName: '0001-baseline.md',
        relativePath: '.phytory/artifacts/learning/bayesian-mcmc/learning-records/0001-baseline.md',
        title: '0001 — 学习基线与起点',
        recordedAt: '2026-11-29T10:00:00.000Z',
      },
    ],
    localGlossary: [],
    ...overrides,
  }
}

test('detectDirectTeachCommand matches /teach with or without topic and ignores unrelated commands', () => {
  assert.deepEqual(detectDirectTeachCommand('/teach'), { command: 'teach', arg: '' })
  assert.deepEqual(detectDirectTeachCommand('  /teach 贝叶斯 MCMC 采样  '), {
    command: 'teach',
    arg: '贝叶斯 MCMC 采样',
  })
  assert.equal(detectDirectTeachCommand('/teacher something'), null)
  assert.equal(detectDirectTeachCommand('普通问题 /teach'), null)
})

test('learning track canvas node stays strictly non-blocking, outside work-item DAG, and preserves drag position on upsert', () => {
  const sourceNode = {
    id: 'n-source-1',
    position: { x: 100, y: 120 },
    data: { kind: 'thought' as const, question: '什么是有效样本量？' },
  } as unknown as WorkbenchNode

  const track = sampleTrack()
  const built = buildLearningTrackCanvasNode(track, [sourceNode], sourceNode)

  assert.equal(built.id, 'learning-track:bayesian-mcmc')
  assert.equal(isLearningTrackCanvasNode(built), true)
  assert.equal(isWorkItemProjectionNode(built), false)
  assert.equal(built.data.workItemId, undefined)
  assert.equal(built.data.learningTrackSlug, 'bayesian-mcmc')
  assert.equal(built.position.x > sourceNode.position.x, true)

  // Moving the card and upserting an updated track preserves user coordinates
  const moved: WorkbenchNode = { ...built, position: { x: 777, y: 333 } }
  const updatedTrack = sampleTrack({ nextLessonSuggestion: '进入第 2 课：实战边界' })
  const upserted = upsertLearningTrackCanvasNode([sourceNode, moved], updatedTrack, sourceNode)
  const after = upserted.find((n) => n.id === track.nodeId)!
  assert.deepEqual(after.position, { x: 777, y: 333 })
  assert.equal(after.data.learningTrack?.nextLessonSuggestion, '进入第 2 课：实战边界')
})

test('linkLearningTrackProvenanceEdge creates non-blocking provenance edge and never creates dependency edge', () => {
  const edges: WorkbenchEdge[] = []
  const nextEdges = linkLearningTrackProvenanceEdge(edges, 'n-source-1', 'learning-track:bayesian-mcmc')
  assert.equal(nextEdges.length, 1)
  assert.equal(isProvenanceEdge(nextEdges[0]!), true)
  assert.equal(isWorkDependencyEdge(nextEdges[0]!), false)
  assert.equal(nextEdges[0]!.source, 'n-source-1')
  assert.equal(nextEdges[0]!.target, 'learning-track:bayesian-mcmc')

  // Idempotent on repeat call
  const deduped = linkLearningTrackProvenanceEdge(nextEdges, 'n-source-1', 'learning-track:bayesian-mcmc')
  assert.equal(deduped.length, 1)
})
