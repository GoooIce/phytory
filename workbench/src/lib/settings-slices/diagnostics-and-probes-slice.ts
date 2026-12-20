/**
 * Settings Domain Slice 5: Auto-Titling Selection & Host Diagnostics
 * Controllers (ADR-0013 / ADR-0024 / ADR-0043).
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { toCanvasModelId } from '../dsh-model-id.ts';
import { shortModelDisplayName, type ResolvedModelCatalogEntry } from '../execution-channel.ts';
import type {
  HostModel,
  HostModelCatalog,
} from '../host-bridge.ts';
import {
  getDefaultHostEnvironmentPort,
  type HostDiagnosticsSnapshot,
  type HostEnvironmentPort,
} from '../host-environment-port.ts';
import {
  DEFAULT_AGENT_MODEL,
  DEFAULT_AUTO_TITLE_MODEL,
  normalizeAutoTitleModel,
  type WorkbenchLocale,
} from '../settings.ts';

// ── Pure Derivations ─────────────────────────────────────────────────────────

export function deriveAutoTitlingSelection(input: {
  autoTitleModel: string;
  modelCatalog: HostModelCatalog;
  resolvedHostDefault: ResolvedModelCatalogEntry;
  locale: WorkbenchLocale;
}): {
  overrideOptions: readonly HostModel[];
  selectedCanvasModel: string;
  hasSelectedInCatalog: boolean;
  defaultOptionLabel: string;
} {
  const { autoTitleModel, modelCatalog, resolvedHostDefault, locale } = input;
  const overrideOptions = modelCatalog.models.filter((entry) => entry.id !== DEFAULT_AGENT_MODEL);
  const normalized = normalizeAutoTitleModel(autoTitleModel);
  const selectedCanvasModel = !normalized
    ? DEFAULT_AUTO_TITLE_MODEL
    : (() => {
        const canvasId = toCanvasModelId(normalized);
        return canvasId === DEFAULT_AGENT_MODEL ? DEFAULT_AUTO_TITLE_MODEL : canvasId;
      })();
  const hasSelectedInCatalog = selectedCanvasModel === DEFAULT_AUTO_TITLE_MODEL
    || overrideOptions.some((entry) => entry.id === selectedCanvasModel);
  const defaultShortName = resolvedHostDefault.model
    ? shortModelDisplayName(resolvedHostDefault.model, locale)
    : (modelCatalog.defaultSelection?.model ? shortModelDisplayName(modelCatalog.defaultSelection.model, locale) : null);
  const defaultOptionLabel = locale === 'en'
    ? (defaultShortName ? `Follow host default model (lowest effort · ${defaultShortName})` : 'Follow host default model (lowest effort)')
    : (defaultShortName ? `跟随宿主默认模型（最低推理强度 · ${defaultShortName}）` : '跟随宿主默认模型（最低推理强度）');

  return {
    overrideOptions,
    selectedCanvasModel,
    hasSelectedInCatalog,
    defaultOptionLabel,
  };
}

// ── Host Diagnostics Controller ──────────────────────────────────────────────

export interface HostDiagnosticsController {
  getSnapshot(): HostDiagnosticsSnapshot;
  subscribe(listener: () => void): () => void;
  loadDiagnostics(): Promise<HostDiagnosticsSnapshot>;
}

export function createHostDiagnosticsController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): HostDiagnosticsController {
  const listeners = new Set<() => void>();
  let snapshot: HostDiagnosticsSnapshot = Object.freeze({
    version: null,
    sessionCount: null,
    error: null,
  });

  const emit = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        /* subscriber owns errors */
      }
    }
  };

  const loadDiagnostics = async (): Promise<HostDiagnosticsSnapshot> => {
    snapshot = Object.freeze({ ...snapshot, error: null });
    emit();
    const next = await env.runtime.readHostDiagnostics();
    snapshot = Object.freeze(next);
    emit();
    return snapshot;
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    loadDiagnostics,
  };
}

export function useHostDiagnosticsController(
  env: HostEnvironmentPort = getDefaultHostEnvironmentPort(),
): {
  snapshot: HostDiagnosticsSnapshot;
  loadDiagnostics: () => void;
} {
  const controller = useMemo(() => createHostDiagnosticsController(env), [env]);
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  useEffect(() => {
    void controller.loadDiagnostics();
  }, [controller]);
  return {
    snapshot,
    loadDiagnostics: () => {
      void controller.loadDiagnostics();
    },
  };
}
