import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BLOCKED_RAW_MEDIA_EXTENSIONS,
  DEFAULT_AUDIENCE_EXPORT_OPTIONS,
  LOCAL_REDACTION_GATE_SCHEMA_VERSION,
  LocalRedactionGateError,
  assertRedactionGateConfirmed,
  evaluateLocalRedactionGate,
  filterAudienceExportMedia,
  formatLocalMediaOmittedPlaceholder,
  isBlockedRawMediaPath,
  resolveAudienceExportMediaPolicy,
} from '../src/local-redaction-gate.mjs';

test('evaluateLocalRedactionGate strips identity PII, headers, overlay tags, custom terms, and technical secrets deterministically and idempotently', () => {
  const sample = [
    '机构：星城综合实验中心',
    'Department: North Analysis Division',
    'CornerTag: 2026-04-10 ID-4401',
    '角标：影像采集台 #09',
    '2026-05-01 NO.20260501-08',
    '姓名：张明，证件号：ID88442211，手机号：13812345678',
    '联系人：王芳 手机号：139-0011-2233 案号：CASE-2026-0815',
    'Name: Alice Chen | Record ID: REC-90421 | Tel: 010-88776655',
    '居民身份证：11010119900307123X',
    '联系邮箱：alice.chen@example.org',
    '补充记录：内部代号Alpha 在北翼楼302 完成校验，未见异常（p = 0.012, n = 48）。',
    '脚本参考：OPENAI_API_KEY=sk-proj-1234567890abcdefghijklmnop 路径 /tmp/case-ws/raw/log.txt',
    '允许保留：export TOKEN="$API_TOKEN" 且本机回环 http://127.0.0.1:3080/health，表文件 @data/metrics.csv',
  ].join('\n');

  const res = evaluateLocalRedactionGate({
    text: sample,
    workspacePath: '/tmp/case-ws',
    extraTerms: ['内部代号Alpha', '北翼楼302'],
  });

  assert.equal(res.schemaVersion, LOCAL_REDACTION_GATE_SCHEMA_VERSION);
  assert.equal(res.changed, true);
  assert.deepEqual(res.attachments, []);
  assert.equal(res.blockedAttachments.length, 0);

  // Sensitive identifiers must be completely absent from redactedText
  for (const leaked of [
    '星城综合实验中心',
    'North Analysis Division',
    '2026-04-10 ID-4401',
    '影像采集台 #09',
    'NO.20260501-08',
    '张明',
    'ID88442211',
    '13812345678',
    'Alice Chen',
    'REC-90421',
    '010-88776655',
    '11010119900307123X',
    'alice.chen@example.org',
    '内部代号Alpha',
    '北翼楼302',
    'sk-proj-1234567890',
    '/tmp/case-ws',
  ]) {
    assert.equal(
      res.redactedText.includes(leaked),
      false,
      `expected "${leaked}" to be stripped from redactedText:\n${res.redactedText}`,
    );
  }

  // Safe prose, metrics, env-var references, loopback URL, and non-media @csv must stay intact
  assert.match(res.redactedText, /联系人：\[REDACTED_NAME\] 手机号：\[REDACTED_PHONE\] 案号：\[REDACTED_ID\]/);
  assert.match(res.redactedText, /p = 0\.012, n = 48/);
  assert.match(res.redactedText, /\$API_TOKEN/);
  assert.match(res.redactedText, /http:\/\/127\.0\.0\.1:3080\/health/);
  assert.match(res.redactedText, /@data\/metrics\.csv/);

  // Category counts must cover all matched categories
  const categories = new Set(res.matches.map((m) => m.category));
  for (const expectedCat of [
    'institution-header',
    'image-overlay-tag',
    'person-name',
    'gov-or-case-id',
    'phone',
    'email',
    'custom-term',
    'secret',
    'local-path',
  ]) {
    assert.ok(categories.has(expectedCat), `expected category "${expectedCat}" in matches: ${JSON.stringify(res.matches)}`);
  }
  assert.ok(res.redactedCount >= 12);
  assert.ok(res.summaryZh.length > 0);
  assert.ok(res.summaryEn.length > 0);

  // Strict idempotence: re-running on redactedText produces zero further mutations
  const second = evaluateLocalRedactionGate({
    text: res.redactedText,
    workspacePath: '/tmp/case-ws',
    extraTerms: ['内部代号Alpha', '北翼楼302'],
  });
  assert.equal(second.redactedText, res.redactedText);
  assert.equal(second.changed, false);
  assert.equal(second.redactedCount, 0);
  assert.deepEqual(second.matches, []);
  assert.deepEqual(second.blockedAttachments, []);
});

test('evaluateLocalRedactionGate strips blocked raw media/binary inline @path mentions and wired Reference Sources / image excerpts', () => {
  assert.ok(BLOCKED_RAW_MEDIA_EXTENSIONS.has('.png'));
  assert.ok(BLOCKED_RAW_MEDIA_EXTENSIONS.has('.glb'));
  assert.ok(BLOCKED_RAW_MEDIA_EXTENSIONS.has('.dcm'));
  assert.equal(formatLocalMediaOmittedPlaceholder('.PNG'), '[LOCAL_MEDIA_OMITTED:png]');
  assert.equal(isBlockedRawMediaPath('volumes/stack.nii.gz').extension, 'nii.gz');
  assert.equal(isBlockedRawMediaPath('tables/summary.csv').blocked, false);

  const text = [
    '请对照 @scans/img01.png 与 @"raw captures/slice 02.jpg" 的文字描述。',
    '同时核对 @.phytory/materials/ex-1.webp 、 @models/mesh.glb 、 @volumes/stack.nii.gz 、 @scans/frame.dcm 和 @docs/raw.pdf 。',
    '文本引用 @notes/summary.md 和 @tables/metrics.csv 应保留；已连线节点 @「scan-raw-01.png」 不可入模。',
  ].join('\n');

  const res = evaluateLocalRedactionGate({
    text,
    wiredSources: [
      {
        nodeId: 'node-img-1',
        title: 'scan-raw-01.png',
        workspacePath: 'scans/scan-raw-01.png',
        materialKind: 'image',
      },
      {
        nodeId: 'node-ex-img',
        title: '截图摘录',
        persistedPath: '.phytory/materials/excerpt-9.png',
        excerptKind: 'pdf-image',
      },
      {
        nodeId: 'node-csv-safe',
        title: 'metrics.csv',
        workspacePath: 'tables/metrics.csv',
        materialKind: 'table',
      },
    ],
  });

  // All blocked inline mentions replaced with [LOCAL_MEDIA_OMITTED:<ext>]
  assert.match(res.redactedText, /\[LOCAL_MEDIA_OMITTED:png\]/);
  assert.match(res.redactedText, /\[LOCAL_MEDIA_OMITTED:jpg\]/);
  assert.match(res.redactedText, /\[LOCAL_MEDIA_OMITTED:webp\]/);
  assert.match(res.redactedText, /\[LOCAL_MEDIA_OMITTED:glb\]/);
  assert.match(res.redactedText, /\[LOCAL_MEDIA_OMITTED:nii\.gz\]/);
  assert.match(res.redactedText, /\[LOCAL_MEDIA_OMITTED:dcm\]/);
  assert.match(res.redactedText, /\[LOCAL_MEDIA_OMITTED:pdf\]/);

  // None of the raw media paths or titles remain as @mentions
  for (const forbidden of [
    '@scans/img01.png',
    '@"raw captures/slice 02.jpg"',
    '@.phytory/materials/ex-1.webp',
    '@models/mesh.glb',
    '@volumes/stack.nii.gz',
    '@scans/frame.dcm',
    '@docs/raw.pdf',
    '@「scan-raw-01.png」',
  ]) {
    assert.equal(res.redactedText.includes(forbidden), false, `blocked mention "${forbidden}" leaked`);
  }

  // Safe text/table mentions preserved
  assert.match(res.redactedText, /@notes\/summary\.md/);
  assert.match(res.redactedText, /@tables\/metrics\.csv/);

  // Blocked attachments list contains both inline mentions and wired raw media sources, excluding safe CSV
  assert.deepEqual(res.blockedSourceNodeIds, ['node-img-1', 'node-ex-img']);
  assert.equal(res.blockedAttachments.some((a) => a.source === 'inline-mention' && a.path === 'scans/img01.png'), true);
  assert.equal(res.blockedAttachments.some((a) => a.source === 'inline-mention' && a.path === 'raw captures/slice 02.jpg'), true);
  assert.equal(res.blockedAttachments.some((a) => a.source === 'wired-source' && a.nodeId === 'node-img-1'), true);
  assert.equal(res.blockedAttachments.some((a) => a.source === 'wired-source' && a.nodeId === 'node-ex-img'), true);
  assert.equal(res.blockedAttachments.some((a) => a.nodeId === 'node-csv-safe'), false);
  assert.deepEqual(res.attachments, []);

  // Re-evaluating redactedText without wiredSources is idempotent
  const second = evaluateLocalRedactionGate({ text: res.redactedText });
  assert.equal(second.redactedText, res.redactedText);
  assert.equal(second.changed, false);
  assert.equal(second.blockedAttachments.length, 0);
});

test('evaluateLocalRedactionGate detects and strips unwired @「...」 inline media mentions while preserving non-media @「...」 mentions', () => {
  const text = [
    '请直接核对 @「scan.png」 与 @「dir/image.jpg」 及 @「captures/slice 03.webp」 的文本说明。',
    '同时忽略非媒体引用 @「notes/summary.md」 和 @「tables/metrics.csv」。',
    '显式补充提及 @「extra/raw.dcm」。',
  ].join('\n');

  const res = evaluateLocalRedactionGate({
    text,
    inlineMentions: ['@「extra/raw.dcm」'],
  });

  assert.equal(res.changed, true);
  assert.match(res.redactedText, /\[LOCAL_MEDIA_OMITTED:png\]/);
  assert.match(res.redactedText, /\[LOCAL_MEDIA_OMITTED:jpg\]/);
  assert.match(res.redactedText, /\[LOCAL_MEDIA_OMITTED:webp\]/);
  assert.match(res.redactedText, /\[LOCAL_MEDIA_OMITTED:dcm\]/);

  for (const forbidden of [
    '@「scan.png」',
    '@「dir/image.jpg」',
    '@「captures/slice 03.webp」',
    '@「extra/raw.dcm」',
  ]) {
    assert.equal(res.redactedText.includes(forbidden), false, `unwired mention "${forbidden}" leaked`);
  }

  assert.match(res.redactedText, /@「notes\/summary\.md」/);
  assert.match(res.redactedText, /@「tables\/metrics\.csv」/);

  assert.equal(res.blockedAttachments.some((a) => a.source === 'inline-mention' && a.path === 'scan.png'), true);
  assert.equal(res.blockedAttachments.some((a) => a.source === 'inline-mention' && a.path === 'dir/image.jpg'), true);
  assert.equal(res.blockedAttachments.some((a) => a.source === 'inline-mention' && a.path === 'captures/slice 03.webp'), true);
  assert.equal(res.blockedAttachments.some((a) => a.source === 'inline-mention' && a.path === 'extra/raw.dcm'), true);
  assert.deepEqual(res.attachments, []);

  // Idempotent on re-run
  const second = evaluateLocalRedactionGate({ text: res.redactedText });
  assert.equal(second.redactedText, res.redactedText);
  assert.equal(second.changed, false);
  assert.equal(second.blockedAttachments.length, 0);
});

test('assertRedactionGateConfirmed fails closed when required gate is unconfirmed or attachments are non-empty', () => {
  assert.throws(
    () => assertRedactionGateConfirmed({ required: true, confirmed: false, attachments: [] }),
    (err) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_UNCONFIRMED',
  );

  assert.throws(
    () => assertRedactionGateConfirmed({ required: true, confirmed: true, attachments: [{ path: 'raw.png' }] }),
    (err) => err instanceof LocalRedactionGateError && err.code === 'LOCAL_REDACTION_GATE_ATTACHMENTS_FORBIDDEN',
  );

  assert.doesNotThrow(() => {
    assertRedactionGateConfirmed({ required: true, confirmed: true, attachments: [] });
    assertRedactionGateConfirmed({ required: false, confirmed: false, attachments: [] });
  });
});

test('audience export media policy defaults includeRedactedMedia to false and always excludes raw unredacted 2D media', () => {
  assert.equal(DEFAULT_AUDIENCE_EXPORT_OPTIONS.includeRedactedMedia, false);
  assert.equal(resolveAudienceExportMediaPolicy().includeRedactedMedia, false);
  assert.equal(resolveAudienceExportMediaPolicy().includeRawUnredactedMedia, false);
  assert.equal(resolveAudienceExportMediaPolicy({ includeRedactedMedia: true }).includeRedactedMedia, true);
  assert.equal(
    resolveAudienceExportMediaPolicy({ includeRedactedMedia: true, includeRawUnredactedMedia: true }).includeRawUnredactedMedia,
    false,
  );

  const items = [
    { id: 'img-raw', path: 'scans/raw.png', redacted: false },
    { id: 'img-unknown', path: 'scans/unmarked.jpg' },
    { id: 'img-redacted', path: 'scans/redacted.png', redacted: true },
    { id: 'doc-md', path: 'notes/brief.md', redacted: true },
  ];

  // Default: exclude all 2D media (both raw and redacted), keep non-media text items
  const defaultOut = filterAudienceExportMedia(items);
  assert.deepEqual(defaultOut.included.map((i) => i.id), ['doc-md']);
  assert.deepEqual(defaultOut.excluded.map((i) => i.id), ['img-raw', 'img-unknown', 'img-redacted']);

  // Explicit opt-in: include ONLY redacted 2D media, NEVER raw unredacted media
  const optInOut = filterAudienceExportMedia(items, { includeRedactedMedia: true });
  assert.deepEqual(optInOut.included.map((i) => i.id), ['img-redacted', 'doc-md']);
  assert.deepEqual(optInOut.excluded.map((i) => i.id), ['img-raw', 'img-unknown']);
});

test('evaluateLocalRedactionGate masks compact Chinese X号 IDs and role-prefixed names without false positives on technical prose', () => {
  const sample = [
    '登记信息：住院号ZY20260912，门诊号OP20261209，病历号: MRN-884120，学号202610482。',
    '外文编号：MRN: 884120 | Subject ID: SUB-202601 | Member ID: MEM-99410 | Order ID: ORD-77881',
    '人物记录：患者李女士，受试者王先生，患者张三，女，38岁，受试者姓名：张明，姓名：赵四 住院号ZY20260999。',
    '保留项：手机号：13812345678（仍归类为 phone）；参数 FIGO 2+5、病灶 42×36mm、2号通道、型号A1、版本v2.1、2026年12月9号。',
    '中性语句：患者病史显示无明显异常，患者病史：无异常，患者知情同意，患者家属沟通完成。',
  ].join('\n');

  const res = evaluateLocalRedactionGate({ text: sample });
  assert.equal(res.changed, true);

  // Sensitive compact IDs and role-prefixed names must be fully stripped
  for (const leaked of [
    'ZY20260912',
    'OP20261209',
    'MRN-884120',
    '202610482',
    '884120',
    'SUB-202601',
    'MEM-99410',
    'ORD-77881',
    '李女士',
    '王先生',
    '张三',
    '张明',
    '赵四',
    'ZY20260999',
    '13812345678',
  ]) {
    assert.equal(
      res.redactedText.includes(leaked),
      false,
      `expected "${leaked}" to be redacted:\n${res.redactedText}`,
    );
  }

  // Exact structural preservation around masked tokens
  assert.match(res.redactedText, /住院号\[REDACTED_ID\]/);
  assert.match(res.redactedText, /门诊号\[REDACTED_ID\]/);
  assert.match(res.redactedText, /病历号: \[REDACTED_ID\]/);
  assert.match(res.redactedText, /学号\[REDACTED_ID\]/);
  assert.match(res.redactedText, /患者\[REDACTED_NAME\]，受试者\[REDACTED_NAME\]，患者\[REDACTED_NAME\]，女，38岁/);
  assert.match(res.redactedText, /受试者姓名：\[REDACTED_NAME\]/);
  assert.match(res.redactedText, /姓名：\[REDACTED_NAME\] 住院号\[REDACTED_ID\]/);
  assert.match(res.redactedText, /手机号：\[REDACTED_PHONE\]/);

  // Negative checks: scientific / technical labels and non-name role phrases stay untouched
  for (const preserved of [
    'FIGO 2+5',
    '42×36mm',
    '2号通道',
    '型号A1',
    '版本v2.1',
    '2026年12月9号',
    '患者病史显示无明显异常',
    '患者病史：无异常',
    '患者知情同意',
    '患者家属沟通完成',
  ]) {
    assert.equal(
      res.redactedText.includes(preserved),
      true,
      `expected non-PII "${preserved}" to remain untouched:\n${res.redactedText}`,
    );
  }

  // Phone remains categorized as phone (not misclassified as gov-or-case-id)
  const phoneMatch = res.matches.find((m) => m.category === 'phone');
  assert.equal(phoneMatch?.count, 1);

  // Strict idempotence on re-run
  const second = evaluateLocalRedactionGate({ text: res.redactedText });
  assert.equal(second.redactedText, res.redactedText);
  assert.equal(second.changed, false);
  assert.equal(second.redactedCount, 0);
});
