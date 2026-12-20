import { useEffect, useState } from 'react';
import type {
  DesktopVoiceAsrProvider,
  DesktopVoiceSubmitMode,
} from '../../../../packages/workbench-protocols/src/desktop-ipc-contract.mjs';
import { SENSEVOICE_ASSET_LOCK } from '../../../../packages/workbench-protocols/src/voice-runtime-contract.mjs';
import type { HostEnvironmentPort } from '../../lib/host-environment-port.ts';
import type { WorkbenchLocale } from '../../lib/settings.ts';
import {
  useVoiceModelController,
  type VoiceModelControllerOptions,
} from '../../lib/settings-slices/voice-model-slice.ts';

function formatMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function phaseLabel(phase: string, isEn: boolean, offlineImported: boolean): string {
  if (phase === 'standby' || phase === 'ready') {
    if (offlineImported) return isEn ? 'Ready (Offline Import)' : '就绪（离线导入）';
    return isEn ? 'Ready (Verified)' : '就绪（已校验）';
  }
  if (phase === 'downloading') return isEn ? 'Downloading…' : '下载中…';
  if (phase === 'checking') return isEn ? 'Checking…' : '校验中…';
  if (phase === 'cancelling') return isEn ? 'Cancelling…' : '取消中…';
  if (phase === 'cancelled') return isEn ? 'Cancelled' : '已取消';
  if (phase === 'failed') return isEn ? 'Failed' : '准备失败';
  return isEn ? 'Not Prepared' : '未准备';
}

function micStatusLabel(status: string, isEn: boolean): string {
  if (status === 'granted') return isEn ? 'Granted' : '已授权';
  if (status === 'denied') return isEn ? 'Denied' : '已拒绝';
  if (status === 'restricted') return isEn ? 'Restricted' : '受系统限制';
  if (status === 'not-determined') return isEn ? 'Not requested yet' : '尚未请求';
  return isEn ? 'Unavailable / Browser' : '当前环境不可用';
}

export function VoiceModelSettingsSection({
  focused = false,
  locale = 'zh',
  env,
  initialState,
}: {
  focused?: boolean;
  locale?: WorkbenchLocale;
  env?: HostEnvironmentPort;
  initialState?: VoiceModelControllerOptions['initialState'];
}) {
  const { snapshot, controller, downloadSources } = useVoiceModelController(env, {
    loadOnStart: !initialState,
    initialState,
    locale,
  });
  const isEn = locale === 'en';

  const [offlineModelInput, setOfflineModelInput] = useState(snapshot.offlineModelDirectory);
  const [offlineVadInput, setOfflineVadInput] = useState(snapshot.offlineVadModelPath);

  useEffect(() => {
    setOfflineModelInput(snapshot.offlineModelDirectory);
  }, [snapshot.offlineModelDirectory]);

  useEffect(() => {
    setOfflineVadInput(snapshot.offlineVadModelPath);
  }, [snapshot.offlineVadModelPath]);

  const prep = snapshot.runtimeStatus?.preparation;
  const phase = prep?.phase ?? 'unprepared';
  const isPreparing = phase === 'downloading' || phase === 'checking' || phase === 'cancelling';
  const isReady = phase === 'standby' || phase === 'ready';
  const isMicDenied = snapshot.micStatus === 'denied' || snapshot.micStatus === 'restricted';

  const progressPct = prep && prep.totalBytes > 0
    ? Math.min(100, Math.round((prep.completedBytes / prep.totalBytes) * 100))
    : 0;

  return (
    <section
      className="wb-settings-card"
      data-settings-section="voice-model"
      data-settings-focused={focused ? 'true' : undefined}
      tabIndex={focused ? -1 : undefined}
    >
      <div className="wb-settings-card-head">
        <h2>{isEn ? 'Live Voice Models & Microphone' : '实时语音模型与麦克风'}</h2>
        <span className="wb-auto-title-audit-tag" data-voice-model-phase={phase}>
          {phaseLabel(phase, isEn, Boolean(prep?.offlineImported))}
        </span>
      </div>

      <p className="wb-settings-note">
        {isEn
          ? `On-demand SenseVoice-Small int8 (${formatMb(SENSEVOICE_ASSET_LOCK.model.bytes)}) + Silero VAD (${formatMb(SENSEVOICE_ASSET_LOCK.vad.bytes)}) with mandatory byte-size and SHA-256 verification (0 MB added to installer). Raw audio stays strictly transient in memory.`
          : `按需下载 SenseVoice-Small int8（${formatMb(SENSEVOICE_ASSET_LOCK.model.bytes)}）与 Silero VAD（${formatMb(SENSEVOICE_ASSET_LOCK.vad.bytes)}），强制校验文件体积与 SHA-256（主安装包 0 MB 增量）。原始录音全程仅驻留内存，绝不落盘。`}
      </p>

      {/* macOS / OS Microphone Permission Status & Denied Recovery Guidance */}
      <div className="wb-voice-settings-block" data-voice-mic-status-block="">
        <div className="wb-settings-card-head">
          <strong>{isEn ? 'Microphone Permission' : '系统麦克风权限'}</strong>
          <span className="wb-auto-title-audit-tag" data-voice-mic-status={snapshot.micStatus}>
            {micStatusLabel(snapshot.micStatus, isEn)}
          </span>
        </div>
        {isMicDenied ? (
          <div className="wb-index-warning" role="alert" data-voice-mic-denied-card="">
            <p className="wb-settings-note">
              {isEn
                ? 'Microphone access is denied in macOS System Settings. Enable Phytory under Privacy & Security → Microphone, then return to resume Live Voice Listening.'
                : '系统已拒绝 Phytory 的麦克风权限。请前往「系统设置 → 隐私与安全性 → 麦克风」勾选启用 Phytory，再返回开启实时语音监听。'}
            </p>
            <div className="wb-settings-actions">
              <button
                type="button"
                className="wb-toolbar-btn"
                disabled={!snapshot.canOpenMicSettings}
                onClick={() => { void controller.openMicrophoneSystemSettings(); }}
                data-voice-open-mic-settings=""
              >
                {isEn ? 'Open System Settings → Microphone' : '打开系统设置 → 麦克风'}
              </button>
              <button
                type="button"
                className="wb-toolbar-btn"
                onClick={() => { void controller.refreshPermissionStatus(); }}
                data-voice-refresh-mic-status=""
              >
                {isEn ? 'Re-check status' : '重新检测状态'}
              </button>
            </div>
          </div>
        ) : (
          <p className="wb-settings-note">
            {isEn
              ? 'Audio-only permission is requested lazily only when you start Live Voice Listening (camera video is always rejected).'
              : '仅在您主动开启实时语音监听时申请纯音频权限（始终拒绝摄像头视频与非主窗口媒体请求）。'}
          </p>
        )}
      </div>

      {/* ASR Engine & Submit Mode Selectors */}
      <div className="wb-voice-settings-grid">
        <label className="wb-settings-field">
          <span>{isEn ? 'Speech recognition engine' : '语音识别引擎'}</span>
          <select
            value={snapshot.provider}
            disabled={snapshot.busy}
            data-voice-provider-select=""
            onChange={(event) => {
              void controller.setProvider(event.currentTarget.value as DesktopVoiceAsrProvider);
            }}
          >
            <option value="auto">
              {isEn ? 'Auto (Local SenseVoice → Cloud fallback)' : '自动（优先本地 SenseVoice，可回退云端 ASR）'}
            </option>
            <option value="sensevoice-local">
              {isEn ? 'Local SenseVoice-Small (INT8, offline)' : '本地 SenseVoice-Small（INT8，离线）'}
            </option>
            <option value="deepseek-asr">
              {isEn ? 'Cloud DeepSeek ASR' : '云端 DeepSeek ASR'}
            </option>
          </select>
        </label>

        <label className="wb-settings-field">
          <span>{isEn ? 'Voice submission mode' : '语音提交方式'}</span>
          <select
            value={snapshot.submitMode}
            disabled={snapshot.busy}
            data-voice-submit-mode-select=""
            onChange={(event) => {
              void controller.setSubmitMode(event.currentTarget.value as DesktopVoiceSubmitMode);
            }}
          >
            <option value="auto-countdown">
              {isEn ? 'Auto-submit after 1.2 s cancellable countdown' : '停顿后经 1.2 s 可取消倒计时自动提交'}
            </option>
            <option value="draft-only">
              {isEn ? 'Fill composer draft only (manual send)' : '仅填输入框草稿（手动发送）'}
            </option>
          </select>
        </label>
      </div>

      {/* On-Demand Model Download & Mirror Switch */}
      <div className="wb-voice-settings-block" data-voice-download-block="">
        <label className="wb-settings-field">
          <span>{isEn ? 'Model download mirror' : '模型下载源（按需拉取）'}</span>
          <select
            value={snapshot.downloadSource ?? ''}
            disabled={isPreparing || snapshot.busy}
            data-voice-mirror-select=""
            onChange={(event) => {
              controller.setPreferredDownloadSource(event.currentTarget.value || null);
            }}
          >
            <option value="">
              {isEn ? 'Auto probe fastest source (HF + Mirror)' : '自动探速优选（HuggingFace + 镜像源）'}
            </option>
            {downloadSources.map((origin) => (
              <option key={origin} value={origin}>{origin}</option>
            ))}
          </select>
        </label>

        {isPreparing ? (
          <div className="wb-voice-prep-progress" role="status" data-voice-prep-progress="">
            <div className="wb-voice-prep-progress-head">
              <span>
                {prep?.resource
                  ? `${isEn ? 'Downloading' : '正在下载'} ${prep.resource}`
                  : (isEn ? 'Verifying local model assets…' : '正在校验模型文件与 SHA-256…')}
              </span>
              {prep && prep.totalBytes > 0 ? (
                <span className="wb-voice-mono">
                  {formatMb(prep.completedBytes)} / {formatMb(prep.totalBytes)} ({progressPct}%)
                </span>
              ) : null}
            </div>
            <div className="wb-voice-progress-track" aria-hidden="true">
              <div
                className="wb-voice-progress-fill"
                style={{ width: `${Math.max(4, progressPct)}%` }}
              />
            </div>
          </div>
        ) : null}

        <div className="wb-settings-actions">
          {isPreparing ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              onClick={() => { void controller.cancelPrepare(); }}
              data-voice-prepare-cancel=""
            >
              {isEn ? 'Cancel preparation' : '取消准备并清理子进程'}
            </button>
          ) : (
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={snapshot.busy}
              onClick={() => { void controller.startPrepare(); }}
              data-voice-prepare-start=""
            >
              {isReady
                ? (isEn ? 'Re-verify local models' : '重新校验本地模型')
                : (phase === 'failed' || phase === 'cancelled'
                    ? (isEn ? 'Retry (reuse verified files)' : '重试准备（复用已校验文件）')
                    : (isEn ? 'Download & prepare models' : '下载并准备本地模型'))}
            </button>
          )}
        </div>
      </div>

      {/* Offline Import Directory & Silero VAD Path (Zero External Network Requests) */}
      <div className="wb-voice-settings-block" data-voice-offline-block="">
        <strong>{isEn ? 'Offline Model Import (Zero Network)' : '离线目录导入（零外部网络请求）'}</strong>
        <p className="wb-settings-note">
          {isEn
            ? 'Specify an existing local SenseVoice directory (containing model.int8.onnx & tokens.txt) and silero_vad.onnx path to run completely offline.'
            : '指定本地已有的 SenseVoice 模型目录（含 model.int8.onnx 与 tokens.txt）与 silero_vad.onnx 路径，全程零外部联网请求。'}
        </p>
        <label className="wb-settings-field">
          <span>{isEn ? 'Local model directory' : '本地模型目录'}</span>
          <input
            type="text"
            className="wb-report-filter-input"
            value={offlineModelInput}
            placeholder="/path/to/sensevoice-onnx"
            disabled={snapshot.busy || isPreparing}
            data-voice-offline-model-dir=""
            onChange={(event) => setOfflineModelInput(event.currentTarget.value)}
          />
        </label>
        <label className="wb-settings-field">
          <span>{isEn ? 'Local Silero VAD file path' : '本地 Silero VAD 模型路径'}</span>
          <input
            type="text"
            className="wb-report-filter-input"
            value={offlineVadInput}
            placeholder="/path/to/silero_vad.onnx"
            disabled={snapshot.busy || isPreparing}
            data-voice-offline-vad-path=""
            onChange={(event) => setOfflineVadInput(event.currentTarget.value)}
          />
        </label>
        <div className="wb-settings-actions">
          <button
            type="button"
            className="wb-toolbar-btn"
            disabled={snapshot.busy || isPreparing || (!offlineModelInput.trim() && !offlineVadInput.trim())}
            onClick={() => {
              void controller.applyOfflineImport({
                modelDirectory: offlineModelInput,
                vadModelPath: offlineVadInput,
              });
            }}
            data-voice-offline-apply=""
          >
            {isEn ? 'Apply offline paths' : '应用离线路径'}
          </button>
          {(snapshot.offlineModelDirectory || snapshot.offlineVadModelPath) ? (
            <button
              type="button"
              className="wb-toolbar-btn"
              disabled={snapshot.busy || isPreparing}
              onClick={() => {
                setOfflineModelInput('');
                setOfflineVadInput('');
                void controller.clearOfflineImport();
              }}
              data-voice-offline-clear=""
            >
              {isEn ? 'Reset to managed cache' : '恢复托管缓存目录'}
            </button>
          ) : null}
        </div>
      </div>

      {/* Reserved TTS Seam Notice */}
      <p className="wb-settings-note" data-voice-tts-seam-note="">
        {isEn
          ? 'Visual-only captions active: speech playback is muted in Phase 1 (dsh-text-to-speech playback seam reserved).'
          : '当前为纯视觉流式字幕闭环：一期默认不开启语音合成播报（已预留 dsh-text-to-speech 播放接缝）。'}
      </p>

      {(snapshot.error || prep?.error) ? (
        <div className="wb-index-warning" role="alert" data-voice-model-error="">
          {snapshot.error ?? prep?.error}
        </div>
      ) : null}
    </section>
  );
}
