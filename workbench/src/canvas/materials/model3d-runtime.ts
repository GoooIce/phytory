import {
  AmbientLight,
  Box3,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  HemisphereLight,
  InstancedMesh,
  LineBasicMaterial,
  LineSegments,
  LoadingManager,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  SphereGeometry,
  SRGBColorSpace,
  Texture,
  Vector3,
  WebGLRenderer,
  type Material,
  type Object3D,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import {
  MODEL3D_MAX_RENDER_ATOMS,
  MODEL3D_MAX_TRIANGLES,
  MODEL3D_MAX_VERTICES,
  inspectModel3dFile,
  parseMoleculeStructure,
  type Model3dFormat,
  type Model3dSummaryMeta,
  type ParsedMolecule,
} from '../../lib/materials/model3d-parser.ts';

export type Model3dViewMode = 'compact' | 'expanded' | 'fullscreen';

export interface MountModel3dOptions {
  file: File;
  name: string;
  format: Model3dFormat;
  viewMode: Model3dViewMode;
  meta?: Model3dSummaryMeta;
  onWarning?: (message: string) => void;
  onError?: (message: string) => void;
  onFallback?: (message: string) => void;
}

export interface Model3dViewerHandle {
  resetView(): void;
  updateViewMode(mode: Model3dViewMode): void;
  dispose(): void;
}

const TRANSPARENT_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const CPK_COLORS: Record<string, number> = {
  H: 0xf8fafc,
  C: 0x334155,
  N: 0x2563eb,
  O: 0xdc2626,
  S: 0xeab308,
  P: 0xf97316,
  F: 0x22c55e,
  CL: 0x16a34a,
  BR: 0x991b1b,
  I: 0x7e22ce,
  FE: 0xb45309,
  MG: 0x10b981,
  ZN: 0x64748b,
  CA: 0x06b6d4,
  NA: 0x6366f1,
  K: 0x8b5cf6,
};

const ATOM_DISPLAY_RADII: Record<string, number> = {
  H: 0.28,
  C: 0.42,
  N: 0.41,
  O: 0.4,
  S: 0.52,
  P: 0.52,
  F: 0.36,
  CL: 0.48,
  BR: 0.54,
  I: 0.58,
};

function disposeTexture(texture: unknown): void {
  if (!(texture instanceof Texture)) return;
  const img = (texture.source?.data ?? null) as { close?: () => void } | null;
  texture.dispose();
  if (img && typeof img.close === 'function') {
    try {
      img.close();
    } catch {
      // Ignore already-closed ImageBitmap.
    }
  }
}

function disposeMaterial(material: Material): void {
  const record = material as unknown as Record<string, unknown>;
  for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap', 'envMap']) {
    disposeTexture(record[key]);
  }
  material.dispose();
}

function disposeObjectTree(root: Object3D): void {
  root.traverse(obj => {
    const meshLike = obj as { geometry?: BufferGeometry; material?: Material | Material[] };
    if (meshLike.geometry && typeof meshLike.geometry.dispose === 'function') {
      meshLike.geometry.dispose();
    }
    if (Array.isArray(meshLike.material)) {
      for (const mat of meshLike.material) disposeMaterial(mat);
    } else if (meshLike.material && typeof meshLike.material.dispose === 'function') {
      disposeMaterial(meshLike.material);
    }
  });
}

function buildMoleculeGroup(mol: ParsedMolecule): { group: Group; points: Array<[number, number, number]> } {
  const group = new Group();
  const total = mol.atoms.length;
  const stride = total > MODEL3D_MAX_RENDER_ATOMS ? Math.ceil(total / MODEL3D_MAX_RENDER_ATOMS) : 1;
  const sampledIndices: number[] = [];
  for (let i = 0; i < total; i += stride) sampledIndices.push(i);

  const sphereGeo = new SphereGeometry(1, 16, 12);
  const atomMat = new MeshStandardMaterial({ roughness: 0.42, metalness: 0.08 });
  const instanced = new InstancedMesh(sphereGeo, atomMat, sampledIndices.length);
  const matrix = new Matrix4();
  const color = new Color();
  const scale = new Vector3();
  const pos = new Vector3();
  const points: Array<[number, number, number]> = [];

  for (let idx = 0; idx < sampledIndices.length; idx++) {
    const atom = mol.atoms[sampledIndices[idx]];
    const key = atom.element.toUpperCase();
    const r = ATOM_DISPLAY_RADII[key] ?? 0.46;
    pos.set(atom.x, atom.y, atom.z);
    scale.set(r, r, r);
    matrix.makeTranslation(pos.x, pos.y, pos.z);
    matrix.scale(scale);
    instanced.setMatrixAt(idx, matrix);
    color.setHex(CPK_COLORS[key] ?? 0x7c3aed);
    instanced.setColorAt(idx, color);
    if (idx % Math.max(1, Math.floor(sampledIndices.length / 400)) === 0) {
      points.push([atom.x, atom.y, atom.z]);
    }
  }
  instanced.instanceMatrix.needsUpdate = true;
  if (instanced.instanceColor) instanced.instanceColor.needsUpdate = true;
  group.add(instanced);

  if (stride === 1 && mol.bonds.length > 0) {
    const positions = new Float32Array(mol.bonds.length * 6);
    for (let i = 0; i < mol.bonds.length; i++) {
      const bond = mol.bonds[i];
      const a = mol.atoms[bond.a];
      const b = mol.atoms[bond.b];
      const base = i * 6;
      positions[base] = a.x;
      positions[base + 1] = a.y;
      positions[base + 2] = a.z;
      positions[base + 3] = b.x;
      positions[base + 4] = b.y;
      positions[base + 5] = b.z;
    }
    const bondGeo = new BufferGeometry();
    bondGeo.setAttribute('position', new Float32BufferAttribute(positions, 3));
    const bondMat = new LineBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.85 });
    group.add(new LineSegments(bondGeo, bondMat));
  }

  return { group, points };
}

function samplePointsFromGroup(root: Object3D): Array<[number, number, number]> {
  const pts: Array<[number, number, number]> = [];
  root.traverse(obj => {
    const mesh = obj as Mesh;
    const pos = mesh.geometry?.getAttribute?.('position');
    if (!pos) return;
    const step = Math.max(1, Math.floor(pos.count / 240));
    for (let i = 0; i < pos.count && pts.length < 600; i += step) {
      pts.push([pos.getX(i), pos.getY(i), pos.getZ(i)]);
    }
  });
  return pts;
}

function draw2dFallback(
  canvas: HTMLCanvasElement,
  points: Array<[number, number, number]>,
  meta: Model3dSummaryMeta,
): void {
  const ctx2d = canvas.getContext('2d');
  if (!ctx2d) return;
  const width = Math.max(1, canvas.width);
  const height = Math.max(1, canvas.height);
  ctx2d.clearRect(0, 0, width, height);

  ctx2d.fillStyle = '#f1f5f9';
  ctx2d.fillRect(0, 0, width, height);

  const bounds = meta.bounds;
  const cx = bounds ? (bounds.min[0] + bounds.max[0]) * 0.5 : 0;
  const cy = bounds ? (bounds.min[1] + bounds.max[1]) * 0.5 : 0;
  const cz = bounds ? (bounds.min[2] + bounds.max[2]) * 0.5 : 0;
  const maxDim = bounds ? Math.max(1e-3, ...bounds.size) : 2;
  const scale = (Math.min(width, height) * 0.55) / maxDim;

  const project = (x: number, y: number, z: number): [number, number] => {
    const dx = x - cx;
    const dy = y - cy;
    const dz = z - cz;
    const rx = dx * 0.86 - dz * 0.5;
    const ry = dy * 0.88 + (dx * 0.5 + dz * 0.86) * 0.32;
    return [width * 0.5 + rx * scale, height * 0.5 - ry * scale];
  };

  if (bounds) {
    const [x0, y0, z0] = bounds.min;
    const [x1, y1, z1] = bounds.max;
    const corners: Array<[number, number, number]> = [
      [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
      [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
    ];
    const edges: Array<[number, number]> = [
      [0, 1], [1, 2], [2, 3], [3, 0],
      [4, 5], [5, 6], [6, 7], [7, 4],
      [0, 4], [1, 5], [2, 6], [3, 7],
    ];
    const proj = corners.map(([x, y, z]) => project(x, y, z));
    ctx2d.strokeStyle = '#94a3b8';
    ctx2d.lineWidth = 1;
    ctx2d.beginPath();
    for (const [a, b] of edges) {
      ctx2d.moveTo(proj[a][0], proj[a][1]);
      ctx2d.lineTo(proj[b][0], proj[b][1]);
    }
    ctx2d.stroke();
  }

  ctx2d.fillStyle = '#4f46e5';
  for (const [x, y, z] of points) {
    const [px, py] = project(x, y, z);
    ctx2d.beginPath();
    ctx2d.arc(px, py, 2.2, 0, Math.PI * 2);
    ctx2d.fill();
  }
}

function hasWebGLSupport(): boolean {
  try {
    const probe = document.createElement('canvas');
    return Boolean(probe.getContext('webgl2') || probe.getContext('webgl'));
  } catch {
    return false;
  }
}

const NOOP_HANDLE: Model3dViewerHandle = {
  resetView() {},
  updateViewMode() {},
  dispose() {},
};

export async function mountModel3dViewer(
  container: HTMLElement,
  options: MountModel3dOptions,
): Promise<Model3dViewerHandle> {
  const meta = options.meta ?? await inspectModel3dFile(options.file);
  if (meta.parseError || meta.oversized) {
    options.onError?.(meta.parseError ?? '文件无法在线预览，请取回原文件查看。');
    return NOOP_HANDLE;
  }
  if (meta.category === 'mesh' && ((meta.faceCount ?? 0) > MODEL3D_MAX_TRIANGLES || (meta.vertexCount ?? 0) > MODEL3D_MAX_VERTICES)) {
    options.onWarning?.(meta.warning ?? '模型面数过多，已跳过 3D 渲染以保护页面流畅。');
    return NOOP_HANDLE;
  }
  if (meta.warning) {
    options.onWarning?.(meta.warning);
  }

  let rootGroup = new Group();
  let fallbackPoints: Array<[number, number, number]> = [];
  const buffer = await options.file.arrayBuffer();
  const bytes = new Uint8Array(buffer);

  if (options.format === 'glb' || options.format === 'gltf') {
    const manager = new LoadingManager();
    manager.setURLModifier(url => {
      const trimmed = url.trim();
      if (/^(?:data|blob):/i.test(trimmed)) return url;
      return TRANSPARENT_PNG_DATA_URI;
    });
    const loader = new GLTFLoader(manager);
    const gltf = await loader.parseAsync(buffer, '');
    rootGroup.add(gltf.scene);
    fallbackPoints = samplePointsFromGroup(rootGroup);
  } else if (options.format === 'obj') {
    const text = new TextDecoder('utf-8').decode(bytes);
    const obj = new OBJLoader().parse(text);
    obj.traverse(child => {
      if (child instanceof Mesh && !child.material) {
        child.material = new MeshStandardMaterial({
          color: 0xcbd5e1,
          roughness: 0.55,
          metalness: 0.12,
          side: DoubleSide,
        });
      }
    });
    rootGroup.add(obj);
    fallbackPoints = samplePointsFromGroup(rootGroup);
  } else if (options.format === 'stl') {
    const geometry = new STLLoader().parse(buffer);
    geometry.computeVertexNormals();
    const material = new MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.45,
      metalness: 0.18,
      side: DoubleSide,
    });
    rootGroup.add(new Mesh(geometry, material));
    fallbackPoints = samplePointsFromGroup(rootGroup);
  } else {
    const text = new TextDecoder('utf-8').decode(bytes);
    const parsed = parseMoleculeStructure(text, options.format);
    if ('error' in parsed) {
      options.onError?.(parsed.error);
      return NOOP_HANDLE;
    }
    const built = buildMoleculeGroup(parsed);
    rootGroup = built.group;
    fallbackPoints = built.points;
  }

  let canvas = document.createElement('canvas');
  canvas.className = 'wb-model3d-canvas';
  canvas.setAttribute('data-model3d-canvas', '');
  container.replaceChildren(canvas);

  const syncCanvas2dFallback = () => {
    const width = Math.max(240, Math.floor(container.clientWidth || 420));
    const height = Math.max(180, Math.floor(container.clientHeight || 260));
    canvas.width = width;
    canvas.height = height;
    draw2dFallback(canvas, fallbackPoints, meta);
  };

  let renderer: WebGLRenderer | null = null;
  if (hasWebGLSupport()) {
    try {
      renderer = new WebGLRenderer({
        canvas,
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
      });
    } catch {
      renderer = null;
    }
  }

  if (!renderer) {
    disposeObjectTree(rootGroup);
    options.onFallback?.('当前浏览器环境不支持 WebGL，已切换为 2D 轮廓预览（可取回原文件查看完整模型）。');
    syncCanvas2dFallback();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncCanvas2dFallback) : null;
    ro?.observe(container);
    return {
      resetView() { syncCanvas2dFallback(); },
      updateViewMode() { syncCanvas2dFallback(); },
      dispose() {
        ro?.disconnect();
        canvas.remove();
      },
    };
  }

  renderer.outputColorSpace = SRGBColorSpace;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  const scene = new Scene();
  scene.add(new AmbientLight(0xffffff, 0.85));
  scene.add(new HemisphereLight(0xf8fafc, 0x94a3b8, 0.65));
  const keyLight = new DirectionalLight(0xffffff, 1.15);
  keyLight.position.set(5, 8, 6);
  scene.add(keyLight);
  const fillLight = new DirectionalLight(0xe2e8f0, 0.5);
  fillLight.position.set(-6, -4, -5);
  scene.add(fillLight);

  const box = new Box3().setFromObject(rootGroup);
  const center = new Vector3();
  const size = new Vector3();
  if (!box.isEmpty()) {
    box.getCenter(center);
    box.getSize(size);
    rootGroup.position.sub(center);
  } else {
    size.set(2, 2, 2);
  }
  scene.add(rootGroup);

  const radius = Math.max(0.5, size.length() * 0.5);
  const initialWidth = Math.max(240, container.clientWidth || 420);
  const initialHeight = Math.max(180, container.clientHeight || 260);
  const camera = new PerspectiveCamera(42, initialWidth / initialHeight, Math.max(0.01, radius / 500), Math.max(2000, radius * 120));
  const initialCameraPos = new Vector3(radius * 1.45, radius * 1.05, radius * 1.85);
  camera.position.copy(initialCameraPos);
  camera.lookAt(0, 0, 0);
  renderer.setSize(initialWidth, initialHeight, false);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enableRotate = true;
  controls.enablePan = true;

  let currentMode: Model3dViewMode = options.viewMode;
  controls.enableZoom = currentMode !== 'compact';

  const onWheelCapture = (event: WheelEvent) => {
    controls.enableZoom = !(event.ctrlKey || event.metaKey) && currentMode !== 'compact';
  };
  const onWheelBubble = () => {
    controls.enableZoom = currentMode !== 'compact';
  };
  container.addEventListener('wheel', onWheelCapture, { capture: true, passive: true });
  container.addEventListener('wheel', onWheelBubble, { capture: false, passive: true });

  let rafId = 0;
  let disposed = false;
  let contextLost = false;
  let webglResourcesDisposed = false;

  const resize = () => {
    if (disposed) return;
    if (contextLost) {
      syncCanvas2dFallback();
      return;
    }
    if (!renderer) return;
    const w = Math.max(120, Math.floor(container.clientWidth || initialWidth));
    const h = Math.max(120, Math.floor(container.clientHeight || initialHeight));
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  };
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
  ro?.observe(container);

  const tick = () => {
    if (disposed || contextLost || !renderer) return;
    controls.update();
    renderer.render(scene, camera);
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);

  const disposeWebglResources = () => {
    if (webglResourcesDisposed) return;
    webglResourcesDisposed = true;
    container.removeEventListener('wheel', onWheelCapture, { capture: true });
    container.removeEventListener('wheel', onWheelBubble, { capture: false });
    canvas.removeEventListener('webglcontextlost', onContextLost);
    controls.dispose();
    disposeObjectTree(rootGroup);
    renderer?.dispose();
    renderer = null;
  };

  const onContextLost = (event: Event) => {
    event.preventDefault();
    if (disposed || contextLost) return;
    contextLost = true;
    cancelAnimationFrame(rafId);
    rafId = 0;
    disposeWebglResources();
    options.onFallback?.('WebGL 渲染上下文已丢失，已切换为 2D 轮廓预览。');
    const fallbackCanvas = document.createElement('canvas');
    fallbackCanvas.className = 'wb-model3d-canvas';
    fallbackCanvas.setAttribute('data-model3d-canvas', '');
    canvas.replaceWith(fallbackCanvas);
    canvas = fallbackCanvas;
    syncCanvas2dFallback();
  };
  canvas.addEventListener('webglcontextlost', onContextLost);

  return {
    resetView() {
      if (disposed) return;
      if (contextLost) {
        syncCanvas2dFallback();
        return;
      }
      camera.position.copy(initialCameraPos);
      controls.target.set(0, 0, 0);
      controls.update();
    },
    updateViewMode(mode: Model3dViewMode) {
      if (disposed) return;
      currentMode = mode;
      if (contextLost) {
        syncCanvas2dFallback();
        return;
      }
      controls.enableZoom = mode !== 'compact';
      resize();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(rafId);
      rafId = 0;
      ro?.disconnect();
      disposeWebglResources();
      canvas.remove();
    },
  };
}
