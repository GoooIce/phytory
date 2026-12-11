import { Fragment, useState } from 'react';
import { createPortal } from 'react-dom';
import { inheritedCanvasWorkspace } from '../lib/canvas-workspace-selection.ts';
import { formatFrozenColumnLabels } from '../lib/materials/plugins/table.ts';
import type { FrozenTableCitation } from '../lib/materials/types.ts';
import { readLocalPdfReference } from '../lib/materials/reference-decoders.ts';
import type { ResearchSubmissionSnapshot } from '../lib/structured-research/index.ts';
import { useWorkbench } from '../store.ts';
import { ResearchPdfViewer } from './ResearchPdfViewer.tsx';

export function FrozenTableCitationsView({ value }: { value: unknown }) {
  if (!value || typeof value !== 'object') return null;
  const snapshot = value as Partial<ResearchSubmissionSnapshot>;
  if (snapshot.version !== 1 || !Array.isArray(snapshot.materials)) return null;
  const frozenTables: FrozenTableCitation[] = [];
  for (const m of snapshot.materials) {
    if (!m || typeof m !== 'object' || m.kind !== 'file-ref') continue;
    const rec = m as { frozenTable?: FrozenTableCitation; frozenTables?: FrozenTableCitation[] };
    if (Array.isArray(rec.frozenTables) && rec.frozenTables.length > 0) {
      frozenTables.push(...rec.frozenTables);
    } else if (rec.frozenTable) {
      frozenTables.push(rec.frozenTable);
    }
  }
  if (frozenTables.length === 0) return null;

  const groups = new Map<string, FrozenTableCitation[]>();
  for (const ft of frozenTables) {
    const groupKey = `${ft.nodeId}:${ft.entryId ?? ''}`;
    const list = groups.get(groupKey);
    if (list) list.push(ft);
    else groups.set(groupKey, [ft]);
  }

  return (
    <div className="wb-frozen-table-citations nodrag nopan">
      {[...groups.entries()].map(([groupKey, items]) => {
        const first = items[0];
        return (
          <section
            key={groupKey}
            className="csvOverview"
            data-widget="csv"
            aria-label={`${first.name} 本轮引用列`}
          >
            {items.map(ft => {
              const labels = formatFrozenColumnLabels(ft);
              return (
                <Fragment key={`${ft.nodeId}:${ft.entryId ?? ''}:${ft.sheetName ?? ''}`}>
                  <header className="tableWidgetHead">
                    本轮引用列 <span>{ft.name}{ft.sheetName ? ` · ${ft.sheetName}` : ''}</span>
                  </header>
                  {labels.length > 0 ? (
                    <ul>
                      {labels.map(label => <li key={label}>{label}</li>)}
                    </ul>
                  ) : (
                    <small>未选择列名</small>
                  )}
                </Fragment>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}

/** Read-only record of the actual context used by this request. */
export function ResearchSubmissionSnapshotView({ value }: { value: unknown }) {
  const nodes = useWorkbench(state => state.nodes);
  const [view, setView] = useState<{
    root: ShadowRoot;
    sourceId: string;
    filename: string;
    page: number;
    fileVersion: string;
    image?: string;
    rect?: { x: number; y: number; width: number; height: number };
  } | null>(null);
  if (!value || typeof value !== 'object') return null;
  const snapshot = value as Partial<ResearchSubmissionSnapshot>;
  if (snapshot.version !== 1 || !Array.isArray(snapshot.materials)) return null;
  return (
    <details className="nodrag nopan" data-research-submission-snapshot="">
      <summary>查看本次请求的引用资料与约定</summary>
      {snapshot.convention ? (
        <div>
          <strong>工作区约定 · 第 {snapshot.convention.version} 版</strong>
          {snapshot.conventionApplied === false ? <p>机会研究协议只接受目标和来源 URL，本次未发送该约定。</p> : null}
          <pre>{snapshot.convention.text}</pre>
        </div>
      ) : null}
      {snapshot.materials.map(raw => {
        const material = raw as Record<string, unknown>;
        if (material.kind === 'file-ref') {
          const cols = Array.isArray(material.selectedColumns) ? (material.selectedColumns as string[]) : [];
          const ftList = Array.isArray(material.frozenTables) && material.frozenTables.length > 0
            ? (material.frozenTables as FrozenTableCitation[])
            : material.frozenTable
              ? [material.frozenTable as FrozenTableCitation]
              : [];
          const ftLabels = ftList.flatMap(ft => formatFrozenColumnLabels(ft));
          return (
            <div key={String(material.nodeId)}>
              <strong>{String(material.mention ?? material.name ?? '')}</strong>
              {typeof material.version === 'string' ? <span> · {material.version.slice(0, 12)}</span> : null}
              {ftLabels.length > 0 ? <p>引用列名：{ftLabels.join('、')}</p> : cols.length > 0 ? <p>选列：{cols.join('、')}</p> : null}
              <p>{String(material.summary ?? '')}</p>
            </div>
          );
        }
        if (material.kind === 'file') {
          const cols = Array.isArray(material.selectedColumns) ? (material.selectedColumns as string[]) : [];
          return (
            <div key={String(material.nodeId)}>
              <strong>{String(material.name)} · {String(material.version)}</strong>
              <p>选列：{cols.join('、') || '未指定'}</p>
              <pre>{String(material.text ?? '')}</pre>
            </div>
          );
        }
        if (material.kind === 'unavailable') {
          return <div key={String(material.nodeId)}><p>{String(material.explanation)}</p></div>;
        }
        if (material.kind === 'pdf') {
          return <div key={String(material.nodeId)}><p>{String(material.name)} · {String(material.version)}（已保存该版 PDF）</p></div>;
        }
        if (material.kind === 'excerpt') {
          const source = material.provenance as {
            sourceNodeId?: unknown;
            filename?: unknown;
            page?: unknown;
            fileVersion?: unknown;
            rect?: { x: number; y: number; width: number; height: number };
          } | undefined;
          const legacyImage = typeof material.image === 'string' ? material.image : undefined;
          const persistedPath = typeof material.persistedPath === 'string' ? material.persistedPath : undefined;
          return (
            <div key={String(material.nodeId)}>
              {typeof material.mention === 'string' ? <strong>{material.mention}</strong> : null}
              <p>{String(material.text ?? '')}</p>
              {persistedPath ? <p>已落盘：{persistedPath}</p> : null}
              {legacyImage ? <img src={legacyImage} alt="本轮引用的截图" style={{ maxWidth: '100%' }} /> : null}
              {source && typeof source.sourceNodeId === 'string' && typeof source.filename === 'string'
                && typeof source.page === 'number' && typeof source.fileVersion === 'string' ? (
                  readLocalPdfReference(nodes.find(node => node.id === source.sourceNodeId)?.data.researchFile) ? (
                    <button
                      type="button"
                      onClick={event => setView({
                        root: event.currentTarget.getRootNode() as ShadowRoot,
                        sourceId: source.sourceNodeId as string,
                        filename: source.filename as string,
                        page: source.page as number,
                        fileVersion: source.fileVersion as string,
                        rect: source.rect,
                        ...(legacyImage ? { image: legacyImage } : {}),
                      })}
                    >
                      摘自第 {source.page} 页
                    </button>
                  ) : <p>原文件不可用；保留上述出处。</p>
                ) : null}
            </div>
          );
        }
        return null;
      })}
      {view && (() => {
        const sourceNode = nodes.find(node => node.id === view.sourceId);
        const reference = readLocalPdfReference(sourceNode?.data.researchFile);
        const projectId = useWorkbench.getState().projectId;
        const workspaceId = projectId ? inheritedCanvasWorkspace(projectId, [], nodes) : undefined;
        return reference ? createPortal(
          <ResearchPdfViewer
            sourceId={view.sourceId}
            node={sourceNode}
            workspaceId={workspaceId}
            reference={reference}
            close={() => setView(null)}
            prior={{ filename: view.filename, page: view.page, fileVersion: view.fileVersion, image: view.image, rect: view.rect }}
          />,
          view.root,
        ) : null;
      })()}
    </details>
  );
}
