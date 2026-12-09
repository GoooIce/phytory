import { useMemo } from 'react';
import { Icon } from '../../canvas/icons.tsx';
import { toSettingsModelId } from '../../lib/dsh-model-id.ts';
import type { ResolvedModelCatalogEntry } from '../../lib/execution-channel.ts';
import type { HostModelCatalog } from '../../lib/host-bridge.ts';
import type { HostEnvironmentPort } from '../../lib/host-environment-port.ts';
import { DEFAULT_AUTO_TITLE_MODEL, type WorkbenchLocale } from '../../lib/settings.ts';
import {
  deriveAutoTitlingSelection,
  formatAuditStatusLabel,
  formatAuditTargetKind,
  formatAuditTimestamp,
  useAutoTitlingDiagnostics,
} from '../../lib/settings-slices/diagnostics-and-probes-slice.ts';
import { formatSettingsModelOptionLabel } from '../../lib/settings-slices/model-channel-slice.ts';
import { useWorkbench } from '../../store.ts';

export function AutoTitlingSettingsCard({
  modelCatalog,
  resolvedHostDefault,
  modelsLoading,
  locale,
  env,
}: {
  modelCatalog: HostModelCatalog;
  resolvedHostDefault: ResolvedModelCatalogEntry;
  modelsLoading: boolean;
  locale: WorkbenchLocale;
  env?: HostEnvironmentPort;
}) {
  const autoTitleEnabled = useWorkbench((state) => state.autoTitleEnabled);
  const autoTitleModel = useWorkbench((state) => state.autoTitleModel);
  const setAutoTitleEnabled = useWorkbench((state) => state.setAutoTitleEnabled);
  const setAutoTitleModel = useWorkbench((state) => state.setAutoTitleModel);

  const { snapshot: audit, loadAudit } = useAutoTitlingDiagnostics(env);
  const selection = useMemo(
    () => deriveAutoTitlingSelection({ autoTitleModel, modelCatalog, resolvedHostDefault, locale }),
    [autoTitleModel, modelCatalog, resolvedHostDefault, locale],
  );

  return (
    <section className="wb-settings-card" data-settings-section="auto-titling">
      <div className="wb-settings-card-head">
        <h2>{locale === 'en' ? 'Auto-Titling' : '自动命名'}</h2>
        <button
          type="button"
          className="wb-toolbar-btn wb-settings-convention-refresh"
          data-auto-title-audit-refresh=""
          disabled={audit.loading}
          onClick={loadAudit}
        >
          <Icon name="refresh" />{locale === 'en' ? 'Refresh usage' : '刷新用量'}
        </button>
      </div>

      <label className="wb-settings-toggle-row" data-auto-title-toggle-row="">
        <span className="wb-settings-toggle-copy">
          <strong>{locale === 'en' ? 'Background semantic auto-titling' : '画布与思维节点后台自动命名'}</strong>
          <span className="wb-settings-note">
            {locale === 'en'
              ? 'Synthesizes concise titles after a Thought Node completes or a canvas crosses its evolution threshold. Locked titles and historical canvases are never overwritten.'
              : '新思维节点完成后与画布达到演化阈值时，通过宿主轻量模型自动生成语义标题；已手改锁定的标题与历史存量不受影响。'}
          </span>
        </span>
        <span className="wb-settings-switch-wrap">
          <input
            type="checkbox"
            role="switch"
            className="wb-settings-switch-input"
            checked={autoTitleEnabled}
            onChange={(event) => setAutoTitleEnabled(event.currentTarget.checked)}
            aria-label={locale === 'en' ? 'Enable background auto-titling' : '启用画布与思维节点后台自动命名'}
            data-auto-title-toggle=""
          />
          <span className="wb-settings-switch-track" aria-hidden="true">
            <span className="wb-settings-switch-thumb" />
          </span>
        </span>
      </label>

      {!autoTitleEnabled ? (
        <div className="wb-auto-title-notice" role="status" data-auto-title-disabled-notice="">
          {locale === 'en'
            ? 'Background model naming is paused. New Thought Nodes and canvases use local deterministic fallback titles with zero LLM calls.'
            : '已关闭后台模型命名调用；新建思维节点与画布仅启用本地确定性占位标题，零后台模型开销。'}
        </div>
      ) : null}

      <label className="wb-settings-field">
        <span>{locale === 'en' ? 'Lightweight model override' : '轻量命名模型覆写'}</span>
        <select
          value={selection.selectedCanvasModel}
          onChange={(event) => {
            const val = event.currentTarget.value.trim();
            setAutoTitleModel(val === '' ? DEFAULT_AUTO_TITLE_MODEL : toSettingsModelId(val));
          }}
          disabled={modelsLoading}
          data-auto-title-model-select=""
        >
          <option value="" data-auto-title-model-option="">
            {selection.defaultOptionLabel}
          </option>
          {selection.overrideOptions.map((model) => (
            <option key={model.id} value={model.id} data-auto-title-model-option={model.id}>
              {formatSettingsModelOptionLabel(model, resolvedHostDefault, modelCatalog, locale)}
            </option>
          ))}
          {!selection.hasSelectedInCatalog && selection.selectedCanvasModel !== '' ? (
            <option key={selection.selectedCanvasModel} value={selection.selectedCanvasModel} data-auto-title-model-option={selection.selectedCanvasModel}>
              {selection.selectedCanvasModel}
            </option>
          ) : null}
        </select>
      </label>
      <p className="wb-settings-note">
        {locale === 'en'
          ? 'Always runs with zero tools, lowest reasoning effort, and strict output limits; leave default to follow host default model.'
          : '后台命名固定零工具调用、最低推理强度与严格输出上限；默认跟随宿主默认模型，可按需指定更轻快的模型。'}
      </p>

      <div className="wb-auto-title-audit" data-auto-title-audit="">
        <div className="wb-auto-title-audit-head">
          <span>{locale === 'en' ? 'Redacted usage & status ledger' : '脱敏状态与 token 用量汇总'}</span>
          <span className="wb-auto-title-audit-tag">
            {autoTitleEnabled ? (locale === 'en' ? 'Enabled' : '已开启') : (locale === 'en' ? 'Local fallback only' : '仅本地占位')}
          </span>
        </div>

        {audit.loading && audit.result === null ? (
          <div className="wb-auto-title-empty" data-auto-title-audit-loading="">
            {locale === 'en' ? 'Loading redacted audit summary…' : '正在读取脱敏命名账本…'}
          </div>
        ) : !audit.result || !audit.result.ok ? (
          <div className="wb-auto-title-offline" role="status" data-auto-title-audit-offline="">
            {locale === 'en'
              ? 'Host lightweight titling service is offline or unavailable; local deterministic fallback remains active.'
              : '当前无法连接宿主轻命名服务（离线或路由未就绪）；自动命名将静默回退至本地确定性占位。'}
          </div>
        ) : (
          <>
            <dl className="wb-auto-title-stats" data-auto-title-audit-stats="">
              <div className="wb-auto-title-stat" data-auto-title-stat="calls">
                <dt>{locale === 'en' ? 'Total calls' : '累计调用'}</dt>
                <dd>{audit.result.data.totalCalls.toLocaleString()}</dd>
              </div>
              <div className="wb-auto-title-stat" data-auto-title-stat="renamed-kept">
                <dt>{locale === 'en' ? 'Renamed / Kept' : '重命名 / 保持'}</dt>
                <dd>{audit.result.data.renamedCount.toLocaleString()} / {audit.result.data.keptCount.toLocaleString()}</dd>
              </div>
              <div className="wb-auto-title-stat" data-auto-title-stat="fallback-error">
                <dt>{locale === 'en' ? 'Fallback / Error' : '占位 / 异常'}</dt>
                <dd>{audit.result.data.fallbackCount.toLocaleString()} / {audit.result.data.errorCount.toLocaleString()}</dd>
              </div>
              <div className="wb-auto-title-stat" data-auto-title-stat="tokens">
                <dt>{locale === 'en' ? 'Tokens (in / out)' : 'Token（入 / 出）'}</dt>
                <dd>{audit.result.data.totalInputTokens.toLocaleString()} / {audit.result.data.totalOutputTokens.toLocaleString()}</dd>
              </div>
            </dl>

            {audit.recentEvents.length === 0 ? (
              <div className="wb-auto-title-empty" data-auto-title-audit-empty="">
                {locale === 'en'
                  ? 'No recent naming calls recorded yet. Only redacted status, timing, and token counts are stored.'
                  : '暂无近期命名调用记录（仅记录脱敏状态、耗时与 token 用量，不保存对话原文）。'}
              </div>
            ) : (
              <ul className="wb-auto-title-events" data-auto-title-audit-events="">
                {audit.recentEvents.map((ev, index) => (
                  <li key={`${ev.timestamp}-${ev.targetKind}-${index}`} className="wb-auto-title-event" data-auto-title-audit-row="">
                    <span className="wb-auto-title-event-time">{formatAuditTimestamp(ev.timestamp)}</span>
                    <span className="wb-auto-title-event-kind">{formatAuditTargetKind(ev.targetKind, locale)}</span>
                    <span className={`wb-auto-title-badge is-${ev.status}`}>{formatAuditStatusLabel(ev.status, locale)}</span>
                    <span className="wb-auto-title-event-model" title={ev.model ?? 'local'}>{ev.model ?? 'local'}</span>
                    <span className="wb-auto-title-event-metrics">
                      {ev.durationMs}ms · {ev.inputTokens}/{ev.outputTokens}
                    </span>
                    <span className="wb-auto-title-event-reason">{ev.reason}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="wb-settings-note wb-auto-title-privacy">
              {locale === 'en'
                ? 'Audit ledger stores only redacted status codes, model IDs, latency, and token counts — zero conversation text.'
                : '账本仅记录脱敏状态码、模型、耗时与 token 计数，绝不保存或展示对话原文。'}
            </p>
          </>
        )}
      </div>
    </section>
  );
}
