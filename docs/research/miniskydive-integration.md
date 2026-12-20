# MiniSkydive 能力接入 Phytory 技术调研报告

> 调研日期：2026-12-19
> Phytory 基线：当前仓库主干 `HEAD bf906f7bf93ed81d9179ffc3d2397239831dc16f`（2026-12-19，`apps/desktop` 使用 Electron `44.11.6` + Node `24.22.3`、`electron-builder@^26.17.0`；`@deepseek-ai/dsh@0.3.0-rc.4` 含 389 个 `@deepseek-ai/*` 子包；实测未签名 `darwin-arm64` `.app` 解包 `1.3 GB` / `.dmg` `640.5 MB`）
> MiniSkydive 基线：`MiG-NJU/MiniSkydive` 最新稳定发行版 `v0.1.0`（tag `fb546a6e1223`，2026-12-16）与 `main` 分支 `HEAD d3b9523f41fa5c99c9446ac7c5fe9d968fc0f1d3`（2026-12-19，`Apache-2.0` 协议）
> 验证范围说明：本报告中所有 MiniSkydive 架构、协议、依赖、发布物与安全特征均直接核对 `MiG-NJU/MiniSkydive` 浅克隆源码、GitHub REST API（`repos`/`releases`/`commits`/`issues`/`contributors`/`languages`）一手元数据，未引用二手博客或转述；所有 Phytory 架构与重叠能力均核对仓库源码、ADR、锁文件与 `.build/dsh-runtime/node_modules/@deepseek-ai/` 实际文件及本地 `.build/` 目录测量值；未在本机执行 MiniSkydive 安装包或修改 Phytory 业务代码。

---

## 1. 总体结论与推荐路线

### 1.1 结论：**不建议整包内嵌（方案 C No-Go）；推荐以方案 B 为主轴分阶段原生接入，以方案 A 作为高级用户的可选外部 MCP 补充**

将 `MiG-NJU/MiniSkydive` 拆解到真实源码并与 Phytory 当前运行时对照后，最核心的实证发现是：**MiniSkydive 宣传的三大核心能力中，前两项（「本地 SenseVoice-Small int8 + Silero VAD 语音识别」与「跨平台原生 GUI Computer Use」）在 Phytory 已随包分发的 `@deepseek-ai/dsh@0.3.0-rc.4` 运行时内几乎完整存在，且在权限治理、跨平台覆盖和系统集成上优于 MiniSkydive 现有实现**；而 MiniSkydive 独有的「流式语音抢跑/打断」与「全天候截屏式 Computer Memory」在源码实现上存在明显的安全、隐私、磁盘无界增长与 ADR 红线冲突。

因此推荐结论明确为：

1. **方案 C（整包内嵌 MiniSkydive 运行时与模型）——明确拒绝（No-Go）**：会导致双 Python（3.13 + 3.12）、双 ONNX/sherpa-onnx、双 Agent 循环并存，`.app` 解包体积净增约 `450–600 MB`（推升至 `~1.8–1.9 GB`，`.dmg` 逼近 `~900 MB`），且在 Windows 离线分发、SignPath 签名预算、macOS 公证与 ADR-0005/0014/0038 上均存在硬阻塞。
2. **方案 B（能力解耦，基于 `dsh` 既有组件与 Phytory 协议原生接入）——主推荐路线**：
   - **语音入口**：优先启用并打通 `@deepseek-ai/dsh-experimental-voice-input-bundle`（复用与 MiniSkydive **字节级完全一致**的 `SenseVoice-Small int8` + `Silero VAD` 模型，按需下载 + SHA-256 校验，不膨胀安装包），补齐 Electron 麦克风权限白名单与 macOS `audio-input` entitlement；后续按需在 `dsh` 之上演进「流式半句预览 + 打断取消 turn」。
   - **GUI CUA 操控**：直接治理并复用 `@deepseek-ai/dsh-cua`（`dsh-cua-macos` + `dsh-cua-windows`，基于 AX 树优先的无干扰操作、按应用审批、默认禁抢占鼠标键盘），不引入 MiniSkydive 的并行 Vision 循环与 `run_bash`；有选择地借鉴其「点击红十字回显标注」与「动作后强制新帧核验」等视觉反馈模式。
   - **上下文与记忆**：不引入 7×24 全盘截屏写入；改为「用户显式触发的按需窗口/屏幕快照附着」+ 启用 `dsh` 内置 `session-query-sqlite` 的工作区级全文检索与有界留存策略。
3. **方案 A（外部 Sidecar / 受控 MCP 桥接）——仅作为进阶可选路径**：Phytory 侧可借助 `dsh-mcp-manager` + `mcp-pre-execute-guard.mjs`（fail-closed 审批）对接用户自行安装的 MiniSkydive MCP，但上游 `skydive-agent-mcp` 目前仅暴露 4 个 CUA 工具（未暴露 Computer Memory 检索与语音流），且其本地 `:8790` HTTP 服务零鉴权、默认开放 `allow_slow_bash=true`，接入前需显式声明风险或等待/推动上游补齐鉴权与只读记忆工具。

### 1.2 五项关键一手事实

1. **`@deepseek-ai/dsh@0.3.0-rc.4` 已内置完整的跨平台 `dsh-cua`，且当前在 `dsh-web-app` 中默认挂载**：`.build/dsh-runtime/node_modules/@deepseek-ai/` 已包含 `dsh-cua`、`dsh-cua-macos`（内含 `DSH Computer Use.app` 辅助包，`scripts/sign_macos_runtime.mjs` 已专门为其做嵌套签名）、`dsh-cua-windows`（可选依赖，已入 `packaging/dsh-runtime/package-lock.json`）及 `dsh-cua-mcp`，全部为 `MIT` 协议。`dsh-web-app/cua.patch.yml` 已挂载 `ui-cua`（`enabled` 默认 `true`，`blockSystemInput` 默认 `true`），而 Phytory 当前 `dsh-runtime-overlay.mjs` 尚未显式接管其默认开关策略。
2. **`@deepseek-ai/dsh` 已内置与 MiniSkydive 同源同校验的 `SenseVoice-Small int8` 本地 ASR 插件与 TTS 接缝**：`@deepseek-ai/dsh-experimental-speech-to-text-sensevoice/runtime/assets.json` 固定了与 MiniSkydive 相同的 `csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17`（`model.int8.onnx` `239,233,841` 字节 + `tokens.txt` `315,894` 字节）与 `silero_vad.onnx`（`1,807,522` 字节），由 Node 子进程调用 `sherpa-onnx-node`（已随包安装，macOS arm64 占 `32 MB`），无需 Python、已处理 Electron V8 Memory Cage 拷贝并带 SHA-256 校验与 HF/HF-Mirror 自动测速。目前仅因 `apps/desktop/src/main.mjs:398-401` 一刀切拒绝全部媒体权限、缺少 `audio-input` entitlement 以及未接入 Phytory 自定义输入栏而处于休眠。
3. **MiniSkydive 多个子系统的真实源码与外部直观印象存在关键差异**：
   - 并非仅支持 macOS：已提供 Windows x64 Preview（tkinter + Win32 GDI/`SendInput`）与 Android 客户端，但 Windows 安装包**非离线可用**（首次启动经 `bootstrap.ps1` 从清华镜像与 `gh-proxy.com` 拉取 Python 与依赖）；
   - 桌面端**没有 TTS 语音播报**，`say` 指令仅渲染悬浮气泡/底部文字字幕；
   - **Computer Memory 无 SQLite、无向量库、无 OCR、无 AX 树采集、无跨应用数据收集器**，本质是内存 128K KV 滑窗 + 磁盘无界追加的 `history.txt` / `events.jsonl` / `frames/*.jpg` + 正则时间段抽帧检索；
   - macOS 凭证存储已于 `2026-12-19`（commit `f9bfdce19a96`）从 Login Keychain 退回 `0600` 明文 `credentials.json`，本地 `127.0.0.1:8790` HTTP/WebSocket 接口**零鉴权**且允许 `POST /v1/config` 运行时篡改密钥和模型端点。
4. **Phytory 核心架构不变量明确禁止双 Agent 循环**：`README.md:38` 规定“`dsh` owns the agent loop. The browser workbench never creates a parallel model-calling loop”，且 ADR-0004/0005/0006/0014/0026/0038 对凭证加密、无静默变更、统一活动流与单工作区边界设有硬门禁；MiniSkydive 的独立 Vision Agent 循环（含默认开启的 `allow_slow_bash=true` 仅 4 条正则黑名单、抢跑 `click`、无界全屏抓图与明文配置）与这些边界多处正面冲突。
5. **项目成熟度与治理风险显著**：截至 `2026-12-19`，`MiG-NJU/MiniSkydive` 建仓仅 3 天（`2026-12-16` 创建，唯一 Release `v0.1.0`，6 名贡献者中前 2 人贡献占比超 80%，已有 2 个首启 TCC/VAD 路径问题 Issue），不适合作为 Phytory 强耦合内置依赖，只适合借鉴设计模式或通过松耦合标准边界对接。

---

## 2. MiniSkydive 一手架构与四大子系统拆解

### 2.1 仓库元数据、发布物、平台覆盖与许可证

以下事实全部核对自 GitHub API（`2026-12-19`）与浅克隆源码 `HEAD d3b9523f41fa5c99c9446ac7c5fe9d968fc0f1d3`：

| 维度 | 一手核查结果 | 来源依据 |
| --- | --- | --- |
| 仓库创建 / 最新提交 | 创建 `2026-12-16T06:32:18Z`；`main` HEAD `d3b9523f41fa`（`2026-12-19T08:25:02Z`）；`254` stars / `17` forks / `2` open issues（`#6`、`#7`，均涉及 macOS 首启权限与 VAD 路径）/ `5` closed PRs | GitHub API `repos/MiG-NJU/MiniSkydive`、`issues` |
| 贡献集中度 | 6 位贡献者：`Clare-Nie`（50 commits）、`BradyFU`（14 commits），其余 4 人各 2–4 commits；代码处于极早期快速迭代期 | GitHub API `contributors` |
| 语言与代码规模 | Python `790,349 B`（~61%）、Swift `276,592 B`（~21%）、Kotlin `166,840 B`（~13%）、Shell `46,255 B`、Go `13,407 B`；Python + Swift + Win 客户端约 `18,937 LOC` | GitHub API `languages`、本地统计 |
| 发行成品（`v0.1.0`，`2026-12-16`） | ① `MiniSkydive-macOS-arm64.dmg`：`279,639,889 B`（**279.6 MB**，ad-hoc 签名 `codesign --sign -`，需 `xattr -cr` 绕过 Gatekeeper）；<br>② `MiniSkydive-Windows-x64-Setup.exe`：`184,692,224 B`（**184.7 MB**）与 `.zip` `180,932,252 B`（未签名，**非离线**）；<br>③ `MiniSkydive-Android.apk`：`276,172,296 B`（**276.2 MB**） | GitHub Releases API `v0.1.0`、`app/scripts/package_dmg.sh:17-19,151-164`、`windows/package_windows.sh:94-159` |
| 平台绑定真实情况 | **非 macOS 专属**：① macOS 14.0+（`app/Package.swift:27`，Apple Silicon 为主 `.dmg`，Intel 需从源码构建 `package_dmg.sh:23-27`）；② Windows 10/11 x64 Preview（Go 启动器 + tkinter + Win32 GDI/`SendInput`，`docs/windows.md`）；③ Android（独立 APK 或 ADB 操控） | `app/Package.swift:27`、`docs/windows.md`、`windows/miniskydive_win.py` |
| 仓库与核心依赖许可证 | MiniSkydive 本体：`Apache-2.0`（`LICENSE:1-4`）；`sherpa-onnx`：`Apache-2.0`；`silero-vad`：`MIT`；`onnxruntime`：`MIT`；Python 核心依赖（`starlette`/`uvicorn`/`httpx`/`pillow`/`numpy`/`pydantic`/`websockets`/`sounddevice`/`pyobjc`）均为 MIT/BSD/Apache 宽松协议 | `LICENSE`、`pyproject.toml:12-26` |
| 内置/下载模型权重来源 | ASR：`csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17`（`model.int8.onnx` `239.2 MB` + `tokens.txt` `316 KB`，源模型来自 FunAudioLLM SenseVoiceSmall）；VAD：`silero_vad.onnx`（`1.8 MB`，MIT）。`install.sh` 与 `audio/asr.py` 优先从 `hf-mirror.com` 或 `huggingface.co` 下载 | `src/skydive_agent/audio/asr.py:130-156`、`install.sh:64-90` |

### 2.2 进程拓扑、通信协议与启动/打包链路

MiniSkydive 采用**「本地无鉴权 Python 大脑 + 平台原生薄壳前端」双进程架构**，并额外提供一个独立的 stdio MCP 包装进程：

```text
[macOS: MiniSkydive.app (SwiftUI/Metal, LSUIElement=true)]
  └─ BrainLauncher.swift 启动子进程
       ↓  ws://127.0.0.1:8790/v1/session (JSON 控制 + 13字节二进制帧头 >BdI)
       ↓  http://127.0.0.1:8790/v1/*    (无鉴权 REST API)
[Python Brain: skydive-agent serve (Starlette + Uvicorn, 127.0.0.1:8790)]
  ├─ SileroVAD (onnxruntime CPU) + LocalSenseVoiceASR (sherpa-onnx CPU)
  ├─ SkyDiveRuntime (Fast/Planning 双循环 → OpenAI-compatible Vision LLM)
  ├─ HistoryStore (runs/desktop/{history.txt, events.jsonl, frames/*.jpg})
  └─ ActionExecutor / BashTool (Quartz CGEvent 或由 Swift 端执行 + subprocess shell)

[可选独立进程: skydive-agent-mcp (stdio JSON-RPC 2.0)]
  ├─ 本地直调 macOS Executor: computer_screenshot / computer_action / computer_open
  └─ POST http://127.0.0.1:8790/v1/input/text: computer_delegate
```

关键实现细节：

- **本地服务端口与协议（`src/skydive_agent/api/server.py:514-540`、`config.toml:6-8`）**：默认监听 `127.0.0.1:8790`。暴露 `/health`、`GET/POST /v1/config`、`/v1/device`、`/v1/device/screenshot.jpg`、`/v1/sessions`、`/v1/context`、`/v1/history`、`/v1/input/{frame,text,audio}`、`/v1/control/stop`、`/console`、`/phone` 及两条 WebSocket（`/v1/stream`、`/v1/session`）。**全部路由均无 Bearer Token、无 Cookie 鉴权、无 Origin/CSRF 校验**；本机任意进程或恶意网页（若未阻断跨站 WS）均可读写配置或触发动作。
- **二进制媒体帧协议（`src/skydive_agent/api/skydive_session.py:44,956-988`）**：`/v1/session` WebSocket 上使用 13 字节大端头 `>BdI`（`kind: uint8` + `timestamp: float64` + `seq: uint32`），`kind=1` 为 JPEG 屏幕帧，`kind=2` 为 24 kHz 单声道 PCM16 音频；控制面使用 JSON 消息（`session.create`、`media.frame.meta`、`media.frame.request`/`result`、`computer.commands`/`computer.command.results`、`live.start`/`stop`、`live.transcript`、`say`、`ink.draw`、`computer.input.nack`）。
- **macOS 原生壳与启动链路**：
  - 源码开发：`install.sh` 创建 `.venv`（`uv` 或 `python3`），安装 `pyproject.toml` 依赖与 `silero-vad --no-deps`（`install.sh:41,55`），并下载模型到 `models/sensevoice`；`start_app.sh` 编译并启动 SwiftPM 应用或启动 Python 服务。
  - 打包链：`app/scripts/bundle.sh` 与 `app/scripts/package_dmg.sh` 捆绑 `python-build-standalone` `3.12.16`（精简掉 `test`/`idlelib` 等）、venv、SenseVoice int8 与 Silero VAD 模型至 `MiniSkydive.app/Contents/Resources/`，由 `BrainLauncher.swift:190-212` 定位内嵌 Python 并拉起 `skydive-agent serve`；整包仅执行 ad-hoc 签名（`codesign --sign -`）。
- **Windows 启动与打包链路（`windows/package_windows.sh:94-159`、`windows/miniskydive_win.py`）**：
  - 安装包内含 Go 编译启动器 `MiniSkydive.exe`、模型权重（SenseVoice + Silero VAD）、`uv.exe`、`windows/miniskydive_win.py`（tkinter 悬浮条 + `WS_EX_LAYERED | WS_EX_TRANSPARENT` 穿透叠层）及 `runtime/bootstrap.ps1`。
  - **首次启动依赖联网引导**：`bootstrap.ps1` 联网经 `gh-proxy.com` / `pypi.tuna.tsinghua.edu.cn` 下载 Python 3.12 与所有 wheel 包，无法满足离线可复现构建要求。
- **Python 依赖与 Phytory 基线差异**：`pyproject.toml:12-26` 声明 `httpx`、`numpy`、`onnxruntime`、`pillow`、`pydantic`、`python-multipart`、`sherpa-onnx`、`sounddevice`、`starlette`、`uvicorn`、`websockets`、macOS `pyobjc-framework-Quartz` / `ApplicationServices` 与 `silero-vad`。对照 Phytory 锁定的 Python 3.13 环境（`packaging/python-runtime/requirements-*.lock`），仅 `numpy`、`pillow`、`pydantic`、`starlette`、`uvicorn` 已有重叠，缺失 `onnxruntime`、`sherpa-onnx`、`sounddevice`、`httpx`、`websockets`、`pyobjc-*`、`silero-vad`。

### 2.3 四大核心子系统逐一还原

#### 子系统一：实时流式语音交互与打断（Streaming Voice / Barge-in）

| 环节 | 真实实现（源码路径与符号） | 关键特性与局限 |
| --- | --- | --- |
| 麦克风采集 | macOS：`app/Sources/MiniSkydiveKit/Capture/MicCaptureEngine.swift`（`AVAudioEngine` + `VoiceProcessingIO` 硬件回声消除，若连续 35 个缓冲区全零则自动降级为原始麦克风，L294-301），输出 24 kHz PCM16 经 WS 送往 Python，由 `skydive_session.py:75-85,991` 线性重采样至 16 kHz；CLI/Win：`src/skydive_agent/audio/mic.py:39-58`（`sounddevice`） | 硬件 AEC 兼容虚拟声卡降级设计实用，但 24k→16k 在 Python 侧额外重采样 |
| 语音端点检测（VAD） | `src/skydive_agent/audio/vad.py:157-304`（`SileroVAD`）：`onnxruntime` `CPUExecutionProvider` 单线程跑 `silero_vad.onnx`（~1.8 MB）+ RMS 能量门限（`speech_dbfs = -50.0`，`config.toml:40`）；`start_ms=90`、`hangover_ms=300`；说话超过 `300 ms` 后每 `250 ms` 发射 `speech_partial` | 纯 CPU 推理，无硬件 ANE 加速；常开麦克风占用持续音频管线 |
| 本地 ASR（`SenseVoice-Small int8`） | `src/skydive_agent/audio/asr.py:117-184`（`LocalSenseVoiceASR`）：调用 `sherpa_onnx.OfflineRecognizer.from_sense_voice`（**CPU 2–4 线程，非 ANE**）；权重 `model.int8.onnx`（239.2 MB）+ `tokens.txt`（316 KB） | **伪流式识别**：并非流式 transducer，而是每次收到 `speech_partial` 时把不断增长的整句音频缓冲整段重解码（`skydive_session.py:866-922`），长句末期 CPU 重复计算递增 |
| 远程 ASR 切换 | `src/skydive_agent/audio/asr.py`（`DynamicASR`）：支持热切换 `local` / `http` / `ws`（OpenAI 兼容 `/v1/audio/transcriptions`） | 可配置独立 `asr_base_url` / `asr_token` / `asr_model` |
| TTS 语音播报 | **桌面端（macOS / Windows）完全未实现 TTS**。全仓无 `AVSpeechSynthesizer` / `NSSpeechSynthesizer` / SAPI / 神经 TTS 调用。`say "..."` 指令在 `skydive_session.py:345-352` 与 `MiniSkydiveViewModel.swift:608-619` 中仅渲染为悬浮气泡（`LiveBubble`）或底部字幕 | 与外界可能以为的“全双工语音对话”不同，输出侧为视觉字幕而非语音合成 |
| 打断（Barge-in）与抢跑机制 | ① **软暂停**：VAD 检测到 `speech_start` 时立即调用 `runtime.set_soft_pause(True)`（`skydive_session.py:1009-1010`），清除 `_resume_event` 暂停 `executor_worker` 最多 6 秒；<br>② **半句抢跑（`early_action_on_partial=true`）**：无 LLM 正则预动作 `match_instant_partial_prep`（`actions/parser.py:477-492`，处理 `clear`/`open_app`/`open_url`）+ 快速模型仅限 `_EARLY_PARTIAL_SAFE_VERBS`（`agent/runtime.py:44-46`，**但该白名单仍包含 `click` 和 `double_click`**）；<br>③ **硬打断**：新终句 `submit_text` → `stop_current`、全局 `Esc`/`Esc×2`（`GlobalEscMonitor`/`GlobalHotkeyMonitor`，通过事件标记 `0x534B5944`/`0x05C7_D1FE` 忽略自身合成事件）或 `computer.input.nack`，取消当前 asyncio 任务并在历史中追加已执行命令与 `# interrupted by user` 以维持多轮 KV Cache 交替结构（`runtime.py:1275-1290`） | **无动作回滚/撤销机制**：抢跑或执行中途已派发的点击、键入或 Shell 副作用无法撤回；在说话尚未结束时就允许 `click`/`open_app`，对科研与本地文件工作区属于高误触风险 |

#### 子系统二：实时屏幕感知与 GUI 操控（Fast Mode / Planning Mode / CUA）

- **屏幕采集与变化检测**：
  - macOS Swift 客户端 `app/Sources/MiniSkydiveKit/Capture/ScreenCaptureEngine.swift` 使用 `ScreenCaptureKit`（`SCStream`，最高约 `4.5 FPS`，`minIntervalSeconds=0.22`，最长边缩放至 `1280px`，`jpegQuality=0.58`，默认排除自身 PID 窗口）配合 `64×36` 灰度网格 `FrameDiffEstimator`（屏蔽第 0 行菜单栏与底部中央悬浮条，变化块占比 `≥ 0.4%` 或 `2.0 s` 心跳时发送）；另提供拉取式 `SCScreenshotManager.captureImage`（`captureFreshFrame`，L291-318）用于动作后立即抓新帧核验（`media.frame.request`/`result`）。
  - Python 兜底路径使用 Quartz `CGDisplayCreateImage` → `screencapture -x`（`src/skydive_agent/actions/executor.py:644-698`）；Windows 端使用 Per-Monitor DPI v2 + GDI `BitBlt` / `mss`（`src/skydive_agent/actions/windows_executor.py:1-10`）。
- **坐标映射与 GUI 执行原语**：
  - 使用基于最近一帧截图尺寸 `(0..W, 0..H)` 的像素坐标，按显示器逻辑边界映射到屏幕点坐标（`QuartzActionExecutor.swift:94-112`、`executor.py:151-169`）。
  - 执行通道为 Quartz `CGEvent`（`kCGHIDEventTap`）、`open -a` + `osascript` `activate`（`executor.py:286-325`），以及面向非 ASCII / 长文本的剪贴板 `pbcopy`/`pbpaste` + `Cmd+V`（`executor.py:533-554`）；Windows 使用 Win32 `SendInput` + 剪贴板。
  - **不使用 macOS Accessibility Tree（`AXUIElement`）**：`skydive_session.py:1151` 仅残留未使用的 `ax.result` 桩代码，全部 GUI 感知纯靠视觉截图。一个值得借鉴的视觉细节是：每次点击后在下一张截图上绘制**红色十字准星**回显上次落点（`agent/runtime.py:133-223`），帮助多模态模型自我纠偏。
- **Fast Mode 与 Planning Mode 双循环与模型协议（`agent/prompts.py`、`agent/reflector.py`、`agent/runtime.py`、`llm/client.py`）**：
  - 两种模式调用**同一个 OpenAI 兼容 Vision LLM 端点**（`/v1/chat/completions`，`image_url` 内联 base64 JPEG），并共享**字节完全一致的 `SHARED_SYSTEM_PROMPT`**（`prompts.py:1-83`）以维持推理侧 GPU KV Cache 前缀复用。
  - **Fast Mode（`[MODE: FAST_ACTION]`）**：`stream=True`，针对 DeepSeek 方言设置 `chat_template_kwargs={"enable_thinking": False, "thinking_mode": "chat"}`，通过 `LineActionParser` 逐行流式解析动作指令并边吐 token 边执行，单轮突发上限 `fast_burst_max_steps=12`。
  - **Planning / Reflection Mode（`[MODE: LOW_THINK_REFLECT]`）**：`stream=False`、`enable_thinking=True`、`reasoning_effort="low"`、`response_format={"type": "json_object"}`，返回 `{task_completed, should_continue, next_action_plan}`（`reflector.py:34-40`）。思考期间 `_record_frames_during_think`（`runtime.py:1559-1594`）继续记录变化帧；反思阶段最多调用 `slow_max_tool_rounds=12` 轮内部工具 `recall_history` 或 `run_bash`。
  - **高危缺口：`run_bash` 沙箱缺失（`actions/bash_tool.py:15-20,85-137`）**：默认配置 `allow_slow_bash=true`（`config.toml:81`），直接在 `history.session_dir` 以 `asyncio.create_subprocess_shell` 执行模型生成的任意 Shell 命令，仅靠 **4 条正则黑名单**（拦截 `rm -rf /|~`、`mkfs/dd`、`shutdown/reboot`、fork bomb）防护，无工作目录隔离、无人工审批门禁、可被任意编码/间接命令绕过。

#### 子系统三：Computer Memory（跨应用上下文记忆）

源码核对表明，MiniSkydive 的 Computer Memory **不包含** SQLite、向量数据库、本地 OCR、AX 树采集器、浏览器/剪贴板/终端/文件系统专用收集器，而是由以下两层机制组成：

1. **内存 KV Cache 滑动窗口（`src/skydive_agent/context/memory.py`，`SharedKVCacheMemory32K`）**：上限 128K token，持续只追加（append-only）直至占用达到 `evict_high_ratio=0.90`（或空闲时 `rollover_idle_ratio=0.85`），随后将中部 `(user, assistant)` 轮次压缩至 `0.50` 并摘要进 `_archived_lines`（最多 200 行），最后发一次 `max_tokens=1` 的 `prefill_cache` 预热 KV Cache；面向公网 API 时裁剪历史内联图片仅保留最近 `keep_recent_frames=3` 张（`runtime.py:1785-1794`）。
2. **磁盘扁平归档与正则时间段检索（`src/skydive_agent/context/history_store.py`，`HistoryStore`）**：
   - 存储位置：`~/Library/Application Support/Skydive-Agent/runs/desktop/<session>/`（Windows 在 `%LOCALAPPDATA%` 下）。
   - 存储格式：追加写入纯文本 `history.txt`、`events.jsonl` 以及原始 JPEG 文件 `frames/seq_XXXX_<label>_<ts>.jpg`。
   - **磁盘增长与隐私风险**：**没有任何配额上限、TTL 过期清理或敏感窗口过滤机制**；当开启后台主动观察时，只要屏幕变化 `≥ 18%` 且间隔 `≥ 5 s`，即静默落盘 `background_observe` 整屏 JPEG（`skydive_session.py:1230-1245`）。
   - **按时间段检索实现（`recall_window`，`history_store.py:662-779`）**：扫描最多 30 个同级会话目录，用正则解析 `history.txt` 中的时间戳，按时间范围 / 轮次 / 序号与不区分大小写的子串关键词过滤文本条目，并从命中的帧中均匀抽取最多 `max_images=4` 张 JPEG 重新喂给 Vision LLM（`reflector.py:139-168`）。所谓“跨应用上下文”本质上来自曾出现在屏幕截图里的画面，叠加反思阶段可调用 `run_bash` 按需检查本机文件/进程/剪贴板。

#### 子系统四：配置、模型凭证与 macOS TCC 权限

- **凭证存储与传递**：
  - macOS：`app/Sources/MiniSkydiveApp/KeychainStore.swift` 已在 commit `f9bfdce19a96`（`2026-12-19`）中**移除了对 macOS Login Keychain 的使用**（原因是 ad-hoc 签名每次重编译触发 Keychain 弹窗），改为将 API Token 以**明文 JSON（`chmod 0600`）**写入 `~/Library/Application Support/Skydive-Agent/credentials.json`；启动后端时通过子进程环境变量（`SKYDIVE_API_TOKEN`、`SKYDIVE_ASR_TOKEN`）注入，运行期还可通过无鉴权 `POST /v1/config` 热写入。
  - Windows：`windows/miniskydive_win.py:65-93,417-420` 将 Token 直接以明文保存在 `%LOCALAPPDATA%\MiniSkydive\settings.json`。
  - CLI/后端：`src/skydive_agent/config.py:168-200` 同时支持从项目根目录 `.env.local` 加载密钥。
- **macOS TCC 权限与 Entitlements**：
  - `app/Resources/MiniSkydive-Info.plist:35-42` 声明了 4 项高敏 TCC 用途说明：`NSScreenCaptureUsageDescription`（屏幕录制）、`NSMicrophoneUsageDescription`（麦克风）、`NSAppleEventsUsageDescription`（Automation / Apple Events）、`NSAccessibilityUsageDescription`（辅助功能）。
  - `app/Resources/MiniSkydive.entitlements:7-19` 关闭 App Sandbox（`false`），开启 `com.apple.security.device.audio-input`、`com.apple.security.automation.apple-events`、`allow-jit`、`allow-unsigned-executable-memory`、`disable-library-validation`。

---

## 3. Phytory 现有架构、`dsh` 重叠能力与红线约束核查

### 3.1 Phytory 产品定位与当前运行架构

- **产品定位与不变量（`README.md:1-42`、`docs/adr/0038-*`）**：Phytory 是基于 DeepSeek Harness（`dsh`）构建的本地优先科研工作台（AI 代理对话 + Canvas 思维导图 + 工作区探索产物）。核心架构不变量之一是 **`dsh` 独占 Agent 执行循环，浏览器工作台与桌面壳绝不创建并行调模循环**（`README.md:38`）。
- **桌面运行拓扑（`apps/desktop/src/`、`packages/workbench-protocols/src/`）**：
  - Electron 44 主进程通过 `DesktopEngineSession`（`apps/desktop/src/desktop-engine-session.mjs`）以 `ELECTRON_RUN_AS_NODE=1` 拉起隔离 `$DSH_HOME` 的 `dsh` 宿主进程，使用 `packages/workbench-protocols/src/dsh-runtime-overlay.mjs` 注入 `phytory-credentials` 与 `thoughtdag` 插件（挂载路径 `/thoughtdag`）。
  - 渲染进程加载自自定义特权协议 `phytory-app://app`（`protocol-proxy.mjs` 独占保存宿主认证 Cookie 并反向代理至 `127.0.0.1` 回环端口；回环 WebSocket 通过 `session.defaultSession.webRequest.onBeforeSendHeaders` 在主进程注入 Cookie，`apps/desktop/src/main.mjs:403-425`）。
  - 凭证管理遵循 OS 级加密 `CredentialVault`（`apps/desktop/src/credential-vault.mjs:1-80`），基于 Electron `safeStorage` 加密写入 `0o600` 的 `secrets.enc`，不可用时 fail-closed 绝不降级明文，通过 `dsh-credentials-plugin.mjs` 按引用解析，不向渲染进程或不可信子进程泄露明文。
  - 前端位于 `workbench/src/`（通过 `workbench/dsh/client-src/host-bridge.mjs` 挂载在 Shadow DOM 内），使用无头多会话轮次注册表 `session-turn-registry.ts` 与统一活动胶囊 `unified-agent-activity.ts` 管理所有运行中与待审批状态（ADR-0026）。
- **整包体积基线（实测 `.build/dist-unsigned/mac-arm64/Phytory.app`）**：
  - `Contents/Resources/dsh`：`706 MB`（54.6%，389 个 `@deepseek-ai/*` 包）
  - `Contents/Frameworks`（Electron 44 + Node 24.22.3）：`287 MB`（22.2%）
  - `Contents/Resources/runtime`（Python 3.13 `276 MB` + Forma `2.1 MB`）：`278 MB`（21.5%）
  - `Contents/Resources/app`：`21 MB`（1.6%）
  - 解包合计 **`~1.3 GB`**，ULMO 压缩 `.dmg` **`640.5 MB`**。

### 3.2 关键实证：`@deepseek-ai/dsh@0.3.0-rc.4` 已内置重叠能力对照

核查 `.build/dsh-runtime/node_modules/@deepseek-ai/` 与 `packaging/dsh-runtime/package-lock.json` 发现，Phytory 已随包携带的 `dsh` 运行时在 CUA、语音 ASR/TTS、MCP 与会话检索方面均有现成模块：

| 能力领域 | `@deepseek-ai/dsh@0.3.0-rc.4` 既有实现（路径与体积） | 许可证 | 当前在 Phytory 中的状态 | 与 MiniSkydive 对应模块的优劣对比 |
| --- | --- | --- | --- | --- |
| **本地离线语音识别（SenseVoice + Silero VAD）** | `@deepseek-ai/dsh-experimental-voice-input-bundle`（`240 KB`）+<br>`@deepseek-ai/dsh-experimental-speech-to-text-sensevoice`（`316 KB`）+<br>`@deepseek-ai/dsh-speech-to-text-deepseek` + `sherpa-onnx-node`（`104 KB`）+<br>`sherpa-onnx-darwin-arm64`（`32 MB`；`win-x64` 已在 lockfile 可选依赖中） | `dsh-*`: **MIT**<br>`sherpa-onnx-*`: **Apache-2.0** | **已随包存在但未挂载**（`dsh-web-app` 默认不含该 bundle）；同时 `main.mjs:398-401` 默认拒绝麦克风权限且 macOS 缺 `audio-input` entitlement | **模型与核心引擎完全同源**（同为 `model.int8.onnx` 239.2 MB + `silero_vad.onnx` 1.8 MB）；`dsh` 版胜在 **Node 子进程零 Python、SHA-256 校验、按需下载不膨胀 `.dmg`、Electron V8 Memory Cage 兼容、自动云/端回退**；短板是 `dsh-experimental-client-ui-voice-input/README.md:74` 明确仅为「按录→停→入草稿」，**无常开麦克风、无 250 ms 流式字幕、无语音打断** |
| **语音合成（TTS）** | `@deepseek-ai/dsh-text-to-speech`（`160 KB`）+ `@deepseek-ai/dsh-text-to-speech-deepseek`（`156 KB`） | **MIT** | 已随包存在，未在 Phytory 启用 | MiniSkydive 桌面端**无 TTS**；若 Phytory 后续需要语音播报，应直接复用 `dsh-text-to-speech` 接缝 |
| **跨平台 GUI CUA 操控** | `@deepseek-ai/dsh-cua`（`2.9 MB`）+ `dsh-cua-macos`（`4.7 MB`，含 `DSH Computer Use.app` / `dsh-cua-native` `2.3 MB`）+ `dsh-cua-windows`（`package-lock.json:2612-2639` 可选依赖）+ `dsh-cua-mcp`（`220 KB`）+ `dsh-cua-animations`（`640 KB`）+ `dsh-computer-use`（`116 KB`） | **MIT** | **`dsh-web-app/cua.patch.yml` 已默认挂载 `ui-cua`（`enabled: true`, `blockSystemInput: true`）**，Phytory `dsh-runtime-overlay.mjs:40-44` **未显式关闭它**；`scripts/sign_macos_runtime.mjs:58-76,212-255` 已内建对 `DSH Computer Use.app` 的嵌套签名逻辑 | **`dsh-cua` 架构全面领先 MiniSkydive**：① 4 级低干扰分级（Level 4 后台 AX `invoke(id)` 不抢焦点不移鼠标 → Level 1 系统鼠键**默认禁止** `blockSystemInput: true`）；② 真 AX 树读取 + 增量 diff（`showDiff: true`）；③ 按应用审批 + 30s 倒计时 + 撤销即断连 + 子 Agent 权限继承校验；④ `WINDOW_CHANGED` / `USER_ACTIVE` / 持键必释保护；⑤ 原生双平台（macOS + Windows）且运行在 `dsh` 主循环内。MiniSkydive 仅在“视觉红十字落点标注”与“流式极速连发手感”上有局部交互借鉴价值 |
| **外部 MCP 管理与审批拦截** | `@deepseek-ai/dsh-mcp-manager` + Phytory `workbench/dsh/mcp-pre-execute-guard.mjs`（于 `workbench/dsh/index.mjs:173-177` 注册） | **MIT** | **已上线启用**；`mcp-pre-execute-guard.mjs` 对所有未声明只读或外部 MCP 工具执行 fail-closed `tools/pre-execute` 拦截（`kind: 'ask'`） | 天然可作为外部 Sidecar（方案 A）的安全网关，避免外部 MCP 工具绕过人类审批 |
| **本地历史与检索** | `@deepseek-ai/dsh-session-query-sqlite`（`dsh-web-app/cordis.patch.yml:22-30`，内置 `node:sqlite` 全文检索，默认 `openAt: never`） | **MIT** | 已随包存在，默认关闭（`openAt: never`） | 覆盖会话内文本/工具历史检索；与 MiniSkydive 的“全桌面跨应用截屏归档”定位不同，但符合 Phytory 工作区收敛边界 |

### 3.3 关键 ADR、安全与合规红线逐条核查

| 约束文档 / 代码位置 | 核心红线要求 | 与 MiniSkydive 原生机制的冲突或契合点 |
| --- | --- | --- |
| **ADR-0004**（`0004-dual-track-execution-isolation-and-guardrails.md`） | 双轨执行隔离、顺序分片、只读门禁、禁止不可控越权执行 | **严重冲突**：MiniSkydive `allow_slow_bash=true` + 4 条正则黑名单无任何工作区隔离与审批门禁 |
| **ADR-0005**（`0005-offline-html-sandbox-and-host-only-wizard-secrets.md`） | 密钥宿主独占，禁止明文落盘入仓库、禁止泄露给渲染层/LLM 上下文/未受信任子进程 | **严重冲突**：MiniSkydive 读 `.env.local`、落盘明文 `credentials.json`/`settings.json`、环境变量透传子进程且无鉴权 `POST /v1/config` 可读写 |
| **ADR-0006**（`0006-writing-gate-isolation-and-unattended-automation-boundaries.md`，*已由 Tier2-A/B 取代，核心红线延续*） | 明确退役后台无人值守轮询循环；禁止静默变更代码/数据/外部状态，高影响动作须人工介入点 | **严重冲突**：MiniSkydive 的 7×24 后台主动屏幕监听与半句抢跑 `click`/`open_app` 直接违背“非静默变更”原则；`dsh-cua` 的按应用审批与 `dsh` 语音“入草稿再发送”完全契合 |
| **ADR-0007** 与 `CODE_SIGNING_POLICY.md` | 双平台（`darwin-arm64` + `win32-x64`）一等公民、禁止后台静默自动下载/更新、macOS Developer ID + Hardened Runtime + `notarytool`、Windows SignPath Foundation 核心 PE **严格 `< 10` 个**（当前 `scripts/package_desktop.mjs:49-55` 已用 **5/9**：`Phytory.exe`、`python.exe`、`python313.dll`、`python3.dll`、`forma.exe`） | **整包内嵌硬阻塞**：MiniSkydive macOS 仅 ad-hoc 签名、Windows 首次运行 `bootstrap.ps1` 从第三方镜像拉 Python 与依赖（违反离线可复现与零静默下载承诺）；若内嵌还将消耗 Windows PE 签名名额。反观 `dsh-cua-windows` 仅增加 1 个核心 PE（`6/9`），`dsh` SenseVoice 模型下载为**用户显式点击触发 + SHA-256 校验** |
| **ADR-0014**（`0014-model-connection-and-credential-boundary.md`）与 `credential-vault.mjs` | 隔离 `$DSH_HOME`，强制 OS `safeStorage` 加密 `secrets.enc`（fail-closed），绝不降级明文 | **严重冲突**：MiniSkydive commit `f9bfdce19a96` 主动放弃 Keychain 退回明文 JSON；任何接入方案都不得把 Phytory 密钥同步给 MiniSkydive 明文文件 |
| **ADR-0019**（*已被 **ADR-0034** 取代*）与 `mcp-pre-execute-guard.mjs` | `.phytorypack` 领域包内核已退役，外部工具统一经 `dsh-mcp-manager` 接入，且 `workbench/dsh/index.mjs:173-177` 保留 fail-closed `tools/pre-execute` 门禁 | **高度契合方案 A**：若用户外部挂载 MiniSkydive MCP，所有调用默认强制弹出宿主审批（`kind: 'ask'`） |
| **ADR-0021**（`0021-bundled-forma-cli-runtime-and-license-boundary.md`）与 `THIRD_PARTY_NOTICES.md` | 受管运行时落于 `Contents/Resources/runtime/` 并做 SHA-256 锁定，第三方组件需符合 OSI/MIT 兼容性并在 `THIRD_PARTY_NOTICES.md` 归属声明 | `Apache-2.0`（MiniSkydive、`sherpa-onnx`）与 `MIT`（`silero-vad`、`dsh-*`）均与 Phytory `MIT` 兼容；但 SenseVoice 模型权重（上游 FunAudioLLM 协议）若随包分发必须完成单独许可证审查与归属补全，**按需用户拉取则显著降低随包分发合规负担** |
| **ADR-0026**（`0026-headless-session-turns-and-unified-activity.md`） | 多会话无头轮次与统一顶栏活动胶囊（`awaiting_approval` 优先级高于 `running`），切页/切会话不静默取消任务 | 语音录音/打断、CUA 应用审批与屏幕采集必须接入 `sessionTurnRegistry` 与 `unified-agent-activity.ts`，禁止在 Electron/Swift 侧另建脱离工作台状态的影子状态机 |
| **ADR-0031**（`0031-desktop-native-menu-and-command-bridge.md`） | 窄桌面命令桥（`desktop-ipc-contract.mjs` + `preload.cjs`），严格主帧 `phytory-app://app` 来源校验，快捷键不与 `dsh`/Canvas 冲突 | MiniSkydive 全局劫持 `Ctrl+Space` / `Opt+Space` / `Esc` 与 macOS 输入法切换、Phytory 弹窗取消及 Canvas 快捷键直接冲突；语音快捷键必须纳入 Phytory 菜单与命令桥统一分配 |
| **ADR-0038**（`0038-dsh-native-workspace-ownership-and-on-demand-phytory-init.md`） | `dsh` 原生单工作区所有权，禁止向工作区外静默散布未请求数据；`CODE_SIGNING_POLICY.md:35-37` 承诺零遥测、本地优先 | **严重冲突**：MiniSkydive 跨所有应用无差别抓图落盘（含密码管理器、聊天、邮件、浏览器内容）且无配额与清理，与科研工作区隐私边界背道而驰 |
| **Electron 权限与 macOS Entitlements**（`apps/desktop/src/main.mjs:398-401`、`packaging/macos/entitlements.mac.plist`、`scripts/package_desktop.mjs:123-125`） | `setPermissionRequestHandler` 当前无条件 `callback(false)` 拒绝麦克风/摄像头/通知；`entitlements.mac.plist` 仅有 3 项 JIT/动态库权限（无 `audio-input`、无 `apple-events`）；`mac.extendInfo` 仅有 `CFBundleLocalizations`（无 `NSMicrophoneUsageDescription`） | 启用 `dsh` 语音输入前，**必须**将 `setPermissionRequestHandler` 改为仅对主窗口 `phytory-app://app` 且用户已显式开启语音时放行 `media`（仅音频），并在 `entitlements.mac.plist` 与 `extendInfo` 中补齐麦克风声明 |

---

## 4. 三套接入方案深度对比评估

先将 MiniSkydive 的能力拆解为三个可独立决策的模块，明确各模块的“复用 vs 自研 vs 舍弃”边界：

| 能力模块 | 用户价值 | Phytory 侧既有基础 | 建议决策 |
| --- | --- | --- | --- |
| **① 流式语音交互与打断** | 免手打口述科研指令、审阅草稿或中途纠偏 | `dsh-experimental-voice-input-bundle` + `sherpa-onnx-node`（已随包，缺 Electron 权限与前端接线） | **原生接入（方案 B）**：Phase 1 先开「按录→草稿」；Phase 2 按需加流式部分转写与打断取消 turn，**不引入半句抢跑点击** |
| **② 屏幕感知与 GUI CUA 操控** | 操作外部科研软件（Origin/Excel/浏览器文献库/终端/绘图工具） | `dsh-cua`（`dsh-cua-macos` + `dsh-cua-windows`，已随包并已配好嵌套签名） | **原生治理与复用（方案 B）**：不引入 MiniSkydive 的 Vision 循环与 `run_bash`，优先把 `dsh-cua` 纳入显式开关与活动流，局部吸收点击回显等 UX 细节 |
| **③ 跨应用 Computer Memory** | 回顾几分钟/几小时前在其他应用看过的图表或信息 | `dsh-session-query-sqlite`（会话全文）+ `dsh-cua` 单窗截屏 | **不引入 7×24 全盘录屏**；改为「显式按需窗口/屏幕快照附着 + 工作区会话检索」，仅允许高级用户按需外挂方案 A |

### 4.1 方案 A：外部 Sidecar / 本地桥接（MCP / 受认证回环通道）

- **形态**：MiniSkydive 保持为用户自行安装、自行管理生命周期与模型密钥的独立桌面应用；Phytory 通过 `dsh-mcp-manager` 以 stdio 方式连接 `skydive-agent-mcp`（或未来新增的受认证本地 MCP 端点）。
- **一手代码边界核查（`MiniSkydive/src/skydive_agent/mcp_server.py`、`plugin/skydive-computer-use/mcp_config.json`）**：
  1. **能力暴露严重不全**：`skydive-agent-mcp` 目前仅注册 4 个工具：`computer_screenshot`、`computer_action`、`computer_open`、`computer_delegate`。**完全未暴露 `recall_history`（Computer Memory 检索）与语音流事件**。
  2. **隐蔽安全放大**：其中 `computer_delegate` 直接向 `POST http://127.0.0.1:8790/v1/input/text` 投递自然语言任务，触发 MiniSkydive 完整双循环（默认带 `allow_slow_bash=true`），导致一次审批可能放行多达 12 步 GUI + 12 轮任意 Shell 执行；而前 3 个工具在 macOS 上直接由 `mcp_server.py` 调本地 Quartz Executor，Windows 兼容性未在 MCP 层闭环。
  3. **若要真正消费其 Computer Memory，必须修改 MiniSkydive 源码**：需在上游补齐：① 只读 `memory_recall` MCP 工具（限定返回脱敏摘要与受控图片引用，禁止连带触发 `run_bash`）；② 为 `127.0.0.1:8790` 增加一次性 Bearer Token / 随机高熵密钥鉴权；③ 提供显式关闭 `allow_slow_bash` 的启动参数。
- **Phytory 侧对接与隔离评估**：
  - 凭证隔离：**好**——MiniSkydive 与 Phytory 各自持有独立配置，Phytory 的 `CredentialVault` 密钥绝不透传给外部 Sidecar（满足 ADR-0005/0014）。
  - 权限门禁：**可控**——Phytory 的 `workbench/dsh/mcp-pre-execute-guard.mjs` 对外部 MCP 工具执行 fail-closed `tools/pre-execute` 审批，确保每步调用经宿主用户确认。
  - 生命周期与 UX：**差**——用户须双端安装、双端配 API Key、双端授 TCC 权限（且 MiniSkydive 无公证需 `xattr -cr`），无法成为面向普通科研用户的默认开箱体验。
- **定位结论**：适合作为**高级用户的文档化可选外挂路径**（可提供一份风险告知与只读配置示例），不适合作为核心能力交付方案。

### 4.2 方案 B：能力解耦并按 Phytory 架构原生接入（推荐路线）

以「不破坏 `dsh` 单一 Agent 循环、不膨胀安装包、保持 `darwin-arm64` + `win32-x64` 双平台对等与全部 ADR 红线」为约束，将三个模块精确映射到 Phytory 既有代码架构：

#### 模块 B1：本地/云端语音输入（复用 `dsh` SenseVoice Bundle，按需演进流式与打断）

- **运行时配置接入**：
  - 在 `packages/workbench-protocols/src/dsh-runtime-overlay.mjs` 中提供显式特性开关（例如 `voiceInput = false` 默认或按用户设置持久化），开启时将 `@deepseek-ai/dsh-experimental-voice-input-bundle` 加入 `DESKTOP_PROFILE_BUNDLES`（或通过 `extraPatches` 注入其 5 条 Cordis row：`speech-to-text`、`speech-to-text-sensevoice`、`speech-to-text-deepseek`、`api-speech-to-text`、`ui-voice-input`），模型缓存落于受隔离的 `$DSH_HOME/speech-to-text/sensevoice`（支持按需拉取 + SHA-256 校验，**安装包体积增量 = `0 MB`**，因为 `sherpa-onnx-node` 与 `sherpa-onnx-darwin-arm64` 已在 `.build/dsh-runtime` 中；仅需确认 Windows 打包包含 `sherpa-onnx-win-x64`）。
- **Electron 权限与 macOS 签名接入**：
  - `apps/desktop/src/main.mjs:398-401`：将无条件 `callback(false)` 细化为最小权限白名单——仅当 `webContents === mainWindow.webContents`、请求来源为 `phytory-app://app`、权限为 `'media'` 且 `details.mediaTypes` 仅包含 `'audio'`（拒绝 `'video'`）、并且用户在桌面设置中启用了语音输入时才 `callback(true)`；同时在 macOS 侧结合 `systemPreferences.askForMediaAccess('microphone')` 返回清晰引导，绝不静默弹窗。
  - `packaging/macos/entitlements.mac.plist`：补充 `<key>com.apple.security.device.audio-input</key><true/>`。
  - `scripts/package_desktop.mjs:123-125`：`mac.extendInfo` 补充 `NSMicrophoneUsageDescription`（中英双语可结合 `.lproj`）。
- **前端输入栏与状态流接入**：
  - `workbench/src/session/SessionChatPane.tsx` 与 `workbench/src/lib/useDualModeComposer.ts`：由于 Phytory 在 Shadow DOM 内自建双模式输入栏，不直接复用 `dsh` 原始输入栏 DOM，应通过 `workbench/dsh/client-src/host-bridge.mjs` 消费 `dsh` 暴露的 `ctx.remote.speech`（或 `/api/speech-to-text/*` 经 `protocol-proxy.mjs` 代理的认证接口），复用 `MediaRecorder` → PCM 音频管线，实现「录音按钮 + 实时音量条 + 停止转写插入草稿 + 模型下载进度/镜像源选择」。
  - `packages/workbench-protocols/src/desktop-ipc-contract.mjs` 与 `apps/desktop/src/preload.cjs`：按 ADR-0031 扩展窄菜单命令（如“开始/停止语音输入”），不注册全局 OS 级热键以免劫持输入法。
- **进阶演进（吸收 MiniSkydive 语音体验而不引入风险）**：
  - 在 Phase 2 若用户需要实时字幕与语音打断，可在 `dsh` 的 `SenseVoiceWorker` 之上扩展周期性 partial 转写通道，并把“语音打断”严格限定为**调用 `sessionTurnRegistry.cancelTurn()`（ADR-0026）终止当前模型输出** + 把新话语填入草稿或显式发送，**绝不引入说话未完前的抢跑工具执行**。

#### 模块 B2：屏幕感知与 GUI CUA 执行（治理并产品化 `dsh-cua`）

- **立即补齐默认策略缺口（高优先级发现）**：
  - 前文实测发现 `dsh-web-app/cua.patch.yml` 默认挂载 `ui-cua`（`enabled: true`, `blockSystemInput: true`），当前 `packages/workbench-protocols/src/dsh-runtime-overlay.mjs:40-44` 并未显式声明 CUA 开关。建议在 `dsh-runtime-overlay.mjs` 中显式纳入 `ui-cua` 治理：默认配置 `{ id: 'ui-cua', config: { enabled: false, blockSystemInput: true } }`（受设置项 opt-in 控制，遵循 ADR-0006 非静默外部影响原则），并确保 `cua-macos`/`cua-windows` 的 `offerSkill` 与开关联动。
- **双平台签名与分发检查**：
  - macOS：`scripts/sign_macos_runtime.mjs:58-76,212-255` 已具备对 `DSH Computer Use.app` 的嵌套签名支持；需在打包验证（`smoke_packaged_app.mjs`）中覆盖 CUA 辅助 App 签名与公证票据核验。
  - Windows：核实 `packaging/dsh-runtime` 打包在 `win32-x64` 下是否正确纳入 `@deepseek-ai/dsh-cua-windows` 的原生辅助二进制；若需对其独立做 SignPath 签名，将其纳入 `WINDOWS_CORE_PE_CANDIDATES`（`scripts/package_desktop.mjs:49-55`）后计数为 **6/9**，仍在 SignPath `< 10` 预算内。
- **活动流与审批可视化接入**：
  - 将 `dsh-cua` 的应用审批卡片（`User Questions`）和 `cua-session-apps` 活跃应用列表接入 Phytory `workbench/src/lib/unified-agent-activity.ts` 与 `workbench/dsh/active-tasks-registry.mjs`（ADR-0026），让用户随时在顶栏一眼看到“哪些外部应用正在被操作、是否有待审批的 CUA 请求”，并提供一键撤销全部应用授权入口。
- **有选择地吸收 MiniSkydive 的视觉纠偏经验**：
  - 若后续针对特定视觉软件（缺乏完整 AX 树，如部分 CAD/绘图/旧版科学仪器软件）扩展 CUA 技能，可在 `.dsh/skills/` 中增加科研 GUI 操作约束技能，并在动作后附带落点标注或新帧核验，同时保持 `dsh-cua` 的按应用审批与 `blockSystemInput` 安全护栏。

#### 模块 B3：按需屏幕上下文与有界记忆（替代 7×24 全盘录屏）

- **用「显式按需窗口/屏幕快照」替代后台常驻录屏**：
  - 在输入框附件栏提供“截取应用窗口/屏幕区域”按钮：通过主进程受控 IPC（经 `desktopCapturer` 或 `dsh-cua` 授权的单窗口 `window.getScreenshot()`）捕获**单张用户主动确认的图像**，写入当前工作区受控附件目录，并作为普通多模态消息发给当前 `dsh` 会话。零后台常驻监控、零跨应用隐私泄露、遵循 ADR-0038 工作区边界。
- **用 `dsh` 内置 `session-query-sqlite` 补齐历史回忆**：
  - 在 `packages/workbench-protocols/src/dsh-runtime-overlay.mjs` 中为 `session-query-sqlite` 配置 `openAt: 'first-search'` 及位于工作区/受管状态目录内的持久化 SQLite 路径（而非默认 `:memory:` + `openAt: never`），配合显式留存上限与一键清除按钮，实现工作区内历史分析、命令与结论的快速时间段检索。

### 4.3 方案 C：将 MiniSkydive 运行时与模型整体随包内嵌到 `Phytory.app`（No-Go）

以下为按实测数据核算的量化成本与硬阻塞清单：

1. **安装包体积与运行时重度叠加**：
   - Phytory 现有 `.app` 已达 **`1.3 GB`**（`.dmg` `640.5 MB`），已内含 Electron 44（Chromium + Node 24.22.3）+ `@deepseek-ai/dsh`（`706 MB`，内含 `sherpa-onnx-node` `32 MB`）+ Python 3.13（`276 MB`）+ Forma（`2.1 MB`）。
   - 若内嵌 MiniSkydive：
     - 即使复用 Phytory Python 3.13（需解决 `pyobjc`、`onnxruntime`、`sherpa-onnx`、`sounddevice` 在 Python 3.13 双平台 wheel 锁与兼容，且 `MiniSkydive` 自身锁定 Python `3.12`），仅 `SenseVoice-Small int8`（`239.2 MB`）+ `silero_vad.onnx`（`1.8 MB`）+ `onnxruntime` & `sherpa-onnx` Python 原生库（~`80–120 MB`）+ Swift `MiniSkydive.app` 与 PyObjC/音频栈（~`40–60 MB`），解包净增 **`~360–420 MB`**；若连同其自带 `python-build-standalone 3.12`（~`120–160 MB`）整包塞入，净增 **`~480–600 MB`**。
     - 最终 `Phytory.app` 解包体积将膨胀至 **`~1.7–1.9 GB`**，`.dmg` 逼近 **`~880–920 MB`**，且同时在磁盘维护**两套 Python、两套 ONNX/sherpa-onnx 与两套 Agent 运行时**。
2. **双平台分发与签名硬阻塞（ADR-0007 / `CODE_SIGNING_POLICY.md`）**：
   - Windows 端 MiniSkydive 依赖 `bootstrap.ps1` 联网拉取第三方镜像资源，违背离线可复现打包与零后台下载政策；Go 启动器 + 额外二进制将挤压 Windows SignPath `< 10` 核心 PE 配额。
   - macOS 端将 ad-hoc 签名的 Swift 子 App 与 `NSAppleEventsUsageDescription` / `NSScreenCaptureUsageDescription` / `NSAccessibilityUsageDescription` / `com.apple.security.automation.apple-events` 打包进主应用会大幅提高 Hardened Runtime 与 Apple `notarytool` 审核复杂度，且首启连弹 4 项高危 TCC 权限将严重破坏科研桌面软件信任基线。
3. **安全、隐私与架构红线全面失守**：
   - 打破 `README.md:38`（`dsh` 独占 Agent 循环），引入零鉴权本地 `:8790` 服务、明文凭证文件（违背 ADR-0005/0014）、4 正则黑名单 `run_bash`（违背 ADR-0004/0006）以及无界全屏抓图落盘（违背 ADR-0038）。
4. **上游维护与模型许可证负担**：
   - 上游仓库仅 3 天历史、核心逻辑高度变动，随包内嵌将把全部稳定性、依赖冲突与 FunAudioLLM 模型权重随包再分发审查压力直接转移到 Phytory 发布流水线。

### 4.4 三方案综合对比矩阵

| 评估维度 | 方案 A：外部 Sidecar / MCP 桥接 | 方案 B：能力解耦原生接入（推荐） | 方案 C：整包内嵌 MiniSkydive |
| --- | --- | --- | --- |
| **安装包体积增量** | `0 MB` | **`0 MB`**（复用 `dsh` 已随包的 `sherpa-onnx` 与 `dsh-cua`；SenseVoice 239 MB 按需用户触发下载） | `+360–600 MB` 解包 / `+250–280 MB` `.dmg`（总计逼近 `~1.9 GB` / `~900 MB`） |
| **运行时复杂度** | 用户自管独立进程 | 零新增运行时（全在 `dsh` Node/原生插件内闭环） | 叠加双 Python、双 ONNX/sherpa-onnx、Swift 子 App 与双 Agent 循环 |
| **双平台对等性（macOS + Win）** | 差（MiniSkydive Win 为 Preview 且 MCP 主要面向 macOS） | **高**（`dsh-cua-macos`/`win` 与 `sherpa-onnx-node` 原生双平台） | 差（Win 依赖联网 `bootstrap.ps1`，违背离线与 SignPath 约束） |
| **ADR 与安全红线契合度** | 中（借 `mcp-pre-execute-guard` 可审批，但 `:8790` 零鉴权 + `run_bash` 风险仍在外部） | **高**（完全遵守 ADR-0004/0005/0006/0007/0014/0026/0031/0038） | **严重违规**（违反几乎全部执行隔离、凭证、签名与隐私红线） |
| **工程维护成本** | 低（Phytory 侧几乎无代码；但补齐只读 Memory 需改上游） | **中**（聚焦权限白名单、overlay 开关、前端语音交互与活动流接线） | 极高（持续同步极早期上游、维护双栈构建签名与公证） |
| **综合建议** | 高级用户可选补充（需等/促上游补只读 Memory 与鉴权） | **主推落地路线** | **明确 No-Go** |

---

## 5. 分阶段落地路线图

### Phase 0：既有能力合规收敛（前置必做，工作量小）

- **目标**：消除 `dsh-web-app` 默认挂载 `ui-cua` 带来的隐式暴露风险，确立语音/CUA 的统一治理边界。
- **前置条件**：确认 CUA 在默认安装后是否应为“默认关闭、设置内显式开启”。
- **涉及精确文件与契约**：
  - `packages/workbench-protocols/src/dsh-runtime-overlay.mjs`：显式写入 `ui-cua` 配置策略（默认 `enabled: false, blockSystemInput: true`），并支持从桌面设置读取 opt-in 开关；同步评估 `offerSkill: false` 联动。
  - `apps/desktop/src/desktop-settings-store.mjs`（或现有设置持久化模块）与 `packages/workbench-protocols/src/desktop-ipc-contract.mjs`：新增语音/CUA 功能开关契约字段。
- **需新增/修订的 ADR**：
  - 新增 **ADR-0040（建议）**：《桌面端语音输入与受控 Computer Use 权限及隐私边界》，明确麦克风权限最小白名单、CUA 默认关闭 + 禁系统鼠键、以及拒绝 7×24 全盘后台录屏的原则。
- **关键验证用例**：
  - 单元测试（`packages/workbench-protocols/`）：校验 `buildDshRuntimeOverlay()` 在默认与 `safeMode: true` 下均强制禁用或锁定 `blockSystemInput: true`。
  - 回归验证：`make check-fast` 全部通过。

### Phase 1（MVP）：打通 `dsh` 原生本地/云端语音输入（按录→审阅草稿）

- **目标**：在不增加安装包体积的前提下，于 macOS 与 Windows 双端提供离线 `SenseVoice-Small int8` + 云端 DeepSeek ASR 语音输入能力。
- **前置条件**：完成 Phase 0 及 ADR-0040；核实 `packaging/dsh-runtime` 在 `win32-x64` 构建中正确包含 `sherpa-onnx-win-x64`；补充 `THIRD_PARTY_NOTICES.md` 对 `sherpa-onnx` 与按需拉取模型出处的说明。
- **涉及精确文件与契约**：
  - `packages/workbench-protocols/src/dsh-runtime-overlay.mjs`：按开关挂载 `@deepseek-ai/dsh-experimental-voice-input-bundle` 及其 5 条 Cordis row，绑定 `dataRoot` 至隔离 `$DSH_HOME/speech-to-text/sensevoice`。
  - `apps/desktop/src/main.mjs:398-401`：将 `setPermissionRequestHandler` 升级为严格主窗口 + `phytory-app://app` + 仅音频 `media` + 用户开关已开启的四重校验（其余权限继续 fail-closed 拒绝）。
  - `packaging/macos/entitlements.mac.plist`：增加 `com.apple.security.device.audio-input`。
  - `scripts/package_desktop.mjs:123-125`：`mac.extendInfo` 增加 `NSMicrophoneUsageDescription`。
  - `workbench/dsh/client-src/host-bridge.mjs`、`workbench/src/session/SessionChatPane.tsx`、`workbench/src/lib/useDualModeComposer.ts`：接入 `dsh` 语音服务状态、录音/取消/停止控制、音量波形与草稿回填，以及设置页模型下载（HF / HF-Mirror）与设备选择器。
  - `apps/desktop/src/preload.cjs`、`packages/workbench-protocols/src/desktop-ipc-contract.mjs`：按 ADR-0031 暴露应用内快捷键与麦克风系统授权状态查询（不劫持全局 OS 热键）。
- **关键验证用例**：
  - 单测：`setPermissionRequestHandler` 安全矩阵测试（验证摄像头/通知/非主帧/非 `phytory-app://app`/开关关闭场景一律 `false`）。
  - 打包与签名验证：`scripts/sign_macos_runtime.mjs` + `codesign --verify --deep --strict` + `smoke_packaged_app.mjs`（macOS arm64 与 Windows x64）。
  - 实机验证：离线断网状态下已缓存 SenseVoice int8 正常转写中英混合科研术语；首次下载校验 SHA-256 失败时阻断加载。

### Phase 2（进阶）：产品化 `dsh-cua` + 按需窗口快照 + 工作区检索

- **目标**：开放安全可控的跨应用科研工具操控与“看屏幕”上下文能力，而不引入后台全盘录屏。
- **前置条件**：Phase 1 稳定；确认 Windows `dsh-cua-windows` 二进制路径与 SignPath 核心 PE 清单（`6/9`）。
- **涉及精确文件与契约**：
  - `packages/workbench-protocols/src/dsh-runtime-overlay.mjs`：支持用户显式开启 `ui-cua`（保持 `blockSystemInput: true` 作为硬默认，允许高阶设置单独二次确认解锁）；同时为 `session-query-sqlite` 启用 `openAt: 'first-search'` + 工作区受管持久化路径。
  - `workbench/src/lib/unified-agent-activity.ts`、`workbench/dsh/active-tasks-registry.mjs`：接入 `cua-session-apps` 活跃操作应用状态与待审批计数（遵守 ADR-0026 `awaiting_approval > running` 优先级），提供顶栏一键停止与撤权入口。
  - `workbench/src/session/SessionChatPane.tsx`、`apps/desktop/src/main.mjs`：新增“截取应用窗口/屏幕片段附着到本轮对话”显式交互，附件受限于当前工作区并随会话生命周期管理。
  - `scripts/package_desktop.mjs:49-55`：按需将 Windows CUA 原生辅助 EXE 列入 `WINDOWS_CORE_PE_CANDIDATES` 并验证总量 `< 10`。
  - `.dsh/skills/`：按需新增科研外部软件操控指引技能（优先使用 AX 树 Level 4 无干扰调用，明确危险操作确认点）。
- **需新增/修订的 ADR**：
  - 修订 **ADR-0026**（补充 CUA 外部应用活动在统一顶栏胶囊中的呈现与急停语义）；视情况补充 Windows CUA 签名条款到 **ADR-0007** / `CODE_SIGNING_POLICY.md`。
- **关键验证用例**：
  - E2E/实机验证：开启 CUA 后操作目标应用须先弹出按应用审批卡（30s 倒计时）；`blockSystemInput: true` 时模型无法看到或调用 `useSystemInput`；用户拒绝或撤权后句柄立即断开且无后续回放；关闭 CUA 开关后工具列表撤回。

### Phase 3（可选扩展）：流式半句字幕 / 语音打断 与 受控外部 MCP Sidecar

- **目标**：在验证真实用户需求后，选择性引入 MiniSkydive 最具辨识度的交互细节。
- **两条独立可选轨道**：
  1. **流式语音字幕与安全打断（Native 演进）**：在 `dsh` `SenseVoiceWorker`（或向上游提交 PR）增加每 `250–400 ms` 的局部转写预览与前端 VAD；当模型正在流式输出时，用户主动触发打断仅调用 `sessionTurnRegistry.cancelTurn()` 停止输出并进入语音录入草稿，**不实现抢跑执行动作**。
  2. **可选外部 MiniSkydive MCP 指南（方案 A）**：仅在 MiniSkydive 上游为其 `:8790` 补齐 Token 鉴权并暴露只读 `memory_recall` MCP 工具后，在文档中提供连接配置说明，依靠 `workbench/dsh/mcp-pre-execute-guard.mjs` 强制逐次审批，不纳入 Phytory 随包分发。
- **关键验证用例**：
  - 语音打断时验证 `sessionTurnRegistry` 状态正确转为中断且不遗留孤儿音频轨或挂起工具调用；外部 MCP 未声明只读工具一律触发宿主审批拦截。

---

## 6. 待用户与产品决策的开放问题清单

以下 6 项问题直接影响 Phase 0–3 的范围与安全默认策略，建议在立项前由产品与工程共同拍板：

1. **既有 `dsh-cua` 的当前默认状态处置（急需决策）**：
   - 事实：`dsh-web-app/cua.patch.yml` 目前默认使 `ui-cua.enabled = true`（虽受 `blockSystemInput: true` 与按应用审批保护），Phytory 尚未在 `dsh-runtime-overlay.mjs` 中显式关停。
   - 选项：A）立即在 `dsh-runtime-overlay.mjs` 中改为默认关闭（设置页 opt-in），与 Phase 0 对齐；B）保持 `dsh` 上游默认开启，仅补充顶栏活动提示与文档说明。
2. **双平台对等 vs macOS 先行实验**：
   - 选项：A）语音与 CUA 均严格满足 `darwin-arm64` + `win32-x64` 双端测试通过后再开放（符合 ADR-0007）；B）允许在实验开关下先开放 macOS，Windows 跟进。
3. **语音交互形态定位**：
   - 选项：A）Phase 1 聚焦「按录→审阅草稿→手动发送」（复用 `dsh` 现成能力，零误触、适合严谨科研指令）；B）强需求「常开麦克风 + 实时流式字幕 + 语音打断对话」，则需规划对 `dsh` 语音插件的二次扩展或上游协作。
4. **屏幕上下文边界：按需快照 vs 后台记忆**：
   - 选项：A）仅提供「用户主动点击截取单张窗口/区域」+ 工作区会话全文检索（严格符合 ADR-0038 与零静默录屏隐私预期）；B）若确实需要跨应用时间轴回忆（Computer Memory），需明确应用白名单（如仅限用户显式勾选的特定科研软件）、磁盘配额/自动 TTL 清理与加密存储要求。
5. **模型权重分发策略（239 MB `SenseVoice-Small int8`）**：
   - 选项：A）保持 `dsh` 现有机制——由用户在设置页主动点击「下载并准备」，支持 HF / HF-Mirror 与 SHA-256 校验（`.dmg` 零增长、免去权重随包再分发法务负担，但首次使用需联网）；B）额外提供离线扩展包/手动导入本地目录（`dsh` 已原生支持 `modelDirectory` / `vadModelPath` 离线路径配置）。
6. **是否永远禁止未经确认的 Fast Mode / `useSystemInput` 操控外部应用**：
   - 建议保持 `blockSystemInput: true` 默认锁定且拒绝半句抢跑点击；若存在必须操作无 AX 树的老旧专业软件场景，是否允许在高级设置中由用户二次确认后按会话临时解锁 `useSystemInput`。

---

## 7. 一手来源索引

### A. MiniSkydive（`MiG-NJU/MiniSkydive`，HEAD `d3b9523f41fa5c99c9446ac7c5fe9d968fc0f1d3` / `v0.1.0` `fb546a6e1223`）

- 仓库元数据与发行物：GitHub API `https://api.github.com/repos/MiG-NJU/MiniSkydive`（`releases`、`commits`、`contributors`、`issues`、`languages`）
- 构建、依赖与打包：`LICENSE:1-4`、`pyproject.toml:12-26`、`config.toml:6-8,40,81`、`install.sh:41,55,64-90`、`start_app.sh`、`docs/windows.md`、`app/Package.swift:27`、`app/Resources/MiniSkydive-Info.plist:35-42`、`app/Resources/MiniSkydive.entitlements:7-19`、`app/scripts/bundle.sh`、`app/scripts/package_dmg.sh:17-27,151-164`、`windows/package_windows.sh:94-159`
- 服务、会话与协议：`src/skydive_agent/cli.py:78-108`、`src/skydive_agent/api/server.py:514-540`、`src/skydive_agent/api/skydive_session.py:44,75-85,345-352,866-922,956-1010,1151,1230-1245`、`app/Sources/MiniSkydiveKit/Core/BrainLauncher.swift:190-212`、`app/Sources/MiniSkydiveKit/Session/SkydiveSessionClient.swift`
- 语音与打断：`src/skydive_agent/audio/mic.py:39-58`、`src/skydive_agent/audio/vad.py:157-304`、`src/skydive_agent/audio/asr.py:117-184`、`app/Sources/MiniSkydiveKit/Capture/MicCaptureEngine.swift:294-301`、`app/Sources/MiniSkydiveApp/MiniSkydiveViewModel.swift:608-619`
- 屏幕、CUA 与双循环：`app/Sources/MiniSkydiveKit/Capture/ScreenCaptureEngine.swift:291-318`、`app/Sources/MiniSkydiveKit/Input/QuartzActionExecutor.swift:94-112`、`src/skydive_agent/actions/executor.py:151-169,286-325,533-554,644-698`、`src/skydive_agent/actions/windows_executor.py:1-10`、`src/skydive_agent/actions/parser.py:477-492`、`src/skydive_agent/actions/bash_tool.py:15-20,85-137`、`src/skydive_agent/agent/prompts.py:1-83`、`src/skydive_agent/agent/reflector.py:34-40,139-168`、`src/skydive_agent/agent/runtime.py:44-46,133-223,1275-1290,1559-1594,1785-1794`、`src/skydive_agent/llm/client.py`
- 记忆、凭证与 MCP：`src/skydive_agent/context/memory.py`、`src/skydive_agent/context/history_store.py:662-779`、`src/skydive_agent/config.py:168-200`、`app/Sources/MiniSkydiveApp/KeychainStore.swift`（commit `f9bfdce19a96`）、`windows/miniskydive_win.py:65-93,417-420`、`src/skydive_agent/mcp_server.py`、`plugin/skydive-computer-use/mcp_config.json`

### B. Phytory 仓库（HEAD `bf906f7bf93ed81d9179ffc3d2397239831dc16f`）

- 架构文档与政策：`README.md:38`、`SECURITY.md`、`CODE_SIGNING_POLICY.md:35-37`、`LICENSE`、`THIRD_PARTY_NOTICES.md`、`docs/research/electrobun-migration-feasibility.md`
- ADR：`docs/adr/0004-dual-track-execution-isolation-and-guardrails.md`、`0005-offline-html-sandbox-and-host-only-wizard-secrets.md`、`0006-writing-gate-isolation-and-unattended-automation-boundaries.md`、`0007-manual-release-distribution-and-signing-boundary.md`、`0014-model-connection-and-credential-boundary.md`、`0019-domain-pack-mcp-and-quick-tasks-contract.md`、`0021-bundled-forma-cli-runtime-and-license-boundary.md`、`0026-headless-session-turns-and-unified-activity.md`、`0031-desktop-native-menu-and-command-bridge.md`、`0034-generative-exploration-artifacts-and-domain-pack-retirement.md`、`0038-dsh-native-workspace-ownership-and-on-demand-phytory-init.md`
- 桌面端与协议代码：`apps/desktop/src/main.mjs:398-425`、`apps/desktop/src/credential-vault.mjs:1-80`、`apps/desktop/src/preload.cjs`、`apps/desktop/src/protocol-proxy.mjs`、`apps/desktop/src/dsh-credentials-plugin.mjs`、`apps/desktop/src/desktop-engine-session.mjs`、`packages/workbench-protocols/src/dsh-runtime-overlay.mjs:36-50,200-230`、`packages/workbench-protocols/src/desktop-ipc-contract.mjs`
- 工作台与宿主插件：`workbench/dsh/index.mjs:173-177`、`workbench/dsh/mcp-pre-execute-guard.mjs`、`workbench/dsh/client-src/host-bridge.mjs`、`workbench/src/session/SessionChatPane.tsx`、`workbench/src/lib/useDualModeComposer.ts`
- 打包与签名：`packaging/macos/entitlements.mac.plist`、`packaging/dsh-runtime/package-lock.json:2612-2639`、`packaging/python-runtime/requirements-{darwin-arm64,win32-x64}.lock`、`scripts/package_desktop.mjs:49-55,123-125`、`scripts/sign_macos_runtime.mjs:58-76,212-255`

### C. 本地 `@deepseek-ai/dsh@0.3.0-rc.4` 运行时（`.build/dsh-runtime/node_modules/@deepseek-ai/`）

- Web App 装配与会话检索：`dsh-web-app/package.json:54-56`、`dsh-web-app/cordis.patch.yml:22-30`、`dsh-web-app/cua.patch.yml:1-32`
- Computer Use：`dsh-cua/README.md:14,52-64,77-118`、`dsh-cua/src/index.ts:624-641`、`dsh-cua-macos/package.json`、`dsh-cua-macos/README.md`、`dsh-cua-mcp/README.md`
- 语音输入与 TTS：`dsh-experimental-voice-input-bundle/cordis.patch.yml:1-16`、`dsh-experimental-speech-to-text-sensevoice/README.md:12,28-48,74`、`dsh-experimental-speech-to-text-sensevoice/runtime/assets.json:1-28`、`dsh-experimental-speech-to-text-sensevoice/src/inference.ts:67-68`、`dsh-experimental-client-ui-voice-input/README.md:12,28-36,48,74`、`dsh-text-to-speech/src/index.ts`、`sherpa-onnx-node/package.json`、`sherpa-onnx-darwin-arm64/package.json`
