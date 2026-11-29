import type { TeachSubmitQuizSummaryMessage } from './phytory-offline-sandbox-contract.mjs'

export const PHYTORY_TEACH_API_BASE: '/thoughtdag/api/phytory/teach'
export const LEARNING_TRACK_SCHEMA_VERSION: 'phytory-learning-track/1'
export const LEARNING_GLOSSARY_SCHEMA_VERSION: 'phytory-learning-glossary/1'
export const LEARNING_TRACK_NODE_PREFIX: 'learning-track:'
export const LEARNING_TRACK_ALLOWED_SUBDIRS: readonly ['lessons', 'reference']

export interface LearningTrackRelativePaths {
  slug: string
  root: string
  mission: string
  resources: string
  notes: string
  glossary: string
  learningRecordsDir: string
  lessonsDir: string
  referenceDir: string
  assetsDir: string
}

export interface LocalGlossaryTermEntry {
  id: string
  term: string
  keys?: string[]
  definition: string
  avoid: string[]
  mastered: boolean
  promoted: boolean
  sourceLessonId?: string
  promotedAt?: string
  lineNumber?: number
}

export interface LearningTrackPageItem {
  id: string
  fileName: string
  targetPath: string
  relativePath: string
  title: string
  kind: 'lesson' | 'reference'
}

export interface LearningTrackRecordItem {
  id: string
  fileName: string
  relativePath: string
  title: string
  recordedAt?: string | null
}

export interface LearningTrackSummary {
  schemaVersion: 'phytory-learning-track/1'
  workspaceId: string
  slug: string
  nodeId: string
  title: string
  mission: string
  nextLessonSuggestion: string
  sourceNodeId: string | null
  rootRelativePath: string
  glossaryRelativePath: string
  createdAt: string
  updatedAt: string
  lessons: LearningTrackPageItem[]
  references: LearningTrackPageItem[]
  records: LearningTrackRecordItem[]
  localGlossary: LocalGlossaryTermEntry[]
}

export interface QuizTutorFollowupDraft {
  wroteDisk: false
  trackSlug: string
  lessonId: string
  score: number
  total: number
  masteredTerms: string[]
  missedTopics: string[]
  completedAt: string
  proposedNextLesson: string
  tutorPrompt: string
}

export interface ZeroImplCheckResult {
  ok: boolean
  violations: Array<{ code: string; match?: string; message: string }>
  normalizedAvoid: string[]
}

export function learningTrackNodeId(trackSlug: string): string
export function isLearningTrackNodeId(nodeId: unknown): boolean
export function normalizeLearningTrackSlug(rawTitleOrSlug: string, fallback?: string): string
export function buildLearningTrackRelativePaths(trackSlug: string): LearningTrackRelativePaths
export function validateLearningTrackLocalPath(
  trackSlug: string,
  rawTargetPath: string,
):
  | {
      ok: true
      trackSlug: string
      subdir: 'lessons' | 'reference'
      fileName: string
      normalizedTargetPath: string
      workspaceRelativePath: string
    }
  | { ok: false; reason: string; error: string }
export function parseLocalGlossaryMarkdown(markdown: string): LocalGlossaryTermEntry[]
export function serializeLocalGlossaryMarkdown(input: {
  trackSlug: string
  title: string
  terms: LocalGlossaryTermEntry[]
}): string
export function checkGlossaryZeroImplementationDetails(input: {
  term?: string
  definition?: string
  avoid?: string[] | string
}): ZeroImplCheckResult
export function buildQuizTutorFollowup(input: {
  trackSlug: string
  title: string
  quizSummary: TeachSubmitQuizSummaryMessage
  availableLessons?: Array<{ id: string; path: string; title: string }>
}): QuizTutorFollowupDraft
export function buildLearningTrackScaffoldFiles(input: {
  slug: string
  title: string
  mission?: string
  sourceNodeId?: string | null
  sourceContext?: string
  createdAt?: string
}): {
  slug: string
  paths: LearningTrackRelativePaths
  title: string
  mission: string
  nextLessonSuggestion: string
  starterTerms: LocalGlossaryTermEntry[]
  files: Array<{ relativePath: string; content: string }>
}
