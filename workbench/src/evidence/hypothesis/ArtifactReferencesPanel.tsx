import { useEffect, useMemo, useRef, useState } from 'react';
import type { HypothesisDetail } from '../../lib/hypothesis/ledger.ts';
import { artifactReferenceBinding, createHumanRecordsClient, type ArtifactKind, type ArtifactReference, type HumanRecordBinding, type HumanRecordEvent, type HumanRecordItem, type HumanRecordRequest, type HumanRecordResult, type HumanRecordStream } from '../../lib/hypothesis/human-records.ts';
import { listMaterialDrafts, loadMaterialDraft, saveMaterialDraft, type MaterialBinding, type MaterialDraftStorage, type SavedMaterialDraft } from '../../lib/hypothesis/material-drafts.ts';
import humanRecordsCss from './human-records.css?inline';

interface Draft {
  object_id: string;
  kind: ArtifactKind;
  label: string;
  source_note: string;
  digest: string;
  bytes: string;
  operator: string;
  reason: string;
}
const kinds: Record<ArtifactKind, string> = { wet_lab: '湿实验材料', ms2: 'MS² 材料', standard: '标准品材料', external_analysis: '外部分析材料' };
type State = HumanRecordResult['state'] | 'ready' | 'loading' | 'submitting';
const messages: Record<State, string> = {
  ready: '可以填写材料引用；署名未经身份验证。',
  loading: '正在读取材料引用…', submitting: '正在保存并核对保留的记录…',
  recorded: '已读回并核实记录；署名未经身份验证。',
  pending: '保存结果尚未核实。原内容已保留，请重新读取后再决定是否重试。',
  retry_ready: '尚未找到这次保存，可以明确重试原内容。',
  conflict: '记录已被更改。请查看最新历史，再选择核对后编辑。',
  rejected: '这次保存未被接受。请重新读取，核对后修改内容。',
  unavailable: '记录或浏览器存储暂不可用，不能安全保存。请重新读取。',
  mismatch: '读回内容无法通过核对，原内容仍保留。请联系工作站维护者。',
};
const emptyDraft = (): Draft => ({ object_id: '', kind: 'external_analysis', label: '', source_note: '', digest: '', bytes: '', operator: '', reason: '' });
const fresh = (): Draft => ({ ...emptyDraft(), object_id: crypto.randomUUID() });
function storageOf(): MaterialDraftStorage | null { try { return window.localStorage; } catch { return null; } }
function validDraft(value: unknown): value is Draft {
  if (!value || typeof value !== 'object') return false;
  const draft = value as Draft;
  return /^[a-f0-9-]{36}$/.test(draft.object_id) && Object.hasOwn(kinds, draft.kind)
    && ['label', 'source_note', 'digest', 'bytes', 'operator', 'reason'].every(key => typeof draft[key as keyof Draft] === 'string');
}
function fieldsFrom(event: HumanRecordEvent, draft: Draft): Draft {
  const payload = event.request.payload;
  return { ...draft, object_id: event.request.object_id, kind: payload?.kind ?? draft.kind, label: payload?.label ?? draft.label,
    source_note: payload?.source_note ?? draft.source_note, digest: payload?.declared_sha256 ?? '', bytes: payload?.declared_bytes?.toString() ?? '',
    operator: event.request.operator, reason: '' };
}
const emptyStream = (): HumanRecordStream => ({ events: [], current: null, head: null });

export function ArtifactReferencesPanel({ detail, historical = false }: { detail: HypothesisDetail; historical?: boolean; revision?: number | null }) {
  const binding = artifactReferenceBinding(detail, historical);
  const [recoveryRead, setRecoveryRead] = useState(0);
  const scope = JSON.stringify([binding?.dataset_version, binding?.entity_id, recoveryRead]);
  return <section className="wb-human-records" data-artifact-panel="" aria-label="外部材料引用">
    <style>{humanRecordsCss}</style>
    <h3>外部材料引用</h3>
    <p>仅记录材料出处及声明的内容摘要、大小。材料可用性及内容均未验证；不改变科学结论、身份确认或导出限制。</p>
    <button type="button" data-artifact-recovery-reload="" onClick={() => setRecoveryRead(value => value + 1)}>重新读取浏览器草稿</button>
    {binding ? <ArtifactForm key={scope} binding={binding} /> : <><p role="status" data-artifact-binding-unavailable="">
      {historical ? '此历史版本没有完整的实体归属快照，不能用当前版本代替。请查看当前版本后记录材料引用。' : '此详情缺少明确的代谢物或所属数据版本，暂不能记录材料引用。'}
    </p><ArtifactRecovery key={recoveryRead} /></>}
  </section>;
}

function ArtifactRecovery() {
  const [saved] = useState(() => {
    try { return { candidates: listMaterialDrafts(storageOf(), 'artifact', validDraft), error: false }; }
    catch { return { candidates: [], error: true }; }
  });
  const [selected, setSelected] = useState<SavedMaterialDraft<Draft> | null>(null);
  return <details data-artifact-recovery=""><summary>核对此浏览器保留的材料记录（只读）</summary>
    <p>以下实体和数据版本仅来自各草稿原有归属，不代表此历史假设的身份信息。这里只读取原记录，不重试保存或修改内容。</p>
    {saved.error ? <p role="alert">浏览器草稿暂不可读；请重新读取浏览器草稿，原内容仍保留。</p> : <ul>{saved.candidates.map(item => <li key={item.key}>
      <button type="button" data-artifact-recovery-open={item.draft.object_id} onClick={() => setSelected(item)}>{item.binding.entity_id} · {item.binding.dataset_version} · {item.draft.label || '未命名材料'} · {item.draft.object_id}</button>
    </li>)}</ul>}
    {!saved.error && !saved.candidates.length ? <p>没有归属明确且可读的浏览器草稿；未知历史归属不会自动补全。</p> : null}
    {selected ? <ArtifactForm key={selected.key} binding={selected.binding} recoveryDraft={selected.draft} readOnly /> : null}
  </details>;
}

function ArtifactForm({ binding, recoveryDraft, readOnly = false }: { binding: MaterialBinding; recoveryDraft?: Draft; readOnly?: boolean }) {
  const storage = useMemo(storageOf, []);
  const client = useMemo(() => createHumanRecordsClient(storage), [storage]);
  const [initial] = useState(() => recoveryDraft ? { status: 'ready' as const, draft: recoveryDraft, candidates: [] }
    : loadMaterialDraft(storage, 'artifact', binding, validDraft, fresh));
  const [draft, setDraft] = useState(initial.draft ?? emptyDraft());
  const [selectionReady, setSelectionReady] = useState(!!initial.draft);
  const [draftError, setDraftError] = useState(initial.status !== 'ready');
  const [state, setState] = useState<State>('loading');
  const [stream, setStream] = useState<HumanRecordStream>(emptyStream);
  const [items, setItems] = useState<HumanRecordItem[]>([]);
  const [listError, setListError] = useState(false);
  const [validation, setValidation] = useState('');
  const [sourceError, setSourceError] = useState<string | undefined>();
  const [retained, setRetained] = useState<HumanRecordRequest | null>(null);
  const [verified, setVerified] = useState<HumanRecordEvent | null>(null);
  const [busy, setBusy] = useState(false);
  const active = useRef(true);
  const operation = useRef(0);
  const busyRef = useRef(false);
  const target: HumanRecordBinding = { type: 'artifact', dataset_version: binding.dataset_version, object_id: draft.object_id };

  function keepDraft(next: Draft): boolean {
    if (readOnly || initial.status === 'unavailable') return false;
    try {
      saveMaterialDraft(storage, 'artifact', binding, next);
      setDraft(next); setDraftError(false); setValidation(''); return true;
    } catch { setDraftError(true); return false; }
  }
  async function loadList(ticket: number) {
    try {
      const result = await client.list({ type: 'artifact', ...binding });
      if (active.current && operation.current === ticket) { setItems(result); setListError(false); }
    } catch { if (active.current && operation.current === ticket) setListError(true); }
  }
  function apply(result: HumanRecordResult) {
    if (result.read?.events.some(event => event.request.payload && event.request.payload.entity_id !== binding.entity_id)) throw new Error('binding');
    setState(result.state); setRetained(client.pending(target));
    setSourceError(result.error);
    if (result.read) setStream(result.read);
    if (result.event) setVerified(result.event);
  }
  async function refresh() {
    if (busyRef.current || !selectionReady) return;
    busyRef.current = true; setBusy(true);
    const ticket = ++operation.current;
    try {
      const pending = client.pending(target);
      if (pending?.payload && pending.payload.entity_id !== binding.entity_id) throw new Error('binding');
      setRetained(pending);
      if (pending) {
        const result = await client.reconcile(target);
        if (active.current && operation.current === ticket) apply(result);
      } else {
        const read = await client.read(target);
        if (read.events.some(event => event.request.payload && event.request.payload.entity_id !== binding.entity_id)) throw new Error('binding');
        if (active.current && operation.current === ticket) {
          setStream(read); setRetained(null); setVerified(read.events.at(-1) ?? null); setState(read.events.length ? 'recorded' : 'ready');
          setSourceError(undefined);
        }
      }
      await loadList(ticket);
    } catch { if (active.current && operation.current === ticket) setState('unavailable'); }
    finally { if (active.current && operation.current === ticket) { busyRef.current = false; setBusy(false); } }
  }
  useEffect(() => {
    active.current = true;
    busyRef.current = false;
    void refresh();
    return () => { active.current = false; ++operation.current; };
    // Only selecting a different stream starts a new read; form edits never dispatch.
  }, [draft.object_id, selectionReady]);

  async function run(action: 'record' | 'correct' | 'withdraw' | 'retry' | 'prepare') {
    if (busyRef.current || readOnly || !selectionReady || draftError) return;
    if (action !== 'retry' && action !== 'prepare') {
      if (!draft.operator.trim() || !draft.reason.trim()) { setValidation('请填写署名和记录或变更理由。'); return; }
      if (action !== 'withdraw' && (!draft.label.trim() || !draft.source_note.trim())) { setValidation('请填写材料名称和出处说明。'); return; }
      if (action !== 'withdraw' && draft.digest.trim() && !/^[a-f0-9]{64}$/.test(draft.digest.trim())) { setValidation('内容摘要应为 64 位小写十六进制，或留空表示未知。'); return; }
      if (action !== 'withdraw' && draft.bytes.trim() && (!/^\d+$/.test(draft.bytes.trim()) || !Number.isSafeInteger(Number(draft.bytes.trim())))) { setValidation('声明大小应为非负整数，或留空表示未知。'); return; }
    }
    if (!keepDraft(draft)) return;
    busyRef.current = true; setBusy(true); setValidation('');
    const ticket = ++operation.current;
    if (action !== 'prepare') setState('submitting');
    try {
      let result: HumanRecordResult;
      if (action === 'retry') result = await client.retry(target);
      else if (action === 'prepare') result = await client.prepareNew(target);
      else {
        const payload: ArtifactReference | null = action === 'withdraw' ? null : { entity_id: binding.entity_id, kind: draft.kind,
          label: draft.label.trim(), source_note: draft.source_note.trim(), declared_sha256: draft.digest.trim() || null,
          declared_bytes: draft.bytes.trim() ? Number(draft.bytes.trim()) : null };
        result = await client.submit({ ...target, request_id: crypto.randomUUID(), action, expected_head: stream.head,
          operator: draft.operator.trim(), reason: draft.reason.trim(), payload });
      }
      if (!active.current || operation.current !== ticket) return;
      apply(result);
      if (action === 'prepare' && !client.pending(target) && result.read) { setState('ready'); setVerified(null); }
      await loadList(ticket);
    } catch { if (active.current && operation.current === ticket) setState('unavailable'); }
    finally { if (active.current && operation.current === ticket) { busyRef.current = false; setBusy(false); } }
  }
  async function select(item: HumanRecordItem) {
    if (busyRef.current || retained || readOnly || draftError) return;
    busyRef.current = true; setBusy(true);
    const ticket = ++operation.current;
    try {
      const read = await client.read({ ...target, object_id: item.object_id });
      if (!active.current || operation.current !== ticket) return;
      if (read.events.some(event => event.request.payload && event.request.payload.entity_id !== binding.entity_id)) throw new Error('binding');
      const last = [...read.events].reverse().find(event => event.request.payload);
      if (last && keepDraft(fieldsFrom(last, draft))) { setStream(read); setVerified(read.events.at(-1) ?? null); setState('recorded'); }
    } catch { if (active.current && operation.current === ticket) setState('unavailable'); }
    finally { if (active.current && operation.current === ticket) { busyRef.current = false; setBusy(false); } }
  }
  const editable = !readOnly && selectionReady && !busy && !retained && !draftError && ['ready', 'recorded'].includes(state);
  const field = (key: keyof Draft, value: string) => { keepDraft({ ...draft, [key]: value }); };
  return <div data-artifact-object={selectionReady ? draft.object_id : undefined} data-artifact-entity={binding.entity_id} data-artifact-dataset={binding.dataset_version} data-artifact-readonly={readOnly ? '' : undefined}>
    <p>代谢物 <strong>{binding.entity_id}</strong> · 数据版本 <strong>{binding.dataset_version}</strong></p>
    <p role="status" aria-live="polite" data-artifact-state={state}>{messages[state]}</p>
    {sourceError === 'BINDING_UNVERIFIED' ? <p role="alert" data-artifact-source-unavailable="">无法确认材料所属实体及数据版本。当前来源接口只提供当前版本的实体归属，不能据此补全历史版本。</p> : null}
    {draftError ? <p role="alert" data-artifact-draft-error="">{initial.status === 'choose' && !selectionReady ? '发现多份旧草稿，请明确选择要恢复的原记录；不会自动选择最新版本。' : '草稿无法安全保存在此浏览器中。请重新读取浏览器草稿，原有内容不会被自动替换。'}</p> : null}
    {initial.candidates.length ? <details data-artifact-recoveries=""><summary>恢复此实体与数据版本的旧草稿</summary><ul>{initial.candidates.map(item => <li key={item.key}>
      <button type="button" disabled={busy || !!retained} data-artifact-recover={item.draft.object_id} data-artifact-recovery-source={item.key} onClick={() => {
        const changed = !selectionReady || draft.object_id !== item.draft.object_id;
        if (keepDraft(item.draft)) { setSelectionReady(true); if (changed) { setStream(emptyStream()); setVerified(null); setState('loading'); } }
      }}>{item.draft.label || '未命名材料'} · {item.draft.object_id}{item.legacy ? ' · 原版本草稿' : ' · 当前保留草稿'}</button>
    </li>)}</ul><p>恢复会复制草稿；旧草稿和待核对的原请求不会被改写。</p></details> : null}
    <div className="wb-human-records-actions">
      <button type="button" disabled={busy || !selectionReady} onClick={() => void refresh()} data-artifact-refresh="">重新读取</button>
      {draftError && initial.status === 'ready' ? <button type="button" disabled={busy} onClick={() => keepDraft(draft)}>重新保存草稿</button> : null}
      {!readOnly ? <button type="button" disabled={!editable} data-artifact-new="" onClick={() => { if (keepDraft(fresh())) { setStream(emptyStream()); setVerified(null); setState('loading'); } }}>新增材料引用</button> : null}
    </div>
    {retained ? <details open data-artifact-pending={retained.request_id}><summary>等待核对的原内容</summary>
      <p>{retained.payload?.label ?? '撤回材料引用'} · {retained.operator} · {retained.reason}</p>
      <p>材料引用 {retained.object_id} · 数据版本 {retained.dataset_version}</p>
      <p>出处：{retained.payload?.source_note ?? '不适用'} · 声明摘要：{retained.payload?.declared_sha256 ?? '未知'} · 声明大小：{retained.payload?.declared_bytes ?? '未知'}</p>
      <details><summary>原始保留内容</summary><pre data-artifact-original-request={retained.request_id}>{JSON.stringify(retained, null, 2)}</pre></details>
    </details> : null}
    {!readOnly && state === 'retry_ready' ? <button type="button" disabled={busy} data-artifact-retry="" onClick={() => void run('retry')}>重试原内容</button> : null}
    {!readOnly && retained && ['conflict', 'rejected', 'retry_ready'].includes(state) ? <button type="button" disabled={busy} data-artifact-prepare="" onClick={() => void run('prepare')}>核对最新历史后编辑</button> : null}
    <form onSubmit={event => { event.preventDefault(); void run(stream.current ? 'correct' : 'record'); }}>
      <fieldset disabled={!editable}>
        <legend>{stream.current ? '更正材料引用' : stream.head ? '此引用已撤回；可新增另一条引用' : '材料引用草稿'}</legend>
        <div className="wb-human-records-fields">
          <label>材料类型<select value={draft.kind} data-artifact-kind="" onChange={event => field('kind', event.target.value)}>{Object.entries(kinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
          <label>材料名称<input required maxLength={4096} value={draft.label} data-artifact-label="" onChange={event => field('label', event.target.value)} /></label>
          <label className="wb-human-records-wide">出处说明<input required maxLength={4096} value={draft.source_note} data-artifact-source="" onChange={event => field('source_note', event.target.value)} /></label>
          <label>声明的 SHA-256 摘要（可选）<input value={draft.digest} maxLength={64} spellCheck={false} data-artifact-digest="" onChange={event => field('digest', event.target.value)} /></label>
          <label>声明大小（字节，可选）<input inputMode="numeric" value={draft.bytes} data-artifact-bytes="" onChange={event => field('bytes', event.target.value)} /></label>
          <label>署名（未经身份验证）<input required maxLength={4096} value={draft.operator} data-artifact-operator="" onChange={event => field('operator', event.target.value)} /></label>
          <label>记录或变更理由<input required maxLength={4096} value={draft.reason} data-artifact-reason="" onChange={event => field('reason', event.target.value)} /></label>
        </div>
        <div className="wb-human-records-actions">
          <button type="submit" disabled={!!stream.head && !stream.current} data-artifact-save="">{stream.current ? '保存更正' : '保存到此工作站'}</button>
          <button type="button" disabled={!stream.current} data-artifact-withdraw="" onClick={() => void run('withdraw')}>撤回此引用</button>
        </div>
      </fieldset>
    </form>
    {validation ? <p role="alert" data-artifact-validation="">{validation}</p> : null}
    {verified ? <p className="wb-human-records-receipt" data-artifact-verified-receipt={verified.receipt}>已核实{verified.event_id === stream.head ? '最新' : '历史'}记录 · 保存凭证 <code>{verified.receipt}</code></p> : null}
    <h4>此引用的保留历史</h4>
    <ol data-artifact-history="">{stream.events.map(event => <li key={event.event_id} data-artifact-history-event={event.event_id}>
      <strong>{event.request.action === 'withdraw' ? '已撤回' : event.request.action === 'correct' ? '更正' : '首次记录'}</strong> · {event.recorded_at} · {event.attribution.operator}（未经身份验证）
      <p>{event.request.payload?.label ?? '撤回材料引用'} · {event.request.reason}</p>
      {event.request.payload ? <p>{kinds[event.request.payload.kind]} · {event.request.payload.source_note}<br />声明摘要：{event.request.payload.declared_sha256 ?? '未知'} · 声明大小：{event.request.payload.declared_bytes ?? '未知'}<br />材料可用性及内容：未验证</p> : null}
      <details><summary>保存凭证</summary><code>{event.receipt}</code></details>
      <details><summary>原始保留内容</summary><pre data-artifact-original-request={event.request.request_id}>{JSON.stringify(event.request, null, 2)}</pre></details>
    </li>)}</ol>
    {!stream.events.length ? <p>此引用尚无已读回的历史。</p> : null}
    <h4>此代谢物的其他材料引用</h4>
    {listError ? <p role="alert" data-artifact-list-error="">材料引用列表暂不可读，不能视为没有记录。请重新读取。</p> : <ul data-artifact-list="">{items.map(item => <li key={item.object_id}>
      <button type="button" disabled={readOnly || busy || !!retained || draftError} data-artifact-open={item.object_id} onClick={() => void select(item)}>{item.current?.request.payload?.label ?? `已撤回的引用 ${item.object_id}`}</button>
    </li>)}</ul>}
  </div>;
}
