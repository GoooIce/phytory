import type { Model3dBounds, Model3dFormat, Model3dSummaryMeta } from './types.ts';

export type { Model3dBounds, Model3dFormat, Model3dSummaryMeta } from './types.ts';

export const MODEL3D_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MODEL3D_MAX_TEXT_PARSE_BYTES = 32 * 1024 * 1024;
export const MODEL3D_MAX_VERTICES = 2_000_000;
export const MODEL3D_MAX_TRIANGLES = 1_000_000;
export const MODEL3D_MAX_RENDER_ATOMS = 20_000;
export const MODEL3D_MAX_BOND_ATOMS = 8_000;

const GLB_MAGIC = 0x46546c67; // 'glTF' little-endian
const GLB_JSON_CHUNK = 0x4e4f534a; // 'JSON'
const GLB_BIN_CHUNK = 0x004e4942; // 'BIN\0'

const MODEL3D_EXT_FORMAT: Record<string, Model3dFormat> = {
  '.glb': 'glb',
  '.gltf': 'gltf',
  '.obj': 'obj',
  '.stl': 'stl',
  '.pdb': 'pdb',
  '.cif': 'cif',
};

const MODEL3D_MIME_FORMAT: Record<string, Model3dFormat> = {
  'model/gltf-binary': 'glb',
  'model/gltf+json': 'gltf',
  'model/obj': 'obj',
  'model/stl': 'stl',
  'application/sla': 'stl',
  'application/vnd.ms-pki.stl': 'stl',
  'chemical/x-pdb': 'pdb',
  'chemical/x-cif': 'cif',
  'chemical/x-mmcif': 'cif',
};

export interface ParsedAtom {
  serial: number;
  element: string;
  x: number;
  y: number;
  z: number;
  chain: string;
  resName: string;
  resSeq: string;
}

export interface ParsedBond {
  a: number;
  b: number;
}

export interface ParsedMolecule {
  format: 'pdb' | 'cif';
  title?: string;
  atoms: ParsedAtom[];
  bonds: ParsedBond[];
  residueCount: number;
  chains: string[];
  elements: string[];
  bounds: Model3dBounds;
  truncated?: boolean;
  warning?: string;
}

export function detectModel3dFormat(name: string, mime = ''): Model3dFormat | null {
  const lower = name.trim().toLowerCase();
  for (const [ext, format] of Object.entries(MODEL3D_EXT_FORMAT)) {
    if (lower.endsWith(ext)) return format;
  }
  const normalizedMime = mime.split(';')[0].trim().toLowerCase();
  if (normalizedMime && Object.hasOwn(MODEL3D_MIME_FORMAT, normalizedMime)) {
    return MODEL3D_MIME_FORMAT[normalizedMime];
  }
  return null;
}

export function isModel3dFile(name: string, mime = ''): boolean {
  return detectModel3dFormat(name, mime) !== null;
}

export function model3dCategoryForFormat(format: Model3dFormat): 'mesh' | 'molecule' {
  return format === 'pdb' || format === 'cif' ? 'molecule' : 'mesh';
}

interface BoundsAccumulator {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
  hasPoints: boolean;
}

function createBoundsAccumulator(): BoundsAccumulator {
  return {
    minX: Infinity,
    minY: Infinity,
    minZ: Infinity,
    maxX: -Infinity,
    maxY: -Infinity,
    maxZ: -Infinity,
    hasPoints: false,
  };
}

function addPoint(acc: BoundsAccumulator, x: number, y: number, z: number): void {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
  if (x < acc.minX) acc.minX = x;
  if (y < acc.minY) acc.minY = y;
  if (z < acc.minZ) acc.minZ = z;
  if (x > acc.maxX) acc.maxX = x;
  if (y > acc.maxY) acc.maxY = y;
  if (z > acc.maxZ) acc.maxZ = z;
  acc.hasPoints = true;
}

function finalizeBounds(acc: BoundsAccumulator): Model3dBounds | undefined {
  if (!acc.hasPoints) return undefined;
  return {
    min: [acc.minX, acc.minY, acc.minZ],
    max: [acc.maxX, acc.maxY, acc.maxZ],
    size: [
      Math.max(0, acc.maxX - acc.minX),
      Math.max(0, acc.maxY - acc.minY),
      Math.max(0, acc.maxZ - acc.minZ),
    ],
  };
}

function meshComplexityWarning(vertexCount: number, faceCount: number): string | undefined {
  if (faceCount > MODEL3D_MAX_TRIANGLES) {
    return `模型三角面数过多（${faceCount.toLocaleString()} 面，上限 ${MODEL3D_MAX_TRIANGLES.toLocaleString()}），已跳过 3D 渲染以保护页面流畅，请取回原文件查看。`;
  }
  if (vertexCount > MODEL3D_MAX_VERTICES) {
    return `模型顶点数过多（${vertexCount.toLocaleString()} 个，上限 ${MODEL3D_MAX_VERTICES.toLocaleString()}），已跳过 3D 渲染以保护页面流畅，请取回原文件查看。`;
  }
  return undefined;
}

interface GltfAccessorLike {
  count?: unknown;
  min?: unknown;
  max?: unknown;
}

interface GltfPrimitiveLike {
  attributes?: { POSITION?: unknown };
  indices?: unknown;
  mode?: unknown;
}

interface GltfMeshLike {
  primitives?: unknown;
}

interface GltfJsonLike {
  asset?: unknown;
  extensionsRequired?: unknown;
  buffers?: unknown;
  images?: unknown;
  meshes?: unknown;
  accessors?: unknown;
}

function isDataUri(uri: string): boolean {
  return /^data:/i.test(uri.trim());
}

function extractGltfJsonSummary(raw: unknown, format: 'glb' | 'gltf', hasBinChunk: boolean): Model3dSummaryMeta {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { format, category: 'mesh', parseError: 'glTF JSON 根结构无效。' };
  }
  const gltf = raw as GltfJsonLike;
  if (!gltf.asset || typeof gltf.asset !== 'object') {
    return { format, category: 'mesh', parseError: 'glTF 缺少有效的 asset 声明。' };
  }

  if (Array.isArray(gltf.extensionsRequired)) {
    const req = gltf.extensionsRequired.filter((item): item is string => typeof item === 'string');
    if (req.includes('KHR_draco_mesh_compression')) {
      return {
        format,
        category: 'mesh',
        parseError: '暂不支持包含 Draco 压缩（KHR_draco_mesh_compression）的模型，请取回原文件查看。',
      };
    }
  }

  if (Array.isArray(gltf.buffers)) {
    for (let i = 0; i < gltf.buffers.length; i++) {
      const buf = gltf.buffers[i] as { uri?: unknown } | null | undefined;
      if (!buf || typeof buf !== 'object') continue;
      if (typeof buf.uri === 'string' && buf.uri.trim() !== '' && !isDataUri(buf.uri)) {
        return {
          format,
          category: 'mesh',
          parseError: '模型引用了外部二进制缓冲区（buffers[].uri），在线预览仅支持内嵌 data URI 或 .glb 文件，请取回原文件查看。',
        };
      }
      if (format === 'glb' && i === 0 && typeof buf.uri !== 'string' && !hasBinChunk) {
        return {
          format,
          category: 'mesh',
          parseError: 'GLB 缺少对应的 BIN 二进制数据块。',
        };
      }
    }
  }

  let hasExternalImages = false;
  if (Array.isArray(gltf.images)) {
    for (const img of gltf.images) {
      const uri = (img as { uri?: unknown } | null | undefined)?.uri;
      if (typeof uri === 'string' && uri.trim() !== '' && !isDataUri(uri)) {
        hasExternalImages = true;
        break;
      }
    }
  }

  const meshes = Array.isArray(gltf.meshes) ? (gltf.meshes as GltfMeshLike[]) : [];
  const accessors = Array.isArray(gltf.accessors) ? (gltf.accessors as GltfAccessorLike[]) : [];
  let vertexCount = 0;
  let faceCount = 0;
  const boundsAcc = createBoundsAccumulator();

  for (const mesh of meshes) {
    if (!mesh || !Array.isArray(mesh.primitives)) continue;
    for (const rawPrim of mesh.primitives) {
      if (!rawPrim || typeof rawPrim !== 'object') continue;
      const prim = rawPrim as GltfPrimitiveLike;
      const posIdx = typeof prim.attributes?.POSITION === 'number' ? prim.attributes.POSITION : -1;
      const posAcc = posIdx >= 0 && posIdx < accessors.length ? accessors[posIdx] : undefined;
      const vCount = typeof posAcc?.count === 'number' && Number.isFinite(posAcc.count) && posAcc.count > 0
        ? Math.floor(posAcc.count)
        : 0;
      vertexCount += vCount;

      if (Array.isArray(posAcc?.min) && posAcc.min.length >= 3) {
        addPoint(boundsAcc, Number(posAcc.min[0]), Number(posAcc.min[1]), Number(posAcc.min[2]));
      }
      if (Array.isArray(posAcc?.max) && posAcc.max.length >= 3) {
        addPoint(boundsAcc, Number(posAcc.max[0]), Number(posAcc.max[1]), Number(posAcc.max[2]));
      }

      const mode = typeof prim.mode === 'number' ? prim.mode : 4;
      const idxAccIdx = typeof prim.indices === 'number' ? prim.indices : -1;
      const idxAcc = idxAccIdx >= 0 && idxAccIdx < accessors.length ? accessors[idxAccIdx] : undefined;
      const elemCount = typeof idxAcc?.count === 'number' && Number.isFinite(idxAcc.count) && idxAcc.count > 0
        ? Math.floor(idxAcc.count)
        : vCount;
      if (mode === 4) faceCount += Math.floor(elemCount / 3);
      else if ((mode === 5 || mode === 6) && elemCount >= 3) faceCount += elemCount - 2;
    }
  }

  if (meshes.length === 0 || vertexCount === 0) {
    return { format, category: 'mesh', parseError: '模型中未检测到有效的网格顶点数据。' };
  }

  const complexityWarn = meshComplexityWarning(vertexCount, faceCount);
  const warnings: string[] = [];
  if (complexityWarn) warnings.push(complexityWarn);
  if (hasExternalImages) {
    warnings.push('模型引用了外部贴图资源，在线预览已屏蔽外部请求并仅显示基础几何材质。');
  }

  return {
    format,
    category: 'mesh',
    meshCount: meshes.length,
    vertexCount,
    faceCount,
    bounds: finalizeBounds(boundsAcc),
    ...(complexityWarn ? { truncated: true } : {}),
    ...(warnings.length > 0 ? { warning: warnings.join(' ') } : {}),
  };
}

export function parseGlbSummary(bytes: Uint8Array): Model3dSummaryMeta {
  if (bytes.byteLength < 20) {
    return { format: 'glb', category: 'mesh', parseError: 'GLB 文件头不完整或已损坏。' };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  const declaredLength = view.getUint32(8, true);

  if (magic !== GLB_MAGIC || version !== 2) {
    return { format: 'glb', category: 'mesh', parseError: 'GLB 文件魔数或版本号无效（仅支持 glTF 2.0）。' };
  }
  if (declaredLength < 20 || declaredLength > bytes.byteLength) {
    return { format: 'glb', category: 'mesh', parseError: 'GLB 文件长度字段与实际字节数不符（文件可能被截断）。' };
  }

  let offset = 12;
  let jsonText: string | null = null;
  let hasBinChunk = false;

  while (offset < declaredLength) {
    if (offset + 8 > declaredLength) {
      return { format: 'glb', category: 'mesh', parseError: 'GLB 数据块头部被截断。' };
    }
    const chunkLen = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLen;
    if (dataEnd > declaredLength) {
      return { format: 'glb', category: 'mesh', parseError: 'GLB 数据块越界（文件可能已损坏）。' };
    }
    if (offset === 12) {
      if (chunkType !== GLB_JSON_CHUNK) {
        return { format: 'glb', category: 'mesh', parseError: 'GLB 首个数据块必须为 JSON。' };
      }
      jsonText = new TextDecoder('utf-8').decode(bytes.subarray(dataStart, dataEnd));
    } else if (chunkType === GLB_BIN_CHUNK) {
      hasBinChunk = true;
    }
    offset = dataEnd;
  }

  if (jsonText === null) {
    return { format: 'glb', category: 'mesh', parseError: 'GLB 未包含 JSON 描述块。' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { format: 'glb', category: 'mesh', parseError: 'GLB 内嵌 JSON 无法解析。' };
  }
  return extractGltfJsonSummary(parsed, 'glb', hasBinChunk);
}

export function parseGltfSummary(text: string): Model3dSummaryMeta {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { format: 'gltf', category: 'mesh', parseError: 'glTF 文件不是有效的 JSON。' };
  }
  return extractGltfJsonSummary(parsed, 'gltf', false);
}

export function parseObjSummary(text: string): Model3dSummaryMeta {
  let vertexCount = 0;
  let faceCount = 0;
  const groups = new Set<string>();
  const boundsAcc = createBoundsAccumulator();

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('v ') || line.startsWith('v\t')) {
      const parts = line.split(/\s+/);
      if (parts.length < 4) continue;
      const x = Number.parseFloat(parts[1]);
      const y = Number.parseFloat(parts[2]);
      const z = Number.parseFloat(parts[3]);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        return { format: 'obj', category: 'mesh', parseError: 'OBJ 存在非法的顶点坐标数值。' };
      }
      vertexCount += 1;
      addPoint(boundsAcc, x, y, z);
    } else if (line.startsWith('f ') || line.startsWith('f\t')) {
      const parts = line.split(/\s+/).slice(1).filter(Boolean);
      if (parts.length < 3) continue;
      for (const token of parts) {
        const vIdxStr = token.split('/')[0];
        const vIdx = Number.parseInt(vIdxStr, 10);
        if (!Number.isFinite(vIdx) || vIdx === 0) {
          return { format: 'obj', category: 'mesh', parseError: 'OBJ 存在非法的面片顶点索引。' };
        }
      }
      faceCount += parts.length - 2;
    } else if (line.startsWith('o ') || line.startsWith('g ')) {
      const name = line.slice(2).trim();
      if (name) groups.add(name);
    }
  }

  if (vertexCount === 0 || faceCount === 0) {
    return { format: 'obj', category: 'mesh', parseError: 'OBJ 文件缺少有效的顶点或三角面片数据。' };
  }

  const warning = meshComplexityWarning(vertexCount, faceCount);
  return {
    format: 'obj',
    category: 'mesh',
    meshCount: Math.max(1, groups.size),
    vertexCount,
    faceCount,
    bounds: finalizeBounds(boundsAcc),
    ...(warning ? { truncated: true, warning } : {}),
  };
}

function isLikelyAsciiStl(bytes: Uint8Array): boolean {
  const sampleLen = Math.min(bytes.byteLength, 2048);
  const head = new TextDecoder('utf-8').decode(bytes.subarray(0, sampleLen)).replace(/^\uFEFF/, '').trimStart();
  if (!head.toLowerCase().startsWith('solid')) return false;
  if (bytes.byteLength >= 84) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const faces = view.getUint32(80, true);
    if (84 + faces * 50 === bytes.byteLength && !/\bfacet\b/i.test(head)) {
      return false;
    }
  }
  return /\bfacet\b/i.test(head) || /\bendsolid\b/i.test(head);
}

export function parseStlSummary(bytes: Uint8Array): Model3dSummaryMeta {
  if (bytes.byteLength === 0) {
    return { format: 'stl', category: 'mesh', parseError: 'STL 文件为空。' };
  }

  if (isLikelyAsciiStl(bytes)) {
    if (bytes.byteLength > MODEL3D_MAX_TEXT_PARSE_BYTES) {
      return {
        format: 'stl',
        category: 'mesh',
        oversized: true,
        parseError: 'ASCII STL 文件超过 32 MB 解析上限，请取回原文件查看。',
      };
    }
    const text = new TextDecoder('utf-8').decode(bytes);
    let faceCount = 0;
    let vertexCount = 0;
    const boundsAcc = createBoundsAccumulator();
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (/^facet\b/i.test(line)) {
        faceCount += 1;
      } else if (/^vertex\b/i.test(line)) {
        const parts = line.split(/\s+/);
        if (parts.length < 4) continue;
        const x = Number.parseFloat(parts[1]);
        const y = Number.parseFloat(parts[2]);
        const z = Number.parseFloat(parts[3]);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
          return { format: 'stl', category: 'mesh', parseError: 'ASCII STL 存在非法顶点坐标。' };
        }
        vertexCount += 1;
        addPoint(boundsAcc, x, y, z);
      }
    }
    if (faceCount === 0 || vertexCount === 0 || vertexCount < faceCount * 3) {
      return { format: 'stl', category: 'mesh', parseError: 'ASCII STL 文件未包含完整的三角面片数据。' };
    }
    const warning = meshComplexityWarning(vertexCount, faceCount);
    return {
      format: 'stl',
      category: 'mesh',
      meshCount: 1,
      vertexCount,
      faceCount,
      bounds: finalizeBounds(boundsAcc),
      ...(warning ? { truncated: true, warning } : {}),
    };
  }

  if (bytes.byteLength < 84) {
    return { format: 'stl', category: 'mesh', parseError: 'STL 二进制文件头部不完整（不足 84 字节）。' };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const faces = view.getUint32(80, true);
  if (faces === 0 || 84 + faces * 50 !== bytes.byteLength) {
    return { format: 'stl', category: 'mesh', parseError: 'STL 二进制文件长度与三角面数不匹配或已损坏。' };
  }

  const vertexCount = faces * 3;
  const warning = meshComplexityWarning(vertexCount, faces);
  const boundsAcc = createBoundsAccumulator();

  if (!warning) {
    for (let i = 0; i < faces; i++) {
      const base = 84 + i * 50;
      for (let v = 0; v < 3; v++) {
        const vOff = base + 12 + v * 12;
        addPoint(
          boundsAcc,
          view.getFloat32(vOff, true),
          view.getFloat32(vOff + 4, true),
          view.getFloat32(vOff + 8, true),
        );
      }
    }
  }

  return {
    format: 'stl',
    category: 'mesh',
    meshCount: 1,
    vertexCount,
    faceCount: faces,
    bounds: finalizeBounds(boundsAcc),
    ...(warning ? { truncated: true, warning } : {}),
  };
}

const STANDARD_BIOPOLYMERS = new Set([
  'ALA', 'ARG', 'ASN', 'ASP', 'CYS', 'GLN', 'GLU', 'GLY', 'HIS', 'ILE',
  'LEU', 'LYS', 'MET', 'PHE', 'PRO', 'SER', 'THR', 'TRP', 'TYR', 'VAL',
  'SEC', 'PYL', 'DA', 'DC', 'DG', 'DT', 'DU', 'A', 'C', 'G', 'U', 'I',
]);

const COVALENT_RADII: Record<string, number> = {
  H: 0.31,
  HE: 0.28,
  B: 0.84,
  C: 0.76,
  N: 0.71,
  O: 0.66,
  F: 0.57,
  P: 1.07,
  S: 1.05,
  CL: 1.02,
  BR: 1.20,
  I: 1.39,
  FE: 1.32,
  MG: 1.41,
  ZN: 1.22,
  CA: 1.76,
  NA: 1.66,
  K: 2.03,
  CU: 1.32,
  MN: 1.39,
  SI: 1.11,
};

function normalizeElementSymbol(rawElement: string, atomName = '', resName = ''): string {
  const cleanRaw = rawElement.replace(/[^A-Za-z]/g, '').trim();
  if (cleanRaw) {
    return cleanRaw.length === 1
      ? cleanRaw.toUpperCase()
      : `${cleanRaw[0].toUpperCase()}${cleanRaw.slice(1).toLowerCase()}`;
  }
  const stripped = atomName.replace(/^[\d\s*'+-]+/, '').replace(/[^A-Za-z]/g, '');
  if (!stripped) return 'C';
  if (STANDARD_BIOPOLYMERS.has(resName.toUpperCase())) {
    const first = stripped[0].toUpperCase();
    if (['C', 'N', 'O', 'S', 'P', 'H'].includes(first)) return first;
  }
  const upper2 = stripped.slice(0, 2).toUpperCase();
  if (stripped.length >= 2 && Object.hasOwn(COVALENT_RADII, upper2)) {
    return `${upper2[0]}${upper2[1].toLowerCase()}`;
  }
  return stripped[0].toUpperCase();
}

function inferCovalentBonds(atoms: ParsedAtom[]): ParsedBond[] {
  if (atoms.length < 2 || atoms.length > MODEL3D_MAX_BOND_ATOMS) return [];
  const cellSize = 2.4;
  const grid = new Map<string, number[]>();

  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i];
    const gx = Math.floor(a.x / cellSize);
    const gy = Math.floor(a.y / cellSize);
    const gz = Math.floor(a.z / cellSize);
    const key = `${gx},${gy},${gz}`;
    const list = grid.get(key);
    if (list) list.push(i);
    else grid.set(key, [i]);
  }

  const bonds: ParsedBond[] = [];
  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i];
    const rA = COVALENT_RADII[a.element.toUpperCase()] ?? 0.85;
    const gx = Math.floor(a.x / cellSize);
    const gy = Math.floor(a.y / cellSize);
    const gz = Math.floor(a.z / cellSize);

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const neighbors = grid.get(`${gx + dx},${gy + dy},${gz + dz}`);
          if (!neighbors) continue;
          for (const j of neighbors) {
            if (j <= i) continue;
            const b = atoms[j];
            const rB = COVALENT_RADII[b.element.toUpperCase()] ?? 0.85;
            const maxDist = (rA + rB) * 1.25 + 0.25;
            const ddx = a.x - b.x;
            const ddy = a.y - b.y;
            const ddz = a.z - b.z;
            const distSq = ddx * ddx + ddy * ddy + ddz * ddz;
            if (distSq >= 0.16 && distSq <= maxDist * maxDist) {
              bonds.push({ a: i, b: j });
            }
          }
        }
      }
    }
  }
  return bonds;
}

function finalizeMolecule(
  format: 'pdb' | 'cif',
  title: string | undefined,
  atoms: ParsedAtom[],
  explicitBonds: ParsedBond[],
  boundsAcc: BoundsAccumulator,
): ParsedMolecule {
  const residueKeys = new Set<string>();
  const chainSet = new Set<string>();
  const elementSet = new Set<string>();

  for (const atom of atoms) {
    if (atom.chain) chainSet.add(atom.chain);
    if (atom.element) elementSet.add(atom.element);
    residueKeys.add(`${atom.chain}:${atom.resSeq}:${atom.resName}`);
  }

  const bonds = explicitBonds.length > 0 ? explicitBonds : inferCovalentBonds(atoms);
  const bounds = finalizeBounds(boundsAcc) ?? { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] };
  const oversizedAtoms = atoms.length > MODEL3D_MAX_RENDER_ATOMS;
  const sampledCount = oversizedAtoms
    ? Math.ceil(atoms.length / Math.ceil(atoms.length / MODEL3D_MAX_RENDER_ATOMS))
    : atoms.length;

  return {
    format,
    ...(title ? { title } : {}),
    atoms,
    bonds,
    residueCount: residueKeys.size,
    chains: [...chainSet],
    elements: [...elementSet],
    bounds,
    ...(oversizedAtoms
      ? {
          truncated: true,
          warning: `分子共 ${atoms.length.toLocaleString()} 个原子，3D 预览已抽样展示 ${sampledCount.toLocaleString()} 个原子。`,
        }
      : {}),
  };
}

export function parsePdbStructure(text: string): ParsedMolecule | { error: string } {
  const atoms: ParsedAtom[] = [];
  const serialToIndex = new Map<number, number>();
  const bondKeys = new Set<string>();
  const explicitBonds: ParsedBond[] = [];
  const boundsAcc = createBoundsAccumulator();
  const titleParts: string[] = [];
  let headerTitle = '';
  let modelCount = 0;

  for (const line of text.split(/\r?\n/)) {
    const rec = line.slice(0, 6).trim().toUpperCase();
    if (rec === 'MODEL') {
      modelCount += 1;
      if (modelCount > 1) break;
      continue;
    }
    if (rec === 'ENDMDL') {
      if (modelCount >= 1) break;
      continue;
    }
    if (rec === 'HEADER') {
      const desc = line.slice(10, 50).trim();
      const idCode = line.slice(62, 66).trim();
      headerTitle = [idCode, desc].filter(Boolean).join(' · ');
      continue;
    }
    if (rec === 'TITLE') {
      const fragment = line.slice(10).trim();
      if (fragment) titleParts.push(fragment);
      continue;
    }
    if (rec === 'ATOM' || rec === 'HETATM') {
      if (line.length < 54) continue;
      const altLoc = line.length > 16 ? line[16] : ' ';
      if (altLoc !== ' ' && altLoc !== 'A' && altLoc !== '1') continue;

      const x = Number.parseFloat(line.slice(30, 38));
      const y = Number.parseFloat(line.slice(38, 46));
      const z = Number.parseFloat(line.slice(46, 54));
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;

      const rawSerial = Number.parseInt(line.slice(6, 11).trim(), 10);
      const serial = Number.isFinite(rawSerial) ? rawSerial : atoms.length + 1;
      const atomName = line.slice(12, 16).trim();
      const resName = line.slice(17, 20).trim() || 'UNK';
      const chain = (line[21] ?? '').trim() || 'A';
      const resSeq = line.slice(22, 26).trim() || '1';
      const rawElement = line.length >= 78 ? line.slice(76, 78).trim() : '';
      const element = normalizeElementSymbol(rawElement, atomName, resName);

      const idx = atoms.length;
      atoms.push({ serial, element, x, y, z, chain, resName, resSeq });
      if (!serialToIndex.has(serial)) serialToIndex.set(serial, idx);
      addPoint(boundsAcc, x, y, z);
      continue;
    }
    if (rec === 'CONECT') {
      const srcSerial = Number.parseInt(line.slice(6, 11).trim(), 10);
      if (!Number.isFinite(srcSerial)) continue;
      const a = serialToIndex.get(srcSerial);
      if (a === undefined) continue;
      for (let pos = 11; pos < Math.min(line.length, 31); pos += 5) {
        const dstSerial = Number.parseInt(line.slice(pos, pos + 5).trim(), 10);
        if (!Number.isFinite(dstSerial)) continue;
        const b = serialToIndex.get(dstSerial);
        if (b === undefined || b === a) continue;
        const key = a < b ? `${a}:${b}` : `${b}:${a}`;
        if (!bondKeys.has(key)) {
          bondKeys.add(key);
          explicitBonds.push({ a: Math.min(a, b), b: Math.max(a, b) });
        }
      }
    }
  }

  if (atoms.length === 0) {
    return { error: 'PDB 文件中未检测到有效的原子坐标记录。' };
  }

  const title = titleParts.join(' ').trim() || headerTitle || undefined;
  return finalizeMolecule('pdb', title, atoms, explicitBonds, boundsAcc);
}

function stripCifUncertainty(raw: string): number {
  const clean = raw.replace(/\(\d+\)\s*$/, '').trim();
  return Number.parseFloat(clean);
}

function tokenizeCif(text: string): string[] {
  const tokens: string[] = [];
  const len = text.length;
  let i = 0;

  while (i < len) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }
    if (ch === '#') {
      while (i < len && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === ';' && (i === 0 || text[i - 1] === '\n' || text[i - 1] === '\r')) {
      let end = i + 1;
      while (end < len) {
        if (text[end] === ';' && (text[end - 1] === '\n' || text[end - 1] === '\r')) break;
        end += 1;
      }
      tokens.push(text.slice(i + 1, end).trim());
      i = end + 1;
      continue;
    }
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      let end = i + 1;
      while (end < len) {
        if (text[end] === quote && (end + 1 >= len || /\s/.test(text[end + 1]))) break;
        end += 1;
      }
      tokens.push(text.slice(i + 1, end));
      i = end + 1;
      continue;
    }
    let end = i + 1;
    while (end < len && !/\s/.test(text[end])) end += 1;
    tokens.push(text.slice(i, end));
    i = end;
  }
  return tokens;
}

function isCifKeyword(token: string): boolean {
  const lower = token.toLowerCase();
  return lower === 'loop_'
    || lower === 'stop_'
    || lower === 'global_'
    || lower.startsWith('data_')
    || lower.startsWith('save_')
    || token.startsWith('_');
}

function cleanCifNull(value: string | undefined): string {
  if (!value || value === '.' || value === '?') return '';
  return value.trim();
}

function hasCifCoordinateColumns(headers: string[]): boolean {
  const hasCol = (...candidates: string[]): boolean =>
    candidates.some(c => headers.includes(c.toLowerCase()));
  const hasCart = hasCol('_atom_site.Cartn_x', '_atom_site_Cartn_x')
    && hasCol('_atom_site.Cartn_y', '_atom_site_Cartn_y')
    && hasCol('_atom_site.Cartn_z', '_atom_site_Cartn_z');
  const hasFract = hasCol('_atom_site.fract_x', '_atom_site_fract_x')
    && hasCol('_atom_site.fract_y', '_atom_site_fract_y')
    && hasCol('_atom_site.fract_z', '_atom_site_fract_z');
  return hasCart || hasFract;
}

export function parseCifStructure(text: string): ParsedMolecule | { error: string } {
  const tokens = tokenizeCif(text);
  const scalars = new Map<string, string>();
  let dataBlockId = '';
  let sawAtomSiteLoop = false;
  let atomHeaders: string[] = [];
  let atomRows: string[][] = [];

  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    const lower = token.toLowerCase();
    if (lower.startsWith('data_')) {
      if (!dataBlockId) dataBlockId = token.slice(5);
      i += 1;
      continue;
    }
    if (lower === 'loop_') {
      i += 1;
      const headers: string[] = [];
      while (i < tokens.length && tokens[i].startsWith('_')) {
        headers.push(tokens[i].toLowerCase());
        i += 1;
      }
      if (headers.length === 0) continue;
      if (headers.some(h => h.startsWith('_atom_site.') || h.startsWith('_atom_site_'))) {
        sawAtomSiteLoop = true;
      }
      const isCoordLoop = hasCifCoordinateColumns(headers);
      const rows: string[][] = [];
      while (i < tokens.length && !isCifKeyword(tokens[i])) {
        if (i + headers.length > tokens.length) break;
        if (isCoordLoop) {
          rows.push(tokens.slice(i, i + headers.length));
        }
        i += headers.length;
      }
      if (isCoordLoop && rows.length > 0 && atomRows.length === 0) {
        atomHeaders = headers;
        atomRows = rows;
      }
      continue;
    }
    if (token.startsWith('_') && i + 1 < tokens.length && !isCifKeyword(tokens[i + 1])) {
      scalars.set(lower, tokens[i + 1]);
      i += 2;
      continue;
    }
    i += 1;
  }

  if (atomHeaders.length === 0 || atomRows.length === 0) {
    return {
      error: sawAtomSiteLoop
        ? 'CIF 文件缺少笛卡尔坐标（Cartn_x/y/z）或晶体分数坐标（fract_x/y/z）。'
        : 'CIF 文件中未检测到 _atom_site 原子坐标表。',
    };
  }

  const colIndex = (...candidates: string[]): number => {
    for (const c of candidates) {
      const idx = atomHeaders.indexOf(c.toLowerCase());
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const cartXIdx = colIndex('_atom_site.Cartn_x', '_atom_site_Cartn_x');
  const cartYIdx = colIndex('_atom_site.Cartn_y', '_atom_site_Cartn_y');
  const cartZIdx = colIndex('_atom_site.Cartn_z', '_atom_site_Cartn_z');
  const fractXIdx = colIndex('_atom_site.fract_x', '_atom_site_fract_x');
  const fractYIdx = colIndex('_atom_site.fract_y', '_atom_site_fract_y');
  const fractZIdx = colIndex('_atom_site.fract_z', '_atom_site_fract_z');

  const hasCart = cartXIdx >= 0 && cartYIdx >= 0 && cartZIdx >= 0;
  const hasFract = fractXIdx >= 0 && fractYIdx >= 0 && fractZIdx >= 0;
  if (!hasCart && !hasFract) {
    return { error: 'CIF 文件缺少笛卡尔坐标（Cartn_x/y/z）或晶体分数坐标（fract_x/y/z）。' };
  }

  const cellA = stripCifUncertainty(scalars.get('_cell_length_a') ?? scalars.get('_cell.length_a') ?? '') || 1;
  const cellB = stripCifUncertainty(scalars.get('_cell_length_b') ?? scalars.get('_cell.length_b') ?? '') || 1;
  const cellC = stripCifUncertainty(scalars.get('_cell_length_c') ?? scalars.get('_cell.length_c') ?? '') || 1;
  const alpha = stripCifUncertainty(scalars.get('_cell_angle_alpha') ?? scalars.get('_cell.angle_alpha') ?? '') || 90;
  const beta = stripCifUncertainty(scalars.get('_cell_angle_beta') ?? scalars.get('_cell.angle_beta') ?? '') || 90;
  const gamma = stripCifUncertainty(scalars.get('_cell_angle_gamma') ?? scalars.get('_cell.angle_gamma') ?? '') || 90;

  const deg2rad = Math.PI / 180;
  const cosA = Math.cos(alpha * deg2rad);
  const cosB = Math.cos(beta * deg2rad);
  const cosG = Math.cos(gamma * deg2rad);
  const sinG = Math.sin(gamma * deg2rad) || 1;
  const vTerm = Math.sqrt(Math.max(1e-12, 1 - cosA * cosA - cosB * cosB - cosG * cosG + 2 * cosA * cosB * cosG));

  const symbolIdx = colIndex('_atom_site.type_symbol', '_atom_site_type_symbol');
  const labelIdx = colIndex('_atom_site.label_atom_id', '_atom_site.auth_atom_id', '_atom_site_label');
  const compIdx = colIndex('_atom_site.label_comp_id', '_atom_site.auth_comp_id', '_atom_site_comp_id');
  const chainIdx = colIndex('_atom_site.label_asym_id', '_atom_site.auth_asym_id', '_atom_site_asym_id');
  const seqIdx = colIndex('_atom_site.label_seq_id', '_atom_site.auth_seq_id', '_atom_site_seq_id');
  const altIdx = colIndex('_atom_site.label_alt_id', '_atom_site_label_alt_id');
  const modelIdx = colIndex('_atom_site.pdbx_PDB_model_num', '_atom_site_pdbx_PDB_model_num');
  const idIdx = colIndex('_atom_site.id', '_atom_site_id');

  const atoms: ParsedAtom[] = [];
  const boundsAcc = createBoundsAccumulator();

  for (const row of atomRows) {
    if (modelIdx >= 0) {
      const m = cleanCifNull(row[modelIdx]);
      if (m && m !== '1') continue;
    }
    if (altIdx >= 0) {
      const alt = cleanCifNull(row[altIdx]);
      if (alt && alt !== 'A' && alt !== '1') continue;
    }

    let x: number;
    let y: number;
    let z: number;
    if (hasCart) {
      x = stripCifUncertainty(row[cartXIdx] ?? '');
      y = stripCifUncertainty(row[cartYIdx] ?? '');
      z = stripCifUncertainty(row[cartZIdx] ?? '');
    } else {
      const fx = stripCifUncertainty(row[fractXIdx] ?? '');
      const fy = stripCifUncertainty(row[fractYIdx] ?? '');
      const fz = stripCifUncertainty(row[fractZIdx] ?? '');
      if (!Number.isFinite(fx) || !Number.isFinite(fy) || !Number.isFinite(fz)) continue;
      x = cellA * fx + cellB * cosG * fy + cellC * cosB * fz;
      y = cellB * sinG * fy + cellC * ((cosA - cosB * cosG) / sinG) * fz;
      z = cellC * (vTerm / sinG) * fz;
    }
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;

    const rawSym = symbolIdx >= 0 ? cleanCifNull(row[symbolIdx]) : '';
    const rawLabel = labelIdx >= 0 ? cleanCifNull(row[labelIdx]) : '';
    const resName = (compIdx >= 0 ? cleanCifNull(row[compIdx]) : '') || (hasFract && !hasCart ? 'XTAL' : 'UNK');
    const chain = (chainIdx >= 0 ? cleanCifNull(row[chainIdx]) : '') || 'A';
    const resSeq = (seqIdx >= 0 ? cleanCifNull(row[seqIdx]) : '') || '1';
    const rawId = idIdx >= 0 ? Number.parseInt(cleanCifNull(row[idIdx]), 10) : NaN;
    const serial = Number.isFinite(rawId) ? rawId : atoms.length + 1;
    const element = normalizeElementSymbol(rawSym, rawLabel, resName);

    atoms.push({ serial, element, x, y, z, chain, resName, resSeq });
    addPoint(boundsAcc, x, y, z);
  }

  if (atoms.length === 0) {
    return { error: 'CIF 文件中未检测到有效的原子坐标数据。' };
  }

  const title = cleanCifNull(
    scalars.get('_struct.title')
    ?? scalars.get('_chemical_name_common')
    ?? scalars.get('_chemical_name_systematic')
    ?? scalars.get('_publ_section_title')
    ?? scalars.get('_entry.id')
    ?? dataBlockId,
  ) || undefined;

  return finalizeMolecule('cif', title, atoms, [], boundsAcc);
}

export function parseMoleculeStructure(text: string, format: 'pdb' | 'cif'): ParsedMolecule | { error: string } {
  return format === 'pdb' ? parsePdbStructure(text) : parseCifStructure(text);
}

export function parsePdbSummary(text: string): Model3dSummaryMeta {
  const res = parsePdbStructure(text);
  if ('error' in res) {
    return { format: 'pdb', category: 'molecule', parseError: res.error };
  }
  return {
    format: 'pdb',
    category: 'molecule',
    ...(res.title ? { title: res.title } : {}),
    atomCount: res.atoms.length,
    bondCount: res.bonds.length,
    residueCount: res.residueCount,
    chains: res.chains,
    elements: res.elements,
    bounds: res.bounds,
    ...(res.truncated ? { truncated: res.truncated } : {}),
    ...(res.warning ? { warning: res.warning } : {}),
  };
}

export function parseCifSummary(text: string): Model3dSummaryMeta {
  const res = parseCifStructure(text);
  if ('error' in res) {
    return { format: 'cif', category: 'molecule', parseError: res.error };
  }
  return {
    format: 'cif',
    category: 'molecule',
    ...(res.title ? { title: res.title } : {}),
    atomCount: res.atoms.length,
    bondCount: res.bonds.length,
    residueCount: res.residueCount,
    chains: res.chains,
    elements: res.elements,
    bounds: res.bounds,
    ...(res.truncated ? { truncated: res.truncated } : {}),
    ...(res.warning ? { warning: res.warning } : {}),
  };
}

export function inspectModel3dBytes(
  name: string,
  mimeType: string,
  size: number,
  bytes: Uint8Array,
  truncated = false,
): Model3dSummaryMeta {
  const format = detectModel3dFormat(name, mimeType);
  if (!format) {
    return {
      format: 'obj',
      category: 'mesh',
      title: name,
      parseError: '不支持的 3D 模型文件格式。',
    };
  }
  const category = model3dCategoryForFormat(format);

  if (size > MODEL3D_MAX_FILE_BYTES) {
    return {
      format,
      category,
      title: name,
      oversized: true,
      parseError: '文件超过 50 MB 预览上限，请取回原文件查看。',
    };
  }

  if ((format === 'gltf' || format === 'obj' || format === 'pdb' || format === 'cif') && size > MODEL3D_MAX_TEXT_PARSE_BYTES) {
    return {
      format,
      category,
      title: name,
      oversized: true,
      parseError: '文本模型超过 32 MB 解析上限，请取回原文件查看。',
    };
  }

  if (truncated) {
    return {
      format,
      category,
      title: name,
      truncated: true,
      parseError: '模型文件超出读取上限，请取回原文件查看。',
    };
  }

  try {
    if (format === 'glb') return parseGlbSummary(bytes);
    if (format === 'stl') return parseStlSummary(bytes);
    const text = new TextDecoder('utf-8').decode(bytes);
    if (format === 'gltf') return parseGltfSummary(text);
    if (format === 'obj') return parseObjSummary(text);
    if (format === 'pdb') return parsePdbSummary(text);
    return parseCifSummary(text);
  } catch (caught) {
    return {
      format,
      category,
      title: name,
      parseError: caught instanceof Error && caught.message ? caught.message : '读取 3D 模型失败，请取回原文件查看。',
    };
  }
}

export async function inspectModel3dFile(file: File): Promise<Model3dSummaryMeta> {
  const format = detectModel3dFormat(file.name, file.type);
  if (!format) {
    return {
      format: 'obj',
      category: 'mesh',
      title: file.name,
      parseError: '不支持的 3D 模型文件格式。',
    };
  }
  const category = model3dCategoryForFormat(format);

  if (file.size > MODEL3D_MAX_FILE_BYTES) {
    return {
      format,
      category,
      title: file.name,
      oversized: true,
      parseError: '文件超过 50 MB 预览上限，请取回原文件查看。',
    };
  }

  if ((format === 'gltf' || format === 'obj' || format === 'pdb' || format === 'cif') && file.size > MODEL3D_MAX_TEXT_PARSE_BYTES) {
    return {
      format,
      category,
      title: file.name,
      oversized: true,
      parseError: '文本模型超过 32 MB 解析上限，请取回原文件查看。',
    };
  }

  try {
    const buffer = await file.arrayBuffer();
    return inspectModel3dBytes(file.name, file.type, file.size, new Uint8Array(buffer));
  } catch (caught) {
    return {
      format,
      category,
      title: file.name,
      parseError: caught instanceof Error && caught.message ? caught.message : '读取 3D 模型失败，请取回原文件查看。',
    };
  }
}
