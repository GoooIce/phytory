/**
 * Deterministic Local Redaction Gate Engine (ADR-0022, Spec #182, Ticket #185).
 *
 * Pure local synchronous redaction and raw binary/media attachment blocker
 * (zero network calls, zero external LLM invocation). Composes technical
 * secret/network/path redaction (`redactSensitiveText`) with domain-neutral
 * identity stripping, custom user terms, and inline `@path` / wired Reference
 * Source raw-media blocking so raw media stays local-only (`attachments = []`).
 */
import { REDACTED_PLACEHOLDER, redactSensitiveText } from './redaction.mjs';

export const LOCAL_REDACTION_GATE_SCHEMA_VERSION = 1;

export const LOCAL_REDACTION_PLACEHOLDERS = Object.freeze({
  'person-name': '[REDACTED_NAME]',
  'gov-or-case-id': '[REDACTED_ID]',
  phone: '[REDACTED_PHONE]',
  email: '[REDACTED_EMAIL]',
  'institution-header': '[REDACTED_HEADER]',
  'image-overlay-tag': '[REDACTED_TAG]',
  'custom-term': '[REDACTED_TERM]',
  secret: REDACTED_PLACEHOLDER,
  'auth-header': REDACTED_PLACEHOLDER,
  'private-network': REDACTED_PLACEHOLDER,
  'local-path': REDACTED_PLACEHOLDER,
});

export const LOCAL_REDACTION_CATEGORY_META = Object.freeze({
  'person-name': Object.freeze({ labelZh: '姓名', labelEn: 'Name' }),
  'gov-or-case-id': Object.freeze({ labelZh: '证件/编号', labelEn: 'ID / Record No.' }),
  phone: Object.freeze({ labelZh: '电话/手机', labelEn: 'Phone' }),
  email: Object.freeze({ labelZh: '电子邮箱', labelEn: 'Email' }),
  'institution-header': Object.freeze({ labelZh: '机构抬头', labelEn: 'Institution Header' }),
  'image-overlay-tag': Object.freeze({ labelZh: '角标/标头', labelEn: 'Overlay Tag' }),
  'custom-term': Object.freeze({ labelZh: '自定义屏蔽词', labelEn: 'Custom Term' }),
  'raw-media': Object.freeze({ labelZh: '原始媒体引用', labelEn: 'Raw Media Ref' }),
  secret: Object.freeze({ labelZh: '密钥/凭据', labelEn: 'Secret / Token' }),
  'auth-header': Object.freeze({ labelZh: '鉴权头/凭据', labelEn: 'Auth Credential' }),
  'private-network': Object.freeze({ labelZh: '内网地址', labelEn: 'Private Network' }),
  'local-path': Object.freeze({ labelZh: '本机路径', labelEn: 'Local Path' }),
});

const BLOCKED_COMPOUND_EXTENSIONS = Object.freeze(['.nii.gz']);

export const BLOCKED_RAW_MEDIA_EXTENSIONS = Object.freeze(new Set([
  // 2D raster & vector images
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff', '.heic', '.heif', '.avif', '.svg', '.ico',
  // Scientific / volumetric / raw document binaries
  '.dcm', '.dicom', '.nii', '.nii.gz', '.nrrd', '.mhd', '.mha', '.pdf',
  // 3D meshes & raw binary buffers
  '.glb', '.gltf', '.bin', '.obj', '.stl', '.ply', '.vtk',
  // Audio / video binaries
  '.mp4', '.mov', '.avi', '.mkv', '.webm', '.wav', '.mp3', '.m4a',
]));

const BLOCKED_MEDIA_MIME_PREFIXES = Object.freeze([
  'image/',
  'video/',
  'audio/',
  'model/',
]);

const BLOCKED_MEDIA_MIME_EXACT = Object.freeze(new Set([
  'application/pdf',
  'application/dicom',
  'application/octet-stream',
]));

const BLOCKED_MATERIAL_KINDS = Object.freeze(new Set(['image', 'pdf', 'media', 'binary', 'model3d']));
const BLOCKED_EXCERPT_KINDS = Object.freeze(new Set(['pdf-image', 'answer-image']));

const PLACEHOLDER_EXACT_RE = /^(?:<REDACTED>|\[REDACTED_[A-Z_]+\]|\[LOCAL_MEDIA_OMITTED:[a-z0-9._-]+\])$/;
const PLACEHOLDER_SEGMENT_RE = /(<REDACTED>|\[REDACTED_[A-Z_]+\]|\[LOCAL_MEDIA_OMITTED:[a-z0-9._-]+\])/g;
const EMAIL_PRECEDING_CHAR_RE = /[A-Za-z0-9._%+-]/;
const INLINE_MENTION_SCAN_RE = /@"([^"\n]+)"|@「([^「」\n]+)」|@([^\s@「」"'\n,，、。；;：:！？!?（）()[\]【】《》<>]+)/g;

const OVERLAY_TAG_LINE_RE =
  /(^|\n)([ \t]*(?:CornerTag|OverlayTag|ImageHeader|Watermark|Stamp|影像角标|图像角标|角标|水印|页眉标识)\s*[:：]\s*)([^\r\n]+)/gi;
const DATE_ID_STAMP_LINE_RE =
  /(^|\n)([ \t]*20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}[ \t]+(?:ID|NO\.?|编号|案号|档案号)[:：\s#.-]*[A-Za-z0-9_-]{3,}[^\r\n]*)/gim;

const INSTITUTION_HEADER_LINE_RE =
  /(^|\n)([ \t]*(?:所属机构|出具单位|来文单位|机构|单位|抬头|部门|中心|实验室|课题组|Institution|Organization|Department|Letterhead)\s*[:：]\s*)([^\r\n]+)/gi;

const PERSON_NAME_FIELD_RE =
  /((?:姓名|联系人|报告人|当事人|负责人|签发人|经办人|参与者|Full\s*Name|Contact\s*Name|Participant\s*Name|Name)\s*[:：]\s*)([^\r\n,，;；|｜/／\t]+?)(?=\s+(?:证件号|身份证|编号|档案号|案号|记录号|样本编号|学号|工号|[\u4e00-\u9fff]{1,3}号(?:码)?|电话|手机|联系电话|座机|邮箱|电子邮箱|机构|单位|部门|(?:ID|MRN|Case|Record|Subject|Member|Order|Badge|Tel|Phone|Mobile|Email|Department|Institution)\b)|\s+\[LOCAL_MEDIA_OMITTED:|\s+@|\s*[,，;；|｜/／\t\r\n]|$)/gi;

const CHINESE_ROLE_HONORIFIC_NAME_RE =
  /((?:受试者|参与者|当事人|联系人|来访者|申报人|患者|客户|成员|访客)\s*)([\u4e00-\u9fff]{1,3}(?:女士|先生|小姐|同志|某))/g;

const CHINESE_ROLE_BARE_NAME_RE =
  /((?:受试者|参与者|当事人|联系人|患者)\s*)([\u4e00-\u9fff]{2,3})(?=[，,。；;：:（）()\s]|$)/g;

const CHINESE_ROLE_NON_NAME_WORDS = Object.freeze(new Set([
  '本人', '家属', '信息', '资料', '病史', '情况', '报告', '记录', '数据', '隐私',
  '沟通', '宣教', '随访', '教育', '样本', '群体', '队列', '列表', '同意', '知情',
  '无明显', '既往',
  // Common field labels & neutral prose nouns that follow a role prefix before punctuation
  '姓名', '名字', '编号', '号码', '证件', '电话', '手机', '邮箱', '地址', '年龄',
  '性别', '主诉', '现病史', '既往史', '家族史', '诊断', '评估', '检查', '检验', '影像',
  '摘要', '结论', '结果', '建议', '方案', '解说', '说明', '手册', '带走', '视角', '模式',
]));

const RESIDENT_ID_18_RE =
  /(?<![0-9A-Za-z])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[0-9Xx](?![0-9A-Za-z])/g;

const LABELED_ID_RE =
  /((?:证件号码|证件号|身份证号码|身份证号|身份证|档案号|案号|记录号|样本编号|编号|学号|工号|护照号|MRN(?:\s*(?:No\.?|#))?|Subject\s*(?:ID|No\.?|#)|Member\s*(?:ID|No\.?|#)|Order\s*(?:ID|No\.?|#)|Record\s*(?:ID|No\.?|#)|Case\s*(?:ID|No\.?|#)|Badge\s*(?:ID|No\.?)|ID\s*(?:No\.?|Number|#)?)\s*(?:[:：#]\s*|\s+))((?=[A-Za-z0-9_.-]*\d)[A-Za-z0-9][A-Za-z0-9_.-]{2,31})\b/gi;

const CHINESE_COMPACT_LABELED_ID_RE =
  /([\u4e00-\u9fff]{1,3}号(?:码)?\s*(?:[:：#]\s*)?)((?=[A-Za-z0-9_.-]*\d)(?:[A-Za-z]{1,6}[-_.]?\d{4,}|\d{6,})[A-Za-z0-9_.-]*)/g;

const CHINESE_PHONE_LABEL_SUFFIX_RE = /(?:手机|电话|座机|传真|分机)号(?:码)?\s*[:：#]?\s*$/;

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

const LABELED_PHONE_RE =
  /((?:联系电话|手机号码|手机号|手机|电话|座机|Mobile|Phone|Tel)\s*[:：]\s*)(\+?[\d][\d\s()-]{6,21}\d)/gi;
const MOBILE_PHONE_RE =
  /(?<!\d)(?:\+?86[\s-]?)?1[3-9]\d(?:[\s-]?\d{4}){2}(?!\d)/g;
const LANDLINE_PHONE_RE =
  /(?<!\d)0\d{2,3}-\d{7,8}(?:-\d{1,6})?(?!\d)/g;

export const DEFAULT_AUDIENCE_EXPORT_OPTIONS = Object.freeze({
  includeRedactedMedia: false,
});

export class LocalRedactionGateError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LocalRedactionGateError';
    this.code = code;
  }
}

function escapeRegExp(literal) {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isAlreadyPlaceholder(value) {
  if (typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  return PLACEHOLDER_EXACT_RE.test(trimmed);
}

function incrementCount(counts, category, delta = 1) {
  if (delta <= 0) return;
  counts.set(category, (counts.get(category) ?? 0) + delta);
}

function applyPatternOutsidePlaceholders(text, re, category, replacer, counts) {
  let localCount = 0;
  const parts = text.split(PLACEHOLDER_SEGMENT_RE);
  for (let i = 0; i < parts.length; i += 2) {
    const chunk = parts[i];
    if (!chunk) continue;
    parts[i] = chunk.replace(re, (...args) => {
      const out = replacer(...args);
      if (out !== args[0]) {
        localCount += 1;
      }
      return out;
    });
  }
  if (localCount > 0) {
    incrementCount(counts, category, localCount);
  }
  return parts.join('');
}

function applyPattern(text, re, category, replacer, counts) {
  let localCount = 0;
  const next = text.replace(re, (...args) => {
    const out = replacer(...args);
    if (out !== args[0]) {
      localCount += 1;
    }
    return out;
  });
  if (localCount > 0) {
    incrementCount(counts, category, localCount);
  }
  return next;
}

function extractNormalizedExtension(pathOrName) {
  if (typeof pathOrName !== 'string') return null;
  const trimmed = pathOrName.trim().replace(/[?#].*$/, '').replace(/\\+/g, '/');
  if (!trimmed) return null;
  const base = trimmed.split('/').pop() || '';
  const lower = base.toLowerCase();
  for (const compound of BLOCKED_COMPOUND_EXTENSIONS) {
    if (lower.endsWith(compound) && lower.length > compound.length) {
      return compound;
    }
  }
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === lower.length - 1) return null;
  return lower.slice(dotIdx);
}

function normalizeExtToken(ext) {
  const clean = String(ext || '')
    .trim()
    .toLowerCase()
    .replace(/^\.+/, '')
    .replace(/[^a-z0-9._-]/g, '');
  return clean || 'binary';
}

export function formatLocalMediaOmittedPlaceholder(ext) {
  return `[LOCAL_MEDIA_OMITTED:${normalizeExtToken(ext)}]`;
}

export function isBlockedRawMediaPath(pathOrName, mimeType = '', kindHint = '') {
  const ext = extractNormalizedExtension(pathOrName);
  if (ext && BLOCKED_RAW_MEDIA_EXTENSIONS.has(ext)) {
    return {
      blocked: true,
      extension: normalizeExtToken(ext),
      reason: `blocked-extension:${ext}`,
    };
  }
  const normalizedMime = typeof mimeType === 'string' ? mimeType.trim().toLowerCase() : '';
  if (
    normalizedMime
    && (BLOCKED_MEDIA_MIME_EXACT.has(normalizedMime)
      || BLOCKED_MEDIA_MIME_PREFIXES.some((prefix) => normalizedMime.startsWith(prefix)))
  ) {
    const mimeExt = normalizedMime.includes('/') ? normalizedMime.split('/')[1].split('+')[0] : 'binary';
    return {
      blocked: true,
      extension: normalizeExtToken(ext || mimeExt),
      reason: `blocked-mime:${normalizedMime}`,
    };
  }
  const normalizedKind = typeof kindHint === 'string' ? kindHint.trim().toLowerCase() : '';
  if (
    normalizedKind
    && (BLOCKED_MATERIAL_KINDS.has(normalizedKind) || BLOCKED_EXCERPT_KINDS.has(normalizedKind))
  ) {
    return {
      blocked: true,
      extension: normalizeExtToken(ext || (normalizedKind.includes('pdf') ? 'pdf' : 'image')),
      reason: `blocked-kind:${normalizedKind}`,
    };
  }
  return {
    blocked: false,
    extension: ext ? normalizeExtToken(ext) : null,
    reason: null,
  };
}

export function formatLocalRedactionCategoryLabel(category, locale = 'zh') {
  const meta = LOCAL_REDACTION_CATEGORY_META[category];
  if (!meta) return String(category);
  return locale === 'en' ? meta.labelEn : meta.labelZh;
}

function normalizeExtraTerms(rawTerms) {
  if (!Array.isArray(rawTerms)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawTerms) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (isAlreadyPlaceholder(trimmed)) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  out.sort((a, b) => b.length - a.length);
  return out;
}

function stripWiredSourceMentionsFromText(text, source, placeholder, counts) {
  let next = text;
  const candidates = new Set();
  for (const raw of [source.workspacePath, source.persistedPath, source.path]) {
    if (typeof raw === 'string' && raw.trim()) {
      const normalized = raw.trim().replaceAll('\\', '/');
      candidates.add(`@${normalized}`);
      candidates.add(`@"${normalized}"`);
    }
  }
  if (typeof source.mention === 'string' && source.mention.trim()) {
    candidates.add(source.mention.trim());
  }
  for (const title of [source.title, source.name]) {
    if (typeof title === 'string' && title.trim()) {
      candidates.add(`@「${title.trim()}」`);
    }
  }
  const ordered = [...candidates].sort((a, b) => b.length - a.length);
  for (const needle of ordered) {
    if (!needle || !next.includes(needle)) continue;
    const re = new RegExp(escapeRegExp(needle), 'g');
    next = applyPatternOutsidePlaceholders(next, re, 'raw-media', () => placeholder, counts);
  }
  return next;
}

/**
 * Evaluate the deterministic Local Redaction Gate against draft/outgoing text,
 * inline `@path` mentions, and wired Reference Sources / image excerpts.
 */
export function evaluateLocalRedactionGate(input = {}) {
  const originalText = typeof input.text === 'string' ? input.text : '';
  const workspacePath = typeof input.workspacePath === 'string' && input.workspacePath.trim()
    ? input.workspacePath.trim()
    : undefined;
  const wiredSources = Array.isArray(input.wiredSources) ? input.wiredSources : [];
  const inlineMentions = Array.isArray(input.inlineMentions) ? input.inlineMentions : [];
  const extraTerms = normalizeExtraTerms(input.extraTerms);

  const counts = new Map();
  const blockedAttachments = [];
  const blockedAttachmentKeys = new Set();
  const blockedSourceNodeIds = [];
  const blockedSourceNodeIdSet = new Set();

  const recordBlockedAttachment = (entry) => {
    const key = `${entry.source}:${entry.nodeId ?? ''}:${entry.path.toLowerCase()}`;
    if (blockedAttachmentKeys.has(key)) return;
    blockedAttachmentKeys.add(key);
    blockedAttachments.push(entry);
  };

  let text = originalText;

  // 1. Scan & replace blocked inline `@path` / `@"path with spaces"` / `@「path or title」` raw media mentions
  if (text.includes('@')) {
    text = text.replace(INLINE_MENTION_SCAN_RE, (fullMatch, quotedPath, cornerQuotedPath, barePath, offset) => {
      if (offset > 0 && EMAIL_PRECEDING_CHAR_RE.test(text[offset - 1])) {
        return fullMatch;
      }
      const rawPath = (quotedPath ?? cornerQuotedPath ?? barePath ?? '').trim();
      if (!rawPath) return fullMatch;
      const check = isBlockedRawMediaPath(rawPath);
      if (!check.blocked) return fullMatch;
      const normalizedPath = rawPath.replaceAll('\\', '/');
      const placeholder = formatLocalMediaOmittedPlaceholder(check.extension);
      incrementCount(counts, 'raw-media', 1);
      recordBlockedAttachment({
        source: 'inline-mention',
        path: normalizedPath,
        displayName: normalizedPath.split('/').pop() || normalizedPath,
        extension: check.extension,
        placeholder,
        reason: check.reason,
      });
      return placeholder;
    });
  }

  // 1b. Check any explicit inlineMentions list supplied by caller
  for (const rawMention of inlineMentions) {
    if (typeof rawMention !== 'string' || !rawMention.trim()) continue;
    const cleaned = rawMention.trim().replace(/^@(?:"|「)?|(?:"|」)?$/g, '');
    const check = isBlockedRawMediaPath(cleaned);
    if (!check.blocked) continue;
    const normalizedPath = cleaned.replaceAll('\\', '/');
    const placeholder = formatLocalMediaOmittedPlaceholder(check.extension);
    recordBlockedAttachment({
      source: 'inline-mention',
      path: normalizedPath,
      displayName: normalizedPath.split('/').pop() || normalizedPath,
      extension: check.extension,
      placeholder,
      reason: check.reason,
    });
    const mentionNeedle = rawMention.trim().startsWith('@') ? rawMention.trim() : `@${normalizedPath}`;
    if (text.includes(mentionNeedle)) {
      text = applyPatternOutsidePlaceholders(
        text,
        new RegExp(escapeRegExp(mentionNeedle), 'g'),
        'raw-media',
        () => placeholder,
        counts,
      );
    }
  }

  // 2. Scan wired Reference Sources & image Source Excerpts
  for (const src of wiredSources) {
    if (!src || typeof src !== 'object') continue;
    const candidatePath = (
      (typeof src.workspacePath === 'string' && src.workspacePath.trim())
      || (typeof src.persistedPath === 'string' && src.persistedPath.trim())
      || (typeof src.path === 'string' && src.path.trim())
      || (typeof src.title === 'string' && src.title.trim())
      || (typeof src.name === 'string' && src.name.trim())
      || ''
    );
    const kindHint = src.excerptKind || src.materialKind || src.kind || '';
    const check = isBlockedRawMediaPath(candidatePath, src.mimeType || '', kindHint);
    if (!check.blocked) continue;
    const normalizedPath = candidatePath.replaceAll('\\', '/');
    const displayName = (
      (typeof src.title === 'string' && src.title.trim())
      || (typeof src.name === 'string' && src.name.trim())
      || normalizedPath.split('/').pop()
      || normalizedPath
    );
    const placeholder = formatLocalMediaOmittedPlaceholder(check.extension);
    const nodeId = typeof src.nodeId === 'string' && src.nodeId.trim() ? src.nodeId.trim() : undefined;
    if (nodeId && !blockedSourceNodeIdSet.has(nodeId)) {
      blockedSourceNodeIdSet.add(nodeId);
      blockedSourceNodeIds.push(nodeId);
    }
    recordBlockedAttachment({
      source: 'wired-source',
      ...(nodeId ? { nodeId } : {}),
      path: normalizedPath || displayName,
      displayName,
      extension: check.extension,
      placeholder,
      reason: check.reason,
    });
    text = stripWiredSourceMentionsFromText(text, src, placeholder, counts);
  }

  // 3. Technical secrets, auth headers, private networks, local paths via redaction.mjs
  const tech = redactSensitiveText(text, workspacePath ? { workspacePath } : {});
  text = tech.text;
  for (const entry of tech.matches) {
    incrementCount(counts, entry.category, entry.count);
  }

  // 4. Image overlay / corner-tag / stamp header lines
  text = applyPattern(
    text,
    OVERLAY_TAG_LINE_RE,
    'image-overlay-tag',
    (match, leading, prefix, value) => {
      if (isAlreadyPlaceholder(value)) return match;
      return `${leading}${prefix}${LOCAL_REDACTION_PLACEHOLDERS['image-overlay-tag']}`;
    },
    counts,
  );
  text = applyPattern(
    text,
    DATE_ID_STAMP_LINE_RE,
    'image-overlay-tag',
    (match, leading, body) => {
      if (isAlreadyPlaceholder(body)) return match;
      return `${leading}${LOCAL_REDACTION_PLACEHOLDERS['image-overlay-tag']}`;
    },
    counts,
  );

  // 5. Institution / organization / department letterhead lines
  text = applyPattern(
    text,
    INSTITUTION_HEADER_LINE_RE,
    'institution-header',
    (match, leading, prefix, value) => {
      if (isAlreadyPlaceholder(value)) return match;
      return `${leading}${prefix}${LOCAL_REDACTION_PLACEHOLDERS['institution-header']}`;
    },
    counts,
  );

  // 6. Labeled person-name fields and Chinese role/salutation-prefixed names
  text = applyPattern(
    text,
    PERSON_NAME_FIELD_RE,
    'person-name',
    (match, prefix, value) => {
      if (isAlreadyPlaceholder(value)) return match;
      return `${prefix}${LOCAL_REDACTION_PLACEHOLDERS['person-name']}`;
    },
    counts,
  );
  text = applyPatternOutsidePlaceholders(
    text,
    CHINESE_ROLE_HONORIFIC_NAME_RE,
    'person-name',
    (match, prefix, value) => {
      if (isAlreadyPlaceholder(value)) return match;
      return `${prefix}${LOCAL_REDACTION_PLACEHOLDERS['person-name']}`;
    },
    counts,
  );
  text = applyPatternOutsidePlaceholders(
    text,
    CHINESE_ROLE_BARE_NAME_RE,
    'person-name',
    (match, prefix, value) => {
      if (isAlreadyPlaceholder(value) || CHINESE_ROLE_NON_NAME_WORDS.has(value)) return match;
      return `${prefix}${LOCAL_REDACTION_PLACEHOLDERS['person-name']}`;
    },
    counts,
  );

  // 7. Resident ID (18-digit) and labeled record/case/badge/gov IDs (including compact no-colon Chinese X号 IDs)
  text = applyPatternOutsidePlaceholders(
    text,
    RESIDENT_ID_18_RE,
    'gov-or-case-id',
    () => LOCAL_REDACTION_PLACEHOLDERS['gov-or-case-id'],
    counts,
  );
  text = applyPattern(
    text,
    LABELED_ID_RE,
    'gov-or-case-id',
    (match, prefix, value) => {
      if (isAlreadyPlaceholder(value)) return match;
      return `${prefix}${LOCAL_REDACTION_PLACEHOLDERS['gov-or-case-id']}`;
    },
    counts,
  );
  text = applyPatternOutsidePlaceholders(
    text,
    CHINESE_COMPACT_LABELED_ID_RE,
    'gov-or-case-id',
    (match, prefix, value) => {
      if (isAlreadyPlaceholder(value) || CHINESE_PHONE_LABEL_SUFFIX_RE.test(prefix)) return match;
      return `${prefix}${LOCAL_REDACTION_PLACEHOLDERS['gov-or-case-id']}`;
    },
    counts,
  );

  // 8. Email addresses
  text = applyPatternOutsidePlaceholders(
    text,
    EMAIL_RE,
    'email',
    () => LOCAL_REDACTION_PLACEHOLDERS.email,
    counts,
  );

  // 9. Phone numbers (labeled, mobile, landline)
  text = applyPattern(
    text,
    LABELED_PHONE_RE,
    'phone',
    (match, prefix, value) => {
      if (isAlreadyPlaceholder(value)) return match;
      return `${prefix}${LOCAL_REDACTION_PLACEHOLDERS.phone}`;
    },
    counts,
  );
  text = applyPatternOutsidePlaceholders(
    text,
    MOBILE_PHONE_RE,
    'phone',
    () => LOCAL_REDACTION_PLACEHOLDERS.phone,
    counts,
  );
  text = applyPatternOutsidePlaceholders(
    text,
    LANDLINE_PHONE_RE,
    'phone',
    () => LOCAL_REDACTION_PLACEHOLDERS.phone,
    counts,
  );

  // 10. Custom user terms (applied outside existing placeholders)
  for (const term of extraTerms) {
    const termRe = new RegExp(escapeRegExp(term), 'gi');
    text = applyPatternOutsidePlaceholders(
      text,
      termRe,
      'custom-term',
      () => LOCAL_REDACTION_PLACEHOLDERS['custom-term'],
      counts,
    );
  }

  const matches = [...counts.entries()].map(([category, count]) => ({
    category,
    count,
    labelZh: formatLocalRedactionCategoryLabel(category, 'zh'),
    labelEn: formatLocalRedactionCategoryLabel(category, 'en'),
  }));
  const redactedCount = matches.reduce((sum, entry) => sum + entry.count, 0);
  const changed = text !== originalText || blockedAttachments.length > 0;

  const summaryZh = matches.length > 0
    ? matches.map((m) => `${m.labelZh} ×${m.count}`).join(' · ')
    : (blockedAttachments.length > 0
      ? `已阻断 ${blockedAttachments.length} 项原始媒体入模`
      : '未命中预设脱敏规则');
  const summaryEn = matches.length > 0
    ? matches.map((m) => `${m.labelEn} ×${m.count}`).join(' · ')
    : (blockedAttachments.length > 0
      ? `${blockedAttachments.length} raw media item(s) kept local-only`
      : 'No preset sensitive patterns matched');

  return {
    schemaVersion: LOCAL_REDACTION_GATE_SCHEMA_VERSION,
    originalText,
    redactedText: text,
    changed,
    redactedCount,
    matches,
    blockedAttachments,
    blockedSourceNodeIds,
    attachments: [],
    appliedExtraTerms: extraTerms,
    summaryZh,
    summaryEn,
  };
}

/**
 * Defense-in-depth fail-closed assertion for low-level turn dispatchers.
 * Prevents any programmatic bypass of human confirmation or attachment stripping.
 */
export function assertRedactionGateConfirmed({
  required = false,
  confirmed = false,
  attachments = [],
} = {}) {
  if (!required) return;
  if (confirmed !== true) {
    throw new LocalRedactionGateError(
      'LOCAL_REDACTION_GATE_UNCONFIRMED',
      '本地前置脱敏门禁尚未完成人工预览确认，已 fail-closed 阻断发往模型或技能路由器。',
    );
  }
  if (Array.isArray(attachments) && attachments.length > 0) {
    throw new LocalRedactionGateError(
      'LOCAL_REDACTION_GATE_ATTACHMENTS_FORBIDDEN',
      '本地前置脱敏门禁要求原始附件仅本机展示、绝不入模（attachments 必须为空）。',
    );
  }
}

/**
 * Normalize audience-facing export media policy (ADR-0022 §4):
 * - Raw unredacted 2D media is NEVER included (`includeRawUnredactedMedia: false`).
 * - Redacted 2D media defaults to excluded (`includeRedactedMedia: false`) unless explicitly opted in.
 */
export function resolveAudienceExportMediaPolicy(options = {}) {
  return {
    includeRedactedMedia: options?.includeRedactedMedia === true,
    includeRawUnredactedMedia: false,
  };
}

/**
 * Filter export candidate items according to audience export media policy.
 * Non-media items pass through; 2D/raw media items are excluded by default and
 * require BOTH `item.redacted === true` AND `{ includeRedactedMedia: true }`.
 */
export function filterAudienceExportMedia(items = [], options = {}) {
  const policy = resolveAudienceExportMediaPolicy(options);
  const included = [];
  const excluded = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item !== 'object') continue;
    const check = isBlockedRawMediaPath(
      item.path || item.name || '',
      item.mimeType || '',
      item.kind || '',
    );
    if (!check.blocked) {
      included.push(item);
      continue;
    }
    if (policy.includeRedactedMedia && item.redacted === true) {
      included.push(item);
    } else {
      excluded.push(item);
    }
  }
  return { policy, included, excluded };
}
