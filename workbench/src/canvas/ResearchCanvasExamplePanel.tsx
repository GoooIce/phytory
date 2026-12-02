import { useWorkbench } from '../store.ts';
import { openResearchCanvasQuestion } from '../lib/research-canvas-examples.ts';
import type { DomainCanvasExampleSignalPanel } from '../lib/domain-extensions.ts';
import { ResearchFigureExcerpt } from './ResearchFigureExcerpt.tsx';

/**
 * Generic example signal & association table panel driven by a domain extension's
 * `DomainCanvasExampleSignalPanel` descriptor. Base ships zero domain fixtures.
 */
export function ResearchCanvasExamplePanel({
  nodeId,
  panel,
}: {
  nodeId: string;
  panel: DomainCanvasExampleSignalPanel;
}) {
  const readOnly = useWorkbench((state) => Boolean(
    state.readOnly
    || state.presentation
    || state.switchingProject
    || state.nodes.find((item) => item.id === nodeId)?.data.archived,
  ));
  const branch = (key: string) => {
    try {
      openResearchCanvasQuestion(nodeId, key);
    } catch (error) {
      useWorkbench.getState().notify('error', String(error));
    }
  };

  return (
    <section className="research-canvas-gene-example nodrag nopan nowheel" data-research-canvas-gene-example="">
      <details>
        <summary>{panel.signalSummary}</summary>
        <p>{panel.signalCaption}</p>
        <svg viewBox="0 0 520 245" role="group" aria-label={panel.signalAriaLabel}>
          <path d="M20 10V225H510" fill="none" stroke="currentColor" />
          {panel.points.map(([x, y], index) => (
            <circle
              key={index}
              cx={x + 10}
              cy={225 - y}
              r={5}
              fill="var(--wb-accent)"
              role="button"
              tabIndex={readOnly ? -1 : 0}
              aria-disabled={readOnly}
              aria-label={`从示意点 ${index + 1} 追问`}
              data-research-canvas-gene-point={index}
              onClick={(event) => {
                event.stopPropagation();
                if (!readOnly) branch(`signal:${index}`);
              }}
              onKeyDown={(event) => {
                if (!readOnly && ['Enter', ' '].includes(event.key)) {
                  event.preventDefault();
                  event.stopPropagation();
                  branch(`signal:${index}`);
                }
              }}
            />
          ))}
        </svg>
        <ResearchFigureExcerpt sourceNodeId={nodeId} readOnly={readOnly} />
      </details>
      <details>
        <summary>{panel.tableSummary}</summary>
        <div className="research-canvas-gene-table">
          <table>
            <thead>
              <tr>
                {panel.tableHeaders.map((header) => (
                  <th key={header}>{header}</th>
                ))}
                <th>追问</th>
              </tr>
            </thead>
            <tbody>
              {panel.rows.map((row) => (
                <tr key={row.id} data-research-canvas-gene-row={row.id}>
                  <td>{row.id} · {row.name}</td>
                  {row.cells.map((cell, index) => (
                    <td key={index}>{cell}</td>
                  ))}
                  <td>
                    <button
                      type="button"
                      className="wb-toolbar-btn"
                      disabled={readOnly}
                      onClick={(event) => {
                        event.stopPropagation();
                        branch(`record:${row.id}`);
                      }}
                    >
                      核对这条关联
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
