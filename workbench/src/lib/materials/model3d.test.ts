import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { classifyImportedFile } from '../canvas-material-import.ts';
import { decodeGraph } from '../model.ts';
import { summarizeMaterialContext } from './context-summary.ts';
import {
  MODEL3D_MAX_FILE_BYTES,
  inspectModel3dFile,
  parseCifSummary,
  parseGlbSummary,
  parseGltfSummary,
  parseMoleculeStructure,
  parseObjSummary,
  parsePdbSummary,
  parseStlSummary,
} from './model3d-parser.ts';
import { folderMaterialPlugin } from './plugins/folder.ts';
import { model3dMaterialPlugin } from './plugins/model3d.ts';
import type { MaterialEntry } from './types.ts';
import { createDefaultMaterialPluginRegistry } from './registry.ts';

function buildMinimalGlb(): Uint8Array {
  // Triangle vertices (0,0,0), (1,0,0), (0,2,0) => 36 bytes
  const bin = new Uint8Array(36);
  const binView = new DataView(bin.buffer);
  binView.setFloat32(0, 0, true);
  binView.setFloat32(4, 0, true);
  binView.setFloat32(8, 0, true);
  binView.setFloat32(12, 1, true);
  binView.setFloat32(16, 0, true);
  binView.setFloat32(20, 0, true);
  binView.setFloat32(24, 0, true);
  binView.setFloat32(28, 2, true);
  binView.setFloat32(32, 0, true);

  const jsonObj = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: 36 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 2, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  };
  const jsonRaw = new TextEncoder().encode(JSON.stringify(jsonObj));
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunkLen = jsonRaw.length + jsonPad;
  const totalLen = 12 + 8 + jsonChunkLen + 8 + bin.length;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLen, true);
  view.setUint32(12, jsonChunkLen, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonRaw, 20);
  out.fill(0x20, 20 + jsonRaw.length, 20 + jsonChunkLen);
  const binHeaderOff = 20 + jsonChunkLen;
  view.setUint32(binHeaderOff, bin.length, true);
  view.setUint32(binHeaderOff + 4, 0x004e4942, true);
  out.set(bin, binHeaderOff + 8);
  return out;
}

function buildMinimalBinaryStl(triangles: Array<[[number, number, number], [number, number, number], [number, number, number]]>): Uint8Array {
  const bytes = new Uint8Array(84 + triangles.length * 50);
  const view = new DataView(bytes.buffer);
  view.setUint32(80, triangles.length, true);
  for (let i = 0; i < triangles.length; i++) {
    const base = 84 + i * 50;
    for (let v = 0; v < 3; v++) {
      view.setFloat32(base + 12 + v * 12, triangles[i][v][0], true);
      view.setFloat32(base + 16 + v * 12, triangles[i][v][1], true);
      view.setFloat32(base + 20 + v * 12, triangles[i][v][2], true);
    }
  }
  return bytes;
}

test('MaterialPluginRegistry and classifyImportedFile match all 6 3D formats even with text/plain MIME', () => {
  const registry = createDefaultMaterialPluginRegistry();
  for (const ext of ['glb', 'gltf', 'obj', 'stl', 'pdb', 'cif', 'GLB', 'PDB', 'CIF']) {
    const name = `sample.${ext}`;
    assert.equal(registry.resolve({ name, mimeType: 'text/plain' }).id, 'model3d');
    assert.equal(classifyImportedFile(name, 'text/plain'), 'model3d');
  }
  assert.equal(registry.resolve({ name: 'readme.txt', mimeType: 'text/plain' }).id, 'text');
});

test('parseGlbSummary and parseGltfSummary extract mesh/vertex/triangle/bounds and fail closed on external/Draco/corrupt inputs', () => {
  const glbMeta = parseGlbSummary(buildMinimalGlb());
  assert.equal(glbMeta.parseError, undefined);
  assert.equal(glbMeta.format, 'glb');
  assert.equal(glbMeta.category, 'mesh');
  assert.equal(glbMeta.meshCount, 1);
  assert.equal(glbMeta.vertexCount, 3);
  assert.equal(glbMeta.faceCount, 1);
  assert.deepEqual(glbMeta.bounds?.size, [1, 2, 0]);

  const badGlb = parseGlbSummary(new Uint8Array([0x00, 0x01, 0x02, 0x03]));
  assert.ok(badGlb.parseError);

  const gltfEmbedded = parseGltfSummary(JSON.stringify({
    asset: { version: '2.0' },
    buffers: [{ uri: 'data:application/octet-stream;base64,AAAA', byteLength: 3 }],
    images: [{ uri: 'textures/albedo.png' }],
    accessors: [{ count: 6, min: [-1, 0, 0], max: [1, 3, 2] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  }));
  assert.equal(gltfEmbedded.parseError, undefined);
  assert.equal(gltfEmbedded.vertexCount, 6);
  assert.equal(gltfEmbedded.faceCount, 2);
  assert.ok(gltfEmbedded.warning?.includes('外部贴图'));

  const gltfExternalBin = parseGltfSummary(JSON.stringify({
    asset: { version: '2.0' },
    buffers: [{ uri: 'scene.bin', byteLength: 128 }],
    accessors: [{ count: 3 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  }));
  assert.match(gltfExternalBin.parseError ?? '', /外部二进制缓冲区/);

  const gltfDraco = parseGltfSummary(JSON.stringify({
    asset: { version: '2.0' },
    extensionsRequired: ['KHR_draco_mesh_compression'],
    accessors: [{ count: 3 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  }));
  assert.match(gltfDraco.parseError ?? '', /Draco/);
});

test('parseObjSummary and parseStlSummary (ASCII + binary) handle valid meshes and prevent OOM/corrupt traps', () => {
  const objMeta = parseObjSummary([
    'o Cube',
    'v 0 0 0',
    'v 2 0 0',
    'v 2 3 0',
    'v 0 3 0',
    'f 1 2 3 4',
  ].join('\n'));
  assert.equal(objMeta.parseError, undefined);
  assert.equal(objMeta.meshCount, 1);
  assert.equal(objMeta.vertexCount, 4);
  assert.equal(objMeta.faceCount, 2);
  assert.deepEqual(objMeta.bounds?.size, [2, 3, 0]);

  assert.ok(parseObjSummary('# empty obj\nv 0 0 0').parseError);

  const asciiStl = parseStlSummary(new TextEncoder().encode([
    'solid tri',
    '  facet normal 0 0 1',
    '    outer loop',
    '      vertex 0 0 0',
    '      vertex 1 0 0',
    '      vertex 0 1 1',
    '    endloop',
    '  endfacet',
    'endsolid tri',
  ].join('\n')));
  assert.equal(asciiStl.parseError, undefined);
  assert.equal(asciiStl.faceCount, 1);
  assert.equal(asciiStl.vertexCount, 3);
  assert.deepEqual(asciiStl.bounds?.size, [1, 1, 1]);

  const binStl = parseStlSummary(buildMinimalBinaryStl([
    [[0, 0, 0], [4, 0, 0], [0, 5, 0]],
    [[0, 0, 0], [0, 5, 0], [0, 0, 6]],
  ]));
  assert.equal(binStl.parseError, undefined);
  assert.equal(binStl.faceCount, 2);
  assert.equal(binStl.vertexCount, 6);
  assert.deepEqual(binStl.bounds?.size, [4, 5, 6]);

  // OOM / truncated binary STL trap: declares 0xffffffff faces in 84 bytes
  const oomStl = new Uint8Array(84);
  new DataView(oomStl.buffer).setUint32(80, 0xffffffff, true);
  assert.match(parseStlSummary(oomStl).parseError ?? '', /长度与三角面数不匹配/);
});

test('parsePdbSummary and parseCifSummary parse mmCIF, fractional crystal CIF, MODEL/CONECT, and fail on empty structures', () => {
  const pdbText = [
    'HEADER    TEST PEPTIDE                            27-NOV-26   1TST',
    'TITLE     ALANINE DIPEPTIDE',
    'MODEL        1',
    'ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00 10.00           N',
    'ATOM      2  CA  ALA A   1       1.458   0.000   0.000  1.00 10.00           C',
    'ATOM      2  CA BALA A   1       9.999   9.999   9.999  0.50 10.00           C',
    'ATOM      3  C   ALA A   1       2.009   1.420   0.000  1.00 10.00           C',
    'CONECT    1    2  999',
    'CONECT    2    3',
    'ENDMDL',
    'MODEL        2',
    'ATOM      4  O   ALA A   1       5.000   5.000   5.000  1.00 10.00           O',
    'ENDMDL',
  ].join('\n');
  const pdbMeta = parsePdbSummary(pdbText);
  assert.equal(pdbMeta.parseError, undefined);
  assert.equal(pdbMeta.category, 'molecule');
  assert.equal(pdbMeta.title, 'ALANINE DIPEPTIDE');
  assert.equal(pdbMeta.atomCount, 3);
  assert.equal(pdbMeta.residueCount, 1);
  assert.deepEqual(pdbMeta.chains, ['A']);
  assert.deepEqual(pdbMeta.elements, ['N', 'C']);
  assert.equal(pdbMeta.bondCount, 2);

  const mmcifText = [
    'data_1ABC',
    "_struct.title 'Synthetic Dimer'",
    'loop_',
    '_atom_site.group_PDB',
    '_atom_site.id',
    '_atom_site.type_symbol',
    '_atom_site.label_atom_id',
    '_atom_site.label_comp_id',
    '_atom_site.label_asym_id',
    '_atom_site.label_seq_id',
    '_atom_site.Cartn_x',
    '_atom_site.Cartn_y',
    '_atom_site.Cartn_z',
    'ATOM 1 C CA GLY A 1 0.0 0.0 0.0',
    'ATOM 2 O O  GLY A 1 1.2 0.0 0.0',
    'ATOM 3 N N  SER B 2 0.0 3.0 0.0',
  ].join('\n');
  const mmcifMeta = parseCifSummary(mmcifText);
  assert.equal(mmcifMeta.parseError, undefined);
  assert.equal(mmcifMeta.title, 'Synthetic Dimer');
  assert.equal(mmcifMeta.atomCount, 3);
  assert.equal(mmcifMeta.residueCount, 2);
  assert.deepEqual(mmcifMeta.chains, ['A', 'B']);
  assert.equal(mmcifMeta.bondCount, 1);

  const xtalCifText = [
    'data_SiO2',
    '_chemical_name_common Quartz',
    '_cell_length_a 4.913(2)',
    '_cell_length_b 4.913(2)',
    '_cell_length_c 5.405(3)',
    '_cell_angle_alpha 90',
    '_cell_angle_beta 90',
    '_cell_angle_gamma 120',
    'loop_',
    '_atom_site_label',
    '_atom_site_type_symbol',
    '_atom_site_fract_x',
    '_atom_site_fract_y',
    '_atom_site_fract_z',
    'Si1 Si 0.4697(1) 0.0000 0.0000',
    'O1 O 0.4135(3) 0.2669(3) 0.1191(2)',
  ].join('\n');
  const xtalParsed = parseMoleculeStructure(xtalCifText, 'cif');
  assert.ok(!('error' in xtalParsed));
  assert.equal(xtalParsed.title, 'Quartz');
  assert.equal(xtalParsed.atoms.length, 2);
  assert.ok(Math.abs(xtalParsed.atoms[0].x - 4.913 * 0.4697) < 0.01);
  assert.equal(xtalParsed.bonds.length, 1);

  assert.ok(parsePdbSummary('REMARK empty').parseError);
  assert.ok(parseCifSummary('data_empty\n_entry.id EMPTY').parseError);
});

test('parseCifSummary skips leading _atom_site_aniso_* loop and parses subsequent _atom_site_fract_x/y/z coordinate loop', () => {
  const anisoFirstCif = [
    'data_SiO2_aniso',
    '_chemical_name_common QuartzAniso',
    '_cell_length_a 4.913',
    '_cell_length_b 4.913',
    '_cell_length_c 5.405',
    '_cell_angle_alpha 90',
    '_cell_angle_beta 90',
    '_cell_angle_gamma 120',
    'loop_',
    '_atom_site_aniso_label',
    '_atom_site_aniso_U_11',
    '_atom_site_aniso_U_22',
    'Si1 0.005 0.005',
    'O1 0.011 0.012',
    'loop_',
    '_atom_site_label',
    '_atom_site_type_symbol',
    '_atom_site_fract_x',
    '_atom_site_fract_y',
    '_atom_site_fract_z',
    'Si1 Si 0.4697 0.0000 0.0000',
    'O1 O 0.4135 0.2669 0.1191',
  ].join('\n');

  const meta = parseCifSummary(anisoFirstCif);
  assert.equal(meta.parseError, undefined);
  assert.equal(meta.title, 'QuartzAniso');
  assert.equal(meta.atomCount, 2);
  assert.deepEqual(meta.elements, ['Si', 'O']);
  assert.equal(meta.bondCount, 1);

  const parsed = parseMoleculeStructure(anisoFirstCif, 'cif');
  assert.ok(!('error' in parsed));
  assert.equal(parsed.atoms.length, 2);
  assert.ok(Math.abs(parsed.atoms[0].x - 4.913 * 0.4697) < 0.01);
});

test('inspectModel3dFile rejects >50 MB files before reading bytes', async () => {
  const oversizedFile = {
    name: 'huge.glb',
    type: 'model/gltf-binary',
    size: MODEL3D_MAX_FILE_BYTES + 1024,
    arrayBuffer() {
      throw new Error('must not read oversized file into memory');
    },
  } as unknown as File;

  const meta = await inspectModel3dFile(oversizedFile);
  assert.equal(meta.oversized, true);
  assert.match(meta.parseError ?? '', /50 MB/);
});

test('formatReference emits @path + structured 3D summary for standalone and folder entries, and context summary classifies as file', async () => {
  const glbFile = new File([new Uint8Array(buildMinimalGlb()).buffer], 'tri mesh.glb', { type: 'model/gltf-binary' });
  const summary = await model3dMaterialPlugin.extractSummary({ file: glbFile });
  assert.equal(summary.kind, 'model3d');
  assert.equal(summary.model3d?.faceCount, 1);

  const node = decodeGraph({
    nodes: [{
      id: 'm3-1',
      position: { x: 0, y: 0 },
      data: {
        kind: 'file',
        question: 'tri mesh.glb',
        attachments: [{ name: 'tri mesh.glb' }],
        workspacePath: 'assets/tri mesh.glb',
        workspacePathStatus: 'matched',
        materialPreview: {
          kind: 'model3d',
          title: 'tri mesh.glb',
          size: glbFile.size,
          model3d: summary.model3d,
        },
        researchFile: {
          version: 1,
          kind: 'local-file',
          handleId: 'h-1',
          name: 'tri mesh.glb',
          size: glbFile.size,
          mode: 'copy',
          selectedColumns: [],
        },
      },
    }],
  })!.nodes[0];

  const formatted = model3dMaterialPlugin.formatReference(node, { workspaceBound: true });
  assert.equal(formatted.mention, '@"assets/tri mesh.glb"');
  assert.match(formatted.summary, /3D 模型 tri mesh\.glb（GLB）/);
  assert.match(formatted.summary, /顶点 3/);
  assert.match(formatted.summary, /三角面 1/);

  const ctxSummary = summarizeMaterialContext({ scope: 'used', sourceIds: ['m3-1'], nodes: [node] });
  assert.equal(ctxSummary.counts.file, 1);
  assert.equal(ctxSummary.caption, '本轮引用了 1 份文件');

  const pdbMeta = parsePdbSummary([
    'TITLE     TEST MOL',
    'ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00 10.00           N',
    'ATOM      2  CA  ALA A   1       1.450   0.000   0.000  1.00 10.00           C',
  ].join('\n'));
  const folderNode = decodeGraph({
    nodes: [{
      id: 'folder-3d',
      position: { x: 0, y: 0 },
      data: {
        kind: 'file',
        question: 'structures',
        attachments: [{ name: 'structures/ala.pdb' }],
        workspacePath: 'data/structures',
        workspacePathStatus: 'matched',
        entries: [{
          id: 'e-pdb',
          name: 'ala.pdb',
          path: 'structures/ala.pdb',
          kind: 'model3d',
          size: 512,
          handleId: 'h-pdb',
          model3d: pdbMeta,
        }],
        materialPreview: { kind: 'folder', title: 'structures' },
      },
    }],
  })!.nodes[0];

  const folderRef = folderMaterialPlugin.formatReference(folderNode, {
    workspaceBound: true,
    activeEntry: (folderNode.data.entries as MaterialEntry[])[0],
  });
  assert.equal(folderRef.mention, '@data/structures/');
  assert.match(folderRef.summary, /@data\/structures\/ala\.pdb/);
  assert.match(folderRef.summary, /分子结构 ala\.pdb（PDB）/);
  assert.match(folderRef.summary, /原子 2 个/);
});

test('main-bundle 3D modules contain zero static three imports', async () => {
  for (const rel of [
    './model3d-parser.ts',
    './plugins/model3d.ts',
    '../../canvas/materials/Model3dPreviewView.tsx',
    '../generative-surface/Viewport3DBlock.tsx',
  ]) {
    const src = await readFile(new URL(rel, import.meta.url), 'utf8');
    assert.equal(/\bfrom\s+['"]three(?:\/|['"])/.test(src), false, `${rel} must not statically import three`);
  }
});
