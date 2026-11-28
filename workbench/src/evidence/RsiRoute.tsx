import { writeClipboardText } from '../lib/browser-compat.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../canvas/icons.tsx';
import { HostedProposalPanel } from './HostedProposalPanel.tsx';
import {
  NO_PROPOSAL_LABEL,
  NO_PROPOSAL_SUBMIT_LABEL,
  POLICY_KEYS,
  PROPOSAL_STORAGE_KEY,
  PROPOSAL_SUBMIT_LABEL,
  appendNoProposal,
  appendProposalRequest,
  buildProposalRequest,
  governanceAudit,
  recordNoProposal,
  type GovernanceAuditEntry,
  type ProposalDraftInput,
  type ProposalIssue,
  type ProposalStorage,
} from '../lib/governance/proposal.ts';
import { startResearchLabDraft } from '../lib/host-bridge.ts';
import { rsiCyclePrompt } from '../lib/hypothesis/ledger.ts';
import { useWorkbench } from '../store.ts';
import {
  getRsiCycle,
  getRsiPolicy,
  listRsiCycles,
  listRsiPolicies,
  type RsiCycleDetail,
  type RsiCycleList,
  type RsiGateSide,
  type RsiPolicyDetail,
  type RsiPolicyList,
} from '../lib/rsi/client.ts';

function value(input: unknown): string {
  if (input === null || input === undefined || input === '') return 'not_recorded';
  if (typeof input === 'number') return Number.isFinite(input) ? String(input) : 'not_recorded';
  return String(input);
}

function decisionWord(decision: string | null | undefined): string {
  if (decision === 'accepted') return '已接受';
  if (decision === 'rejected') return '已拒绝';
  return '未决定';
}

function GateSide({ title, side }: { title: string; side: RsiGateSide }) {
  return (
    <div className="wb-rsi-gate" data-rsi-gate-side={title}>
      <h4>{title}</h4>
      {side.status === 'not_run' ? (
        <div className="wb-index-state">未评估</div>
      ) : (
        <>
          <dl className="wb-rsi-kv">
            <dt>synthetic passed</dt><dd>{value(side.synthetic_passed_count)} · {side.synthetic_passed === true ? '通过' : side.synthetic_passed === false ? '失败' : '未评估'}</dd>
            <dt>runs</dt><dd>{value(side.aggregate?.runs)}</dd>
            <dt>executed</dt><dd>{value(side.aggregate?.executed_tasks)}</dd>
            <dt>preflight skipped</dt><dd>{value(side.aggregate?.preflight_skipped)}</dd>
            <dt>condition</dt><dd>{side.aggregate?.condition_decisive === true ? 'decisive' : side.aggregate?.condition_decisive === false ? 'not_decisive' : '未评估'} · {value(side.aggregate?.condition_outcome)}</dd>
          </dl>
          <table className="wb-index-table wb-rsi-table">
            <thead><tr><th scope="col">synthetic known-truth</th><th scope="col">结果</th></tr></thead>
            <tbody>
              {(side.synthetic ?? []).map((record) => (
                <tr key={record.name} data-rsi-synthetic={record.name}>
                  <td>{record.name}</td>
                  <td>{record.passed === true ? '通过' : record.passed === false ? '失败' : '未评估'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className="wb-index-table wb-rsi-table">
            <thead><tr><th scope="col">seeded probe</th><th scope="col">结果</th><th scope="col">detail</th></tr></thead>
            <tbody>
              {(side.seeded_probes ?? []).map((probe) => (
                <tr key={String(probe.name)} data-rsi-probe={String(probe.name)}>
                  <td>{value(probe.name)}</td>
                  <td>{probe.passed ? '通过' : '失败'}</td>
                  <td>{value(probe.detail)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className="wb-index-table wb-rsi-table">
            <thead><tr><th scope="col">real over-strict guard</th><th scope="col">status</th></tr></thead>
            <tbody>
              <tr><td>guard</td><td>{value(side.real_guard?.status)} · runs {value(side.real_guard?.runs)}</td></tr>
              {(side.real_guard?.rows ?? []).map((row) => (
                <tr key={String(row.hypothesis_id)}><td>{value(row.hypothesis_id)}</td><td>{value(row.status)}</td></tr>
              ))}
            </tbody>
          </table>
          {(side.synthetic_failures ?? []).length > 0 ? (
            <div className="wb-index-warning">失败项：{(side.synthetic_failures ?? []).join(', ')}</div>
          ) : null}
        </>
      )}
    </div>
  );
}

type ProposalMode = 'request' | 'no_proposal';

const EMPTY_PROPOSAL_DRAFT: ProposalDraftInput = {
  problem: '',
  kind: 'skill',
  key: '',
  value: '',
  affectedPairs: '',
  expectedImprovement: '',
  rollbackPoint: '',
  operator: '',
};

// Stacked fields need one gap; `.wb-research-form` has no row layout of its own
// and this wave may not edit styles.css.
const FORM_STACK = { display: 'flex', flexDirection: 'column', gap: '8px' } as const;

// The read-only panes keep at least this height; the local record block below
// them is a sibling flex item, and the column would otherwise shrink the panes.
const PANE_FLOOR = { minHeight: '320px' } as const;

function proposalStorage(): ProposalStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function ProposalIssues({ issues }: { issues: ProposalIssue[] }) {
  if (issues.length === 0) return null;
  return (
    <div className="wb-index-warning" role="alert" data-governance-issues="">
      {issues.map((entry) => (
        <div key={`${entry.code}:${entry.field}`} data-governance-issue={entry.code}>
          <code>{entry.code}</code> · {entry.message}
        </div>
      ))}
    </div>
  );
}

/**
 * Ticket 08: the local proposal request and the explicit no-proposal.
 *
 * The read-only ledger above stays GET-only. This block records a request for
 * human review (or the reason there is none) in localStorage; it never edits a
 * policy file, a cycle, an approval or the registry.
 */
function ProposalSection({ notify }: { notify: (kind: 'info' | 'success' | 'error', text: string) => void }) {
  const [mode, setMode] = useState<ProposalMode>('request');
  const [draft, setDraft] = useState<ProposalDraftInput>(EMPTY_PROPOSAL_DRAFT);
  const [issues, setIssues] = useState<ProposalIssue[]>([]);
  const [reason, setReason] = useState('');
  const [noProposalIssues, setNoProposalIssues] = useState<ProposalIssue[]>([]);
  const [audit, setAudit] = useState<GovernanceAuditEntry[]>([]);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [promptFallback, setPromptFallback] = useState<string | null>(null);

  useEffect(() => {
    setAudit(governanceAudit(proposalStorage()));
  }, []);

  const update = (field: keyof ProposalDraftInput, value: string) => {
    setDraft((current) => ({ ...current, [field]: value }));
  };

  const saveRequest = () => {
    const storage = proposalStorage();
    const built = buildProposalRequest(draft);
    setIssues(built.issues);
    setPromptFallback(null);
    if (!built.ok || built.request === null) {
      setPrompt(null);
      return;
    }
    appendProposalRequest(storage, built.request);
    setAudit(governanceAudit(storage));
    setPrompt(built.request.prompt);
    notify('success', '已记录本地提案请求；策略没有改动，等待人工复核。');
  };

  const saveNoProposal = () => {
    const storage = proposalStorage();
    const result = recordNoProposal({ reason, operator: draft.operator });
    setNoProposalIssues(result.issues);
    if (!result.ok || result.record === null) return;
    appendNoProposal(storage, result.record);
    setAudit(governanceAudit(storage));
    setReason('');
    notify('success', `已记录${NO_PROPOSAL_LABEL}；系统里仍然是零记录。`);
  };

  const copyPrompt = () => {
    if (prompt === null) return;
    const fail = () => {
      setPromptFallback(prompt);
      notify('error', '复制失败；下方文本框可以手动选中复制。');
    };
    try {
      void writeClipboardText(prompt).then(
        () => { setPromptFallback(null); notify('success', 'Research Lab prompt 已复制。'); },
        fail,
      );
    } catch {
      fail();
    }
  };

  return (
    <section className="wb-rsi-section" data-governance-proposal="" aria-label="本地提案记录">
      <h3>本地提案记录：只记录，不改策略</h3>
      <p className="wb-hyp-readonly" data-governance-boundary="">
        这一块只写浏览器 localStorage（{PROPOSAL_STORAGE_KEY}）；policy 文件、registry、RSI cycle 与审批都不动。
        记录的是提交人工复核的请求，不是已生效的改动。
      </p>
      <label className="wb-research-field">
        <span>operator（署名）</span>
        <input
          value={draft.operator}
          onChange={(event) => update('operator', event.target.value)}
          placeholder="postdoc"
          data-governance-operator=""
        />
      </label>

      <div className="wb-hyp-actions" role="group" aria-label="本地记录模式">
        <button
          type="button"
          className={`wb-toolbar-btn${mode === 'request' ? ' is-active' : ''}`}
          aria-pressed={mode === 'request'}
          data-governance-mode="request"
          onClick={() => { setMode('request'); setNoProposalIssues([]); }}
        >
          <Icon name="spark" />提案请求（单键）
        </button>
        <button
          type="button"
          className={`wb-toolbar-btn${mode === 'no_proposal' ? ' is-active' : ''}`}
          aria-pressed={mode === 'no_proposal'}
          data-governance-mode="no_proposal"
          onClick={() => { setMode('no_proposal'); setIssues([]); }}
        >
          本轮不提案
        </button>
      </div>

      {mode === 'request' ? (
        <div className="wb-research-form" data-governance-form="request" style={FORM_STACK}>
          <datalist id="governance-policy-keys">
            {POLICY_KEYS.map((entry) => <option key={entry.key} value={entry.key}>{entry.kind}</option>)}
          </datalist>
          <label className="wb-research-field">
            <span>问题（要解决的测量/证据问题）</span>
            <input
              value={draft.problem}
              onChange={(event) => update('problem', event.target.value)}
              placeholder="seed_filter=marginal 让结构残差种子重复进入同一 metabolite"
              data-governance-problem=""
            />
          </label>
          <label className="wb-research-field">
            <span>policy 文件族 kind</span>
            <select value={draft.kind} onChange={(event) => update('kind', event.target.value)} data-governance-kind="">
              <option value="skill">skill（六个键）</option>
              <option value="harness">harness（四个键）</option>
            </select>
          </label>
          <label className="wb-research-field">
            <span>policy 键（只一个；也可粘贴单键 patch）</span>
            <input
              list="governance-policy-keys"
              value={draft.key}
              onChange={(event) => update('key', event.target.value)}
              placeholder="seed_filter"
              data-governance-key=""
            />
          </label>
          <label className="wb-research-field">
            <span>新值（标量；contribution_priority 用 JSON 列表）</span>
            <input
              value={draft.value}
              onChange={(event) => update('value', event.target.value)}
              placeholder="structure_residual"
              data-governance-value=""
            />
          </label>
          <label className="wb-research-field">
            <span>受影响 pair（换行或逗号分隔）</span>
            <input
              value={draft.affectedPairs}
              onChange={(event) => update('affectedPairs', event.target.value)}
              placeholder="gene:G1>metabolite:M1"
              data-governance-pairs=""
            />
          </label>
          <label className="wb-research-field">
            <span>预期改进（可度量）</span>
            <input
              value={draft.expectedImprovement}
              onChange={(event) => update('expectedImprovement', event.target.value)}
              placeholder="同一 metabolite 的重复 pair 从 4 条降到 ≤2 条"
              data-governance-improvement=""
            />
          </label>
          <label className="wb-research-field">
            <span>回滚点（回到哪个版本）</span>
            <input
              value={draft.rollbackPoint}
              onChange={(event) => update('rollbackPoint', event.target.value)}
              placeholder="skill-v4（当前 policy）"
              data-governance-rollback=""
            />
          </label>
          <ProposalIssues issues={issues} />
          <div className="wb-hyp-actions">
            <button type="button" className="wb-toolbar-btn" data-governance-submit="" onClick={saveRequest}>
              {PROPOSAL_SUBMIT_LABEL}
            </button>
            <span className="wb-rsi-muted">只写本地；生效要过 CLI / Research Lab 的人工门。</span>
          </div>
        </div>
      ) : (
        <div className="wb-research-form" data-governance-form="no_proposal" style={FORM_STACK}>
          <p className="wb-rsi-muted">
            {NO_PROPOSAL_LABEL}：本轮没有合法候选时也要落一条记录；rsi_cycle 没有“放弃”行，不写就是零记录。
          </p>
          <label className="wb-research-field">
            <span>理由（为什么不提案）</span>
            <textarea
              className="wb-research-bulk-text"
              rows={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="本轮没有合法候选：confounder-complete n 要改 preflight，不是 policy 键"
              data-governance-reason=""
            />
          </label>
          <ProposalIssues issues={noProposalIssues} />
          <div className="wb-hyp-actions">
            <button type="button" className="wb-toolbar-btn" data-governance-record-no-proposal="" onClick={saveNoProposal}>
              {NO_PROPOSAL_SUBMIT_LABEL}
            </button>
          </div>
        </div>
      )}

      {prompt === null ? null : (
        <div data-governance-prompt-box="" style={FORM_STACK}>
          <p className="wb-rsi-muted">已保存请求的 prompt（由记录生成，不随表单变化）</p>
          <pre className="wb-hyp-pre" tabIndex={0} data-governance-prompt="">{prompt}</pre>
          <div className="wb-hyp-actions">
            <button type="button" className="wb-toolbar-btn" data-governance-copy-prompt="" onClick={copyPrompt}>
              <Icon name="copy-clipboard" />复制 Research Lab prompt
            </button>
          </div>
          {promptFallback === null ? null : (
            <label className="wb-research-field">
              <span>剪贴板不可用；手动复制下面的 prompt</span>
              <textarea
                className="wb-research-bulk-text"
                readOnly
                rows={6}
                value={promptFallback}
                data-governance-prompt-fallback=""
              />
            </label>
          )}
        </div>
      )}

      <h4>本地审计（{audit.length} 条，新→旧）</h4>
      {audit.length === 0 ? (
        <div className="wb-index-state" data-governance-audit-empty="">
          还没有本地记录；提案请求和“本轮不提案”都会出现在这里。
        </div>
      ) : (
        <table className="wb-index-table" data-governance-audit="">
          <thead>
            <tr>
              <th scope="col">类型</th>
              <th scope="col">记录</th>
              <th scope="col">内容 / 理由</th>
              <th scope="col">operator</th>
              <th scope="col">时间</th>
            </tr>
          </thead>
          <tbody>
            {audit.map((entry, index) => (
              <tr
                key={`${entry.createdAt}:${entry.type}:${index}`}
                data-governance-audit-row=""
                data-governance-audit-type={entry.type}
                data-governance-audit-created={entry.createdAt}
              >
                <td>
                  <span className={`wb-pill ${entry.type === 'no_proposal' ? 'wb-pill--none' : 'wb-pill--pending'}`} data-governance-audit-label={entry.type}>
                    {entry.type === 'request' ? 'request' : 'no proposal'}
                  </span>
                </td>
                <td>{entry.label}</td>
                <td>{entry.type === 'request' ? entry.request?.problem ?? 'not_recorded' : entry.noProposal?.reason ?? 'not_recorded'}</td>
                <td>{entry.request?.operator ?? entry.noProposal?.operator ?? 'not_recorded'}</td>
                <td>{entry.createdAt}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

export function RsiRoute() {  const notify = useWorkbench((state) => state.notify);
  const [tab, setTab] = useState<'policies' | 'cycles'>('policies');
  const [policies, setPolicies] = useState<RsiPolicyList | null>(null);
  const [cycles, setCycles] = useState<RsiCycleList | null>(null);
  const [policyKind, setPolicyKind] = useState('');
  const [cycleDecision, setCycleDecision] = useState('');
  const [cycleKind, setCycleKind] = useState('');
  const [policyDetail, setPolicyDetail] = useState<RsiPolicyDetail | null>(null);
  const [cycleDetail, setCycleDetail] = useState<RsiCycleDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const [runNote, setRunNote] = useState<string | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const policyAsOf = (policies ?? cycles)?.policy_as_of;
  const cyclePrompt = rsiCyclePrompt(policyAsOf?.skill ?? null, policyAsOf?.harness ?? null);

  const attach = useCallback((element: HTMLElement | null) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (!element) return;
    const measure = () => {
      const next = element.getBoundingClientRect().width;
      if (next > 0) setWidth(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observerRef.current = observer;
  }, []);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    void (tab === 'policies'
      ? listRsiPolicies({ kind: policyKind || undefined }).then(setPolicies)
      : listRsiCycles({ decision: cycleDecision || undefined, kind: cycleKind || undefined }).then(setCycles))
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : String(caught)))
      .finally(() => setLoading(false));
  }, [tab, policyKind, cycleDecision, cycleKind]);

  useEffect(() => { load(); }, [load]);

  const copy = async (text: string, label: string) => {
    try {
      await writeClipboardText(text);
      notify('success', `${label}已复制。`);
    } catch {
      notify('error', '复制失败；请检查剪贴板权限。');
    }
  };

  const copyCycleDraft = async () => {
    try {
      await writeClipboardText(cyclePrompt);
      setRunNote('已复制评估草稿。在 Research Lab 选择 research 预设，粘贴并核对后再发送。');
    } catch {
      setRunNote('评估草稿复制失败。请检查剪贴板权限后重试。');
    }
  };

  const openPolicy = (kind: string, version: string) => {
    setError(null);
    void getRsiPolicy(kind, version)
      .then(setPolicyDetail)
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : String(caught)));
  };

  const openCycle = (id: string) => {
    setError(null);
    void getRsiCycle(id)
      .then(setCycleDetail)
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : String(caught)));
  };

  const layout = width >= 1280 ? 'split' : 'stack';
  const showList = layout === 'split' || (tab === 'policies' ? policyDetail === null : cycleDetail === null);
  const showDetail = layout === 'split' || (tab === 'policies' ? policyDetail !== null : cycleDetail !== null);

  return (
    <section ref={attach} className="wb-rsi" tabIndex={0} aria-label="研究循环只读账本" data-rsi-ledger="" data-rsi-layout={layout}>
      <header className="wb-rsi-head">
        <div>
          <div className="wb-index-kicker">研究循环</div>
          <h1>策略版本与评估记录</h1>
          <p data-rsi-scope="">
            {tab === 'policies' ? `策略版本 ${policies?.total ?? '未读取'}` : `评估记录 ${cycles?.total ?? '未读取'}`}
            {' · '}policy as of skill {value((policies ?? cycles)?.policy_as_of?.skill)} · harness {value((policies ?? cycles)?.policy_as_of?.harness)}
          </p>
          <p>评估需在 Research Lab 核对草稿并发送。采纳和应用需另行确认。</p>
        </div>
        <div className="wb-rsi-head-actions">
          <button
            type="button"
            className="wb-toolbar-btn"
            data-rsi-start-cycle=""
            onClick={async () => {
              if (await startResearchLabDraft(cyclePrompt)) setRunNote('评估草稿已预填到 Research Lab，尚未发送，评估未开始。');
              else await copyCycleDraft();
            }}
          >
            <Icon name="spark" />准备 RSI 评估草稿
          </button>
          <button
            type="button"
            className="wb-toolbar-btn"
            data-rsi-copy-draft=""
            onClick={() => void copyCycleDraft()}
          >
            <Icon name="copy-clipboard" />复制评估草稿
          </button>
          <button type="button" className="wb-toolbar-btn" onClick={load} disabled={loading} data-rsi-refresh="">
            <Icon name="refresh" />{loading ? '读取中…' : '刷新'}
          </button>
        </div>
      </header>
      {runNote === null ? null : <div className="wb-index-note" role="status" data-rsi-run-note="">{runNote}</div>}

      <div className="wb-rsi-tabs" role="tablist" aria-label="研究循环视图">
        <button type="button" role="tab" aria-selected={tab === 'policies'} className={`wb-tab${tab === 'policies' ? ' is-active' : ''}`} onClick={() => { setTab('policies'); setPolicyDetail(null); }} data-rsi-tab="policies">Policy 版本</button>
        <button type="button" role="tab" aria-selected={tab === 'cycles'} className={`wb-tab${tab === 'cycles' ? ' is-active' : ''}`} onClick={() => { setTab('cycles'); setCycleDetail(null); }} data-rsi-tab="cycles">RSI cycles</button>
      </div>

      {error ? (
        <div className="wb-index-warning" role="alert" data-rsi-error="">
          RSI 账本读取失败：{error}
          <button type="button" className="wb-toolbar-btn" onClick={load}>重试</button>
        </div>
      ) : null}

      {/* The ledger keeps a height floor: the local record block below it is a
          new flex item in a height:100% column, and without the floor the
          read-only panes would absorb the whole shrink. */}
      <div className="wb-rsi-panes" style={PANE_FLOOR}>
        {showList ? (
          <div className="wb-rsi-list" tabIndex={0} aria-label="研究循环列表">
            {tab === 'policies' ? (
              <>
                <div className="wb-rsi-filters">
                  <label className="wb-index-filter"><span>kind</span>
                    <select value={policyKind} onChange={(event) => setPolicyKind(event.target.value)} data-rsi-filter="policy-kind">
                      <option value="">全部</option><option value="skill">skill</option><option value="harness">harness</option>
                    </select>
                  </label>
                </div>
                {loading ? <div className="wb-index-state">读取 policy 版本…</div> : null}
                {!loading && (policies?.items.length ?? 0) === 0 ? <div className="wb-index-state" data-rsi-empty="">还没有 RSI 记录；cycle 在 CLI/Research Lab 执行。</div> : null}
                {!loading && (policies?.items.length ?? 0) > 0 ? (
                  <table className="wb-index-table wb-rsi-table" data-rsi-policies="">
                    <thead><tr><th scope="col">kind</th><th scope="col">version</th><th scope="col">hash</th><th scope="col">parent</th><th scope="col">accepted</th><th scope="col">current</th><th scope="col">actor</th><th scope="col">accepted_at</th></tr></thead>
                    <tbody>
                      {(policies?.items ?? []).map((item) => (
                        <tr key={item.artifact_id} tabIndex={0} data-rsi-policy-row={item.version} onClick={() => openPolicy(item.kind, item.version)} onKeyDown={(event) => { if (event.key === 'Enter') openPolicy(item.kind, item.version); }}>
                          <td>{item.kind}</td>
                          <td>{item.version}</td>
                          <td className="wb-index-project" title={item.content_hash}>{item.content_hash.slice(0, 12)}…</td>
                          <td>{value(item.parent_version)}</td>
                          <td>{item.accepted ? '是' : '否'}</td>
                          <td>{item.current ? '当前' : '历史'}</td>
                          <td>{value(item.actor)}</td>
                          <td>{value(item.accepted_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : null}
              </>
            ) : (
              <>
                <div className="wb-rsi-filters">
                  <label className="wb-index-filter"><span>decision</span>
                    <select value={cycleDecision} onChange={(event) => setCycleDecision(event.target.value)} data-rsi-filter="cycle-decision">
                      <option value="">全部</option><option value="accepted">已接受</option><option value="rejected">已拒绝</option><option value="pending">未决定</option>
                    </select>
                  </label>
                  <label className="wb-index-filter"><span>kind</span>
                    <select value={cycleKind} onChange={(event) => setCycleKind(event.target.value)} data-rsi-filter="cycle-kind">
                      <option value="">全部</option><option value="skill">skill</option><option value="harness">harness</option>
                    </select>
                  </label>
                </div>
                {loading ? <div className="wb-index-state">读取 cycles…</div> : null}
                {!loading && (cycles?.items.length ?? 0) === 0 ? <div className="wb-index-state" data-rsi-empty="">还没有 RSI 记录；cycle 在 CLI/Research Lab 执行。</div> : null}
                {!loading && (cycles?.items.length ?? 0) > 0 ? (
                  <table className="wb-index-table wb-rsi-table" data-rsi-cycles="">
                    <thead><tr><th scope="col">cycle</th><th scope="col">candidate</th><th scope="col">kind</th><th scope="col">base</th><th scope="col">decision</th><th scope="col">reason</th><th scope="col">created</th></tr></thead>
                    <tbody>
                      {(cycles?.items ?? []).map((item) => (
                        <tr key={item.cycle_id} tabIndex={0} data-rsi-cycle-row={item.cycle_id} onClick={() => openCycle(item.cycle_id)} onKeyDown={(event) => { if (event.key === 'Enter') openCycle(item.cycle_id); }}>
                          <td className="wb-index-project">{item.cycle_id}</td>
                          <td>{item.candidate_id}</td>
                          <td>{item.kind}</td>
                          <td>{item.base_version}</td>
                          <td><span className={`wb-pill ${item.decision === 'accepted' ? 'wb-pill--validated' : item.decision === 'rejected' ? 'wb-pill--failed' : 'wb-pill--none'}`} data-rsi-decision={item.decision}>{decisionWord(item.decision)}</span></td>
                          <td>{value(item.reason)}</td>
                          <td>{value(item.created_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : null}
              </>
            )}
          </div>
        ) : null}

        {showDetail ? (
          <div className="wb-rsi-detail" tabIndex={0} aria-label="研究循环详情">
            {tab === 'policies' ? (
              policyDetail === null ? <div className="wb-index-state">选择一条 policy 查看内容、diff、谱系与审批记录。</div> : (
                <article data-rsi-policy-detail={policyDetail.policy.version}>
                  <header className="wb-rsi-detail-head">
                    <div>
                      <h2>{policyDetail.policy.kind} · {policyDetail.policy.version}{policyDetail.policy.current ? ' · 当前' : ''}</h2>
                      <p>hash {policyDetail.policy.content_hash.slice(0, 16)}… · parent {value(policyDetail.policy.parent_version)}</p>
                    </div>
                    <div className="wb-rsi-actions">
                      <button type="button" className="wb-toolbar-btn" onClick={() => setPolicyDetail(null)} data-rsi-back="">返回列表</button>
                      <button type="button" className="wb-toolbar-btn" onClick={() => { void copy(policyDetail.policy.version, '版本'); }} data-rsi-copy-version="">复制版本</button>
                      <button type="button" className="wb-toolbar-btn" onClick={() => { void copy(policyDetail.policy.content_hash, 'hash'); }} data-rsi-copy-hash="">复制 hash</button>
                    </div>
                  </header>
                  <section className="wb-rsi-section">
                    <h3>完整只读内容</h3>
                    <pre className="wb-hyp-pre" tabIndex={0}>{JSON.stringify(policyDetail.policy.content, null, 2)}</pre>
                  </section>
                  <section className="wb-rsi-section">
                    <h3>与 parent 的字段 diff</h3>
                    {policyDetail.parent === null ? <div className="wb-index-state">没有 parent。</div> : (
                      <>
                        <p className="wb-rsi-muted">parent {policyDetail.parent.version}</p>
                        <p>added {policyDetail.parent.diff.added.join(', ') || 'none'} · removed {policyDetail.parent.diff.removed.join(', ') || 'none'}</p>
                        <table className="wb-index-table wb-rsi-table">
                          <thead><tr><th scope="col">field</th><th scope="col">before</th><th scope="col">after</th></tr></thead>
                          <tbody>
                            {Object.entries(policyDetail.parent.diff.changed).map(([field, pair]) => (
                              <tr key={field}><td>{field}</td><td>{JSON.stringify((pair as any).before)}</td><td>{JSON.stringify((pair as any).after)}</td></tr>
                            ))}
                          </tbody>
                        </table>
                      </>
                    )}
                  </section>
                  <section className="wb-rsi-section">
                    <h3>谱系</h3>
                    {policyDetail.lineage.length === 0 ? <div className="wb-index-state">没有 parent 链。</div> : (
                      <ol className="wb-rsi-lineage">{policyDetail.lineage.map((entry) => <li key={entry.version} data-rsi-lineage={entry.version}>{entry.version} · {entry.status === 'missing' ? '谱系缺口' : entry.content_hash?.slice(0, 12)}</li>)}</ol>
                    )}
                  </section>
                  <section className="wb-rsi-section">
                    <h3>审批与回滚</h3>
                    {policyDetail.approvals.length === 0 ? <div className="wb-index-state" data-rsi-approval-missing="">审批记录未记录</div> : (
                      <table className="wb-index-table wb-rsi-table" data-rsi-approvals="">
                        <thead><tr><th scope="col">decision</th><th scope="col">actor</th><th scope="col">method</th><th scope="col">recorded</th><th scope="col">note</th></tr></thead>
                        <tbody>{policyDetail.approvals.map((event) => <tr key={event.event_id}><td>{value(event.decision)}</td><td>{value(event.actor)}</td><td>{value(event.method)}</td><td>{value(event.recorded_at)}</td><td>{value(event.note)}</td></tr>)}</tbody>
                      </table>
                    )}
                    {policyDetail.rollbacks.length === 0 ? <div className="wb-index-state" data-rsi-rollback-missing="">无回滚记录</div> : (
                      <table className="wb-index-table wb-rsi-table">
                        <thead><tr><th scope="col">from</th><th scope="col">to</th><th scope="col">actor</th><th scope="col">recorded</th><th scope="col">reason</th></tr></thead>
                        <tbody>{policyDetail.rollbacks.map((event) => <tr key={event.event_id}><td>{value(event.from_version)}</td><td>{value(event.to_version)}</td><td>{value(event.actor)}</td><td>{value(event.recorded_at)}</td><td>{value(event.reason)}</td></tr>)}</tbody>
                      </table>
                    )}
                  </section>
                </article>
              )
            ) : (
              cycleDetail === null ? <div className="wb-index-state">选择一条 cycle 查看 patch、gate、decision、审批与 application batch。</div> : (
                <article data-rsi-cycle-detail={cycleDetail.cycle.cycle_id}>
                  <header className="wb-rsi-detail-head">
                    <div>
                      <h2>{cycleDetail.cycle.cycle_id} · {decisionWord(cycleDetail.cycle.decision)}</h2>
                      <p>{cycleDetail.cycle.kind} · base {cycleDetail.cycle.base_version} · candidate {cycleDetail.cycle.candidate_id}</p>
                    </div>
                    <div className="wb-rsi-actions">
                      <button type="button" className="wb-toolbar-btn" onClick={() => setCycleDetail(null)} data-rsi-back="">返回列表</button>
                      <button type="button" className="wb-toolbar-btn" onClick={() => { void copy(cycleDetail.cycle.cycle_id, 'cycle id'); }} data-rsi-copy-cycle="">复制 cycle id</button>
                    </div>
                  </header>
                  <section className="wb-rsi-section">
                    <h3>Patch 与 rationale</h3>
                    <table className="wb-index-table wb-rsi-table" data-rsi-patch="">
                      <thead><tr><th scope="col">field</th><th scope="col">before</th><th scope="col">after</th></tr></thead>
                      <tbody>
                        {Object.entries(cycleDetail.cycle.patch ?? {}).map(([field, after]) => (
                          <tr key={field}><td>{field}</td><td>{JSON.stringify(cycleDetail.cycle.base_policy?.[field] ?? 'not_recorded')}</td><td>{JSON.stringify(after)}</td></tr>
                        ))}
                      </tbody>
                    </table>
                    <p>{value(cycleDetail.cycle.rationale)}</p>
                  </section>
                  <section className="wb-rsi-section">
                    <h3>Decision</h3>
                    <p data-rsi-cycle-decision={cycleDetail.cycle.decision}>{decisionWord(cycleDetail.cycle.decision)} · {value(cycleDetail.cycle.reason)}</p>
                    {cycleDetail.cycle.approval ? (
                      <p>审批：{value(cycleDetail.cycle.approval.actor)} · {value(cycleDetail.cycle.approval.recorded_at)} · {value(cycleDetail.cycle.approval.method)} · {value(cycleDetail.cycle.approval.note)}</p>
                    ) : <p className="wb-index-state" data-rsi-approval-missing="">审批记录未记录</p>}
                    {cycleDetail.rollbacks.length === 0 ? <p className="wb-index-state" data-rsi-rollback-missing="">无回滚记录</p> : (
                      <table className="wb-index-table wb-rsi-table">
                        <thead><tr><th scope="col">from</th><th scope="col">to</th><th scope="col">actor</th><th scope="col">recorded</th><th scope="col">reason</th></tr></thead>
                        <tbody>{cycleDetail.rollbacks.map((event) => <tr key={event.event_id}><td>{value(event.from_version)}</td><td>{value(event.to_version)}</td><td>{value(event.actor)}</td><td>{value(event.recorded_at)}</td><td>{value(event.reason)}</td></tr>)}</tbody>
                      </table>
                    )}
                  </section>
                  <section className="wb-rsi-section">
                    <h3>Fixed dev gate</h3>
                    <div className="wb-rsi-gate-grid">
                      <GateSide title="baseline" side={cycleDetail.gate.baseline} />
                      <GateSide title="candidate" side={cycleDetail.gate.candidate} />
                    </div>
                  </section>
                  <section className="wb-rsi-section">
                    <h3>Application batch</h3>
                    {cycleDetail.applications.length === 0 ? <div className="wb-index-state">没有 application 记录。</div> : (
                      <table className="wb-index-table wb-rsi-table">
                        <thead><tr><th scope="col">hypothesis</th><th scope="col">skill</th><th scope="col">harness</th><th scope="col">outcome</th><th scope="col">created</th></tr></thead>
                        <tbody>{cycleDetail.applications.map((app) => <tr key={app.application_id}><td>{value(app.hypothesis_id)}</td><td>{value(app.skill_version)}</td><td>{value(app.harness_version)}</td><td>{value(app.outcome)}</td><td>{value(app.created_at)}</td></tr>)}</tbody>
                      </table>
                    )}
                  </section>
                </article>
              )
            )}
          </div>
        ) : null}
      </div>

      <ProposalSection notify={notify} />
      <HostedProposalPanel />
    </section>
  );
}
