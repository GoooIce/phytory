// Workbench-local settings. They are UI preferences, not evidence and not
// credentials; keys/Judge providers stay with the dsh host.
import {
  isValidCardViewDecisionStrategy,
  type CardViewDecisionStrategy,
} from '../../../packages/workbench-protocols/src/card-interactive-view-contract.mjs';

export const AGENT_MODEL_KEY = 'thoughtdag.workbench.agentModel';
export const AGENT_PRESET_KEY = 'thoughtdag.workbench.agentPreset';
export const AGENT_REASONING_EFFORT_KEY = 'thoughtdag.workbench.agentReasoningEffort';
export const EXECUTION_BUDGET_KEY = 'thoughtdag.workbench.executionBudget';
export const AGENT_ROLE_KEY = 'thoughtdag.workbench.agentRole';
export const PRESENTATION_KEY = 'thoughtdag.workbench.presentation';
export const TUTORIAL_KEY = 'thoughtdag.workbench.tutorialDone';
export const PAPER_KEY = 'thoughtdag.workbench.paper';
export const THEME_KEY = 'thoughtdag.workbench.theme';
export const LOCALE_KEY = 'thoughtdag.workbench.locale';
export const AUTO_TITLE_ENABLED_KEY = 'thoughtdag.workbench.autoTitleEnabled';
export const AUTO_TITLE_MODEL_KEY = 'thoughtdag.workbench.autoTitleModel';
export const CARD_VIEW_ENABLED_KEY = 'thoughtdag.workbench.cardInteractiveViewEnabled';
export const CARD_VIEW_STRATEGY_KEY = 'thoughtdag.workbench.cardViewDecisionStrategy';
export const CARD_VIEW_DECISION_MODEL_KEY = 'thoughtdag.workbench.cardViewDecisionModel';
export const CARD_VIEW_FALLBACK_MODEL_KEY = 'thoughtdag.workbench.cardViewFallbackModel';
export const CARD_VIEW_CUSTOM_ENDPOINT_KEY = 'thoughtdag.workbench.cardViewCustomEndpoint';

export type { CardViewDecisionStrategy };
export type WorkbenchLocale = 'zh' | 'en';
export const WORKBENCH_THEMES = ['archival-light', 'precision-dark', 'command-dark'] as const;
export type WorkbenchTheme = (typeof WORKBENCH_THEMES)[number];
export const DEFAULT_WORKBENCH_THEME: WorkbenchTheme = 'archival-light';

export interface AutoTitleModelOverrideSpec {
  provider: string;
  model: string;
}

export interface AgentRoleChoice {
  id: string;
  name: string;
  prompt: string;
}

export interface ExecutionBudget {
  maxCalls: number;
  deadlineMs: number;
}

export interface WorkbenchSettings {
  agentModel: string;
  agentPreset: string;
  agentReasoningEffort: string;
  executionBudget: ExecutionBudget;
  agentRole: AgentRoleChoice | null;
  recordPresentation: boolean;
  /** @deprecated Alias for `recordPresentation`. */
  presentation: boolean;
  tutorialDone: boolean;
  paper: 'plain' | 'grid';
  theme: WorkbenchTheme;
  locale: WorkbenchLocale;
  autoTitleEnabled: boolean;
  autoTitleModel: string;
  cardInteractiveViewEnabled: boolean;
  cardViewDecisionStrategy: CardViewDecisionStrategy;
  cardViewDecisionModel: string;
  cardViewFallbackModel: string;
  cardViewCustomEndpoint: string;
}

export const DEFAULT_AGENT_MODEL = 'harness/agent';
export const DEFAULT_AGENT_PRESET = 'standard';
export const DEFAULT_AGENT_REASONING_EFFORT = '';
export const DEFAULT_EXECUTION_BUDGET: ExecutionBudget = { maxCalls: 8, deadlineMs: 120_000 };
export const DEFAULT_AUTO_TITLE_ENABLED = true;
export const DEFAULT_AUTO_TITLE_MODEL = '';
export const DEFAULT_CARD_VIEW_ENABLED = true;
export const DEFAULT_CARD_VIEW_STRATEGY: CardViewDecisionStrategy = 'auto';
export const DEFAULT_CARD_VIEW_DECISION_MODEL = '';
export const DEFAULT_CARD_VIEW_FALLBACK_MODEL = '';
export const DEFAULT_CARD_VIEW_CUSTOM_ENDPOINT = '';

export function isWorkbenchTheme(value: unknown): value is WorkbenchTheme {
  return typeof value === 'string' && (WORKBENCH_THEMES as readonly string[]).includes(value);
}

export function normalizeWorkbenchTheme(raw: unknown): WorkbenchTheme {
  if (typeof raw !== 'string') return DEFAULT_WORKBENCH_THEME;
  const trimmed = raw.trim();
  return isWorkbenchTheme(trimmed) ? trimmed : DEFAULT_WORKBENCH_THEME;
}

/** Native chat only runs dsh harness models; anything else falls back. */
export function normalizeAgentModel(model: string): string {
  const trimmed = typeof model === 'string' ? model.trim() : '';
  if (!trimmed) return DEFAULT_AGENT_MODEL;
  if (trimmed.startsWith('harness/')) return trimmed;
  const sep = trimmed.indexOf('::');
  if (sep > 0) {
    const provider = trimmed.slice(0, sep).trim();
    const modelName = trimmed.slice(sep + 2).trim();
    if (provider && modelName) {
      return `harness/agent/${provider}/${modelName}`;
    }
  }
  return DEFAULT_AGENT_MODEL;
}

/**
 * Normalize optional lightweight auto-titling model override.
 * Empty string (or host default sentinel) means follow host default model with lowest reasoning effort.
 * Accepts `provider::model` (catalog id), `harness/agent/provider/model` (settings id), or `provider/model`.
 */
export function normalizeAutoTitleModel(model: string): string {
  const trimmed = typeof model === 'string' ? model.trim() : '';
  if (!trimmed || trimmed === DEFAULT_AGENT_MODEL) return DEFAULT_AUTO_TITLE_MODEL;
  if (trimmed.includes('::')) {
    const sep = trimmed.indexOf('::');
    const provider = trimmed.slice(0, sep).trim();
    const modelName = trimmed.slice(sep + 2).trim();
    if (provider && modelName) {
      return `harness/agent/${provider}/${modelName}`;
    }
    return DEFAULT_AUTO_TITLE_MODEL;
  }
  if (trimmed.startsWith('harness/agent/')) {
    const rest = trimmed.slice('harness/agent/'.length);
    const slash = rest.indexOf('/');
    if (slash > 0 && slash < rest.length - 1) {
      const provider = rest.slice(0, slash).trim();
      const modelName = rest.slice(slash + 1).trim();
      if (provider && modelName) {
        return `harness/agent/${provider}/${modelName}`;
      }
    }
    return DEFAULT_AUTO_TITLE_MODEL;
  }
  const slash = trimmed.indexOf('/');
  if (!trimmed.startsWith('harness/') && slash > 0 && slash < trimmed.length - 1) {
    const provider = trimmed.slice(0, slash).trim();
    const modelName = trimmed.slice(slash + 1).trim();
    if (provider && modelName) {
      return `harness/agent/${provider}/${modelName}`;
    }
  }
  return DEFAULT_AUTO_TITLE_MODEL;
}

/** Parse persisted `autoTitleModel` into `{ provider, model }` for host `/api/workbench/titles/*` `modelOverride`. */
export function parseAutoTitleModelOverride(raw: string | undefined | null): AutoTitleModelOverrideSpec | null {
  const normalized = normalizeAutoTitleModel(typeof raw === 'string' ? raw : '');
  if (!normalized || !normalized.startsWith('harness/agent/')) return null;
  const rest = normalized.slice('harness/agent/'.length);
  const slash = rest.indexOf('/');
  if (slash <= 0 || slash >= rest.length - 1) return null;
  const provider = rest.slice(0, slash).trim();
  const model = rest.slice(slash + 1).trim();
  return provider && model ? { provider, model } : null;
}

// eslint-disable-next-line no-control-regex
const SETTINGS_CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/;

/** Normalize Card Interactive View decision strategy, falling back to `'auto'`. */
export function normalizeCardViewDecisionStrategy(raw: unknown): CardViewDecisionStrategy {
  return isValidCardViewDecisionStrategy(raw) ? raw : DEFAULT_CARD_VIEW_STRATEGY;
}

/** Normalize optional primary Magpie/System One decision model ID (`''` = auto-select first discovered). */
export function normalizeCardViewDecisionModel(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_CARD_VIEW_DECISION_MODEL;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 160 || SETTINGS_CONTROL_CHAR_RE.test(trimmed)) {
    return DEFAULT_CARD_VIEW_DECISION_MODEL;
  }
  return trimmed;
}

/** Normalize optional fallback lightweight chat model override for Card Interactive View (`''` = follow `autoTitleModel` / host default). */
export function normalizeCardViewFallbackModel(raw: unknown): string {
  return normalizeAutoTitleModel(typeof raw === 'string' ? raw : '');
}

/**
 * Normalize optional custom System One endpoint URL.
 * Strictly rejects non-http(s) protocols, embedded `user:pass@` credentials,
 * query strings, hashes, and control characters so secrets never enter localStorage.
 */
export function normalizeCardViewCustomEndpoint(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_CARD_VIEW_CUSTOM_ENDPOINT;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || SETTINGS_CONTROL_CHAR_RE.test(trimmed)) {
    return DEFAULT_CARD_VIEW_CUSTOM_ENDPOINT;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return DEFAULT_CARD_VIEW_CUSTOM_ENDPOINT;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return DEFAULT_CARD_VIEW_CUSTOM_ENDPOINT;
  }
  if (parsed.username || parsed.password) {
    return DEFAULT_CARD_VIEW_CUSTOM_ENDPOINT;
  }
  if (parsed.search || parsed.hash || !parsed.hostname) {
    return DEFAULT_CARD_VIEW_CUSTOM_ENDPOINT;
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

/**
 * Resolve effective `ctx.llm` fallback model override for Card Interactive View:
 * uses explicit `cardViewFallbackModel` when set, otherwise follows `autoTitleModel`,
 * otherwise returns `null` (host default model with lowest reasoning effort).
 */
export function resolveCardViewFallbackModelOverride(
  cardViewFallbackModel: string | undefined | null,
  autoTitleModel: string | undefined | null,
): AutoTitleModelOverrideSpec | null {
  const direct = parseAutoTitleModelOverride(cardViewFallbackModel);
  if (direct) return direct;
  return parseAutoTitleModelOverride(autoTitleModel);
}

function read(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}

function write(key: string, value: string): void {
  try { window.localStorage.setItem(key, value); } catch { /* private mode */ }
}

export function loadAgentRole(): AgentRoleChoice | null {
  const raw = read(AGENT_ROLE_KEY);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AgentRoleChoice>;
    if (typeof parsed?.id !== 'string' || typeof parsed?.name !== 'string' || typeof parsed?.prompt !== 'string') return null;
    return { id: parsed.id, name: parsed.name, prompt: parsed.prompt };
  } catch {
    return null;
  }
}

export function loadExecutionBudget(): ExecutionBudget {
  const raw = read(EXECUTION_BUDGET_KEY);
  if (raw === null) return { ...DEFAULT_EXECUTION_BUDGET };
  try {
    const parsed = JSON.parse(raw) as Partial<ExecutionBudget>;
    const maxCalls = typeof parsed?.maxCalls === 'number' && Number.isFinite(parsed.maxCalls) && parsed.maxCalls > 0 ? parsed.maxCalls : DEFAULT_EXECUTION_BUDGET.maxCalls;
    const deadlineMs = typeof parsed?.deadlineMs === 'number' && Number.isFinite(parsed.deadlineMs) && parsed.deadlineMs > 0 ? parsed.deadlineMs : DEFAULT_EXECUTION_BUDGET.deadlineMs;
    return { maxCalls, deadlineMs };
  } catch {
    return { ...DEFAULT_EXECUTION_BUDGET };
  }
}

export function loadSettings(): WorkbenchSettings {
  const rawAutoTitleEnabled = read(AUTO_TITLE_ENABLED_KEY);
  const autoTitleEnabled = rawAutoTitleEnabled === null
    ? DEFAULT_AUTO_TITLE_ENABLED
    : rawAutoTitleEnabled !== 'off' && rawAutoTitleEnabled !== '0' && rawAutoTitleEnabled !== 'false';
  const rawCardViewEnabled = read(CARD_VIEW_ENABLED_KEY);
  const cardInteractiveViewEnabled = rawCardViewEnabled === null
    ? DEFAULT_CARD_VIEW_ENABLED
    : rawCardViewEnabled !== 'off' && rawCardViewEnabled !== '0' && rawCardViewEnabled !== 'false';
  const recordPresentation = read(PRESENTATION_KEY) === 'on';
  return {
    agentModel: read(AGENT_MODEL_KEY) ?? DEFAULT_AGENT_MODEL,
    agentPreset: read(AGENT_PRESET_KEY) ?? DEFAULT_AGENT_PRESET,
    agentReasoningEffort: read(AGENT_REASONING_EFFORT_KEY)?.trim() ?? DEFAULT_AGENT_REASONING_EFFORT,
    executionBudget: loadExecutionBudget(),
    agentRole: loadAgentRole(),
    recordPresentation,
    presentation: recordPresentation,
    tutorialDone: read(TUTORIAL_KEY) === '1',
    paper: read(PAPER_KEY) === 'grid' ? 'grid' : 'plain',
    theme: normalizeWorkbenchTheme(read(THEME_KEY)),
    locale: read(LOCALE_KEY) === 'en' ? 'en' : 'zh',
    autoTitleEnabled,
    autoTitleModel: normalizeAutoTitleModel(read(AUTO_TITLE_MODEL_KEY) ?? DEFAULT_AUTO_TITLE_MODEL),
    cardInteractiveViewEnabled,
    cardViewDecisionStrategy: normalizeCardViewDecisionStrategy(read(CARD_VIEW_STRATEGY_KEY)),
    cardViewDecisionModel: normalizeCardViewDecisionModel(read(CARD_VIEW_DECISION_MODEL_KEY)),
    cardViewFallbackModel: normalizeCardViewFallbackModel(read(CARD_VIEW_FALLBACK_MODEL_KEY)),
    cardViewCustomEndpoint: normalizeCardViewCustomEndpoint(read(CARD_VIEW_CUSTOM_ENDPOINT_KEY)),
  };
}

export function saveAgentModel(model: string): void {
  write(AGENT_MODEL_KEY, model);
}

export function saveAgentPreset(preset: string): void {
  write(AGENT_PRESET_KEY, preset);
}

export function saveAgentReasoningEffort(effort: string): void {
  const normalized = effort.trim();
  if (normalized === '') {
    try { window.localStorage.removeItem(AGENT_REASONING_EFFORT_KEY); } catch { /* ignore */ }
  } else {
    write(AGENT_REASONING_EFFORT_KEY, normalized);
  }
}

export function saveExecutionBudget(budget: ExecutionBudget): void {
  write(EXECUTION_BUDGET_KEY, JSON.stringify(budget));
}

export function saveAgentRole(role: AgentRoleChoice | null): void {
  if (role === null) {
    try { window.localStorage.removeItem(AGENT_ROLE_KEY); } catch { /* ignore */ }
  } else {
    write(AGENT_ROLE_KEY, JSON.stringify(role));
  }
}

export function saveRecordPresentation(on: boolean): void {
  write(PRESENTATION_KEY, on ? 'on' : 'off');
}

export function savePresentation(on: boolean): void {
  saveRecordPresentation(on);
}

export function saveTutorialDone(done: boolean): void {
  write(TUTORIAL_KEY, done ? '1' : '0');
}

export function savePaper(paper: 'plain' | 'grid'): void {
  write(PAPER_KEY, paper);
}

export function saveTheme(theme: WorkbenchTheme): void {
  write(THEME_KEY, normalizeWorkbenchTheme(theme));
}

export function saveLocale(locale: WorkbenchLocale): void {
  write(LOCALE_KEY, locale);
}

export function saveAutoTitleEnabled(enabled: boolean): void {
  write(AUTO_TITLE_ENABLED_KEY, enabled ? 'on' : 'off');
}

export function saveAutoTitleModel(model: string): void {
  const normalized = normalizeAutoTitleModel(model);
  if (normalized === '') {
    try { window.localStorage.removeItem(AUTO_TITLE_MODEL_KEY); } catch { /* ignore */ }
  } else {
    write(AUTO_TITLE_MODEL_KEY, normalized);
  }
}

export function saveCardInteractiveViewEnabled(enabled: boolean): void {
  write(CARD_VIEW_ENABLED_KEY, enabled ? 'on' : 'off');
}

export function saveCardViewDecisionStrategy(strategy: CardViewDecisionStrategy): void {
  write(CARD_VIEW_STRATEGY_KEY, normalizeCardViewDecisionStrategy(strategy));
}

export function saveCardViewDecisionModel(model: string): void {
  const normalized = normalizeCardViewDecisionModel(model);
  if (normalized === '') {
    try { window.localStorage.removeItem(CARD_VIEW_DECISION_MODEL_KEY); } catch { /* ignore */ }
  } else {
    write(CARD_VIEW_DECISION_MODEL_KEY, normalized);
  }
}

export function saveCardViewFallbackModel(model: string): void {
  const normalized = normalizeCardViewFallbackModel(model);
  if (normalized === '') {
    try { window.localStorage.removeItem(CARD_VIEW_FALLBACK_MODEL_KEY); } catch { /* ignore */ }
  } else {
    write(CARD_VIEW_FALLBACK_MODEL_KEY, normalized);
  }
}

export function saveCardViewCustomEndpoint(endpoint: string): void {
  const normalized = normalizeCardViewCustomEndpoint(endpoint);
  if (normalized === '') {
    try { window.localStorage.removeItem(CARD_VIEW_CUSTOM_ENDPOINT_KEY); } catch { /* ignore */ }
  } else {
    write(CARD_VIEW_CUSTOM_ENDPOINT_KEY, normalized);
  }
}
