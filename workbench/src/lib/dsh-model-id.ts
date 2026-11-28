import { DEFAULT_AGENT_MODEL } from './settings.ts';

const HARNESS_AGENT_PREFIX = 'harness/agent/';

export interface ParsedDshModelSpec {
  provider: string;
  model: string;
}

/**
 * Parse either canvas catalog format (`provider::model`) or Settings format
 * (`harness/agent/provider/model`) into `{ provider, model }`.
 * Returns `null` for the host default sentinel (`harness/agent`) or blank values.
 */
export function parseDshModelSpec(raw: string | undefined | null): ParsedDshModelSpec | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === DEFAULT_AGENT_MODEL) return null;

  if (trimmed.includes('::')) {
    const sep = trimmed.indexOf('::');
    const provider = trimmed.slice(0, sep).trim();
    const model = trimmed.slice(sep + 2).trim();
    return provider && model ? { provider, model } : null;
  }

  if (trimmed.startsWith(HARNESS_AGENT_PREFIX)) {
    const rest = trimmed.slice(HARNESS_AGENT_PREFIX.length);
    const slash = rest.indexOf('/');
    if (slash > 0 && slash < rest.length - 1) {
      const provider = rest.slice(0, slash).trim();
      const model = rest.slice(slash + 1).trim();
      return provider && model ? { provider, model } : null;
    }
  }

  return null;
}

/**
 * Normalize a model id (from Settings or node data) into the canvas draft
 * dropdown & dsh `observer.submit` format (`provider::model` or `harness/agent`).
 */
export function toCanvasModelId(raw: string | undefined | null): string {
  if (typeof raw !== 'string') return DEFAULT_AGENT_MODEL;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === DEFAULT_AGENT_MODEL) return DEFAULT_AGENT_MODEL;
  const parsed = parseDshModelSpec(trimmed);
  if (parsed) return `${parsed.provider}::${parsed.model}`;
  return trimmed;
}

/** Normalize a canvas `provider::model` id back to Settings `harness/agent/provider/model` format. */
export function toSettingsModelId(raw: string | undefined | null): string {
  if (typeof raw !== 'string') return DEFAULT_AGENT_MODEL;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === DEFAULT_AGENT_MODEL) return DEFAULT_AGENT_MODEL;
  if (trimmed.startsWith('harness/')) return trimmed;
  const parsed = parseDshModelSpec(trimmed);
  if (parsed) return `${HARNESS_AGENT_PREFIX}${parsed.provider}/${parsed.model}`;
  return trimmed;
}
