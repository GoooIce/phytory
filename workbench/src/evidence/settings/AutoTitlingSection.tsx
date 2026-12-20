import { useMemo } from 'react';
import { toSettingsModelId } from '../../lib/dsh-model-id.ts';
import type { ResolvedModelCatalogEntry } from '../../lib/execution-channel.ts';
import type { HostModelCatalog } from '../../lib/host-bridge.ts';
import { DEFAULT_AUTO_TITLE_MODEL, type WorkbenchLocale } from '../../lib/settings.ts';
import { deriveAutoTitlingSelection } from '../../lib/settings-slices/diagnostics-and-probes-slice.ts';
import { formatSettingsModelOptionLabel } from '../../lib/settings-slices/model-channel-slice.ts';
import { useWorkbench } from '../../store.ts';

export function AutoTitlingSettingsCard({
  modelCatalog,
  resolvedHostDefault,
  modelsLoading,
  locale,
}: {
  modelCatalog: HostModelCatalog;
  resolvedHostDefault: ResolvedModelCatalogEntry;
  modelsLoading: boolean;
  locale: WorkbenchLocale;
}) {
  const autoTitleEnabled = useWorkbench((state) => state.autoTitleEnabled);
  const autoTitleModel = useWorkbench((state) => state.autoTitleModel);
  const setAutoTitleEnabled = useWorkbench((state) => state.setAutoTitleEnabled);
  const setAutoTitleModel = useWorkbench((state) => state.setAutoTitleModel);

  const selection = useMemo(
    () => deriveAutoTitlingSelection({ autoTitleModel, modelCatalog, resolvedHostDefault, locale }),
    [autoTitleModel, modelCatalog, resolvedHostDefault, locale],
  );

  return (
    <section className="wb-settings-card" data-settings-section="auto-titling">
      <div className="wb-settings-card-head">
        <h2>{locale === 'en' ? 'Auto-Titling' : '自动命名'}</h2>
        <span className="wb-auto-title-audit-tag" data-auto-title-status-tag="">
          {autoTitleEnabled
            ? (locale === 'en' ? 'Enabled' : '已开启')
            : (locale === 'en' ? 'Local fallback only' : '仅本地占位')}
        </span>
      </div>

      <label className="wb-settings-toggle-row" data-auto-title-toggle-row="">
        <span className="wb-settings-toggle-copy">
          <strong>{locale === 'en' ? 'Background semantic auto-titling' : '画布与思维节点后台自动命名'}</strong>
          <span className="wb-settings-note">
            {locale === 'en'
              ? 'Synthesizes concise titles after a Thought Node completes or a canvas crosses its evolution threshold. Manually edited titles and historical canvases are never overwritten.'
              : '新思维节点完成后与画布达到演化阈值时，通过宿主轻量对话模型自动生成语义标题；手动修改过的标题与历史存量不受影响。'}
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
    </section>
  );
}
