import { useState } from 'react';
import { recordDiff } from '../lib/evidence/diff.ts';
import type { EvidenceRecord } from '../lib/evidence/types.ts';

/** Old → new replay field diff. It lives in the index row detail and the
 *  supersedes jump target; it is not a third evidence reader. */
export function LineageDiff({
  before,
  after,
  newNodeId,
}: {
  before: EvidenceRecord;
  after: EvidenceRecord;
  newNodeId?: string | null;
}) {
  const [showUnchanged, setShowUnchanged] = useState(false);
  const diff = recordDiff(before, after, { showUnchanged });
  return (
    <section className="wb-lineage-diff" data-lineage-diff="" data-diff-changed={diff.changedCount}>
      <header className="wb-lineage-head">
        <h3>重跑谱系 · 字段 diff</h3>
        <span className="wb-index-project">
          旧 {before.id} → 新 {after.id}{newNodeId ? ` · 节点 ${newNodeId}` : ''}
        </span>
      </header>
      {diff.banners.length > 0 ? (
        <div className="wb-index-warning" data-diff-banner="">{diff.banners.join(' ')}</div>
      ) : null}
      {!diff.supported ? (
        <div className="wb-index-state" data-diff-unsupported="">{diff.banners[0]}</div>
      ) : (
        <>
          <div className="wb-lineage-toolbar">
            <span>{diff.changedCount} 个字段变化</span>
            <label className="wb-index-toggle">
              <input
                type="checkbox"
                checked={showUnchanged}
                onChange={(event) => setShowUnchanged(event.target.checked)}
                data-diff-show-unchanged=""
              />
              <span>显示未变化字段</span>
            </label>
          </div>
          {diff.fields.length === 0 ? (
            <div className="wb-index-state" data-diff-empty="">重跑结果的所有字段都相同。</div>
          ) : (
            <table className="wb-index-table wb-lineage-grid" data-diff-table="">
              <caption>只显示变化字段；跨 dataset/condition 时不做差值。</caption>
              <thead>
                <tr>
                  <th scope="col">字段</th>
                  <th scope="col">重跑前</th>
                  <th scope="col">重跑后</th>
                </tr>
              </thead>
              <tbody>
                {diff.fields.map((field) => (
                  <tr key={field.key} data-diff-field={field.key} data-diff-changed={field.changed ? 'true' : 'false'}>
                    <td>{field.label}</td>
                    <td>{field.before}</td>
                    <td>{field.after}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
      {!diff.comparable && diff.supported ? (
        <div className="wb-specimen-warning">旧记录与新记录的 dataset/condition 不同，diff 只并列字段，不计算统计差值。</div>
      ) : null}
    </section>
  );
}
