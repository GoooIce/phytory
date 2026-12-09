import { useMemo, useState } from 'react';
import { Icon } from '../../canvas/icons.tsx';
import { isImeComposing } from '../../lib/a11y.ts';
import { toSettingsModelId } from '../../lib/dsh-model-id.ts';
import type { ResolvedModelCatalogEntry } from '../../lib/execution-channel.ts';
import type { HostModelCatalog } from '../../lib/host-bridge.ts';
import type { HostEnvironmentPort } from '../../lib/host-environment-port.ts';
import { DEFAULT_CARD_VIEW_FALLBACK_MODEL, type WorkbenchLocale } from '../../lib/settings.ts';
import {
  CARD_VIEW_STRATEGY_OPTIONS,
  deriveCardViewRoutingState,
  formatAuditTimestamp,
  formatCardViewAuditOutcome,
  useCardViewDiagnostics,
  validateCardViewCustomEndpointInput,
} from '../../lib/settings-slices/diagnostics-and-probes-slice.ts';
import { formatSettingsModelOptionLabel } from '../../lib/settings-slices/model-channel-slice.ts';
import { useWorkbench } from '../../store.ts';

export function CardInteractiveViewSettingsCard({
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
  const cardInteractiveViewEnabled = useWorkbench((state) => state.cardInteractiveViewEnabled);
  const cardViewDecisionStrategy = useWorkbench((state) => state.cardViewDecisionStrategy);
  const cardViewDecisionModel = useWorkbench((state) => state.cardViewDecisionModel);
  const cardViewFallbackModel = useWorkbench((state) => state.cardViewFallbackModel);
  const cardViewCustomEndpoint = useWorkbench((state) => state.cardViewCustomEndpoint);
  const setCardInteractiveViewEnabled = useWorkbench((state) => state.setCardInteractiveViewEnabled);
  const setCardViewDecisionStrategy = useWorkbench((state) => state.setCardViewDecisionStrategy);
  const setCardViewDecisionModel = useWorkbench((state) => state.setCardViewDecisionModel);
  const setCardViewFallbackModel = useWorkbench((state) => state.setCardViewFallbackModel);
  const setCardViewCustomEndpoint = useWorkbench((state) => state.setCardViewCustomEndpoint);

  const { snapshot: diag, probeModels, loadAudit } = useCardViewDiagnostics(env);

  const [manualInputOpen, setManualInputOpen] = useState(false);
  const [manualModelDraft, setManualModelDraft] = useState(cardViewDecisionModel);
  const [endpointOpenUser, setEndpointOpenUser] = useState(
    cardViewDecisionStrategy === 'custom_systemone' || cardViewCustomEndpoint.trim() !== '',
  );
  const [endpointDraft, setEndpointDraft] = useState(cardViewCustomEndpoint);
  const [endpointError, setEndpointError] = useState<string | null>(null);

  const routing = useMemo(
    () => deriveCardViewRoutingState({
      enabled: cardInteractiveViewEnabled,
      strategy: cardViewDecisionStrategy,
      decisionModel: cardViewDecisionModel,
      fallbackModel: cardViewFallbackModel,
      customEndpoint: cardViewCustomEndpoint,
      modelsResult: diag.modelsResult,
      modelCatalog,
      locale,
    }),
    [
      cardInteractiveViewEnabled,
      cardViewDecisionStrategy,
      cardViewDecisionModel,
      cardViewFallbackModel,
      cardViewCustomEndpoint,
      diag.modelsResult,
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
    const validation = validateCardViewCustomEndpointInput(endpointDraft, locale);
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
      data-settings-section="card-interactive-view"
    >
      <div className="wb-settings-card-head">
        <h2>{locale === 'en' ? 'Card Interactive View & Decision Models' : '卡面交互视图与决策模型'}</h2>
        <span
          className={`wb-auto-title-audit-tag${routing.auditStatusPill.tone === 'fallback' ? ' is-fallback' : routing.auditStatusPill.tone === 'local' ? ' is-local' : ''}`}
          data-card-view-audit-status-pill=""
        >
          {routing.auditStatusPill.label}
        </span>
      </div>

      <label className="wb-settings-toggle-row" data-card-view-toggle-row="">
        <span className="wb-settings-toggle-copy">
          <strong>
            {locale === 'en'
              ? 'Auto-decide Card Interactive View after Thought Node completes'
              : '思维节点完成后自动决策卡面交互视图'}
          </strong>
          <span className="wb-settings-note">
            {locale === 'en'
              ? 'Long answers stay height-clamped on canvas; the decision model only picks up to 2 existing Markdown structural blocks in place without rewriting scientific prose.'
              : '长回答在画布一律控高收束；仅由决策模型从既有 Markdown 结构块中挑选最多 2 块就地呈现，绝不改写科研正文，完整原文始终保留于右侧详情。'}
          </span>
        </span>
        <span className="wb-settings-switch-wrap">
          <input
            type="checkbox"
            role="switch"
            className="wb-settings-switch-input"
            checked={cardInteractiveViewEnabled}
            onChange={(event) => setCardInteractiveViewEnabled(event.currentTarget.checked)}
            aria-label={locale === 'en' ? 'Enable automatic Card Interactive View decision' : '启用思维节点完成后自动决策卡面交互视图'}
            data-card-view-toggle=""
          />
          <span className="wb-settings-switch-track" aria-hidden="true">
            <span className="wb-settings-switch-thumb" />
          </span>
        </span>
      </label>

      {!cardInteractiveViewEnabled ? (
        <div className="wb-auto-title-notice" role="status" data-card-view-disabled-notice="">
          {locale === 'en'
            ? 'Background Card Interactive View decisions are paused; long answers use local deterministic height-clamped preview with zero model calls.'
            : '已关闭后台卡面交互决策；长回答在画布仅启用本地确定性限高预览，零后台模型开销。'}
        </div>
      ) : null}

      <details
        className="wb-card-view-advanced-details"
        data-card-view-advanced-details=""
      >
        <summary className="wb-card-view-advanced-summary">
          <span className="wb-card-view-disclosure-left">
            <Icon name="chevron-right" className="wb-card-view-disclosure-chevron" />
            <strong>
              {locale === 'en'
                ? 'Decision probe, routing strategy & usage ledger'
                : '决策模型探测、引擎策略与脱敏用量明细'}
            </strong>
          </span>
          <span className="wb-card-view-disclosure-status">
            {locale === 'en' ? 'Advanced' : '高级详情'}
          </span>
        </summary>
        <div className="wb-card-view-advanced-body">
          <div className="wb-card-view-head-actions">
            <button
              type="button"
              className="wb-toolbar-btn wb-settings-convention-refresh"
              data-card-view-models-refresh=""
              disabled={diag.modelsProbing}
              onClick={() => probeModels(true)}
            >
              <Icon name="spotlight" />{locale === 'en' ? 'Re-probe decision models' : '重新探测决策模型'}
            </button>
            <button
              type="button"
              className="wb-toolbar-btn wb-settings-convention-refresh"
              data-card-view-audit-refresh=""
              disabled={diag.auditLoading}
              onClick={loadAudit}
            >
              <Icon name="chart" />{locale === 'en' ? 'Refresh usage' : '刷新用量'}
            </button>
          </div>

          <div className="wb-card-view-routing-chain" data-card-view-routing-chain="">
            <span className="wb-card-view-chain-tier" data-card-view-tier="magpie">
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
                data-card-view-tier-pill="magpie"
              >
                {routing.magpieTierState.label}
              </span>
            </span>
            <span className="wb-card-view-chain-arrow" aria-hidden="true">→</span>
            <span className="wb-card-view-chain-tier" data-card-view-tier="llm">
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
                data-card-view-tier-pill="llm"
              >
                {routing.llmTierState.label}
              </span>
            </span>
            <span className="wb-card-view-chain-arrow" aria-hidden="true">→</span>
            <span className="wb-card-view-chain-tier" data-card-view-tier="local">
              <span className="wb-card-view-chain-label">
                {locale === 'en' ? 'Offline Guard · Local Clamped Preview' : '离线保底 · 本地限高预览'}
              </span>
            </span>
          </div>

          <div className="wb-card-view-group">
            <span className="wb-card-view-group-label" id="wb-card-view-strategy-heading">
              {locale === 'en' ? 'Decision Engine Strategy' : '决策引擎策略'}
            </span>
            <div
              className="wb-card-view-strategy-group"
              role="radiogroup"
              aria-labelledby="wb-card-view-strategy-heading"
              data-card-view-strategy-group=""
            >
              {CARD_VIEW_STRATEGY_OPTIONS.map((option) => {
                const active = cardViewDecisionStrategy === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`wb-card-view-strategy-btn${active ? ' is-active' : ''}`}
                    data-card-view-strategy={option.value}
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
              <span className="wb-card-view-group-label" id="wb-card-view-model-heading">
                {locale === 'en' ? 'Primary Decision Model' : '首选决策模型'}
              </span>
              <span className="wb-card-view-group-count">
                {routing.decisionModels.length} MODELS
              </span>
            </div>

            <div
              className="wb-card-view-model-list"
              role="radiogroup"
              aria-labelledby="wb-card-view-model-heading"
              data-card-view-model-list=""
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
                      data-card-view-model-option={model.id}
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
                <div className="wb-auto-title-empty" data-card-view-model-empty="">
                  {diag.modelsProbing && diag.modelsResult === null
                    ? (locale === 'en' ? 'Probing Magpie decision models…' : '正在探测 Magpie 专用决策模型…')
                    : !diag.modelsResult || !diag.modelsResult.ok
                      ? (locale === 'en'
                          ? 'Could not reach decision-model discovery service; automatic fallback to lightweight chat model or local preview remains active.'
                          : '暂时无法连接决策模型探测服务；自动优选模式下将按需回退至轻量对话模型或本地限高预览。')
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
              <div className="wb-card-view-manual-active" data-card-view-manual-model-active="">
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
              data-card-view-manual-model-toggle=""
              onClick={() => setManualInputOpen((open) => !open)}
            >
              {locale === 'en'
                ? '+ Enter decision model ID manually (fallback when probe is empty)'
                : '+ 手动输入决策模型 ID（探测为空时兜底）'}
            </button>

            {manualInputOpen ? (
              <div className="wb-card-view-manual-panel" data-card-view-manual-model-panel="">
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
                  placeholder="例如 clef-flash 或 bailian/decision-model-preview"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-label={locale === 'en' ? 'Manual decision model ID' : '手动输入决策模型 ID'}
                  data-card-view-manual-model-input=""
                />
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-card-view-manual-model-apply=""
                  onClick={applyManualModel}
                >
                  {locale === 'en' ? 'Apply' : '应用'}
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-card-view-manual-model-clear=""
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
              data-card-view-fallback-model-select=""
            >
              <option value="" data-card-view-fallback-model-option="">
                {locale === 'en'
                  ? 'Follow auto-titling lightweight model (used when no decision model is configured)'
                  : '跟随自动命名轻量模型（未配置决策模型时自动启用）'}
              </option>
              {routing.overrideOptions.map((model) => (
                <option key={model.id} value={model.id} data-card-view-fallback-model-option={model.id}>
                  {formatSettingsModelOptionLabel(model, resolvedHostDefault, modelCatalog, locale)}
                </option>
              ))}
              {!routing.hasSelectedFallbackInCatalog && routing.selectedFallbackCanvasModel !== '' ? (
                <option
                  key={routing.selectedFallbackCanvasModel}
                  value={routing.selectedFallbackCanvasModel}
                  data-card-view-fallback-model-option={routing.selectedFallbackCanvasModel}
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
            data-card-view-custom-endpoint-disclosure=""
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
              <span className="wb-card-view-disclosure-status" data-card-view-custom-endpoint-status="">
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
                  data-card-view-custom-endpoint-input=""
                />
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-card-view-custom-endpoint-save=""
                  onClick={applyCustomEndpoint}
                >
                  {locale === 'en' ? 'Save endpoint' : '保存端点'}
                </button>
                {endpointDraft.trim() !== '' || routing.savedEndpointOrigin !== null ? (
                  <button
                    type="button"
                    className="wb-toolbar-btn"
                    data-card-view-custom-endpoint-clear=""
                    onClick={clearCustomEndpoint}
                  >
                    {locale === 'en' ? 'Clear' : '清除'}
                  </button>
                ) : null}
              </div>
              {endpointError ? (
                <p className="wb-card-view-endpoint-error" role="alert" data-card-view-custom-endpoint-error="">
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

          <div className="wb-auto-title-audit" data-card-view-audit="">
            <div className="wb-auto-title-audit-head">
              <span>{locale === 'en' ? 'Redacted decision status & usage ledger' : '脱敏决策状态与用量汇总'}</span>
            </div>

            {diag.auditLoading && diag.auditResult === null ? (
              <div className="wb-auto-title-empty" data-card-view-audit-loading="">
                {locale === 'en' ? 'Loading redacted decision ledger…' : '正在读取脱敏决策账本…'}
              </div>
            ) : !diag.auditResult || !diag.auditResult.ok ? (
              <div className="wb-auto-title-offline" role="status" data-card-view-audit-offline="">
                {locale === 'en'
                  ? 'Host card decision service is offline or unavailable; long answers remain safely height-clamped locally.'
                  : '当前无法连接宿主卡面决策服务（离线或路由未就绪）；画布长回答将继续启用本地确定性限高预览。'}
              </div>
            ) : (
              <>
                <dl className="wb-card-view-stats" data-card-view-audit-stats="">
                  <div className="wb-auto-title-stat" data-card-view-stat="calls">
                    <dt>{locale === 'en' ? 'Total decisions' : '累计决策'}</dt>
                    <dd>{diag.auditResult.data.totalCalls.toLocaleString()}</dd>
                  </div>
                  <div className="wb-auto-title-stat" data-card-view-stat="upgraded-compact">
                    <dt>{locale === 'en' ? 'Upgraded / Compact' : '升级交互 / 保持精简'}</dt>
                    <dd>
                      {diag.auditResult.data.upgradedCount.toLocaleString()} / {diag.auditResult.data.keptCompactCount.toLocaleString()}
                    </dd>
                  </div>
                  <div className="wb-auto-title-stat" data-card-view-stat="fallback-error">
                    <dt>{locale === 'en' ? 'Fallback / Error' : '兜底回退 / 异常'}</dt>
                    <dd>
                      {diag.auditResult.data.fallbackCount.toLocaleString()} / {diag.auditResult.data.errorCount.toLocaleString()}
                    </dd>
                  </div>
                  <div className="wb-auto-title-stat" data-card-view-stat="latency-tokens">
                    <dt>{locale === 'en' ? 'Avg latency / Input tokens' : '平均耗时 / 输入 Token'}</dt>
                    <dd>
                      {diag.auditResult.data.avgDurationMs.toLocaleString()} ms · {diag.auditResult.data.totalInputTokens.toLocaleString()}
                    </dd>
                  </div>
                </dl>

                {diag.recentEvents.length === 0 ? (
                  <div className="wb-auto-title-empty" data-card-view-audit-empty="">
                    {locale === 'en'
                      ? 'No recent card view decisions recorded yet. Only redacted status, driver, timing, and token counts are stored.'
                      : '暂无近期卡面决策记录（仅记录脱敏状态、驱动类型、耗时与 token 计数，不保存对话原文）。'}
                  </div>
                ) : (
                  <ul className="wb-card-view-events" data-card-view-audit-events="">
                    {diag.recentEvents.map((ev, index) => (
                      <li
                        key={`${ev.timestamp}-${ev.driver}-${index}`}
                        className="wb-card-view-event"
                        data-card-view-audit-row=""
                      >
                        <span className="wb-card-view-event-main">
                          <span className="wb-auto-title-event-time">{formatAuditTimestamp(ev.timestamp)}</span>
                          <span className={`wb-card-view-driver-pill is-${ev.driver}`}>{ev.driver}</span>
                          <span className="wb-auto-title-event-model" title={ev.model ?? 'local'}>
                            {ev.model ?? 'local'}
                          </span>
                          <span>{ev.durationMs}ms</span>
                          <span className="wb-card-view-event-outcome">
                            {formatCardViewAuditOutcome(ev, locale)}
                          </span>
                        </span>
                        <span className={`wb-card-view-event-dot is-${ev.status}`} aria-hidden="true" />
                      </li>
                    ))}
                  </ul>
                )}

                <p className="wb-settings-note wb-auto-title-privacy">
                  {locale === 'en'
                    ? 'Audit ledger stores only redacted status codes, driver type, model ID, latency, and token counts — never raw conversation text.'
                    : '账本仅记录脱敏状态码、驱动类型、模型、耗时与 token 计数，绝不保存对话原文。'}
                </p>
              </>
            )}
          </div>
        </div>
      </details>
    </section>
  );
}
