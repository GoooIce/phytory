import { useEffect, useMemo, useRef, useState } from 'react';
import { thresholdProvenance, THRESHOLD_PROVENANCE_TEXT, type HypothesisDetail } from '../../lib/hypothesis/ledger.ts';
import { claimTaskBindings, validateClaimContext, type ClaimContext, type ClaimTaskBinding } from '../../lib/hypothesis/claim-context.ts';
import { createHumanRecordsClient, type HumanRecordBinding, type HumanRecordItem, type HumanRecordRequest, type HumanRecordResult, type HumanRecordStream, type RecordStorage } from '../../lib/hypothesis/human-records.ts';
import styles from './human-records.css?inline';

type State = HumanRecordResult<'claim_context'>['state'] | 'loading' | 'ready' | 'submitting';
type Draft = { object_id: string; holdout: ClaimContext['holdout']; threshold_provenance: ClaimContext['threshold_provenance']; independent_units: string; candidate_count: string; notes: string; artifact_refs: ClaimContext['artifact_refs']; operator: string; reason: string };
const empty = (): HumanRecordStream<'claim_context'> => ({ events: [], head: null, current: null });
const fresh = (): Draft => ({ object_id: crypto.randomUUID(), holdout: 'not_recorded', threshold_provenance: 'not_recorded', independent_units: '', candidate_count: '', notes: '', artifact_refs: [], operator: '', reason: '' });
const storageOf = (): RecordStorage | null => { try { return window.localStorage; } catch { return null; } };
const messages: Record<State, string> = {
  loading: '正在读取声明和材料引用…', ready: '可记录人工声明；署名与材料内容未经验证。', submitting: '正在保存并独立读回…',
  recorded: '声明已独立读回；这不改变科学修订或证据等级。', pending: '保存结果尚未核实，原请求已保留。',
  retry_ready: '原请求未找到，可明确重试原内容。', conflict: '记录或材料引用已变化，请读取历史并核对。',
  rejected: '请求未被接受，请核对修订、任务、数据集和材料引用。', unavailable: '记录或浏览器存储不可用，不能安全保存。', mismatch: '记录或回执核对失败；原请求仍保留。',
};
const matches = (payload: ClaimContext | null, binding: ClaimTaskBinding) => !!payload && payload.entity_id === binding.entity_id
  && payload.hypothesis_id === binding.hypothesis_id && payload.revision === binding.revision && payload.task_address === binding.task_address
  && payload.task_type === binding.task_type && payload.condition === binding.condition;
const numberOf = (input: string): number | null => input === '' ? null : /^\d+$/.test(input) ? Number(input) : NaN;

export function ClaimContextPanel({ detail, revision, historical = false }: { detail: HypothesisDetail; revision: number | null; historical?: boolean }) {
  const tasks = historical ? [] : claimTaskBindings(detail, revision);
  const [selected, setSelected] = useState('primary');
  const chosen = tasks.find(task => task.task_address === selected) ?? tasks[0];
  const spec = detail.current_revision?.decision_spec;
  const selectedTask = chosen?.task_address === 'primary' ? spec?.primary
    : spec?.secondary?.[Number(chosen?.task_address.slice(10, -1))];
  const scientificLabel = thresholdProvenance(selectedTask?.decision?.threshold_provenance);
  return <section className="wb-human-records" data-claim-context-panel="" aria-label="工作站 claim 上下文声明">
    <style>{styles}</style><h3>工作站 claim 上下文声明</h3>
    <p>这是本地人工声明，署名、材料内容和可用性均未验证；不改变科学修订中的阈值来源、判定或证据等级。</p>
    {chosen ? <><label>声明所指的修订任务 <select value={chosen.task_address} onChange={event => setSelected(event.target.value)} data-claim-context-task="">
      {tasks.map(task => <option key={task.task_address} value={task.task_address}>{task.task_address} · {task.task_type} · {task.condition ?? 'not_recorded'}</option>)}
    </select></label><p data-claim-context-scientific-label={scientificLabel}>科学修订中该任务的阈值来源：{scientificLabel}（{THRESHOLD_PROVENANCE_TEXT[scientificLabel]}）；下方是独立的人工陈述。</p>
      <ClaimForm key={JSON.stringify(chosen)} binding={chosen} /></> : <p role="status" data-claim-context-binding-unavailable="">当前来源不能确认此数据集、修订和任务的实体归属；历史或不完整绑定不可新增声明。</p>}
    {detail.hypothesis.dataset_version ? <RetainedClaimHistory
      key={JSON.stringify([detail.hypothesis.dataset_version, detail.hypothesis.hypothesis_id, historical ? revision : null])}
      dataset={detail.hypothesis.dataset_version} hypothesis={detail.hypothesis.hypothesis_id}
      revision={historical ? revision : null} expanded={historical} />
      : <p>未记录该对象的数据集；不能猜测历史声明的读取范围。</p>}
  </section>;
}

/** Read frozen bindings without relying on today's entity classification or task shape. */
function RetainedClaimHistory({ dataset, hypothesis, revision, expanded }: { dataset: string; hypothesis: string; revision: number | null; expanded: boolean }) {
  const client = useMemo(() => createHumanRecordsClient(null), []);
  const [streams, setStreams] = useState<HumanRecordStream<'claim_context'>[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let active = true; setState('loading');
    void (async () => {
      try {
        const items = await client.list({ type: 'claim_context', dataset_version: dataset });
        const reads = await Promise.all(items.map(item => client.read({ type: 'claim_context', dataset_version: dataset, object_id: item.object_id })));
        if (reads.some(read => !read.events.length)) throw new Error('Missing retained stream');
        if (!active) return;
        setStreams(reads.filter(read => {
          const binding = read.events[0].request.payload;
          return binding?.hypothesis_id === hypothesis && (revision === null || binding.revision === revision);
        }));
        setState('ready');
      } catch { if (active) setState('unavailable'); }
    })();
    return () => { active = false; };
  }, [client, dataset, hypothesis, revision, tick]);
  return <details open={expanded} data-claim-context-retained="" data-retained-context-state={state}>
    <summary>{revision === null ? '此假设全部修订的声明档案（只读）' : `r${revision} 保留的声明档案（只读）`}</summary>
    <p>按记录当时的实体、数据集、修订和任务读取；不借用当前身份信息，不启用历史写入。人工声明及署名未经验证。</p>
    <button type="button" data-claim-context-retained-refresh="" disabled={state === 'loading'} onClick={() => setTick(value => value + 1)}>重新读取档案</button>
    {state === 'loading' ? <p>正在读取保留的档案…</p> : state === 'unavailable' ? <p role="alert">档案暂不可读取或校验失败；不能当作没有记录。</p>
      : streams.length === 0 ? <p>此读取范围下没有保留的声明。</p> : streams.map(stream => {
        const frozen = stream.events[0].request.payload!;
        return <section key={stream.events[0].request.object_id} data-claim-context-retained-object={stream.events[0].request.object_id}>
          <h4>{frozen.hypothesis_id} · r{frozen.revision} · {frozen.task_address} · {frozen.task_type}</h4>
          <p>记录绑定：{dataset} · {frozen.entity_id} · {frozen.condition ?? 'not_recorded'} · {stream.current ? '当前声明' : '已撤回'}</p>
          <ol>{stream.events.map(event => <li key={event.event_id} data-claim-context-retained-event={event.event_id}>
            <p>{event.recorded_at} · {event.request.action} · {event.attribution.operator}（未经验证）· {event.request.reason}</p>
            {event.request.payload ? <p>holdout 声明 {event.request.payload.holdout} · 阈值来源声明 {event.request.payload.threshold_provenance} · 独立单位 {event.request.payload.independent_units ?? '未知'} · 候选数 {event.request.payload.candidate_count ?? '未知'} · 备注 {event.request.payload.notes ?? '无'}</p> : null}
            {event.request.payload?.artifact_refs.map(ref => <p key={ref.object_id}>冻结引用 {ref.object_id} · {ref.event_id} · <code>{ref.receipt}</code>（内容未验证）</p>)}
            <p>已校验回执 <code>{event.receipt}</code></p>
          </li>)}</ol>
        </section>;
      })}
  </details>;
}

function ClaimForm({ binding }: { binding: ClaimTaskBinding }) {
  const storage = useMemo(storageOf, []);
  const client = useMemo(() => createHumanRecordsClient(storage), [storage]);
  const key = `genieyumi.claimContext.draft.v1:${JSON.stringify(binding)}`;
  const [initial] = useState(() => {
    try {
      if (!storage) throw new Error('storage');
      const raw = storage.getItem(key); if (!raw) return { draft: fresh(), error: false };
      const draft = JSON.parse(raw) as Draft;
      if (!draft || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(draft.object_id) || typeof draft.operator !== 'string' || typeof draft.reason !== 'string'
        || typeof draft.notes !== 'string' || typeof draft.independent_units !== 'string' || typeof draft.candidate_count !== 'string'
        || !Array.isArray(draft.artifact_refs) || !['recorded', 'absent', 'not_recorded'].includes(draft.holdout)
        || !['pre_registered', 'post_hoc', 'not_recorded'].includes(draft.threshold_provenance)
        || draft.artifact_refs.length > 8 || draft.artifact_refs.some(ref => !ref || typeof ref.object_id !== 'string' || typeof ref.event_id !== 'string' || typeof ref.receipt !== 'string')) throw new Error('draft');
      return { draft, error: false };
    } catch { return { draft: fresh(), error: true }; }
  });
  const [draft, setDraft] = useState(initial.draft);
  const [draftError, setDraftError] = useState(initial.error);
  const [stream, setStream] = useState<HumanRecordStream<'claim_context'>>(empty);
  const [items, setItems] = useState<HumanRecordStream<'claim_context'>[]>([]);
  const [materials, setMaterials] = useState<HumanRecordItem<'artifact'>[]>([]);
  const [retained, setRetained] = useState<HumanRecordRequest<'claim_context'> | null>(null);
  const [state, setState] = useState<State>('loading');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false); const active = useRef(true); const operation = useRef(0);
  const target: HumanRecordBinding<'claim_context'> = { type: 'claim_context', object_id: draft.object_id, dataset_version: binding.dataset_version };
  function keep(next: Draft): boolean {
    try {
      if (!storage) throw new Error('storage');
      const raw = JSON.stringify(next); storage.setItem(key, raw);
      if (storage.getItem(key) !== raw) throw new Error('storage');
      setDraft(next); setDraftError(false); setMessage(''); return true;
    } catch { setDraftError(true); return false; }
  }
  function accept(read: HumanRecordStream<'claim_context'>) {
    if (read.events.some(event => event.request.payload && !matches(event.request.payload, binding))) throw new Error('binding mismatch');
    setStream(read);
  }
  function apply(result: HumanRecordResult<'claim_context'>) {
    if (result.read) accept(result.read);
    setState(result.state); setRetained(client.pending(target));
    if (result.error) setMessage(result.error);
  }
  async function resources(ticket: number) {
    const [all, artifacts] = await Promise.allSettled([
      client.list({ type: 'claim_context', dataset_version: binding.dataset_version, entity_id: binding.entity_id }),
      client.list({ type: 'artifact', dataset_version: binding.dataset_version, entity_id: binding.entity_id }),
    ]);
    const histories = all.status === 'fulfilled' ? await Promise.allSettled(all.value.map(item => client.read({ ...target, object_id: item.object_id }))) : [];
    if (!active.current || ticket !== operation.current) return;
    setItems(histories.flatMap(item => item.status === 'fulfilled' && item.value.events.some(event => matches(event.request.payload, binding)) ? [item.value] : []));
    setMaterials(artifacts.status === 'fulfilled' ? artifacts.value : []);
    if (all.status === 'rejected' || artifacts.status === 'rejected' || histories.some(item => item.status === 'rejected')) setMessage('部分历史或材料暂不可读，请重新读取。');
  }
  async function refresh() {
    if (busyRef.current) return; busyRef.current = true; setBusy(true); const ticket = ++operation.current;
    try {
      const pending = client.pending(target);
      if (pending) { const result = await client.reconcile(target); if (active.current && ticket === operation.current) apply(result); }
      else { const read = await client.read(target); if (active.current && ticket === operation.current) { accept(read); setRetained(null); setState(read.events.length ? 'recorded' : 'ready'); } }
    } catch { if (active.current && ticket === operation.current) setState('unavailable'); }
    await resources(ticket);
    if (active.current && ticket === operation.current) { busyRef.current = false; setBusy(false); }
  }
  useEffect(() => { active.current = true; busyRef.current = false; void refresh(); return () => { active.current = false; ++operation.current; }; }, [draft.object_id]);
  async function run(action: 'record' | 'correct' | 'withdraw' | 'retry' | 'prepare') {
    if (busyRef.current || draftError) return;
    if (!['retry', 'prepare'].includes(action) && (!draft.operator.trim() || !draft.reason.trim())) { setMessage('请填写署名与理由。'); return; }
    const { dataset_version: _dataset, ...scope } = binding;
    const payload: ClaimContext = { ...scope, holdout: draft.holdout, threshold_provenance: draft.threshold_provenance,
      independent_units: numberOf(draft.independent_units), candidate_count: numberOf(draft.candidate_count), notes: draft.notes.trim() || null, artifact_refs: draft.artifact_refs };
    if (action !== 'withdraw' && action !== 'retry' && action !== 'prepare' && !validateClaimContext(payload)) { setMessage('请检查计数、备注及材料引用；计数应为非负整数或留空。'); return; }
    if (!keep(draft)) return;
    busyRef.current = true; setBusy(true); const ticket = ++operation.current; setState('submitting');
    try {
      let result: HumanRecordResult<'claim_context'>;
      if (action === 'retry') result = await client.retry(target);
      else if (action === 'prepare') result = await client.prepareNew(target);
      else result = await client.submit({ ...target, request_id: crypto.randomUUID(), expected_head: stream.head, action, operator: draft.operator.trim(), reason: draft.reason.trim(), payload: action === 'withdraw' ? null : payload });
      if (!active.current || ticket !== operation.current) return;
      apply(result);
      if (action === 'prepare' && !client.pending(target) && result.read) setState('ready');
    } catch { if (active.current && ticket === operation.current) setState('unavailable'); }
    await resources(ticket);
    if (active.current && ticket === operation.current) { busyRef.current = false; setBusy(false); }
  }
  function select(read: HumanRecordStream<'claim_context'>) {
    if (busy || retained) return;
    const first = read.events.find(event => event.request.payload)?.request.payload;
    const last = [...read.events].reverse().find(event => event.request.payload);
    if (!first || !last || !matches(first, binding)) return;
    const p = last.request.payload!;
    if (keep({ object_id: last.request.object_id, holdout: p.holdout, threshold_provenance: p.threshold_provenance,
      independent_units: p.independent_units === null ? '' : String(p.independent_units), candidate_count: p.candidate_count === null ? '' : String(p.candidate_count),
      notes: p.notes ?? '', artifact_refs: p.artifact_refs, operator: last.request.operator, reason: '' })) { setStream(read); setState('loading'); }
  }
  const editable = !busy && !retained && !draftError && ['ready', 'recorded'].includes(state) && (!stream.events.length || !!stream.current);
  const newEnabled = !busy && !retained && !draftError && ['ready', 'recorded'].includes(state);
  const currentRefs = materials.flatMap(item => item.current ? [item.current] : []);
  return <div data-claim-context-object={draft.object_id} data-claim-context-dataset={binding.dataset_version} data-claim-context-revision={binding.revision}>
    <p>{binding.entity_id} · {binding.hypothesis_id} r{binding.revision} · {binding.task_address} · {binding.task_type} · {binding.condition ?? 'not_recorded'}</p>
    <p role="status" aria-live="polite" data-claim-context-state={state}>{messages[state]}</p>
    {message ? <p role="alert">{message}</p> : null}{draftError ? <p role="alert">草稿不可安全读取或保存；不会替换原内容。</p> : null}
    <div className="wb-human-records-actions"><button type="button" disabled={busy} onClick={() => void refresh()} data-claim-context-refresh="">重新读取</button>
      <button type="button" disabled={!newEnabled} onClick={() => { if (keep(fresh())) { setStream(empty()); setState('loading'); } }} data-claim-context-new="">新增独立声明</button></div>
    <details><summary>此任务的工作站声明历史（{items.length}）</summary>{items.map(read => <div key={read.head}>
      <button type="button" data-claim-context-open={read.events[0]?.request.object_id} disabled={busy || !!retained} onClick={() => select(read)}>查看 {read.events[0]?.request.object_id} · {read.current ? '当前' : '已撤回'}</button>
      <ol>{read.events.map(event => <li key={event.event_id} data-claim-context-history-event={event.event_id}>seq {event.sequence} · {event.request.action} · {event.request.operator}（未验证） · {event.recorded_at}<br />receipt <code>{event.receipt}</code>{event.request.payload ? <><br />holdout 声明 {event.request.payload.holdout} · 阈值声明 {event.request.payload.threshold_provenance} · 独立单位 {event.request.payload.independent_units ?? '未知'} · 候选数 {event.request.payload.candidate_count ?? '未知'}<br />备注 {event.request.payload.notes ?? '无'} · 引用 {event.request.payload.artifact_refs.map(ref => `${ref.object_id}:${ref.event_id}`).join(', ') || '无'}</> : null}</li>)}</ol>
    </div>)}</details>
    <fieldset disabled={!editable}><legend>人工声明（不等于科学记录）</legend><div className="wb-human-records-fields">
      <label>holdout 声明<select data-claim-context-holdout="" value={draft.holdout} onChange={e => keep({ ...draft, holdout: e.target.value as Draft['holdout'] })}><option value="not_recorded">未记录</option><option value="recorded">人工声明已记录</option><option value="absent">人工声明缺失</option></select></label>
      <label>阈值来源声明<select data-claim-context-provenance="" value={draft.threshold_provenance} onChange={e => keep({ ...draft, threshold_provenance: e.target.value as Draft['threshold_provenance'] })}><option value="not_recorded">未记录</option><option value="pre_registered">人工声明预注册</option><option value="post_hoc">人工声明事后确定</option></select></label>
      <label>独立单位数（未知留空）<input data-claim-context-units="" type="number" min="0" step="1" value={draft.independent_units} onChange={e => keep({ ...draft, independent_units: e.target.value })} /></label>
      <label>候选数（未知留空）<input data-claim-context-candidates="" type="number" min="0" step="1" value={draft.candidate_count} onChange={e => keep({ ...draft, candidate_count: e.target.value })} /></label>
      <label>署名（未验证）<input data-claim-context-operator="" value={draft.operator} onChange={e => keep({ ...draft, operator: e.target.value })} /></label>
      <label>记录或变更理由<input data-claim-context-reason="" value={draft.reason} onChange={e => keep({ ...draft, reason: e.target.value })} /></label>
      <label className="wb-human-records-wide">备注<textarea data-claim-context-notes="" value={draft.notes} onChange={e => keep({ ...draft, notes: e.target.value })} /></label>
    </div><p>可选材料引用（同实体及数据版本；内容未验证，最多 8 项）</p>
    {currentRefs.length ? currentRefs.map(event => <label key={event.event_id}><input data-claim-context-ref={event.event_id} type="checkbox" checked={draft.artifact_refs.some(ref => ref.object_id === event.request.object_id && ref.event_id === event.event_id)} onChange={e => {
      const rest = draft.artifact_refs.filter(ref => ref.object_id !== event.request.object_id);
      keep({ ...draft, artifact_refs: e.target.checked ? [...rest, { object_id: event.request.object_id, event_id: event.event_id, receipt: event.receipt }] : rest });
    }} /> {event.request.payload?.label} · {event.request.payload?.kind} · {event.event_id}</label>) : <p>没有当前可用引用；可不选择。</p>}
    {draft.artifact_refs.map(ref => <p key={ref.object_id}>冻结引用 {ref.object_id} · {ref.event_id} · {currentRefs.some(event => event.event_id === ref.event_id && event.receipt === ref.receipt) ? '当前' : '已变化或不可读'} · 内容未验证 <button type="button" onClick={() => keep({ ...draft, artifact_refs: draft.artifact_refs.filter(item => item.object_id !== ref.object_id) })}>移除此引用</button></p>)}
    </fieldset>
    <div className="wb-human-records-actions">
      {!stream.events.length ? <button type="button" disabled={!editable} onClick={() => void run('record')} data-claim-context-record="">保存声明</button> : <><button type="button" data-claim-context-correct="" disabled={!editable} onClick={() => void run('correct')}>更正声明</button><button type="button" data-claim-context-withdraw="" disabled={!editable} onClick={() => void run('withdraw')}>撤回声明</button></>}
      {retained ? <><button type="button" data-claim-context-reconcile="" disabled={busy} onClick={() => void refresh()}>核对原请求</button><button type="button" data-claim-context-retry="" disabled={busy || state !== 'retry_ready'} onClick={() => void run('retry')}>重试原请求</button><button type="button" data-claim-context-prepare="" disabled={busy || !['retry_ready', 'conflict'].includes(state)} onClick={() => void run('prepare')}>核对后准备新请求</button></> : null}
    </div>
    {stream.events.at(-1) ? <p data-claim-context-receipt={stream.events.at(-1)!.receipt}>最新记录回执：<code>{stream.events.at(-1)!.receipt}</code></p> : null}
  </div>;
}
