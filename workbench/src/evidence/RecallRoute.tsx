import { writeClipboardText } from '../lib/browser-compat.ts';
import { BRAND } from '../lib/brand.ts';
import { useEffect, useMemo, useState } from 'react';
import { useWorkbench } from '../store.ts';
import { whyMemories } from '../lib/host-bridge.ts';
import {
  collectHighlights,
  contextComposition,
  searchCanvas,
  searchMemories,
  sortHighlights,
  type HighlightEntry,
} from '../lib/context.ts';
import { Icon } from '../canvas/icons.tsx';

function downloadMarkdown(entries: HighlightEntry[]): void {
  const lines = entries.map((entry) => `- ${entry.text}\n  — ${entry.nodeLabel}${entry.at ? ` · ${entry.at.slice(0, 10)}` : ''}`);
  const url = URL.createObjectURL(new Blob([`# 画布高光\n\n${lines.join('\n')}\n`], { type: 'text/markdown' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${BRAND.filePrefix}-highlights-${new Date().toISOString().slice(0, 10)}.md`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

/**
 * Native recall/highlight/context surface. Recall searches the current canvas
 * and the host's read-only memory projection; it never calls a model or writes
 * a record. Context composition is the same layered graph walk the canvas
 * uses, displayed for inspection and copy only.
 */
export function RecallRoute() {
  const nodes = useWorkbench((state) => state.nodes);
  const edges = useWorkbench((state) => state.edges);
  const selectedId = useWorkbench((state) => state.selectedId);
  const focusNode = useWorkbench((state) => state.focusNode);
  const setRoute = useWorkbench((state) => state.setRoute);

  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [memories, setMemories] = useState<unknown>(null);
  const [memoryError, setMemoryError] = useState<string | null>(null);
  const [sort, setSort] = useState<'time' | 'node'>('time');
  const [copyStatus, setCopyStatus] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void whyMemories()
      .then((value) => { if (!cancelled) setMemories(value); })
      .catch((error: unknown) => {
        if (!cancelled) setMemoryError(error instanceof Error ? error.message : String(error));
      });
    return () => { cancelled = true; };
  }, []);

  const highlights = useMemo(() => collectHighlights(nodes), [nodes]);
  const sortedHighlights = useMemo(() => sortHighlights(highlights, sort), [highlights, sort]);
  const canvasHits = useMemo(() => searchCanvas(nodes, submitted), [nodes, submitted]);
  const memoryHits = useMemo(() => searchMemories(memories, submitted), [memories, submitted]);
  const composition = useMemo(
    () => (selectedId === null ? null : contextComposition(selectedId, nodes, edges)),
    [edges, nodes, selectedId],
  );

  const locate = (nodeId: string) => {
    focusNode(nodeId);
    setRoute('canvas');
  };

  const copyContext = async () => {
    if (composition === null) return;
    try {
      await writeClipboardText(composition.text);
      setCopyStatus('上下文已复制。');
    } catch {
      setCopyStatus('复制失败；请手动选择文本。');
    }
  };

  const hasResults = canvasHits.length > 0 || memoryHits.length > 0;

  return (
    <section className="wb-recall" data-recall-route="" aria-label="回顾与上下文">
      <header className="wb-index-head">
        <div>
          <div className="wb-index-kicker">回顾 / 高光 / 上下文</div>
          <h1>从画布找回读过的内容</h1>
          <p>只读投影：搜索当前画布与 why 记忆；上下文组成按同一图规则展开，不调用模型。</p>
        </div>
        <div className="wb-index-actions">
          <button
            type="button"
            className="wb-toolbar-btn"
            onClick={() => downloadMarkdown(sortedHighlights)}
            disabled={highlights.length === 0}
            data-highlight-export=""
          >
            <Icon name="file" />导出高光
          </button>
        </div>
      </header>

      <div className="wb-recall-grid">
        <section className="wb-settings-card" data-recall-search-card="">
          <h2>回顾搜索</h2>
          <form
            className="wb-recall-search"
            onSubmit={(event) => {
              event.preventDefault();
              setSubmitted(query.trim());
            }}
          >
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索问题、回答、摘要或高光…"
              aria-label="回顾搜索关键词"
              data-recall-query=""
            />
            <button type="submit" className="wb-toolbar-btn" data-recall-search="">
              <Icon name="spark" />搜索
            </button>
          </form>
          <p className="wb-settings-note">
            {memoryError === null
              ? `当前画布 ${nodes.length} 个节点 · ${highlights.length} 条高光；记忆由 dsh host 只读提供。`
              : `记忆读取失败：${memoryError}`}
          </p>
          {submitted === '' ? (
            <div className="wb-recall-empty" data-recall-empty="">输入关键词，搜索画布与记忆。</div>
          ) : hasResults ? (
            <div className="wb-recall-results" data-recall-results={submitted}>
              <h3>画布 <span className="wb-pill wb-pill--material">{canvasHits.length}</span></h3>
              {canvasHits.length === 0 ? <p className="wb-settings-note">画布没有匹配。</p> : null}
              <ul>
                {canvasHits.map((hit) => (
                  <li key={hit.id}>
                    <button
                      type="button"
                      className="wb-recall-hit"
                      onClick={() => locate(hit.nodeId)}
                      data-recall-hit=""
                      data-recall-node={hit.nodeId}
                      data-recall-source="canvas"
                    >
                      <span className="wb-recall-hit-label">{hit.label}</span>
                      <span className="wb-recall-hit-snippet">{hit.snippet}</span>
                    </button>
                  </li>
                ))}
              </ul>
              <h3>记忆 <span className="wb-pill wb-pill--material">{memoryHits.length}</span></h3>
              {memoryHits.length === 0 ? <p className="wb-settings-note">记忆没有匹配。</p> : null}
              <ul>
                {memoryHits.map((hit) => (
                  <li key={hit.id}>
                    <div className="wb-recall-memory" data-recall-memory="" data-recall-memory-id={hit.id}>
                      {hit.text}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="wb-recall-empty" data-recall-empty="">没有匹配“{submitted}”。</div>
          )}
        </section>

        <section className="wb-settings-card" data-highlight-overview="">
          <h2>高光 <span className="wb-pill wb-pill--material" data-highlight-count="">{highlights.length}</span></h2>
          <div className="wb-settings-actions" data-highlight-sort-group="">
            <button
              type="button"
              className={`wb-filter-btn${sort === 'time' ? ' is-active' : ''}`}
              onClick={() => setSort('time')}
              data-highlight-sort="time"
            >
              按时间
            </button>
            <button
              type="button"
              className={`wb-filter-btn${sort === 'node' ? ' is-active' : ''}`}
              onClick={() => setSort('node')}
              data-highlight-sort="node"
            >
              按节点
            </button>
          </div>
          {highlights.length === 0 ? (
            <div className="wb-recall-empty" data-highlight-empty="">画布还没有高光。</div>
          ) : (
            <ol className="wb-highlight-list">
              {sortedHighlights.map((entry) => (
                <li key={`${entry.nodeId}:${entry.id}`} data-highlight-row="" data-highlight-id={entry.id} data-highlight-node={entry.nodeId}>
                  <div className="wb-highlight-text"><mark>{entry.text}</mark></div>
                  <div className="wb-highlight-meta">
                    <span>{entry.nodeLabel}{entry.at === undefined ? '' : ` · ${entry.at.slice(0, 10)}`}</span>
                    <button type="button" className="wb-link-btn" onClick={() => locate(entry.nodeId)} data-highlight-locate="">
                      定位
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section className="wb-settings-card wb-context-card" data-context-composition-card="">
          <h2>上下文组成</h2>
          {composition === null ? (
            <div className="wb-recall-empty" data-context-empty="">
              <p>在画布选中一个节点，再回到这里查看它的材料、主链与引用。</p>
              <button type="button" className="wb-toolbar-btn" onClick={() => setRoute('canvas')} data-context-open-canvas="">
                去画布
              </button>
            </div>
          ) : (
            <>
              <p className="wb-settings-note">
                {composition.label} · 约 {composition.tokenEstimate} tokens · 只读投影
              </p>
              <div className="wb-context-layers">
                <div className="wb-context-layer" data-context-layer="materials">
                  <h3>材料 {composition.materials.length}</h3>
                  {composition.materials.length === 0 ? <p>无材料节点</p> : composition.materials.map((entry) => (
                    <button key={entry.id} type="button" className="wb-context-row" data-context-node={entry.id} onClick={() => locate(entry.id)}>
                      <span>{entry.label}</span><span>{entry.text}</span>
                    </button>
                  ))}
                </div>
                <div className="wb-context-layer" data-context-layer="chain">
                  <h3>主链 {composition.chain.length}</h3>
                  {composition.chain.map((entry, index) => (
                    <button key={entry.id} type="button" className="wb-context-row" data-context-node={entry.id} onClick={() => locate(entry.id)}>
                      <span>{index + 1}. {entry.label}</span><span>{entry.text}</span>
                    </button>
                  ))}
                </div>
                <div className="wb-context-layer" data-context-layer="references">
                  <h3>引用 {composition.references.length}</h3>
                  {composition.references.length === 0 ? <p>无引用节点</p> : composition.references.map((entry) => (
                    <button key={entry.id} type="button" className="wb-context-row" data-context-node={entry.id} onClick={() => locate(entry.id)}>
                      <span>{entry.label}</span><span>{entry.text}</span>
                    </button>
                  ))}
                </div>
                <div className="wb-context-layer" data-context-layer="current" data-context-node={composition.nodeId}>
                  <h3>当前</h3>
                  <p>{composition.question}</p>
                  <p>{composition.response}</p>
                </div>
              </div>
              <pre className="wb-settings-prompt wb-context-text" data-context-composition="" tabIndex={0}>{composition.text}</pre>
              <div className="wb-settings-actions">
                <button type="button" className="wb-toolbar-btn" onClick={() => { void copyContext(); }} data-context-copy="">
                  <Icon name="copy-clipboard" />复制上下文
                </button>
                <button type="button" className="wb-toolbar-btn" onClick={() => locate(composition.nodeId)} data-context-locate="">
                  <Icon name="fit" />回到节点
                </button>
                {copyStatus === null ? null : <span className="wb-settings-note" data-context-copy-status="">{copyStatus}</span>}
              </div>
            </>
          )}
        </section>
      </div>
    </section>
  );
}
