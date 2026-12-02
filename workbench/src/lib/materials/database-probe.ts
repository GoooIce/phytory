import { defaultMaterialsHost } from '../host-bridge.ts';
import type { MaterialsHost } from './host.ts';
import type { DatabaseEngine, DatabaseFormat, DatabaseSummaryMeta, MaterialViewMode } from './types.ts';

export function buildDatabaseProbeKey(params: {
  workspaceId: string;
  entryId?: string | null;
  path: string;
  retryNonce: number;
}): string {
  return `${params.workspaceId}|${params.entryId ?? ''}|${params.path}|${params.retryNonce}`;
}

export function shouldStartDatabaseProbe(params: {
  viewMode: MaterialViewMode;
  paused?: boolean;
  workspaceId?: string;
  resolvedPath?: string;
  retryNonce: number;
  cachedMeta?: DatabaseSummaryMeta;
  lastProbeKey: string | null;
  entryId?: string | null;
}): { start: false; probeKey: null } | { start: true; probeKey: string } {
  if (params.viewMode === 'compact' || params.paused || !params.workspaceId || !params.resolvedPath) {
    return { start: false, probeKey: null };
  }
  if (
    params.retryNonce === 0
    && params.cachedMeta?.probedPath === params.resolvedPath
    && !params.cachedMeta.probeError
  ) {
    return { start: false, probeKey: null };
  }
  const probeKey = buildDatabaseProbeKey({
    workspaceId: params.workspaceId,
    entryId: params.entryId,
    path: params.resolvedPath,
    retryNonce: params.retryNonce,
  });
  if (params.lastProbeKey === probeKey) {
    return { start: false, probeKey: null };
  }
  return { start: true, probeKey };
}

export function nextLastProbeKeyOnCleanup(params: {
  lastProbeKey: string | null;
  probeKey: string;
  settled: boolean;
}): string | null {
  if (!params.settled && params.lastProbeKey === params.probeKey) {
    return null;
  }
  return params.lastProbeKey;
}

function normalizeProbeHttpError(status: number, serverError?: string): string {
  if (status === 404) {
    return '工作区中未找到该数据库文件，请核对工作区相对路径或使用“取回原文件”。';
  }
  if (status === 403) {
    return '数据库路径不在当前工作区允许范围内，已拒绝只读探测。';
  }
  if (status === 400) {
    return serverError ? `数据库路径或参数无效：${serverError}` : '数据库路径或参数无效。';
  }
  if (status === 422) {
    return serverError || '数据库文件损坏、加密或无法只读解析，请取回原文件检查。';
  }
  if (status === 503) {
    return '本地数据库探测运行时暂不可用，请稍后重试或由 dsh 工具查询。';
  }
  return serverError || `数据库只读探测失败（HTTP ${status}）。`;
}

export async function probeLocalDatabase(options: {
  workspaceId: string;
  path: string;
  format: DatabaseFormat;
  engine: DatabaseEngine;
  signal?: AbortSignal;
  host?: MaterialsHost;
}): Promise<DatabaseSummaryMeta> {
  const workspaceId = options.workspaceId.trim();
  const path = options.path.trim();
  if (!workspaceId || !path) {
    return {
      format: options.format,
      engine: options.engine,
      tables: [],
      probedPath: path,
      probeError: '缺少工作区或数据库相对路径，无法执行只读探测。',
    };
  }

  try {
    const host = options.host ?? defaultMaterialsHost;
    const result = await host.probeDatabase(workspaceId, path, { signal: options.signal });

    if (!result.ok) {
      return {
        format: options.format,
        engine: options.engine,
        tables: [],
        probedPath: path,
        probeError: normalizeProbeHttpError(result.status, result.error),
      };
    }

    return {
      format: options.format,
      engine: result.engine,
      tables: result.tables,
      truncated: result.truncated,
      warnings: result.warnings,
      probedPath: path,
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    return {
      format: options.format,
      engine: options.engine,
      tables: [],
      probedPath: path,
      probeError: error instanceof Error && error.message
        ? `数据库只读探测失败：${error.message}`
        : '数据库只读探测请求失败。',
    };
  }
}
