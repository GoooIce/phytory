import { useEffect, useMemo, useRef, useState } from 'react';
import type { HypothesisDetail } from '../../lib/hypothesis/ledger.ts';
import { IDENTITY_CHANGED_EVENT, readLocalIdentity, type LocalIdentity } from '../../lib/hypothesis/identity.ts';
import { artifactReferenceBinding, hostedIdentityClassification, createHumanRecordsClient, type FrozenArtifactReference, type IdentityAssertion, type IdentityAssertionState, type IdentityAttestation, type IdentityReferenceAssessment, type HumanRecordBinding, type HumanRecordEvent, type HumanRecordItem, type HumanRecordRequest, type HumanRecordResult, type HumanRecordStream } from '../../lib/hypothesis/human-records.ts';
import { listMaterialDrafts, loadMaterialDraft, saveMaterialDraft, type MaterialDraftStorage, type SavedMaterialDraft } from '../../lib/hypothesis/material-drafts.ts';
import humanRecordsCss from './human-records.css?inline';

type Client = ReturnType<typeof createHumanRecordsClient>;
type Binding = { entity_id: string; dataset_version: string };
type Slot = 'ms2' | 'standard';
type State = HumanRecordResult['state'] | 'ready' | 'loading' | 'submitting';
interface Draft {
  object_id: string;
  ms2: IdentityAssertion;
  standard: IdentityAssertion;
  note: string;
  operator: string;
  reason: string;
}
const slots: Slot[] = ['ms2', 'standard'];
const slotLabels: Record<Slot, string> = { ms2: 'MS²', standard: '标准品' };
const stateLabels: Record<IdentityAssertionState, string> = { recorded: '人工声明已记录', absent: '人工声明缺失', not_recorded: '未记录' };
const referenceLabels: Record<IdentityReferenceAssessment['state'], string> = {
  current: '引用版本仍为当前版本', superseded: '材料已校正；此声明仍引用原版本', withdrawn: '材料已撤回；保留原引用', unavailable: '材料状态暂不可读', mismatch: '材料关联或凭证无法通过核对',
};
const messages: Record<State, string> = {
  loading: '正在读取工作站身份声明…', ready: '可填写新声明；署名和材料内容未经验证。', submitting: '正在保存并独立核对记录…',
  recorded: '已独立读回声明；不代表科学身份确认。', pending: '保存结果尚未核实。原内容已保留，请重新读取。',
  retry_ready: '尚未找到原保存记录，可以明确重试原内容。', conflict: '声明或材料引用已变化。请重新读取并核对最新历史，再编辑。',
  rejected: '声明未被接受。请核对所属实体、数据版本及材料引用后修改。', unavailable: '记录或浏览器存储暂不可用，不能安全保存。',
  mismatch: '记录或凭证无法通过核对；原内容仍保留，请联系工作站维护者。',
};
const emptyStream = (): HumanRecordStream<'identity'> => ({ events: [], head: null, current: null });
const emptyDraft = (): Draft => ({ object_id: '', ms2: { state: 'not_recorded', artifact_ref: null }, standard: { state: 'not_recorded', artifact_ref: null }, note: '', operator: '', reason: '' });
const fresh = (): Draft => ({ ...emptyDraft(), object_id: crypto.randomUUID() });
function storageOf(): MaterialDraftStorage | null { try { return window.localStorage; } catch { return null; } }
function validDraft(value: unknown): value is Draft {
  if (!value || typeof value !== 'object') return false;
  const draft = value as Draft;
  return /^[a-f0-9-]{36}$/.test(draft.object_id) && ['note', 'operator', 'reason'].every(key => typeof draft[key as keyof Draft] === 'string')
    && slots.every(slot => !!draft[slot] && Object.hasOwn(stateLabels, draft[slot].state) && (draft[slot].artifact_ref === null
      || (draft[slot].state === 'recorded' && typeof draft[slot].artifact_ref?.object_id === 'string' && typeof draft[slot].artifact_ref?.event_id === 'string' && /^[a-f0-9]{64}$/.test(draft[slot].artifact_ref?.receipt))));
}
function draftFrom(event: HumanRecordEvent<'identity'>): Draft {
  const payload = event.request.payload!;
  return { object_id: event.request.object_id, ms2: structuredClone(payload.ms2), standard: structuredClone(payload.standard), note: payload.note ?? '', operator: event.request.operator, reason: '' };
}

/** Deliberately separate from the existing browser-local identity/package gate. */
export function IdentityAttestationsPanel({ detail, historical = false }: { detail: HypothesisDetail; historical?: boolean; revision?: number | null }) {
  const binding = artifactReferenceBinding(detail, historical);
  const classified = hostedIdentityClassification(detail, historical);
  const [recoveryRead, setRecoveryRead] = useState(0);
  const scope = JSON.stringify([binding?.dataset_version, binding?.entity_id, recoveryRead]);
  return <section className="wb-human-records" data-hosted-identity-panel="" aria-label="工作站身份声明">
    <style>{humanRecordsCss}</style>
    <h3>工作站身份声明</h3>
    <p>保存的是本地署名的人工声明。材料引用、保存凭证及声明均不确认科学身份，不改变既有组包条件或导出限制。</p>
    <p data-hosted-identity-classified={classified === null ? 'unknown' : String(classified)}>登记库分类（只读）：{classified === null ? '未知；未取得与此实体及数据版本匹配的当前分类' : classified ? '已分类' : '未分类'}</p>
    <LegacyIdentity key={binding?.entity_id ?? 'none'} entityId={binding?.entity_id ?? null} />
    <button type="button" data-hosted-identity-recovery-reload="" onClick={() => setRecoveryRead(value => value + 1)}>重新读取浏览器草稿</button>
    {binding ? <IdentityForm key={scope} binding={binding} /> : <><p role="status" data-hosted-identity-binding-unavailable="">
      {historical ? '历史版本没有完整实体归属快照，不能用当前身份信息代替。请查看当前版本后记录新声明。' : '详情缺少匹配的代谢物及数据版本，暂不能记录新声明。'}
    </p><IdentityRecovery key={recoveryRead} /></>}
  </section>;
}

function IdentityRecovery() {
  const [saved] = useState(() => {
    try { return { candidates: listMaterialDrafts(storageOf(), 'identity', validDraft), error: false }; }
    catch { return { candidates: [], error: true }; }
  });
  const [selected, setSelected] = useState<SavedMaterialDraft<Draft> | null>(null);
  return <details data-hosted-identity-recovery=""><summary>核对此浏览器保留的身份声明（只读）</summary>
    <p>以下归属仅来自各草稿原有实体及数据版本，不代表此历史假设的身份。这里只核对原记录，不修改或重试保存。</p>
    {saved.error ? <p role="alert">浏览器草稿暂不可读；请重新读取浏览器草稿，原内容仍保留。</p> : <ul>{saved.candidates.map(item => <li key={item.key}>
      <button type="button" data-hosted-identity-recovery-open={item.draft.object_id} onClick={() => setSelected(item)}>{item.binding.entity_id} · {item.binding.dataset_version} · {item.draft.object_id}</button>
    </li>)}</ul>}
    {!saved.error && !saved.candidates.length ? <p>没有归属明确且可读的浏览器草稿；未知历史归属不会自动补全。</p> : null}
    {selected ? <IdentityForm key={selected.key} binding={selected.binding} recoveryDraft={selected.draft} readOnly /> : null}
  </details>;
}

function LegacyIdentity({ entityId }: { entityId: string | null }) {
  const [local, setLocal] = useState<LocalIdentity | null>(null);
  useEffect(() => {
    const read = () => setLocal(entityId ? readLocalIdentity(storageOf(), entityId) : null);
    read(); window.addEventListener(IDENTITY_CHANGED_EVENT, read);
    const otherBrowserTab = (event: StorageEvent) => { if (event.key === null || event.key === `genieyumi.identity.v1:${entityId}`) read(); };
    window.addEventListener('storage', otherBrowserTab);
    return () => { window.removeEventListener(IDENTITY_CHANGED_EVENT, read); window.removeEventListener('storage', otherBrowserTab); };
  }, [entityId]);
  return <details data-hosted-identity-legacy=""><summary>本浏览器旧记录（未记录数据版本；不自动导入）</summary>
    {!entityId ? <p>此视图的实体归属未知，未读取本浏览器旧身份记录。</p> : local ? <><p>实体 {local.entityId} · MS² {stateLabels[local.ms2]} · 标准品 {stateLabels[local.standard]}</p>
      <p>{local.operator ?? '未署名'}（未经身份验证） · {local.recordedAt} · {local.note ?? '无备注'}</p></> : <p>此浏览器没有可读的旧身份记录。</p>}
    <p>旧记录仍按原有来源显示；工作站声明不会改写它或替代原有组包检查。</p>
  </details>;
}

function MaterialReference({ client, binding, slot, reference, refresh }: { client: Client; binding: Binding; slot: Slot; reference: FrozenArtifactReference; refresh: number }) {
  const [assessment, setAssessment] = useState<IdentityReferenceAssessment | null>(null);
  useEffect(() => {
    let active = true; setAssessment(null);
    void client.inspectReference(binding, slot, reference).then(value => { if (active) setAssessment(value); });
    return () => { active = false; };
  }, [client, binding.dataset_version, binding.entity_id, slot, reference.object_id, reference.event_id, reference.receipt, refresh]);
  return <div data-hosted-identity-reference={slot} data-reference-object={reference.object_id} data-reference-event={reference.event_id}
    data-hosted-identity-reference-state={assessment?.state ?? 'loading'}>
    <p>{slotLabels[slot]} 材料状态（本次读取）：{assessment ? referenceLabels[assessment.state] : '正在核对…'}</p>
    {assessment?.event?.request.payload ? <p>原引用：{assessment.event.request.payload.label} · {assessment.event.request.payload.source_note}<br />声明摘要：{assessment.event.request.payload.declared_sha256 ?? '未知'} · 声明大小：{assessment.event.request.payload.declared_bytes ?? '未知'}</p> : null}
    <p>材料可用性及内容：未验证</p>
    <details><summary>冻结的材料引用</summary><p>{reference.object_id} · {reference.event_id}</p><code>{reference.receipt}</code></details>
  </div>;
}

function IdentityForm({ binding, recoveryDraft, readOnly = false }: { binding: Binding; recoveryDraft?: Draft; readOnly?: boolean }) {
  const storage = useMemo(storageOf, []);
  const client = useMemo(() => createHumanRecordsClient(storage), [storage]);
  const [initial] = useState(() => recoveryDraft ? { status: 'ready' as const, draft: recoveryDraft, candidates: [] }
    : loadMaterialDraft(storage, 'identity', binding, validDraft, fresh));
  const [draft, setDraft] = useState(initial.draft ?? emptyDraft());
  const [selectionReady, setSelectionReady] = useState(!!initial.draft);
  const [draftError, setDraftError] = useState(initial.status !== 'ready');
  const [stream, setStream] = useState<HumanRecordStream<'identity'>>(emptyStream);
  const [items, setItems] = useState<HumanRecordItem<'identity'>[]>([]);
  const [materials, setMaterials] = useState<HumanRecordItem[]>([]);
  const [itemsError, setItemsError] = useState(false);
  const [materialsError, setMaterialsError] = useState(false);
  const [retained, setRetained] = useState<HumanRecordRequest<'identity'> | null>(null);
  const [verified, setVerified] = useState<HumanRecordEvent<'identity'> | null>(null);
  const [state, setState] = useState<State>('loading');
  const [validation, setValidation] = useState('');
  const [errorCode, setErrorCode] = useState<string | undefined>();
  const [refreshToken, setRefreshToken] = useState(0);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const active = useRef(true);
  const operation = useRef(0);
  const target: HumanRecordBinding<'identity'> = { type: 'identity', object_id: draft.object_id, dataset_version: binding.dataset_version };
  function keep(next: Draft): boolean {
    if (readOnly || initial.status === 'unavailable') return false;
    try {
      saveMaterialDraft(storage, 'identity', binding, next);
      setDraft(next); setDraftError(false); setValidation(''); return true;
    } catch { setDraftError(true); return false; }
  }
  function acceptRead(read: HumanRecordStream<'identity'>) {
    if (read.events.some(event => event.request.payload && event.request.payload.entity_id !== binding.entity_id)) throw new Error('binding');
    setStream(read);
  }
  function apply(result: HumanRecordResult<'identity'>) {
    if (result.read) acceptRead(result.read);
    setState(result.state); setRetained(client.pending(target)); setErrorCode(result.error);
    if (result.event) setVerified(result.event);
  }
  async function resources(ticket: number) {
    const results = await Promise.allSettled([
      client.list({ type: 'identity', ...binding }), client.list({ type: 'artifact', ...binding }),
    ]);
    if (!active.current || operation.current !== ticket) return;
    if (results[0].status === 'fulfilled') { setItems(results[0].value); setItemsError(false); } else setItemsError(true);
    if (results[1].status === 'fulfilled') { setMaterials(results[1].value); setMaterialsError(false); } else setMaterialsError(true);
    setRefreshToken(value => value + 1);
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
        if (active.current && operation.current === ticket) {
          acceptRead(read); setRetained(null); setVerified(read.events.at(-1) ?? null); setErrorCode(undefined); setState(read.events.length ? 'recorded' : 'ready');
        }
      }
    } catch { if (active.current && operation.current === ticket) setState('unavailable'); }
    await resources(ticket);
    if (active.current && operation.current === ticket) { busyRef.current = false; setBusy(false); }
  }
  useEffect(() => {
    active.current = true; busyRef.current = false; void refresh();
    return () => { active.current = false; ++operation.current; };
    // Form edits persist a draft; only selecting another stream starts this read.
  }, [draft.object_id, selectionReady]);

  async function run(action: 'record' | 'correct' | 'withdraw' | 'retry' | 'prepare') {
    if (busyRef.current || readOnly || !selectionReady || draftError) return;
    if (!['retry', 'prepare'].includes(action) && (!draft.operator.trim() || !draft.reason.trim())) { setValidation('请填写署名及记录或变更理由。'); return; }
    if (!keep(draft)) return;
    busyRef.current = true; setBusy(true); const ticket = ++operation.current;
    if (action !== 'prepare') setState('submitting');
    try {
      let result: HumanRecordResult<'identity'>;
      if (action === 'retry') result = await client.retry(target);
      else if (action === 'prepare') result = await client.prepareNew(target);
      else {
        const payload: IdentityAttestation | null = action === 'withdraw' ? null : { entity_id: binding.entity_id, ms2: draft.ms2, standard: draft.standard, note: draft.note.trim() || null };
        result = await client.submit({ ...target, request_id: crypto.randomUUID(), expected_head: stream.head, action, operator: draft.operator.trim(), reason: draft.reason.trim(), payload });
      }
      if (!active.current || operation.current !== ticket) return;
      apply(result);
      if (action === 'prepare' && !client.pending(target) && result.read) { setState('ready'); setVerified(null); }
    } catch { if (active.current && operation.current === ticket) setState('unavailable'); }
    await resources(ticket);
    if (active.current && operation.current === ticket) { busyRef.current = false; setBusy(false); }
  }
  async function select(item: HumanRecordItem<'identity'>) {
    if (busyRef.current || retained || readOnly || draftError) return;
    busyRef.current = true; setBusy(true); const ticket = ++operation.current;
    try {
      const read = await client.read({ ...target, object_id: item.object_id });
      if (!active.current || operation.current !== ticket) return;
      acceptRead(read);
      const last = [...read.events].reverse().find(event => event.request.payload);
      if (last && keep(draftFrom(last))) { setVerified(read.events.at(-1) ?? null); setState('recorded'); setErrorCode(undefined); }
    } catch { if (active.current && operation.current === ticket) setState('unavailable'); }
    if (active.current && operation.current === ticket) { busyRef.current = false; setBusy(false); }
  }
  const editable = !readOnly && selectionReady && !busy && !retained && !draftError && ['ready', 'recorded'].includes(state);
  const chooseState = (slot: Slot, value: IdentityAssertionState) => keep({ ...draft, [slot]: { state: value, artifact_ref: value === 'recorded' ? draft[slot].artifact_ref : null } });
  const chooseMaterial = (slot: Slot, eventId: string) => {
    if (!eventId) { keep({ ...draft, [slot]: { ...draft[slot], artifact_ref: null } }); return; }
    const event = materials.map(item => item.current).find(event => event?.event_id === eventId);
    if (event?.request.payload?.kind === slot) keep({ ...draft, [slot]: { state: 'recorded', artifact_ref: { object_id: event.request.object_id, event_id: event.event_id, receipt: event.receipt } } });
  };
  function assertions(payload: IdentityAttestation) {
    return slots.map(slot => <div key={slot}><p>{slotLabels[slot]}：{stateLabels[payload[slot].state]}{payload[slot].artifact_ref ? '' : '；未关联材料引用'}</p>
      {payload[slot].artifact_ref ? <MaterialReference key={`${payload[slot].artifact_ref.event_id}:${payload[slot].artifact_ref.receipt}`} client={client} binding={binding} slot={slot} reference={payload[slot].artifact_ref} refresh={refreshToken} /> : null}
    </div>);
  }
  return <div data-hosted-identity-object={selectionReady ? draft.object_id : undefined} data-hosted-identity-entity={binding.entity_id} data-hosted-identity-dataset={binding.dataset_version} data-hosted-identity-readonly={readOnly ? '' : undefined}>
    <p>代谢物 <strong>{binding.entity_id}</strong> · 数据版本 <strong>{binding.dataset_version}</strong></p>
    <p role="status" aria-live="polite" data-hosted-identity-state={state}>{messages[state]}</p>
    {errorCode === 'BINDING_UNVERIFIED' ? <p role="alert" data-hosted-identity-source-unavailable="">当前来源接口不能确认此实体与所选数据版本的归属；不会用当前分类补全历史信息。</p> : null}
    {draftError ? <p role="alert" data-hosted-identity-draft-error="">{initial.status === 'choose' && !selectionReady ? '发现多份旧草稿，请明确选择要恢复的原声明；不会自动选择最新版本。' : '草稿无法安全保存；请重新读取浏览器草稿，原有内容不会被自动替换。'}</p> : null}
    {initial.candidates.length ? <details data-hosted-identity-recoveries=""><summary>恢复此实体与数据版本的旧草稿</summary><ul>{initial.candidates.map(item => <li key={item.key}>
      <button type="button" disabled={busy || !!retained} data-hosted-identity-recover={item.draft.object_id} data-hosted-identity-recovery-source={item.key} onClick={() => {
        const changed = !selectionReady || draft.object_id !== item.draft.object_id;
        if (keep(item.draft)) { setSelectionReady(true); if (changed) { setStream(emptyStream()); setVerified(null); setState('loading'); } }
      }}>{item.draft.object_id}{item.legacy ? ' · 原版本草稿' : ' · 当前保留草稿'}</button>
    </li>)}</ul><p>恢复会复制草稿；旧草稿和待核对的原请求不会被改写。</p></details> : null}
    <div className="wb-human-records-actions">
      <button type="button" disabled={busy || !selectionReady} data-hosted-identity-refresh="" onClick={() => void refresh()}>重新读取声明和材料状态</button>
      {!readOnly ? <button type="button" disabled={!editable} data-hosted-identity-new="" onClick={() => { if (keep(fresh())) { setStream(emptyStream()); setVerified(null); setState('loading'); } }}>新增独立声明</button> : null}
      {draftError && initial.status === 'ready' ? <button type="button" disabled={busy} onClick={() => keep(draft)}>重新保存草稿</button> : null}
    </div>
    {retained ? <details open data-hosted-identity-pending={retained.request_id}><summary>等待核对的原声明</summary>
      <p>{retained.operator}（未经身份验证） · {retained.reason} · {retained.action === 'withdraw' ? '撤回声明' : '保留身份声明'}</p>
      <p>{retained.object_id} · {retained.dataset_version}</p>{retained.payload ? assertions(retained.payload) : null}
      <details><summary>原始保留内容</summary><pre data-hosted-identity-original-request={retained.request_id}>{JSON.stringify(retained, null, 2)}</pre></details>
    </details> : null}
    {!readOnly && state === 'retry_ready' ? <button type="button" disabled={busy} data-hosted-identity-retry="" onClick={() => void run('retry')}>重试原声明</button> : null}
    {!readOnly && retained && ['conflict', 'rejected', 'retry_ready'].includes(state) ? <button type="button" disabled={busy} data-hosted-identity-prepare="" onClick={() => void run('prepare')}>核对最新历史后编辑</button> : null}
    <form onSubmit={event => { event.preventDefault(); void run(stream.current ? 'correct' : 'record'); }}>
      <fieldset disabled={!editable}><legend>{stream.current ? '更正当前声明' : stream.head ? '此声明已撤回；请新增独立声明' : '新身份声明'}</legend>
        {slots.map(slot => {
          const available = materials.flatMap(item => item.current?.request.payload?.kind === slot ? [item.current] : []);
          const pin = draft[slot].artifact_ref;
          return <fieldset key={slot} data-hosted-identity-slot={slot}><legend>{slotLabels[slot]}</legend>
            <label>人工声明<select value={draft[slot].state} data-hosted-identity-assertion={slot} onChange={event => chooseState(slot, event.target.value as IdentityAssertionState)}>
              {Object.entries(stateLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select></label>
            <label>关联材料（可选，内容未经验证）<select value={pin?.event_id ?? ''} disabled={draft[slot].state !== 'recorded' || materialsError}
              data-hosted-identity-material={slot} onChange={event => chooseMaterial(slot, event.target.value)}>
              <option value="">不关联材料引用</option>
              {pin && !available.some(event => event.event_id === pin.event_id) ? <option value={pin.event_id}>原引用版本（请核对状态）</option> : null}
              {available.map(event => <option key={event.event_id} value={event.event_id}>{event.request.payload!.label} · {event.request.object_id}</option>)}
            </select></label>
            {pin ? <MaterialReference key={`${pin.event_id}:${pin.receipt}`} client={client} binding={binding} slot={slot} reference={pin} refresh={refreshToken} /> : <p>未关联材料；此项仍只是未经验证的人工声明。</p>}
          </fieldset>;
        })}
        <div className="wb-human-records-fields">
          <label>备注（可选）<input value={draft.note} maxLength={4096} data-hosted-identity-note="" onChange={event => keep({ ...draft, note: event.target.value })} /></label>
          <label>署名（未经身份验证）<input required maxLength={4096} value={draft.operator} data-hosted-identity-operator="" onChange={event => keep({ ...draft, operator: event.target.value })} /></label>
          <label>记录或变更理由<input required maxLength={4096} value={draft.reason} data-hosted-identity-reason="" onChange={event => keep({ ...draft, reason: event.target.value })} /></label>
        </div>
        <div className="wb-human-records-actions">
          <button type="submit" disabled={!!stream.head && !stream.current} data-hosted-identity-save="" data-hosted-identity-correct={stream.current ? '' : undefined}>{stream.current ? '保存声明更正' : '保存声明到此工作站'}</button>
          <button type="button" disabled={!stream.current} data-hosted-identity-withdraw="" onClick={() => void run('withdraw')}>撤回此声明</button>
        </div>
      </fieldset>
    </form>
    {validation ? <p role="alert" data-hosted-identity-validation="">{validation}</p> : null}
    {materialsError ? <p role="alert" data-hosted-identity-materials-error="">材料引用列表暂不可读，不能视为没有材料。已有引用仍保留；请重新读取。</p> : null}
    {verified ? <p data-hosted-identity-verified-receipt={verified.receipt}>已核实{verified.event_id === stream.head ? '最新' : '历史'}声明的保存凭证：<code>{verified.receipt}</code></p> : null}
    <h4>此声明的保留历史</h4>
    <ol data-hosted-identity-history="">{stream.events.map(event => <li key={event.event_id} data-hosted-identity-history-event={event.event_id}>
      <strong>{event.request.action === 'withdraw' ? '已撤回' : event.request.action === 'correct' ? '更正声明' : '首次声明'}</strong> · {event.recorded_at} · {event.attribution.operator}（未经身份验证）
      <p>{event.request.reason}</p>{event.request.payload ? <>{assertions(event.request.payload)}<p>备注：{event.request.payload.note ?? '无'}</p></> : null}
      <details><summary>保存凭证</summary><code>{event.receipt}</code></details>
      <details><summary>原始保留内容</summary><pre data-hosted-identity-original-request={event.request.request_id}>{JSON.stringify(event.request, null, 2)}</pre></details>
    </li>)}</ol>
    {!stream.events.length ? <p>此声明尚无已读回的历史。</p> : null}
    <h4>此实体在此数据版本下的独立声明</h4>
    {itemsError ? <p role="alert" data-hosted-identity-list-error="">声明列表暂不可读，不能视为没有记录。请重新读取。</p> : <ul data-hosted-identity-list="">{items.map(item => <li key={item.object_id}>
      <button type="button" disabled={readOnly || busy || !!retained || draftError} data-hosted-identity-open={item.object_id} onClick={() => void select(item)}>{item.current ? `声明 ${item.object_id} · ${item.current.attribution.operator}` : `已撤回的声明 ${item.object_id}`}</button>
    </li>)}</ul>}
    <p>多条声明分别保留，不按时间合并，不自动改变登记库、本浏览器旧记录或组包检查。</p>
  </div>;
}
