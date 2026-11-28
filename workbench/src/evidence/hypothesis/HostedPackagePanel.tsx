import { useEffect, useMemo, useState } from 'react';
import { createHumanRecordsClient, type HumanRecordItem, type HumanRecordResult, type HumanRecordStream, type RecordStorage } from '../../lib/hypothesis/human-records.ts';
import { importedPackageId, legacyPackagePreviews, packagePayload, packageTransition, type HostedPackage, type LegacyPackagePreview, type PackageLegacySource, type PackageLifecycle } from '../../lib/package/hosted.ts';
import type { PackageRecord } from '../../lib/package/record.ts';
import styles from './human-records.css?inline';

const empty: HumanRecordStream<'package'> = { events: [], head: null, current: null };
const labels: Record<PackageLifecycle, string> = { assembled: '已留存组包', draft: '工作站草稿', submitted: '已记录提交意向', locally_attested: '已记录本地声明', superseded: '已被替代' };
interface Props { candidate: PackageRecord | null; dataset: string; entity: string; storage: RecordStorage | null }
interface SavedSelection { objectId: string; operator: string; reason: string; legacy: PackageLegacySource | null }
function readSelection(storage: RecordStorage | null, key: string): SavedSelection {
  if (!storage) throw new Error('Browser storage unavailable');
  const raw = storage.getItem(key);
  if (raw === null) return { objectId: crypto.randomUUID(), operator: '', reason: '', legacy: null };
  const value = JSON.parse(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(field => !['objectId', 'operator', 'reason', 'legacy'].includes(field))
    || typeof value.objectId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value.objectId)
    || typeof value.operator !== 'string' || typeof value.reason !== 'string'
    || !(value.legacy === null || (value.legacy && typeof value.legacy === 'object'
      && Object.keys(value.legacy).length === 3 && typeof value.legacy.key === 'string'
      && /^[0-9a-f]{64}$/.test(value.legacy.sha256) && value.legacy.historical_dataset_version === null))) {
    throw new Error('Saved package selection is unreadable');
  }
  return value;
}

/** The parent keys this component by dataset/entity; field edits never change its identity. */
export function HostedPackagePanel({ candidate, dataset, entity, storage }: Props) {
  const key = `genieyumi.hostedPackage.v1:${JSON.stringify([dataset, entity])}`;
  const client = useMemo(() => createHumanRecordsClient(storage), [storage]);
  const [initial] = useState(() => {
    try { return readSelection(storage, key); } catch { return null; }
  });
  const [selectionReady, setSelectionReady] = useState(initial !== null);
  const [objectId, setObjectId] = useState(initial?.objectId ?? '');
  const [fields, setFields] = useState({ operator: initial?.operator ?? '', reason: initial?.reason ?? '' });
  const [legacy, setLegacy] = useState<PackageLegacySource | null>(initial?.legacy ?? null);
  const [stream, setStream] = useState<HumanRecordStream<'package'>>(empty);
  const [items, setItems] = useState<HumanRecordItem<'package'>[]>([]);
  const [previews, setPreviews] = useState<LegacyPackagePreview[]>([]);
  const [state, setState] = useState(initial ? 'loading' : 'storage_error');
  const [message, setMessage] = useState(initial ? '' : '浏览器草稿读取失败，原记录保持不变。请恢复读取后继续。');
  const [listError, setListError] = useState('');
  const [receipt, setReceipt] = useState<string | null>(null);
  const [replacement, setReplacement] = useState('');
  const [tick, setTick] = useState(0);
  const target = { type: 'package' as const, object_id: objectId, dataset_version: dataset };
  let pending = null;
  try { if (selectionReady) pending = client.pending(target); } catch { /* load displays the storage failure */ }
  const current = stream.current?.request.payload ?? null;
  const busy = ['loading', 'submitting'].includes(state);
  const locked = !selectionReady || busy || pending !== null;

  useEffect(() => {
    if (!selectionReady) return;
    try {
      if (!storage) throw new Error();
      const saved = JSON.stringify({ objectId, ...fields, legacy });
      storage.setItem(key, saved);
      if (storage.getItem(key) !== saved) throw new Error();
    } catch {
      setSelectionReady(false); setState('storage_error');
      setMessage('浏览器无法核对草稿和请求身份；恢复读取后再操作。');
    }
  }, [storage, key, objectId, fields, legacy, selectionReady]);
  useEffect(() => {
    if (!selectionReady) return;
    let active = true;
    setState('loading'); setStream(empty); setReceipt(null);
    void (async () => {
      try {
        const result = client.pending(target) ? await client.reconcile(target) : null;
        const read = result?.read ?? await client.read(target);
        if (!active) return;
        setStream(read); setState(result?.state ?? 'ready');
        setReceipt(result?.event?.receipt ?? read.current?.receipt ?? null);
        setMessage(result?.error ?? '');
      } catch { if (active) { setState('unavailable'); setMessage('记录暂不可读取；未将错误当作空历史。'); } }
    })();
    return () => { active = false; };
  }, [client, dataset, objectId, tick, selectionReady]);
  useEffect(() => {
    let active = true;
    void client.list({ type: 'package', dataset_version: dataset, entity_id: entity }).then(value => { if (active) { setItems(value); setListError(''); } })
      .catch(() => { if (active) setListError('包列表读取失败，请刷新。'); });
    void legacyPackagePreviews(storage).then(value => { if (active) setPreviews(value); }).catch(() => { if (active) setMessage('旧浏览器记录无法读取。'); });
    return () => { active = false; };
  }, [client, dataset, entity, storage, tick, stream.head]);

  function apply(result: HumanRecordResult<'package'>) {
    setState(result.state); setMessage(result.error ?? '');
    if (result.read) setStream(result.read);
    if (result.event) setReceipt(result.event.receipt);
  }
  function recoverSelection() {
    try {
      const saved = readSelection(storage, key);
      setObjectId(saved.objectId); setFields({ operator: saved.operator, reason: saved.reason });
      setLegacy(saved.legacy); setSelectionReady(true); setTick(value => value + 1);
    } catch { setState('storage_error'); setMessage('浏览器草稿仍无法读取，原记录保持不变。'); }
  }
  async function submit(payload: HostedPackage | null) {
    if (locked || !fields.operator.trim() || !fields.reason.trim()) return;
    setState('submitting'); setReceipt(null);
    apply(await client.submit({ ...target, request_id: stream.head === null && legacy ? `import-${objectId}` : crypto.randomUUID(),
      expected_head: stream.head, action: payload === null ? 'withdraw' : stream.head === null ? 'record' : 'correct',
      operator: fields.operator.trim(), reason: fields.reason.trim(), payload }));
  }
  function next(lifecycle: PackageLifecycle): HostedPackage | null {
    if (lifecycle === 'assembled') return candidate ? packagePayload(candidate, objectId, lifecycle, legacy) : null;
    if (!current) return null;
    if (lifecycle === 'draft') return candidate ? packagePayload(candidate, objectId, lifecycle, current.legacy_source) : null;
    return { ...current, lifecycle, replaced_by: lifecycle === 'superseded' ? replacement || null : null };
  }
  async function chooseLegacy(preview: LegacyPackagePreview) {
    if (locked || !candidate) return;
    setState('loading');
    try {
      const id = await importedPackageId(preview.source, dataset, candidate);
      setLegacy(preview.source); setObjectId(id); setTick(value => value + 1);
      setMessage('已选择原始记录来源。请核对当前成员版本后留存；已有导入会直接读取，不重复创建。');
    } catch { setState('unavailable'); setMessage('无法核对旧记录来源；未创建新的包记录。'); }
  }
  const options: PackageLifecycle[] = current === null ? ['assembled'] : current.lifecycle === 'assembled' ? ['draft']
    : current.lifecycle === 'draft' ? ['draft', 'submitted', 'superseded'] : current.lifecycle === 'submitted' ? ['locally_attested', 'superseded']
      : current.lifecycle === 'locally_attested' ? ['superseded'] : [];
  const actionLabels: Record<PackageLifecycle, string> = { assembled: '留存组包', draft: '保存工作站草稿', submitted: '记录提交意向', locally_attested: '记录本地声明', superseded: '以所选包替代' };
  return <section className="wb-human-records" data-hosted-package-panel="" data-hosted-package-object={objectId} data-hosted-package-state={state}>
    <style>{styles + '\n[data-hosted-package-panel] pre { white-space: pre-wrap; overflow-wrap: anywhere; max-width: 100%; }'}</style>
    <h3>工作站包记录</h3>
    <p>数据集 {dataset} · 代谢物 {entity} · 包 {objectId}</p>
    <p>保存后可在另一浏览器读取。署名与身份材料未经独立验证；提交和本地声明均不构成 PI 签核、实验验证或温室授权。</p>
    <p data-hosted-package-lifecycle={current?.lifecycle ?? (stream.head ? 'withdrawn' : 'new')}>{current ? labels[current.lifecycle] : stream.head ? '已撤回，历史保留' : '尚未留存'}</p>
    <label>署名（未经验证）<input data-hosted-package-operator="" value={fields.operator} disabled={locked} onChange={event => setFields({ ...fields, operator: event.target.value })} /></label>
    <label>本次操作原因<input data-hosted-package-reason="" value={fields.reason} disabled={locked} onChange={event => setFields({ ...fields, reason: event.target.value })} /></label>
    {!candidate && <p data-hosted-package-gated="">新组包和草稿仍需上方完整表单、身份检查及当前成员修订。历史记录可以直接读取。</p>}
    <label>用于替代的现有包<select data-hosted-package-replacement="" value={replacement} disabled={locked} onChange={event => setReplacement(event.target.value)}>
      <option value="">请选择</option>{items.filter(item => item.object_id !== objectId && item.current && item.current.request.payload?.lifecycle !== 'superseded').map(item => <option key={item.object_id} value={item.object_id}>{item.object_id}</option>)}
    </select></label>
    <div>{options.map(lifecycle => { const payload = next(lifecycle); return <button type="button" key={lifecycle} data-hosted-package-action={lifecycle}
      disabled={locked || !!(stream.head && !current) || !payload || !packageTransition(current, payload) || !fields.operator.trim() || !fields.reason.trim()}
      onClick={() => void submit(payload)}>{actionLabels[lifecycle]}</button>; })}
      <button type="button" data-hosted-package-withdraw="" disabled={locked || !current || !fields.operator.trim() || !fields.reason.trim()} onClick={() => void submit(null)}>撤回并保留历史</button>
      <button type="button" data-hosted-package-new="" disabled={locked} onClick={() => { setObjectId(crypto.randomUUID()); setLegacy(null); setMessage('已新建独立候选包；现有包保持原状态。'); }}>新建候选包</button>
      <button type="button" data-hosted-package-refresh="" disabled={busy || !selectionReady} onClick={() => setTick(value => value + 1)}>刷新读取</button>
      {!selectionReady && <button type="button" data-hosted-package-recover-selection="" onClick={recoverSelection}>恢复读取浏览器草稿</button>}
    </div>
    {pending && <div data-hosted-package-pending=""><p>待核对请求 {pending.request_id}；保留原内容。</p>
      <pre>{JSON.stringify(pending, null, 2)}</pre>
      {state === 'retry_ready' && <button type="button" data-hosted-package-retry="" onClick={() => void client.retry(target).then(apply)}>原样重试</button>}
      {['conflict', 'retry_ready', 'rejected'].includes(state) && <button type="button" data-hosted-package-prepare="" onClick={() => void client.prepareNew(target).then(result => { apply(result); setTick(value => value + 1); })}>读取最新历史并准备新操作</button>}
    </div>}
    <p role="status" data-hosted-package-message="">{message}</p>
    {receipt && <p data-hosted-package-receipt={receipt}>已独立回读并核对回执：{receipt}</p>}
    {listError && <p role="alert">{listError}</p>}
    <ul data-hosted-package-list="">{items.map(item => <li key={item.object_id}><button type="button" disabled={locked} data-hosted-package-open={item.object_id} onClick={() => { setObjectId(item.object_id); setLegacy(null); }}>{item.object_id} · {item.current?.request.payload ? labels[item.current.request.payload.lifecycle] : '已撤回'}</button></li>)}</ul>
    <details data-hosted-package-history=""><summary>不可覆盖的历史（{stream.events.length}）</summary>{stream.events.map(event => <div key={event.event_id} data-hosted-package-event={event.event_id}>
      <p>{event.recorded_at} · {event.request.payload ? labels[event.request.payload.lifecycle] : '撤回'} · {event.attribution.operator}（未经验证）· {event.request.reason}</p><pre>{JSON.stringify(event.request.payload, null, 2)}</pre>
    </div>)}</details>
    <details data-hosted-package-legacy=""><summary>预览旧浏览器组包及全部草稿历史（保留原记录）</summary>
      <p>历史数据集未记录；旧值中缺失的成员修订也保持缺失。导入会引用这份原文，并用上方已核对的当前成员新建记录。</p>
      {previews.map(preview => <div key={preview.source.key}><p>{preview.source.key} · SHA-256 {preview.source.sha256} · {preview.parseable ? '原始 JSON' : '无法解析，原文保留'}</p><pre>{preview.raw}</pre>
        <button type="button" data-hosted-package-import={preview.source.key} disabled={locked || !candidate} onClick={() => void chooseLegacy(preview)}>选择此来源并核对新绑定</button></div>)}
      {legacy && <p data-hosted-package-lineage="">新记录引用 {legacy.key} · {legacy.sha256}；不改变历史绑定。</p>}
    </details>
  </section>;
}
