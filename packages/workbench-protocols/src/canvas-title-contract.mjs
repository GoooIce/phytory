/**
 * Shared pure contract & validation kernel for ADR-0013 dual-layer semantic titling:
 * - Canvas Title (`画布标题`): pure text `对象｜目标` (zh) / `Subject | Goal` (en)
 * - Node Semantic Title (`节点语义标题`): pure text `短词：说明` (zh) / `ShortWord: Explanation` (en)
 *
 * Pure ESM module with zero runtime dependencies; consumed by workbench frontend,
 * host `workbench/dsh/` lightweight naming routes, and protocol tests.
 */

export const DEFAULT_CANVAS_TITLE = '未命名画布';

export const TITLE_SOURCES = Object.freeze(['fallback', 'auto', 'user']);

export const CANVAS_TITLE_LIMITS = Object.freeze({
  zhPreferredMin: 10,
  zhPreferredMax: 26,
  zhMax: 48,
  enMax: 48,
});

export const NODE_TITLE_LIMITS = Object.freeze({
  zhPrefixMin: 2,
  zhPrefixMax: 4,
  zhExplanationPreferredMin: 4,
  zhExplanationPreferredMax: 15,
  zhMax: 32,
  enMax: 60,
});

/** Dual scientific-research + software-engineering 20-word core root vocabulary (ADR-0013 §1). */
export const CORE_NODE_ROOT_GROUPS = Object.freeze({
  exploration: Object.freeze(['调研', '文献', '解读', '对标', '梳理']),
  analysis: Object.freeze(['分析', '实验', '验证', '对比', '排查']),
  design: Object.freeze(['设想', '方案', '设计', '决策', '边界']),
  execution: Object.freeze(['实现', '复核', '总结', '复盘', '交接']),
});

export const CORE_NODE_ROOTS_ZH = Object.freeze([
  ...CORE_NODE_ROOT_GROUPS.exploration,
  ...CORE_NODE_ROOT_GROUPS.analysis,
  ...CORE_NODE_ROOT_GROUPS.design,
  ...CORE_NODE_ROOT_GROUPS.execution,
]);

export const CORE_NODE_ROOTS_EN = Object.freeze([
  // Exploration
  'Survey', 'Literature', 'Reading', 'Benchmark', 'Mapping', 'Explore', 'Exploration', 'Discovery',
  // Analysis / Experiment
  'Analysis', 'Analyze', 'Experiment', 'Verify', 'Verification', 'Validation', 'Validate',
  'Compare', 'Comparison', 'Debug', 'Diagnose', 'Diagnosis', 'Audit', 'Profile', 'Profiling',
  // Design / Decision
  'Hypothesis', 'Proposal', 'Plan', 'Design', 'Decision', 'Boundary', 'Scope', 'Spec', 'Architecture', 'Tradeoff',
  // Execution / Closeout
  'Implement', 'Implementation', 'Build', 'Fix', 'Refactor', 'Test', 'Testing',
  'Review', 'Summary', 'Retro', 'Retrospective', 'Handoff', 'Migration', 'Release',
]);

export const BANNED_NODE_PREFIXES_ZH = Object.freeze([
  '提问',
  '回答',
  '讨论',
  '问题',
  '咨询',
  '对话',
]);

export const BANNED_NODE_PREFIXES_EN = Object.freeze([
  'question',
  'answer',
  'discussion',
  'discuss',
  'problem',
  'consult',
  'consultation',
  'conversation',
  'dialogue',
  'chat',
  'talk',
  'ask',
]);

const CORE_ROOT_SET_ZH = new Set(CORE_NODE_ROOTS_ZH);
const CORE_ROOT_SET_EN = new Set(CORE_NODE_ROOTS_EN.map(word => word.toLowerCase()));
const BANNED_PREFIX_SET_ZH = new Set(BANNED_NODE_PREFIXES_ZH);
const BANNED_PREFIX_SET_EN = new Set(BANNED_NODE_PREFIXES_EN);

const HAN_CHAR_RE = /\p{Script=Han}/u;
const PURE_HAN_RE = /^\p{Script=Han}+$/u;
const MULTILINE_RE = /[\r\n\u0085\u2028\u2029]/;
const CONTROL_OR_INVISIBLE_RE = /[\u0000-\u0009\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/;
const EMOJI_RE = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3|\uFE0F/u;
const MARKDOWN_SYNTAX_RE = /`|(?:^|\s)#{1,6}\s|(?:\*\*|__|~~)|!?\[[^\]]*\]\([^)]*\)|^>\s/;
const DOUBLE_OR_CURLY_QUOTE_RE = /["“”‘’]/;
const WRAPPING_QUOTE_PAIRS = [
  ['"', '"'],
  ["'", "'"],
  ['“', '”'],
  ['‘', '’'],
  ['「', '」'],
  ['『', '』'],
];
const STANDALONE_SINGLE_QUOTE_RE = /(?:^'|'$|(?<=[\s｜|：:])'|'(?=[\s｜|：:]))/;

// compliance-ignore: validation-pattern
const ABSOLUTE_PATH_RE = /(?:\/(?:Users|home|private|var|etc|tmp|opt|usr|root|Volumes)\/|(?:^|[\s：:｜|])~\/|(?<![A-Za-z0-9])[A-Za-z]:(?:\\|\/)|\\\\)/;
// compliance-ignore: validation-pattern
const STRIP_ABSOLUTE_PATH_RE = /(?:\/(?:Users|home|private|var|etc|tmp|opt|usr|root|Volumes)\/[^\s"'`),;<>|]*|(?:^|[\s：:｜|])~\/[^\s"'`),;<>|]*|(?<![A-Za-z0-9])[A-Za-z]:(?:\\|\/)[^\s"'`),;<>|]*|\\\\[^\s"'`),;<>|]*)/g;
const SECRET_PREFIX_RE = /(?<![A-Za-z0-9_-])(?:sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]*|gh[pousr]_[A-Za-z0-9_]*|github_pat_[A-Za-z0-9_]*|xox[baprs]-[A-Za-z0-9-]*|AIza[0-9A-Za-z_-]*|AKIA[0-9A-Z]{8,}|ASIA[0-9A-Z]{8,}|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{4,})/;
const STRIP_SECRET_RE = /(?<![A-Za-z0-9_-])(?:sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|xox[baprs]-[A-Za-z0-9-]+|AIza[0-9A-Za-z_-]+|AKIA[0-9A-Z]{8,}|ASIA[0-9A-Z]{8,}|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]*)?)/g;
const URL_RE = /\b(?:https?|ftp|wss?|file):\/\/|\bwww\.[a-z0-9-]+(?:\.[a-z]{2,})+/i;
const STRIP_URL_RE = /\b(?:https?|ftp|wss?|file):\/\/[^\s"'`),;<>|]+|\bwww\.[a-z0-9-]+(?:\.[a-z]{2,})+(?:\/[^\s"'`),;<>|]*)?/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

const STAGE_COMPLETION_TOKEN_RE = /(?:^|[\s｜|·\-(\[（【])(?:已完成|未完成|进行中|处理中|待处理|待办|已结束|已关闭|已取消|已归档|待验收|验收中|排查中|开发中|测试中|调研中|DONE|WIP|TODO|IN\s+PROGRESS|COMPLETED|FINISHED|CLOSED|PENDING)(?=$|[\s｜|·\-)\]）】])/i;
const STAGE_BRACKET_RE = /[(\[（【]\s*(?:阶段\s*[0-9一二三四五六七八九十]+|第[0-9一二三四五六七八九十]+阶段|步骤\s*\d+|Phase\s*\d+|Stage\s*\d+|Step\s*\d+|WIP|DONE|TODO)\s*[)\]）】]/i;
const STAGE_SIDE_EDGE_RE = /(?:^(?:阶段\s*[0-9一二三四五六七八九十]+|第[0-9一二三四五六七八九十]+阶段)|(?:阶段\s*[0-9一二三四五六七八九十]+|第[0-9一二三四五六七八九十]+阶段)$|^(?:Phase\s*\d+|Stage\s*\d+|Step\s*\d+)(?:\b|[\s:：·\-]|$)|(?:\b|[\s·\-])(?:Phase\s*\d+|Stage\s*\d+|Step\s*\d+)$)/i;

const LEADING_NUMERIC_PREFIX_RE = /^(?:\d{1,3}\s*[.、)\]-]|[(\[（【]\s*\d{1,3}\s*[)\]）】]|第\s*\d+\s*[步轮节章条]|#\d+\b|\d{2,}\s+|[A-Z]\d\s+)/;
const EXPLANATION_NUMERIC_PREFIX_RE = /^(?:\d{1,3}\s*[.、)]|[(\[（【]\s*\d{1,3}\s*[)\]）】])/;

const REPLAY_COPY_SUFFIX_RE = /(?:\s*[（(]\s*\d+\s*[)）]|\s+copy(?:\s+\d+)?|\s*副本(?:\s*\d+)?)+$/i;
const REPLAY_VERSION_SUFFIX_RE = /(?:[\s·]+)[Vv](\d+)$/;

const CONFIRMATION_SET = new Set([
  '好', '好的', '好呀', '好哒', '好吧', '行', '行的', '可以', '可以的', '没问题',
  '收到', '知道了', '明白', '明白了', '了解', '谢谢', '感谢', '多谢', '谢谢你', '多谢你',
  '继续', '继续吧', '请继续', '嗯', '嗯嗯', '哦', '哦哦', '是', '是的', '对', '对的',
  '同意', '确认', '批准', '开始', '开始吧', '没意见',
  'ok', 'okay', 'k', 'kk', 'yes', 'yep', 'yeah', 'yup', 'sure', 'got it', 'roger',
  'thanks', 'thank you', 'thx', 'ty', 'continue', 'go ahead', 'proceed',
  'looks good', 'lgtm', 'sounds good', 'agreed', 'confirmed', 'approved', 'fine', 'great', 'cool', 'nice',
]);

const GREETING_PREFIXES_ZH = [
  /^(?:你好|您好|嗨|哈喽|早安|早上好|下午好|晚上好|hello|hi|hey)(?:呀|啊|哦)?[\s,，!！。.~～:：-]*/i,
  /^(?:请问一下|请问|请教一下|想请教一下|我想问一下|想问一下|麻烦帮我|麻烦你帮我|请帮我|能不能帮我|可以帮我|帮我|帮忙|辛苦帮我|辛苦你帮我|劳驾|麻烦|请)(?:先|再|一起|快速|详细)?[\s,，:：]*/u,
];

const GREETING_PREFIXES_EN = [
  /^(?:hello|hi|hey(?:\s+there)?|good\s+(?:morning|afternoon|evening))[\s,!.:;-]*/i,
  /^(?:could\s+you\s+(?:please\s+)?(?:help\s+me\s+)?|can\s+you\s+(?:please\s+)?(?:help\s+me\s+)?|would\s+you\s+(?:please\s+)?|please\s+(?:help\s+me\s+)?|help\s+me\s+|i\s+want\s+to\s+ask\s+(?:about\s+)?|let(?:'s|\s+us)\s+)/i,
];

const FALLBACK_ROOT_RULES_ZH = [
  { root: '对比', re: /对比|比较|差异|对照|异同|优劣|\bvs\.?\b/i },
  { root: '排查', re: /排查|报错|异常|故障|失败|崩溃|死锁|泄漏|调试|\bbug\b|\berror\b|\bfail/i },
  { root: '文献', re: /文献|论文|期刊|引文|参考文献|\bdoi\b|\bpaper\b|\bcitation/i },
  { root: '对标', re: /对标|竞品|基准|\bbenchmark\b/i },
  { root: '调研', re: /调研|综述|现状|进展|摸底|\bsurvey\b/i },
  { root: '实验', re: /实验|样本|批次|测序|跑一下|运行脚本|对照实验|\bexperiment\b|\bassay\b/i },
  { root: '验证', re: /验证|检验|校验|核验|证明|测试|\bverify\b|\bvalidate\b/i },
  { root: '设计', re: /设计|架构|原型|布局|交互|接口|模型结构|\bdesign\b|\bschema\b/i },
  { root: '方案', re: /方案|计划|规划|提案|路线|\bproposal\b|\bplan\b/i },
  { root: '决策', re: /决策|选型|权衡|取舍|定夺|\bdecision\b|\btradeoff\b/i },
  { root: '边界', re: /边界|范围|约束|权限|隔离|护栏|\bscope\b|\bboundary\b/i },
  { root: '设想', re: /设想|假设|猜想|思路|构想|\bhypothesis\b/i },
  { root: '实现', re: /实现|编写|开发|改造|重构|写一个|脚本|代码|\bimplement\b|\bbuild\b/i },
  { root: '复核', re: /复核|审阅|审查|审计|核对|检查|\breview\b|\baudit\b/i },
  { root: '总结', re: /总结|汇总|概括|提炼|归档|\bsummar/i },
  { root: '复盘', re: /复盘|回顾|反思|经验|\bretro/i },
  { root: '交接', re: /交接|\bhandoff\b/i },
  { root: '解读', re: /解读|解释|读懂|阅读|原理|含义|\bexplain\b|\bread\b/i },
  { root: '分析', re: /分析|统计|回归|聚类|显著|相关性|指标|数据|\banaly/i },
];

const FALLBACK_ROOT_RULES_EN = [
  { root: 'Compare', re: /\b(?:compare|comparison|versus|vs\.?|diff|difference|contrast)\b/i },
  { root: 'Debug', re: /\b(?:debug|error|fail(?:ed|ure)?|crash|bug|leak|diagnos\w*|troubleshoot)\b/i },
  { root: 'Literature', re: /\b(?:literature|paper|papers|citation|doi|manuscript|journal)\b/i },
  { root: 'Benchmark', re: /\b(?:benchmark|baseline|competitor)\b/i },
  { root: 'Survey', re: /\b(?:survey|overview|landscape|state\s+of\s+the\s+art)\b/i },
  { root: 'Experiment', re: /\b(?:experiment|assay|cohort|batch|sample|run|trial)\b/i },
  { root: 'Verify', re: /\b(?:verify|verification|validate|validation|check|assert|test)\b/i },
  { root: 'Design', re: /\b(?:design|architecture|schema|layout|interface|prototype)\b/i },
  { root: 'Proposal', re: /\b(?:proposal|plan|roadmap|strategy)\b/i },
  { root: 'Decision', re: /\b(?:decision|decide|tradeoff|choose|selection)\b/i },
  { root: 'Boundary', re: /\b(?:boundary|scope|constraint|guardrail|isolation)\b/i },
  { root: 'Hypothesis', re: /\b(?:hypothesis|hypothesize|assumption|idea)\b/i },
  { root: 'Implement', re: /\b(?:implement|build|write|code|script|refactor|fix)\b/i },
  { root: 'Review', re: /\b(?:review|audit|inspect|critique)\b/i },
  { root: 'Summary', re: /\b(?:summary|summarize|recap|digest)\b/i },
  { root: 'Retro', re: /\b(?:retro|retrospective|postmortem)\b/i },
  { root: 'Handoff', re: /\b(?:handoff|handover)\b/i },
  { root: 'Reading', re: /\b(?:explain|interpret|read|understand|walkthrough)\b/i },
  { root: 'Analysis', re: /\b(?:analy[sz]\w*|statistic\w*|regression|cluster|metric|data)\b/i },
];

/** Count Unicode code points (handles surrogate pairs accurately). */
export function codePointLength(value) {
  if (typeof value !== 'string' || value.length === 0) return 0;
  return Array.from(value).length;
}

/** Slice a string by Unicode code points without splitting surrogate pairs. */
export function sliceCodePoints(value, maxLength) {
  if (typeof value !== 'string' || maxLength <= 0) return '';
  return Array.from(value).slice(0, maxLength).join('');
}

export function isValidTitleSource(value) {
  return value === 'fallback' || value === 'auto' || value === 'user';
}

function hasWrappingQuotes(value) {
  if (value.length < 2) return false;
  return WRAPPING_QUOTE_PAIRS.some(([open, close]) => value.startsWith(open) && value.endsWith(close));
}

function hasStageOrCompletionMarker(title, sides = []) {
  if (STAGE_COMPLETION_TOKEN_RE.test(title) || STAGE_BRACKET_RE.test(title)) {
    return true;
  }
  for (const side of sides) {
    const trimmed = side.trim();
    if (trimmed && STAGE_SIDE_EDGE_RE.test(trimmed)) return true;
  }
  return false;
}

/**
 * Shared safety & privacy hard checks applied to every Canvas Title and Node Semantic Title:
 * single-line, zero C0/C1/directional invisible control chars, no emoji, no Markdown,
 * no wrapping/double quotes, no absolute paths, no secret prefixes, no URLs, no emails.
 */
export function validateTitleSafety(title) {
  const reasons = [];
  if (typeof title !== 'string') {
    return { ok: false, reasons: ['not_a_string'] };
  }
  if (title.length === 0 || title.trim().length === 0) {
    return { ok: false, reasons: ['empty'] };
  }
  if (MULTILINE_RE.test(title)) {
    reasons.push('multiline');
  }
  if (title !== title.trim()) {
    reasons.push('leading_or_trailing_whitespace');
  }
  if (CONTROL_OR_INVISIBLE_RE.test(title)) {
    reasons.push('control_or_invisible_char');
  }
  if (EMOJI_RE.test(title)) {
    reasons.push('contains_emoji');
  }
  if (MARKDOWN_SYNTAX_RE.test(title)) {
    reasons.push('markdown_syntax');
  }
  if (hasWrappingQuotes(title) || DOUBLE_OR_CURLY_QUOTE_RE.test(title) || STANDALONE_SINGLE_QUOTE_RE.test(title)) {
    reasons.push('contains_quotes');
  }
  if (ABSOLUTE_PATH_RE.test(title)) {
    reasons.push('absolute_path');
  }
  if (SECRET_PREFIX_RE.test(title)) {
    reasons.push('secret_prefix');
  }
  if (URL_RE.test(title)) {
    reasons.push('contains_url');
  }
  if (EMAIL_RE.test(title)) {
    reasons.push('contains_email');
  }
  return { ok: reasons.length === 0, reasons };
}

function inferTitleLanguageFromText(title, explicitLanguage, zhSep) {
  if (explicitLanguage === 'zh' || explicitLanguage === 'en') {
    return explicitLanguage;
  }
  if (HAN_CHAR_RE.test(title)) return 'zh';
  if (title.includes(zhSep)) return 'zh';
  return 'en';
}

/**
 * Validate a Canvas Title (`画布标题`):
 * - zh: pure text `对象｜目标` (single fullwidth `｜`, no adjacent spaces, preferred 10–26, hard max 48)
 * - en: pure text `Subject | Goal` (single ` | `, hard max 48)
 * - No emoji, no stage/completion markers, passes all safety & privacy hard checks.
 */
export function validateCanvasTitle(title, options = {}) {
  const safety = validateTitleSafety(title);
  const reasons = [...safety.reasons];
  if (typeof title !== 'string' || title.trim().length === 0) {
    return {
      ok: false,
      language: options.language === 'en' ? 'en' : 'zh',
      reasons,
      length: 0,
      inPreferredLength: false,
      subject: '',
      goal: '',
    };
  }

  const language = inferTitleLanguageFromText(title, options.language, '｜');
  const length = codePointLength(title);
  let subject = '';
  let goal = '';

  if (language === 'zh') {
    if (title.includes('|')) {
      reasons.push('wrong_separator');
    }
    const parts = title.split('｜');
    if (parts.length === 1) {
      if (!title.includes('|')) reasons.push('missing_separator');
    } else if (parts.length > 2) {
      reasons.push('multiple_separators');
    } else {
      subject = parts[0];
      goal = parts[1];
      if (subject.trim() === '') reasons.push('empty_subject');
      if (goal.trim() === '') reasons.push('empty_goal');
      if ((subject.length > 0 && /\s$/.test(subject)) || (goal.length > 0 && /^\s/.test(goal))) {
        reasons.push('separator_spacing');
      }
    }
    if (length > CANVAS_TITLE_LIMITS.zhMax) {
      reasons.push('exceeds_max_length');
    }
  } else {
    if (title.includes('｜')) {
      reasons.push('wrong_separator');
    }
    const rawBarCount = title.split('|').length - 1;
    if (rawBarCount === 0) {
      if (!title.includes('｜')) reasons.push('missing_separator');
    } else if (rawBarCount > 1) {
      reasons.push('multiple_separators');
    } else {
      const idx = title.indexOf('|');
      const hasSingleSpaceBefore = idx > 0 && title[idx - 1] === ' ' && (idx < 2 || title[idx - 2] !== ' ');
      const hasSingleSpaceAfter = idx + 1 < title.length && title[idx + 1] === ' ' && (idx + 2 >= title.length || title[idx + 2] !== ' ');
      if (!hasSingleSpaceBefore || !hasSingleSpaceAfter) {
        reasons.push('separator_spacing');
      }
      subject = title.slice(0, idx).trim();
      goal = title.slice(idx + 1).trim();
      if (subject === '') reasons.push('empty_subject');
      if (goal === '') reasons.push('empty_goal');
    }
    if (length > CANVAS_TITLE_LIMITS.enMax) {
      reasons.push('exceeds_max_length');
    }
  }

  if (hasStageOrCompletionMarker(title, [subject, goal])) {
    reasons.push('stage_or_completion_marker');
  }

  const dedupedReasons = [...new Set(reasons)];
  const inPreferredLength = language === 'zh'
    ? length >= CANVAS_TITLE_LIMITS.zhPreferredMin && length <= CANVAS_TITLE_LIMITS.zhPreferredMax
    : length >= 6 && length <= CANVAS_TITLE_LIMITS.enMax;

  return {
    ok: dedupedReasons.length === 0,
    language,
    reasons: dedupedReasons,
    length,
    inPreferredLength,
    subject: subject.trim(),
    goal: goal.trim(),
  };
}

function isTechnicalProperNounToken(token) {
  if (!token || token.length < 2) return false;
  // All-caps acronym (API, MCP, GWAS, CRISPR, LLM, SQL)
  if (/^[A-Z][A-Z0-9_-]{1,}$/.test(token)) return true;
  // Mixed-case / CamelCase (PyTorch, FastAPI, SQLite, PostgreSQL, TypeScript, OAuth, DeepSeek)
  if (/[a-z][A-Z]/.test(token) || /[A-Z]{2,}[a-z]/.test(token)) return true;
  // Alphanumeric / technical identifier with digit, hyphen, dot, or plus (RNA-seq, ADR-0013, DESeq2, Node.js, C++, vLLM)
  if (/^[A-Za-z][A-Za-z0-9.+_-]*(?:[0-9.+-]|-[A-Za-z])[A-Za-z0-9.+_-]*$/.test(token)) return true;
  return false;
}

/**
 * Validate the `短词` / `ShortWord` prefix of a Node Semantic Title.
 * Supports the 20-word core vocabulary, 3–4 char Chinese modifier extensions,
 * 2-word English modifier extensions, and technical/explicit proper-noun exemptions.
 */
export function validateNodeTitlePrefix(prefix, options = {}) {
  if (typeof prefix !== 'string' || prefix.trim() === '') {
    return { ok: false, category: null, reason: 'empty_prefix' };
  }
  const trimmed = prefix.trim();
  const language = options.language === 'en' ? 'en' : 'zh';
  const len = codePointLength(trimmed);

  if (/^\d+$/.test(trimmed) || LEADING_NUMERIC_PREFIX_RE.test(trimmed)) {
    return { ok: false, category: null, reason: 'numeric_prefix' };
  }
  if (len < 2) {
    return { ok: false, category: null, reason: 'prefix_too_short' };
  }

  const properNouns = Array.isArray(options.properNouns)
    ? new Set(options.properNouns.filter(item => typeof item === 'string' && item.trim() !== '').map(item => item.trim().toLowerCase()))
    : null;
  if (properNouns && properNouns.has(trimmed.toLowerCase())) {
    return { ok: true, category: 'proper-noun', reason: null };
  }

  if (language === 'zh') {
    if (BANNED_PREFIX_SET_ZH.has(trimmed) || BANNED_PREFIX_SET_EN.has(trimmed.toLowerCase())) {
      return { ok: false, category: null, reason: 'banned_prefix' };
    }
    if (CORE_ROOT_SET_ZH.has(trimmed)) {
      return { ok: true, category: 'core', reason: null };
    }
    if (PURE_HAN_RE.test(trimmed)) {
      if (len > NODE_TITLE_LIMITS.zhPrefixMax) {
        return { ok: false, category: null, reason: 'prefix_too_long' };
      }
      for (const banned of BANNED_NODE_PREFIXES_ZH) {
        if (trimmed.endsWith(banned)) {
          return { ok: false, category: null, reason: 'banned_prefix' };
        }
      }
      if (len >= 3 && len <= NODE_TITLE_LIMITS.zhPrefixMax) {
        for (const root of CORE_NODE_ROOTS_ZH) {
          if (trimmed.startsWith(root) || trimmed.endsWith(root)) {
            return { ok: true, category: 'extended', reason: null };
          }
        }
      }
      return { ok: false, category: null, reason: 'unknown_prefix' };
    }

    // Proper-noun / technical identifier exemption in Chinese titles (e.g. CRISPR, RNA-seq, MCP路由, ADR-0013)
    if (len > 16) {
      return { ok: false, category: null, reason: 'prefix_too_long' };
    }
    if (/[A-Za-z]/.test(trimmed)) {
      const latinTokens = trimmed.match(/[A-Za-z]+/g) ?? [];
      if (latinTokens.length === 1 && latinTokens[0] === trimmed && BANNED_PREFIX_SET_EN.has(trimmed.toLowerCase())) {
        return { ok: false, category: null, reason: 'banned_prefix' };
      }
      for (const banned of BANNED_NODE_PREFIXES_ZH) {
        if (trimmed.endsWith(banned)) {
          return { ok: false, category: null, reason: 'banned_prefix' };
        }
      }
      return { ok: true, category: 'proper-noun', reason: null };
    }
    return { ok: false, category: null, reason: 'unknown_prefix' };
  }

  // English prefix validation
  const lower = trimmed.toLowerCase();
  if (BANNED_PREFIX_SET_EN.has(lower)) {
    return { ok: false, category: null, reason: 'banned_prefix' };
  }
  if (len > 24) {
    return { ok: false, category: null, reason: 'prefix_too_long' };
  }
  if (CORE_ROOT_SET_EN.has(lower)) {
    return { ok: true, category: 'core', reason: null };
  }

  const words = trimmed.split(/\s+/);
  if (words.some(word => BANNED_PREFIX_SET_EN.has(word.toLowerCase()))) {
    return { ok: false, category: null, reason: 'banned_prefix' };
  }
  if (words.length === 2) {
    const first = words[0].toLowerCase();
    const second = words[1].toLowerCase();
    if (CORE_ROOT_SET_EN.has(first) || CORE_ROOT_SET_EN.has(second)) {
      return { ok: true, category: 'extended', reason: null };
    }
  }
  if (words.length <= 2 && words.some(word => isTechnicalProperNounToken(word))) {
    return { ok: true, category: 'proper-noun', reason: null };
  }
  return { ok: false, category: null, reason: 'unknown_prefix' };
}

/**
 * Validate a Node Semantic Title (`节点语义标题`):
 * - zh: pure text `短词：说明` (single fullwidth `：`, explanation 4–15 preferred, total hard max 32)
 * - en: pure text `ShortWord: Explanation` (single `: `, total hard max 60)
 * - Rejects `NN.` numeric prefix, 1-char / banned generic prefixes, emoji, and unsafe/private content.
 */
export function validateNodeTitle(title, options = {}) {
  const safety = validateTitleSafety(title);
  const reasons = [...safety.reasons];
  if (typeof title !== 'string' || title.trim().length === 0) {
    return {
      ok: false,
      language: options.language === 'en' ? 'en' : 'zh',
      reasons,
      length: 0,
      explanationLength: 0,
      inPreferredExplanationLength: false,
      prefix: '',
      prefixCategory: null,
      explanation: '',
    };
  }

  const language = inferTitleLanguageFromText(title, options.language, '：');
  const length = codePointLength(title);
  let prefix = '';
  let explanation = '';

  if (LEADING_NUMERIC_PREFIX_RE.test(title.trim())) {
    reasons.push('numeric_prefix');
  }

  if (language === 'zh') {
    const parts = title.split('：');
    if (parts.length === 1) {
      reasons.push(title.includes(':') ? 'wrong_separator' : 'missing_separator');
    } else if (parts.length > 2) {
      reasons.push('multiple_separators');
    } else {
      prefix = parts[0];
      explanation = parts[1];
      if (prefix.includes(':')) {
        reasons.push('wrong_separator');
      }
      if (explanation.includes(': ')) {
        reasons.push('multiple_separators');
      }
      if (prefix.trim() === '') reasons.push('empty_prefix');
      if (explanation.trim() === '') reasons.push('empty_explanation');
      if ((prefix.length > 0 && /\s$/.test(prefix)) || (explanation.length > 0 && /^\s/.test(explanation))) {
        reasons.push('separator_spacing');
      }
    }
    if (length > NODE_TITLE_LIMITS.zhMax) {
      reasons.push('exceeds_max_length');
    }
  } else {
    if (title.includes('：')) {
      reasons.push('wrong_separator');
    }
    const colonIndex = title.indexOf(':');
    if (colonIndex === -1) {
      if (!title.includes('：')) reasons.push('missing_separator');
    } else {
      const hasSpaceAfter = colonIndex + 1 < title.length && title[colonIndex + 1] === ' ' && title[colonIndex + 2] !== ' ';
      const hasSpaceBefore = colonIndex > 0 && title[colonIndex - 1] === ' ';
      if (!hasSpaceAfter || hasSpaceBefore) {
        reasons.push('separator_spacing');
      }
      prefix = title.slice(0, colonIndex);
      explanation = title.slice(colonIndex + (title[colonIndex + 1] === ' ' ? 2 : 1));
      if (explanation.includes(': ')) {
        reasons.push('multiple_separators');
      }
      if (prefix.trim() === '') reasons.push('empty_prefix');
      if (explanation.trim() === '') reasons.push('empty_explanation');
    }
    if (length > NODE_TITLE_LIMITS.enMax) {
      reasons.push('exceeds_max_length');
    }
  }

  let prefixCategory = null;
  if (prefix.trim() !== '') {
    const prefixCheck = validateNodeTitlePrefix(prefix.trim(), {
      language,
      properNouns: options.properNouns,
    });
    if (prefixCheck.ok) {
      prefixCategory = prefixCheck.category;
    } else if (prefixCheck.reason) {
      reasons.push(prefixCheck.reason);
    }
  }

  const trimmedExplanation = explanation.trim();
  const explanationLength = codePointLength(trimmedExplanation);
  if (trimmedExplanation !== '') {
    if (EXPLANATION_NUMERIC_PREFIX_RE.test(trimmedExplanation)) {
      reasons.push('numeric_prefix');
    }
    if (explanationLength < 2) {
      reasons.push('explanation_too_short');
    }
  }

  const dedupedReasons = [...new Set(reasons)];
  const inPreferredExplanationLength = language === 'zh'
    ? explanationLength >= NODE_TITLE_LIMITS.zhExplanationPreferredMin
      && explanationLength <= NODE_TITLE_LIMITS.zhExplanationPreferredMax
    : explanationLength >= 4 && length <= NODE_TITLE_LIMITS.enMax;

  return {
    ok: dedupedReasons.length === 0,
    language,
    reasons: dedupedReasons,
    length,
    explanationLength,
    inPreferredExplanationLength,
    prefix: prefix.trim(),
    prefixCategory,
    explanation: trimmedExplanation,
  };
}

/**
 * Parse replay stem and numeric version suffix (`V2`, `V3`, ...) while stripping `(1)` / copy suffixes.
 */
export function parseReplayTitleVersion(title) {
  const cleaned = typeof title === 'string' ? title.trim().replace(REPLAY_COPY_SUFFIX_RE, '').trim() : '';
  const match = REPLAY_VERSION_SUFFIX_RE.exec(cleaned);
  if (!match) {
    return { stem: cleaned, version: 1 };
  }
  const parsed = Number.parseInt(match[1], 10);
  const version = Number.isInteger(parsed) && parsed >= 2 ? parsed : 1;
  const stem = cleaned.slice(0, match.index).trim();
  return { stem, version };
}

/**
 * Compute the next continuous replay version suffix (`V2`, `V3`, ...) for a Comparative Replay (`replayOf`),
 * never producing `(1)` copy suffixes.
 */
export function nextReplayVersionSuffix(baseTitle, existingSiblingTitles = []) {
  const baseParsed = parseReplayTitleVersion(baseTitle);
  const canonicalStem = baseParsed.stem.toLowerCase();
  let maxVersion = baseParsed.version;

  if (Array.isArray(existingSiblingTitles)) {
    for (const candidate of existingSiblingTitles) {
      if (typeof candidate !== 'string' || candidate.trim() === '') continue;
      const parsed = parseReplayTitleVersion(candidate);
      if (canonicalStem === '' || parsed.stem.toLowerCase() === canonicalStem) {
        if (parsed.version > maxVersion) {
          maxVersion = parsed.version;
        }
      }
    }
  }
  return `V${maxVersion + 1}`;
}

/**
 * Format a Comparative Replay (`replayOf`) title:
 * - Strips any `(1)` / `（1）` / copy suffixes.
 * - Prefers incorporating an explicit `premiseDiff` when provided and unique within length limits.
 * - Otherwise appends continuous `V2` / `V3` version suffix bounded to language max length.
 */
export function formatReplayTitle(baseTitle, options = {}) {
  const rawBase = typeof baseTitle === 'string' ? baseTitle.trim() : '';
  const language = inferTitleLanguageFromText(rawBase, options.language, '：');
  const maxLength = typeof options.maxLength === 'number' && options.maxLength > 4
    ? options.maxLength
    : (language === 'zh' ? NODE_TITLE_LIMITS.zhMax : NODE_TITLE_LIMITS.enMax);
  const existingTitles = Array.isArray(options.existingTitles)
    ? options.existingTitles.filter(item => typeof item === 'string' && item.trim() !== '')
    : [];
  const existingLower = new Set(existingTitles.map(item => item.trim().toLowerCase()));

  const { stem } = parseReplayTitleVersion(rawBase);
  const safeStem = stem || (language === 'zh' ? '验证：对照重跑' : 'Verify: Replay run');

  const rawDiff = typeof options.premiseDiff === 'string'
    ? sanitizeFallbackText(options.premiseDiff)
    : '';
  if (rawDiff) {
    const withDiff = language === 'zh'
      ? `${safeStem}（${rawDiff}）`
      : `${safeStem} (${rawDiff})`;
    if (codePointLength(withDiff) <= maxLength && !existingLower.has(withDiff.toLowerCase())) {
      return withDiff;
    }
  }

  const suffix = nextReplayVersionSuffix(rawBase, existingTitles);
  const suffixWithSpace = ` ${suffix}`;
  const budget = Math.max(2, maxLength - codePointLength(suffixWithSpace));
  const boundedStem = codePointLength(safeStem) > budget
    ? sliceCodePoints(safeStem, budget).trimEnd()
    : safeStem;
  return `${boundedStem}${suffixWithSpace}`;
}

/**
 * Confirmation-only short-turn filter (ADR-0013 §5):
 * Matches trivial acknowledgements (`好`, `好的`, `可以`, `收到`, `谢谢`, `继续`, `嗯`, `行`,
 * `ok`, `okay`, `thanks`, `thank you`, `continue`, etc.) ignoring whitespace & trailing punctuation.
 */
export function isConfirmationOnlyTurn(input) {
  if (typeof input !== 'string') return false;
  const trimmed = input.trim();
  if (!trimmed) return true;
  if (codePointLength(trimmed) > 32) return false;

  const normalized = trimmed
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[.!?,。！？，、~～…;；]+$/g, '')
    .trim();
  if (!normalized) return true;
  if (CONFIRMATION_SET.has(normalized)) return true;

  // Compound short acknowledgements like "好的，继续" or "ok, thanks"
  const parts = normalized
    .split(/[\s,，、!！。.~～;；]+/)
    .map(part => part.trim())
    .filter(Boolean);
  if (parts.length >= 2 && parts.length <= 3 && codePointLength(normalized) <= 20) {
    return parts.every(part => CONFIRMATION_SET.has(part));
  }
  return false;
}

function stripNonProseForLanguageDetection(text) {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/@"[^"\n]+"/g, ' ')
    .replace(/@[^\s@「」"'\n,，、。；;：:！？!?（）()[\]【】《》<>]+/g, ' ')
    .replace(URL_RE, ' ')
    .replace(EMAIL_RE, ' ')
    .replace(ABSOLUTE_PATH_RE, ' ');
}

function classifySingleInputLanguage(text) {
  const cleaned = stripNonProseForLanguageDetection(text);
  const hanMatches = cleaned.match(/\p{Script=Han}/gu) ?? [];
  // Filter out pure uppercase acronyms and technical identifiers (RNA-seq, API, ADR-0013, snake_case)
  const latinWords = (cleaned.match(/\b[A-Za-z]{2,}\b/g) ?? []).filter(word => (
    !/^[A-Z]{2,}$/.test(word) && !/[a-z][A-Z]/.test(word)
  ));
  if (hanMatches.length >= 2) return 'zh';
  if (hanMatches.length === 1 && latinWords.length <= 2) return 'zh';
  if (hanMatches.length === 0 && latinWords.length >= 2) return 'en';
  return null;
}

/**
 * Detect preferred title language (`'zh' | 'en'`) with anti-thrashing stability (ADR-0013 §1):
 * A single foreign-language turn or code/proper-noun snippet does not flip `previousLanguage`.
 */
export function detectTitleLanguage(inputs, options = {}) {
  const previousLanguage = options.previousLanguage === 'zh' || options.previousLanguage === 'en'
    ? options.previousLanguage
    : undefined;
  const fallback = options.fallback === 'en' ? 'en' : 'zh';
  const list = Array.isArray(inputs)
    ? inputs.filter(item => typeof item === 'string' && item.trim() !== '' && !isConfirmationOnlyTurn(item))
    : (typeof inputs === 'string' && inputs.trim() !== '' ? [inputs] : []);

  if (list.length === 0) {
    return previousLanguage ?? fallback;
  }

  const votes = list
    .map(classifySingleInputLanguage)
    .filter(vote => vote === 'zh' || vote === 'en');

  if (votes.length === 0) {
    return previousLanguage ?? fallback;
  }

  const zhVotes = votes.filter(vote => vote === 'zh').length;
  const enVotes = votes.length - zhVotes;

  if (!previousLanguage) {
    return enVotes > zhVotes ? 'en' : 'zh';
  }

  const opposite = previousLanguage === 'zh' ? 'en' : 'zh';
  const oppositeVotes = opposite === 'en' ? enVotes : zhVotes;

  // Require sustained majority (>= 2 substantive turns and >= 65% ratio) to switch away from previousLanguage
  if (votes.length === 1) {
    if (options.allowSingleTurnSwitch === true && oppositeVotes === 1) {
      return opposite;
    }
    return previousLanguage;
  }

  if (oppositeVotes >= 2 && oppositeVotes / votes.length >= 0.65) {
    return opposite;
  }
  return previousLanguage;
}

/**
 * Deduplicate redundant workspace or canvas prefixes from a candidate title segment,
 * preserving the original text if stripping would leave fewer than 2 visible characters.
 */
export function deduplicateTitlePrefix(text, redundantPrefixes = []) {
  if (typeof text !== 'string') return '';
  let current = text.trim();
  if (!current || !Array.isArray(redundantPrefixes) || redundantPrefixes.length === 0) {
    return current;
  }

  const candidates = [...new Set(
    redundantPrefixes
      .filter(item => typeof item === 'string' && item.trim() !== '')
      .map(item => item.trim()),
  )].sort((a, b) => codePointLength(b) - codePointLength(a));

  for (const prefix of candidates) {
    if (codePointLength(prefix) < 2) continue;
    const lowerCurrent = current.toLowerCase();
    const lowerPrefix = prefix.toLowerCase();
    if (!lowerCurrent.startsWith(lowerPrefix)) continue;
    const remainder = current
      .slice(prefix.length)
      .replace(/^[\s\-_·/:：｜|]+/, '')
      .trim();
    if (codePointLength(remainder) >= 2) {
      current = remainder;
      break;
    }
  }
  return current;
}

function extractFirstMentionBasename(raw) {
  if (typeof raw !== 'string') return '';
  const quoted = /(?<![A-Za-z0-9._%+-])@"([^"\n]+)"/.exec(raw);
  const bare = /(?<![A-Za-z0-9._%+-])@([^\s@「」"'\n,，、。；;：:！？!?（）()[\]【】《》<>]+)/.exec(raw);
  const path = (quoted?.[1] ?? bare?.[1] ?? '').trim().replace(/\/+$/, '');
  if (!path) return '';
  const base = path.split(/[\\/]/).pop() ?? '';
  return base.replace(/[`"'“”‘’]/g, '').trim();
}

function stripLeadingGreetings(text) {
  let cleaned = text.trim();
  for (let pass = 0; pass < 3; pass += 1) {
    const before = cleaned;
    for (const re of GREETING_PREFIXES_ZH) {
      cleaned = cleaned.replace(re, '').trim();
    }
    for (const re of GREETING_PREFIXES_EN) {
      cleaned = cleaned.replace(re, '').trim();
    }
    if (cleaned === before) break;
  }
  return cleaned;
}

function sanitizeFallbackLine(rawLine) {
  let line = rawLine
    // Replace Markdown images & links with link text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    // Strip URLs, emails, absolute paths, secret tokens (full spans)
    .replace(STRIP_URL_RE, ' ')
    .replace(new RegExp(EMAIL_RE.source, 'g'), ' ')
    .replace(STRIP_ABSOLUTE_PATH_RE, ' ')
    .replace(STRIP_SECRET_RE, ' ')
    // Strip @path / @"path" / @「mention」 noise
    .replace(/(?<![A-Za-z0-9._%+-])@"[^"\n]+"/g, ' ')
    .replace(/@「([^」]+)」/g, '$1')
    .replace(/(?<![A-Za-z0-9._%+-])@[^\s@「」"'\n,，、。；;：:！？!?（）()[\]【】《》<>]+/g, ' ')
    // Strip Markdown line prefixes & inline formatting
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]*|[-*+][ \t]+|\d{1,3}[.)、][ \t]+)/, '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/`+/g, '')
    .replace(/\*\*|__|~~/g, '')
    // Strip control chars, invisible chars, emoji, quotes
    .replace(new RegExp(CONTROL_OR_INVISIBLE_RE.source, 'g'), ' ')
    .replace(new RegExp(EMOJI_RE.source, 'gu'), '')
    .replace(/["“”‘’「」『』]/g, '')
    .replace(new RegExp(STANDALONE_SINGLE_QUOTE_RE.source, 'g'), '')
    .replace(/\s+/g, ' ')
    .trim();

  line = stripLeadingGreetings(line)
    .replace(LEADING_NUMERIC_PREFIX_RE, '')
    .replace(/^[,，。、;；:：｜|!！?？·\-—]+/, '')
    .replace(/[。!！?？;；,，、:：｜|]+$/, '')
    .trim();

  return line;
}

function sanitizeFallbackText(raw) {
  if (typeof raw !== 'string') return '';
  // Strip fenced code blocks first across lines
  const withoutCodeBlocks = raw
    .replace(/```[\s\S]*?```/g, '\n')
    .replace(/~~~[\s\S]*?~~~/g, '\n');

  const cleanedLines = withoutCodeBlocks
    .split(/[\r\n\u0085\u2028\u2029]+/)
    .map(sanitizeFallbackLine)
    .filter(line => line !== '' && !isConfirmationOnlyTurn(line));

  if (cleanedLines.length === 0) return '';
  // Prefer the first substantive line (e.g. Markdown heading or first prompt sentence)
  // so subsequent multi-line prose never leaks noise into the 1-line fallback anchor.
  const firstSubstantive = cleanedLines.find(line => codePointLength(line) >= 4);
  if (firstSubstantive) return firstSubstantive;
  return cleanedLines.join(' ').trim();
}

function chooseFallbackNodeRoot(cleaned, language) {
  const rules = language === 'en' ? FALLBACK_ROOT_RULES_EN : FALLBACK_ROOT_RULES_ZH;
  for (const rule of rules) {
    if (rule.re.test(cleaned)) return rule.root;
  }
  return language === 'en' ? 'Mapping' : '梳理';
}

function cleanExplanationClause(text, language) {
  let clause = text
    .replace(/[：:｜|]+/g, ' ')
    .replace(/^\s*(?:一下|下|这个|这份|这些|关于|对|把|将|the|this|these|about|of)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (language === 'zh') {
    // Prefer first sentence/clause before full-stop or question mark when long
    const firstSentence = clause.split(/[。！？?!；;]/)[0]?.trim() ?? clause;
    if (codePointLength(firstSentence) >= 4) {
      clause = firstSentence;
    }
  } else {
    const firstSentence = clause.split(/[.!?;]/)[0]?.trim() ?? clause;
    if (codePointLength(firstSentence) >= 6) {
      clause = firstSentence;
    }
  }
  clause = clause
    .replace(EXPLANATION_NUMERIC_PREFIX_RE, '')
    .replace(/[，,、.。!！?？;；:：｜|\-—]+$/, '')
    .trim();
  return clause;
}

/**
 * Zero-latency deterministic fallback Node Semantic Title (`短词：说明`) generator:
 * strips Markdown, `@path` noise, sensitive tokens/paths/URLs, and greeting prefixes
 * into a single-line title guaranteed to pass `validateNodeTitle`.
 */
export function buildFallbackNodeTitle(rawQuestion, options = {}) {
  const sourceText = typeof rawQuestion === 'string' ? rawQuestion : '';
  const cleaned = sanitizeFallbackText(sourceText);
  const language = options.language === 'zh' || options.language === 'en'
    ? options.language
    : detectTitleLanguage(cleaned || sourceText, { fallback: 'zh' });

  const root = chooseFallbackNodeRoot(cleaned || sourceText, language);
  let body = cleanExplanationClause(cleaned, language);

  if (options.redundantPrefixes) {
    body = deduplicateTitlePrefix(body, options.redundantPrefixes);
  }

  // Avoid duplicating the selected root right at the start of the explanation
  if (language === 'zh' && body.startsWith(root)) {
    const stripped = body.slice(root.length).replace(/^[\s的了过一下，,、]+/, '').trim();
    if (codePointLength(stripped) >= 2) {
      body = stripped;
    }
  } else if (language === 'en' && body.toLowerCase().startsWith(root.toLowerCase())) {
    const stripped = body.slice(root.length).replace(/^[\s:,-]+/, '').trim();
    if (codePointLength(stripped) >= 3) {
      body = stripped;
    }
  }

  if (codePointLength(body) < 2) {
    const mentionBase = sanitizeFallbackText(extractFirstMentionBasename(sourceText));
    body = codePointLength(mentionBase) >= 2
      ? mentionBase
      : (language === 'en' ? 'Pending details' : '待补充说明');
  }

  const sep = language === 'zh' ? '：' : ': ';
  const hardMax = language === 'zh' ? NODE_TITLE_LIMITS.zhMax : NODE_TITLE_LIMITS.enMax;
  const preferredExplMax = language === 'zh' ? NODE_TITLE_LIMITS.zhExplanationPreferredMax : 44;
  const maxExplLen = Math.min(preferredExplMax, hardMax - codePointLength(root) - codePointLength(sep));

  let explanation = sliceCodePoints(body, Math.max(2, maxExplLen))
    .replace(/[，,、.。!！?？;；:：｜|\-—\s]+$/, '')
    .trim();
  if (codePointLength(explanation) < 2) {
    explanation = language === 'en' ? 'Pending details' : '待补充说明';
  }

  const candidate = `${root}${sep}${explanation}`;
  if (validateNodeTitle(candidate, { language }).ok) {
    return candidate;
  }
  return language === 'en' ? `${root}: Pending details` : `${root}：待补充说明`;
}

function stripStageMarkersFromSegment(segment) {
  return segment
    .replace(new RegExp(STAGE_BRACKET_RE.source, 'gi'), ' ')
    .replace(new RegExp(STAGE_COMPLETION_TOKEN_RE.source, 'gi'), ' ')
    .replace(new RegExp(STAGE_SIDE_EDGE_RE.source, 'gi'), ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Zero-latency deterministic fallback Canvas Title (`对象｜目标`) generator:
 * returns `DEFAULT_CANVAS_TITLE` (`未命名画布`) when empty or confirmation-only,
 * otherwise strips Markdown / `@path` / greetings / workspace prefix redundancy
 * into a single-line title guaranteed to pass `validateCanvasTitle`.
 */
export function buildFallbackCanvasTitle(input, options = {}) {
  const emptyFallback = typeof options.emptyFallback === 'string' && options.emptyFallback.trim() !== ''
    ? options.emptyFallback.trim()
    : DEFAULT_CANVAS_TITLE;
  const rawText = typeof input === 'string'
    ? input
    : (typeof input?.question === 'string' ? input.question : '');
  const workspaceName = typeof input === 'object' && input !== null && typeof input.workspaceName === 'string'
    ? input.workspaceName
    : options.workspaceName;
  const explicitLanguage = (typeof input === 'object' && input !== null ? input.language : undefined) ?? options.language;

  if (!rawText.trim() || isConfirmationOnlyTurn(rawText)) {
    return emptyFallback;
  }

  let cleaned = sanitizeFallbackText(rawText);
  if (workspaceName) {
    cleaned = deduplicateTitlePrefix(cleaned, [workspaceName]);
  }
  cleaned = stripStageMarkersFromSegment(cleaned);
  if (!cleaned || isConfirmationOnlyTurn(cleaned)) {
    return emptyFallback;
  }

  const language = explicitLanguage === 'zh' || explicitLanguage === 'en'
    ? explicitLanguage
    : detectTitleLanguage(cleaned, { fallback: 'zh' });

  // If the cleaned text already satisfies Canvas Title contract verbatim, keep it.
  if (validateCanvasTitle(cleaned, { language }).ok) {
    return cleaned;
  }

  const sep = language === 'zh' ? '｜' : ' | ';
  const root = chooseFallbackNodeRoot(cleaned, language);
  let subject = cleanExplanationClause(cleaned, language);
  subject = stripStageMarkersFromSegment(subject);

  if (language === 'zh' && subject.startsWith(root)) {
    const stripped = subject.slice(root.length).replace(/^[\s的了过一下，,、]+/, '').trim();
    if (codePointLength(stripped) >= 2) {
      subject = stripped;
    }
  } else if (language === 'en' && subject.toLowerCase().startsWith(root.toLowerCase())) {
    const stripped = subject.slice(root.length).replace(/^[\s:,-]+/, '').trim();
    if (codePointLength(stripped) >= 3) {
      subject = stripped;
    }
  }

  if (codePointLength(subject) < 2) {
    const mentionBase = sanitizeFallbackText(extractFirstMentionBasename(rawText));
    if (codePointLength(mentionBase) >= 2) {
      subject = mentionBase;
    } else {
      return emptyFallback;
    }
  }

  const goal = language === 'zh' ? `${root}推进` : `${root} workflow`;
  const subjectBudget = language === 'zh'
    ? Math.min(18, CANVAS_TITLE_LIMITS.zhPreferredMax - codePointLength(sep) - codePointLength(goal))
    : Math.max(8, CANVAS_TITLE_LIMITS.enMax - codePointLength(sep) - codePointLength(goal));

  const boundedSubject = sliceCodePoints(subject, Math.max(2, subjectBudget))
    .replace(/[，,、.。!！?？;；:：｜|\-—\s]+$/, '')
    .trim();

  if (codePointLength(boundedSubject) < 2) {
    return emptyFallback;
  }

  const candidate = `${boundedSubject}${sep}${goal}`;
  if (validateCanvasTitle(candidate, { language }).ok) {
    return candidate;
  }
  return emptyFallback;
}
