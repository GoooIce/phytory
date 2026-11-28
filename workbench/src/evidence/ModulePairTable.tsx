import { BRAND } from '../lib/brand.ts';
import { useMemo, useState } from 'react';
import { downloadText } from '../lib/evidence/export.ts';
import { modulePairs, pairCsv, sortPairs, type PairSortDirection, type PairSortKey } from '../lib/evidence/pairs.ts';
import { evidenceAnatomy } from '../lib/evidence/anatomy.ts';
import { fmtStat } from '../lib/evidence/record.ts';
import type { EvidenceRecord } from '../lib/evidence/types.ts';
import { Icon } from '../canvas/icons.tsx';

function numText(value: number | null): string {
  return value === null ? 'not_run' : fmtStat(value);
}

function statusShape(status: string): string {
  if (status === 'stable') return '●';
  if (status === 'inconclusive') return '?';
  if (status === 'unstable') return '✕';
  return '○';
}

function selectionShape(selection: string): string {
  if (selection === 'core') return '◆';
  if (selection === 'random') return '◇';
  return '·';
}

const SORT_LABELS: Record<PairSortKey, string> = {
  q: 'q（BH）升序',
  status: 'status（stable → not_run）',
  selection: 'selection（core → random）',
};

/** The one module-pair table. It reads the module-stability record's `pairs`
 *  collection, never re-runs the audit and never creates nodes. */
export function ModulePairTable({
  record,
  onBack,
}: {
  record: EvidenceRecord;
  onBack?: () => void;
}) {
  const [sortKey, setSortKey] = useState<PairSortKey>('q');
  const [direction, setDirection] = useState<PairSortDirection>('asc');
  const rows = useMemo(() => sortPairs(modulePairs(record), sortKey, direction), [record, sortKey, direction]);
  const fixture = record.fixture === true || record.provenance?.fixture === true;
  const summary = evidenceAnatomy(record).moduleSummary;

  const exportCsv = () => {
    const csv = pairCsv(rows, record);
    downloadText(
      `${BRAND.filePrefix}-module-pairs-${Date.now()}${fixture ? '-fixtures' : ''}.csv`,
      `\uFEFF${csv}`,
      'text/csv;charset=utf-8',
    );
  };

  return (
    <section className="wb-pair-table" data-module-pair-table="" data-pair-count={rows.length}>
      <header className="wb-pair-head">
        <div>
          {onBack ? (
            <button type="button" className="wb-toolbar-btn" onClick={onBack} data-pair-back="">
              <Icon name="chevron-left" />返回证据
            </button>
          ) : null}
          <h2>{summary?.label ?? 'module'} · 配对表</h2>
          <p>
            {summary?.stableText ?? '稳定率 not_run'} · 报告 gate {summary?.gate ?? 'not_run'} ·
            {summary?.controlText ?? '对照 FPR not_run'} · {summary?.familyText ?? '校正家族 not_recorded'}
          </p>
        </div>
        <div className="wb-pair-actions">
          <label className="wb-index-sort">
            <span>排序</span>
            <select
              value={sortKey}
              data-pair-sort=""
              onChange={(event) => {
                const key = event.target.value as PairSortKey;
                setSortKey(key);
                setDirection('asc');
              }}
            >
              {(Object.keys(SORT_LABELS) as PairSortKey[]).map((key) => (
                <option key={key} value={key}>{SORT_LABELS[key]}</option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="wb-toolbar-btn"
            onClick={() => setDirection((current) => (current === 'asc' ? 'desc' : 'asc'))}
            data-pair-sort-direction={direction}
            aria-label={`配对表排序方向：${direction === 'asc' ? '升序' : '降序'}`}
          >
            {direction === 'asc' ? '↑ 升序' : '↓ 降序'}
          </button>
          <button type="button" className="wb-toolbar-btn" onClick={exportCsv} data-pair-export="" disabled={rows.length === 0}>
            <Icon name="file" />导出当前排序 CSV
          </button>
        </div>
      </header>
      {fixture ? <div className="wb-specimen-warning">离线样例：该配对表不可作为论文证据。</div> : null}
      {rows.length === 0 ? (
        <div className="wb-index-state" data-pair-empty="">该模块记录没有配对表行。</div>
      ) : (
        <div className="wb-index-scroll">
          <table className="wb-index-table wb-pair-grid" data-pair-grid="">
            <caption>一行一个配对；core/random 与 status 同时用文字和形状标记。</caption>
            <thead>
              <tr>
                <th scope="col">配对</th>
                <th scope="col">selection</th>
                <th scope="col">status</th>
                <th scope="col">discovery ρ</th>
                <th scope="col">holdout ρ</th>
                <th scope="col">q（BH）</th>
                <th scope="col">reason</th>
                <th scope="col">pair id</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={row.pairId}
                  data-pair-row={row.pairId}
                  data-pair-selection={row.selection}
                  data-pair-status={row.status}
                >
                  <td>{row.srcId} → {row.dstId}</td>
                  <td><span aria-hidden="true">{selectionShape(row.selection)}</span> {row.selection}</td>
                  <td><span aria-hidden="true">{statusShape(row.status)}</span> {row.status}</td>
                  <td className="wb-index-num">{numText(row.discoveryRho)}</td>
                  <td className="wb-index-num">{numText(row.holdoutRho)}</td>
                  <td className="wb-index-num">{numText(row.q)}</td>
                  <td>{row.reason ?? 'not_recorded'}</td>
                  <td className="wb-index-project">{row.pairId}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
