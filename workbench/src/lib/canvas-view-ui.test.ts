import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Public React props are rendered without a DOM, server, host or agent call.
const directory = await mkdtemp(join(tmpdir(), 'canvas-view-ui-'));
after(() => rm(directory, { recursive: true, force: true }));
const compiled = await build({
  stdin: { contents: `
    import React from 'react';
    import {renderToStaticMarkup} from 'react-dom/server';
    import {EvidenceSpecimen} from '../evidence/EvidenceSpecimen.tsx';
    import {FigureReadings} from '../figures/FigureReadings.tsx';
    import {recordFromAnswer} from './evidence/record.ts';
    export function specimen(answer, actions, relationIndex) {
      const record=recordFromAnswer(answer, '{}');
      record.hypothesis={id:'h1',revision:1,outcome:'supported'};
      return renderToStaticMarkup(<EvidenceSpecimen record={record}
        variant="full" actions={actions} relationIndex={relationIndex} onCopyCitation={()=>{}} onExport={()=>{}}/>);
    }
    export function readings(selectable) {
      return renderToStaticMarkup(<FigureReadings rows={[{id:'e1'}]} columns={['对象']} rowId={r=>r.id}
        rowPositions={new Map([['e1',0]])} selectedId={null} onSelect={()=>{}} selectable={selectable}>
        {r=><td>{r.id}</td>}</FigureReadings>);
    }`, resolveDir: import.meta.dirname, loader: 'tsx', sourcefile: 'canvas-view-ui-harness.tsx' },
  bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
  define: { 'import.meta.env': '{}' }, loader: { '.css': 'text' },
  plugins: [{ name: 'inline-styles', setup(api) {
    api.onResolve({ filter: /\.css\?inline$/ }, args => ({ path: resolve(args.resolveDir, args.path.replace(/\?inline$/, '')), namespace: 'style-text' }));
    api.onLoad({ filter: /.*/, namespace: 'style-text' }, async args => ({ contents: await readFile(args.path, 'utf8'), loader: 'text' }));
  } }],
});
const entry = join(directory, 'render.cjs');
await writeFile(entry, compiled.outputFiles[0].text);
// A2UI declares custom-element subclasses on import. SSR never instantiates
// them; provide only the platform constructor that Node does not expose.
const htmlElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
if (!htmlElement) Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: class {} });
after(() => { if (!htmlElement) Reflect.deleteProperty(globalThis, 'HTMLElement'); });
const { specimen, readings } = createRequire(import.meta.url)(entry);

const answer = { answer_type: 'entity_relations', dataset_version: 'ds1', entity: { type: 'gene', id: 'G1' }, condition: 'ln',
  relations: ['M1', 'M2'].map((id, index) => ({ edge: { edge_id: `e${index + 1}`, src: { type: 'gene', id: 'G1' },
    dst: { type: 'metabolite', id }, evidence: { condition: 'ln', stat_name: 'spearman_rho', stat_value: index ? -0.3 : 0.8, n_eff: 205 } }, narration: id })),
  narration: '已登记配对', caveats: [], tool_trace: [] };

test('完整证据卡只开放声明动作，未传动作时保留原调用方行为', () => {
  assert.match(specimen(answer, undefined), /data-specimen-select-relation=/);
  assert.match(specimen(answer, ['select_pair']), /data-specimen-select-relation=/);
  assert.doesNotMatch(specimen(answer, []), /data-specimen-select-relation=|data-specimen-copy=|data-specimen-export=|data-specimen-hypothesis-open=/);
  assert.doesNotMatch(specimen(answer, ['source']), /data-specimen-select-relation=|data-specimen-copy=/);
  assert.match(specimen(answer, ['quote']), /data-specimen-copy=/);
});

test('只读图表读数仍可读原行，未声明选行时没有选行按钮', () => {
  assert.match(readings(undefined), /<button/);
  assert.doesNotMatch(readings(false), /<button/);
  assert.match(readings(false), /e1/);
});

test('完整证据卡受控配对沿用第二行，未回落为默认最强行', () => {
  const html = specimen(answer, ['select_pair'], 1);
  assert.match(html, /data-specimen-relation="1" data-current-relation="true"/);
  assert.match(html, /data-specimen-relation="0" data-current-relation="false"/);
});
