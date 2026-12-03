import { type MaterialByteSource, readBoundedFileBytes } from './byte-source.ts';
import { audioMaterialPlugin, videoMaterialPlugin } from './plugins/audio-video.ts';
import { databaseMaterialPlugin } from './plugins/database.ts';
import { docxMaterialPlugin } from './plugins/docx.ts';
import { genericFileMaterialPlugin } from './plugins/file.ts';
import { folderMaterialPlugin } from './plugins/folder.ts';
import { htmlMaterialPlugin } from './plugins/html.ts';
import { imageMaterialPlugin } from './plugins/image.ts';
import { markdownMaterialPlugin } from './plugins/markdown.ts';
import { model3dMaterialPlugin } from './plugins/model3d.ts';
import { legacyPdfMaterialPlugin } from './plugins/pdf.ts';
import { pptxMaterialPlugin } from './plugins/pptx.ts';
import { tableMaterialPlugin } from './plugins/table.ts';
import { textMaterialPlugin } from './plugins/text.ts';
import type {
  MaterialCandidate,
  MaterialExtractContext,
  MaterialKind,
  MaterialPlugin,
  MaterialSummaryResult,
} from './types.ts';

export class MaterialPluginRegistry {
  private plugins: MaterialPlugin[] = [];

  register(plugin: MaterialPlugin): void {
    const idx = this.plugins.findIndex(item => item.id === plugin.id);
    if (idx >= 0) {
      this.plugins.splice(idx, 1, plugin);
    } else {
      this.plugins.push(plugin);
    }
    this.plugins.sort((a, b) => b.priority - a.priority);
  }

  get(id: string): MaterialPlugin | undefined {
    return this.plugins.find(item => item.id === id);
  }

  list(): readonly MaterialPlugin[] {
    return this.plugins;
  }

  resolve(candidate: MaterialCandidate): MaterialPlugin {
    for (const plugin of this.plugins) {
      if (plugin.id === 'file') continue;
      if (plugin.match(candidate)) return plugin;
    }
    const fallback = this.get('file') ?? this.plugins.find(item => item.match(candidate));
    if (!fallback) {
      throw new Error(`No MaterialPlugin registered for ${candidate.name}`);
    }
    return fallback;
  }

  classify(candidate: MaterialCandidate): MaterialKind {
    const plugin = this.resolve(candidate);
    return plugin.classifyKind?.(candidate) ?? plugin.kind;
  }

  async extractSummaryFromBytes(
    source: MaterialByteSource,
    context?: MaterialExtractContext & { kindHint?: MaterialKind },
  ): Promise<MaterialSummaryResult> {
    const plugin = this.resolve({
      name: source.name,
      mimeType: source.mimeType,
      kindHint: context?.kindHint,
    });
    return await plugin.extractSummary({
      bytes: source.bytes,
      fileName: source.name,
      ...(source.mimeType ? { mimeType: source.mimeType } : {}),
      size: source.size,
      truncated: source.truncated,
    }, context);
  }

  async extractSummaryFromFile(
    file: File,
    context?: MaterialExtractContext & { kindHint?: MaterialKind },
  ): Promise<MaterialSummaryResult> {
    const plugin = this.resolve({
      name: file.name,
      mimeType: file.type,
      kindHint: context?.kindHint,
    });
    const spec = plugin.getSkeletonReadSpec?.({
      name: file.name,
      mimeType: file.type,
      kindHint: context?.kindHint,
    });
    const maxBytes = context?.maxPreviewBytes ?? (spec?.supportsSkeleton ? spec.maxBytes : undefined);
    if (plugin.id === 'image' || plugin.id === 'model3d' || (spec && !spec.supportsSkeleton)) {
      return await plugin.extractSummary({ file }, context);
    }
    if (maxBytes !== undefined) {
      const byteSource = await readBoundedFileBytes(file, { maxBytes });
      return await plugin.extractSummary({
        bytes: byteSource.bytes,
        fileName: byteSource.name,
        ...(byteSource.mimeType ? { mimeType: byteSource.mimeType } : {}),
        size: byteSource.size,
        truncated: byteSource.truncated,
      }, context);
    }
    return await plugin.extractSummary({ file }, context);
  }
}

function registerBuiltinPlugins(registry: MaterialPluginRegistry): void {
  registry.register(folderMaterialPlugin);
  registry.register(imageMaterialPlugin);
  registry.register(audioMaterialPlugin);
  registry.register(videoMaterialPlugin);
  registry.register(model3dMaterialPlugin);
  registry.register(legacyPdfMaterialPlugin);
  registry.register(databaseMaterialPlugin);
  registry.register(tableMaterialPlugin);
  registry.register(docxMaterialPlugin);
  registry.register(pptxMaterialPlugin);
  registry.register(htmlMaterialPlugin);
  registry.register(markdownMaterialPlugin);
  registry.register(textMaterialPlugin);
  registry.register(genericFileMaterialPlugin);
}

export function createDefaultMaterialPluginRegistry(): MaterialPluginRegistry {
  const registry = new MaterialPluginRegistry();
  registerBuiltinPlugins(registry);
  return registry;
}

class LazyDefaultMaterialPluginRegistry extends MaterialPluginRegistry {
  private initialized = false;

  private ensureInitialized(): void {
    if (this.initialized) return;
    this.initialized = true;
    registerBuiltinPlugins(this);
  }

  override register(plugin: MaterialPlugin): void {
    this.ensureInitialized();
    super.register(plugin);
  }

  override get(id: string): MaterialPlugin | undefined {
    this.ensureInitialized();
    return super.get(id);
  }

  override list(): readonly MaterialPlugin[] {
    this.ensureInitialized();
    return super.list();
  }

  override resolve(candidate: MaterialCandidate): MaterialPlugin {
    this.ensureInitialized();
    return super.resolve(candidate);
  }

  override classify(candidate: MaterialCandidate): MaterialKind {
    this.ensureInitialized();
    return super.classify(candidate);
  }
}

export const defaultMaterialRegistry: MaterialPluginRegistry = new LazyDefaultMaterialPluginRegistry();
