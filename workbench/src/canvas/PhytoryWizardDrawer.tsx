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
import { usePhytoryCollabUi } from '../lib/phytory-collab-ui-store.ts';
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
import { fetchPhytorySnapshot } from '../lib/phytory-work-client.ts';
import { useWorkbench } from '../store.ts';

function buildDefaultWizardDraft(workItemId?: string | null, workItemTitle?: string | null): WizardDefinitionInput {
  return {
    slug: workItemId ? `wizard-${workItemId.toLowerCase()}` : 'setup-external-credentials',
    title: workItemTitle ? `人工向导：${workItemTitle}` : '外部平台凭证与环境接入向导',
    description: '每步聚焦一项人工操作；所有敏感密钥经宿主直写，不进入模型上下文与断点状态。',
    workItemId: workItemId ?? null,
    reusable: false,
    steps: [
      {
        id: 'step-console',
        title: '在外部控制台签发项目专用密钥',
        kind: 'manual',
        description: '打开外部平台控制台生成最小权限访问密钥（只读或项目受限范围）。',
        externalUrl: 'https://github.com/settings/tokens',
      },
      {
        id: 'step-env-secret',
        title: '写入项目 API 密钥到 .env',
        kind: 'secret',
        description: '经宿主掩码框直接写入工作区 .env（Git 仓会先校验 .gitignore）。',
        secretTarget: { target: 'env', key: 'EXTERNAL_API_KEY', envFile: '.env' },
      },
      {
        id: 'step-vault-secret',
        title: '写入桌面保险库令牌',
        kind: 'secret',
        description: '直接写入 OS 加密的桌面端 CredentialVault，不落盘明文。',
        secretTarget: { target: 'credential-vault', key: 'PHYTORY_SERVICE_TOKEN' },
      },
      {
        id: 'step-param',
        title: '填写非敏感环境标识',
        kind: 'param',
        description: '记录当前环境标签（非敏感参数可保存在断点续跑状态中）。',
        paramField: { key: 'TARGET_ENV_NAME', label: '目标环境', defaultValue: 'staging', required: true },
      },
      {
        id: 'step-cutover',
        title: '切换到正式环境配置',
        kind: 'irreversible',
        irreversible: true,
        boundaryConfirmNote: '该操作会切换外部写入目标且不可自动回滚，请确认已完成只读连通性检查。',
      },
    ],
  };
}

export function PhytoryWizardDrawer() {
  const target = usePhytoryCollabUi((state) => state.wizardTarget);
  const closeWizardDrawer = usePhytoryCollabUi((state) => state.closeWizardDrawer);

  const workspaceId = useWorkbench((state) => state.phytoryWorkspaceId);
  const canvasBlocked = useWorkbench((state) => state.readOnly || state.presentation || state.switchingProject);
  const nodes = useWorkbench((state) => state.nodes);
  const applyPhytorySnapshot = useWorkbench((state) => state.applyPhytorySnapshot);
  const notify = useWorkbench((state) => state.notify);

  const targetArchived = Boolean(
    target?.workItemId && nodes.some((node) => node.data.archived && (
      node.data.workItemId === target.workItemId || node.data.workItemProjection?.item.id === target.workItemId
    )),
  );
  const blocked = canvasBlocked || targetArchived;
  const isLiveBlocked = () => {
    const live = useWorkbench.getState();
    if (live.readOnly || live.presentation || live.switchingProject) return true;
    if (!target?.workItemId) return false;
    return live.nodes.some((node) => node.data.archived && (
      node.data.workItemId === target.workItemId || node.data.workItemProjection?.item.id === target.workItemId
    ));
  };

  const [loading, setLoading] = useState(false);
  const [busyStepId, setBusyStepId] = useState<string | null>(null);
  const [bundle, setBundle] = useState<WizardBundleResponse | null>(null);
  const [savedWizards, setSavedWizards] = useState<Array<{ slug: string; title: string }>>([]);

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
    setSecretInputs({});
    setReceipts({});
    setGitignoreBlock(null);
    setPendingBoundaryStepId(null);

    const boot = async () => {
      try {
        if (target.slug) {
          const loaded = await fetchPhytoryWizard(workspaceId, target.slug);
          if (cancelled) return;
          setBundle(loaded);
          setParamInputs(loaded.state.nonSensitiveParams ?? {});
        } else if (target.presetDefinition) {
          const saved = await savePhytoryWizard(workspaceId, target.presetDefinition);
          if (cancelled) return;
          setBundle(saved);
          setParamInputs(saved.state.nonSensitiveParams ?? {});
        } else {
          const list = await listPhytoryWizards(workspaceId);
          if (cancelled) return;
          setSavedWizards(list.map((w) => ({ slug: w.definition.slug, title: w.definition.title })));
          const existingForWorkItem = target.workItemId
            ? list.find((w) => w.definition.workItemId === target.workItemId)
            : null;
          if (existingForWorkItem) {
            const loaded = await fetchPhytoryWizard(workspaceId, existingForWorkItem.definition.slug);
            if (cancelled) return;
            setBundle(loaded);
            setParamInputs(loaded.state.nonSensitiveParams ?? {});
          } else {
            const draft = buildDefaultWizardDraft(target.workItemId, target.workItemTitle);
            const saved = await savePhytoryWizard(workspaceId, draft);
            if (cancelled) return;
            setBundle(saved);
            setParamInputs(saved.state.nonSensitiveParams ?? {});
          }
        }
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
      const snap = await fetchPhytorySnapshot(workspaceId);
      applyPhytorySnapshot(snap);
    } catch {
      /* ignore */
    }
  };

  const handleLoadExecutorPreset = async (executor: WizardExternalExecutorKind) => {
    if (!workspaceId || isLiveBlocked()) return;
    setLoading(true);
    try {
      const preset = buildExternalExecutorWizardPreset(executor, {
        factorySlug: target.workItemId ?? 'local-factory',
        workItemId: target.workItemId ?? null,
      });
      const saved = await savePhytoryWizard(workspaceId, preset);
      setBundle(saved);
      setParamInputs(saved.state.nonSensitiveParams ?? {});
      setSecretInputs({});
      setGitignoreBlock(null);
      notify('success', `已生成 ${executor} 接入向导（脚本已通过 bash -n 校验）`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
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
      notify('error', `请输入 ${key} 的值`);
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
      notify('success', `已通过宿主直写 ${key}（脱敏回执：${res.receipt.redactedPreview}）`);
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
        notify('error', `未能确认 .gitignore 已忽略 ${gitignoreBlock.envFile}`);
        return;
      }
      setGitignoreBlock(null);
      notify('success', `已将 ${gitignoreBlock.envFile} 补全到 .gitignore`);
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
      notify('success', '步骤已完成并更新无密文续跑状态');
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
      notify('success', `已归档可复用脚本至 ${res.archivedScriptPath}（已过 bash -n 校验）`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusyStepId(null);
    }
  };

  const handleCopyScript = async () => {
    if (!bundle?.templateSh) return;
    await writeClipboardText(bundle.templateSh);
    notify('success', '已复制经 bash -n 校验的 template.sh 脚本');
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
    notify('info', `已导出 ${bundle.definition.slug}.sh`);
  };

  return (
    <aside
      className="wb-collab-drawer nodrag nopan"
      data-wizard-drawer=""
      aria-label="人工向导抽屉"
    >
      <header className="wb-collab-head">
        <div className="wb-collab-head-title">
          <strong>人工向导（/wizard）</strong>
          <span className="wb-collab-head-sub">
            {bundle ? bundle.definition.title : '加载向导定义…'}
          </span>
        </div>
        <button
          type="button"
          className="wb-toolbar-btn"
          data-wizard-close=""
          onClick={closeWizardDrawer}
        >
          关闭
        </button>
      </header>

      <div className="wb-collab-body">
        {loading ? <p>正在加载人工向导并实时探查本地凭证键…</p> : null}

        {!loading && bundle ? (
          <>
            <section className="wb-collab-section" data-wizard-meta={bundle.definition.slug}>
              <div className="wb-collab-row">
                <span className="wb-collab-pill wb-collab-pill--safe" data-wizard-zero-secret-badge="">
                  密钥零经手 · 宿主直写
                </span>
                <span className="wb-collab-pill" data-wizard-storage-scope={bundle.storageScope}>
                  {bundle.archivedScriptPath
                    ? `已归档：${bundle.archivedScriptPath}`
                    : `临时运行态：.phytory/runtime/wizards/${bundle.definition.slug}/`}
                </span>
                <span className="wb-collab-pill wb-collab-pill--safe" data-wizard-bash-check="ok">
                  template.sh · bash -n 通过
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
                  {showScriptPreview ? '收起 template.sh' : '查看 template.sh'}
                </button>
                <button type="button" className="wb-toolbar-btn" data-wizard-copy-script="" onClick={() => void handleCopyScript()}>
                  复制脚本
                </button>
                <button type="button" className="wb-toolbar-btn" data-wizard-download-script="" onClick={handleDownloadScript}>
                  导出 .sh
                </button>
                {!bundle.archivedScriptPath ? (
                  <button
                    type="button"
                    className="wb-toolbar-btn wb-toolbar-btn--primary"
                    data-wizard-archive-btn=""
                    disabled={busyStepId === 'archive'}
                    onClick={() => void handleArchiveScript()}
                  >
                    {busyStepId === 'archive' ? '归档中…' : '长期复用并归档至 scripts/'}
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
                <div className="wb-collab-section-head"><span>切换已有向导（断点续跑）</span></div>
                <div className="wb-collab-row">
                  {savedWizards.map((w) => (
                    <button
                      key={w.slug}
                      type="button"
                      className="wb-toolbar-btn"
                      data-wizard-switch={w.slug}
                      onClick={() => {
                        if (!workspaceId) return;
                        void fetchPhytoryWizard(workspaceId, w.slug).then((loaded) => {
                          setBundle(loaded);
                          setParamInputs(loaded.state.nonSensitiveParams ?? {});
                          setSecretInputs({});
                        });
                      }}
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
                        ? '已探键跳过'
                        : done
                          ? '已完成'
                          : step.irreversible
                            ? '需边界确认'
                            : '待完成'}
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
                        一键打开外部控制台 ↗
                      </button>
                    </div>
                  ) : null}

                  {step.kind === 'secret' && step.secretTarget ? (
                    <>
                      <div className="wb-collab-row">
                        <span className="wb-collab-pill">
                          键名：<code>{step.secretTarget.key}</code>
                        </span>
                        <span className="wb-collab-pill">
                          直写目标：{step.secretTarget.target === 'env'
                            ? step.secretTarget.envFile ?? '.env'
                            : step.secretTarget.target}
                        </span>
                      </div>

                      {autoSkipped && probe ? (
                        <div className="wb-collab-banner wb-collab-banner--ok" data-wizard-probe-skip={step.id}>
                          <span>
                            宿主实时探查确认 <code>{probe.key}</code> 已配置
                            {probe.source ? `（来源：${probe.source}）` : ''}，续跑自动跳过。如需覆盖可在下方重新直写。
                          </span>
                        </div>
                      ) : null}

                      {isBlockedHere && gitignoreBlock ? (
                        <div className="wb-collab-banner wb-collab-banner--danger" role="alert" data-wizard-gitignore-gate="">
                          <strong>已阻断写入 {gitignoreBlock.envFile}</strong>
                          <span>{gitignoreBlock.message}</span>
                          <div className="wb-collab-row">
                            <button
                              type="button"
                              className="wb-toolbar-btn wb-toolbar-btn--primary"
                              data-wizard-patch-gitignore=""
                              disabled={busyStepId === step.id}
                              onClick={() => void handlePatchGitignoreAndRetry()}
                            >
                              一键补全 .gitignore 后继续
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
                          placeholder={`输入 ${step.secretTarget.key}（掩码显示，仅宿主直写）`}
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
                          {busyStepId === step.id ? '写入中…' : '宿主直写'}
                        </button>
                      </div>

                      {receipt ? (
                        <div className="wb-collab-banner wb-collab-banner--ok" data-wizard-receipt={step.id}>
                          <span>
                            脱敏回执：<code>{receipt.key}</code> 已直写至 {receipt.envFile ?? receipt.target}（{receipt.redactedPreview}），明文未进入对话上下文与断点状态。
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
                        保存参数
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
                          <strong>边界确认（不可逆步骤）</strong>
                          <span>{step.boundaryConfirmNote || '请确认已核对目标环境，该操作不可自动撤销。'}</span>
                          <div className="wb-collab-row">
                            <button
                              type="button"
                              className="wb-toolbar-btn"
                              onClick={() => setPendingBoundaryStepId(null)}
                            >
                              取消
                            </button>
                            <button
                              type="button"
                              className="wb-toolbar-btn wb-toolbar-btn--primary"
                              data-wizard-boundary-approve={step.id}
                              disabled={busyStepId === step.id}
                              onClick={() => void handleCompleteStep(step.id, { boundaryConfirmed: true })}
                            >
                              确认边界并完成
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
                            执行此不可逆步骤（需边界确认）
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
                          标记已完成
                        </button>
                      </div>
                    )
                  ) : null}
                </section>
              );
            })}

            <section className="wb-collab-section">
              <div className="wb-collab-section-head">
                <span>外部执行器快捷模板</span>
              </div>
              <div className="wb-collab-row">
                {WIZARD_EXTERNAL_EXECUTORS.map((execKind) => (
                  <button
                    key={execKind}
                    type="button"
                    className="wb-toolbar-btn"
                    data-wizard-preset={execKind}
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
