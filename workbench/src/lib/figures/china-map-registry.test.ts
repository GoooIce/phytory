import test from 'node:test';
import assert from 'node:assert/strict';
import { assembleVegaLite } from 'flint-chart/vegalite';
import {
  ChinaMapRegistry,
  applyChinaMapBoundaries,
  defaultChinaMapRegistry,
} from './china-map-registry.ts';

test('defaultChinaMapRegistry provides offline compliant China provincial GeoJSON with approval metadata', () => {
  const asset = defaultChinaMapRegistry.resolve('china-provinces');
  assert.ok(asset, 'expected bundled china-provinces asset');
  assert.ok(asset.mapApprovalNo.length > 0);
  assert.ok(asset.source.length > 0);
  assert.equal(asset.geojson.type, 'FeatureCollection');
  const names = new Set(asset.geojson.features.map(f => String(f.properties?.name ?? '')));
  assert.ok(names.size >= 34, `expected all 34 provincial divisions, got ${names.size}`);
  for (const required of ['北京市', '上海市', '广东省', '四川省', '海南省', '台湾省', '香港特别行政区', '澳门特别行政区']) {
    assert.ok(names.has(required), `missing required division: ${required}`);
  }
});

test('applyChinaMapBoundaries injects local inline GeoJSON into Flint Choropleth and validates offline', () => {
  const inputSpec = {
    data: {
      values: [
        { province: '北京市', rate: 18.4 },
        { province: '上海市', rate: 21.2 },
        { province: '广东省', rate: 14.9 },
        { province: '四川省', rate: 11.7 },
        { province: '台湾省', rate: 15.1 },
      ],
    },
    chart_spec: {
      chartType: 'Choropleth',
      title: '中国省级流行率分布',
      encodings: { id: 'province', color: 'rate' },
      chartProperties: { region: 'china' },
    },
  };

  const adapted = applyChinaMapBoundaries(inputSpec, defaultChinaMapRegistry);
  assert.equal(adapted.ok, true);
  if (!adapted.ok) return;

  assert.match(adapted.attribution ?? '', /审图号/);
  const boundaries = (adapted.spec.chart_spec as Record<string, any>).chartProperties.boundaries;
  assert.equal(boundaries.url, undefined, 'must never emit external remote URL');
  assert.equal(boundaries.ids, 'as-is');
  assert.equal(boundaries.key, 'properties.name');
  assert.equal(boundaries.values.type, 'FeatureCollection');

  const assembled = assembleVegaLite(adapted.spec as unknown as Parameters<typeof assembleVegaLite>[0]) as {
    _warnings?: Array<{ severity?: string; message?: string }>;
  };
  const errors = (assembled._warnings ?? []).filter(w => w.severity === 'error');
  assert.equal(errors.length, 0, `expected Flint Choropleth to assemble cleanly, errors: ${JSON.stringify(errors)}`);
});

test('applyChinaMapBoundaries blocks remote URLs and fails closed when compliant map asset is missing', () => {
  const remoteSpec = {
    data: { values: [{ province: '北京市', rate: 10 }] },
    chart_spec: {
      chartType: 'Choropleth',
      encodings: { id: 'province', color: 'rate' },
      chartProperties: {
        region: 'china',
        boundaries: { url: 'https://unverified.example.com/china.geojson' },
      },
    },
  };
  const blocked = applyChinaMapBoundaries(remoteSpec, defaultChinaMapRegistry);
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.match(blocked.error, /外部|URL|离线/i);
  }

  const emptyRegistry = new ChinaMapRegistry([]);
  const missing = applyChinaMapBoundaries(
    {
      data: { values: [{ province: '北京市', rate: 10 }] },
      chart_spec: {
        chartType: 'Choropleth',
        encodings: { id: 'province', color: 'rate' },
        chartProperties: { region: 'china' },
      },
    },
    emptyRegistry,
  );
  assert.equal(missing.ok, false);
  if (!missing.ok) {
    assert.match(missing.error, /合规|审图号|底图/);
  }
});
