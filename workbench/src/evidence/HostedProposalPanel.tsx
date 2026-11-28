import { useEffect, useMemo, useRef, useState } from 'react';
import { datasetVersion } from '../lib/host-bridge.ts';
import { POLICY_KEYS, type ProposalDraftInput } from '../lib/governance/proposal.ts';
import { buildHostedProposal, currentProposalValue, type HostedProposal } from '../lib/governance/hosted-proposal.ts';
import { getRsiCycle, getRsiPolicy, listRsiCycles, listRsiPolicies, type RsiCycleSummary, type RsiPolicyDetail } from '../lib/rsi/client.ts';
import { createHumanRecordsClient, type HumanRecordEvent, type HumanRecordItem, type HumanRecordRequest, type HumanRecordResult, type HumanRecordStream, type RecordStorage } from '../lib/hypothesis/human-records.ts';
import humanRecordsCss from './hypothesis/human-records.css?inline';

interface Draft { object_id: string; outcome: 'propose' | 'no_proposal'; cycle_id: string | null; proposal: ProposalDraftInput; reason: string }
type State = HumanRecordResult['state'] | 'loading' | 'ready' | 'submitting';
const messages: Record<State, string> = {
  loading: '正在读取工作站讨论记录…', ready: '可以记录提案或明确不提案；不会执行研究或改变策略。', submitting: '正在保存并独立核对记录…',
  recorded: '已独立读回保留的讨论记录；署名未经身份验证。', pending: '保存结果尚未核实；原内容已保留，请重新读取。',
  retry_ready: '尚未找到原记录，可以明确重试原内容。', conflict: '记录或来源已变化。请重新读取、核对最新历史后编辑。',
  rejected: '内容或所属范围未被接受。请核对当前数据集、轮次及策略值后编辑。', unavailable: '记录或浏览器存储暂不可用；不能安全保存。',
  mismatch: '读回内容或凭证无法通过核对；原内容仍保留，请联系工作站维护者。',
};
const fresh = (): Draft => ({ object_id: crypto.randomUUID(), outcome: 'no_proposal', cycle_id: null, reason: '',
  proposal: { problem: '', kind: 'harness', key: '', value: '', affectedPairs: '', expectedImprovement: '', rollbackPoint: '', operator: '' } });
const emptyStream = (): HumanRecordStream<'proposal'> => ({ events: [], head: null, current: null });
function storageOf(): RecordStorage | null { try { return window.localStorage; } catch { return null; } }
const valueText = (value: unknown): string => value === null ? '未知' : JSON.stringify(value);
function draftFrom(event: HumanRecordEvent<'proposal'>): Draft {
  const payload = event.request.payload!;
  const change = payload.proposal;
  const initial = fresh();
  return { ...initial, object_id: event.request.object_id, outcome: payload.outcome, cycle_id: payload.cycle_id,
    proposal: change ? { problem: change.problem, kind: change.kind, key: change.key, value: typeof change.value === 'string' ? change.value : JSON.stringify(change.value),
      affectedPairs: change.affected_pairs.join('；'), expectedImprovement: change.expected_improvement, rollbackPoint: change.rollback_point, operator: event.request.operator }
      : { ...initial.proposal, operator: event.request.operator } };
}
function ProposalSummary({ payload }: { payload: HostedProposal }) {
  const change = payload.proposal;
  return <div><p>{payload.outcome === 'propose' ? '提出讨论提案' : '明确不提案'} · {payload.cycle_id ? `当前数据集上下文中关联 cycle：${payload.cycle_id}` : '未关联轮次（明确未知）'}</p>
    {change ? <><p>{change.problem}</p><p>{change.kind} · {change.key} · 记录时当前值 {valueText(change.current_value)} → 提议值 {valueText(change.value)}</p>
      <p>影响范围：{change.affected_pairs.join('；')}</p><p>预期改进：{change.expected_improvement} · 回滚点：{change.rollback_point}</p></> : null}</div>;
}

/** A separate retained discussion alongside the unchanged local governance history. */
export function HostedProposalPanel() {
  const [dataset, setDataset] = useState<string | null>(null);
  const [reading, setReading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let active = true; setReading(true);
    void datasetVersion().then(version => { if (active) { setDataset(version); setReading(false); } });
    return () => { active = false; };
  }, [tick]);
  return <section className="wb-human-records" style={{ flexShrink: 0 }} data-hosted-proposal-panel="" aria-label="工作站治理讨论记录">
    <style>{humanRecordsCss}</style><h3>工作站治理讨论记录</h3>
    <p>保存提案或不提案的理由，供跨浏览器查阅。保留的记录不是策略应用、回滚、实验批准或科学结果；不会发送研究执行。</p>
    {reading ? <p role="status">正在读取当前数据版本…</p> : dataset ? <ProposalForm key={dataset} dataset={dataset} /> : <p role="alert" data-hosted-proposal-binding-unavailable="">当前数据版本暂不可读，不能猜测所属数据集。草稿保持原范围。</p>}
    <button type="button" disabled={reading} data-hosted-proposal-dataset-refresh="" onClick={() => setTick(value => value + 1)}>重新读取数据版本</button>
  </section>;
}

function ProposalForm({ dataset }: { dataset: string }) {
  const storage = useMemo(storageOf, []);
  const client = useMemo(() => createHumanRecordsClient(storage), [storage]);
  const draftKey = `genieyumi.hostedProposal.draft.v1:${JSON.stringify(dataset)}`;
  const [initial] = useState(() => {
    try {
      if (!storage) throw new Error('storage');
      const raw = storage.getItem(draftKey);
      if (!raw) return { draft: fresh(), error: false };
      const value = JSON.parse(raw) as Draft;
      if (!value || !/^[a-f0-9-]{36}$/.test(value.object_id) || !['propose', 'no_proposal'].includes(value.outcome) || typeof value.reason !== 'string'
        || !(value.cycle_id === null || typeof value.cycle_id === 'string') || !value.proposal
        || ['problem', 'kind', 'key', 'value', 'affectedPairs', 'expectedImprovement', 'rollbackPoint', 'operator'].some(key => typeof value.proposal[key as keyof ProposalDraftInput] !== 'string')) throw new Error('draft');
      return { draft: value, error: false };
    } catch { return { draft: fresh(), error: true }; }
  });
  const [draft, setDraft] = useState(initial.draft);
  const [draftError, setDraftError] = useState(initial.error);
  const [stream, setStream] = useState<HumanRecordStream<'proposal'>>(emptyStream);
  const [items, setItems] = useState<HumanRecordItem<'proposal'>[]>([]);
  const [cycles, setCycles] = useState<RsiCycleSummary[]>([]);
  const [listError, setListError] = useState(false);
  const [cyclesError, setCyclesError] = useState(false);
  const [policy, setPolicy] = useState<RsiPolicyDetail | null>(null);
  const [policyLoading, setPolicyLoading] = useState(true);
  const [retained, setRetained] = useState<HumanRecordRequest<'proposal'> | null>(null);
  const [verified, setVerified] = useState<HumanRecordEvent<'proposal'> | null>(null);
  const [state, setState] = useState<State>('loading');
  const [validation, setValidation] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [policyTick, setPolicyTick] = useState(0);
  const active = useRef(true); const operation = useRef(0); const busyRef = useRef(false);
  const target = { type: 'proposal' as const, object_id: draft.object_id, dataset_version: dataset };
  const currentValue = currentProposalValue(policy, dataset, draft.proposal.kind, draft.proposal.key);
  function keep(next: Draft): boolean {
    try {
      if (!storage) throw new Error('storage');
      const raw = JSON.stringify(next); storage.setItem(draftKey, raw);
      if (storage.getItem(draftKey) !== raw) throw new Error('storage');
      setDraft(next); setDraftError(false); setValidation([]); return true;
    } catch { setDraftError(true); return false; }
  }
  function apply(result: HumanRecordResult<'proposal'>) {
    setState(result.state); setRetained(client.pending(target));
    if (result.read) setStream(result.read);
    if (result.event) setVerified(result.event);
  }
  async function resources(ticket: number) {
    const results = await Promise.allSettled([client.list({ type: 'proposal', dataset_version: dataset }), listRsiCycles()]);
    if (!active.current || operation.current !== ticket) return;
    if (results[0].status === 'fulfilled') { setItems(results[0].value); setListError(false); } else setListError(true);
    if (results[1].status === 'fulfilled' && results[1].value.dataset_version === dataset) { setCycles(results[1].value.items); setCyclesError(false); }
    else { setCycles([]); setCyclesError(true); }
    setPolicyTick(value => value + 1);
  }
  useEffect(() => {
    let live = true; setPolicyLoading(true); setPolicy(null);
    void listRsiPolicies({ kind: draft.proposal.kind }).then(async list => {
      if (list.dataset_version !== dataset) throw new Error('scope');
      const version = list.policy_as_of[draft.proposal.kind];
      if (!version) throw new Error('unknown');
      return getRsiPolicy(draft.proposal.kind, version);
    }).then(detail => { if (live) setPolicy(detail); }).catch(() => { if (live) setPolicy(null); })
      .finally(() => { if (live) setPolicyLoading(false); });
    return () => { live = false; };
  }, [dataset, draft.proposal.kind, policyTick]);
  async function refresh() {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); const ticket = ++operation.current;
    try {
      if (client.pending(target)) {
        const result = await client.reconcile(target);
        if (active.current && operation.current === ticket) apply(result);
      } else {
        const read = await client.read(target);
        if (active.current && operation.current === ticket) { setStream(read); setRetained(null); setVerified(read.events.at(-1) ?? null); setState(read.events.length ? 'recorded' : 'ready'); }
      }
    } catch { if (active.current && operation.current === ticket) setState('unavailable'); }
    await resources(ticket);
    if (active.current && operation.current === ticket) { busyRef.current = false; setBusy(false); }
  }
  useEffect(() => {
    active.current = true; busyRef.current = false; void refresh();
    return () => { active.current = false; ++operation.current; };
  }, [draft.object_id]);

  async function run(action: 'record' | 'correct' | 'withdraw' | 'retry' | 'prepare') {
    if (busyRef.current) return;
    const build = ['record', 'correct'].includes(action) ? buildHostedProposal({ outcome: draft.outcome, cycle_id: draft.cycle_id, draft: draft.proposal, reason: draft.reason, current_value: currentValue }) : null;
    if (build && !build.payload) { setValidation(build.issues.map(issue => issue.message)); return; }
    if (action === 'withdraw' && (!draft.proposal.operator.trim() || !draft.reason.trim())) { setValidation(['请填写署名及撤回理由。']); return; }
    if (!keep(draft)) return;
    busyRef.current = true; setBusy(true); const ticket = ++operation.current;
    try {
      // The cycle API supplies current query context, not historical dataset proof.
      if (build?.payload?.cycle_id) {
        const detail = await getRsiCycle(build.payload.cycle_id);
        if (detail.dataset_version !== dataset || detail.cycle.cycle_id !== build.payload.cycle_id) throw new Error('scope');
      }
      if (!active.current || operation.current !== ticket) return;
      setState('submitting');
      const result = action === 'retry' ? await client.retry(target) : action === 'prepare' ? await client.prepareNew(target)
        : await client.submit({ ...target, request_id: crypto.randomUUID(), expected_head: stream.head, action, operator: draft.proposal.operator.trim(), reason: draft.reason.trim(), payload: action === 'withdraw' ? null : build!.payload });
      if (!active.current || operation.current !== ticket) return;
      apply(result);
      if (action === 'prepare' && !client.pending(target) && result.read) { setState('ready'); setVerified(null); }
    } catch { if (active.current && operation.current === ticket) { setState('unavailable'); setValidation(['来源或记录暂不可读。草稿已保留，请重新读取后重试。']); } }
    await resources(ticket);
    if (active.current && operation.current === ticket) { busyRef.current = false; setBusy(false); }
  }
  async function select(item: HumanRecordItem<'proposal'>) {
    if (busyRef.current || retained) return;
    busyRef.current = true; setBusy(true); const ticket = ++operation.current;
    try {
      const read = await client.read({ ...target, object_id: item.object_id });
      if (!active.current || operation.current !== ticket) return;
      const last = [...read.events].reverse().find(event => event.request.payload);
      if (last && keep(draftFrom(last))) { setStream(read); setVerified(read.events.at(-1) ?? null); setState('recorded'); }
    } catch { if (active.current && operation.current === ticket) setState('unavailable'); }
    if (active.current && operation.current === ticket) { busyRef.current = false; setBusy(false); }
  }
  const editable = !busy && !retained && !draftError && ['ready', 'recorded'].includes(state);
  const field = (key: keyof ProposalDraftInput, value: string) => keep({ ...draft, proposal: { ...draft.proposal, [key]: value } });
  return <div data-hosted-proposal-object={draft.object_id} data-hosted-proposal-dataset={dataset}>
    <p>当前数据集：<strong>{dataset}</strong></p><p role="status" aria-live="polite" data-hosted-proposal-state={state}>{messages[state]}</p>
    {draftError ? <p role="alert">草稿无法安全保存；原有内容不会被自动替换。</p> : null}
    <div className="wb-human-records-actions">
      <button type="button" disabled={busy} data-hosted-proposal-refresh="" onClick={() => void refresh()}>重新读取记录及来源</button>
      <button type="button" disabled={!editable} data-hosted-proposal-new="" onClick={() => { if (keep(fresh())) { setStream(emptyStream()); setVerified(null); setState('loading'); } }}>新建独立讨论记录</button>
      {draftError && !initial.error ? <button type="button" disabled={busy} onClick={() => keep(draft)}>重新保存草稿</button> : null}
    </div>
    {retained ? <details open data-hosted-proposal-pending={retained.request_id}><summary>等待核对的原记录</summary><p>{retained.operator} · {retained.reason} · {retained.dataset_version}</p>{retained.payload ? <ProposalSummary payload={retained.payload} /> : <p>撤回记录</p>}</details> : null}
    {state === 'retry_ready' ? <button type="button" disabled={busy} data-hosted-proposal-retry="" onClick={() => void run('retry')}>重试原内容</button> : null}
    {retained && ['conflict', 'rejected', 'retry_ready'].includes(state) ? <button type="button" disabled={busy} data-hosted-proposal-prepare="" onClick={() => void run('prepare')}>核对最新历史后编辑</button> : null}
    <form onSubmit={event => { event.preventDefault(); void run(stream.current ? 'correct' : 'record'); }}>
      <fieldset disabled={!editable}><legend>{stream.current ? '更正讨论记录' : stream.head ? '此记录已撤回，请新建独立记录' : '保留讨论结果'}</legend>
        <label>讨论结果<select value={draft.outcome} data-hosted-proposal-outcome="" onChange={event => keep({ ...draft, outcome: event.target.value as Draft['outcome'] })}><option value="no_proposal">明确不提案</option><option value="propose">提出单键提案</option></select></label>
        <label>关联轮次<select value={draft.cycle_id ?? ''} disabled={!!stream.head || cyclesError} data-hosted-proposal-cycle="" onChange={event => keep({ ...draft, cycle_id: event.target.value || null })}>
          <option value="">未关联轮次（明确未知）</option>
          {draft.cycle_id && !cycles.some(cycle => cycle.cycle_id === draft.cycle_id) ? <option value={draft.cycle_id}>已保留关联：{draft.cycle_id}</option> : null}
          {cycles.map(cycle => <option key={cycle.cycle_id} value={cycle.cycle_id}>{cycle.cycle_id} · {cycle.kind}</option>)}
        </select></label><p>关联表示当前数据集上下文中的 cycle；接口没有记录该轮次的历史数据集归属。更换关联范围请新建独立记录。</p>
        {draft.outcome === 'propose' ? <div className="wb-human-records-fields">
          <label>问题<input required maxLength={4096} value={draft.proposal.problem} data-hosted-proposal-problem="" onChange={event => field('problem', event.target.value)} /></label>
          <label>策略类别<select value={draft.proposal.kind} data-hosted-proposal-kind="" onChange={event => keep({ ...draft, proposal: { ...draft.proposal, kind: event.target.value, key: '' } })}><option value="harness">harness</option><option value="skill">skill</option></select></label>
          <label>单个策略键<select required value={draft.proposal.key} data-hosted-proposal-key="" onChange={event => field('key', event.target.value)}><option value="">选择一个键</option>{POLICY_KEYS.filter(entry => entry.kind === draft.proposal.kind).map(entry => <option key={entry.key} value={entry.key}>{entry.key}</option>)}</select></label>
          <label>提议值<input required value={draft.proposal.value} maxLength={4096} data-hosted-proposal-value="" onChange={event => field('value', event.target.value)} /></label>
          <p data-hosted-proposal-current-value="">当前策略值：{policyLoading ? '读取中' : valueText(currentValue)}；未知时保留未知，不从提议值推断。</p>
          <label>受影响的 pair（用分号分隔）<input required value={draft.proposal.affectedPairs} maxLength={4096} data-hosted-proposal-pairs="" onChange={event => field('affectedPairs', event.target.value)} /></label>
          <label>可度量的预期改进<input required value={draft.proposal.expectedImprovement} maxLength={4096} data-hosted-proposal-improvement="" onChange={event => field('expectedImprovement', event.target.value)} /></label>
          <label>回滚点<input required value={draft.proposal.rollbackPoint} maxLength={4096} data-hosted-proposal-rollback="" onChange={event => field('rollbackPoint', event.target.value)} /></label>
        </div> : <p>不提案也保留独立理由；无需编造策略键或提议值。</p>}
        <div className="wb-human-records-fields">
          <label>署名（未经身份验证）<input required maxLength={4096} value={draft.proposal.operator} data-hosted-proposal-operator="" onChange={event => field('operator', event.target.value)} /></label>
          <label>记录或变更理由<input required maxLength={4096} value={draft.reason} data-hosted-proposal-reason="" onChange={event => keep({ ...draft, reason: event.target.value })} /></label>
        </div>
        <div className="wb-human-records-actions"><button type="submit" disabled={!!stream.head && !stream.current} data-hosted-proposal-save="">{stream.current ? '保存讨论更正' : '保存到此工作站'}</button>
          <button type="button" disabled={!stream.current} data-hosted-proposal-withdraw="" onClick={() => void run('withdraw')}>撤回此讨论记录</button></div>
      </fieldset>
    </form>
    {validation.length ? <div role="alert" data-hosted-proposal-validation="">{validation.map((message, index) => <p key={index}>{message}</p>)}</div> : null}
    {cyclesError ? <p role="alert" data-hosted-proposal-cycles-error="">轮次列表暂不可读；不会将缺失来源视为没有轮次，也不会补造轮次。</p> : null}
    {verified ? <p data-hosted-proposal-verified-receipt={verified.receipt}>已核实{verified.event_id === stream.head ? '最新' : '历史'}记录 · <code>{verified.receipt}</code></p> : null}
    <h4>此讨论记录的保留历史</h4><ol data-hosted-proposal-history="">{stream.events.map(event => <li key={event.event_id} data-hosted-proposal-history-event={event.event_id}>
      <p>{event.request.action === 'withdraw' ? '撤回' : event.request.action === 'correct' ? '更正' : '首次记录'} · {event.recorded_at} · {event.attribution.operator}（未经身份验证） · {event.request.reason}</p>
      {event.request.payload ? <ProposalSummary payload={event.request.payload} /> : null}<details><summary>保存凭证</summary><code>{event.receipt}</code></details>
    </li>)}</ol>{!stream.events.length ? <p>此记录尚无已读回的历史。</p> : null}
    <h4>此数据集下的独立讨论记录</h4>
    {listError ? <p role="alert" data-hosted-proposal-list-error="">记录列表暂不可读，不能视为没有记录。请重新读取。</p> : <ul data-hosted-proposal-list="">{items.map(item => <li key={item.object_id}>
      <button type="button" disabled={busy || !!retained || draftError} data-hosted-proposal-open={item.object_id} onClick={() => void select(item)}>{item.current?.request.payload?.outcome === 'propose' ? '提案' : item.current ? '不提案' : '已撤回'} · {item.object_id}</button>
    </li>)}</ul>}
    <p>旧浏览器界面及本地历史保留在上方；本面板不会自动导入或改写它们。</p>
  </div>;
}
