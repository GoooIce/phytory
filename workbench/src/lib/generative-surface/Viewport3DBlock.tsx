import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { containsUnsafeHtmlOrScript } from '../../../../packages/workbench-protocols/src/workspace-report-stage-contract.mjs';
import {
  MODEL3D_MAX_TRIANGLES,
  MODEL3D_MAX_VERTICES,
  detectModel3dFormat,
  inspectModel3dFile,
  type Model3dFormat,
  type Model3dSummaryMeta,
} from '../materials/model3d-parser.ts';
import type { WorkbenchLocale } from '../settings.ts';
import type { SurfaceEnv } from './types.ts';

type Model3dRuntimeModule = typeof import('../../canvas/materials/model3d-runtime.ts');
type Model3dViewerHandle = import('../../canvas/materials/model3d-runtime.ts').Model3dViewerHandle;

let cachedRuntimePromise: Promise<Model3dRuntimeModule> | null = null;
const WORKBENCH_3D_CHUNK_SPECIFIER = './workbench-3d.mjs';

function loadModel3dRuntime(): Promise<Model3dRuntimeModule> {
  if (!cachedRuntimePromise) {
    cachedRuntimePromise = (import.meta.env?.DEV
      ? import('../../canvas/materials/model3d-runtime.ts')
      : import(/* @vite-ignore */ new URL(WORKBENCH_3D_CHUNK_SPECIFIER, import.meta.url).href)) as Promise<Model3dRuntimeModule>;
  }
  return cachedRuntimePromise;
}

export const VIEWPORT3D_ALLOWED_EXTENSIONS = ['.glb', '.gltf', '.obj', '.stl'] as const;
export type Viewport3dExtension = (typeof VIEWPORT3D_ALLOWED_EXTENSIONS)[number];

export interface ValidatedConfinedMediaPath {
  ok: true;
  normalizedPath: string;
  segments: string[];
  extension: string;
}

export interface InvalidConfinedMediaPath {
  ok: false;
  error: string;
}

export function validateConfinedWorkspaceMediaPath(
  rawPath: unknown,
  allowedExtensions: readonly string[],
): ValidatedConfinedMediaPath | InvalidConfinedMediaPath {
  if (typeof rawPath !== 'string') {
    return { ok: false, error: 'Asset path must be a workspace-relative string' };
  }
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > 512) {
    return { ok: false, error: 'Asset path must be 1..512 characters' };
  }
  if (trimmed.includes('\0') || trimmed.includes('\\') || trimmed.includes('?') || trimmed.includes('#')) {
    return { ok: false, error: 'Asset path must not contain backslashes, query strings, fragments, or null bytes' };
  }
  if (trimmed.startsWith('/') || /^[A-Za-z]:/.test(trimmed)) {
    return { ok: false, error: 'Asset path must be workspace-relative (absolute paths are forbidden)' };
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return { ok: false, error: 'External URL schemes are forbidden in offline workspace media blocks' };
  }
  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      return { ok: false, error: 'Path traversal segments ("." or "..") are forbidden' };
    }
  }
  if (segments[0] === '.git') {
    return { ok: false, error: 'Reading .git metadata is forbidden' };
  }
  if (segments[0] === '.phytory' && /^human[-_]/i.test(segments[1] ?? '')) {
    return { ok: false, error: 'Reading protected .phytory/human-* ledgers is forbidden' };
  }
  const last = segments[segments.length - 1] ?? '';
  const dotIndex = last.lastIndexOf('.');
  const ext = dotIndex >= 0 ? last.slice(dotIndex).toLowerCase() : '';
  if (!ext || !allowedExtensions.includes(ext)) {
    return {
      ok: false,
      error: `Unsupported asset extension "${ext || '(none)'}"; allowed: ${allowedExtensions.join(', ')}`,
    };
  }
  return {
    ok: true,
    normalizedPath: segments.join('/'),
    segments,
    extension: ext,
  };
}

export function buildConfinedWorkspaceAssetUrl(
  workspaceId: string,
  segmentsOrPath: readonly string[] | string,
): string {
  const segments = typeof segmentsOrPath === 'string'
    ? segmentsOrPath.split('/').filter(Boolean)
    : segmentsOrPath;
  const encodedWorkspace = encodeURIComponent(workspaceId.trim());
  const encodedPath = segments.map((seg) => encodeURIComponent(seg)).join('/');
  return `/workspace-assets/${encodedWorkspace}/${encodedPath}`;
}

export interface WebglViewportBudget {
  readonly maxActive: number;
  acquire: (id: string, onEvict: () => void) => boolean;
  release: (id: string) => void;
  isActive: (id: string) => boolean;
  activeIds: () => string[];
  subscribe: (listener: () => void) => () => void;
}

export function createWebglViewportBudget(maxActive = 1): WebglViewportBudget {
  const cap = Math.max(1, Math.floor(maxActive));
  const active = new Map<string, () => void>();
  const listeners = new Set<() => void>();
  let cachedIds: string[] = [];

  const syncSnapshotAndNotify = () => {
    cachedIds = Array.from(active.keys());
    for (const fn of Array.from(listeners)) {
      try {
        fn();
      } catch {
        // Ignore subscriber error so budget invariants stay intact.
      }
    }
  };

  return {
    maxActive: cap,
    acquire(id: string, onEvict: () => void): boolean {
      if (!id) return false;
      if (active.has(id)) {
        active.delete(id);
        active.set(id, onEvict);
        syncSnapshotAndNotify();
        return true;
      }
      while (active.size >= cap) {
        const oldestKey = active.keys().next().value;
        if (oldestKey === undefined) break;
        const evictFn = active.get(oldestKey);
        active.delete(oldestKey);
        try {
          evictFn?.();
        } catch {
          // Ignore eviction callback failure.
        }
      }
      active.set(id, onEvict);
      syncSnapshotAndNotify();
      return true;
    },
    release(id: string): void {
      if (active.delete(id)) {
        syncSnapshotAndNotify();
      }
    },
    isActive(id: string): boolean {
      return active.has(id);
    },
    activeIds(): string[] {
      return cachedIds;
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const defaultWebglViewportBudget = createWebglViewportBudget(1);

const viewport3dOptionsSchema = z.object({
  format: z.enum(['glb', 'gltf', 'obj', 'stl']).optional(),
  caption: z.string().max(240).optional(),
  cameraPreset: z.enum(['iso', 'front', 'top', 'side']).optional(),
  autoActivate: z.boolean().optional(),
}).strict();

export const viewport3dPropsSchema = z.object({
  assetPath: z.string().min(1).max(512),
  title: z.string().max(160).optional(),
  options: viewport3dOptionsSchema.optional(),
}).superRefine((val, ctx) => {
  const pathCheck = validateConfinedWorkspaceMediaPath(val.assetPath, VIEWPORT3D_ALLOWED_EXTENSIONS);
  if (!pathCheck.ok) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: pathCheck.error });
    return;
  }
  if (val.options?.format && `.${val.options.format}` !== pathCheck.extension) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Viewport3D format "${val.options.format}" does not match extension "${pathCheck.extension}"`,
    });
  }
  if (containsUnsafeHtmlOrScript(val)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Viewport3D contains disallowed HTML or script' });
  }
});

export type Viewport3dProps = z.infer<typeof viewport3dPropsSchema>;

function formatMimeFor3dFormat(format: Model3dFormat): string {
  switch (format) {
    case 'glb':
      return 'model/gltf-binary';
    case 'gltf':
      return 'model/gltf+json';
    case 'stl':
      return 'model/stl';
    default:
      return 'text/plain';
  }
}

export function GenViewport3DWidget({
  props,
  env,
  locale,
  budget = defaultWebglViewportBudget,
}: {
  props: Viewport3dProps;
  env: SurfaceEnv;
  locale: WorkbenchLocale;
  budget?: WebglViewportBudget;
}) {
  const reactId = useId();
  const slotId = `viewport3d-${reactId}`;
  const pathCheck = validateConfinedWorkspaceMediaPath(props.assetPath, VIEWPORT3D_ALLOWED_EXTENSIONS);
  const workspaceId = typeof env.workspaceId === 'string' && env.workspaceId.trim()
    ? env.workspaceId.trim()
    : null;

  const handleRef = useRef<Model3dViewerHandle | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [meta, setMeta] = useState<Model3dSummaryMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [warningMessage, setWarningMessage] = useState<string | null>(null);

  const activeIds = useSyncExternalStore(
    budget.subscribe,
    budget.activeIds,
    budget.activeIds,
  );
  const isSlotActive = activeIds.includes(slotId);

  const disposeViewer = useCallback(() => {
    handleRef.current?.dispose();
    handleRef.current = null;
    setLoading(false);
  }, []);

  const activateSlot = useCallback(() => {
    setErrorMessage(null);
    budget.acquire(slotId, () => {
      disposeViewer();
    });
  }, [budget, disposeViewer, slotId]);

  const releaseSlot = useCallback(() => {
    disposeViewer();
    budget.release(slotId);
  }, [budget, disposeViewer, slotId]);

  const isCompactContainer = env.containerSurface === 'canvas-card' || env.containerSurface === 'chat';

  useEffect(() => {
    if (
      props.options?.autoActivate
      && !isCompactContainer
      && !env.isStreaming
      && workspaceId
      && pathCheck.ok
      && budget.activeIds().length === 0
    ) {
      activateSlot();
    }
  }, [activateSlot, budget, env.isStreaming, isCompactContainer, pathCheck.ok, props.options?.autoActivate, workspaceId]);

  useEffect(() => {
    return () => {
      disposeViewer();
      budget.release(slotId);
    };
  }, [budget, disposeViewer, slotId]);

  const detectedFormat: Model3dFormat | null = pathCheck.ok
    ? (props.options?.format ?? detectModel3dFormat(pathCheck.normalizedPath) ?? 'glb')
    : null;
  const assetUrl = workspaceId && pathCheck.ok
    ? buildConfinedWorkspaceAssetUrl(workspaceId, pathCheck.segments)
    : null;
  const filename = pathCheck.ok
    ? (pathCheck.segments[pathCheck.segments.length - 1] ?? pathCheck.normalizedPath)
    : props.assetPath;
  const normalizedAssetPath = pathCheck.ok ? pathCheck.normalizedPath : null;
  const displayTitle = props.title?.trim() || filename;
  const cameraPreset = props.options?.cameraPreset ?? 'iso';

  useEffect(() => {
    const stageEl = stageRef.current;
    if (!isSlotActive || !stageEl || !assetUrl || !workspaceId || !normalizedAssetPath || !detectedFormat) {
      disposeViewer();
      return;
    }

    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    setErrorMessage(null);
    setWarningMessage(null);

    const run = async () => {
      let response = await fetch(assetUrl, {
        method: 'GET',
        credentials: 'same-origin',
        signal: controller.signal,
      });

      // Sibling-safe fallback for .obj / .stl when /workspace-assets MIME allowlist returns 415;
      // never bypass 400/403/404 confinement rejections.
      if (response.status === 415) {
        const bytesUrl = `/thoughtdag/api/materials/workspace-bytes?workspaceId=${encodeURIComponent(workspaceId)}&path=${encodeURIComponent(normalizedAssetPath)}`;
        response = await fetch(bytesUrl, {
          method: 'GET',
          credentials: 'same-origin',
          signal: controller.signal,
        });
      }

      if (!response.ok) {
        const errBody = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(
          errBody?.error
            || (locale === 'en'
              ? `Workspace 3D asset unavailable (HTTP ${response.status})`
              : `工作区 3D 资产读取失败（HTTP ${response.status}）`),
        );
      }

      const buf = await response.arrayBuffer();
      if (cancelled) return;
      const file = new File([buf], filename, { type: formatMimeFor3dFormat(detectedFormat) });
      const inspected = await inspectModel3dFile(file);
      if (cancelled) return;
      setMeta(inspected);
      if (inspected.parseError || inspected.oversized) {
        throw new Error(inspected.parseError ?? (locale === 'en' ? '3D model exceeds preview limits.' : '3D 模型超出离线预览上限。'));
      }
      if (
        inspected.category === 'mesh'
        && ((inspected.faceCount ?? 0) > MODEL3D_MAX_TRIANGLES || (inspected.vertexCount ?? 0) > MODEL3D_MAX_VERTICES)
      ) {
        throw new Error(inspected.warning ?? (locale === 'en' ? 'Mesh complexity exceeds safe budget.' : '网格面数超出安全渲染预算。'));
      }
      if (inspected.warning) {
        setWarningMessage(inspected.warning);
      }

      const runtime = await loadModel3dRuntime();
      if (cancelled) return;
      const viewMode = env.containerSurface === 'fullscreen' ? 'fullscreen' : 'expanded';
      const handle = await runtime.mountModel3dViewer(stageEl, {
        file,
        name: displayTitle,
        format: detectedFormat,
        viewMode,
        meta: inspected,
        onWarning: (msg) => { if (!cancelled) setWarningMessage(msg); },
        onError: (msg) => { if (!cancelled) setErrorMessage(msg); },
        onFallback: (msg) => { if (!cancelled) setWarningMessage(msg); },
      });
      if (cancelled) {
        handle.dispose();
        return;
      }
      handleRef.current = handle;
      setLoading(false);
    };

    void run().catch((err) => {
      if (cancelled || (err instanceof DOMException && err.name === 'AbortError')) return;
      setLoading(false);
      setErrorMessage(err instanceof Error ? err.message : String(err));
    });

    return () => {
      cancelled = true;
      controller.abort();
      disposeViewer();
    };
  }, [
    assetUrl,
    detectedFormat,
    displayTitle,
    disposeViewer,
    env.containerSurface,
    filename,
    isSlotActive,
    locale,
    normalizedAssetPath,
    workspaceId,
  ]);

  if (!pathCheck.ok) {
    return (
      <div
        className="wb-gen-data-fallback wb-gen-data-fallback--error"
        role="status"
        data-gen-block="Viewport3D"
        data-viewport3d-status="error"
      >
        <strong>Viewport3D</strong>
        <span>{pathCheck.error}</span>
      </div>
    );
  }

  if (!workspaceId || !assetUrl) {
    return (
      <div
        className="wb-gen-data-fallback"
        role="status"
        data-gen-block="Viewport3D"
        data-viewport3d-status="unbound"
      >
        <strong>{displayTitle}</strong>
        <span>
          {locale === 'en'
            ? `Bind a workspace to preview confined 3D asset (${pathCheck.normalizedPath}).`
            : `请绑定工作区以加载受限 3D 资产（${pathCheck.normalizedPath}）。`}
        </span>
      </div>
    );
  }

  return (
    <figure
      className="wb-gen-viewport3d nodrag nopan"
      data-gen-block="Viewport3D"
      data-viewport3d-state={isSlotActive ? 'active' : 'poster'}
      data-viewport3d-format={detectedFormat ?? 'glb'}
      data-viewport3d-camera={cameraPreset}
      data-viewport3d-asset-url={assetUrl}
    >
      <div className="wb-gen-viewport3d-head">
        <div className="wb-gen-viewport3d-title-group">
          <strong className="wb-gen-viewport3d-title">{displayTitle}</strong>
          <span className="wb-gen-badge">{(detectedFormat ?? '3d').toUpperCase()}</span>
          <span className="wb-gen-badge">{cameraPreset.toUpperCase()}</span>
        </div>
        <div className="wb-gen-viewport3d-actions">
          {isSlotActive ? (
            <>
              <button
                type="button"
                className="wb-gen-mini-btn"
                data-viewport3d-reset=""
                disabled={loading}
                onClick={(event) => {
                  event.stopPropagation();
                  handleRef.current?.resetView();
                }}
              >
                {locale === 'en' ? 'Reset View' : '重置视角'}
              </button>
              <button
                type="button"
                className="wb-gen-mini-btn"
                data-viewport3d-release=""
                onClick={(event) => {
                  event.stopPropagation();
                  releaseSlot();
                }}
              >
                {locale === 'en' ? 'Park 3D' : '释放 3D 视口'}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="wb-gen-action-btn wb-gen-action-btn--primary"
              data-viewport3d-activate=""
              disabled={env.isStreaming}
              onClick={(event) => {
                event.stopPropagation();
                activateSlot();
              }}
            >
              {locale === 'en' ? 'Activate 3D Viewport' : '激活 3D 视口'}
            </button>
          )}
        </div>
      </div>

      {meta && !meta.parseError ? (
        <div className="wb-gen-viewport3d-meta" data-viewport3d-meta="">
          {typeof meta.meshCount === 'number' ? <span>{locale === 'en' ? `Meshes ${meta.meshCount}` : `网格 ${meta.meshCount}`}</span> : null}
          {typeof meta.vertexCount === 'number' ? <span>{locale === 'en' ? `Vertices ${meta.vertexCount}` : `顶点 ${meta.vertexCount}`}</span> : null}
          {typeof meta.faceCount === 'number' ? <span>{locale === 'en' ? `Faces ${meta.faceCount}` : `三角面 ${meta.faceCount}`}</span> : null}
        </div>
      ) : null}

      {errorMessage ? (
        <p role="status" className="wb-gen-viewport3d-notice wb-gen-viewport3d-notice--error" data-viewport3d-status="error">
          {errorMessage}
        </p>
      ) : null}

      {!errorMessage && warningMessage ? (
        <p role="status" className="wb-gen-viewport3d-notice">
          {warningMessage}
        </p>
      ) : null}

      {isSlotActive ? (
        <div
          ref={stageRef}
          className="wb-gen-viewport3d-stage nowheel"
          data-viewport3d-stage=""
          aria-label={locale === 'en' ? `${displayTitle} 3D interactive viewport` : `${displayTitle} 3D 交互视口`}
        >
          {loading ? (
            <span className="wb-gen-viewport3d-loading">
              {locale === 'en' ? 'Loading offline 3D mesh…' : '正在加载离线 3D 网格…'}
            </span>
          ) : null}
        </div>
      ) : (
        <div className="wb-gen-viewport3d-poster" data-viewport3d-poster="">
          <code className="wb-gen-viewport3d-path">{pathCheck.normalizedPath}</code>
          <span className="wb-gen-viewport3d-budget-hint">
            {locale === 'en'
              ? 'Single-WebGL budget guard active — click Activate to mount interactive 3D mesh.'
              : '单实例 WebGL 预算保护中 · 点击「激活 3D 视口」按需挂载离线三维网格'}
          </span>
        </div>
      )}

      {props.options?.caption ? (
        <figcaption className="wb-gen-viewport3d-caption">{props.options.caption}</figcaption>
      ) : null}
    </figure>
  );
}
