/**
 * Local journal-grade export helper for `analysis-chart/1` figures (ADR 0036 S3).
 *
 * Supports vector SVG (with embedded provenance `<metadata>`), 300/600 DPI PNG
 * rasterization, backend-produced PDF download, and reproducible spec+script
 * bundle export — completely offline with zero external CDN requests.
 */
import type { AnalysisChartPayload } from './analysis-chart.ts';

export type AnalysisChartExportFormat = 'svg' | 'png300' | 'png600' | 'pdf' | 'bundle';

export interface ExportAnalysisChartOptions {
  svgElement?: SVGSVGElement | null;
  canvasElement?: HTMLCanvasElement | null;
  scriptContent?: string;
  /** Optional raw PDF bytes (e.g. fetched from host) for real PDF export. */
  pdfBytes?: Uint8Array;
  /** Optional rasterizer hook (defaults to local HTMLCanvasElement in browsers). */
  rasterizeSvg?: (svgText: string, widthPx: number, heightPx: number) => Promise<Blob>;
}

export type ExportAnalysisChartResult =
  | {
      ok: true;
      format: AnalysisChartExportFormat;
      filename: string;
      mimeType: string;
      blob: Blob;
      dpi?: number;
      widthPx?: number;
      heightPx?: number;
    }
  | {
      ok: false;
      format: AnalysisChartExportFormat;
      error: string;
    };

export function computePixelDimensions(args: {
  widthMm?: number;
  heightMm?: number;
  widthPxFallback?: number;
  heightPxFallback?: number;
  dpi: number;
}): { widthPx: number; heightPx: number } {
  if (args.widthMm && args.heightMm) {
    return {
      widthPx: Math.max(1, Math.round((args.widthMm / 25.4) * args.dpi)),
      heightPx: Math.max(1, Math.round((args.heightMm / 25.4) * args.dpi)),
    };
  }
  const scale = args.dpi / 96;
  return {
    widthPx: Math.max(1, Math.round((args.widthPxFallback ?? 720) * scale)),
    heightPx: Math.max(1, Math.round((args.heightPxFallback ?? 480) * scale)),
  };
}

function sanitizeBaseName(payload: AnalysisChartPayload): string {
  const raw = payload.id || payload.title || payload.renderer || 'analysis-chart';
  return raw
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'analysis-chart';
}

function xmlEscape(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Inject `analysis-chart/1` provenance metadata inside an SVG document cleanly. */
export function injectSvgProvenanceMetadata(
  rawSvg: string,
  payload: AnalysisChartPayload,
): string {
  const trimmed = rawSvg.trim();
  const hasXmlDecl = trimmed.startsWith('<?xml');
  const metaJson = JSON.stringify({
    schema_version: payload.schema_version,
    id: payload.id,
    title: payload.title,
    renderer: payload.renderer,
    provenance: {
      stat_engine: payload.provenance.stat_engine,
      engine_version: payload.provenance.engine_version,
      script_ref: payload.provenance.script_ref,
      data_sha256: payload.provenance.data_sha256,
      dataset_source: payload.provenance.dataset_source,
      packages: payload.provenance.packages,
    },
    ...(payload.map_attribution ? { map_attribution: payload.map_attribution } : {}),
  });
  const metadataBlock = `<metadata data-analysis-chart-provenance="analysis-chart/1">${xmlEscape(metaJson)}</metadata>`;

  let enriched = trimmed;
  if (!/xmlns=/.test(enriched)) {
    enriched = enriched.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  const openTagEnd = enriched.indexOf('>', enriched.indexOf('<svg'));
  if (openTagEnd !== -1 && !enriched.includes('data-analysis-chart-provenance')) {
    enriched = `${enriched.slice(0, openTagEnd + 1)}\n  ${metadataBlock}\n${enriched.slice(openTagEnd + 1)}`;
  }
  return hasXmlDecl ? enriched : `<?xml version="1.0" encoding="UTF-8"?>\n${enriched}`;
}

function resolveSvgSource(
  payload: AnalysisChartPayload,
  options: ExportAnalysisChartOptions,
): { svgText: string; widthPx: number; heightPx: number } | null {
  if (options.svgElement) {
    const serializer = new XMLSerializer();
    const raw = serializer.serializeToString(options.svgElement);
    const viewBox = options.svgElement.viewBox?.baseVal;
    const widthPx = Math.round(viewBox?.width || options.svgElement.clientWidth || 720);
    const heightPx = Math.round(viewBox?.height || options.svgElement.clientHeight || 480);
    return {
      svgText: injectSvgProvenanceMetadata(raw, payload),
      widthPx,
      heightPx,
    };
  }
  if (payload.publication_asset?.svg_content) {
    const raw = payload.publication_asset.svg_content;
    const wMatch = raw.match(/width="(\d+(?:\.\d+)?)"/);
    const hMatch = raw.match(/height="(\d+(?:\.\d+)?)"/);
    return {
      svgText: injectSvgProvenanceMetadata(raw, payload),
      widthPx: wMatch ? Math.round(Number(wMatch[1])) : 720,
      heightPx: hMatch ? Math.round(Number(hMatch[1])) : 480,
    };
  }
  return null;
}

async function defaultBrowserRasterizeSvg(
  svgText: string,
  widthPx: number,
  heightPx: number,
): Promise<Blob> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    throw new Error('当前非浏览器环境，无法执行本地 Canvas 栅格化');
  }
  const svgBlob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolveImg, rejectImg) => {
      const el = new Image();
      el.onload = () => resolveImg(el);
      el.onerror = () => rejectImg(new Error('SVG 图像解码失败，无法导出高分辨率 PNG'));
      el.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = widthPx;
    canvas.height = heightPx;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法获取 2D Canvas 上下文');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, widthPx, heightPx);
    ctx.drawImage(img, 0, 0, widthPx, heightPx);
    const pngBlob = await new Promise<Blob | null>(resolveBlob => {
      canvas.toBlob(resolveBlob, 'image/png');
    });
    if (!pngBlob) throw new Error('Canvas 导出 PNG 失败');
    return pngBlob;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function decodeBase64Bytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function isPdfMagic(bytes: Uint8Array): boolean {
  return bytes.length >= 5
    && bytes[0] === 0x25 // %
    && bytes[1] === 0x50 // P
    && bytes[2] === 0x44 // D
    && bytes[3] === 0x46 // F
    && bytes[4] === 0x2d; // -
}

export async function exportAnalysisChart(
  payload: AnalysisChartPayload,
  format: AnalysisChartExportFormat,
  options: ExportAnalysisChartOptions = {},
): Promise<ExportAnalysisChartResult> {
  const baseName = sanitizeBaseName(payload);

  if (format === 'bundle') {
    const bundleDoc = {
      schema_version: 'analysis-chart-export/1',
      exported_at: new Date().toISOString(),
      payload,
      reproducible_script: {
        path: payload.provenance.script_ref,
        stat_engine: payload.provenance.stat_engine,
        content: options.scriptContent ?? payload.provenance.script_content ?? null,
      },
    };
    const blob = new Blob([JSON.stringify(bundleDoc, null, 2)], { type: 'application/json;charset=utf-8' });
    return {
      ok: true,
      format,
      filename: `${baseName}.analysis-chart.json`,
      mimeType: 'application/json;charset=utf-8',
      blob,
    };
  }

  if (format === 'pdf') {
    let rawBytes: Uint8Array | null = options.pdfBytes ?? null;
    if (!rawBytes && payload.publication_asset?.pdf_data_base64) {
      try {
        rawBytes = decodeBase64Bytes(payload.publication_asset.pdf_data_base64);
      } catch {
        return {
          ok: false,
          format,
          error: 'publication_asset.pdf_data_base64 解码失败，无法导出有效 PDF',
        };
      }
    }
    if (!rawBytes) {
      const pdfPath = payload.publication_asset?.pdf_path;
      return {
        ok: false,
        format,
        error: pdfPath
          ? `PDF 位于后端本地路径（${pdfPath}），浏览器尚未获取 PDF 二进制流；请使用宿主导出或先导出矢量 SVG / 300 DPI PNG`
          : '当前图表尚未包含 Python/R 后端生成的 PDF 文件，可导出矢量 SVG 或 300/600 DPI PNG',
      };
    }
    if (!isPdfMagic(rawBytes)) {
      return {
        ok: false,
        format,
        error: '提供的 PDF 字节流缺少 %PDF- 文件头，已按 Fail-Closed 策略拒绝导出',
      };
    }
    const copy = new Uint8Array(rawBytes.byteLength);
    copy.set(rawBytes);
    const pdfBlob = new Blob([copy], { type: 'application/pdf' });
    return {
      ok: true,
      format,
      filename: `${baseName}.pdf`,
      mimeType: 'application/pdf',
      blob: pdfBlob,
    };
  }

  const resolvedSvg = resolveSvgSource(payload, options);

  if (format === 'svg') {
    if (!resolvedSvg) {
      return {
        ok: false,
        format,
        error: '未能获取可导出的矢量 SVG 内容',
      };
    }
    const blob = new Blob([resolvedSvg.svgText], { type: 'image/svg+xml;charset=utf-8' });
    return {
      ok: true,
      format,
      filename: `${baseName}.svg`,
      mimeType: 'image/svg+xml;charset=utf-8',
      blob,
      widthPx: resolvedSvg.widthPx,
      heightPx: resolvedSvg.heightPx,
    };
  }

  // png300 / png600
  const dpi = format === 'png600' ? 600 : 300;
  const dims = computePixelDimensions({
    widthMm: payload.publication_asset?.width_mm,
    heightMm: payload.publication_asset?.height_mm,
    widthPxFallback: resolvedSvg?.widthPx ?? options.canvasElement?.width ?? 720,
    heightPxFallback: resolvedSvg?.heightPx ?? options.canvasElement?.height ?? 480,
    dpi,
  });

  if (resolvedSvg) {
    try {
      const rasterize = options.rasterizeSvg ?? defaultBrowserRasterizeSvg;
      const blob = await rasterize(resolvedSvg.svgText, dims.widthPx, dims.heightPx);
      return {
        ok: true,
        format,
        filename: `${baseName}-${dpi}dpi.png`,
        mimeType: 'image/png',
        blob,
        dpi,
        widthPx: dims.widthPx,
        heightPx: dims.heightPx,
      };
    } catch (error) {
      return {
        ok: false,
        format,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  if (options.canvasElement) {
    try {
      const outCanvas = document.createElement('canvas');
      outCanvas.width = dims.widthPx;
      outCanvas.height = dims.heightPx;
      const ctx = outCanvas.getContext('2d');
      if (!ctx) throw new Error('无法获取 2D Canvas 上下文');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, dims.widthPx, dims.heightPx);
      ctx.drawImage(options.canvasElement, 0, 0, dims.widthPx, dims.heightPx);
      const blob = await new Promise<Blob | null>(resolveBlob => outCanvas.toBlob(resolveBlob, 'image/png'));
      if (!blob) throw new Error('Canvas 导出 PNG 失败');
      return {
        ok: true,
        format,
        filename: `${baseName}-${dpi}dpi.png`,
        mimeType: 'image/png',
        blob,
        dpi,
        widthPx: dims.widthPx,
        heightPx: dims.heightPx,
      };
    } catch (error) {
      return {
        ok: false,
        format,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  return {
    ok: false,
    format,
    error: '当前图表无可栅格化的 SVG 或 Canvas 表面',
  };
}

export function triggerLocalDownload(blob: Blob, filename: string): void {
  if (typeof document === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
