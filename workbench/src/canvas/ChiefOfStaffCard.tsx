import { useState } from 'react';
import { Handle, Position } from '@xyflow/react';
import type { ChiefOfStaffState } from '../../../packages/workbench-protocols/src/phytory-chief-contract.mjs';
import {
  decideChiefProposalApi,
  delegateChiefTaskApi,
  ensureChiefOfStaffApi,
  readChiefWikiIndexApi,
  rolloverChiefSessionApi,
  upsertChiefCanvasNode,
} from '../lib/phytory-chief-client.ts';
import { computeSmartZoneStatus } from '../lib/smart-zone.ts';
import { useZoomTier } from '../lib/use-zoom-tier.ts';
import { useWorkbench } from '../store.ts';
import { SmartZoneBadge } from './SmartZoneBadge.tsx';
import { OverviewCardShell } from './nodes/OverviewCardShell.tsx';
import type { WorkbenchCardProps } from './types.ts';

/**
 * Pinned `/chief-of-staff` long-horizon coordinator node card (Spec #33, Ticket #48).
 *
 * Architectural invariants:
 * - Workspace singleton pinned top-level node + optional per-map topic chief sharing `.phytory/wiki/`
 * - Strictly excluded from blocking work-item DAG
 * - Mandatory `.phytory/wiki/index.md` read before decisions/delegation
 * - Auto-delegates ONLY read-only AFK tasks returning compact Decision Briefs (`decision-brief/1`)
 * - Gates all write actions, `After friction` improvements, retro writeback, `user-only` skills,
 *   and recurring schedules (routed to `/loop-me` or `/software-factory`) behind explicit human click
 * - Smart Zone over-threshold (`>= 150k` tokens): one-click "Wiki 沉淀 + `/handoff` 滚动接续"
 */
export function ChiefOfStaffCard({ id, data, selected }: WorkbenchCardProps) {
  const tier = useZoomTier();
  const chief = data.chiefOfStaff as ChiefOfStaffState | undefined;
  const readOnly = useWorkbench((s) => s.readOnly);
  const notify = useWorkbench((s) => s.notify);
  const phytorySnapshot = useWorkbench((s) => s.phytorySnapshot);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [customPrompt, setCustomPrompt] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);

  if (!chief) return null;

  const effectiveTokens = Math.max(data.tokenCount ?? 0, chief.tokenCount ?? 0);
  const smartZone = computeSmartZoneStatus(effectiveTokens);
  const pendingProposals = chief.proposals.filter((p) => p.status === 'pending');
  const efforts = (phytorySnapshot?.workItems ?? []).filter((w) => w.kind === 'effort');

  const syncChiefNode = (nextChief: ChiefOfStaffState) => {
    useWorkbench.setState((state) => ({
      nodes: upsertChiefCanvasNode(state.nodes, nextChief),
      dirty: true,
      revision: state.revision + 1,
    }));
  };

  const handleReadWikiIndex = async () => {
    if (busyAction) return;
    setBusyAction('read-wiki');
    try {
      const res = await readChiefWikiIndexApi({
        workspaceId: chief.workspaceId,
        scope: chief.scope,
        effortSlug: chief.effortSlug,
      });
      syncChiefNode(res.chief);
      notify('success', `已读取 ${res.indexPath}（共 ${res.wikiPageCount} 页，${res.staleWikiCount} 页待复核）。`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '读取工作区百科索引失败');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDelegate = async (input: {
    kind: string;
    title: string;
    prompt: string;
    targetSkill?: string | null;
    readOnly: boolean;
    recurring?: boolean;
    batch?: boolean;
  }) => {
    if (busyAction) return;
    setBusyAction(input.kind);
    try {
      const res = await delegateChiefTaskApi({
        workspaceId: chief.workspaceId,
        scope: chief.scope,
        effortSlug: chief.effortSlug,
        kind: input.kind,
        title: input.title,
        prompt: input.prompt,
        targetSkill: input.targetSkill ?? null,
        readOnly: input.readOnly,
        recurring: input.recurring,
        batch: input.batch,
      });
      syncChiefNode(res.chief);
      if (res.status === 'proposal_required') {
        notify('info', `已拦截并生成待批准建议卡：${res.proposal?.title ?? input.title}`);
      } else {
        notify(
          'success',
          res.retroSuggested
            ? `${res.brief.title} 已回报（已达到只读 /retro 抽样节点，可一键起草复盘草案）。`
            : `${res.brief.title} 已回报。`,
        );
      }
      setCustomPrompt('');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '主控台委派失败');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDecideProposal = async (proposalId: string, decision: 'approve' | 'reject') => {
    if (busyAction || readOnly) return;
    setBusyAction(`prop:${proposalId}`);
    try {
      const res = await decideChiefProposalApi({
        workspaceId: chief.workspaceId,
        proposalId,
        decision,
        humanConfirmed: true,
        scope: chief.scope,
        effortSlug: chief.effortSlug,
      });
      syncChiefNode(res.chief);
      notify('success', decision === 'approve' ? `已批准：${res.proposal.title}` : `已驳回：${res.proposal.title}`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '审批操作失败');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRollover = async () => {
    if (busyAction || readOnly) return;
    setBusyAction('rollover');
    try {
      const res = await rolloverChiefSessionApi({
        workspaceId: chief.workspaceId,
        scope: chief.scope,
        effortSlug: chief.effortSlug,
        currentSessionId: chief.sessionId ?? data.dshSessionId ?? `chief-old-${Date.now()}`,
        tokensAtRollover: effectiveTokens,
        summary: customPrompt.trim() || `${chief.title} 阶段共识沉淀并滚动切入 Fresh 主控会话`,
        bullets: chief.briefs.slice(0, 3).map((b) => b.headline),
      });
      syncChiefNode(res.chief);
      notify('success', `已沉淀共识至 ${res.wikiDigest.relativePath} 并切入干净会话 ${res.freshSessionId}。`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '滚动接续失败');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeriveMapChief = async (effortSlug: string, effortTitle: string) => {
    if (!effortSlug || busyAction) return;
    setBusyAction(`map:${effortSlug}`);
    try {
      const res = await ensureChiefOfStaffApi({
        workspaceId: chief.workspaceId,
        scope: 'map',
        effortSlug,
        title: `课题主控 · ${effortTitle}`,
      });
      syncChiefNode(res.chief);
      notify('success', `已派生课题主控节点「${res.chief.title}」，与工作区主控共享 .phytory/wiki/。`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '派生课题主控失败');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <article
      className={`wb-node wb-node--chief wb-node--${tier}${selected ? ' is-selected' : ''}`}
      data-workbench-node-id={id}
      data-chief-node={id}
      data-chief-scope={chief.scope}
      data-chief-tokens={effectiveTokens}
      data-node-kind="thought"
      data-node-tier={tier}
      role="group"
      aria-label={chief.title}
      onClick={() => useWorkbench.getState().select(id)}
    >
      <Handle type="target" position={Position.Left} id="in" isConnectable={false} className="wb-handle wb-handle--anchor wb-handle--anchor-left" />
      <Handle type="source" position={Position.Right} id="out" isConnectable={false} className="wb-handle wb-handle--anchor wb-handle--anchor-right" />

      {tier === 'overview' ? (
        <OverviewCardShell
          icon="compass"
          tone="workflow"
          title={chief.title}
          summary={`百科 ${chief.wikiPageCount} 页 · 待批 ${pendingProposals.length} · 简报 ${chief.briefs.length}`}
          status={smartZone === 'over' ? 'waiting' : pendingProposals.length > 0 ? 'waiting' : 'draft'}
          statusLabel={smartZone === 'over' ? '建议滚动接续' : chief.scope === 'workspace' ? '工作区单例主控' : '课题主控'}
        />
      ) : (
        <>
          <div className="wb-node-head drag-handle">
            <span className="wb-chief-pin-pill" data-chief-pin-badge={chief.scope}>
              {chief.scope === 'workspace' ? '钉选 · 工作区主控台' : `课题主控 · ${chief.effortSlug}`}
            </span>
            <span className="wb-chief-meta-pill" data-chief-non-dag="true">不进阻塞 DAG</span>
            <SmartZoneBadge tokens={effectiveTokens} />
            <span className="wb-spacer" />
            <button
              type="button"
              className="wb-toolbar-btn nodrag nopan"
              data-chief-read-wiki={id}
              disabled={busyAction !== null}
              onClick={(event) => {
                event.stopPropagation();
                void handleReadWikiIndex();
              }}
            >
              {busyAction === 'read-wiki' ? '读取中…' : '读百科索引'}
            </button>
          </div>

          <div className="wb-chief-body nodrag nopan" onClick={(event) => event.stopPropagation()}>
            <div className="wb-chief-wiki-bar" data-chief-wiki-status={chief.wikiIndexReadAt ? 'read' : 'unread'}>
              <span>
                <strong>.phytory/wiki/index.md</strong> · {chief.wikiPageCount} 页
                {chief.staleWikiCount > 0 ? `（${chief.staleWikiCount} 页过期）` : ''}
              </span>
              <span className="wb-chief-wiki-time">
                {chief.wikiIndexReadAt ? `已读于 ${chief.wikiIndexReadAt.slice(11, 19)}` : '决策/委派前必读'}
              </span>
            </div>

            {smartZone === 'over' ? (
              <div className="wb-chief-rollover-banner" data-chief-rollover-banner={id}>
                <div>
                  <strong>主控上下文已超区（{Math.round(effectiveTokens / 1000)}k tokens）</strong>
                  <p>把耐久共识带日期与版本锚点写进工作区百科，原地换入干净 Fresh 主控会话（不用有损 /compact）。</p>
                </div>
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-chief-rollover-btn={id}
                  disabled={busyAction !== null || readOnly}
                  onClick={() => void handleRollover()}
                >
                  {busyAction === 'rollover' ? '滚动接续中…' : 'Wiki 沉淀 + /handoff 滚动接续'}
                </button>
              </div>
            ) : null}

            <div className="wb-chief-section">
              <div className="wb-chief-section-title">只读 AFK 自动委派（回报决策简报）</div>
              <div className="wb-chief-actions-row">
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-chief-delegate-lint={id}
                  disabled={busyAction !== null}
                  onClick={() => void handleDelegate({
                    kind: 'wiki-lint',
                    title: 'Wiki Lint 只读巡检',
                    prompt: '巡检 .phytory/wiki/ 过期锚点与工作项解析异常',
                    readOnly: true,
                  })}
                >
                  Wiki Lint 巡检
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-chief-delegate-research={id}
                  disabled={busyAction !== null}
                  onClick={() => void handleDelegate({
                    kind: 'fact-research',
                    title: '只读事实调研',
                    prompt: customPrompt.trim() || '结合工作区百科索引查阅当前核心假设的一手资料',
                    targetSkill: 'research',
                    readOnly: true,
                  })}
                >
                  事实调研
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-chief-delegate-retro={id}
                  disabled={busyAction !== null}
                  onClick={() => void handleDelegate({
                    kind: 'retro-readonly',
                    title: '只读 /retro 草案分析',
                    prompt: '回溯近期出错或每 5 次子代理会话起草复盘改进项（只读，不落盘）',
                    readOnly: true,
                  })}
                >
                  只读 /retro 草案
                </button>
              </div>

              <div className="wb-chief-section-title">写态 / user-only / 周期化提议（严禁静默执行，必先呈建议卡）</div>
              <div className="wb-chief-actions-row">
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-chief-propose-tospec={id}
                  disabled={busyAction !== null}
                  onClick={() => void handleDelegate({
                    kind: 'workflow-advance',
                    title: '推进 /to-spec 冻结规格',
                    prompt: customPrompt.trim() || '全部前置决策票已收口，提议启动 /to-spec 冻结规格',
                    targetSkill: 'to-spec',
                    readOnly: false,
                  })}
                >
                  提议 /to-spec
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-chief-propose-friction={id}
                  disabled={busyAction !== null}
                  onClick={() => void handleDelegate({
                    kind: 'after-friction',
                    title: 'After friction 环境改良',
                    prompt: customPrompt.trim() || '沉淀本轮排障经验到项目导航说明与检查清单',
                    readOnly: false,
                  })}
                >
                  After friction 改良
                </button>
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-chief-propose-loop={id}
                  disabled={busyAction !== null}
                  onClick={() => void handleDelegate({
                    kind: 'schedule-loop',
                    title: '定时巡检提议（转 /loop-me）',
                    prompt: customPrompt.trim() || '每周巡检工作区百科过期锚点并推送简报',
                    readOnly: true,
                    recurring: true,
                  })}
                >
                  提议周期化
                </button>
              </div>

              <input
                type="text"
                className="wb-chief-prompt-input"
                data-chief-prompt-input={id}
                placeholder="补充本次调研焦点、建议说明或沉淀摘要（可选）…"
                value={customPrompt}
                onChange={(event) => setCustomPrompt(event.target.value)}
              />
            </div>

            {pendingProposals.length > 0 ? (
              <div className="wb-chief-section" data-chief-proposals-list={id}>
                <div className="wb-chief-section-title">待你点击批准（{pendingProposals.length}）</div>
                {pendingProposals.map((prop) => (
                  <div key={prop.id} className="wb-chief-proposal-card" data-chief-proposal-card={prop.id}>
                    <div className="wb-chief-proposal-head">
                      <strong>{prop.title}</strong>
                      {prop.routeSuggestion ? (
                        <span className="wb-chief-route-pill">
                          转入 /{prop.routeSuggestion.targetSkill}
                        </span>
                      ) : null}
                    </div>
                    <p className="wb-chief-proposal-reason">{prop.blockedReason}</p>
                    <div className="wb-chief-proposal-actions">
                      <button
                        type="button"
                        className="wb-toolbar-btn wb-toolbar-btn--primary"
                        data-chief-proposal-approve={prop.id}
                        disabled={busyAction !== null || readOnly}
                        onClick={() => void handleDecideProposal(prop.id, 'approve')}
                      >
                        批准
                      </button>
                      <button
                        type="button"
                        className="wb-toolbar-btn"
                        data-chief-proposal-reject={prop.id}
                        disabled={busyAction !== null || readOnly}
                        onClick={() => void handleDecideProposal(prop.id, 'reject')}
                      >
                        驳回
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : null}

            <div className="wb-chief-section" data-chief-briefs-list={id}>
              <div className="wb-chief-section-title">决策简报（Brief 优先，共 {chief.briefs.length} 条）</div>
              {chief.briefs.length === 0 ? (
                <p className="wb-chief-empty">暂无简报；点击上方只读委派或读取百科索引开始统筹。</p>
              ) : (
                chief.briefs.slice(0, 3).map((brief) => (
                  <div
                    key={brief.id}
                    className={`wb-chief-brief-card is-${brief.status}`}
                    data-chief-brief-card={brief.id}
                  >
                    <div className="wb-chief-brief-title">{brief.title}</div>
                    <p className="wb-chief-brief-headline">{brief.headline}</p>
                    {brief.findings.length > 0 ? (
                      <ul className="wb-chief-brief-findings">
                        {brief.findings.slice(0, 3).map((f, idx) => <li key={idx}>{f}</li>)}
                      </ul>
                    ) : null}
                  </div>
                ))
              )}
            </div>

            {chief.scope === 'workspace' && efforts.length > 0 ? (
              <div className="wb-chief-section">
                <div className="wb-chief-section-title">按探索地图派生课题主控（共享 .phytory/wiki/）</div>
                <div className="wb-chief-actions-row">
                  {efforts.map((eff) => (
                    <button
                      key={eff.id}
                      type="button"
                      className="wb-toolbar-btn"
                      data-chief-derive-map={eff.slug}
                      disabled={busyAction !== null}
                      onClick={() => void handleDeriveMapChief(eff.slug, eff.title)}
                    >
                      + 课题主控：{eff.title}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {chief.sessionHistory.length > 0 ? (
              <div className="wb-chief-history" data-chief-history-list={id}>
                <button
                  type="button"
                  className="wb-link-btn"
                  data-chief-history-toggle={id}
                  onClick={() => setHistoryOpen((v) => !v)}
                >
                  {historyOpen ? '收起历史会话指针' : `查看已归档历史会话指针（${chief.sessionHistory.length}）`}
                </button>
                {historyOpen ? (
                  <ul className="wb-chief-history-items">
                    {chief.sessionHistory.map((item) => (
                      <li key={`${item.sessionId}-${item.archivedAt}`} data-chief-history-item={item.sessionId}>
                        <code>{item.sessionId}</code>（{Math.round(item.tokensAtRollover / 1000)}k）→
                        <span> Wiki: <code>{item.wikiAnchorPath}</code></span>
                        <span> · Handoff: <code>{item.handoffPath}</code></span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </div>
        </>
      )}
    </article>
  );
}
