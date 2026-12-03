import { useState } from 'react';
import type { WorkbenchNode } from '../lib/model.ts';
import type { ResearchLocalPdf } from '../lib/materials/reference-decoders.ts';
import { useWorkbench } from '../store.ts';
import { InlinePdfReader } from './InlinePdfReader.tsx';

interface Prior {
  page: number;
  fileVersion: string;
  filename: string;
  image?: string;
  rect?: { x: number; y: number; width: number; height: number };
}

export function ResearchPdfViewer({
  sourceId,
  node,
  workspaceId,
  reference,
  close,
  prior,
}: {
  sourceId: string;
  node?: WorkbenchNode;
  workspaceId?: string | null;
  reference: ResearchLocalPdf;
  close: () => void;
  prior?: Prior;
}) {
  const projectId = useWorkbench(state => state.projectId);
  const readOnly = useWorkbench(state => (
    state.readOnly
    || state.presentation
    || state.switchingProject
    || Boolean(node?.data.archived || state.nodes.find(item => item.id === sourceId)?.data.archived)
  ));
  const [page, setPage] = useState(prior?.page ?? 1);

  const highlight = prior
    ? {
        page: prior.page,
        fileVersion: prior.fileVersion,
        filename: prior.filename,
        image: prior.image,
        rects: prior.rect
          ? [{ x: prior.rect.x, y: prior.rect.y, w: prior.rect.width, h: prior.rect.height }]
          : undefined,
      }
    : null;

  return (
    <div className="wb-root wb-research-pdf-modal nodrag nopan" role="dialog" aria-modal="true" aria-label={`阅读 ${reference.name}`}>
      <div className="wb-research-pdf-panel">
        <div className="wb-research-pdf-controls">
          <strong>{reference.name}</strong>
          <button type="button" onClick={close}>关闭</button>
        </div>
        <InlinePdfReader
          sourceId={sourceId}
          node={node}
          workspaceId={workspaceId}
          reference={reference}
          page={page}
          onPageChange={setPage}
          highlight={highlight}
          readOnly={readOnly}
          projectId={projectId}
          onAfterSave={close}
        />
      </div>
    </div>
  );
}
