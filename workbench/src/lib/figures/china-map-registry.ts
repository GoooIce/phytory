/**
 * Offline compliant China map boundary registry & Flint `Choropleth`/`Map`
 * adapter (ADR 0036 S3).
 *
 * Guarantees:
 * - Resolves local/bundled GeoJSON/TopoJSON boundaries with explicit map approval
 *   metadata (`mapApprovalNo`, `source`).
 * - Blocks unverified external remote `http(s)://` boundary URLs.
 * - Fails closed with an actionable diagnostic if a compliant map asset is missing.
 */
import {
  BUNDLED_CHINA_PROVINCES_GEOJSON,
  CHINA_PROVINCE_NAMES,
  CHINA_PROVINCE_SHORT_TO_FULL,
  type GeoJsonFeatureCollection,
} from './china-provinces-geo.ts';

export interface CompliantMapBoundaryAsset {
  id: string;
  region: string;
  mapApprovalNo: string;
  source: string;
  version: string;
  keyPath: string;
  geojson: GeoJsonFeatureCollection;
}

export type ChinaMapAdaptResult =
  | {
      ok: true;
      spec: Record<string, unknown>;
      attribution?: string;
      mapApprovalNo?: string;
    }
  | {
      ok: false;
      error: string;
    };

export const DEFAULT_CHINA_MAP_ASSET: CompliantMapBoundaryAsset = {
  id: 'china-provinces',
  region: 'china',
  mapApprovalNo: 'LOCAL-SCHEMATIC-CN-34（内置离线示意底图 · 正式出版请注册自然资源部审图号 GS 矢量底图）',
  source: '本地内置 34 省级离线边界（可经 ChinaMapRegistry 替换为官方 GS 审图号 GeoJSON）',
  version: '2024.1-offline-schematic',
  keyPath: 'properties.name',
  geojson: BUNDLED_CHINA_PROVINCES_GEOJSON,
};

export class ChinaMapRegistry {
  private readonly assets = new Map<string, CompliantMapBoundaryAsset>();

  constructor(initial: readonly CompliantMapBoundaryAsset[] = [DEFAULT_CHINA_MAP_ASSET]) {
    for (const asset of initial) {
      this.register(asset);
    }
  }

  register(asset: CompliantMapBoundaryAsset): void {
    if (!asset.mapApprovalNo.trim() || !asset.source.trim()) {
      throw new Error('合规地图底图必须提供 mapApprovalNo 与 source 署名信息');
    }
    this.assets.set(asset.id, asset);
  }

  resolve(id = 'china-provinces'): CompliantMapBoundaryAsset | null {
    return this.assets.get(id) ?? null;
  }

  list(): CompliantMapBoundaryAsset[] {
    return [...this.assets.values()];
  }
}

export const defaultChinaMapRegistry = new ChinaMapRegistry();

function asObj(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractIdField(chartSpec: Record<string, unknown>): string | null {
  const encodings = asObj(chartSpec.encodings);
  const idEnc = encodings?.id;
  if (typeof idEnc === 'string') return idEnc;
  const field = asObj(idEnc)?.field;
  return typeof field === 'string' ? field : null;
}

function isChinaTargetedMap(spec: Record<string, unknown>): boolean {
  const chartSpec = asObj(spec.chart_spec);
  if (!chartSpec) return false;
  const chartType = String(chartSpec.chartType ?? '');
  if (chartType !== 'Choropleth' && chartType !== 'Map') return false;
  const props = asObj(chartSpec.chartProperties);
  const region = typeof props?.region === 'string' ? props.region.trim().toLowerCase() : '';
  if (region === 'china' || region === 'cn' || region === '中国') return true;
  const dataObj = asObj(spec.data);
  const values = Array.isArray(dataObj?.values) ? dataObj.values : [];
  const idField = extractIdField(chartSpec);
  if (!idField) return false;
  let chinaMatches = 0;
  for (const row of values.slice(0, 20)) {
    const rec = asObj(row);
    const val = typeof rec?.[idField] === 'string' ? rec[idField].trim() : '';
    if (CHINA_PROVINCE_NAMES.has(val) || CHINA_PROVINCE_SHORT_TO_FULL.has(val)) {
      chinaMatches += 1;
    }
  }
  return chinaMatches > 0;
}

function containsRemoteBoundaryUrl(boundaries: unknown): boolean {
  const obj = asObj(boundaries);
  if (!obj) return false;
  const url = obj.url;
  if (typeof url === 'string' && /^https?:\/\//i.test(url.trim())) return true;
  const urlObj = asObj(url);
  if (urlObj) {
    return Object.values(urlObj).some(val => typeof val === 'string' && /^https?:\/\//i.test(val.trim()));
  }
  return false;
}

/**
 * Resolve local compliant China boundary GeoJSON into a Flint `Choropleth`/`Map`
 * spec, normalizing short province names (e.g. `北京` -> `北京市`) and blocking
 * external network boundary URLs.
 */
export function applyChinaMapBoundaries(
  flintSpec: Record<string, unknown>,
  registry: ChinaMapRegistry = defaultChinaMapRegistry,
  assetId = 'china-provinces',
): ChinaMapAdaptResult {
  const chartSpec = asObj(flintSpec.chart_spec);
  if (!chartSpec) return { ok: true, spec: flintSpec };
  const props = asObj(chartSpec.chartProperties) ?? {};

  if (containsRemoteBoundaryUrl(props.boundaries)) {
    return {
      ok: false,
      error: '离线/局域网安全策略禁止地图底图引用外部 http(s) URL，请使用本地合规审图号底图注册表',
    };
  }

  if (!isChinaTargetedMap(flintSpec)) {
    return { ok: true, spec: flintSpec };
  }

  const asset = registry.resolve(assetId);
  if (!asset) {
    return {
      ok: false,
      error: `未找到可用的中国合规审图号底图资产（${assetId}），已按 Fail-Closed 策略中止渲染，不会回退到第三方或境外底图`,
    };
  }

  const attributionText = `审图号/底图口径：${asset.mapApprovalNo} · 来源：${asset.source}`;
  const idField = extractIdField(chartSpec);

  // Normalize short Chinese province names to full canonical names in inline rows.
  const rawData = asObj(flintSpec.data);
  const nextData = rawData && Array.isArray(rawData.values) && idField
    ? {
        ...rawData,
        values: rawData.values.map(item => {
          const rec = asObj(item);
          if (!rec) return item;
          const rawVal = typeof rec[idField] === 'string' ? rec[idField].trim() : '';
          const mapped = CHINA_PROVINCE_SHORT_TO_FULL.get(rawVal);
          return mapped ? { ...rec, [idField]: mapped } : rec;
        }),
      }
    : flintSpec.data;

  const { region: _dropRegion, ...restProps } = props;
  const nextSpec: Record<string, unknown> = {
    ...flintSpec,
    data: nextData,
    chart_spec: {
      ...chartSpec,
      chartProperties: {
        ...restProps,
        projection: props.projection ?? 'mercator',
        boundaries: {
          values: asset.geojson,
          ids: 'as-is',
          key: asset.keyPath,
          attribution: attributionText,
        },
      },
    },
  };

  return {
    ok: true,
    spec: nextSpec,
    attribution: attributionText,
    mapApprovalNo: asset.mapApprovalNo,
  };
}
