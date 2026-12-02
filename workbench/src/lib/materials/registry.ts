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
import type { MaterialCandidate, MaterialPlugin } from './types.ts';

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
}

export function createDefaultMaterialPluginRegistry(): MaterialPluginRegistry {
  const registry = new MaterialPluginRegistry();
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
  return registry;
}

export const defaultMaterialRegistry = createDefaultMaterialPluginRegistry();
