import { z } from 'zod';
import { isAbsenceCause, type AbsenceCause } from '../evidence/absence.ts';
import { canonicalJson } from '../evidence/audit.ts';
import {
  researchPreviewVersion,
  type CreateSurfacePayload,
  type ProcessableMessage,
  type ResearchPreviewData,
  type ResearchScope,
  type SurfaceComponentApi,
  type SurfaceComponentNode,
  type UpdateDataModelPayload,
} from './types.ts';

// ---------------------------------------------------------------------------
// Internal Research Scope Schema & Factory
// ---------------------------------------------------------------------------

const scopeText = z.string().refine(value => value.trim().length > 0);
const optionalScopeText = scopeText.nullable();
const scopeCount = z.number().int().safe().nonnegative().nullable();

export const researchScopeSchema = z.object({
  target: z.object({ type: optionalScopeText, id: optionalScopeText, label: optionalScopeText }).strict(),
  task: z.object({ taskId: scopeText, requestId: scopeText, attemptId: scopeText }).strict().nullable(),
  condition: optionalScopeText,
  datasetVersion: optionalScopeText,
  material: optionalScopeText,
  analysisId: optionalScopeText,
  revision: optionalScopeText,
  confirmed: z.boolean().nullable(),
  filters: z.array(scopeText),
  coverage: optionalScopeText,
  thresholdP: z.number().gt(0).lte(1).nullable(),
  counts: z.object({
    unit: optionalScopeText,
    loaded: scopeCount,
    total: scopeCount,
    effectiveN: z.number().int().safe().positive().nullable(),
  }).strict(),
  absences: z.array(z.object({ cause: z.custom<AbsenceCause>(isAbsenceCause), subject: scopeText }).strict()),
}).strict().refine(({ counts: { loaded, total } }) => loaded === null || total === null || loaded <= total, {
  path: ['counts', 'loaded'],
  message: '已加载数超过记录总数',
});

export function createResearchScope(fields: Partial<ResearchScope> = {}): ResearchScope {
  return {
    target: { type: null, id: null, label: null },
    task: null,
    condition: null,
    datasetVersion: null,
    material: null,
    analysisId: null,
    revision: null,
    confirmed: null,
    filters: [],
    coverage: null,
    thresholdP: null,
    counts: { unit: null, loaded: null, total: null, effectiveN: null },
    absences: [],
    ...fields,
  };
}

// ---------------------------------------------------------------------------
// Validated Surface Data Model, Catalog, & Processor
// ---------------------------------------------------------------------------

function parsePointer(path: string): string[] {
  if (path === '' || path === '/') return [];
  if (!path.startsWith('/')) throw new Error(`无效的数据路径：${path}`);
  return path.slice(1).split('/').map((segment) => segment.replace(/~1/g, '/').replace(/~0/g, '~'));
}

/** JSON Pointer style reactive store scoped to a single validated surface. */
export class SurfaceDataModel {
  private root: Record<string, unknown> = {};
  private versionCounter = 0;
  private listeners = new Set<() => void>();

  get version(): number {
    return this.versionCounter;
  }

  get<T = unknown>(path: string): T | undefined {
    const tokens = parsePointer(path);
    if (tokens.length === 0) return this.root as T;
    let cursor: unknown = this.root;
    for (const token of tokens) {
      if (cursor === null || typeof cursor !== 'object') return undefined;
      cursor = (cursor as Record<string, unknown>)[token];
    }
    return cursor as T | undefined;
  }

  set(path: string, value: unknown): void {
    const tokens = parsePointer(path);
    if (tokens.length === 0) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('根数据模型必须为对象');
      }
      this.root = { ...(value as Record<string, unknown>) };
    } else {
      const nextRoot: Record<string, unknown> = { ...this.root };
      let cursor = nextRoot;
      for (let index = 0; index < tokens.length - 1; index += 1) {
        const key = tokens[index];
        const existing = cursor[key];
        const cloned = existing !== null && typeof existing === 'object' && !Array.isArray(existing)
          ? { ...(existing as Record<string, unknown>) }
          : {};
        cursor[key] = cloned;
        cursor = cloned;
      }
      cursor[tokens[tokens.length - 1]] = value;
      this.root = nextRoot;
    }
    this.versionCounter += 1;
    for (const listener of this.listeners) listener();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  clear(): void {
    this.listeners.clear();
  }
}

export class SurfaceCatalog<T extends SurfaceComponentApi = SurfaceComponentApi> {
  readonly id: string;
  readonly version: string;
  private readonly byName: Map<string, T>;

  constructor(id: string, version: string, components: readonly T[]) {
    this.id = id;
    this.version = version;
    this.byName = new Map();
    for (const component of components) {
      this.byName.set(component.name, component);
    }
  }

  get(name: string): T | undefined {
    return this.byName.get(name);
  }
}

export interface SurfaceModel<T extends SurfaceComponentApi = SurfaceComponentApi> {
  readonly id: string;
  readonly catalog: SurfaceCatalog<T>;
  readonly components: ReadonlyMap<string, SurfaceComponentNode>;
  readonly dataModel: SurfaceDataModel;
}

export class SurfaceProcessor<T extends SurfaceComponentApi = SurfaceComponentApi> {
  private readonly catalogs = new Map<string, SurfaceCatalog<T>>();
  private readonly surfaces = new Map<string, SurfaceModel<T>>();
  private disposed = false;

  constructor(catalogs: readonly SurfaceCatalog<T>[]) {
    for (const catalog of catalogs) {
      this.catalogs.set(catalog.id, catalog);
    }
  }

  processMessages(input: ProcessableMessage | readonly ProcessableMessage[]): void {
    if (this.disposed) throw new Error('研究视图处理器已释放');
    const messages = Array.isArray(input) ? input : [input];
    for (const message of messages) {
      this.processOne(message);
    }
  }

  private processOne(message: ProcessableMessage): void {
    if (message.version !== researchPreviewVersion) {
      throw new Error(`不支持的研究视图协议版本：${message.version}`);
    }
    const keys = Object.keys(message).filter((key) => key !== 'version');
    if (keys.length !== 1) {
      throw new Error('研究视图消息必须且只能包含一种操作');
    }
    const [kind] = keys;
    if (kind === 'createSurface') {
      this.handleCreate((message as { createSurface: CreateSurfacePayload }).createSurface);
      return;
    }
    if (kind === 'updateDataModel') {
      this.handleUpdate((message as { updateDataModel: UpdateDataModelPayload }).updateDataModel);
      return;
    }
    throw new Error(`不允许的研究视图操作：${kind}`);
  }

  private handleCreate(payload: CreateSurfacePayload): void {
    const catalog = this.catalogs.get(payload.catalogId);
    if (!catalog) throw new Error(`未注册的研究视图目录：${payload.catalogId}`);
    if (!payload.surfaceId || typeof payload.surfaceId !== 'string') {
      throw new Error('研究视图缺少有效的 surfaceId');
    }
    const components = new Map<string, SurfaceComponentNode>();
    for (const raw of payload.components) {
      const { id, component, ...properties } = raw;
      if (!id || typeof id !== 'string') throw new Error('视图组件缺少 id');
      const spec = catalog.get(component);
      if (!spec) throw new Error(`未注册的研究视图组件：${component}`);
      const parsedProps = spec.schema.parse(properties) as Record<string, unknown>;
      components.set(id, { id, component, properties: parsedProps });
    }
    if (!components.has('root')) throw new Error('研究视图缺少 root 组件');
    this.surfaces.set(payload.surfaceId, {
      id: payload.surfaceId,
      catalog,
      components,
      dataModel: new SurfaceDataModel(),
    });
  }

  private handleUpdate(payload: UpdateDataModelPayload): void {
    const surface = this.surfaces.get(payload.surfaceId);
    if (!surface) throw new Error(`研究视图不存在：${payload.surfaceId}`);
    surface.dataModel.set(payload.path, payload.value);
  }

  getSurface(surfaceId: string): SurfaceModel<T> | undefined {
    return this.surfaces.get(surfaceId);
  }

  dispose(): void {
    this.disposed = true;
    for (const surface of this.surfaces.values()) {
      surface.dataModel.clear();
    }
    this.surfaces.clear();
  }
}

const recorded = z.string().refine(value => value.trim().length > 0);
const locatorIds = z.array(recorded).optional();
const entrySchema = z.object({ id: recorded, label: recorded, notes: z.array(z.string()), locatorIds }).strict();
const previewSchema = z.object({
  kind: z.enum(['investigation']),
  scope: researchScopeSchema,
  status: recorded,
  steps: z.array(entrySchema),
  sources: z.array(entrySchema),
  questions: z.array(z.object({ prompt: recorded, reason: recorded, sourceId: recorded, locatorIds }).strict()).max(3),
  figures: z.array(z.object({ sourceId: recorded, label: recorded, issue: recorded.optional() }).strict()).optional(),
}).strict();

/** The selected record owns its data model. Publication is atomic across the catalog. */
export function researchPreviewKey(owner: string, { kind, scope }: ResearchPreviewData): string {
  return JSON.stringify([
    owner,
    kind,
    scope.task?.taskId,
    scope.task?.requestId,
    scope.task?.attemptId,
    scope.target.type,
    scope.target.id,
    scope.condition,
    scope.datasetVersion,
  ]);
}

type NativeSelection = { owner: string; data: ResearchPreviewData };
const sourceSnapshot = (data: ResearchPreviewData) => canonicalJson(data.sources);
const locatorPlacements = (data: ResearchPreviewData) => canonicalJson([
  data.steps.filter(step => step.locatorIds?.length),
  data.questions.filter(question => question.locatorIds?.length),
]);

export function createResearchPreviewSurface<T extends SurfaceComponentApi>(
  catalog: SurfaceCatalog<T>,
  definition: CreateSurfacePayload,
  selectedNativeRecord: () => NativeSelection,
) {
  const processor = new SurfaceProcessor<T>([catalog]);
  const initial = selectedNativeRecord();
  const selected = researchPreviewKey(initial.owner, initial.data);
  const surfaceId = definition.surfaceId;
  try {
    processor.processMessages({ version: researchPreviewVersion, createSurface: definition });
    const surface = processor.getSurface(surfaceId);
    if (!surface) throw new Error('研究视图未创建');
    return {
      surface,
      publish(updateOwner: string, value: unknown) {
        const current = selectedNativeRecord();
        if (updateOwner !== current.owner || researchPreviewKey(current.owner, current.data) !== selected) {
          throw new Error('研究记录归属不匹配');
        }
        const data: ResearchPreviewData = previewSchema.parse(value);
        if (researchPreviewKey(updateOwner, data) !== selected) throw new Error('研究范围或数据版本不匹配');
        if (sourceSnapshot(data) !== sourceSnapshot(current.data)) throw new Error('来源与当前原生记录不匹配');
        if (locatorPlacements(data) !== locatorPlacements(current.data)) throw new Error('证据定位与当前原生记录不匹配');
        const sourceIds = new Set(data.sources.map(item => item.id));
        if ([...data.questions, ...(data.figures ?? [])].some(item => !sourceIds.has(item.sourceId))) {
          throw new Error('研究引用超出当前范围');
        }
        processor.processMessages({
          version: researchPreviewVersion,
          updateDataModel: { surfaceId, path: '/preview', value: data },
        });
      },
      dispose: () => processor.dispose(),
    };
  } catch (error) {
    processor.dispose();
    throw error;
  }
}
