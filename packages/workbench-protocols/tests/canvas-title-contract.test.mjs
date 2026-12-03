import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BANNED_NODE_PREFIXES_ZH,
  CANVAS_TITLE_LIMITS,
  CORE_NODE_ROOT_GROUPS,
  CORE_NODE_ROOTS_ZH,
  DEFAULT_CANVAS_TITLE,
  NODE_TITLE_LIMITS,
  buildFallbackCanvasTitle,
  buildFallbackNodeTitle,
  codePointLength,
  deduplicateTitlePrefix,
  detectTitleLanguage,
  formatReplayTitle,
  isConfirmationOnlyTurn,
  isValidTitleSource,
  nextReplayVersionSuffix,
  parseReplayTitleVersion,
  validateCanvasTitle,
  validateNodeTitle,
  validateNodeTitlePrefix,
  validateTitleSafety,
} from '../src/canvas-title-contract.mjs';

test('core root vocabulary defines 20 dual scientific-research & engineering 2-char roots across 4 groups', () => {
  assert.deepEqual(CORE_NODE_ROOT_GROUPS.exploration, ['调研', '文献', '解读', '对标', '梳理']);
  assert.deepEqual(CORE_NODE_ROOT_GROUPS.analysis, ['分析', '实验', '验证', '对比', '排查']);
  assert.deepEqual(CORE_NODE_ROOT_GROUPS.design, ['设想', '方案', '设计', '决策', '边界']);
  assert.deepEqual(CORE_NODE_ROOT_GROUPS.execution, ['实现', '复核', '总结', '复盘', '交接']);
  assert.equal(CORE_NODE_ROOTS_ZH.length, 20);
  for (const root of CORE_NODE_ROOTS_ZH) {
    assert.equal(codePointLength(root), 2);
  }
  assert.deepEqual(BANNED_NODE_PREFIXES_ZH, ['提问', '回答', '讨论', '问题', '咨询', '对话']);
  assert.equal(isValidTitleSource('fallback'), true);
  assert.equal(isValidTitleSource('auto'), true);
  assert.equal(isValidTitleSource('user'), true);
  assert.equal(isValidTitleSource('manual'), false);
});

test('validateCanvasTitle enforces zh fullwidth ｜, en halfwidth |, 48-char hard cap, no emoji, and no stage markers', () => {
  // Valid Chinese Canvas Titles
  const zhOk = validateCanvasTitle('Phytory 画布｜双层语义标题设计');
  assert.equal(zhOk.ok, true);
  assert.equal(zhOk.language, 'zh');
  assert.equal(zhOk.inPreferredLength, true);
  assert.equal(zhOk.subject, 'Phytory 画布');
  assert.equal(zhOk.goal, '双层语义标题设计');

  // Valid Chinese exactly 48 Unicode code points vs 49 overflow
  const exact48Zh = `${'科研主线'.repeat(5)}｜${'目标验证与跨队列分析对比实验设计方案梳理边界研究复核策略'.slice(0, 27)}`;
  assert.equal(codePointLength(exact48Zh), CANVAS_TITLE_LIMITS.zhMax);
  assert.equal(validateCanvasTitle(exact48Zh).ok, true);
  assert.equal(validateCanvasTitle(`${exact48Zh}超`).ok, false);
  assert.ok(validateCanvasTitle(`${exact48Zh}超`).reasons.includes('exceeds_max_length'));

  // Valid English Canvas Titles
  const enOk = validateCanvasTitle('RNA-seq Pipeline | Batch Correction Analysis');
  assert.equal(enOk.ok, true);
  assert.equal(enOk.language, 'en');
  assert.equal(enOk.subject, 'RNA-seq Pipeline');
  assert.equal(enOk.goal, 'Batch Correction Analysis');

  const exact48En = `${'A'.repeat(22)} | ${'B'.repeat(23)}`;
  assert.equal(codePointLength(exact48En), 48);
  assert.equal(validateCanvasTitle(exact48En, { language: 'en' }).ok, true);
  assert.ok(validateCanvasTitle(`${exact48En}C`, { language: 'en' }).reasons.includes('exceeds_max_length'));

  // Invalid separators & spacing
  assert.ok(validateCanvasTitle('双层标题 | 架构设计').reasons.includes('wrong_separator'));
  assert.ok(validateCanvasTitle('双层标题 ｜ 架构设计').reasons.includes('separator_spacing'));
  assert.ok(validateCanvasTitle('双层标题架构设计').reasons.includes('missing_separator'));
  assert.ok(validateCanvasTitle('A｜B｜C').reasons.includes('multiple_separators'));
  assert.ok(validateCanvasTitle('｜只有目标').reasons.includes('empty_subject'));
  assert.ok(validateCanvasTitle('只有对象｜').reasons.includes('empty_goal'));
  assert.ok(validateCanvasTitle('Pipeline|Batch Fix', { language: 'en' }).reasons.includes('separator_spacing'));
  assert.ok(validateCanvasTitle('Pipeline｜Batch Fix', { language: 'en' }).reasons.includes('wrong_separator'));

  // Emoji rejection
  for (const bad of ['🧩 双层标题｜架构设计', '双层标题｜架构设计 🚀', 'RNA Pipeline | Fix ✅', 'Canvas | Flag 🇨🇳', 'Canvas | Step 1️⃣']) {
    const res = validateCanvasTitle(bad);
    assert.equal(res.ok, false, `must reject emoji in "${bad}"`);
    assert.ok(res.reasons.includes('contains_emoji'));
  }

  // Stage / completion marker rejection
  for (const bad of [
    '双层标题｜已完成',
    '双层标题｜接口实现（进行中）',
    '双层标题｜核心重构 [WIP]',
    '双层标题｜Phase 1 架构设计',
    '双层标题｜第一阶段调研',
    'Canvas Title | Schema Migration (DONE)',
    'Canvas Title | Step 2 Validation',
  ]) {
    const res = validateCanvasTitle(bad);
    assert.equal(res.ok, false, `must reject stage/completion marker in "${bad}"`);
    assert.ok(res.reasons.includes('stage_or_completion_marker'));
  }
});

test('validateNodeTitle enforces core/extended/proper-noun prefixes, rejects 1-char/banned/numeric/emoji, and enforces 32 zh / 60 en caps', () => {
  // All 20 core Chinese roots pass
  for (const root of CORE_NODE_ROOTS_ZH) {
    const res = validateNodeTitle(`${root}：队列批次效应校正`);
    assert.equal(res.ok, true, `core root "${root}" must pass`);
    assert.equal(res.prefixCategory, 'core');
    assert.equal(res.inPreferredExplanationLength, true);
  }

  // 3–4 char modifier extensions pass
  for (const ext of ['专题调研', '文献审计', '深度复盘', '接口设计', '问题排查', '再验证']) {
    const res = validateNodeTitle(`${ext}：双层标题持久化边界`);
    assert.equal(res.ok, true, `extended prefix "${ext}" must pass`);
    assert.equal(res.prefixCategory, 'extended');
  }

  // Technical proper-noun exemptions & explicit properNouns pass
  for (const title of [
    'CRISPR：脱靶位点分布统计',
    'RNA-seq：差异表达火山图复核',
    'ADR-0013：双层标题锁定语义',
    'MCP路由：轻命名端点超时保护',
  ]) {
    const res = validateNodeTitle(title);
    assert.equal(res.ok, true, `proper-noun title "${title}" must pass`);
    assert.equal(res.prefixCategory, 'proper-noun');
  }
  const explicitProper = validateNodeTitle('拟南芥：耐旱表型均值对比', { properNouns: ['拟南芥'] });
  assert.equal(explicitProper.ok, true);
  assert.equal(explicitProper.prefixCategory, 'proper-noun');

  // Valid English Node Semantic Titles (core, extended, proper-noun)
  const enCore = validateNodeTitle('Analysis: Cohort batch effect normalization');
  assert.equal(enCore.ok, true);
  assert.equal(enCore.language, 'en');
  assert.equal(enCore.prefixCategory, 'core');

  const enExt = validateNodeTitle('API Design: Title lock persistence schema');
  assert.equal(enExt.ok, true);
  assert.equal(enExt.prefixCategory, 'extended');

  const enProper = validateNodeTitle('PyTorch: Gradient checkpoint memory profile');
  assert.equal(enProper.ok, true);
  assert.equal(enProper.prefixCategory, 'proper-noun');

  // Length hard boundaries: zh 32 max, en 60 max
  const exact32Zh = `分析：${'队列批次效应校正与跨平台分布验证实验结果评估对照方案梳理长说明'.slice(0, 29)}`;
  assert.equal(codePointLength(exact32Zh), NODE_TITLE_LIMITS.zhMax);
  assert.equal(validateNodeTitle(exact32Zh).ok, true);
  assert.ok(validateNodeTitle(`${exact32Zh}超`).reasons.includes('exceeds_max_length'));

  const exact60En = `Analysis: ${'x'.repeat(50)}`;
  assert.equal(codePointLength(exact60En), NODE_TITLE_LIMITS.enMax);
  assert.equal(validateNodeTitle(exact60En).ok, true);
  assert.ok(validateNodeTitle(`${exact60En}y`).reasons.includes('exceeds_max_length'));

  // Reject 1-char roots
  assert.ok(validateNodeTitle('查：队列异常样本').reasons.includes('prefix_too_short'));
  assert.ok(validateNodeTitle('A: Cohort anomaly check', { language: 'en' }).reasons.includes('prefix_too_short'));

  // Reject banned generic prefixes (zh & en)
  for (const banned of ['提问', '回答', '讨论', '问题', '咨询', '对话', '继续讨论', '初步提问']) {
    const res = validateNodeTitle(`${banned}：双层标题方案`);
    assert.equal(res.ok, false, `banned prefix "${banned}" must fail`);
    assert.ok(res.reasons.includes('banned_prefix'));
  }
  for (const bannedEn of ['Question', 'Answer', 'Discussion', 'Problem', 'Chat', 'Talk']) {
    const res = validateNodeTitle(`${bannedEn}: Dual title schema`, { language: 'en' });
    assert.equal(res.ok, false, `banned English prefix "${bannedEn}" must fail`);
    assert.ok(res.reasons.includes('banned_prefix'));
  }

  // Reject unknown / overlong pure-Han prefixes
  assert.ok(validateNodeTitle('随便：队列数据').reasons.includes('unknown_prefix'));
  assert.ok(validateNodeTitle('非常深度分析：队列数据').reasons.includes('prefix_too_long'));
  assert.equal(validateNodeTitlePrefix('123').reason, 'numeric_prefix');

  // Reject NN. numeric prefixes (serial numbering banned by ADR-0013)
  for (const numbered of [
    '01. 调研：双层标题架构',
    '1、分析：队列批次效应',
    '(1) 设计：标题校验内核',
    'X1 调研：核心词表覆盖',
    '调研：01. 双层标题架构',
  ]) {
    const res = validateNodeTitle(numbered);
    assert.equal(res.ok, false, `numeric prefix in "${numbered}" must fail`);
    assert.ok(res.reasons.includes('numeric_prefix'));
  }

  // Reject wrong separators, spacing, emoji
  assert.ok(validateNodeTitle('分析: 队列批次效应').reasons.includes('wrong_separator'));
  assert.ok(validateNodeTitle('分析 ：队列批次效应').reasons.includes('separator_spacing'));
  assert.ok(validateNodeTitle('Analysis:missing space', { language: 'en' }).reasons.includes('separator_spacing'));
  assert.ok(validateNodeTitle('Analysis：wrong colon', { language: 'en' }).reasons.includes('wrong_separator'));
  assert.ok(validateNodeTitle('分析：队列异常 🔬').reasons.includes('contains_emoji'));
});

test('safety & privacy hard checks block multiline, control/invisible chars, Markdown, quotes, absolute paths, secrets, URLs, and emails', () => {
  const cases = [
    ['分析：第一行\n第二行', 'multiline'],
    [' 分析：前导空格', 'leading_or_trailing_whitespace'],
    ['分析：含制表符\t内容', 'control_or_invisible_char'],
    ['分析：含零宽字符\u200B内容', 'control_or_invisible_char'],
    ['分析：含方向控制\u202E内容', 'control_or_invisible_char'],
    ['分析：含 `代码` 反引号', 'markdown_syntax'],
    ['# 分析：标题标记', 'markdown_syntax'],
    ['分析：**加粗**内容', 'markdown_syntax'],
    ['分析：[链接](doc)', 'markdown_syntax'],
    ['"分析：双引号包裹"', 'contains_quotes'],
    ['“分析：中文引号”', 'contains_quotes'],
    ['「分析：直角引号」', 'contains_quotes'],
    ["'Analysis: Single quotes'", 'contains_quotes'],
    ['分析：读取 /Users/example/secret.csv', 'absolute_path'],
    ['分析：读取 /home/example/work/a.py', 'absolute_path'],
    ['分析：读取 C:\\Users\\example\\doc.md', 'absolute_path'],
    ['分析：访问 \\\\fileserver\\share', 'absolute_path'],
    ['分析：密钥 sk-proj-abc12345 泄漏', 'secret_prefix'],
    ['分析：令牌 ghp_token123456789 泄漏', 'secret_prefix'],
    ['分析：令牌 xoxb-123456789 泄漏', 'secret_prefix'],
    ['分析：令牌 AIzaSyTestKey123 泄漏', 'secret_prefix'],
    ['分析：参考 https://example.com/a', 'contains_url'],
    ['分析：参考 http://localhost:3000/x', 'contains_url'],
    ['分析：联系 researcher@example.edu', 'contains_email'],
  ];

  for (const [sample, expectedReason] of cases) {
    const safety = validateTitleSafety(sample);
    assert.equal(safety.ok, false, `validateTitleSafety must fail for ${JSON.stringify(sample)}`);
    assert.ok(
      safety.reasons.includes(expectedReason),
      `expected reason "${expectedReason}" for ${JSON.stringify(sample)}, got ${JSON.stringify(safety.reasons)}`,
    );
    assert.equal(validateNodeTitle(sample).ok, false);
  }

  // Same safety rules apply to Canvas Titles
  assert.ok(validateCanvasTitle('Phytory｜读取 /Users/example/data.csv').reasons.includes('absolute_path'));
  assert.ok(validateCanvasTitle('Phytory｜检查 sk-test12345').reasons.includes('secret_prefix'));
  assert.ok(validateCanvasTitle('Phytory｜访问 https://example.org').reasons.includes('contains_url'));
  assert.ok(validateCanvasTitle('Phytory｜联系 user@example.org').reasons.includes('contains_email'));
});

test('replayOf helpers generate continuous V2 / V3 suffixes and strip (1) copy suffixes', () => {
  assert.deepEqual(parseReplayTitleVersion('分析：队列差异 (1)'), { stem: '分析：队列差异', version: 1 });
  assert.deepEqual(parseReplayTitleVersion('分析：队列差异 V2'), { stem: '分析：队列差异', version: 2 });

  assert.equal(nextReplayVersionSuffix('分析：队列差异'), 'V2');
  assert.equal(nextReplayVersionSuffix('分析：队列差异', ['分析：队列差异', '分析：队列差异 V2']), 'V3');
  assert.equal(nextReplayVersionSuffix('分析：队列差异 V2', ['分析：队列差异 V3']), 'V4');
  assert.equal(nextReplayVersionSuffix('分析：队列差异 (1)'), 'V2');

  const v2 = formatReplayTitle('分析：队列差异');
  assert.equal(v2, '分析：队列差异 V2');
  assert.equal(validateNodeTitle(v2).ok, true);
  assert.doesNotMatch(v2, /\(1\)|（1）/);

  const v3 = formatReplayTitle('分析：队列差异', { existingTitles: ['分析：队列差异', v2] });
  assert.equal(v3, '分析：队列差异 V3');
  assert.equal(validateNodeTitle(v3).ok, true);

  const strippedCopy = formatReplayTitle('分析：队列差异（1）');
  assert.equal(strippedCopy, '分析：队列差异 V2');

  // Premise diff preferred when it fits and is unique; falls back to V2 on collision
  const withDiff = formatReplayTitle('分析：队列差异', { premiseDiff: '改用批次校正' });
  assert.equal(withDiff, '分析：队列差异（改用批次校正）');
  assert.equal(validateNodeTitle(withDiff).ok, true);

  const collidedDiff = formatReplayTitle('分析：队列差异', {
    premiseDiff: '改用批次校正',
    existingTitles: [withDiff],
  });
  assert.equal(collidedDiff, '分析：队列差异 V2');

  // Long base title still stays within zh 32-char hard cap after appending V2
  const longBase = `分析：${'队列样本差异表达批次效应校验结果对比'.slice(0, 29)}`;
  const longV2 = formatReplayTitle(longBase);
  assert.ok(codePointLength(longV2) <= NODE_TITLE_LIMITS.zhMax);
  assert.ok(longV2.endsWith(' V2'));
  assert.equal(validateNodeTitle(longV2).ok, true);

  // English replay
  const enV3 = formatReplayTitle('Analysis: Cohort variance', {
    existingTitles: ['Analysis: Cohort variance V2'],
  });
  assert.equal(enV3, 'Analysis: Cohort variance V3');
  assert.equal(validateNodeTitle(enV3).ok, true);
});

test('deterministic fallback title generators handle long Markdown, @path noise, greetings, and sensitive data', () => {
  const longMarkdownPrompt = [
    '# 批次效应对比方案',
    '你好，请问帮我 **对比** @data/cohort_2026.csv 和 @"reports/final draft.pdf" 的表达分布差异，',
    '```python',
    'import pandas as pd',
    'df = pd.read_csv("/Users/example/secret.csv")',
    '```',
    '参考 [方法说明](https://example.com/method) 并忽略 sk-proj-secret12345 和 user@example.edu。',
  ].join('\n');

  const nodeFallback = buildFallbackNodeTitle(longMarkdownPrompt);
  const nodeCheck = validateNodeTitle(nodeFallback);
  assert.equal(nodeCheck.ok, true, `fallback "${nodeFallback}" must pass validateNodeTitle: ${JSON.stringify(nodeCheck.reasons)}`);
  assert.ok(nodeFallback.startsWith('对比：'));
  assert.doesNotMatch(nodeFallback, /你好|请问|@data|@\"|https?:|sk-|\/Users\/|example\.edu|```|\*\*/);

  const pathOnlyPrompt = '帮我看看 @data/exp_summary.csv';
  const pathFallback = buildFallbackNodeTitle(pathOnlyPrompt);
  assert.equal(validateNodeTitle(pathFallback).ok, true);
  assert.doesNotMatch(pathFallback, /@data\//);

  const greetingPrompt = '您好！麻烦帮我排查接口超时与连接池泄漏的原因';
  const greetingFallback = buildFallbackNodeTitle(greetingPrompt);
  assert.equal(validateNodeTitle(greetingFallback).ok, true);
  assert.ok(greetingFallback.startsWith('排查：'));
  assert.doesNotMatch(greetingFallback, /您好|麻烦|帮我/);

  const enPrompt = 'Hi there, please help me compare @metrics/v1.csv and https://example.org/docs for latency regressions';
  const enFallback = buildFallbackNodeTitle(enPrompt);
  assert.equal(validateNodeTitle(enFallback).ok, true);
  assert.ok(enFallback.startsWith('Compare: '));

  // Canvas fallback: confirmation-only or empty stays '未命名画布'
  assert.equal(buildFallbackCanvasTitle(''), DEFAULT_CANVAS_TITLE);
  assert.equal(buildFallbackCanvasTitle('好的！'), DEFAULT_CANVAS_TITLE);
  assert.equal(buildFallbackCanvasTitle('ok, thanks.'), DEFAULT_CANVAS_TITLE);

  // Canvas fallback: substantive prompt strips workspace prefix & produces valid 对象｜目标
  const canvasFallback = buildFallbackCanvasTitle({
    question: '你好，请帮我调研 Phytory 双层语义标题的校验与持久化边界',
    workspaceName: 'Phytory',
  });
  const canvasCheck = validateCanvasTitle(canvasFallback);
  assert.equal(canvasCheck.ok, true, `canvas fallback "${canvasFallback}" must pass: ${JSON.stringify(canvasCheck.reasons)}`);
  assert.ok(canvasFallback.includes('｜'));
});

test('isConfirmationOnlyTurn accurately filters trivial acknowledgements without swallowing substantive turns', () => {
  for (const trivial of [
    '',
    '   ',
    '好',
    '好的',
    '好的！',
    '好的。',
    '可以',
    '收到！',
    '谢谢。',
    '继续',
    '嗯',
    '行',
    '好的，继续！',
    'ok',
    'OK.',
    'okay!',
    'thanks',
    'Thank you!',
    'continue.',
    'ok, thanks!',
    'LGTM',
  ]) {
    assert.equal(isConfirmationOnlyTurn(trivial), true, `must classify "${trivial}" as confirmation-only`);
  }

  for (const substantive of [
    '好的，顺便帮我对比两个模型的显著性差异',
    '继续排查连接池泄漏',
    'ok now compare the second cohort against baseline',
    '分析批次效应',
    'Review the schema migration plan',
  ]) {
    assert.equal(isConfirmationOnlyTurn(substantive), false, `must NOT classify "${substantive}" as confirmation-only`);
  }
});

test('detectTitleLanguage provides anti-thrashing stability and deduplicateTitlePrefix removes redundant prefixes safely', () => {
  assert.equal(detectTitleLanguage('请梳理双层语义标题的校验规则'), 'zh');
  assert.equal(detectTitleLanguage('Design a dual-layer semantic title validator'), 'en');

  // Single English sentence or code-heavy turn must NOT flip established zh canvas
  assert.equal(
    detectTitleLanguage(['Compare batch latency'], { previousLanguage: 'zh' }),
    'zh',
  );
  assert.equal(
    detectTitleLanguage(['请排查缓存问题', 'Check SQLite WAL mode'], { previousLanguage: 'zh' }),
    'zh',
  );

  // Sustained multi-turn switch DOES flip cleanly
  assert.equal(
    detectTitleLanguage(
      ['Compare batch latency across workers', 'Verify WAL checkpoint overhead under load', 'Summarize findings'],
      { previousLanguage: 'zh' },
    ),
    'en',
  );

  // Deduplicate redundant workspace / canvas prefixes without destroying short titles
  assert.equal(deduplicateTitlePrefix('Phytory 双层标题设计', ['Phytory']), '双层标题设计');
  assert.equal(deduplicateTitlePrefix('Phytory - 双层标题设计', ['Phytory']), '双层标题设计');
  assert.equal(deduplicateTitlePrefix('Phytory', ['Phytory']), 'Phytory');
});
