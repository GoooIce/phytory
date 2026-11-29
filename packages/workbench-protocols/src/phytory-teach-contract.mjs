/**
 * Protocol contract, local glossary isolation helpers, zero-implementation-details validator,
 * controlled local navigation guard, and offline scaffold builder for `/teach`
 * Stateful Learning Workspaces (Spec #33, ADR-0003, ADR-0005, Ticket #46).
 *
 * Security & domain boundaries:
 *   - All learning workspace artifacts live strictly under `.phytory/artifacts/learning/<track-slug>/`.
 *   - Learning workspace cards connect via non-blocking `provenance` edges and NEVER enter
 *     the work-item blocking DAG or Frontier calculation.
 *   - Local learning glossaries (`glossary.md`) remain isolated from workspace-root `GLOSSARY.md`
 *     until the user explicitly promotes a mastered term through `domain-modeling` checks & conflict gates.
 *   - Offline interactive lessons and reference sheets contain zero external CDN URLs.
 */
import { parseMarkdownFrontmatter, serializeMarkdownFrontmatter } from './frontmatter.mjs'
import {
  extractTermCanonicalKeys,
  formatGlossaryEntry,
  normalizeAvoidList,
  parseGlossaryMarkdown,
} from './phytory-domain-docs.mjs'
import { SLUG_RE, slugifyWorkItemTitle } from './phytory-work-contract.mjs'

export const PHYTORY_TEACH_API_BASE = '/thoughtdag/api/phytory/teach'
export const LEARNING_TRACK_SCHEMA_VERSION = 'phytory-learning-track/1'
export const LEARNING_GLOSSARY_SCHEMA_VERSION = 'phytory-learning-glossary/1'
export const LEARNING_TRACK_NODE_PREFIX = 'learning-track:'
export const LEARNING_TRACK_ALLOWED_SUBDIRS = Object.freeze(['lessons', 'reference'])

const SAFE_HTML_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.html$/

const IMPLEMENTATION_DETAIL_PATTERNS = Object.freeze([
  {
    code: 'file_path',
    label: '源码文件路径或后缀',
    re: /\b(?:workbench|packages|apps|src|scripts|pipeline)\/[A-Za-z0-9._/-]+|\b[A-Za-z0-9_-]+\.(?:tsx?|jsx?|mjs|cjs|py|css|scss|sql|html)\b/i,
  },
  {
    code: 'function_call',
    label: '函数或方法调用写法',
    re: /\b[a-z][A-Za-z0-9_]*\s*\([^)]*\)/,
  },
  {
    code: 'api_route',
    label: 'HTTP 接口或路由路径',
    re: /(?:^|[\s（(])(?:GET|POST|PUT|PATCH|DELETE)\s+\/|\/(?:thoughtdag\/)?api\/[a-z0-9/_-]+/i,
  },
  {
    code: 'ui_or_storage_impl',
    label: '框架、组件、DOM 标签或底层存储实现名',
    re: /\b(?:React|Zustand|SQLite|IndexedDB|localStorage|sessionStorage|iframe|postMessage|Shadow\s*DOM|className|useState|useEffect|props\.)\b|<\/?(?:div|span|iframe|script|style|button|input)\b/i,
  },
  {
    code: 'sql_statement',
    label: '数据库表或 SQL 语句细节',
    re: /\b(?:SELECT\s+.+\s+FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|CREATE\s+TABLE)\b/i,
  },
])

export function learningTrackNodeId(trackSlug) {
  return `${LEARNING_TRACK_NODE_PREFIX}${String(trackSlug ?? '').trim()}`
}

export function isLearningTrackNodeId(nodeId) {
  return typeof nodeId === 'string' && nodeId.startsWith(LEARNING_TRACK_NODE_PREFIX)
}

export function normalizeLearningTrackSlug(rawTitleOrSlug, fallback = 'learning-track') {
  const cleaned = slugifyWorkItemTitle(rawTitleOrSlug, fallback)
  return SLUG_RE.test(cleaned) ? cleaned : fallback
}

export function buildLearningTrackRelativePaths(trackSlug) {
  const slug = String(trackSlug ?? '').trim()
  if (!SLUG_RE.test(slug)) {
    throw new Error(`无效的学习工作区标识：${slug}`)
  }
  const root = `.phytory/artifacts/learning/${slug}`
  return {
    slug,
    root,
    mission: `${root}/MISSION.md`,
    resources: `${root}/RESOURCES.md`,
    notes: `${root}/NOTES.md`,
    glossary: `${root}/glossary.md`,
    learningRecordsDir: `${root}/learning-records`,
    lessonsDir: `${root}/lessons`,
    referenceDir: `${root}/reference`,
    assetsDir: `${root}/assets`,
  }
}

/**
 * Strictly validate a local navigation path requested from inside a `/teach` sandbox iframe.
 * Permits ONLY single-level HTML files under `lessons/*.html` or `reference/*.html`
 * inside the SAME learning track; blocks traversal, cross-track references, backslashes, and non-HTML targets.
 */
export function validateLearningTrackLocalPath(trackSlug, rawTargetPath) {
  const slug = typeof trackSlug === 'string' ? trackSlug.trim() : ''
  if (!SLUG_RE.test(slug)) {
    return { ok: false, reason: 'invalid_track_slug', error: '无效的学习工作区标识' }
  }
  if (typeof rawTargetPath !== 'string') {
    return { ok: false, reason: 'invalid_target_path', error: '跳转路径必须是字符串' }
  }
  const trimmed = rawTargetPath.trim()
  if (!trimmed || trimmed.length > 260) {
    return { ok: false, reason: 'invalid_target_path', error: '跳转路径为空或超出长度限制' }
  }
  if (trimmed.includes('\0') || trimmed.includes('\\') || /^[a-z]+:/i.test(trimmed) || trimmed.startsWith('/')) {
    return { ok: false, reason: 'out_of_bounds_path', error: `越界路径已拦截：${trimmed}` }
  }
  const withoutDotPrefix = trimmed.replace(/^\.\//, '')
  const segments = withoutDotPrefix.split('/')
  if (segments.length !== 2) {
    return {
      ok: false,
      reason: 'out_of_bounds_path',
      error: `只允许在同一学习工作区的 lessons/*.html 或 reference/*.html 之间跳转，已拦截：${trimmed}`,
    }
  }
  const [subdir, fileName] = segments
  if (!LEARNING_TRACK_ALLOWED_SUBDIRS.includes(subdir)) {
    return {
      ok: false,
      reason: 'disallowed_subdirectory',
      error: `只允许跳转到 lessons/ 或 reference/ 目录，已拦截：${trimmed}`,
    }
  }
  if (!SAFE_HTML_FILENAME_RE.test(fileName) || fileName.includes('..')) {
    return {
      ok: false,
      reason: 'disallowed_filename',
      error: `只允许打开同工作区的安全 HTML 课节或速查页，已拦截：${trimmed}`,
    }
  }

  const normalizedTargetPath = `${subdir}/${fileName}`
  const workspaceRelativePath = `.phytory/artifacts/learning/${slug}/${normalizedTargetPath}`
  return {
    ok: true,
    trackSlug: slug,
    subdir,
    fileName,
    normalizedTargetPath,
    workspaceRelativePath,
  }
}

/**
 * Parse a learning track's isolated `glossary.md`.
 * Keeps body syntax 100% compatible with `#48` `/wait-what`'s `parseGlossaryMarkdown`
 * while preserving per-term mastery & promotion metadata in YAML frontmatter.
 */
export function parseLocalGlossaryMarkdown(markdown) {
  if (typeof markdown !== 'string' || !markdown.trim()) return []
  const parsedFm = parseMarkdownFrontmatter(markdown)
  const metaList = parsedFm.ok && Array.isArray(parsedFm.frontmatter.terms_meta)
    ? parsedFm.frontmatter.terms_meta
    : []
  const body = parsedFm.ok ? parsedFm.body : markdown

  const metaByKey = new Map()
  for (const row of metaList) {
    if (!row || typeof row !== 'object') continue
    const termName = typeof row.term === 'string' ? row.term.trim() : ''
    if (!termName) continue
    for (const key of extractTermCanonicalKeys(termName)) {
      metaByKey.set(key, row)
    }
  }

  const entries = parseGlossaryMarkdown(body)
  return entries.map((entry, idx) => {
    const matchedMeta = entry.keys.map((k) => metaByKey.get(k)).find(Boolean) ?? null
    const id = typeof matchedMeta?.id === 'string' && matchedMeta.id.trim()
      ? matchedMeta.id.trim()
      : `term-${slugifyWorkItemTitle(entry.term, `item-${idx + 1}`)}`
    return {
      id,
      term: entry.term,
      keys: entry.keys,
      definition: entry.definition,
      avoid: entry.avoid,
      mastered: matchedMeta?.mastered === true,
      promoted: matchedMeta?.promoted === true,
      ...(typeof matchedMeta?.source_lesson_id === 'string' && matchedMeta.source_lesson_id.trim()
        ? { sourceLessonId: matchedMeta.source_lesson_id.trim() }
        : typeof matchedMeta?.lesson_id === 'string' && matchedMeta.lesson_id.trim()
          ? { sourceLessonId: matchedMeta.lesson_id.trim() }
          : {}),
      ...(typeof matchedMeta?.promoted_at === 'string' && matchedMeta.promoted_at.trim()
        ? { promotedAt: matchedMeta.promoted_at.trim() }
        : {}),
      lineNumber: entry.lineNumber,
    }
  })
}

export function serializeLocalGlossaryMarkdown({ trackSlug, title, terms = [] }) {
  const cleanTerms = Array.isArray(terms)
    ? terms
      .filter((t) => t && typeof t.term === 'string' && t.term.trim() && typeof t.definition === 'string' && t.definition.trim())
      .map((t, idx) => ({
        id: typeof t.id === 'string' && t.id.trim()
          ? t.id.trim()
          : `term-${slugifyWorkItemTitle(t.term, `item-${idx + 1}`)}`,
        term: t.term.trim(),
        definition: t.definition.trim(),
        avoid: normalizeAvoidList(t.avoid),
        mastered: t.mastered === true,
        promoted: t.promoted === true,
        sourceLessonId: typeof t.sourceLessonId === 'string' && t.sourceLessonId.trim() ? t.sourceLessonId.trim() : null,
        promotedAt: typeof t.promotedAt === 'string' && t.promotedAt.trim() ? t.promotedAt.trim() : null,
      }))
    : []

  const fm = {
    schema_version: LEARNING_GLOSSARY_SCHEMA_VERSION,
    track_slug: String(trackSlug ?? '').trim(),
    terms_meta: cleanTerms.map((t) => ({
      id: t.id,
      term: t.term,
      mastered: t.mastered,
      promoted: t.promoted,
      ...(t.sourceLessonId ? { source_lesson_id: t.sourceLessonId } : {}),
      ...(t.promotedAt ? { promoted_at: t.promotedAt } : {}),
    })),
  }

  const lines = [
    `# 局部学习词表：${String(title || trackSlug || '学习工作区').trim()}`,
    '',
    '> 仅属于当前状态化学习工作区，不会自动写入项目根目录 `GLOSSARY.md`。只有确认掌握并主动点击「升格入项目术语表」后，才会走领域建模检查并入根词表。',
    '',
  ]

  for (const item of cleanTerms) {
    lines.push(formatGlossaryEntry(item))
    lines.push('')
  }

  return serializeMarkdownFrontmatter(fm, lines.join('\n').trimEnd())
}

/**
 * `domain-modeling` zero-implementation-details check run before promoting a local learning term
 * into workspace-root `GLOSSARY.md`.
 */
export function checkGlossaryZeroImplementationDetails({ term, definition, avoid = [] } = {}) {
  const cleanTerm = typeof term === 'string' ? term.trim() : ''
  const cleanDef = typeof definition === 'string' ? definition.trim() : ''
  const violations = []

  if (!cleanTerm) {
    violations.push({ code: 'empty_term', message: '术语名称不能为空' })
  }
  if (!cleanDef) {
    violations.push({ code: 'empty_definition', message: '术语定义不能为空' })
  }
  if (cleanDef.length > 0 && cleanDef.length < 8) {
    violations.push({ code: 'too_short', message: '术语定义过短，请用自然语言说清该概念的含义与适用边界' })
  }

  const combined = `${cleanTerm}\n${cleanDef}`
  for (const rule of IMPLEMENTATION_DETAIL_PATTERNS) {
    const match = rule.re.exec(combined)
    if (match) {
      violations.push({
        code: rule.code,
        match: match[0],
        message: `定义包含实现细节（${rule.label}：「${match[0]}」）。项目术语表只描述领域概念和边界，请去掉代码、文件路径、接口或组件实现细节后再升格。`,
      })
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    normalizedAvoid: normalizeAvoidList(avoid),
  }
}

/**
 * Build a read-only tutor session follow-up draft from a validated `teach:submit-quiz-summary` message.
 * Explicitly sets `wroteDisk: false`: the host never mutates `learning-records/` silently.
 */
export function buildQuizTutorFollowup({
  trackSlug,
  title,
  quizSummary,
  availableLessons = [],
}) {
  const score = Number(quizSummary?.score ?? 0)
  const total = Math.max(1, Number(quizSummary?.total ?? 1))
  const lessonId = String(quizSummary?.lessonId ?? 'lesson')
  const masteredTerms = Array.isArray(quizSummary?.masteredTerms) ? quizSummary.masteredTerms : []
  const missedTopics = Array.isArray(quizSummary?.missedTopics) ? quizSummary.missedTopics : []
  const completedAt = typeof quizSummary?.completedAt === 'string' && quizSummary.completedAt.trim()
    ? quizSummary.completedAt.trim()
    : new Date().toISOString()

  const ratio = score / total
  const currentIdx = availableLessons.findIndex(
    (l) => l.id === lessonId || l.path === `lessons/${lessonId}.html`,
  )
  const nextLessonItem = currentIdx >= 0 && currentIdx + 1 < availableLessons.length
    ? availableLessons[currentIdx + 1]
    : null

  let proposedNextLesson
  if (missedTopics.length > 0) {
    proposedNextLesson = nextLessonItem
      ? `先结合「${missedTopics[0]}」做针对性补强，再进入《${nextLessonItem.title}》`
      : `围绕薄弱点「${missedTopics.join('、')}」补充一次聚焦练习与对照例题`
  } else if (ratio >= 0.8 && nextLessonItem) {
    proposedNextLesson = `当前课节已掌握，建议进入下一课：《${nextLessonItem.title}》`
  } else if (nextLessonItem) {
    proposedNextLesson = `回顾本课核心概念后，继续学习《${nextLessonItem.title}》`
  } else {
    proposedNextLesson = '本阶段课节已完成，可整理笔记并把已掌握的词条升格入项目术语表'
  }

  const tutorPromptLines = [
    `[状态化学习工作区 /teach 回传：${title || trackSlug}]`,
    `- 课节：${lessonId}`,
    `- 随堂测验得分：${score}/${total}`,
    `- 已掌握词条：${masteredTerms.length > 0 ? masteredTerms.join('、') : '暂无新增'}`,
    `- 待巩固主题：${missedTopics.length > 0 ? missedTopics.join('、') : '无明显错题'}`,
    `- 最近发展区下一课建议：${proposedNextLesson}`,
    '',
    '请先确认是否将该次测验结果记入 learning-records 并更新下一课建议（宿主尚未静默写盘）。',
  ]

  return {
    wroteDisk: false,
    trackSlug,
    lessonId,
    score,
    total,
    masteredTerms,
    missedTopics,
    completedAt,
    proposedNextLesson,
    tutorPrompt: tutorPromptLines.join('\n'),
  }
}

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * Generate the complete offline-safe directory scaffold under `.phytory/artifacts/learning/<slug>/`.
 * Zero external CDN URLs; interactive lessons share `./assets/` CSS, JS, and SVG via host assembly.
 */
export function buildLearningTrackScaffoldFiles({
  slug,
  title,
  mission,
  sourceNodeId = null,
  sourceContext = '',
  createdAt = new Date().toISOString(),
}) {
  const paths = buildLearningTrackRelativePaths(slug)
  const cleanTitle = String(title || slug).trim()
  const cleanMission = String(mission || `围绕「${cleanTitle}」建立可验证的概念理解，按最近发展区逐步推进。`).trim()
  const nextLessonSuggestion = '先完成第 1 课《基础概念与直觉》，通过随堂测验后再进入第 2 课《实战边界与常见误区》。'

  const starterTerms = [
    {
      id: `term-${slugifyWorkItemTitle(cleanTitle, 'core-concept')}-core`,
      term: `${cleanTitle}核心模型`,
      definition: `围绕「${cleanTitle}」建立的问题抽象与推理口径，用来在当前课题里统一解释核心变量与变化关系。`,
      avoid: ['黑盒步骤', '临时经验'],
      mastered: false,
      promoted: false,
      sourceLessonId: '0001-foundations',
    },
    {
      id: 'term-zpd-boundary',
      term: '最近发展区（Zone of Proximal Development）',
      definition: '学习者靠自身尚未独立掌握、但在针对性提示和交互示例辅助下刚好能够理解并完成的能力区间。',
      avoid: ['盲目跳级', '重复刷题'],
      mastered: true,
      promoted: false,
      sourceLessonId: '0001-foundations',
    },
  ]

  const missionMd = serializeMarkdownFrontmatter(
    {
      schema_version: LEARNING_TRACK_SCHEMA_VERSION,
      track_slug: slug,
      title: cleanTitle,
      source_node_id: sourceNodeId || null,
      next_lesson: nextLessonSuggestion,
      created_at: createdAt,
      updated_at: createdAt,
    },
    [
      `# 学习目标：${cleanTitle}`,
      '',
      '## Mission',
      '',
      cleanMission,
      '',
      '## 最近发展区下一课建议',
      '',
      nextLessonSuggestion,
      '',
      '## 边界约定',
      '',
      '- 当前学习工作区独立于项目工作项依赖图，不阻塞任何探索地图、规格或执行切片。',
      '- 本目录内的局部词表（`glossary.md`）默认与根目录 `GLOSSARY.md` 隔离，只有确认掌握并主动点击「升格入项目术语表」时才走领域建模检查。',
    ].join('\n'),
  )

  const resourcesMd = [
    `# 参考材料与来源上下文：${cleanTitle}`,
    '',
    `- 触发来源节点：${sourceNodeId ? `\`${sourceNodeId}\`` : '画布自由新建'}`,
    `- 创建时间：${createdAt}`,
    '',
    '## 来源摘录',
    '',
    sourceContext.trim() || '暂无附带节点摘录，可随时补充论文段落、方法说明或代码思路。',
    '',
    '## 本地离线速查与课节',
    '',
    '- `lessons/0001-foundations.html` — 第 1 课：基础概念与直觉',
    '- `lessons/0002-practice.html` — 第 2 课：实战边界与常见误区',
    '- `reference/cheat-sheet.html` — 离线速查卡片',
  ].join('\n') + '\n'

  const notesMd = [
    `# 学习笔记：${cleanTitle}`,
    '',
    '这里记录你在课节学习中的疑问、反例和阶段总结。提交随堂测验后，经你确认才把学习记录写入 `learning-records/`。',
  ].join('\n') + '\n'

  const glossaryMd = serializeLocalGlossaryMarkdown({
    trackSlug: slug,
    title: cleanTitle,
    terms: starterTerms,
  })

  const baselineRecordMd = serializeMarkdownFrontmatter(
    {
      record_id: '0001-baseline',
      track_slug: slug,
      lesson_id: 'baseline',
      recorded_at: createdAt,
    },
    [
      '# 0001 — 学习基线与起点',
      '',
      `- 目标主题：${cleanTitle}`,
      `- 学习目标：${cleanMission}`,
      `- 初始建议：${nextLessonSuggestion}`,
    ].join('\n'),
  )

  const themeCss = `/* Shared local learning track styles assembled offline by Phytory host */
.teach-shell {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.teach-banner {
  background: linear-gradient(135deg, #f5f3ff 0%, #ecfdf5 100%);
  border: 1px solid #ddd6fe;
  border-radius: 12px;
  padding: 14px 16px;
}
.teach-nav-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}
.teach-quiz-box {
  background: #ffffff;
  border: 1px solid #e7e5e4;
  border-radius: 10px;
  padding: 14px 16px;
}
.teach-quiz-option {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 6px 0;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid #e7e5e4;
  cursor: pointer;
}
.teach-quiz-option:hover {
  background: #fafaf9;
}
.teach-quiz-status {
  margin-top: 10px;
  font-size: 12.5px;
  color: #047857;
  font-weight: 600;
}
.teach-diagram {
  display: block;
  max-width: 100%;
  border: 1px solid #e7e5e4;
  border-radius: 8px;
  background: #ffffff;
  padding: 8px;
}
`

  const widgetsJs = `/* Shared local interactive lesson helper assembled offline by Phytory host */
(function () {
  window.phytoryTeachAssetReady = true;
  window.phytoryTeachWidgets = {
    bindLocalNav: function (trackSlug) {
      var buttons = document.querySelectorAll('[data-teach-nav]');
      for (var i = 0; i < buttons.length; i += 1) {
        buttons[i].addEventListener('click', function (ev) {
          var targetPath = ev.currentTarget.getAttribute('data-teach-nav') || '';
          if (window.phytorySandbox && typeof window.phytorySandbox.navigateLocal === 'function') {
            window.phytorySandbox.navigateLocal({ trackSlug: trackSlug, targetPath: targetPath });
          }
        });
      }
    },
    bindQuizForm: function (config) {
      var form = document.getElementById(config.formId);
      var statusEl = document.getElementById(config.statusId);
      if (!form) return;
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var score = 0;
        var total = config.questions.length;
        var masteredTerms = [];
        var missedTopics = [];
        for (var i = 0; i < config.questions.length; i += 1) {
          var q = config.questions[i];
          var checked = form.querySelector('input[name="' + q.name + '"]:checked');
          if (checked && checked.value === q.answer) {
            score += 1;
            if (q.term && masteredTerms.indexOf(q.term) === -1) masteredTerms.push(q.term);
          } else {
            if (q.topic && missedTopics.indexOf(q.topic) === -1) missedTopics.push(q.topic);
          }
        }
        if (statusEl) {
          statusEl.textContent = '已将随堂测验摘要（' + score + '/' + total + '）回传导师会话，待确认后再更新学习记录。';
        }
        if (window.phytorySandbox && typeof window.phytorySandbox.submitQuizSummary === 'function') {
          window.phytorySandbox.submitQuizSummary({
            trackSlug: config.trackSlug,
            lessonId: config.lessonId,
            score: score,
            total: total,
            masteredTerms: masteredTerms,
            missedTopics: missedTopics,
            completedAt: new Date().toISOString()
          });
        }
      });
    }
  };
})();
`

  const diagramSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 96" width="420" height="96">
  <rect x="4" y="8" width="120" height="76" rx="10" fill="#f5f3ff" stroke="#7c3aed" stroke-width="1.5"/>
  <text x="64" y="42" text-anchor="middle" font-size="13" fill="#1c1917" font-family="system-ui">已有直觉</text>
  <text x="64" y="62" text-anchor="middle" font-size="11" fill="#57534e" font-family="system-ui">当前可独立解释</text>
  <path d="M128 46 L152 46" stroke="#5b21b6" stroke-width="2" />
  <rect x="154" y="8" width="128" height="76" rx="10" fill="#ecfdf5" stroke="#047857" stroke-width="1.5"/>
  <text x="218" y="42" text-anchor="middle" font-size="13" fill="#065f46" font-family="system-ui">最近发展区</text>
  <text x="218" y="62" text-anchor="middle" font-size="11" fill="#047857" font-family="system-ui">本课交互与测验</text>
  <path d="M286 46 L310 46" stroke="#047857" stroke-width="2" />
  <rect x="312" y="8" width="104" height="76" rx="10" fill="#fffbeb" stroke="#b45309" stroke-width="1.5"/>
  <text x="364" y="42" text-anchor="middle" font-size="13" fill="#92400e" font-family="system-ui">显式升格</text>
  <text x="364" y="62" text-anchor="middle" font-size="11" fill="#92400e" font-family="system-ui">确认后再入词表</text>
</svg>
`

  const escapedTitle = escapeHtml(cleanTitle)
  const escapedMission = escapeHtml(cleanMission)
  const coreTermName = starterTerms[0].term

  const lesson1Html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>第 1 课：${escapedTitle} — 基础概念与直觉</title>
  <link rel="stylesheet" href="../assets/teach-theme.css" />
</head>
<body>
  <main class="teach-shell">
    <section class="teach-banner">
      <span class="sb-badge">第 1 课 · 离线交互课节</span>
      <h1>${escapedTitle}：基础概念与直觉</h1>
      <p>${escapedMission}</p>
      <div class="teach-nav-row">
        <button type="button" class="sb-btn" data-teach-nav="lessons/0002-practice.html" data-lesson-nav-next="">前往第 2 课：实战边界</button>
        <button type="button" class="sb-btn sb-btn--ghost" data-teach-nav="reference/cheat-sheet.html" data-lesson-nav-ref="">打开离线速查卡</button>
      </div>
    </section>

    <section class="sb-card">
      <h2>学习路径示意</h2>
      <img class="teach-diagram" src="../assets/zpd-diagram.svg" alt="最近发展区学习路径示意图" />
      <div class="mermaid">flowchart LR
A[遇到陌生概念] --> B[隔离学习工作区]
B --> C[交互课节与随堂测验]
C --> D[学懂后再显式升格词条]</div>
    </section>

    <section class="teach-quiz-box">
      <h2>随堂测验（回传导师会话，不静默写盘）</h2>
      <form id="teach-quiz-form">
        <p><strong>题 1：</strong>为什么状态化学习工作区默认维护局部词表，而不直接改写项目根目录 <code>GLOSSARY.md</code>？</p>
        <label class="teach-quiz-option">
          <input type="radio" name="q1" value="isolate" checked />
          <span>避免还在消化中的阶段性理解污染项目主术语表，确认掌握后再显式升格。</span>
        </label>
        <label class="teach-quiz-option">
          <input type="radio" name="q1" value="auto" />
          <span>因为项目根目录不允许人工维护任何术语文档。</span>
        </label>

        <p><strong>题 2：</strong>完成课内随堂测验后，学习记录和下一课建议应该怎样更新？</p>
        <label class="teach-quiz-option">
          <input type="radio" name="q2" value="confirm" checked />
          <span>把测验摘要回传给导师会话，结合掌握情况确认后再写入学习记录。</span>
        </label>
        <label class="teach-quiz-option">
          <input type="radio" name="q2" value="silent" />
          <span>由课节脚本静默改写磁盘文件，无需经过导师会话确认。</span>
        </label>

        <button type="submit" class="sb-btn" data-teach-quiz-submit="">提交随堂测验摘要</button>
        <div id="teach-quiz-status" class="teach-quiz-status" role="status"></div>
      </form>
    </section>
  </main>
  <script src="../assets/teach-widgets.js"></script>
  <script>
    (function () {
      var slug = ${JSON.stringify(slug)};
      if (window.phytoryTeachWidgets) {
        window.phytoryTeachWidgets.bindLocalNav(slug);
        window.phytoryTeachWidgets.bindQuizForm({
          formId: 'teach-quiz-form',
          statusId: 'teach-quiz-status',
          trackSlug: slug,
          lessonId: '0001-foundations',
          questions: [
            { name: 'q1', answer: 'isolate', term: ${JSON.stringify(coreTermName)}, topic: '局部词表隔离边界' },
            { name: 'q2', answer: 'confirm', term: '最近发展区（Zone of Proximal Development）', topic: '测验回传与学习记录更新' }
          ]
        });
      }
    })();
  </script>
</body>
</html>
`

  const lesson2Html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>第 2 课：${escapedTitle} — 实战边界与常见误区</title>
  <link rel="stylesheet" href="../assets/teach-theme.css" />
</head>
<body>
  <main class="teach-shell">
    <section class="teach-banner">
      <span class="sb-badge">第 2 课 · 实战与边界</span>
      <h1>${escapedTitle}：实战边界与常见误区</h1>
      <p>把刚学到的概念放回真实科研或工程问题里检查边界，区分哪些词值得升格进项目术语表。</p>
      <div class="teach-nav-row">
        <button type="button" class="sb-btn sb-btn--ghost" data-teach-nav="lessons/0001-foundations.html" data-lesson-nav-prev="">返回第 1 课</button>
        <button type="button" class="sb-btn" data-teach-nav="reference/cheat-sheet.html" data-lesson-nav-ref="">查看离线速查卡</button>
      </div>
    </section>

    <section class="sb-card">
      <h2>什么时候把局部词条升格入项目术语表？</h2>
      <p>只有满足两点才建议升格：第一，你已经能用自己的话讲清它的含义与禁用误称；第二，它会在项目后续规格、讨论或代码评审里反复出现，并且定义里不包含具体文件名或代码实现细节。</p>
    </section>
  </main>
  <script src="../assets/teach-widgets.js"></script>
  <script>
    if (window.phytoryTeachWidgets) {
      window.phytoryTeachWidgets.bindLocalNav(${JSON.stringify(slug)});
    }
  </script>
</body>
</html>
`

  const cheatSheetHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>离线速查卡：${escapedTitle}</title>
  <link rel="stylesheet" href="../assets/teach-theme.css" />
</head>
<body>
  <main class="teach-shell">
    <section class="teach-banner">
      <span class="sb-badge">速查页 · Reference</span>
      <h1>${escapedTitle} 离线速查卡</h1>
      <p>用于课节间快速回看核心概念与边界约定，全程零外网请求运行。</p>
      <div class="teach-nav-row">
        <button type="button" class="sb-btn" data-teach-nav="lessons/0001-foundations.html" data-ref-nav-lesson1="">回到第 1 课</button>
        <button type="button" class="sb-btn sb-btn--ghost" data-teach-nav="lessons/0002-practice.html" data-ref-nav-lesson2="">前往第 2 课</button>
      </div>
    </section>
    <section class="sb-card">
      <h2>核心速查要点</h2>
      <ul>
        <li>学习工作区目录：<code>${escapeHtml(paths.root)}/</code></li>
        <li>局部词表：<code>${escapeHtml(paths.glossary)}</code>（默认不改写根 <code>GLOSSARY.md</code>）</li>
        <li>画布连边角色：非阻塞溯源引用边（不参与前沿与依赖阻塞计算）</li>
      </ul>
    </section>
  </main>
  <script src="../assets/teach-widgets.js"></script>
  <script>
    if (window.phytoryTeachWidgets) {
      window.phytoryTeachWidgets.bindLocalNav(${JSON.stringify(slug)});
    }
  </script>
</body>
</html>
`

  return {
    slug,
    paths,
    title: cleanTitle,
    mission: cleanMission,
    nextLessonSuggestion,
    starterTerms,
    files: [
      { relativePath: paths.mission, content: missionMd },
      { relativePath: paths.resources, content: resourcesMd },
      { relativePath: paths.notes, content: notesMd },
      { relativePath: paths.glossary, content: glossaryMd },
      { relativePath: `${paths.learningRecordsDir}/0001-baseline.md`, content: baselineRecordMd },
      { relativePath: `${paths.lessonsDir}/0001-foundations.html`, content: lesson1Html },
      { relativePath: `${paths.lessonsDir}/0002-practice.html`, content: lesson2Html },
      { relativePath: `${paths.referenceDir}/cheat-sheet.html`, content: cheatSheetHtml },
      { relativePath: `${paths.assetsDir}/teach-theme.css`, content: themeCss },
      { relativePath: `${paths.assetsDir}/teach-widgets.js`, content: widgetsJs },
      { relativePath: `${paths.assetsDir}/zpd-diagram.svg`, content: diagramSvg },
    ],
  }
}
