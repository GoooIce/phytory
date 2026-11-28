/**
 * Bundled offline schematic GeoJSON FeatureCollection for all 34 provincial-level
 * administrative divisions of China (including Taiwan, Hong Kong, Macau, Hainan,
 * and South China Sea reference islands) for offline/LAN Flint Choropleth/Map rendering.
 *
 * Designed to be immediately usable offline with explicit attribution and to be
 * hot-swappable via `ChinaMapRegistry.register(...)` with full-resolution official
 * Ministry of Natural Resources GS-numbered GeoJSON files.
 */

export interface GeoJsonFeature {
  type: 'Feature';
  id: string;
  properties: {
    name: string;
    shortName: string;
    adcode: string;
    category: 'province' | 'municipality' | 'autonomous_region' | 'sar' | 'sea_reference';
  };
  geometry: {
    type: 'Polygon';
    coordinates: number[][][];
  };
}

export interface GeoJsonFeatureCollection {
  type: 'FeatureCollection';
  features: GeoJsonFeature[];
}

function boxPolygon(lonMin: number, latMin: number, lonMax: number, latMax: number): number[][][] {
  // GeoJSON right-hand rule exterior ring (counter-clockwise in lon/lat).
  return [[
    [lonMin, latMin],
    [lonMax, latMin],
    [lonMax, latMax],
    [lonMin, latMax],
    [lonMin, latMin],
  ]];
}

interface DivisionSpec {
  adcode: string;
  name: string;
  shortName: string;
  category: GeoJsonFeature['properties']['category'];
  bbox: [number, number, number, number];
}

const CHINA_DIVISIONS: readonly DivisionSpec[] = [
  { adcode: '110000', name: '北京市', shortName: '北京', category: 'municipality', bbox: [115.4, 39.4, 117.5, 41.1] },
  { adcode: '120000', name: '天津市', shortName: '天津', category: 'municipality', bbox: [116.7, 38.5, 118.1, 40.2] },
  { adcode: '130000', name: '河北省', shortName: '河北', category: 'province', bbox: [113.5, 36.0, 119.8, 42.6] },
  { adcode: '140000', name: '山西省', shortName: '山西', category: 'province', bbox: [110.2, 34.6, 114.6, 40.7] },
  { adcode: '150000', name: '内蒙古自治区', shortName: '内蒙古', category: 'autonomous_region', bbox: [97.2, 37.4, 126.0, 53.3] },
  { adcode: '210000', name: '辽宁省', shortName: '辽宁', category: 'province', bbox: [118.8, 38.7, 125.8, 43.4] },
  { adcode: '220000', name: '吉林省', shortName: '吉林', category: 'province', bbox: [121.6, 40.9, 131.3, 46.3] },
  { adcode: '230000', name: '黑龙江省', shortName: '黑龙江', category: 'province', bbox: [121.2, 43.4, 135.1, 53.6] },
  { adcode: '310000', name: '上海市', shortName: '上海', category: 'municipality', bbox: [120.8, 30.7, 122.2, 31.9] },
  { adcode: '320000', name: '江苏省', shortName: '江苏', category: 'province', bbox: [116.3, 30.8, 121.9, 35.1] },
  { adcode: '330000', name: '浙江省', shortName: '浙江', category: 'province', bbox: [118.0, 27.1, 122.9, 31.2] },
  { adcode: '340000', name: '安徽省', shortName: '安徽', category: 'province', bbox: [114.9, 29.4, 119.6, 34.6] },
  { adcode: '350000', name: '福建省', shortName: '福建', category: 'province', bbox: [115.8, 23.5, 120.7, 28.3] },
  { adcode: '360000', name: '江西省', shortName: '江西', category: 'province', bbox: [113.6, 24.5, 118.5, 30.1] },
  { adcode: '370000', name: '山东省', shortName: '山东', category: 'province', bbox: [114.8, 34.4, 122.7, 38.4] },
  { adcode: '410000', name: '河南省', shortName: '河南', category: 'province', bbox: [110.4, 31.4, 116.6, 36.4] },
  { adcode: '420000', name: '湖北省', shortName: '湖北', category: 'province', bbox: [108.4, 29.0, 116.1, 33.3] },
  { adcode: '430000', name: '湖南省', shortName: '湖南', category: 'province', bbox: [108.8, 24.6, 114.2, 30.1] },
  { adcode: '440000', name: '广东省', shortName: '广东', category: 'province', bbox: [109.7, 20.2, 117.3, 25.5] },
  { adcode: '450000', name: '广西壮族自治区', shortName: '广西', category: 'autonomous_region', bbox: [104.5, 20.9, 112.0, 26.4] },
  { adcode: '460000', name: '海南省', shortName: '海南', category: 'province', bbox: [108.6, 18.2, 111.1, 20.2] },
  { adcode: '500000', name: '重庆市', shortName: '重庆', category: 'municipality', bbox: [105.3, 28.2, 110.2, 32.2] },
  { adcode: '510000', name: '四川省', shortName: '四川', category: 'province', bbox: [97.4, 26.0, 108.5, 34.3] },
  { adcode: '520000', name: '贵州省', shortName: '贵州', category: 'province', bbox: [103.6, 24.6, 109.6, 29.2] },
  { adcode: '530000', name: '云南省', shortName: '云南', category: 'province', bbox: [97.5, 21.1, 106.2, 29.2] },
  { adcode: '540000', name: '西藏自治区', shortName: '西藏', category: 'autonomous_region', bbox: [78.4, 26.8, 99.1, 36.5] },
  { adcode: '610000', name: '陕西省', shortName: '陕西', category: 'province', bbox: [105.5, 31.7, 111.2, 39.6] },
  { adcode: '620000', name: '甘肃省', shortName: '甘肃', category: 'province', bbox: [92.3, 32.6, 108.7, 42.8] },
  { adcode: '630000', name: '青海省', shortName: '青海', category: 'province', bbox: [89.4, 31.6, 103.0, 39.2] },
  { adcode: '640000', name: '宁夏回族自治区', shortName: '宁夏', category: 'autonomous_region', bbox: [104.3, 35.2, 107.7, 39.4] },
  { adcode: '650000', name: '新疆维吾尔自治区', shortName: '新疆', category: 'autonomous_region', bbox: [73.5, 34.3, 96.4, 49.2] },
  { adcode: '710000', name: '台湾省', shortName: '台湾', category: 'province', bbox: [120.0, 21.9, 122.0, 25.3] },
  { adcode: '810000', name: '香港特别行政区', shortName: '香港', category: 'sar', bbox: [113.8, 22.15, 114.45, 22.56] },
  { adcode: '820000', name: '澳门特别行政区', shortName: '澳门', category: 'sar', bbox: [113.52, 22.10, 113.60, 22.22] },
  { adcode: '460300', name: '南海诸岛', shortName: '南海诸岛', category: 'sea_reference', bbox: [109.0, 3.8, 118.0, 17.5] },
];

export const BUNDLED_CHINA_PROVINCES_GEOJSON: GeoJsonFeatureCollection = {
  type: 'FeatureCollection',
  features: CHINA_DIVISIONS.map(item => ({
    type: 'Feature',
    id: item.adcode,
    properties: {
      name: item.name,
      shortName: item.shortName,
      adcode: item.adcode,
      category: item.category,
    },
    geometry: {
      type: 'Polygon',
      coordinates: boxPolygon(...item.bbox),
    },
  })),
};

export const CHINA_PROVINCE_NAMES = new Set(CHINA_DIVISIONS.map(d => d.name));
export const CHINA_PROVINCE_SHORT_TO_FULL = new Map(CHINA_DIVISIONS.map(d => [d.shortName, d.name]));
