import { useMemo, useState } from 'react';
import { useDomainExtensions, useDomainReportPresets } from '../lib/domain-extensions.ts';
import { useWorkbench } from '../store.ts';

type StageCategory = 'overview' | 'presets' | 'artifacts' | `pack:${string}`;

export function SessionModeRoute() {
  const sessionModeWorkspaceId = useWorkbench((state) => state.sessionModeWorkspaceId);
  const sessionModeSessionId = useWorkbench((state) => state.sessionModeSessionId);
  const enterCanvasMode = useWorkbench((state) => state.enterCanvasMode);
  const locale = useWorkbench((state) => state.locale);
  const domainExtensions = useDomainExtensions();
  const domainReportPresets = useDomainReportPresets();
  const [category, setCategory] = useState<StageCategory>('overview');

  const isEn = locale === 'en';
  const packFilterEntries = useMemo(() => {
    const seen = new Set<string>();
    const entries: Array<{ packId: string; label: string; count: number }> = [];
    for (const preset of domainReportPresets) {
      if (seen.has(preset.packId)) continue;
      seen.add(preset.packId);
      const ext = domainExtensions.find((item) => item.id === preset.packId);
      entries.push({
        packId: preset.packId,
        label: ext?.name?.trim() || preset.packId,
        count: domainReportPresets.filter((item) => item.packId === preset.packId).length,
      });
    }
    return entries;
  }, [domainExtensions, domainReportPresets]);

  const visiblePresets = useMemo(() => {
    if (category === 'artifacts') return [];
    if (category.startsWith('pack:')) {
      const packId = category.slice(5);
      return domainReportPresets.filter((preset) => preset.packId === packId);
    }
    return domainReportPresets;
  }, [category, domainReportPresets]);

  return (
    <div
      className="wb-session-stage-shell"
      data-session-mode-route=""
      data-session-workspace-id={sessionModeWorkspaceId ?? ''}
      data-session-active-id={sessionModeSessionId ?? ''}
    >
      <section
        className="wb-report-stage"
        data-workspace-report-stage=""
        aria-label={isEn ? 'Workspace Report Stage' : '工作区报表台'}
      >
        <div className="wb-report-stage-bar">
          <div className="wb-report-stage-tabs" role="tablist" aria-label={isEn ? 'Report stage categories' : '报表台分类'}>
            <span className="wb-report-stage-kicker">{isEn ? 'Workspace Report Stage' : '工作区报表台'}</span>
            {(
              [
                ['overview', isEn ? 'Overview' : '总览'],
                ['presets', isEn ? 'Preset Reports' : '预设报表'],
                ['artifacts', isEn ? 'Session Artifacts' : '会话产物'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={category === key}
                className={`wb-report-stage-tab${category === key ? ' is-active' : ''}`}
                data-report-stage-tab={key}
                onClick={() => setCategory(key)}
              >
                {label}
              </button>
            ))}
            {packFilterEntries.map((pack) => {
              const key: StageCategory = `pack:${pack.packId}`;
              return (
                <button
                  key={pack.packId}
                  type="button"
                  role="tab"
                  aria-selected={category === key}
                  className={`wb-report-stage-tab${category === key ? ' is-active' : ''}`}
                  data-report-stage-tab={key}
                  onClick={() => setCategory(key)}
                >
                  {pack.label}
                </button>
              );
            })}
          </div>
          <div className="wb-report-stage-actions">
            <span className="wb-report-stage-meta" data-report-stage-preset-count={domainReportPresets.length}>
              {isEn ? `${domainReportPresets.length} presets` : `${domainReportPresets.length} 预设报表`}
            </span>
            <button
              type="button"
              className="wb-toolbar-btn"
              data-session-return-canvas=""
              onClick={() => enterCanvasMode()}
            >
              {isEn ? 'Back to Canvas' : '返回画布'}
            </button>
          </div>
        </div>

        {!sessionModeWorkspaceId ? (
          <div className="wb-report-stage-unbound" role="status" data-session-unbound-banner="">
            <div className="wb-report-stage-unbound-title">
              {isEn ? 'No workspace bound for Session Mode' : '当前会话模式未绑定工作区'}
            </div>
            <p className="wb-report-stage-unbound-desc">
              {isEn
                ? 'Choose a workspace from the header or left sidebar to load read-only preset reports and workspace datasets, or continue chatting directly on the right.'
                : '可在顶栏或左侧边栏选择本地工作区以加载预设报表与本地只读数据源，也可以在右侧直接展开通用对话。'}
            </p>
          </div>
        ) : null}

        <div className="wb-report-stage-grid" data-report-stage-grid="">
          {visiblePresets.map((preset) => (
            <article
              key={`${preset.packId}:${preset.id}`}
              className="wb-report-stage-card"
              data-report-preset-card={preset.id}
            >
              <div className="wb-report-stage-card-head">
                <span className="wb-report-stage-chip">
                  {isEn ? `Preset · ${preset.packId}` : `预设报表 · ${preset.packId}`}
                </span>
                <span className="wb-report-stage-kind">{preset.mode}</span>
              </div>
              <h2 className="wb-report-stage-card-title">{preset.title}</h2>
              {preset.description ? (
                <p className="wb-report-stage-card-desc">{preset.description}</p>
              ) : null}
            </article>
          ))}

          {visiblePresets.length === 0 ? (
            <article className="wb-report-stage-card wb-report-stage-card--empty" data-report-stage-placeholder="">
              <div className="wb-report-stage-card-head">
                <span className="wb-report-stage-chip">
                  {sessionModeWorkspaceId
                    ? (isEn ? 'Workspace Stage Ready' : '工作区报表台就绪')
                    : (isEn ? 'MIT Base Stage' : '通用底座视图')}
                </span>
              </div>
              <h2 className="wb-report-stage-card-title">
                {sessionModeWorkspaceId
                  ? (isEn ? `Workspace: ${sessionModeWorkspaceId}` : `当前工作区：${sessionModeWorkspaceId}`)
                  : (isEn ? 'Session artifacts & read-only presets' : '预设报表与会话产物舞台')}
              </h2>
              <p className="wb-report-stage-card-desc">
                {isEn
                  ? 'Domain-pack presets, local .phytory/reports/*.json read-only queries, and live session charts appear here without modifying canvas layout.'
                  : '此处将统一汇聚已启用领域包的预设报表、工作区 .phytory/reports/*.json 只读查询与当前会话产出的受控图表及组合视图。'}
              </p>
            </article>
          ) : null}
        </div>
      </section>

      <aside
        className="wb-session-chat-pane"
        data-session-chat-pane=""
        aria-label={isEn ? 'Session Chat' : '会话栏'}
      >
        <div className="wb-session-chat-head">
          <div className="wb-session-chat-title-group">
            <span className="wb-session-chat-kicker">{isEn ? 'Session' : '当前会话'}</span>
            <h2 className="wb-session-chat-title" data-session-chat-active-id={sessionModeSessionId ?? ''}>
              {sessionModeSessionId
                ? sessionModeSessionId
                : (isEn ? 'New session' : '待创建或选择会话')}
            </h2>
          </div>
          {sessionModeWorkspaceId ? (
            <span className="wb-report-stage-chip" data-session-chat-workspace={sessionModeWorkspaceId}>
              {sessionModeWorkspaceId}
            </span>
          ) : null}
        </div>

        <div className="wb-session-chat-body" data-session-chat-body="">
          <p className="wb-session-chat-empty">
            {sessionModeSessionId
              ? (isEn
                ? `Connected to session ${sessionModeSessionId}. Live streaming conversation and read-only stage actions mount in Slice 3.`
                : `已定位会话 ${sessionModeSessionId}。流式对话、工具回执、运行时宿主审批与只读舞台动作将在下一阶段接入。`)
              : (isEn
                ? 'Select any session from the left sidebar or start a new session to work alongside the Workspace Report Stage.'
                : '从左侧边栏选择任意会话，或点击「+ 新会话」留在工作台内展开对话并联动中栏报表台。')}
          </p>
        </div>

        <div className="wb-session-chat-foot" data-session-chat-composer-shell="">
          <div className="wb-session-chat-composer-hint">
            {isEn
              ? 'Supports / Phytory Skills, @ workspace file references, and report card citations.'
              : '支持 / 禾络技能、@ 工作区文件引用，以及中栏报表卡片显式引用追问。'}
          </div>
        </div>
      </aside>
    </div>
  );
}
