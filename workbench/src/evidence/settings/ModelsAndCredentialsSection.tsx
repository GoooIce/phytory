import type { HostModelCatalogSnapshot } from '../../lib/host-environment-port.ts';
import type { WorkbenchLocale } from '../../lib/settings.ts';
import {
  computeModelChannelSelection,
  formatSettingsModelOptionLabel,
  type ModelChannelViewModel,
} from '../../lib/settings-slices/model-channel-slice.ts';

export function ModelsSettingsSection({
  snapshot,
  viewModel,
  agentReasoningEffort,
  locale,
  focused,
  onSelectModel,
  onSelectReasoningEffort,
}: {
  snapshot: HostModelCatalogSnapshot;
  viewModel: ModelChannelViewModel;
  agentReasoningEffort: string;
  locale: WorkbenchLocale;
  focused: boolean;
  onSelectModel: (settingsModelId: string) => void;
  onSelectReasoningEffort: (effort: string) => void;
}) {
  return (
    <section
      className="wb-settings-card"
      data-settings-section="models"
      data-settings-focused={focused ? 'true' : undefined}
    >
      <h2>模型与推理强度</h2>
      {snapshot.error ? <div className="wb-index-warning" role="status" data-model-error="">{snapshot.error}</div> : null}
      <label className="wb-settings-field">
        <span>原生对话模型</span>
        <select
          value={viewModel.selectedModel}
          onChange={(event) => {
            const change = computeModelChannelSelection({
              nextValue: event.target.value,
              currentEffort: agentReasoningEffort,
              catalog: viewModel.modelCatalog,
            });
            onSelectModel(change.settingsModelId);
            if (change.shouldUpdateReasoningEffort) {
              onSelectReasoningEffort(change.nextReasoningEffort);
            }
          }}
          disabled={snapshot.loading}
          data-model-select=""
        >
          {viewModel.modelOptions.map((model) => (
            <option key={model.id} value={model.id} data-model-option={model.id}>
              {formatSettingsModelOptionLabel(model, viewModel.resolvedHostDefault, viewModel.modelCatalog, locale)}
            </option>
          ))}
          {!viewModel.hasSelectedInCatalog ? (
            <option key={viewModel.selectedModel} value={viewModel.selectedModel} data-model-option={viewModel.selectedModel}>
              {viewModel.selectedModel}
            </option>
          ) : null}
        </select>
      </label>
      {viewModel.resolvedEntry.supportsReasoning ? (
        <label className="wb-settings-field">
          <span>{locale === 'en' ? 'Default reasoning effort' : '默认推理强度'}</span>
          <select
            value={viewModel.effectiveReasoningEffort}
            onChange={(event) => onSelectReasoningEffort(event.target.value)}
            disabled={snapshot.loading}
            data-reasoning-effort-select=""
          >
            <option value="">
              {viewModel.defaultEffortLabel
                ? (locale === 'en' ? `Follow model default (${viewModel.defaultEffortLabel})` : `跟随模型默认（${viewModel.defaultEffortLabel}）`)
                : (locale === 'en' ? 'Follow model default' : '跟随模型默认')}
            </option>
            {viewModel.localizedEfforts.map((effort) => (
              <option key={effort.id} value={effort.id} data-reasoning-effort-option={effort.id}>
                {effort.name ?? effort.id}{effort.description ? ` · ${effort.description}` : ''}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <div className="wb-settings-field">
          <span>{locale === 'en' ? 'Default reasoning effort' : '默认推理强度'}</span>
          <p className="wb-settings-note wb-settings-effort-unsupported" data-reasoning-effort-unsupported="">
            {locale === 'en' ? 'Current model does not support adjusting reasoning effort' : '当前模型不支持调节推理强度'}
          </p>
        </div>
      )}
      <p className="wb-settings-note">
        {snapshot.loading
          ? '读取模型目录…'
          : `当前默认模型：${snapshot.defaultLabel ?? '未记录'}（已接入 ${snapshot.totalCount} 个可用模型）`}
      </p>
      <div className="wb-settings-tags">
        <span>{snapshot.totalCount} 模型</span>
        {snapshot.capabilities?.webSearch === true ? <span>web search</span> : null}
        {snapshot.capabilities?.scholarSearch === true ? <span>scholar</span> : null}
        {snapshot.capabilities?.vision === true ? <span>vision</span> : null}
      </div>
    </section>
  );
}

export function CredentialsVaultSection({
  snapshot,
  focused,
  onOpenModelConnection,
}: {
  snapshot: HostModelCatalogSnapshot;
  focused: boolean;
  onOpenModelConnection: () => void;
}) {
  return (
    <section
      className="wb-settings-card"
      data-settings-section="keys"
      data-settings-focused={focused ? 'true' : undefined}
    >
      <div className="wb-settings-card-head">
        <h2>本机凭证保险库与模型接入</h2>
        {snapshot.canOpenModelConnection ? (
          <button
            type="button"
            className="wb-toolbar-btn wb-toolbar-btn--primary"
            data-settings-open-model-connection=""
            onClick={onOpenModelConnection}
          >
            管理模型接入
          </button>
        ) : null}
      </div>
      <p className="wb-settings-note">
        所有模型密钥与账号授权令牌均经宿主只写通道保存在本机凭证保险库（OS Keychain / DPAPI），绝不写入浏览器 localStorage，也不向渲染进程回读明文。
      </p>
      <dl className="wb-settings-kv" data-credential-vault-status="">
        <dt>存储位置</dt><dd>宿主本机凭证保险库（OS 加密）</dd>
        <dt>浏览器存储</dt><dd>零明文密钥（只写通道，已自动清理历史残留）</dd>
        <dt>Magpie 网关</dt>
        <dd data-credential-magpie-status="">
          {snapshot.connectionSummary?.magpie.connected
            ? `${snapshot.connectionSummary.magpie.baseURL}（${snapshot.connectionSummary.magpie.modelCount} 个模型）`
            : '未接入'}
        </dd>
        <dt>DeepSeek 账号</dt>
        <dd data-credential-deepseek-status="">
          {snapshot.connectionSummary?.deepseek.signedIn
            ? (snapshot.connectionSummary.deepseek.label ? `已登录 · ${snapshot.connectionSummary.deepseek.label}` : '已登录')
            : '未登录'}
        </dd>
        <dt>已注册模型</dt><dd>{snapshot.totalCount > 0 ? `${snapshot.totalCount} 个模型可用` : '未记录'}</dd>
      </dl>
      <p className="wb-settings-note" data-search-exemption="">
        检索边界说明：原生对话运行本地 Agent 工具循环，网络与学术检索由当前启用的工具按需调用；模型网关与账号凭据统一由本机只写凭证库托管。
      </p>
    </section>
  );
}
