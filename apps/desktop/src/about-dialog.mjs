/**
 * Pure zero-dependency native About dialog & sanitized diagnostics builder (ADR-0031 §7).
 *
 * Strictly formats allowlisted version, contract, Base Managed Runtime (Python 3.13 & Forma CLI),
 * run mode, and MIT + THIRD_PARTY_NOTICES.md license summary without exposing private filesystem
 * paths or credentials.
 */
import {
  DESKTOP_APP_DISPLAY_NAME_ZH,
  DESKTOP_APP_NAME,
  DESKTOP_HOST_CONTRACT_VERSION,
  DESKTOP_PYTHON_MINOR,
} from '../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { DESKTOP_RELEASES_URL, normalizeMenuLocale } from './menu.mjs';

export const ABOUT_DIALOG_BUTTONS = Object.freeze({
  OK: 0,
  COPY_DIAGNOSTICS: 1,
  OPEN_RELEASES: 2,
});

const SAFE_VERSION_RE = /^[0-9][0-9A-Za-z._+-]{0,31}$/;
const SAFE_MODE_RE = /^[a-z][a-z0-9-]{0,31}$/;
const SAFE_COMMIT_RE = /^[0-9a-f]{7,40}$/i;
const SAFE_PLATFORM_RE = /^[a-z0-9_-]{1,24}$/i;

const PYTHON_MODE_LABELS = Object.freeze({
  zh: Object.freeze({
    bundled: '内置随包',
    'dev-venv': '开发虚拟环境',
    'dev-env': '开发环境指定',
    'system-fallback': '系统回退',
  }),
  en: Object.freeze({
    bundled: 'bundled',
    'dev-venv': 'dev-venv',
    'dev-env': 'dev-env',
    'system-fallback': 'system-fallback',
  }),
});

const FORMA_MODE_LABELS = Object.freeze({
  zh: Object.freeze({
    bundled: '内置随包',
    'dev-bundled': '开发构建随包',
    'dev-env': '开发环境指定',
    'system-path': '系统 PATH',
    unavailable: '不可用',
  }),
  en: Object.freeze({
    bundled: 'bundled',
    'dev-bundled': 'dev-bundled',
    'dev-env': 'dev-env',
    'system-path': 'system-path',
    unavailable: 'unavailable',
  }),
});

function sanitizeToken(raw, pattern, fallback = null) {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed || !pattern.test(trimmed)) return fallback;
  return trimmed;
}

function formatPythonStatus(pythonRuntime, fallbackMinor, locale) {
  const minor = sanitizeToken(pythonRuntime?.pythonMinor, SAFE_VERSION_RE) ?? fallbackMinor;
  if (!pythonRuntime || typeof pythonRuntime !== 'object') {
    return {
      detail: locale === 'en' ? `Python ${minor} (not initialized)` : `Python ${minor}（尚未就绪）`,
      diagnostic: `Python ${minor} (mode=uninitialized)`,
    };
  }
  const version = sanitizeToken(pythonRuntime.pythonVersion, SAFE_VERSION_RE) ?? minor;
  const mode = sanitizeToken(pythonRuntime.mode, SAFE_MODE_RE, 'unknown');
  const localizedMode = PYTHON_MODE_LABELS[locale][mode] ?? mode;
  return {
    detail: locale === 'en' ? `Python ${version} (${localizedMode})` : `Python ${version}（${localizedMode}）`,
    diagnostic: `Python ${version} (mode=${mode})`,
  };
}

function formatFormaStatus(formaRuntime, locale) {
  if (!formaRuntime || typeof formaRuntime !== 'object') {
    return {
      detail: locale === 'en' ? 'Not initialized' : '尚未就绪',
      diagnostic: 'available=false, mode=uninitialized',
    };
  }
  const available = Boolean(formaRuntime.available);
  const mode = sanitizeToken(formaRuntime.mode, SAFE_MODE_RE, available ? 'unknown' : 'unavailable');
  const version = sanitizeToken(formaRuntime.version, SAFE_VERSION_RE);
  const commit = sanitizeToken(formaRuntime.commit, SAFE_COMMIT_RE);
  const shortCommit = commit ? commit.slice(0, 7) : null;
  const localizedMode = FORMA_MODE_LABELS[locale][mode] ?? mode;

  if (!available) {
    return {
      detail: locale === 'en' ? `Unavailable (${localizedMode})` : `不可用（${localizedMode}）`,
      diagnostic: `available=false, mode=${mode}`,
    };
  }

  const versionPartZh = version ? `v${version}` : '版本未知';
  const versionPartEn = version ? `v${version}` : 'version unknown';
  const detail = locale === 'en'
    ? `Available · ${versionPartEn} (${localizedMode})`
    : `可用 · ${versionPartZh}（${localizedMode}）`;

  const diagParts = ['available=true'];
  if (version) diagParts.push(`version=${version}`);
  if (shortCommit) diagParts.push(`commit=${shortCommit}`);
  diagParts.push(`mode=${mode}`);
  return {
    detail,
    diagnostic: diagParts.join(', '),
  };
}

export function buildDesktopAboutDialogContent({
  locale = 'zh',
  appVersion = '0.0.0',
  hostContractVersion = DESKTOP_HOST_CONTRACT_VERSION,
  pythonMinor = DESKTOP_PYTHON_MINOR,
  pythonRuntime = null,
  formaRuntime = null,
  safeMode = false,
  platform = process.platform,
  arch = process.arch,
  electronVersion = process.versions?.electron ?? null,
} = {}) {
  const effectiveLocale = normalizeMenuLocale(locale);
  const safeAppVersion = sanitizeToken(appVersion, SAFE_VERSION_RE, '0.0.0');
  const safeHostContract = sanitizeToken(hostContractVersion, SAFE_VERSION_RE, DESKTOP_HOST_CONTRACT_VERSION);
  const safePythonMinor = sanitizeToken(pythonMinor, SAFE_VERSION_RE, DESKTOP_PYTHON_MINOR);
  const safePlatform = sanitizeToken(platform, SAFE_PLATFORM_RE, 'unknown');
  const safeArch = sanitizeToken(arch, SAFE_PLATFORM_RE, 'unknown');
  const safeElectron = sanitizeToken(electronVersion, SAFE_VERSION_RE);
  const isSafeMode = Boolean(safeMode);

  const pythonStatus = formatPythonStatus(pythonRuntime, safePythonMinor, effectiveLocale);
  const formaStatus = formatFormaStatus(formaRuntime, effectiveLocale);

  const isEn = effectiveLocale === 'en';
  const title = isEn ? `About ${DESKTOP_APP_NAME}` : `关于 ${DESKTOP_APP_DISPLAY_NAME_ZH}`;
  const message = isEn
    ? `${DESKTOP_APP_NAME} v${safeAppVersion}`
    : `${DESKTOP_APP_DISPLAY_NAME_ZH} v${safeAppVersion}`;

  const runModeDetail = isSafeMode
    ? (isEn
      ? 'Safe Mode (external Domain Packs temporarily disabled)'
      : '安全模式（外部领域包已临时停用）')
    : (isEn ? 'Regular Mode' : '常规模式');

  const detailLines = isEn
    ? [
        `Host Contract: hostContractVersion ${safeHostContract}`,
        `Run Mode: ${runModeDetail}`,
        `Base Managed Runtime — Python: ${pythonStatus.detail}`,
        `Base Managed Runtime — Forma CLI: ${formaStatus.detail}`,
        'License: MIT base workbench; standalone aggregated third-party components (including standalone Forma CLI) and full notices are documented in THIRD_PARTY_NOTICES.md.',
      ]
    : [
        `宿主契约版本：hostContractVersion ${safeHostContract}`,
        `当前运行模式：${runModeDetail}`,
        `底座受管运行时 — Python：${pythonStatus.detail}`,
        `底座受管运行时 — Forma CLI：${formaStatus.detail}`,
        '许可协议：MIT 基础工作台；随包独立聚合第三方组件（含独立命令行工具 Forma CLI）及完整声明见 THIRD_PARTY_NOTICES.md。',
      ];

  const buttons = isEn
    ? ['OK', 'Copy Diagnostic Info', 'Open GitHub Releases']
    : ['确定', '复制诊断信息', '打开 GitHub Releases'];

  const platformLine = safeElectron
    ? `${safePlatform}/${safeArch} (Electron ${safeElectron})`
    : `${safePlatform}/${safeArch}`;

  const diagnosticText = [
    `${DESKTOP_APP_NAME} Diagnostic Summary`,
    `App: ${DESKTOP_APP_DISPLAY_NAME_ZH} v${safeAppVersion}`,
    `Host Contract: hostContractVersion ${safeHostContract}`,
    `Run Mode: ${isSafeMode ? 'safe-mode' : 'regular'}`,
    `Platform: ${platformLine}`,
    `Base Managed Runtime (Python): ${pythonStatus.diagnostic}`,
    `Base Managed Runtime (Forma CLI): ${formaStatus.diagnostic}`,
    'License: MIT base; standalone aggregated third-party notices in THIRD_PARTY_NOTICES.md',
  ].join('\n');

  return Object.freeze({
    messageBoxOptions: Object.freeze({
      type: 'info',
      title,
      message,
      detail: detailLines.join('\n'),
      buttons: Object.freeze(buttons),
      defaultId: ABOUT_DIALOG_BUTTONS.OK,
      cancelId: ABOUT_DIALOG_BUTTONS.OK,
    }),
    diagnosticText,
    releasesUrl: DESKTOP_RELEASES_URL,
  });
}
