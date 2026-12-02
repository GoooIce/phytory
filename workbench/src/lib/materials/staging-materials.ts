import {
  STAGING_MATERIAL_HOST_KINDS,
  WORKBENCH_STATE_PATHS,
} from '../../../../packages/workbench-protocols/src/workbench-state-contract.mjs';

export const STAGING_MATERIALS_API = WORKBENCH_STATE_PATHS.stagingMaterials;

export type HostStagingMaterialKind = typeof STAGING_MATERIAL_HOST_KINDS[keyof typeof STAGING_MATERIAL_HOST_KINDS];

export interface StagingMaterialInput {
  id: string;
  projectId: string;
  sourceNodeId?: string;
  kind: 'text' | 'image' | HostStagingMaterialKind;
  content?: string;
  pngDataUrl?: string;
  pngBase64?: string;
  filename?: string;
  provenance?: Record<string, unknown>;
  createdAt?: string;
}

export interface StagingMaterialRecord {
  id: string;
  projectId: string;
  sourceNodeId: string;
  kind: 'text' | 'image';
  content?: string;
  pngDataUrl?: string;
  filename?: string;
  provenance: Record<string, unknown>;
  createdAt: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function toHostKind(kind: StagingMaterialInput['kind']): HostStagingMaterialKind {
  return kind === 'image' || kind === 'png' ? 'png' : 'markdown';
}

function toClientKind(kind: unknown): 'text' | 'image' | null {
  if (kind === 'image' || kind === 'png') return 'image';
  if (kind === 'text' || kind === 'markdown' || kind === 'md') return 'text';
  return null;
}

function toPngDataUrl(pngDataUrl: unknown, pngBase64: unknown): string | undefined {
  if (typeof pngDataUrl === 'string' && pngDataUrl) return pngDataUrl;
  if (typeof pngBase64 === 'string' && pngBase64) return `data:image/png;base64,${pngBase64}`;
  return undefined;
}

function normalizeHostItem(rawItem: unknown, extra?: { content?: unknown; pngBase64?: unknown }): StagingMaterialRecord | null {
  const row = asRecord(rawItem);
  if (!row) return null;
  const id = typeof row.id === 'string' && row.id.trim() ? row.id.trim() : null;
  const metadata = asRecord(row.metadata) ?? {};
  const projectIdRaw = typeof row.projectId === 'string' && row.projectId.trim()
    ? row.projectId
    : typeof metadata.projectId === 'string'
      ? metadata.projectId
      : '';
  const projectId = projectIdRaw.trim();
  const kind = toClientKind(row.kind);
  if (!id || !projectId || !kind) return null;
  const sourceNodeId = typeof row.sourceNodeId === 'string'
    ? row.sourceNodeId
    : typeof metadata.sourceNodeId === 'string'
      ? metadata.sourceNodeId
      : '';
  const content = typeof extra?.content === 'string'
    ? extra.content
    : typeof row.content === 'string'
      ? row.content
      : undefined;
  const pngDataUrl = toPngDataUrl(row.pngDataUrl, extra?.pngBase64 ?? row.pngBase64);
  return {
    id,
    projectId,
    sourceNodeId,
    kind,
    ...(content !== undefined ? { content } : {}),
    ...(pngDataUrl !== undefined ? { pngDataUrl } : {}),
    ...(typeof row.filename === 'string' && row.filename.trim() ? { filename: row.filename.trim() } : {}),
    provenance: asRecord(row.provenance) ?? {},
    createdAt: typeof row.createdAt === 'string' && row.createdAt ? row.createdAt : new Date().toISOString(),
  };
}

function normalizeResponseRecord(payload: unknown): StagingMaterialRecord | null {
  const row = asRecord(payload);
  if (!row) return null;
  if ('item' in row) {
    return normalizeHostItem(row.item, { content: row.content, pngBase64: row.pngBase64 });
  }
  return normalizeHostItem(row);
}

export async function saveStagingMaterial(input: StagingMaterialInput): Promise<StagingMaterialRecord> {
  const id = input.id.trim();
  const projectId = input.projectId.trim();
  if (!id || !projectId) {
    throw new Error('暂存资料摘录缺少 id 或 projectId');
  }
  const hostKind = toHostKind(input.kind);
  const clientKind: 'text' | 'image' = hostKind === 'png' ? 'image' : 'text';
  const sourceNodeId = input.sourceNodeId ?? '';
  const body: Record<string, unknown> = {
    id,
    kind: hostKind,
    ...(hostKind === 'png'
      ? (input.pngDataUrl ? { pngDataUrl: input.pngDataUrl } : { pngBase64: input.pngBase64 ?? '' })
      : { content: input.content ?? '' }),
    ...(input.filename ? { filename: input.filename } : {}),
    provenance: input.provenance ?? {},
    metadata: {
      projectId,
      ...(sourceNodeId ? { sourceNodeId } : {}),
    },
  };
  const response = await fetch(STAGING_MATERIALS_API, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`保存暂存资料摘录失败（HTTP ${response.status}）`);
  }
  const decoded = normalizeResponseRecord(await response.json().catch(() => null));
  if (decoded) {
    return {
      ...decoded,
      ...(decoded.content === undefined && input.content !== undefined ? { content: input.content } : {}),
      ...(decoded.pngDataUrl === undefined && input.pngDataUrl !== undefined ? { pngDataUrl: input.pngDataUrl } : {}),
    };
  }
  return {
    id,
    projectId,
    sourceNodeId,
    kind: clientKind,
    ...(input.content !== undefined ? { content: input.content } : {}),
    ...(input.pngDataUrl !== undefined ? { pngDataUrl: input.pngDataUrl } : {}),
    ...(input.filename ? { filename: input.filename } : {}),
    provenance: input.provenance ?? {},
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
}

export async function listStagingMaterials(projectId?: string): Promise<StagingMaterialRecord[]> {
  if (typeof fetch !== 'function') return [];
  const response = await fetch(STAGING_MATERIALS_API, {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
  });
  if (response.status === 404) return [];
  if (!response.ok) {
    throw new Error(`读取暂存资料摘录列表失败（HTTP ${response.status}）`);
  }
  const payload = await response.json().catch(() => null) as unknown;
  const rawItems = Array.isArray(payload)
    ? payload
    : asRecord(payload) && Array.isArray((payload as Record<string, unknown>).items)
      ? (payload as Record<string, unknown>).items as unknown[]
      : [];
  const items = rawItems
    .map((entry) => normalizeHostItem(entry))
    .filter((item): item is StagingMaterialRecord => item !== null);
  return projectId ? items.filter((item) => item.projectId === projectId) : items;
}

export async function readStagingMaterial(id: string): Promise<StagingMaterialRecord | null> {
  if (!id.trim() || typeof fetch !== 'function') return null;
  const response = await fetch(`${STAGING_MATERIALS_API}/${encodeURIComponent(id.trim())}`, {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`读取暂存资料摘录失败（HTTP ${response.status}）`);
  }
  return normalizeResponseRecord(await response.json().catch(() => null));
}

export async function deleteStagingMaterial(id: string): Promise<boolean> {
  if (!id.trim() || typeof fetch !== 'function') return false;
  const response = await fetch(`${STAGING_MATERIALS_API}/${encodeURIComponent(id.trim())}`, {
    method: 'DELETE',
    credentials: 'same-origin',
  });
  if (response.status === 404) return false;
  if (!response.ok) {
    throw new Error(`删除暂存资料摘录失败（HTTP ${response.status}）`);
  }
  return true;
}
