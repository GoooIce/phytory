import { useEffect, useState } from 'react';
import {
  MAX_TIMELINE_RETENTION_DAYS,
  MIN_TIMELINE_RETENTION_DAYS,
  type TimelineMemoryStatusSnapshot,
  type TimelineSelectableApp,
} from '../../../../packages/workbench-protocols/src/timeline-memory-contract.mjs';
import type { HostEnvironmentPort } from '../../lib/host-environment-port.ts';
import type { WorkbenchLocale } from '../../lib/settings.ts';
import {
  formatTimelineBytes,
  useTimelineMemoryController,
} from '../../lib/settings-slices/timeline-memory-slice.ts';

const MB = 1024 * 1024;
const GB = 1024 * MB;

const MAX_BYTES_PRESETS: ReadonlyArray<{ bytes: number; label: string }> = [
  { bytes: 128 * MB, label: '128 MB' },
  { bytes: 256 * MB, label: '256 MB' },
  { bytes: 512 * MB, label: '512 MB' },
  { bytes: 1 * GB, label: '1.0 GB' },
  { bytes: 2 * GB, label: '2.0 GB' },
  { bytes: 5 * GB, label: '5.0 GB' },
];

export function DesktopTimelineMemorySection({
  focused = false,
  locale = 'zh',
  env,
  initialStatus,
  initialSelectableApps,
}: {
  focused?: boolean;
  locale?: WorkbenchLocale;
  env?: HostEnvironmentPort;
  initialStatus?: TimelineMemoryStatusSnapshot;
  initialSelectableApps?: readonly TimelineSelectableApp[];
}) {
  const { snapshot, controller } = useTimelineMemoryController(env, {
    initialStatus,
    initialSelectableApps,
    locale,
  });
  const isEn = locale === 'en';
  const { status, selectableApps, loading, saving, clearing, error, notice } = snapshot;
  const { stats, whitelist, retentionDays, maxBytes, enabled, capturing, safeMode } = status;

  const [manualAppInput, setManualAppInput] = useState('');
  const [retentionDraft, setRetentionDraft] = useState<string>(String(retentionDays));
  const [maxBytesDraft, setMaxBytesDraft] = useState<number>(maxBytes);
  const [clearAppTarget, setClearAppTarget] = useState<string>(stats.apps[0]?.appName ?? whitelist[0] ?? '');
  const [clearRangeHours, setClearRangeHours] = useState<number>(24);

  useEffect(() => {
    setRetentionDraft(String(retentionDays));
  }, [retentionDays]);

  useEffect(() => {
    setMaxBytesDraft(maxBytes);
  }, [maxBytes]);

  const busy = loading || saving || clearing;
  const whitelistLower = new Set(whitelist.map((item) => item.toLowerCase()));
  const unwhitelistedDetected = selectableApps.filter((app) => !whitelistLower.has(app.appName.toLowerCase()));
  const clearableApps = Array.from(new Set([
    ...stats.apps.map((item) => item.appName),
    ...whitelist,
  ]));
  const effectiveClearApp = clearAppTarget || clearableApps[0] || '';

  const statusTag = safeMode
    ? (isEn ? 'Safe Mode' : '安全模式已禁用')
    : capturing
      ? (isEn ? 'Capturing' : '白名单采集中')
      : enabled
        ? (isEn ? 'Idle (empty whitelist)' : '已启用（白名单为空）')
        : (isEn ? 'Off' : '已关闭');

  const handleAddManualApp = () => {
    const trimmed = manualAppInput.trim();
    if (!trimmed) return;
    setManualAppInput('');
    void controller.addWhitelistApp(trimmed);
  };

  const handleSaveQuota = () => {
    const parsedDays = Number.parseInt(retentionDraft, 10);
    void controller.updateQuota({
      ...(Number.isFinite(parsedDays) ? { retentionDays: parsedDays } : {}),
      maxBytes: maxBytesDraft,
    });
  };

  const handleClearRecentRange = () => {
    const now = env ? env.runtime.now().getTime() : Date.now();
    const startIso = new Date(now - clearRangeHours * 3600 * 1000).toISOString();
    const endIso = new Date(now).toISOString();
    void controller.clearByTimeRange({ startTime: startIso, endTime: endIso });
  };

  const quotaOptions = MAX_BYTES_PRESETS.some((item) => item.bytes === maxBytesDraft)
    ? MAX_BYTES_PRESETS
    : [...MAX_BYTES_PRESETS, { bytes: maxBytesDraft, label: formatTimelineBytes(maxBytesDraft) }].sort(
        (a, b) => a.bytes - b.bytes,
      );

  return (
    <section
      className="wb-settings-card"
      data-settings-section="desktop-timeline-memory"
      data-settings-focused={focused ? 'true' : undefined}
      tabIndex={focused ? -1 : undefined}
    >
      <div className="wb-settings-card-head">
        <h2>{isEn ? 'Desktop Timeline Memory' : '桌面时间轴记忆'}</h2>
        <span className="wb-auto-title-audit-tag" data-timeline-status-badge="">
          {statusTag}
        </span>
      </div>

      <p className="wb-settings-note">
        {isEn
          ? 'Stored strictly inside your OS-isolated private directory (0o700/0o600), completely separate from workspace .phytory/ folders, canvas exports, and handoff packets. Captures AX text first with native offline OCR fallback and sparse visual-change keyframes.'
          : '全部索引与稀疏关键帧仅存入独立于所有工作区的本机私有目录（0o700 / 0o600），绝不写入任何 .phytory/ 目录，也不随画布导出或便携交接包带出。采用 AX 树优先 + 系统原生离线 OCR 兜底。'}
      </p>

      <dl className="wb-settings-kv" data-timeline-stats-kv="">
        <dt>{isEn ? 'Indexed entries' : '当前索引条数'}</dt>
        <dd data-timeline-entry-count="">{stats.entryCount}</dd>
        <dt>{isEn ? 'Sparse keyframes' : '稀疏关键帧'}</dt>
        <dd data-timeline-keyframe-count="">{stats.keyframeCount}</dd>
        <dt>{isEn ? 'Disk usage' : '已占空间 / 上限'}</dt>
        <dd data-timeline-disk-usage="">
          {formatTimelineBytes(stats.totalBytes)} / {formatTimelineBytes(maxBytes)}
        </dd>
        <dt>{isEn ? 'Whitelisted apps' : '白名单应用数'}</dt>
        <dd data-timeline-whitelist-count="">{whitelist.length}</dd>
        <dt>{isEn ? 'Retention window' : '滚动保留期'}</dt>
        <dd data-timeline-retention-display="">
          {isEn ? `${retentionDays} days (FIFO)` : `${retentionDays} 天（超限 FIFO 自动淘汰）`}
        </dd>
      </dl>

      <div className="wb-settings-field">
        <span>{isEn ? 'Explicit application whitelist (default empty = zero capture)' : '显式应用白名单（默认空列表，零采集）'}</span>
        {whitelist.length === 0 ? (
          <div className="wb-auto-title-notice" role="status" data-timeline-whitelist-empty="">
            {isEn
              ? 'Whitelist is empty. No application windows are captured until you explicitly add apps below.'
              : '当前应用白名单为空：系统不会采集任何外部软件窗口，请按需勾选或添加允许采集的应用。'}
          </div>
        ) : (
          <ul className="wb-runs-root-list" data-timeline-whitelist-list="">
            {whitelist.map((appName) => (
              <li key={appName} data-timeline-whitelist-item={appName}>
                <strong>{appName}</strong>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  disabled={busy}
                  onClick={() => { void controller.removeWhitelistApp(appName); }}
                  data-timeline-whitelist-remove={appName}
                >
                  {isEn ? 'Remove' : '移除'}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {unwhitelistedDetected.length > 0 ? (
        <div className="wb-settings-field" data-timeline-selectable-apps="">
          <span>{isEn ? 'Detected running / installed applications' : '检测到的运行中 / 已安装应用'}</span>
          <div className="wb-settings-actions">
            {unwhitelistedDetected.slice(0, 12).map((app) => (
              <button
                key={app.appId}
                type="button"
                className="wb-toolbar-btn"
                disabled={busy}
                onClick={() => { void controller.addWhitelistApp(app.appName); }}
                data-timeline-add-detected={app.appName}
              >
                + {app.appName}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="wb-settings-field">
        <span>{isEn ? 'Add application by name or bundle/process ID' : '手动添加白名单应用名或包标识'}</span>
        <div className="wb-settings-actions">
          <input
            type="text"
            value={manualAppInput}
            placeholder={isEn ? 'e.g. Zotero, Preview, org.zotero.zotero' : '例如：Zotero、Preview、org.zotero.zotero'}
            onChange={(event) => setManualAppInput(event.currentTarget.value)}
            disabled={busy}
            data-timeline-whitelist-input=""
          />
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={busy || manualAppInput.trim() === ''}
            onClick={handleAddManualApp}
            data-timeline-whitelist-add=""
          >
            {isEn ? 'Add to whitelist' : '加入白名单'}
          </button>
        </div>
      </div>

      <div className="wb-settings-field">
        <span>{isEn ? 'Retention days & hard storage cap (DB + keyframes)' : '保留天数与总存储硬上限（含索引与关键帧）'}</span>
        <div className="wb-settings-actions">
          <input
            type="number"
            min={MIN_TIMELINE_RETENTION_DAYS}
            max={MAX_TIMELINE_RETENTION_DAYS}
            value={retentionDraft}
            onChange={(event) => setRetentionDraft(event.currentTarget.value)}
            disabled={busy}
            aria-label={isEn ? 'Timeline retention days' : '时间轴保留天数'}
            data-timeline-retention-input=""
          />
          <select
            value={String(maxBytesDraft)}
            onChange={(event) => setMaxBytesDraft(Number(event.currentTarget.value))}
            disabled={busy}
            aria-label={isEn ? 'Timeline storage cap' : '时间轴空间硬上限'}
            data-timeline-max-bytes-select=""
          >
            {quotaOptions.map((opt) => (
              <option key={opt.bytes} value={String(opt.bytes)}>
                {opt.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={busy}
            onClick={handleSaveQuota}
            data-timeline-save-quota=""
          >
            {isEn ? 'Apply quota' : '保存配额'}
          </button>
        </div>
      </div>

      <div className="wb-settings-field">
        <span>{isEn ? 'Cleanup & space reclamation' : '定向与全量清理'}</span>
        <div className="wb-settings-actions">
          {clearableApps.length > 0 ? (
            <>
              <select
                value={effectiveClearApp}
                onChange={(event) => setClearAppTarget(event.currentTarget.value)}
                disabled={busy}
                aria-label={isEn ? 'Select application to clear' : '选择要按应用清理的软件'}
                data-timeline-clear-app-select=""
              >
                {clearableApps.map((appName) => (
                  <option key={appName} value={appName}>
                    {appName}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="wb-toolbar-btn"
                disabled={busy || !effectiveClearApp}
                onClick={() => { void controller.clearByApp(effectiveClearApp); }}
                data-timeline-clear-app=""
              >
                {isEn ? 'Delete app records' : '按应用删除'}
              </button>
            </>
          ) : null}

          <select
            value={String(clearRangeHours)}
            onChange={(event) => setClearRangeHours(Number(event.currentTarget.value))}
            disabled={busy}
            aria-label={isEn ? 'Select recent time range to clear' : '选择按时间段清理的范围'}
            data-timeline-clear-range-select=""
          >
            <option value="1">{isEn ? 'Last 1 hour' : '最近 1 小时'}</option>
            <option value="24">{isEn ? 'Last 24 hours' : '最近 24 小时'}</option>
            <option value="72">{isEn ? 'Last 3 days' : '最近 3 天'}</option>
          </select>
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={busy}
            onClick={handleClearRecentRange}
            data-timeline-clear-range=""
          >
            {isEn ? 'Clear time range' : '按时间段清理'}
          </button>

          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={busy}
            onClick={() => { void controller.clearAll(); }}
            data-timeline-clear-all=""
          >
            {isEn ? 'Clear all timeline memory' : '一键清空全部历史'}
          </button>

          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={busy}
            onClick={() => { void controller.refresh(); }}
            data-timeline-refresh=""
          >
            {isEn ? 'Refresh stats' : '刷新统计'}
          </button>
        </div>
      </div>

      {notice ? (
        <div className="wb-auto-title-notice" role="status" data-timeline-notice="">
          {notice}
        </div>
      ) : null}

      {error ? (
        <div className="wb-index-warning" role="status" data-timeline-error="">
          {error}
        </div>
      ) : null}
    </section>
  );
}
