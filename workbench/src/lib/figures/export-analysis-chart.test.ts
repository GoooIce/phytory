import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computePixelDimensions,
  exportAnalysisChart,
  injectSvgProvenanceMetadata,
} from './export-analysis-chart.ts';
import type { AnalysisChartPayload } from './analysis-chart.ts';

const samplePayload: AnalysisChartPayload = {
  schema_version: 'analysis-chart/1',
  id: 'km-export-1',
  title: 'Kaplan-Meier 生存曲线',
  renderer: 'flint',
  flint_spec: {
    data: { values: [{ time: 0, low: 1, high: 1, group: 'A' }] },
    chart_spec: {
      chartType: 'Range Area Chart',
      encodings: { x: 'time', y: 'low', y2: 'high', color: 'group' },
    },
  },
  provenance: {
    stat_engine: 'python',
    engine_version: '3.13.16',
    script_ref: 'processed/stat-charts/km_repro.py',
    script_content: 'print("reproducible km script")',
    data_sha256: 'a'.repeat(64),
    dataset_source: 'user_file',
    packages: ['scipy==1.15.0', 'pandas==3.0.0'],
  },
  publication_asset: {
    svg_content: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400" viewBox="0 0 600 400"><rect width="600" height="400" fill="#fff"/></svg>',
    dpi: 300,
    width_mm: 180,
    height_mm: 120,
  },
};

test('computePixelDimensions converts physical millimeters to exact 300 and 600 DPI pixels', () => {
  const d300 = computePixelDimensions({ widthMm: 180, heightMm: 120, dpi: 300 });
  assert.equal(d300.widthPx, Math.round((180 / 25.4) * 300));
  assert.equal(d300.heightPx, Math.round((120 / 25.4) * 300));

  const d600 = computePixelDimensions({ widthMm: 180, heightMm: 120, dpi: 600 });
  assert.equal(d600.widthPx, Math.round((180 / 25.4) * 600));
  assert.equal(d600.heightPx, Math.round((120 / 25.4) * 600));
});

test('exportAnalysisChart preserves provenance metadata in SVG and bundle exports', async () => {
  const svgOut = await exportAnalysisChart(samplePayload, 'svg');
  assert.equal(svgOut.ok, true);
  if (!svgOut.ok) return;
  assert.equal(svgOut.mimeType, 'image/svg+xml;charset=utf-8');
  assert.ok(svgOut.filename.endsWith('.svg'));
  const text = await svgOut.blob.text();
  assert.match(text, /<\?xml version="1\.0"/);
  assert.match(text, /<metadata/);
  assert.match(text, /analysis-chart\/1/);
  assert.match(text, /aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/);
  assert.match(text, /km_repro\.py/);

  const bundleOut = await exportAnalysisChart(samplePayload, 'bundle');
  assert.equal(bundleOut.ok, true);
  if (!bundleOut.ok) return;
  const bundle = JSON.parse(await bundleOut.blob.text());
  assert.equal(bundle.schema_version, 'analysis-chart-export/1');
  assert.equal(bundle.payload.provenance.data_sha256, 'a'.repeat(64));
  assert.equal(bundle.reproducible_script.path, 'processed/stat-charts/km_repro.py');
  assert.match(bundle.reproducible_script.content, /reproducible km script/);
});

test('exportAnalysisChart supports 300/600 DPI PNG via rasterizer and handles PDF availability explicitly', async () => {
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  let requestedDims: { widthPx: number; heightPx: number } | null = null;
  const pngOut = await exportAnalysisChart(samplePayload, 'png300', {
    rasterizeSvg: async (_svg, widthPx, heightPx) => {
      requestedDims = { widthPx, heightPx };
      return new Blob([pngBytes], { type: 'image/png' });
    },
  });
  assert.equal(pngOut.ok, true);
  if (!pngOut.ok) return;
  assert.equal(pngOut.mimeType, 'image/png');
  assert.equal(pngOut.dpi, 300);
  assert.deepEqual(requestedDims, computePixelDimensions({ widthMm: 180, heightMm: 120, dpi: 300 }));
  assert.ok(pngOut.blob.size > 0);

  const missingPdf = await exportAnalysisChart(samplePayload, 'pdf');
  assert.equal(missingPdf.ok, false);
  if (!missingPdf.ok) {
    assert.match(missingPdf.error, /PDF/);
  }

  // Real PDF bytes succeed; corrupt non-PDF bytes fail closed.
  const validPdfBytes = new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF');
  const realPdf = await exportAnalysisChart(samplePayload, 'pdf', { pdfBytes: validPdfBytes });
  assert.equal(realPdf.ok, true);
  if (realPdf.ok) {
    assert.equal(realPdf.mimeType, 'application/pdf');
    assert.equal(realPdf.blob.size, validPdfBytes.byteLength);
  }
  const fakePdf = await exportAnalysisChart(samplePayload, 'pdf', { pdfBytes: new TextEncoder().encode('{"not":"pdf"}') });
  assert.equal(fakePdf.ok, false);
});

test('injectSvgProvenanceMetadata keeps valid XML structure', () => {
  const wrapped = injectSvgProvenanceMetadata('<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="10"/></svg>', samplePayload);
  assert.match(wrapped, /<metadata data-analysis-chart-provenance="analysis-chart\/1">/);
  assert.match(wrapped, /<\/svg>\s*$/);
});
