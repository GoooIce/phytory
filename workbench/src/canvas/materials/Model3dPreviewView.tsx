import { useEffect, useRef, useState } from 'react';
import type { CanvasMaterialPreview } from '../../lib/canvas-material-import.ts';
import { readStoredMaterialFile } from '../../lib/local-material-storage.ts';
import {
  MODEL3D_MAX_TRIANGLES,
  MODEL3D_MAX_VERTICES,
  detectModel3dFormat,
  inspectModel3dFile,
  type Model3dSummaryMeta,
} from '../../lib/materials/model3d-parser.ts';
import type { MaterialPreviewProps } from '../../lib/materials/types.ts';
import { formatByteSize } from '../../lib/materials/workspace-match.ts';
import { readResearchFileReference } from '../../lib/research-file.ts';
import { RetrieveOriginalButton } from './RetrieveOriginalButton.tsx';

type Model3dRuntimeModule = typeof import('./model3d-runtime.ts');
type Model3dViewerHandle = import('./model3d-runtime.ts').Model3dViewerHandle;

let cachedRuntimePromise: Promise<Model3dRuntimeModule> | null = null;

const WORKBENCH_3D_CHUNK_SPECIFIER = './workbench-3d.mjs';

function loadModel3dRuntime(): Promise<Model3dRuntimeModule> {
  if (!cachedRuntimePromise) {
    cachedRuntimePromise = (import.meta.env?.DEV
      ? import('./model3d-runtime.ts')
      : import(/* @vite-ignore */ new URL(WORKBENCH_3D_CHUNK_SPECIFIER, import.meta.url).href)) as Promise<Model3dRuntimeModule>;
  }
  return cachedRuntimePromise;
}

function formatBoundsLabel(meta: Model3dSummaryMeta): string | null {
  if (!meta.bounds) return null;
  const dims = meta.bounds.size.map(v => Number(v.toFixed(2))).join(' × ');
  return meta.category === 'molecule' ? `${dims} Å` : dims;
}

export function Model3dPreviewView(props: MaterialPreviewProps) {
  const preview = props.node.data.materialPreview as CanvasMaterialPreview | undefined;
  const rf = readResearchFileReference(props.node.data.researchFile);
  const title = props.entry?.name ?? preview?.title ?? rf?.name ?? props.node.data.attachmentNames[0] ?? '3D 模型';
  const mimeType = props.entry?.mimeType ?? rf?.mimeType ?? preview?.mimeType;
  const size = props.entry?.size ?? rf?.size ?? preview?.size;
  const handleId = props.entry?.handleId ?? rf?.handleId;
  const cachedMeta = props.entry ? props.entry.model3d : preview?.model3d;
  const format = cachedMeta?.format ?? detectModel3dFormat(title, mimeType);

  const [meta, setMeta] = useState<Model3dSummaryMeta | null>(cachedMeta ?? null);
  const [fileObj, setFileObj] = useState<File | null>(null);
  const [loadingRuntime, setLoadingRuntime] = useState(false);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(cachedMeta?.warning ?? null);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<Model3dViewerHandle | null>(null);

  useEffect(() => {
    setMeta(cachedMeta ?? null);
    setWarning(cachedMeta?.warning ?? null);
    setRuntimeError(null);
    setFallbackNotice(null);
  }, [cachedMeta, handleId]);

  useEffect(() => {
    if (!handleId) {
      setFileObj(null);
      return;
    }
    let disposed = false;
    setFileObj(null);
    void readStoredMaterialFile(handleId).then(async file => {
      if (disposed) return;
      if (!file) {
        setFileObj(null);
        if (!cachedMeta) setRuntimeError('原文件副本不可用。');
        return;
      }
      if (!cachedMeta) {
        const inspected = await inspectModel3dFile(file);
        if (disposed) return;
        setMeta(inspected);
        if (inspected.warning) setWarning(inspected.warning);
      }
      setFileObj(file);
    }).catch(() => {
      if (!disposed && !cachedMeta) {
        setRuntimeError('未能读取本地 3D 模型文件。');
      }
    });
    return () => {
      disposed = true;
    };
  }, [cachedMeta, handleId]);

  const overMeshCap = Boolean(
    meta
    && meta.category === 'mesh'
    && ((meta.faceCount ?? 0) > MODEL3D_MAX_TRIANGLES || (meta.vertexCount ?? 0) > MODEL3D_MAX_VERTICES),
  );
  const blockedError = meta?.parseError ?? (overMeshCap ? meta?.warning : undefined) ?? runtimeError;
  const canRenderStage = props.viewMode !== 'compact'
    && !props.paused
    && Boolean(fileObj)
    && Boolean(format)
    && !meta?.oversized
    && !meta?.parseError
    && !overMeshCap;

  useEffect(() => {
    const stage = stageRef.current;
    if (!canRenderStage || !stage || !fileObj || !format) {
      handleRef.current?.dispose();
      handleRef.current = null;
      return;
    }

    let cancelled = false;
    setLoadingRuntime(true);
    setRuntimeError(null);
    setFallbackNotice(null);

    void loadModel3dRuntime().then(async runtime => {
      if (cancelled) return;
      const handle = await runtime.mountModel3dViewer(stage, {
        file: fileObj,
        name: title,
        format,
        viewMode: props.viewMode,
        ...(meta ? { meta } : {}),
        onWarning: msg => { if (!cancelled) setWarning(msg); },
        onError: msg => { if (!cancelled) setRuntimeError(msg); },
        onFallback: msg => { if (!cancelled) setFallbackNotice(msg); },
      });
      if (cancelled) {
        handle.dispose();
        return;
      }
      handleRef.current = handle;
      setLoadingRuntime(false);
    }).catch(caught => {
      if (!cancelled) {
        setLoadingRuntime(false);
        setRuntimeError(caught instanceof Error && caught.message ? `3D 视图加载失败：${caught.message}` : '3D 视图加载失败，请取回原文件查看。');
      }
    });

    return () => {
      cancelled = true;
      handleRef.current?.dispose();
      handleRef.current = null;
    };
  }, [canRenderStage, fileObj, format, meta, props.viewMode, title]);

  const boundsLabel = meta ? formatBoundsLabel(meta) : null;

  return (
    <div className="wb-material-preview wb-model3d-preview" data-material-preview="model3d" data-model3d-format={format ?? 'unknown'}>
      <div className="wb-model3d-head">
        <strong className="wb-pdf-card-title">{title}</strong>
        <span className="wb-model3d-badge">{(format ?? '3d').toUpperCase()}</span>
        <span className="wb-pdf-mode-tag">{formatByteSize(size)}</span>
      </div>

      {meta && !meta.parseError ? (
        <div className="wb-model3d-stats" data-model3d-stats="">
          {meta.category === 'molecule' ? (
            <>
              {meta.title ? <span>{meta.title}</span> : null}
              <span>原子 {meta.atomCount ?? 0}</span>
              {typeof meta.residueCount === 'number' && meta.residueCount > 0 ? <span>残基 {meta.residueCount}</span> : null}
              {meta.chains && meta.chains.length > 0 ? <span>链 {meta.chains.join('/')}</span> : null}
              {meta.elements && meta.elements.length > 0 ? <span>元素 {meta.elements.slice(0, 8).join('/')}</span> : null}
              {typeof meta.bondCount === 'number' ? <span>共价键 {meta.bondCount}</span> : null}
            </>
          ) : (
            <>
              {typeof meta.meshCount === 'number' ? <span>网格 {meta.meshCount}</span> : null}
              {typeof meta.vertexCount === 'number' ? <span>顶点 {meta.vertexCount}</span> : null}
              {typeof meta.faceCount === 'number' ? <span>三角面 {meta.faceCount}</span> : null}
            </>
          )}
          {boundsLabel ? <span>包围盒 {boundsLabel}</span> : null}
        </div>
      ) : null}

      {blockedError ? (
        <p role="alert" className="wb-model3d-error">{blockedError}</p>
      ) : null}

      {!blockedError && warning ? (
        <p role="status" className="wb-model3d-warning">{warning}</p>
      ) : null}

      {fallbackNotice ? (
        <p role="status" className="wb-model3d-warning">{fallbackNotice}</p>
      ) : null}

      {props.viewMode !== 'compact' && !blockedError ? (
        <>
          <div className="wb-model3d-toolbar nodrag nopan">
            <button
              type="button"
              className="wb-toolbar-btn"
              data-model3d-reset=""
              disabled={loadingRuntime}
              onClick={event => {
                event.stopPropagation();
                handleRef.current?.resetView();
              }}
            >
              重置视角
            </button>
            <span className="wb-pdf-mode-tag">
              {props.paused ? '全屏查看中' : loadingRuntime ? '正在加载 3D 引擎…' : '拖拽旋转 · 滚轮缩放 · Ctrl/Cmd+滚轮缩放画布'}
            </span>
          </div>
          <div
            ref={stageRef}
            className="wb-model3d-stage nodrag nopan"
            data-model3d-stage={props.viewMode}
            aria-label={`${title} 3D 预览画布`}
          />
        </>
      ) : null}

      {props.viewMode !== 'compact' || !rf || Boolean(blockedError) ? (
        <RetrieveOriginalButton handleId={handleId} filename={title} />
      ) : null}
    </div>
  );
}
