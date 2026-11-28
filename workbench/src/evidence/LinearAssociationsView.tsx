import { useEffect, useState } from 'react';
import { ReportedVariants } from './ReportedVariants.tsx';
import type { LinearReport } from '../lib/figures/linear.ts';
import { evidenceAnatomy } from '../lib/evidence/anatomy.ts';
import { recordFromAnswer } from '../lib/evidence/record.ts';
import { getDomainApiBase } from '../lib/domain-extensions.ts';

const PAGE = 100;
type Gene = { type: string; id: string; label: string | null };

async function read(url: string, signal: AbortSignal) {
  const response = await fetch(url, { credentials: 'same-origin', signal });
  if (!response.ok) {
    if (response.status === 503) throw new Error('该来源尚未可用，或来源与当前数据集版本不一致。');
    throw new Error(`读取失败（HTTP ${response.status}）`);
  }
  return response.json();
}

function MetaboliteContext({ gene, condition }: { gene: Gene; condition: string }) {
  const [data, setData] = useState<Record<string, any> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setData(null); setError(null);
    const apiBase = getDomainApiBase();
    if (!apiBase) { setError('当前未加载领域数据服务。'); return () => controller.abort(); }
    const query = new URLSearchParams({ gene: gene.id, condition, limit: '50', offset: String(offset) });
    void read(`${apiBase}/gene-metabolites?${query}`, controller.signal).then((value) => {
      if (!controller.signal.aborted) setData(value);
    }).catch((caught: Error) => { if (!controller.signal.aborted) setError(caught.message); });
    return () => controller.abort();
  }, [gene.id, condition, reload, offset]);
  const anatomy = data ? evidenceAnatomy(recordFromAnswer({ answer_type: 'entity_relations',
    entity: { type: 'gene', id: gene.id }, dataset_version: data.dataset_version,
    relations: data.edges.map((edge: unknown) => ({ edge, narration: '' })),
    narration: '', caveats: [], tool_trace: [],
  })) : null;
  return <section className="wb-linear-context" data-linear-context={condition}>
    <h3>已有基因–代谢物关联</h3>
    <p>当前登记数据 · {condition.toUpperCase()} · {data?.dataset_version ?? '读取中'}；独立来源，不能据此串联为因果通路。</p>
    {error ? <p role="alert">{error} <button type="button" onClick={() => setReload((v) => v + 1)}>重试关联</button></p> : null}
    {data ? <>
      <p>登记 {data.total} 条，本页 {data.edges.length} 条。</p>
      {!data.edges.length ? <p>此查询未返回已登记关联。</p> : <div className="wb-gwas-table-wrap"><table className="wb-gwas-table">
        <thead><tr><th>代谢物</th><th>统计量</th><th>效应</th><th>n</th><th>校正 p</th></tr></thead>
        <tbody>{anatomy?.relations.map((row) => <tr key={row.edgeId}>
          <td>{row.otherText}</td><td>{row.statText}</td><td>{row.estimateText}</td><td>{row.nEffText}</td><td>{row.pAdjText}</td>
        </tr>)}</tbody>
      </table></div>}
      <details><summary>关联方法与校正家族</summary>{data.edges.map((edge: Record<string, any>) => <p key={edge.edge_id}>
        {edge.dst.id} · {edge.evidence.method} · {edge.evidence.fdr_layer} · {edge.evidence.analysis_id}
      </p>)}</details>
      {data.total > 50 ? <div className="wb-gwas-controls"><button type="button" disabled={offset === 0} onClick={() => setOffset((v) => Math.max(0, v - 50))}>关联上一页</button>
        <button type="button" disabled={offset + 50 >= data.total} onClick={() => setOffset((v) => v + 50)}>关联下一页</button></div> : null}
    </> : !error ? <p>读取已登记关联…</p> : null}
  </section>;
}

function ConditionReport({ gene, condition }: { gene: Gene; condition: 'ln' | 'nn' }) {
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<LinearReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setData(null); setError(null);
    const apiBase = getDomainApiBase();
    if (!apiBase) { setError('当前未加载领域数据服务。'); return () => controller.abort(); }
    const query = new URLSearchParams({ source: 'linear', mode: 'reported', phenotype_type: 'gene',
      phenotype_id: gene.id, condition, limit: String(PAGE), offset: String(offset) });
    void read(`${apiBase}/gwas?${query}`, controller.signal).then((value) => {
      if (controller.signal.aborted) return;
      if (value.source_id !== 'linear' || value.coverage !== 'reported_only' || !Array.isArray(value.rows)
        || value.phenotype?.id !== gene.id || value.condition !== condition) throw new Error('返回来源或基因不匹配。');
      setData(value);
    }).catch((caught: Error) => { if (!controller.signal.aborted) setError(caught.message); });
    return () => controller.abort();
  }, [gene.id, condition, offset, reload]);
  return <section className="wb-linear-condition" data-linear-condition={condition}>
    <h2>{condition.toUpperCase()}</h2>
    {error ? <p role="alert">{error} <button type="button" onClick={() => setReload((v) => v + 1)}>重试来源</button></p> : null}
    {data ? <>
      <ReportedVariants key={`${data.analysis_id}:${offset}`} report={data} />
      <div className="wb-gwas-controls"><button type="button" disabled={offset === 0} onClick={() => setOffset((v) => Math.max(0, v - PAGE))}>上一页</button>
        <button type="button" disabled={offset + PAGE >= data.total} onClick={() => setOffset((v) => v + PAGE)}>下一页</button>
      </div>
    </> : !error ? <p role="status">读取 LINEAR {condition.toUpperCase()}…</p> : null}
    <MetaboliteContext gene={gene} condition={condition} />
  </section>;
}

export function LinearAssociationsView() {
  const [input, setInput] = useState('bsk1');
  const [search, setSearch] = useState({ query: 'bsk1', revision: 0 });
  const [matches, setMatches] = useState<Gene[]>([]);
  const [gene, setGene] = useState<Gene | null>(null);
  const [status, setStatus] = useState('');
  const [truncated, setTruncated] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setGene(null); setMatches([]); setTruncated(false);
    const apiBase = getDomainApiBase();
    if (!apiBase) { setStatus('当前未加载领域数据服务。'); return () => controller.abort(); }
    if (search.query.length < 2) { setStatus('请输入至少两个字符。'); return; }
    setStatus('查找基因…');
    const query = new URLSearchParams({ type: 'gene', q: search.query, limit: '20' });
    void read(`${apiBase}/entities/search?${query}`, controller.signal).then((data) => {
      if (controller.signal.aborted) return;
      setMatches(data.items); setTruncated(data.truncated === true);
      if (data.items.length === 1 && !data.truncated) { setGene(data.items[0]); setStatus(''); }
      else setStatus(data.items.length ? '请选择已登记的基因。' : '未找到已登记基因。请使用稳定 ID 或已登记别名；不会替换成其他基因的数据。');
    }).catch((caught: Error) => { if (!controller.signal.aborted) setStatus(caught.message); });
    return () => controller.abort();
  }, [search]);
  return <section className="wb-gwas wb-linear" data-workbench-gwas="" data-linear-view="">
    <header className="wb-gwas-head"><div><h1>LINEAR 基因关联</h1><p>从基因查来源报告位点，再查看已有代谢物关联。</p></div></header>
    <form className="wb-gwas-controls" onSubmit={(event) => { event.preventDefault(); setSearch({ query: input.trim(), revision: search.revision + 1 }); }}>
      <label>基因 ID 或已登记别名<input value={input} onChange={(event) => setInput(event.target.value)} data-linear-search="" /></label>
      <button type="submit">查找基因</button>
    </form>
    <p role="status">{status}</p>
    {!gene && matches.length > 0 ? <ul>{matches.map((item) => <li key={item.id}><button type="button" onClick={() => { setGene(item); setStatus(''); }}>{item.id} · {item.label ?? '无别名'}</button></li>)}</ul> : null}
    {truncated ? <p>只列前 20 个匹配，请缩小查询范围。</p> : null}
    {gene ? <>
      <h2 data-linear-gene={gene.id}>{gene.label ?? gene.id} · {gene.id}</h2>
      <p className="wb-linear-scope">筛选后的来源报告，原始筛选规则、模型、样本量、参考基因组和 FDR 校正家族未记录。两条件的报告行数差异不是条件特异性检验。</p>
      <div className="wb-linear-grid">{(['ln', 'nn'] as const).map((condition) => <ConditionReport key={`${gene.id}:${condition}`} gene={gene} condition={condition} />)}</div>
    </> : null}
  </section>;
}
