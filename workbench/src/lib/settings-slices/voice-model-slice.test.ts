import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  createInMemoryDesktopCapabilitiesBridge,
  createInMemoryHostEnvironmentPort,
} from '../host-environment-port.ts';
import { loadTsxHarness } from '../test-tsx-ssr.ts';
import { resolveSettingsSectionCategory } from '../ui-slice.ts';
import { createVoiceModelController } from './voice-model-slice.ts';

const SLICES_DIR = dirname(fileURLToPath(import.meta.url));

interface VoiceSettingsUiHarness {
  renderVoiceSection: (opts: {
    locale: 'zh' | 'en';
    micStatus?: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unsupported';
    phase?: 'unprepared' | 'downloading' | 'standby' | 'failed';
    offlineImported?: boolean;
  }) => string;
  renderSettingsAdvanced: () => string;
}

let disposeHarness: (() => Promise<void>) | undefined;
after(async () => {
  await disposeHarness?.();
});

const uiHarnessPromise = (async () => {
  const harness = await loadTsxHarness<VoiceSettingsUiHarness>({
    resolveDir: SLICES_DIR,
    sourcefile: 'voice-model-section-harness.tsx',
    portalInline: true,
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { SettingsRoute } from '../../evidence/SettingsRoute.tsx';
      import { VoiceModelSettingsSection } from '../../evidence/settings/VoiceModelSettingsSection.tsx';
      import { emptyHistory } from '../history.ts';
      import {
        createInMemoryDesktopCapabilitiesBridge,
        createInMemoryHostEnvironmentPort,
        withHostEnvironmentPort,
      } from '../host-environment-port.ts';
      import { resetWorkbenchStore } from '../../store.ts';

      export function renderVoiceSection(opts: {
        locale: 'zh' | 'en';
        micStatus?: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unsupported';
        phase?: 'unprepared' | 'downloading' | 'standby' | 'failed';
        offlineImported?: boolean;
      }) {
        const capBridge = createInMemoryDesktopCapabilitiesBridge({
          initialPrefs: {
            experimentalDesktopCapabilitiesEnabled: true,
            voiceListeningEnabled: true,
          },
        });
        const env = createInMemoryHostEnvironmentPort({
          desktop: {
            capabilities: capBridge.bridge,
            permissions: {
              getMediaStatus: async () => ({ microphone: opts.micStatus ?? 'not-determined', screen: 'not-determined' }),
              openSystemSettings: async () => true,
            },
          },
        });
        return withHostEnvironmentPort(env, () =>
          renderToStaticMarkup(
            React.createElement(VoiceModelSettingsSection, {
              locale: opts.locale,
              env,
              initialState: {
                micStatus: opts.micStatus ?? 'not-determined',
                runtimeStatus: {
                  enabled: true,
                  activeProvider: 'sensevoice-local',
                  configuredProvider: 'auto',
                  language: 'auto',
                  downloadSources: ['https://huggingface.co', 'https://hf-mirror.com'],
                  preferredDownloadSource: null,
                  offlinePaths: {
                    modelDirectory: opts.offlineImported ? '/opt/models/sensevoice' : null,
                    vadModelPath: opts.offlineImported ? '/opt/models/silero_vad.onnx' : null,
                  },
                  preparation: {
                    phase: opts.phase ?? 'unprepared',
                    step: opts.phase === 'downloading' ? 'model' : null,
                    resource: opts.phase === 'downloading' ? 'model.int8.onnx' : null,
                    completedBytes: opts.phase === 'downloading' ? 120_000_000 : 0,
                    totalBytes: opts.phase === 'downloading' ? 239_233_841 : 0,
                    downloadSources: ['https://huggingface.co', 'https://hf-mirror.com'],
                    selectedSource: opts.phase === 'downloading' ? 'https://hf-mirror.com' : null,
                    offlineImported: Boolean(opts.offlineImported),
                    error: opts.phase === 'failed' ? 'SHA-256 mismatch' : null,
                    downloadFailure: null,
                  },
                  providers: [
                    { id: 'sensevoice-local', name: 'SenseVoice-Small (INT8)', location: 'host-local', ready: opts.phase === 'standby', phase: opts.phase ?? 'unprepared', offlineImported: Boolean(opts.offlineImported) },
                    { id: 'deepseek-asr', name: 'DeepSeek Cloud ASR', location: 'cloud', ready: true, phase: 'ready', offlineImported: false },
                  ],
                  activeStreamsCount: 0,
                  tts: { enabled: false, speaking: false, providerId: null, voice: null, seamReady: true },
                },
              },
            }),
          ),
        );
      }

      export function renderSettingsAdvanced() {
        const capBridge = createInMemoryDesktopCapabilitiesBridge();
        const env = createInMemoryHostEnvironmentPort({
          desktop: {
            capabilities: capBridge.bridge,
            permissions: {
              getMediaStatus: async () => ({ microphone: 'not-determined', screen: 'not-determined' }),
              openSystemSettings: async () => true,
            },
            releaseInfo: {
              get: async () => ({ currentVersion: '0.2.0', releasesUrl: 'https://github.com/GoooIce/phytory/releases' }),
              openReleasesPage: async () => true,
            },
          },
        });
        resetWorkbenchStore({
          ready: true,
          source: 'project',
          readOnly: false,
          route: 'aux',
          locale: 'zh',
          projectId: 'proj-voice',
          projectName: 'Voice Settings Test',
          settingsCategory: 'advanced',
          settingsFocusSection: null,
          nodes: [],
          edges: [],
          history: emptyHistory(),
        });
        try {
          return withHostEnvironmentPort(env, () =>
            renderToStaticMarkup(React.createElement(SettingsRoute, { env })),
          );
        } finally {
          resetWorkbenchStore();
        }
      }
    `,
  });
  disposeHarness = harness.dispose;
  return harness.exports;
})();

test('createVoiceModelController manages on-demand prepare, cancel, offline import, provider switch, and macOS mic settings open', async () => {
  const cap = createInMemoryDesktopCapabilitiesBridge({
    initialPrefs: {
      experimentalDesktopCapabilitiesEnabled: true,
      voiceListeningEnabled: true,
    },
  });
  const openedTargets: string[] = [];
  const hostCalls: Array<{ path: string; body?: unknown }> = [];

  const env = createInMemoryHostEnvironmentPort({
    desktop: {
      capabilities: cap.bridge,
      permissions: {
        getMediaStatus: async () => ({ microphone: 'denied', screen: 'not-determined' }),
        openSystemSettings: async (target) => {
          openedTargets.push(target);
          return true;
        },
      },
    },
    fetch: async (input, init) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      hostCalls.push({ path: url, body });
      const baseStatus = {
        enabled: true,
        activeProvider: body?.provider ?? 'sensevoice-local',
        configuredProvider: body?.provider ?? 'auto',
        language: 'auto',
        downloadSources: ['https://huggingface.co', 'https://hf-mirror.com'],
        preferredDownloadSource: body?.downloadSource ?? null,
        offlinePaths: {
          modelDirectory: body?.modelDirectory ?? null,
          vadModelPath: body?.vadModelPath ?? null,
        },
        preparation: {
          phase: url.endsWith('/cancel') ? 'cancelled' : (body?.modelDirectory ? 'standby' : 'unprepared'),
          step: null,
          resource: null,
          completedBytes: 0,
          totalBytes: 0,
          downloadSources: ['https://huggingface.co', 'https://hf-mirror.com'],
          selectedSource: body?.downloadSource ?? null,
          offlineImported: Boolean(body?.modelDirectory),
          error: null,
          downloadFailure: null,
        },
        providers: [],
        activeStreamsCount: 0,
        tts: { enabled: false, speaking: false, providerId: null, voice: null, seamReady: true },
      };
      if (url.endsWith('/status')) return new Response(JSON.stringify(baseStatus), { status: 200 });
      return new Response(JSON.stringify({ ok: true, cancelled: url.endsWith('/cancel'), status: baseStatus }), { status: 200 });
    },
  });

  const controller = createVoiceModelController(env, { loadOnStart: false });
  await controller.load();
  assert.equal(controller.getSnapshot().micStatus, 'denied');

  await controller.openMicrophoneSystemSettings();
  assert.deepEqual(openedTargets, ['microphone']);

  await controller.applyOfflineImport({
    modelDirectory: '/opt/offline/sensevoice',
    vadModelPath: '/opt/offline/silero_vad.onnx',
  });
  assert.equal(controller.getSnapshot().runtimeStatus?.preparation.offlineImported, true);
  assert.equal(cap.getSnapshotSync().prefs.voiceModelDirectory, '/opt/offline/sensevoice');
  assert.equal(cap.getSnapshotSync().prefs.voiceVadModelPath, '/opt/offline/silero_vad.onnx');

  await controller.setProvider('deepseek-asr');
  assert.equal(cap.getSnapshotSync().prefs.voiceAsrProvider, 'deepseek-asr');

  await controller.setSubmitMode('draft-only');
  assert.equal(cap.getSnapshotSync().prefs.voiceSubmitMode, 'draft-only');

  await controller.cancelPrepare();
  assert.ok(hostCalls.some((c) => c.path.endsWith('/prepare/cancel')));
});

test('createVoiceModelController performs zero HTTP probes when desktop capabilities bridge is absent (Web mode)', async () => {
  const requestedUrls: string[] = [];
  const webEnv = createInMemoryHostEnvironmentPort({
    fetch: (async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input));
      return new Response(JSON.stringify({}), { status: 200 });
    }) as typeof fetch,
  });

  const controller = createVoiceModelController(webEnv);
  const stop = controller.start();
  try {
    await controller.load();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(requestedUrls, [], 'Web mode must issue 0 voice runtime HTTP probes on start/load');
  } finally {
    stop();
  }
});

test('VoiceModelSettingsSection renders bilingual model preparation, offline import, macOS mic denied recovery, and sits in Advanced Settings', async () => {
  assert.equal(resolveSettingsSectionCategory('voice-model'), 'advanced');

  const ui = await uiHarnessPromise;
  const zhDenied = ui.renderVoiceSection({ locale: 'zh', micStatus: 'denied', phase: 'downloading' });
  assert.match(zhDenied, /data-settings-section="voice-model"/);
  assert.match(zhDenied, /实时语音模型与麦克风/);
  assert.match(zhDenied, /data-voice-mic-denied-card=""/);
  assert.match(zhDenied, /data-voice-open-mic-settings=""/);
  assert.match(zhDenied, /打开系统设置/);
  assert.match(zhDenied, /SHA-256/);
  assert.match(zhDenied, /data-voice-prepare-cancel=""/);
  assert.match(zhDenied, /dsh-text-to-speech/);

  const enOffline = ui.renderVoiceSection({ locale: 'en', micStatus: 'denied', phase: 'standby', offlineImported: true });
  assert.match(enOffline, /Live Voice Models &amp; Microphone/);
  assert.match(enOffline, /Open System Settings/);
  assert.match(enOffline, /data-voice-offline-model-dir=""/);
  assert.match(enOffline, /data-voice-offline-vad-path=""/);

  const advancedHtml = ui.renderSettingsAdvanced();
  assert.match(advancedHtml, /data-settings-section="voice-model"/);
});
