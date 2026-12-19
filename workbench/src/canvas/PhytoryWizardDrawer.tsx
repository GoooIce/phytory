/**
 * Human Wizard (`/wizard`) desktop interactive drawer & single-source `template.sh` exporter
 * (Spec #33, Ticket #47, ADR-0005).
 *
 * Security Redlines:
 * 1. Host-Only Secret Handling: masked inputs submit ONLY to host direct-write / Desktop IPC,
 *    immediately clear in-memory input state, and display only redacted receipts.
 * 2. Git `.env` `.gitignore` Hard Gate: surfaces blocking banner + one-click patch & retry.
 * 3. Zero-Secret Resume & Live Key Probing: auto-skips already configured keys on reopen.
 * 4. Irreversible Steps trigger explicit inline Boundary Confirmation before completion.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  WIZARD_EXTERNAL_EXECUTORS,
  buildExternalExecutorWizardPreset,
  type WizardDefinitionInput,
  type WizardExternalExecutorKind,
  type WizardSecretReceipt,
} from '../../../packages/workbench-protocols/src/phytory-wizard-contract.mjs';
import { writeClipboardText } from '../lib/browser-compat.ts';
import { usePhytoryCollabUi, type WizardDrawerTarget } from '../lib/phytory-collab-ui-store.ts';
import {
  ensureWorkspacePhytoryInitialized,
  type EnsureWorkspacePhytoryInitializedOptions,
  type EnsureWorkspacePhytoryInitializedResult,
} from '../lib/phytory-init-gate.ts';
import {
  archivePhytoryWizard,
  completePhytoryWizardStep,
  computeWizardStepStates,
  fetchPhytoryWizard,
  isEnvGitignoreBlockedError,
  listPhytoryWizards,
  openWizardExternalUrl,
  patchPhytoryWizardGitignore,
  savePhytoryWizard,
  submitPhytoryWizardSecret,
  type WizardBundleResponse,
} from '../lib/phytory-wizard-client.ts';
import { canWriteGraph } from '../lib/canvas-graph-transaction.ts';
import { getCollabAndGatesCopy } from '../lib/canvas-specialty-i18n.ts';
import type { WorkbenchLocale } from '../lib/settings.ts';
import { defaultWorkspaceBindingCoordinator, useWorkbench } from '../store.ts';

function buildDefaultWizardDraft(
  workItemId?: string | null,
  workItemTitle?: string | null,
  locale: WorkbenchLocale = 'zh',
): WizardDefinitionInput {
  const copy = getCollabAndGatesCopy(locale).wizard;
  return {
    slug: workItemId ? `wizard-${workItemId.toLowerCase()}` : 'setup-external-credentials',
    title: copy.draftTitle(workItemTitle),
    description: copy.draftDescription,
    workItemId: workItemId ?? null,
    reusable: false,
    steps: [
      {
        id: 'step-console',
        title: copy.stepConsoleTitle,
        kind: 'manual',
        description: copy.stepConsoleDesc,
        externalUrl: 'https://github.com/settings/tokens',
      },
      {
        id: 'step-env-secret',
        title: copy.stepEnvTitle,
        kind: 'secret',
        description: copy.stepEnvDesc,
        secretTarget: { target: 'env', key: 'EXTERNAL_API_KEY', envFile: '.env' },
      },
      {
        id: 'step-vault-secret',
        title: copy.stepVaultTitle,
        kind: 'secret',
        description: copy.stepVaultDesc,
        secretTarget: { target: 'credential-vault', key: 'PHYTORY_SERVICE_TOKEN' },
      },
      {
        id: 'step-param',
        title: copy.stepParamTitle,
        kind: 'param',
        description: copy.stepParamDesc,
        paramField: { key: 'TARGET_ENV_NAME', label: copy.stepParamLabel, defaultValue: 'staging', required: true },
      },
      {
        id: 'step-cutover',
        title: copy.stepCutoverTitle,
        kind: 'irreversible',
        irreversible: true,
        boundaryConfirmNote: copy.stepCutoverNote,
      },
    ],
  };
}

export interface WizardSummaryItem {
  slug: string;
  title: string;
}

export interface LoadWizardDrawerOnOpenOptions {
  workspaceId: string;
  target: WizardDrawerTarget;
  fetchWizard?: typeof fetchPhytoryWizard;
  listWizards?: typeof listPhytoryWizards;
  saveWizard?: typeof savePhytoryWizard;
}

/**
 * Loads an existing wizard or lists saved wizards without silently writing a
 * default template file to disk when no matching wizard exists (ADR-0039 / #303).
 */
export async function loadWizardDrawerOnOpen({
  workspaceId,
  target,
  fetchWizard = fetchPhytoryWizard,
  listWizards = listPhytoryWizards,
  saveWizard = savePhytoryWizard,
}: LoadWizardDrawerOnOpenOptions): Promise<{
  bundle: WizardBundleResponse | null;
  savedWizards: WizardSummaryItem[];
}> {
  if (target.slug) {
    const loaded = await fetchWizard(workspaceId, target.slug);
    return { bundle: loaded, savedWizards: [] };
  }
  if (target.presetDefinition) {
    const saved = await saveWizard(workspaceId, target.presetDefinition);
    return {
      bundle: saved,
      savedWizards: [{ slug: saved.definition.slug, title: saved.definition.title }],
    };
  }
  const list = await listWizards(workspaceId);
  const savedWizards = list.map((w) => ({ slug: w.definition.slug, title: w.definition.title }));
  const existingForWorkItem = target.workItemId
    ? list.find((w) => w.definition.workItemId === target.workItemId)
    : null;
  if (!existingForWorkItem) {
    return { bundle: null, savedWizards };
  }
  const loaded = await fetchWizard(workspaceId, existingForWorkItem.definition.slug);
  return { bundle: loaded, savedWizards };
}

export interface CreateWizardAfterInitGateOptions {
  workspaceId: string;
  definition: WizardDefinitionInput;
  actionLabel?: string;
  ensureInitialized?: (
    options: EnsureWorkspacePhytoryInitializedOptions,
  ) => Promise<EnsureWorkspacePhytoryInitializedResult>;
  saveWizard?: typeof savePhytoryWizard;
}

/**
 * Ensures `.phytory/` is initialized under ADR-0038 before persisting a
 * user-triggered wizard definition or executor preset.
 */
export async function createWizardAfterInitGate({
  workspaceId,
  definition,
  actionLabel,
  ensureInitialized = ensureWorkspacePhytoryInitialized,
  saveWizard = savePhytoryWizard,
}: CreateWizardAfterInitGateOptions): Promise<
  | { ok: true; bundle: WizardBundleResponse }
  | { ok: false; initGate: Exclude<EnsureWorkspacePhytoryInitializedResult, { ok: true }> }
> {
  const initGate = await ensureInitialized({
    workspaceId,
    action: 'init-workspace',
    actionLabel,
  });
  if (!initGate.ok) {
    return { ok: false, initGate };
  }
  const bundle = await saveWizard(workspaceId, definition);
  return { ok: true, bundle };
}

function upsertSavedWizard(list: WizardSummaryItem[], entry: WizardSummaryItem): WizardSummaryItem[] {
  const rest = list.filter((item) => item.slug !== entry.slug);
  return [entry, ...rest];
}

export function PhytoryWizardDrawer() {
  const target = usePhytoryCollabUi((state) => state.wizardTarget);
  const closeWizardDrawer = usePhytoryCollabUi((state) => state.closeWizardDrawer);

  const locale = useWorkbench((state) => state.locale);
  const copy = getCollabAndGatesCopy(locale).wizard;
  const workspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const canvasBlocked = useWorkbench((state) => !canWriteGraph(state, 'graph-edit').ok);
  const nodes = useWorkbench((state) => state.nodes);
  const notify = useWorkbench((state) => state.notify);

  const targetArchived = Boolean(
    target?.workItemId && nodes.some((node) => node.data.archived && (
      node.data.workItemId === target.workItemId || node.data.workItemProjection?.item.id === target.workItemId
    )),
  );
  const blocked = canvasBlocked || targetArchived;
  const isLiveBlocked = () => {
    const live = useWorkbench.getState();
    if (!canWriteGraph(live, 'graph-edit').ok) return true;
    if (!target?.workItemId) return false;
    return live.nodes.some((node) => node.data.archived && (
      node.data.workItemId === target.workItemId || node.data.workItemProjection?.item.id === target.workItemId
    ));
  };

  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busyStepId, setBusyStepId] = useState<string | null>(null);
  const [bundle, setBundle] = useState<WizardBundleResponse | null>(null);
  const [savedWizards, setSavedWizards] = useState<WizardSummaryItem[]>([]);

  // Ephemeral in-memory only secret inputs (cleared right after host direct write)
  const [secretInputs, setSecretInputs] = useState<Record<string, string>>({});
  const [paramInputs, setParamInputs] = useState<Record<string, string>>({});
  const [receipts, setReceipts] = useState<Record<string, WizardSecretReceipt>>({});
  const [gitignoreBlock, setGitignoreBlock] = useState<{ stepId: string; envFile: string; message: string } | null>(null);
  const [pendingBoundaryStepId, setPendingBoundaryStepId] = useState<string | null>(null);
  const [showScriptPreview, setShowScriptPreview] = useState(false);

  useEffect(() => {
    if (!target || !workspaceId || blocked) return;
    let cancelled = false;
    setLoading(true);
    setBundle(null);
    setSavedWizards([]);
    setSecretInputs({});
    setReceipts({});
    setGitignoreBlock(null);
    setPendingBoundaryStepId(null);
    setShowScriptPreview(false);

    const boot = async () => {
      try {
        const result = await loadWizardDrawerOnOpen({ workspaceId, target });
        if (cancelled) return;
        setSavedWizards(result.savedWizards);
        setBundle(result.bundle);
        setParamInputs(result.bundle?.state.nonSensitiveParams ?? {});
      } catch (error) {
        if (!cancelled) {
          notify('error', error instanceof Error ? error.message : String(error));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void boot();
    return () => {
      cancelled = true;
    };
  }, [target, workspaceId, blocked, notify]);

  const stepStates = useMemo(
    () => (bundle ? computeWizardStepStates(bundle.definition.steps, bundle.state.completedStepIds, bundle.keyProbes) : []),
    [bundle],
  );

  if (!target || blocked) return null;

  const refreshWorkspaceSnapshot = async () => {
    if (!workspaceId) return;
    try {
      await defaultWorkspaceBindingCoordinator.refreshActiveSnapshot();
    } catch {
      /* ignore */
    }
  };

  const applyLoadedBundle = (next: WizardBundleResponse) => {
    setBundle(next);
    setParamInputs(next.state.nonSensitiveParams ?? {});
    setSecretInputs({});
    setReceipts({});
    setGitignoreBlock(null);
    setPendingBoundaryStepId(null);
    setShowScriptPreview(false);
  };

  const handleSelectWizard = async (slug: string) => {
    if (!workspaceId || isLiveBlocked()) return;
    setLoading(true);
    try {
      const loaded = await fetchPhytoryWizard(workspaceId, slug);
      applyLoadedBundle(loaded);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  };

  const handleCreateDefaultWizard = async () => {
    if (!workspaceId || isLiveBlocked() || creating) return;
    setCreating(true);
    try {
      const draft = buildDefaultWizardDraft(target.workItemId, target.workItemTitle, useWorkbench.getState().locale);
      const created = await createWizardAfterInitGate({
        workspaceId,
        definition: draft,
        actionLabel: copy.initActionLabel,
      });
      if (!created.ok) {
        if (created.initGate.status === 'error' && created.initGate.error) {
          notify('error', created.initGate.error);
        }
        return;
      }
      applyLoadedBundle(created.bundle);
      setSavedWizards((prev) => upsertSavedWizard(prev, {
        slug: created.bundle.definition.slug,
        title: created.bundle.definition.title,
      }));
      notify('success', copy.notifyDefaultCreated);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setCreating(false);
    }
  };

  const handleLoadExecutorPreset = async (executor: WizardExternalExecutorKind) => {
    if (!workspaceId || isLiveBlocked() || creating) return;
    setCreating(true);
    try {
      const preset = buildExternalExecutorWizardPreset(executor, {
        factorySlug: target.workItemId ?? 'local-factory',
        workItemId: target.workItemId ?? null,
      });
      const created = await createWizardAfterInitGate({
        workspaceId,
        definition: preset,
        actionLabel: copy.initActionLabel,
      });
      if (!created.ok) {
        if (created.initGate.status === 'error' && created.initGate.error) {
          notify('error', created.initGate.error);
        }
        return;
      }
      applyLoadedBundle(created.bundle);
      setSavedWizards((prev) => upsertSavedWizard(prev, {
        slug: created.bundle.definition.slug,
        title: created.bundle.definition.title,
      }));
      notify('success', copy.notifyPresetReady(executor));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setCreating(false);
    }
  };

  const handleSubmitSecret = async (
    stepId: string,
    key: string,
    secretTarget: 'env' | 'credential-vault' | 'gh-secret',
    envFile = '.env',
  ) => {
    if (!workspaceId || !bundle || isLiveBlocked()) return;
    const rawValue = secretInputs[stepId] ?? '';
    if (!rawValue) {
      notify('error', copy.notifyEnterSecret(key));
      return;
    }
    setBusyStepId(stepId);
    setGitignoreBlock(null);
    try {
      const res = await submitPhytoryWizardSecret(workspaceId, bundle.definition.slug, {
        stepId,
        key,
        target: secretTarget,
        value: rawValue,
      });
      // Immediately scrub plaintext from React state
      setSecretInputs((prev) => ({ ...prev, [stepId]: '' }));
      setReceipts((prev) => ({ ...prev, [stepId]: res.receipt }));
      setBundle((prev) => (prev
        ? {
            ...prev,
            ...(res.state ? { state: res.state } : {}),
            ...(res.keyProbes ? { keyProbes: res.keyProbes } : {}),
          }
        : prev));
      notify('success', copy.notifySecretWritten(key, res.receipt.redactedPreview));
    } catch (error) {
      if (isEnvGitignoreBlockedError(error)) {
        const blockedFile = typeof error.details?.envFile === 'string' ? error.details.envFile : envFile;
        setGitignoreBlock({ stepId, envFile: blockedFile, message: error.message });
      } else {
        notify('error', error instanceof Error ? error.message : String(error));
      }
    } finally {
      setBusyStepId(null);
    }
  };

  const handlePatchGitignoreAndRetry = async () => {
    if (!workspaceId || !bundle || !gitignoreBlock || isLiveBlocked()) return;
    const blockedStep = bundle.definition.steps.find((s) => s.id === gitignoreBlock.stepId);
    setBusyStepId(gitignoreBlock.stepId);
    try {
      const patched = await patchPhytoryWizardGitignore(workspaceId, gitignoreBlock.envFile);
      if (!patched.ignored) {
        notify('error', copy.notifyGitignoreUnconfirmed(gitignoreBlock.envFile));
        return;
      }
      setGitignoreBlock(null);
      notify('success', copy.notifyGitignorePatched(gitignoreBlock.envFile));
      if (blockedStep?.secretTarget && secretInputs[blockedStep.id]) {
        await handleSubmitSecret(
          blockedStep.id,
          blockedStep.secretTarget.key,
          blockedStep.secretTarget.target,
          blockedStep.secretTarget.envFile ?? '.env',
        );
      }
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusyStepId(null);
    }
  };

  const handleCompleteStep = async (stepId: string, options?: { paramValue?: string; boundaryConfirmed?: boolean }) => {
    if (!workspaceId || !bundle || isLiveBlocked()) return;
    setBusyStepId(stepId);
    try {
      const res = await completePhytoryWizardStep(workspaceId, bundle.definition.slug, {
        stepId,
        paramValue: options?.paramValue,
        boundaryConfirmed: options?.boundaryConfirmed === true,
      });
      setPendingBoundaryStepId(null);
      setBundle((prev) => (prev ? { ...prev, state: res.state, keyProbes: res.keyProbes } : prev));
      notify('success', copy.notifyStepCompleted);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusyStepId(null);
    }
  };

  const handleArchiveScript = async () => {
    if (!workspaceId || !bundle || isLiveBlocked()) return;
    setBusyStepId('archive');
    try {
      const res = await archivePhytoryWizard(workspaceId, bundle.definition.slug);
      setBundle((prev) => (prev
        ? {
            ...prev,
            state: res.state,
            storageScope: 'archived',
            archivedScriptPath: res.archivedScriptPath,
          }
        : prev));
      await refreshWorkspaceSnapshot();
      notify('success', copy.notifyArchived(res.archivedScriptPath));
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusyStepId(null);
    }
  };

  const handleCopyScript = async () => {
    if (!bundle?.templateSh) return;
    await writeClipboardText(bundle.templateSh);
    notify('success', copy.notifyCopiedScript);
  };

  const handleDownloadScript = () => {
    if (!bundle?.templateSh) return;
    const blob = new Blob([bundle.templateSh], { type: 'text/x-shellscript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${bundle.definition.slug}.sh`;
    a.click();
    URL.revokeObjectURL(url);
    notify('info', copy.notifyDownloadedScript(bundle.definition.slug));
  };

  return (
    <aside
      className="wb-collab-drawer nodrag nopan"
      data-wizard-drawer=""
      data-phytory-wizard-drawer=""
      aria-label={copy.drawerAriaLabel}
    >
      <header className="wb-collab-head">
        <div className="wb-collab-head-title">
          <strong>{copy.drawerTitle}</strong>
          <span className="wb-collab-head-sub">
            {loading ? copy.loadingDef : bundle ? bundle.definition.title : copy.emptySubtitle}
          </span>
        </div>
        <button
          type="button"
          className="wb-toolbar-btn"
          data-wizard-close=""
          onClick={closeWizardDrawer}
        >
          {copy.closeBtn}
        </button>
      </header>

      <div className="wb-collab-body">
        {loading ? <p>{copy.loadingProbes}</p> : null}

        {!loading && bundle ? (
          <>
            <section className="wb-collab-section" data-wizard-meta={bundle.definition.slug}>
              <div className="wb-collab-row">
                <span className="wb-collab-pill wb-collab-pill--safe" data-wizard-zero-secret-badge="">
                  {copy.zeroSecretBadge}
                </span>
                <span className="wb-collab-pill" data-wizard-storage-scope={bundle.storageScope}>
                  {bundle.archivedScriptPath
                    ? copy.archivedScope(bundle.archivedScriptPath)
                    : copy.runtimeScope(bundle.definition.slug)}
                </span>
                <span className="wb-collab-pill wb-collab-pill--safe" data-wizard-bash-check="ok">
                  {copy.bashCheckOk}
                </span>
              </div>

              {bundle.definition.description ? (
                <p style={{ margin: 0, color: 'var(--color-ink-muted)', fontSize: 12.5 }}>{bundle.definition.description}</p>
              ) : null}

              <div className="wb-collab-row">
                <button
                  type="button"
                  className="wb-toolbar-btn"
                  data-wizard-toggle-script=""
                  onClick={() => setShowScriptPreview((v) => !v)}
                >
                  {showScriptPreview ? copy.hideScriptBtn : copy.showScriptBtn}
                </button>
                <button type="button" className="wb-toolbar-btn" data-wizard-copy-script="" onClick={() => void handleCopyScript()}>
                  {copy.copyScriptBtn}
                </button>
                <button type="button" className="wb-toolbar-btn" data-wizard-download-script="" onClick={handleDownloadScript}>
                  {copy.downloadScriptBtn}
                </button>
                {!bundle.archivedScriptPath ? (
                  <button
                    type="button"
                    className="wb-toolbar-btn wb-toolbar-btn--primary"
                    data-wizard-archive-btn=""
                    disabled={busyStepId === 'archive'}
                    onClick={() => void handleArchiveScript()}
                  >
                    {busyStepId === 'archive' ? copy.archivingBtn : copy.archiveBtn}
                  </button>
                ) : null}
              </div>

              {showScriptPreview ? (
                <pre className="wb-collab-pre" data-wizard-script-preview="">
                  {bundle.templateSh}
                </pre>
              ) : null}
            </section>

            {savedWizards.length > 1 ? (
              <section className="wb-collab-section">
                <div className="wb-collab-section-head"><span>{copy.switchSavedHeading}</span></div>
                <div className="wb-collab-row">
                  {savedWizards.map((w) => (
                    <button
                      key={w.slug}
                      type="button"
                      className="wb-toolbar-btn"
                      data-wizard-switch={w.slug}
                      onClick={() => void handleSelectWizard(w.slug)}
                    >
                      {w.title}
                    </button>
                  ))}
                </div>
              </section>
            ) : null}

            {stepStates.map(({ step, done, autoSkipped, probe }, index) => {
              const receipt = receipts[step.id];
              const isBlockedHere = gitignoreBlock?.stepId === step.id;
              const isConfirmingBoundary = pendingBoundaryStepId === step.id;
              return (
                <section
                  key={step.id}
                  className={`wb-wizard-step${done ? ' is-done' : ''}${step.irreversible ? ' is-irreversible' : ''}`}
                  data-wizard-step={step.id}
                  data-wizard-step-done={done ? 'true' : 'false'}
                  data-wizard-step-autoskipped={autoSkipped ? 'true' : 'false'}
                >
                  <div className="wb-wizard-step-head">
                    <span className="wb-wizard-step-title">
                      {index + 1}. {step.title}
                    </span>
                    <span className={`wb-collab-pill ${done ? 'wb-collab-pill--safe' : step.irreversible ? 'wb-collab-pill--warn' : ''}`}>
                      {autoSkipped
                        ? copy.statusAutoSkipped
                        : done
                          ? copy.statusDone
                          : step.irreversible
                            ? copy.statusBoundary
                            : copy.statusPending}
                    </span>
                  </div>

                  {step.description ? (
                    <p style={{ margin: 0, fontSize: 12, color: 'var(--color-ink-muted)', lineHeight: 1.45 }}>{step.description}</p>
                  ) : null}

                  {step.externalUrl ? (
                    <div className="wb-collab-row">
                      <button
                        type="button"
                        className="wb-toolbar-btn"
                        data-wizard-open-url={step.id}
                        onClick={() => void openWizardExternalUrl(step.externalUrl!)}
                      >
                        {copy.openExternalBtn}
                      </button>
                    </div>
                  ) : null}

                  {step.kind === 'secret' && step.secretTarget ? (
                    <>
                      <div className="wb-collab-row">
                        <span className="wb-collab-pill">
                          {copy.secretKeyPrefix}<code>{step.secretTarget.key}</code>
                        </span>
                        <span className="wb-collab-pill">
                          {copy.secretTargetPrefix}{step.secretTarget.target === 'env'
                            ? step.secretTarget.envFile ?? '.env'
                            : step.secretTarget.target}
                        </span>
                      </div>

                      {autoSkipped && probe ? (
                        <div className="wb-collab-banner wb-collab-banner--ok" data-wizard-probe-skip={step.id}>
                          <span>
                            {copy.probeSkipBefore}<code>{probe.key}</code>
                            {probe.source ? copy.probeSkipSource(probe.source) : ''}{copy.probeSkipAfter}
                          </span>
                        </div>
                      ) : null}

                      {isBlockedHere && gitignoreBlock ? (
                        <div className="wb-collab-banner wb-collab-banner--danger" role="alert" data-wizard-gitignore-gate="">
                          <strong>{copy.gitignoreBlockedTitle(gitignoreBlock.envFile)}</strong>
                          <span>{gitignoreBlock.message}</span>
                          <div className="wb-collab-row">
                            <button
                              type="button"
                              className="wb-toolbar-btn wb-toolbar-btn--primary"
                              data-wizard-patch-gitignore=""
                              disabled={busyStepId === step.id}
                              onClick={() => void handlePatchGitignoreAndRetry()}
                            >
                              {copy.patchGitignoreBtn}
                            </button>
                          </div>
                        </div>
                      ) : null}

                      <div className="wb-collab-row">
                        <input
                          type="password"
                          autoComplete="off"
                          spellCheck={false}
                          className="wb-collab-input"
                          style={{ flex: '1 1 200px' }}
                          data-wizard-secret-input={step.id}
                          placeholder={copy.secretPlaceholder(step.secretTarget.key)}
                          value={secretInputs[step.id] ?? ''}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSecretInputs((prev) => ({ ...prev, [step.id]: val }));
                          }}
                        />
                        <button
                          type="button"
                          className="wb-toolbar-btn wb-toolbar-btn--primary"
                          data-wizard-secret-submit={step.id}
                          disabled={busyStepId === step.id}
                          onClick={() => void handleSubmitSecret(
                            step.id,
                            step.secretTarget!.key,
                            step.secretTarget!.target,
                            step.secretTarget!.envFile ?? '.env',
                          )}
                        >
                          {busyStepId === step.id ? copy.writingSecretBtn : copy.writeSecretBtn}
                        </button>
                      </div>

                      {receipt ? (
                        <div className="wb-collab-banner wb-collab-banner--ok" data-wizard-receipt={step.id}>
                          <span>
                            {copy.receiptBefore}<code>{receipt.key}</code>{copy.receiptMid(receipt.envFile ?? receipt.target, receipt.redactedPreview)}
                          </span>
                        </div>
                      ) : null}
                    </>
                  ) : null}

                  {step.kind === 'param' && step.paramField ? (
                    <div className="wb-collab-row">
                      <input
                        className="wb-collab-input"
                        style={{ flex: '1 1 200px' }}
                        data-wizard-param-input={step.id}
                        placeholder={step.paramField.defaultValue || step.paramField.label}
                        value={paramInputs[step.paramField.key] ?? step.paramField.defaultValue ?? ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          setParamInputs((prev) => ({ ...prev, [step.paramField!.key]: val }));
                        }}
                      />
                      <button
                        type="button"
                        className="wb-toolbar-btn wb-toolbar-btn--primary"
                        data-wizard-param-submit={step.id}
                        disabled={busyStepId === step.id}
                        onClick={() => void handleCompleteStep(step.id, {
                          paramValue: paramInputs[step.paramField!.key] ?? step.paramField!.defaultValue ?? '',
                        })}
                      >
                        {copy.saveParamBtn}
                      </button>
                    </div>
                  ) : null}

                  {step.commandPreview ? (
                    <pre className="wb-collab-pre" style={{ maxHeight: 80 }}>{step.commandPreview}</pre>
                  ) : null}

                  {step.kind !== 'secret' && step.kind !== 'param' && !done ? (
                    step.irreversible ? (
                      isConfirmingBoundary ? (
                        <div className="wb-collab-banner wb-collab-banner--warn" data-wizard-boundary-confirm={step.id}>
                          <strong>{copy.boundaryConfirmTitle}</strong>
                          <span>{step.boundaryConfirmNote || copy.boundaryConfirmFallback}</span>
                          <div className="wb-collab-row">
                            <button
                              type="button"
                              className="wb-toolbar-btn"
                              onClick={() => setPendingBoundaryStepId(null)}
                            >
                              {copy.cancelBtn}
                            </button>
                            <button
                              type="button"
                              className="wb-toolbar-btn wb-toolbar-btn--primary"
                              data-wizard-boundary-approve={step.id}
                              disabled={busyStepId === step.id}
                              onClick={() => void handleCompleteStep(step.id, { boundaryConfirmed: true })}
                            >
                              {copy.approveBoundaryBtn}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="wb-collab-row">
                          <button
                            type="button"
                            className="wb-toolbar-btn"
                            data-wizard-trigger-boundary={step.id}
                            onClick={() => setPendingBoundaryStepId(step.id)}
                          >
                            {copy.triggerBoundaryBtn}
                          </button>
                        </div>
                      )
                    ) : (
                      <div className="wb-collab-row">
                        <button
                          type="button"
                          className="wb-toolbar-btn"
                          data-wizard-complete-step={step.id}
                          disabled={busyStepId === step.id}
                          onClick={() => void handleCompleteStep(step.id)}
                        >
                          {copy.markCompleteBtn}
                        </button>
                      </div>
                    )
                  ) : null}
                </section>
              );
            })}

            <section className="wb-collab-section">
              <div className="wb-collab-section-head">
                <span>{copy.executorPresetsHeading}</span>
              </div>
              <div className="wb-collab-row">
                {WIZARD_EXTERNAL_EXECUTORS.map((execKind) => (
                  <button
                    key={execKind}
                    type="button"
                    className="wb-toolbar-btn"
                    data-wizard-preset={execKind}
                    disabled={creating}
                    onClick={() => void handleLoadExecutorPreset(execKind)}
                  >
                    {execKind}
                  </button>
                ))}
              </div>
            </section>
          </>
        ) : null}

        {!loading && !bundle ? (
          <>
            <section className="wb-collab-section" data-wizard-empty-state="">
              <div className="wb-collab-section-head">
                <span>{copy.emptyHeading}</span>
              </div>
              <p style={{ margin: 0, color: 'var(--color-ink-muted)', fontSize: 12.5, lineHeight: 1.5 }}>
                {target.workItemId ? copy.emptyBodyForWorkItem(target.workItemId) : copy.emptyBody}
              </p>
              <div className="wb-collab-row">
                <button
                  type="button"
                  className="wb-toolbar-btn wb-toolbar-btn--primary"
                  data-wizard-create-default=""
                  disabled={creating}
                  onClick={() => void handleCreateDefaultWizard()}
                >
                  {creating ? copy.creatingBtn : copy.createDefaultBtn}
                </button>
              </div>
            </section>

            {savedWizards.length > 0 ? (
              <section className="wb-collab-section">
                <div className="wb-collab-section-head"><span>{copy.existingWizardsHeading}</span></div>
                <div className="wb-collab-row">
                  {savedWizards.map((w) => (
                    <button
                      key={w.slug}
                      type="button"
                      className="wb-toolbar-btn"
                      data-wizard-switch={w.slug}
                      onClick={() => void handleSelectWizard(w.slug)}
                    >
                      {w.title}
                    </button>
                  ))}
                </div>
              </section>
            ) : null}

            <section className="wb-collab-section">
              <div className="wb-collab-section-head">
                <span>{copy.executorPresetsHeading}</span>
              </div>
              <div className="wb-collab-row">
                {WIZARD_EXTERNAL_EXECUTORS.map((execKind) => (
                  <button
                    key={execKind}
                    type="button"
                    className="wb-toolbar-btn"
                    data-wizard-preset={execKind}
                    disabled={creating}
                    onClick={() => void handleLoadExecutorPreset(execKind)}
                  >
                    {execKind}
                  </button>
                ))}
              </div>
            </section>
          </>
        ) : null}
      </div>
    </aside>
  );
}
