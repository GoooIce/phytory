import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  captureDataTransferDrop,
  extractDropMaterialBatches,
  type DropMaterialBatch,
} from '../lib/canvas-material-import.ts';
import { importBatchToCanvas, normalizeImportBatches } from '../lib/materials/import-batch.ts';
import { useWorkbench } from '../store.ts';

export { importBatchToCanvas } from '../lib/materials/import-batch.ts';

/** Prototype importDrop modal: drag-and-drop or choose files / folders directly onto the canvas. */
export function CanvasImportDialog({
  open,
  position,
  root,
  onClose,
}: {
  open: boolean;
  position: { x: number; y: number };
  root: ShadowRoot | Document | null;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const projectId = useWorkbench(state => state.source === 'project' ? state.projectId : null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    if (!dialog.open) {
      try { dialog.showModal(); } catch { dialog.setAttribute('open', ''); }
    }
    return () => { if (dialog.open) dialog.close(); };
  }, [open]);

  if (!open || !root) return null;
  const target = root instanceof Document ? root.body : root;

  const runImport = async (batches: DropMaterialBatch[]) => {
    if (busy) return;
    if (batches.length === 0) {
      setError('没有读到文件。空文件夹可以直接拖到这里。');
      setDragOver(false);
      return;
    }
    if (!projectId) {
      setError('请先打开或新建一个画布，再导入材料。');
      setDragOver(false);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await importBatchToCanvas(batches, projectId, position, { layout: 'spread' });
      const state = useWorkbench.getState();
      if (result.firstId) state.focusNode(result.firstId);
      state.notify('success', result.count === 1 ? `已加入画布 · ${result.label}` : `已加入画布 · ${result.count} 个项目`);
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
      setDragOver(false);
    }
  };

  const handleFiles = async (fileList: FileList | null) => {
    const files = fileList ? Array.from(fileList) : [];
    if (files.length === 0) {
      setError('没有读到文件。空文件夹可以直接拖到这里。');
      return;
    }
    await runImport(normalizeImportBatches(files));
  };

  return createPortal(
    <dialog
      ref={dialogRef}
      className="wb-root wb-import-dialog nodrag nopan nowheel"
      data-canvas-import-dialog=""
      aria-label="导入文件或文件夹"
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
      onClick={event => { if (event.target === event.currentTarget && !busy) onClose(); }}
    >
      <header className="wb-import-dialog-head">
        <strong>导入文件或文件夹</strong>
        <button type="button" className="wb-toolbar-btn" disabled={busy} onClick={onClose} aria-label="关闭导入">关闭</button>
      </header>
      <div
        className={`wb-import-dropzone${dragOver ? ' is-drag-over' : ''}`}
        data-import-dropzone=""
        onDragOver={event => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={event => {
          event.preventDefault();
          const captured = captureDataTransferDrop(event.dataTransfer);
          void extractDropMaterialBatches(captured)
            .then(batches => runImport(batches))
            .catch(caught => {
              setError(caught instanceof Error ? caught.message : String(caught));
              setDragOver(false);
            });
        }}
      >
        <p role="status" aria-live="polite">{busy ? '正在导入材料…' : '把文件或文件夹拖到这里，或点击下方选择'}</p>
        <p className="wb-import-hint">支持 PDF、Excel (.xlsx)/CSV/TSV 表格、Markdown、HTML 概览页、图片、音视频、3D 模型（.glb/.gltf/.obj/.stl/.pdb/.cif）、数据库（.sqlite/.db/.duckdb/.parquet）、文本与整个文件夹。</p>
        <div className="wb-import-actions">
          <button type="button" className="wb-toolbar-btn wb-toolbar-btn--primary" disabled={busy} data-import-choose-files="" onClick={() => fileRef.current?.click()}>
            选择文件
          </button>
          <button type="button" className="wb-toolbar-btn" disabled={busy} data-import-choose-folder="" onClick={() => folderRef.current?.click()}>
            选择文件夹
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          multiple
          style={{ display: 'none' }}
          onChange={event => {
            void handleFiles(event.currentTarget.files);
            event.currentTarget.value = '';
          }}
        />
        <input
          ref={folderRef}
          type="file"
          multiple
          {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
          style={{ display: 'none' }}
          onChange={event => {
            void handleFiles(event.currentTarget.files);
            event.currentTarget.value = '';
          }}
        />
      </div>
      {error ? <p role="alert" className="wb-import-error">{error}</p> : null}
    </dialog>,
    target,
  );
}
