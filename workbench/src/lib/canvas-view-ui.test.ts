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
    import {recordFromAnswer} from './evidence/record.ts';
    import {ForestReadback} from '../canvas/ResearchPreview.tsx';
    export function forest(figure) {
      return renderToStaticMarkup(<ForestReadback figure={figure}/>);
    }
    export function specimen(answer, actions, relationIndex) {
      const record=recordFromAnswer(answer, '{}');
      record.hypothesis={id:'h1',revision:1,outcome:'supported'};
      return renderToStaticMarkup(<EvidenceSpecimen record={record}
        variant="full" actions={actions} relationIndex={relationIndex} onCopyCitation={()=>{}} onExport={()=>{}}/>);
    }
`, resolveDir: import.meta.dirname, loader: 'tsx', sourcefile: 'canvas-view-ui-harness.tsx' },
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
const { specimen, forest } = createRequire(import.meta.url)(entry);

const answer = { answer_type: 'entity_relations', dataset_version: 'ds1', entity: { type: 'gene', id: 'G1' }, condition: 'ln',
  relations: ['M1', 'M2'].map((id, index) => ({ edge: { edge_id: `e${index + 1}`, src: { type: 'gene', id: 'G1' },
    dst: { type: 'metabolite', id }, evidence: { condition: 'ln', stat_name: 'spearman_rho', stat_value: index ? -0.3 : 0.8, n_eff: 205 } }, narration: id })),
  narration: '已登记配对', caveats: [], tool_trace: [] };

test('森林图预览以可见明细保留逐行有效 n 和未舍入的效应量及 CI', () => {
  const html: string = forest({
    sourceId: 'fixture-forest', chartType: 'forest', details: '测试读数，不可引用', rowLocators: new Map(),
    plot: { title: '测试森林图', rows: [
      { id: 'row-1', candidate: '对象一', effect: 0.123456789, ciLow: -0.234567891, ciHigh: 0.456789123,
        unit: 'standardized effect', n: 73, decision: 'unknown' },
      { id: 'row-2', candidate: '对象二', effect: -0.987654321, ciLow: -1.23456789, ciHigh: -0.345678912,
        unit: 'standardized effect', n: 41, decision: 'unknown' },
      { id: 'row-3', candidate: '对象三', effect: null, ciLow: null, ciHigh: null,
        unit: 'standardized effect', n: null, decision: 'unknown' },
    ] },
  });
  const table = html.match(/<table\b[^>]*>[\s\S]*?<\/table>/g)?.find(markup => markup.includes('<caption>已加载读数</caption>'));
  assert.ok(table, '森林图必须提供已加载读数的可见表格');
  assert.doesNotMatch(table, /\bhidden\b|aria-hidden="true"|sr-only|display:\s*none/);
  assert.deepEqual([...table.matchAll(/<th scope="col">([^<]+)<\/th>/g)].map(match => match[1]),
    ['原始行', '对象', '效应', '95% CI', '统计单位', '有效 n']);
  const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map(match => match[1]);
  assert.match(rows[1], /对象一<\/td><td>0\.123456789<\/td><td>-0\.234567891–0\.456789123<\/td><td>standardized effect<\/td><td>73<\/td>/);
  assert.match(rows[2], /对象二<\/td><td>-0\.987654321<\/td><td>-1\.23456789–-0\.345678912<\/td><td>standardized effect<\/td><td>41<\/td>/);
  assert.match(rows[3], /对象三<\/td><td>未记录<\/td><td>未记录<\/td><td>standardized effect<\/td><td>未记录<\/td>/);
});

test('完整证据卡只开放声明动作，未传动作时保留原调用方行为', () => {
  assert.match(specimen(answer, undefined), /data-specimen-select-relation=/);
  assert.match(specimen(answer, ['select_pair']), /data-specimen-select-relation=/);
  assert.doesNotMatch(specimen(answer, []), /data-specimen-select-relation=|data-specimen-copy=|data-specimen-export=|data-specimen-hypothesis-open=/);
  assert.doesNotMatch(specimen(answer, ['source']), /data-specimen-select-relation=|data-specimen-copy=/);
  assert.match(specimen(answer, ['quote']), /data-specimen-copy=/);
});

test('完整证据卡受控配对沿用第二行，未回落为默认最强行', () => {
  const html = specimen(answer, ['select_pair'], 1);
  assert.match(html, /data-specimen-relation="1" data-current-relation="true"/);
  assert.match(html, /data-specimen-relation="0" data-current-relation="false"/);
});
