import { useId, useMemo, useState } from 'react';
import { Icon } from '../../canvas/icons.tsx';
import { isImeComposing } from '../../lib/a11y.ts';
import { toSettingsModelId } from '../../lib/dsh-model-id.ts';
import type { ResolvedModelCatalogEntry } from '../../lib/execution-channel.ts';
import type { HostModelCatalog } from '../../lib/host-bridge.ts';
import type { HostEnvironmentPort } from '../../lib/host-environment-port.ts';
import { DEFAULT_CARD_VIEW_FALLBACK_MODEL, type WorkbenchLocale } from '../../lib/settings.ts';
import {
  FAST_DECISION_STRATEGY_OPTIONS,
  deriveFastDecisionRoutingState,
  useFastDecisionProbes,
  validateFastDecisionCustomEndpointInput,
} from '../../lib/settings-slices/diagnostics-and-probes-slice.ts';
import { formatSettingsModelOptionLabel } from '../../lib/settings-slices/model-channel-slice.ts';
import { useWorkbench } from '../../store.ts';

export function FastDecisionEngineSettingsCard({
  modelCatalog,
  resolvedHostDefault,
  modelsLoading,
  locale,
  focused = false,
  env,
}: {
  modelCatalog: HostModelCatalog;
  resolvedHostDefault: ResolvedModelCatalogEntry;
  modelsLoading: boolean;
  locale: WorkbenchLocale;
  focused?: boolean;
  env?: HostEnvironmentPort;
}) {
  const strategyHeadingId = useId();
  const modelHeadingId = useId();
  const cardViewDecisionStrategy = useWorkbench((state) => state.cardViewDecisionStrategy);
  const cardViewDecisionModel = useWorkbench((state) => state.cardViewDecisionModel);
  const cardViewFallbackModel = useWorkbench((state) => state.cardViewFallbackModel);
  const cardViewCustomEndpoint = useWorkbench((state) => state.cardViewCustomEndpoint);
  const setCardViewDecisionStrategy = useWorkbench((state) => state.setCardViewDecisionStrategy);
  const setCardViewDecisionModel = useWorkbench((state) => state.setCardViewDecisionModel);
  const setCardViewFallbackModel = useWorkbench((state) => state.setCardViewFallbackModel);
  const setCardViewCustomEndpoint = useWorkbench((state) => state.setCardViewCustomEndpoint);

  const { snapshot: probe, probeModels } = useFastDecisionProbes(env);

  const [manualInputOpen, setManualInputOpen] = useState(false);
  const [manualModelDraft, setManualModelDraft] = useState(cardViewDecisionModel);
  const [endpointOpenUser, setEndpointOpenUser] = useState(
    cardViewDecisionStrategy === 'custom_systemone' || cardViewCustomEndpoint.trim() !== '',
  );
  const [endpointDraft, setEndpointDraft] = useState(cardViewCustomEndpoint);
  const [endpointError, setEndpointError] = useState<string | null>(null);

  const routing = useMemo(
    () => deriveFastDecisionRoutingState({
      strategy: cardViewDecisionStrategy,
      decisionModel: cardViewDecisionModel,
      fallbackModel: cardViewFallbackModel,
      customEndpoint: cardViewCustomEndpoint,
      modelsResult: probe.modelsResult,
      modelCatalog,
      locale,
    }),
    [
      cardViewDecisionStrategy,
      cardViewDecisionModel,
      cardViewFallbackModel,
      cardViewCustomEndpoint,
      probe.modelsResult,
      modelCatalog,
      locale,
    ],
  );

  const isEndpointDisclosureOpen = endpointOpenUser || cardViewDecisionStrategy === 'custom_systemone';

  const applyManualModel = () => {
    const trimmed = manualModelDraft.trim();
    setCardViewDecisionModel(trimmed);
    setManualModelDraft(trimmed);
  };

  const clearManualModel = () => {
    setManualModelDraft('');
    setCardViewDecisionModel('');
  };

  const applyCustomEndpoint = () => {
    const validation = validateFastDecisionCustomEndpointInput(endpointDraft, locale);
    if (!validation.ok) {
      setEndpointError(validation.error);
      return;
    }
    setEndpointError(null);
    setEndpointDraft(validation.normalized);
    setCardViewCustomEndpoint(validation.normalized);
  };

  const clearCustomEndpoint = () => {
    setEndpointError(null);
    setEndpointDraft('');
    setCardViewCustomEndpoint('');
  };

  return (
    <section
      className="wb-settings-card wb-card-view-settings-card"
      data-settings-section="fast-decision-engine"
      data-settings-focused={focused ? 'true' : undefined}
    >
      <div className="wb-settings-card-head">
        <h2>{locale === 'en' ? 'Fast Decision Engine' : '快决策引擎'}</h2>
        <span
          className={`wb-auto-title-audit-tag${routing.statusPill.tone === 'fallback' ? ' is-fallback' : routing.statusPill.tone === 'local' ? ' is-local' : ''}`}
          data-fast-decision-status-pill=""
        >
          {routing.statusPill.label}
        </span>
      </div>

      <p className="wb-settings-note">
        {locale === 'en'
          ? 'Handles pre-turn zero-generation routing for Dynamic Skill Mounting, Exploration Stage view routing, and Canvas Voice Intent Routing; independent from Auto-Titling and falls back safely when unavailable.'
          : '专责回合前零生成快选（技能动态挂载、探索舞台视图路由与画布语音意图路由），与后台自动命名解耦，不可用时自动无阻断放行或落安全默认。'}
      </p>

      <div className="wb-card-view-head-actions">
        <button
          type="button"
          className="wb-toolbar-btn wb-settings-convention-refresh"
          data-fast-decision-models-refresh=""
          disabled={probe.modelsProbing}
          onClick={() => probeModels(true)}
        >
          <Icon name="spotlight" />{locale === 'en' ? 'Re-probe decision models' : '重新探测决策模型'}
        </button>
      </div>

      <div className="wb-card-view-routing-chain" data-fast-decision-routing-chain="">
        <span className="wb-card-view-chain-tier" data-fast-decision-tier="magpie">
          <span
            className={`wb-card-view-chain-dot${routing.magpieTierState.tone === 'ready' ? ' is-ready' : routing.magpieTierState.tone === 'warn' ? ' is-warn' : ''}`}
            aria-hidden="true"
          />
          <span className="wb-card-view-chain-label is-primary">
            {locale === 'en'
              ? 'Primary · Magpie Dedicated Decision Model'
              : '首选 · Magpie 专用决策模型'}
          </span>
          <span
            className={`wb-card-view-chain-pill${routing.magpieTierState.tone === 'ready' ? ' is-ready' : ''}`}
            data-fast-decision-tier-pill="magpie"
          >
            {routing.magpieTierState.label}
          </span>
        </span>
        <span className="wb-card-view-chain-tier wb-card-view-chain-tier--fallback" data-fast-decision-tier="llm">
          <span className="wb-card-view-chain-arrow" aria-hidden="true">→</span>
          <span
            className={`wb-card-view-chain-dot${routing.llmTierState.tone === 'active' ? ' is-warn' : ''}`}
            aria-hidden="true"
          />
          <span className="wb-card-view-chain-label">
            {locale === 'en'
              ? 'Fallback · Lightweight Chat Model'
              : '兜底 · 轻量对话模型'}
          </span>
          <span
            className={`wb-card-view-chain-pill${routing.llmTierState.tone === 'active' ? ' is-active-fallback' : ''}`}
            data-fast-decision-tier-pill="llm"
          >
            {routing.llmTierState.label}
          </span>
        </span>
      </div>

      <div className="wb-card-view-group">
        <span className="wb-card-view-group-label" id={strategyHeadingId}>
          {locale === 'en' ? 'Decision Engine Strategy' : '决策引擎策略'}
        </span>
        <div
          className="wb-card-view-strategy-group"
          role="radiogroup"
          aria-labelledby={strategyHeadingId}
          data-fast-decision-strategy-group=""
        >
          {FAST_DECISION_STRATEGY_OPTIONS.map((option) => {
            const active = cardViewDecisionStrategy === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={active}
                className={`wb-card-view-strategy-btn${active ? ' is-active' : ''}`}
                data-fast-decision-strategy={option.value}
                onClick={() => setCardViewDecisionStrategy(option.value)}
              >
                {locale === 'en' ? option.labelEn : option.labelZh}
              </button>
            );
          })}
        </div>
      </div>

      <div className="wb-card-view-group">
        <div className="wb-card-view-group-head">
          <span className="wb-card-view-group-label" id={modelHeadingId}>
            {locale === 'en' ? 'Primary Decision Model' : '首选决策模型'}
          </span>
          <span className="wb-card-view-group-count">
            {routing.decisionModels.length} MODELS
          </span>
        </div>

        <div
          className="wb-card-view-model-list"
          role="radiogroup"
          aria-labelledby={modelHeadingId}
          data-fast-decision-model-list=""
        >
          {routing.decisionModels.length > 0 ? (
            routing.decisionModels.map((model, index) => {
              const isSelected = routing.effectiveSelectedDecisionModel === model.id;
              const showRecommended = isSelected || (routing.effectiveSelectedDecisionModel === '' && index === 0);
              return (
                <button
                  key={model.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  className={`wb-card-view-model-row${isSelected ? ' is-selected' : ''}`}
                  data-fast-decision-model-option={model.id}
                  onClick={() => {
                    setCardViewDecisionModel(model.id);
                    setManualModelDraft(model.id);
                  }}
                >
                  <span className="wb-card-view-model-main">
                    <span className="wb-card-view-radio" aria-hidden="true">
                      <span className="wb-card-view-radio-inner" />
                    </span>
                    <span className="wb-card-view-model-id">{model.id}</span>
                    <span className={`wb-card-view-model-tag${model.isGroup ? ' is-group' : ''}`}>
                      {model.isGroup
                        ? (locale === 'en' ? 'Decision group' : '决策路由组')
                        : (locale === 'en' ? 'Magpie decision' : 'Magpie 决策')}
                    </span>
                  </span>
                  {showRecommended ? (
                    <span className="wb-card-view-model-rec">
                      {locale === 'en' ? 'Single-pass forward · Recommended' : '零生成单次前向 · 推荐'}
                    </span>
                  ) : null}
                </button>
              );
            })
          ) : (
            <div className="wb-auto-title-empty" data-fast-decision-model-empty="">
              {probe.modelsProbing && probe.modelsResult === null
                ? (locale === 'en' ? 'Probing Magpie decision models…' : '正在探测 Magpie 专用决策模型…')
                : !probe.modelsResult || !probe.modelsResult.ok
                  ? (locale === 'en'
                      ? 'Could not reach decision-model discovery service; automatic fallback to lightweight chat model or direct pass-through remains active.'
                      : '暂时无法连接决策模型探测服务；自动优选模式下将按需回退至轻量对话模型或无阻断直通。')
                  : routing.magpieConnected
                    ? (locale === 'en'
                        ? `Connected to Magpie (${routing.modelsData?.magpieOrigin ?? 'local gateway'}) with 0 dedicated decision models found; Auto mode falls back to the lightweight chat model.`
                        : `已连接 Magpie（${routing.modelsData?.magpieOrigin ?? '本地网关'}），但未探测到专用决策模型；自动优选模式下将继续自动回退至轻量对话模型。`)
                    : (locale === 'en'
                        ? 'Magpie is not connected. Auto mode automatically falls back to the lightweight chat model.'
                        : '尚未连接 Magpie 网关；当前「自动优选」模式将继续自动回退至轻量对话模型。')}
            </div>
          )}
        </div>

        {routing.hasManualOverrideOutsideCatalog ? (
          <div className="wb-card-view-manual-active" data-fast-decision-manual-model-active="">
            <span>
              {locale === 'en' ? 'Manual decision model active: ' : '当前已启用手动决策模型：'}
              <code className="font-mono">{routing.trimmedSelectedDecisionModel}</code>
            </span>
            <button
              type="button"
              className="wb-link-btn"
              onClick={clearManualModel}
            >
              {locale === 'en' ? 'Clear' : '清除'}
            </button>
          </div>
        ) : null}

        <button
          type="button"
          className="wb-card-view-manual-toggle"
          aria-expanded={manualInputOpen}
          data-fast-decision-manual-model-toggle=""
          onClick={() => setManualInputOpen((open) => !open)}
        >
          {locale === 'en'
            ? '+ Enter decision model ID manually (fallback when probe is empty)'
            : '+ 手动输入决策模型 ID（探测为空时兜底）'}
        </button>

        {manualInputOpen ? (
          <div className="wb-card-view-manual-panel" data-fast-decision-manual-model-panel="">
            <input
              type="text"
              value={manualModelDraft}
              onChange={(event) => setManualModelDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !isImeComposing(event)) {
                  event.preventDefault();
                  applyManualModel();
                }
              }}
              placeholder={locale === 'en'
                ? 'e.g. group/decision-fast or provider/decision-model'
                : '例如 group/decision-fast 或 provider/decision-model'}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-label={locale === 'en' ? 'Manual decision model ID' : '手动输入决策模型 ID'}
              data-fast-decision-manual-model-input=""
            />
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-fast-decision-manual-model-apply=""
              onClick={applyManualModel}
            >
              {locale === 'en' ? 'Apply' : '应用'}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn"
              data-fast-decision-manual-model-clear=""
              onClick={clearManualModel}
            >
              {locale === 'en' ? 'Clear' : '清除'}
            </button>
          </div>
        ) : null}

        <p className="wb-settings-note">
          {locale === 'en'
            ? 'Magpie decision models are kept separate from ordinary chat dropdowns and reuse saved write-only Magpie credentials.'
            : 'Magpie 决策模型不混入普通聊天模型下拉框，复用已保存的写只写 Magpie 凭证。'}
        </p>
      </div>

      <label className="wb-settings-field">
        <span>{locale === 'en' ? 'Fallback lightweight chat model' : '兜底轻量对话模型'}</span>
        <select
          value={routing.selectedFallbackCanvasModel}
          onChange={(event) => {
            const val = event.currentTarget.value.trim();
            setCardViewFallbackModel(val === '' ? DEFAULT_CARD_VIEW_FALLBACK_MODEL : toSettingsModelId(val));
          }}
          disabled={modelsLoading}
          data-fast-decision-fallback-model-select=""
        >
          <option value="" data-fast-decision-fallback-model-option="">
            {locale === 'en'
              ? 'Follow auto-titling lightweight model (used when no decision model is configured)'
              : '跟随自动命名轻量模型（未配置决策模型时自动启用）'}
          </option>
          {routing.overrideOptions.map((model) => (
            <option key={model.id} value={model.id} data-fast-decision-fallback-model-option={model.id}>
              {formatSettingsModelOptionLabel(model, resolvedHostDefault, modelCatalog, locale)}
            </option>
          ))}
          {!routing.hasSelectedFallbackInCatalog && routing.selectedFallbackCanvasModel !== '' ? (
            <option
              key={routing.selectedFallbackCanvasModel}
              value={routing.selectedFallbackCanvasModel}
              data-fast-decision-fallback-model-option={routing.selectedFallbackCanvasModel}
            >
              {routing.selectedFallbackCanvasModel}
            </option>
          ) : null}
        </select>
      </label>
      <p className="wb-settings-note">
        {locale === 'en'
          ? 'When Magpie is disconnected or has no decision model, automatically runs zero-tool lowest-effort structured routing using the lightweight chat model.'
          : '未接入 Magpie 或未启用决策模型时（如仅登录 DeepSeek 账号），自动以零工具、最低推理强度输出同构枚举判定。'}
      </p>

      <details
        className="wb-card-view-disclosure"
        open={isEndpointDisclosureOpen}
        onToggle={(event) => {
          setEndpointOpenUser(event.currentTarget.open);
        }}
        data-fast-decision-custom-endpoint-disclosure=""
      >
        <summary className="wb-card-view-disclosure-summary">
          <span className="wb-card-view-disclosure-left">
            <Icon name="chevron-right" className="wb-card-view-disclosure-chevron" />
            <strong>
              {locale === 'en'
                ? 'Standalone LAN Decision Service Endpoint (Advanced Optional)'
                : '独立局域网决策服务端点（高级可选）'}
            </strong>
          </span>
          <span className="wb-card-view-disclosure-status" data-fast-decision-custom-endpoint-status="">
            {routing.savedEndpointOrigin
              ? (locale === 'en' ? `Configured · ${routing.savedEndpointOrigin}` : `已配置 · ${routing.savedEndpointOrigin}`)
              : (locale === 'en' ? 'Not configured · Direct local service' : '未配置 · 可直连局域网决策服务')}
          </span>
        </summary>
        <div className="wb-card-view-disclosure-body">
          <div className="wb-card-view-endpoint-row">
            <input
              type="url"
              value={endpointDraft}
              onChange={(event) => {
                setEndpointDraft(event.currentTarget.value);
                if (endpointError) setEndpointError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !isImeComposing(event)) {
                  event.preventDefault();
                  applyCustomEndpoint();
                }
              }}
              placeholder="http://127.0.0.1:8094"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-label={locale === 'en' ? 'Standalone decision service endpoint URL' : '独立局域网决策服务端点地址'}
              aria-invalid={endpointError ? 'true' : undefined}
              data-fast-decision-custom-endpoint-input=""
            />
            <button
              type="button"
              className="wb-toolbar-btn wb-toolbar-btn--primary"
              data-fast-decision-custom-endpoint-save=""
              onClick={applyCustomEndpoint}
            >
              {locale === 'en' ? 'Save endpoint' : '保存端点'}
            </button>
            {endpointDraft.trim() !== '' || routing.savedEndpointOrigin !== null ? (
              <button
                type="button"
                className="wb-toolbar-btn"
                data-fast-decision-custom-endpoint-clear=""
                onClick={clearCustomEndpoint}
              >
                {locale === 'en' ? 'Clear' : '清除'}
              </button>
            ) : null}
          </div>
          {endpointError ? (
            <p className="wb-card-view-endpoint-error" role="alert" data-fast-decision-custom-endpoint-error="">
              {endpointError}
            </p>
          ) : null}
          <p className="wb-settings-note">
            {locale === 'en'
              ? 'Only http(s) URLs without embedded credentials are accepted; standalone endpoint calls never forward host Magpie credentials.'
              : '仅接受不含账号密码的 http(s) 本机或局域网地址；独立端点调用绝不转发宿主 Magpie 凭证。'}
          </p>
        </div>
      </details>
    </section>
  );
}
