import { useState } from 'react';
import type { WaitWhatExplanationResult } from '../../../packages/workbench-protocols/src/phytory-handoff-contract.mjs';
import { requestWaitWhat } from '../lib/phytory-handoff-client.ts';
import { useWorkbench } from '../store.ts';

/**
 * Zero-side-effect inline `/wait-what` explanation card (Spec #33, Ticket #48).
 * Stays inside the active node: creates zero canvas nodes and writes zero files to `.phytory/`.
 */
export function WaitWhatInlineBox({
  nodeId,
  result,
  contextText,
  workspaceId,
  learningTrackSlug,
  onClose,
}: {
  nodeId: string;
  result: WaitWhatExplanationResult;
  contextText: string;
  workspaceId?: string | null;
  learningTrackSlug?: string | null;
  onClose: () => void;
}) {
  const [termQuery, setTermQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const notify = useWorkbench((s) => s.notify);

  const handleAskTerm = async () => {
    const q = termQuery.trim();
    if (!q || busy) return;
    setBusy(true);
    try {
      const next = await requestWaitWhat({
        workspaceId: workspaceId ?? null,
        query: q,
        contextText,
        learningTrackSlug: learningTrackSlug ?? null,
      });
      useWorkbench.getState().updateNodeData(nodeId, { waitWhatResult: next }, false);
      setTermQuery('');
    } catch (error) {
      notify('error', error instanceof Error ? error.message : '白话解释请求失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="wb-wait-what-box nodrag nopan"
      data-wait-what-box={nodeId}
      data-wait-what-zero-disk={result.zeroDiskWrite ? 'true' : 'false'}
      aria-label="原地白话解释"
      onClick={(event) => event.stopPropagation()}
    >
      <div className="wb-wait-what-head">
        <strong>白话解释（/wait-what）</strong>
        <span className="wb-wait-what-pill">不建节点 · 不写盘</span>
        {result.learningTrackSlug ? (
          <span className="wb-wait-what-pill is-learning" data-wait-what-learning={result.learningTrackSlug}>
            学习词表 · {result.learningTrackSlug}
          </span>
        ) : (
          <span className="wb-wait-what-pill">对齐 GLOSSARY.md</span>
        )}
        <span className="wb-spacer" />
        <button
          type="button"
          className="wb-link-btn"
          data-wait-what-close={nodeId}
          onClick={onClose}
        >
          收起
        </button>
      </div>

      <div className="wb-wait-what-body" data-wait-what-explanation={nodeId}>
        {result.explanation.split('\n').map((line, idx) => (
          line.trim() ? <p key={idx} className="wb-wait-what-line">{line}</p> : null
        ))}
      </div>

      {result.localDiffs.length > 0 ? (
        <div className="wb-wait-what-diffs" data-wait-what-diffs={nodeId}>
          <strong>与项目术语表差异（{result.localDiffs.length}）</strong>
          <ul>
            {result.localDiffs.map((diff) => (
              <li key={diff.term}>
                <span>{diff.term}：</span>
                <span>局部词表「{diff.localDefinition}」</span>
                <span>；根 GLOSSARY.md「{diff.rootDefinition}」</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="wb-wait-what-followup">
        <input
          type="text"
          className="wb-wait-what-input"
          data-wait-what-input={nodeId}
          placeholder="再点一个想听懂的词（原地解释，不写盘）…"
          value={termQuery}
          disabled={busy}
          onChange={(event) => setTermQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void handleAskTerm();
            }
          }}
        />
        <button
          type="button"
          className="wb-toolbar-btn"
          data-wait-what-submit={nodeId}
          disabled={busy || !termQuery.trim()}
          onClick={() => void handleAskTerm()}
        >
          {busy ? '解释中…' : '解释'}
        </button>
      </div>
    </section>
  );
}
