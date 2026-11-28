import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const PAGE_SIZE = 12;

/** The table pages the same loaded array the renderer consumed. */
export function FigureReadings<T>({ rows, columns, rowId, selectedId, rowPositions, onSelect, reveal, children, selectable = true }: {
  rows: readonly T[];
  columns: readonly string[];
  rowId: (row: T) => string;
  selectedId: string | null;
  rowPositions: ReadonlyMap<string, number>;
  onSelect: (id: string) => void;
  reveal?: number;
  children: (row: T) => ReactNode;
  selectable?: boolean;
}) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const shownPage = Math.min(page, pages - 1);
  const index = selectedId === null ? undefined : rowPositions.get(selectedId);
  const selectedButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (index !== undefined) setPage(Math.floor(index / PAGE_SIZE));
  }, [index, reveal]);
  useLayoutEffect(() => {
    if (reveal !== undefined && index !== undefined && shownPage === Math.floor(index / PAGE_SIZE)) {
      selectedButton.current?.focus();
    }
  }, [reveal, index, shownPage]);
  const start = shownPage * PAGE_SIZE;
  return <div className="wb-gwas-table-wrap" data-figure-readings="" data-figure-loaded-rows={rows.length}
    data-figure-page={shownPage + 1}>
    <table className="wb-gwas-table">
      <caption>已加载读数</caption>
      <thead><tr><th scope="col">原始行</th>{columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
      <tbody>{rows.slice(start, start + PAGE_SIZE).map(row => {
        const id = rowId(row);
        return <tr key={id} data-figure-reading-id={id} data-figure-reading-selected={selectedId === id ? 'true' : undefined}>
          <td>{selectable ? <button ref={selectedId === id ? selectedButton : undefined} className="wb-toolbar-btn" type="button" aria-pressed={selectedId === id}
            onClick={() => onSelect(id)}>{id}</button> : id}</td>
          {children(row)}
        </tr>;
      })}</tbody>
    </table>
    {pages > 1 ? <div className="wb-figure-paging">
      <button className="wb-toolbar-btn" type="button" onClick={() => setPage(shownPage - 1)} disabled={shownPage === 0}>上一页</button>
      <span aria-live="polite">第 {shownPage + 1} / {pages} 页</span>
      <button className="wb-toolbar-btn" type="button" onClick={() => setPage(shownPage + 1)} disabled={shownPage + 1 === pages}>下一页</button>
    </div> : null}
  </div>;
}
