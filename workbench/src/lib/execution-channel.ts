import { DYNAMIC_SKILL_BUILTIN_PRESETS } from '../../../packages/workbench-protocols/src/dynamic-skill-mounting-contract.mjs';
import type {
  DshPresetOption,
  HostModel,
  HostModelCatalog,
  HostModelDefault,
  HostModelReasoningEffort,
} from './host-bridge.ts';
import { parseDshModelSpec, toCanvasModelId, type ParsedDshModelSpec } from './dsh-model-id.ts';
import { DEFAULT_AGENT_MODEL, type WorkbenchLocale } from './settings.ts';

export interface BuiltInPresetLocaleCopy {
  name: string;
  description: string;
}

/**
 * Built-in `dsh` agent preset localization aligned with
 * `@deepseek-ai/dsh-client-ui-agent-preset`.
 */
export const BUILT_IN_PRESET_LOCALIZATION: Readonly<Record<string, Readonly<Record<WorkbenchLocale, BuiltInPresetLocaleCopy>>>> = {
  standard: {
    zh: {
      name: '标准模式',
      description: '处理代码、文件和资料，适合大多数任务。Agent 会按需使用检索、编辑和终端等工具。',
    },
    en: {
      name: 'Standard mode',
      description: 'Works with code, files, and documents for most tasks. The agent uses search, editing, and terminal tools as needed.',
    },
  },
  ptc: {
    zh: {
      name: 'PTC 模式',
      description: '包含标准模式的所有能力，更适合批量调用工具，并对结果进行筛选、整理、去重、统计或汇总的任务。',
    },
    en: {
      name: 'PTC mode',
      description: 'Includes all Standard mode capabilities, suited for batch tool calls that filter, organize, deduplicate, count, or summarize results.',
    },
  },
  minimal: {
    zh: {
      name: '极简模式',
      description: 'Agent 使用终端和图片读取工具，并支持上下文压缩，适合测试和对比其基础表现。',
    },
    en: {
      name: 'Minimal mode',
      description: 'Uses terminal and image-reading tools with context compaction, suited for testing and comparing baseline performance.',
    },
  },
  cordis: {
    zh: {
      name: '创造模式',
      description: '用对话定制 DSH：让 Agent 编写插件，添加新功能或界面；也能组合工具和提示词，创建自己的模式。',
    },
    en: {
      name: 'Creator mode',
      description: 'Customize DSH through conversation: have the agent build plugins for new features or UI, or combine tools and prompts into your own mode.',
    },
  },
};

const LEGACY_STANDARD_PRESET_NAMES = new Set(['dsh 通用模式']);
const LEGACY_STANDARD_PRESET_DESCRIPTIONS = new Set([
  '通用 Agent：自由讨论、读文件/PDF、写代码与外部调研',
  '通用 Agent：自由讨论、读本地文件/PDF、写代码与外部调研',
]);

/**
 * Localize the 4 built-in `dsh` presets when `name` is missing, equals `id`,
 * equals legacy `'dsh 通用模式'`, or matches a known zh/en built-in label.
 * Custom and `.phytorypack` declared `name` and `description` are preserved verbatim.
 */
export function localizePresetOption(
  preset: DshPresetOption,
  locale: WorkbenchLocale = 'zh',
): DshPresetOption {
  const builtIn = BUILT_IN_PRESET_LOCALIZATION[preset.id];
  const rawName = typeof preset.name === 'string' ? preset.name.trim() : '';
  if (!builtIn) {
    return {
      ...preset,
      name: rawName ? preset.name : preset.id,
    };
  }

  const lowerName = rawName.toLowerCase();
  const shouldLocalizeName = !rawName
    || lowerName === preset.id.toLowerCase()
    || LEGACY_STANDARD_PRESET_NAMES.has(rawName)
    || rawName === builtIn.zh.name
    || lowerName === builtIn.en.name.toLowerCase();

  const rawDesc = typeof preset.description === 'string' ? preset.description.trim() : '';
  const shouldLocalizeDesc = !rawDesc
    || rawDesc === builtIn.zh.description
    || rawDesc === builtIn.en.description
    || LEGACY_STANDARD_PRESET_DESCRIPTIONS.has(rawDesc);

  return {
    ...preset,
    name: shouldLocalizeName ? builtIn[locale].name : preset.name,
    description: shouldLocalizeDesc ? builtIn[locale].description : preset.description,
  };
}

/** Convenience helper for formatting a preset ID / optional display name. */
export function localizePresetLabel(
  presetId: string,
  fallbackName?: string,
  locale: WorkbenchLocale = 'zh',
): string {
  return localizePresetOption({ id: presetId, name: fallbackName ?? '' }, locale).name;
}

/** Resolve the 4 canonical built-in execution presets with localized copy. */
export function resolveBuiltinPresetOptions(
  presets: readonly DshPresetOption[],
  locale: WorkbenchLocale = 'zh',
): DshPresetOption[] {
  const hostById = new Map<string, DshPresetOption>();
  for (const preset of presets) {
    if (!preset || typeof preset.id !== 'string' || !preset.id.trim()) continue;
    hostById.set(preset.id.trim(), preset);
  }

  return DYNAMIC_SKILL_BUILTIN_PRESETS.map((id) => {
    const fromHost = hostById.get(id);
    return localizePresetOption(
      fromHost
        ? { ...fromHost, id }
        : { id, name: id, isDefault: id === 'standard' },
      locale,
    );
  });
}

export const REASONING_EFFORT_LOCALIZATION: Readonly<Record<string, Readonly<Record<WorkbenchLocale, string>>>> = {
  off: { zh: '关闭', en: 'Off' },
  minimal: { zh: '极低', en: 'Minimal' },
  low: { zh: '低', en: 'Low' },
  medium: { zh: '中', en: 'Medium' },
  high: { zh: '高', en: 'High' },
  xhigh: { zh: '极高', en: 'Extra high' },
  max: { zh: '最高', en: 'Max' },
};

/**
 * Localize standard reasoning effort IDs (case-insensitive) and preserve
 * host-declared `fallbackName || effortId` for custom adapter-owned IDs.
 */
export function localizeReasoningEffortLabel(
  effortId: string,
  fallbackName?: string,
  locale: WorkbenchLocale = 'zh',
): string {
  const trimmed = effortId.trim();
  const mapped = REASONING_EFFORT_LOCALIZATION[trimmed.toLowerCase()]?.[locale];
  if (mapped) return mapped;
  if (typeof fallbackName === 'string' && fallbackName.trim()) return fallbackName.trim();
  return trimmed || effortId;
}

export function localizeReasoningEffortOption(
  effort: HostModelReasoningEffort,
  locale: WorkbenchLocale = 'zh',
): HostModelReasoningEffort {
  return {
    ...effort,
    name: localizeReasoningEffortLabel(effort.id, effort.name, locale),
  };
}

export interface ResolvedModelCatalogEntry {
  /** Normalized requested model id (`'harness/agent'` or `'provider::model'`). */
  requestedModelId: string;
  /** True when `modelId` is empty or `'harness/agent'`. */
  isHostDefault: boolean;
  /** Matched catalog entry (when `'harness/agent'`, resolved via `defaultSelection`). */
  model: HostModel | null;
  /** Normalized reasoning effort options supported by the resolved model. */
  efforts: HostModelReasoningEffort[];
  /** True when the resolved model exposes at least one reasoning effort option. */
  supportsReasoning: boolean;
  /** Effective default effort (`resolvedModel?.reasoning?.defaultEffort ?? defaultSelection?.reasoningEffort`). */
  defaultEffort: string | undefined;
}

function parseLooseModelSpec(raw: string | null | undefined): ParsedDshModelSpec | null {
  const strict = parseDshModelSpec(raw);
  if (strict) return strict;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === DEFAULT_AGENT_MODEL) return null;
  const slash = trimmed.indexOf('/');
  if (slash > 0 && slash < trimmed.length - 1) {
    const provider = trimmed.slice(0, slash).trim();
    const model = trimmed.slice(slash + 1).trim();
    return provider && model ? { provider, model } : null;
  }
  return null;
}

function specsEqual(a: ParsedDshModelSpec | null, b: ParsedDshModelSpec | null): boolean {
  return Boolean(a && b && a.provider === b.provider && a.model === b.model);
}

function findModelBySpec(models: readonly HostModel[], spec: ParsedDshModelSpec): HostModel | null {
  const canvasId = `${spec.provider}::${spec.model}`;
  const harnessId = `harness/agent/${spec.provider}/${spec.model}`;
  const bareId = `${spec.provider}/${spec.model}`;

  let harnessMatch: HostModel | null = null;
  let bareMatch: HostModel | null = null;
  let looseMatch: HostModel | null = null;

  for (const entry of models) {
    if (!entry || entry.id === DEFAULT_AGENT_MODEL) continue;
    if (entry.id === canvasId) return entry;
    if (entry.id === harnessId && !harnessMatch) harnessMatch = entry;
    if (entry.id === bareId && !bareMatch) bareMatch = entry;
    if (!looseMatch && specsEqual(parseLooseModelSpec(entry.id), spec)) looseMatch = entry;
  }
  return harnessMatch ?? bareMatch ?? looseMatch;
}

function findModelById(models: readonly HostModel[], modelId: string): HostModel | null {
  const trimmed = modelId.trim();
  if (!trimmed || trimmed === DEFAULT_AGENT_MODEL) return null;
  const exact = models.find((entry) => entry && entry.id === trimmed);
  if (exact) return exact;
  const spec = parseLooseModelSpec(trimmed);
  return spec ? findModelBySpec(models, spec) : null;
}

function extractEfforts(model: HostModel | null): HostModelReasoningEffort[] {
  if (!model) return [];
  const rawReasoning = model.reasoning?.efforts;
  if (Array.isArray(rawReasoning) && rawReasoning.length > 0) {
    const seen = new Set<string>();
    const out: HostModelReasoningEffort[] = [];
    for (const item of rawReasoning) {
      if (!item || typeof item.id !== 'string') continue;
      const id = item.id.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        ...(typeof item.name === 'string' && item.name.trim() ? { name: item.name.trim() } : {}),
        ...(typeof item.description === 'string' && item.description.trim() ? { description: item.description.trim() } : {}),
      });
    }
    if (out.length > 0) return out;
  }
  if (Array.isArray(model.efforts) && model.efforts.length > 0) {
    const seen = new Set<string>();
    const out: HostModelReasoningEffort[] = [];
    for (const raw of model.efforts) {
      if (typeof raw !== 'string') continue;
      const id = raw.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ id });
    }
    return out;
  }
  return [];
}

function getCatalogDefaultSelection(catalog: Partial<HostModelCatalog> | null | undefined): HostModelDefault | null {
  return catalog?.defaultSelection ?? catalog?.default ?? null;
}

/**
 * Resolve `modelId` (`'harness/agent'`, `provider::model`, or `harness/agent/provider/model`)
 * against the host model catalog, expanding `'harness/agent'` to the host default model
 * entry alongside its `reasoning.efforts` and effective `defaultEffort`.
 */
export function resolveModelCatalogEntry(
  modelId: string | null | undefined,
  catalog: Partial<HostModelCatalog> | null | undefined,
): ResolvedModelCatalogEntry {
  const models = Array.isArray(catalog?.models) ? catalog.models : [];
  const defaultSelection = getCatalogDefaultSelection(catalog);
  const requestedModelId = toCanvasModelId(modelId);
  const isHostDefault = requestedModelId === DEFAULT_AGENT_MODEL;

  let resolvedModel: HostModel | null = null;
  if (isHostDefault) {
    if (defaultSelection?.provider && defaultSelection?.model) {
      resolvedModel = findModelBySpec(models, {
        provider: defaultSelection.provider,
        model: defaultSelection.model,
      });
    }
  } else {
    resolvedModel = findModelById(models, requestedModelId);
  }

  const efforts = extractEfforts(resolvedModel);
  const defaultSpec = defaultSelection?.provider && defaultSelection?.model
    ? { provider: defaultSelection.provider, model: defaultSelection.model }
    : null;
  const resolvedMatchesDefault = Boolean(
    isHostDefault
    || (defaultSpec && resolvedModel && specsEqual(parseLooseModelSpec(resolvedModel.id), defaultSpec)),
  );
  const modelDefaultEffort = typeof resolvedModel?.reasoning?.defaultEffort === 'string'
    && resolvedModel.reasoning.defaultEffort.trim() !== ''
    ? resolvedModel.reasoning.defaultEffort.trim()
    : undefined;
  const selectionDefaultEffort = typeof defaultSelection?.reasoningEffort === 'string'
    && defaultSelection.reasoningEffort.trim() !== ''
    ? defaultSelection.reasoningEffort.trim()
    : undefined;
  const defaultEffort = resolvedMatchesDefault
    ? (modelDefaultEffort ?? selectionDefaultEffort)
    : modelDefaultEffort;

  return {
    requestedModelId,
    isHostDefault,
    model: resolvedModel,
    efforts,
    supportsReasoning: efforts.length > 0,
    defaultEffort,
  };
}

/**
 * Keep `requestedEffort` when supported by `resolvedEntry.efforts`;
 * otherwise return `''` so callers automatically fall back to the model default.
 */
export function reconcileReasoningEffort(
  requestedEffort: string | null | undefined,
  resolvedEntry: Pick<ResolvedModelCatalogEntry, 'efforts'> | null | undefined,
): string {
  const trimmed = typeof requestedEffort === 'string' ? requestedEffort.trim() : '';
  if (!trimmed) return '';
  const efforts = resolvedEntry?.efforts;
  if (!Array.isArray(efforts) || efforts.length === 0) return '';
  const exact = efforts.find((entry) => entry.id === trimmed);
  if (exact) return exact.id;
  const lower = trimmed.toLowerCase();
  const insensitive = efforts.find((entry) => entry.id.toLowerCase() === lower);
  return insensitive ? insensitive.id : '';
}

/** Concise model display name without provider suffix or `Harness · ` prefix. */
export function shortModelDisplayName(
  model: HostModel | string | null | undefined,
  locale: WorkbenchLocale = 'zh',
): string {
  const fallbackDefault = locale === 'en' ? 'Host default model' : '宿主默认模型';
  if (!model) return fallbackDefault;

  if (typeof model === 'string') {
    const trimmed = model.trim();
    if (!trimmed || trimmed === DEFAULT_AGENT_MODEL) return fallbackDefault;
    const spec = parseDshModelSpec(trimmed);
    if (spec) return spec.model;
    let label = trimmed.replace(/^Harness\s*·\s*/i, '').trim();
    const sepIdx = label.lastIndexOf(' · ');
    if (sepIdx > 0) label = label.slice(0, sepIdx).trim();
    return label || fallbackDefault;
  }

  if (model.id === DEFAULT_AGENT_MODEL) {
    return locale === 'en' && model.name === '宿主默认模型' ? fallbackDefault : (model.name || fallbackDefault);
  }

  let label = (model.name || model.id).trim();
  label = label.replace(/^Harness\s*·\s*/i, '').trim();

  const suffixes = [model.providerName, model.provider]
    .filter((value): value is string => typeof value === 'string' && value.trim() !== '')
    .map((value) => ` · ${value.trim()}`);
  let stripped = false;
  for (const suffix of suffixes) {
    if (label.endsWith(suffix)) {
      label = label.slice(0, -suffix.length).trim();
      stripped = true;
      break;
    }
  }
  if (!stripped) {
    const sepIdx = label.lastIndexOf(' · ');
    if (sepIdx > 0) label = label.slice(0, sepIdx).trim();
  }

  const parsed = parseDshModelSpec(label);
  if (parsed) return parsed.model;
  return label || model.id;
}

export interface FormatExecutionChannelTriggerInput {
  modelId?: string | null;
  reasoningEffort?: string | null;
  catalog?: Partial<HostModelCatalog> | null;
  locale?: WorkbenchLocale;
}

/**
 * Format the compact toolbar capsule label (`模型名 · 高`, `模型名（默认） · 高`,
 * or `宿主默认模型`).
 */
export function formatExecutionChannelTrigger(input: FormatExecutionChannelTriggerInput): string {
  const locale = input.locale ?? 'zh';
  const resolved = resolveModelCatalogEntry(input.modelId, input.catalog);
  const defaultSelection = getCatalogDefaultSelection(input.catalog);

  let modelLabel: string;
  if (resolved.isHostDefault) {
    if (resolved.model) {
      const short = shortModelDisplayName(resolved.model, locale);
      modelLabel = locale === 'en' ? `${short} (default)` : `${short}（默认）`;
    } else if (defaultSelection?.model) {
      const short = shortModelDisplayName(defaultSelection.model, locale);
      modelLabel = locale === 'en' ? `${short} (default)` : `${short}（默认）`;
    } else {
      modelLabel = locale === 'en' ? 'Host default model' : '宿主默认模型';
    }
  } else if (resolved.model) {
    modelLabel = shortModelDisplayName(resolved.model, locale);
  } else {
    modelLabel = shortModelDisplayName(input.modelId, locale);
  }

  const requestedEffort = typeof input.reasoningEffort === 'string' ? input.reasoningEffort.trim() : '';
  let effortId = '';
  let effortFallbackName: string | undefined;

  if (resolved.efforts.length > 0) {
    const reconciled = reconcileReasoningEffort(requestedEffort, resolved);
    effortId = reconciled || resolved.defaultEffort || '';
    if (effortId) {
      effortFallbackName = resolved.efforts.find((item) => item.id === effortId)?.name;
    }
  } else if (!resolved.model) {
    // Catalog entry not yet available: reflect explicit override or host default effort if declared.
    effortId = requestedEffort || resolved.defaultEffort || '';
  }

  if (!effortId) return modelLabel;
  const effortLabel = localizeReasoningEffortLabel(effortId, effortFallbackName, locale);
  return `${modelLabel} · ${effortLabel}`;
}
