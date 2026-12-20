# 本地说话人验证与指名/唤醒能力调研（sherpa-onnx）

> 调研日期：2026-12-20（ticket [#352](https://github.com/GoooIce/phytory/issues/352)，map [#339](https://github.com/GoooIce/phytory/issues/339)，背景 [#349](https://github.com/GoooIce/phytory/issues/349)）
> Phytory 基线：`HEAD 6e742d7`；随包 `@deepseek-ai/dsh@0.3.0-rc.4` → `sherpa-onnx-node@1.13.8`（精确锁定，ONNX Runtime `1.28.2`，native git `11afbd00`）
> 验证范围：
> - **本机实测**（Apple M5 Max，18 核，128 GB，`darwin-arm64`，普通 `node` 进程加载 `.build/dsh-runtime` 里的同一份 addon）：API 导出、说话人嵌入延迟/RSS/相似度、KWS 内存关键词与延迟、离线 diarization、与 SenseVoice 同进程共存。
> - **静态核对**：`win32-x64` 原生包（从 npm 拉取 `sherpa-onnx-win-x64@1.13.8` tarball，仅 `strings` 检查导出符号，**未在 Windows 上运行**）。
> - **一手文档/源码**：k2-fsa/sherpa-onnx `v1.13.8` 源码与 GitHub Releases、k2-fsa/sherpa 官方文档、icefall KWS RESULTS、3D-Speaker / WeSpeaker / NeMo 模型卡。
> - 未改动任何业务代码；探针脚本见 [`speaker-gate-probe/`](./speaker-gate-probe/)。

---

## 0. 结论摘要

1. **API 底座已在随包运行时里**：`sherpa-onnx-node@1.13.8` 顶层导出 `SpeakerEmbeddingExtractor`、`SpeakerEmbeddingManager`（`add/addMulti/search/verify/remove`）、`KeywordSpotter`、`OfflineSpeakerDiarization`；`darwin-arm64` 实际加载运行通过，`win-x64` 原生 addon 含同名导出符号（未运行）。不需要升级 dsh 或新增 npm 依赖。
2. **说话人验证推荐 3D-Speaker CAM++ zh-cn 16k-common**（28.3 MB，Apache-2.0，CN-Celeb EER 4.32%，192 维）：本机单线程 5 s 语音 49.5 ms / 2 线程 37 ms，加载后 RSS 约 +85–165 MB。更准的 ERes2Net 200k（220 MB，EER 2.79%）体积约 8 倍；ERes2Net-base 200k（39.6 MB，EER 5.66%）在本机比 CAM++ 慢约 3 倍。
3. **流式 diarization 在 Node 侧不可用**：只有 `OfflineSpeakerDiarization`（整段 buffer → `pyannote-segmentation-3.0` + 嵌入 + 聚类），JS 封装的 `process()` 是同步调用；本机 57 s 四人中文样例 RTF≈0.08，但阈值 0.9 下只聚出 3 人，需要调参。适合会议片段事后归属，不适合逐句实时准入。
4. **KWS 支持自定义中文称呼，但开箱召回率偏低**：开放词表 zipformer transducer（`zh-en-3M-2025-12-20`，int8 encoder 4.4 MB，320/160 ms 块延迟）；关键词要先转成 ppinyin/phone token（官方转换工具 `text2token` 只在 Python 端）。icefall 公开结果：wenetspeech 3.3M 原始模型在 20 条命令上召回 56.8%、误唤醒 0.3 次/小时，微调后 95.9% / 0.04 次/小时；唤醒词「小云小云」未微调召回 70%（clean）/ 66.3%（noisy），23 h 负样本 0 误唤醒。
5. **可以与现有 SenseVoice worker 同进程共存**：本机一个进程依次加载 SenseVoice int8 → CAM++ → KWS，RSS 884 → 980 → 1004 MB；5 s 语音 SenseVoice 解码 162 ms、CAM++ 嵌入 48 ms（2 线程）。增量约 +120 MB，下载增量约 28 MB（CAM++）+ 33 MB（KWS 包，实际只需约 5.3 MB 文件）。

---

## 1. 随包 `sherpa-onnx-node` 的说话人 / KWS / diarization API

### 1.1 版本与平台包（已验证）

| 项 | 事实 | 来源 |
| --- | --- | --- |
| 版本 | `sherpa-onnx-node` `1.13.8`，被 `@deepseek-ai/dsh-experimental-speech-to-text-sensevoice` 精确锁定 | `.build/dsh-runtime/node_modules/@deepseek-ai/dsh-experimental-speech-to-text-sensevoice/package.json:44`；`.build/dsh-runtime/package-lock.json:3183,10979` |
| 运行时自报 | `version=1.13.8`、`gitSha1=11afbd00`、`gitDate=Thu Sep 10 2026`、`onnxruntimeVersion=1.28.2` | 本机 `require('sherpa-onnx-node')` |
| 平台包 | optionalDependencies 含 `darwin-arm64`、`win-x64` 等 6 个；`darwin-arm64` 解包 34.1 MB，`win-x64` 解包 23.5 MB（8 个文件） | `sherpa-onnx-node/package.json`；`npm view … dist.unpackedSize` |
| npm 最新 | `latest` = `2.0.4`（Phytory 跟随 dsh 锁定，不能单独升） | `npm view sherpa-onnx-node dist-tags` |

### 1.2 导出类与签名（已验证）

顶层导出（`sherpa-onnx-node/sherpa-onnx.js:35-41`）：

- `SpeakerEmbeddingExtractor(config)`（`speaker-identification.js:15`）：`config = { model, numThreads, debug, provider }`（`types.js:474-481`）；`.dim`；`createStream()` → `OnlineStream`（`acceptWaveform({sampleRate, samples})` / `inputFinished()`）；`isReady(stream)`；`compute(stream, enableExternalBuffer=true)` → `Float32Array`（`speaker-identification.js:47`）。
  - Electron V8 Memory Cage：`compute` 和 `Vad.front` 一样有 `enableExternalBuffer` 参数，接入时要传 `false`，与现有 worker 的不变量一致（`workbench/dsh/voice-streaming-worker.mjs:6-8`）。
- `SpeakerEmbeddingManager(dim)`（`speaker-identification.js:76`）：`add({name, v})`、`addMulti({name, v: Float32Array[]})`（`:97`）、`remove`、`search({v, threshold}) → name | ''`（`:118`）、`verify({name, v, threshold}) → boolean`（`:126`）、`contains`、`getNumSpeakers`、`getAllSpeakerNames`。
  - C++ 实现：嵌入入库前做 L2 归一化，`addMulti` 不单独求均值（归一化后等价），`search` 取最大余弦分并与阈值比较，`verify` 同理（[`speaker-embedding-manager.cc@v1.13.8` L25-L184](https://github.com/k2-fsa/sherpa-onnx/blob/v1.13.8/sherpa-onnx/csrc/speaker-embedding-manager.cc)）。
  - Node 侧**不返回分数**（C++ 有 `GetBestMatches`，Node addon 未导出）；需要分数时直接在 JS 里对两个 `Float32Array` 求余弦即可，本报告的探针就是这样做的。
  - Manager 纯内存，没有持久化 API；声纹模板是否落盘、如何加密要由 Phytory 自己决定。
- `KeywordSpotter(config)`（`keyword-spotter.js:12`）：`featConfig`、`modelConfig.transducer{encoder,decoder,joiner}`、`tokens`、`maxActivePaths`、`numTrailingBlanks`、`keywordsScore`、`keywordsThreshold`、`keywordsFile`（`types.js:703-713`）；`getResult()` → `{start_time, keyword, timestamps, tokens}`（`types.js:748-755`）。
  - **未写进 typedef、但 native 支持**：`keywordsBuf` / `keywordsBufSize`（内存关键词，不需要关键词文件）。源码 [`keyword-spotting.cc@v1.13.8` L69-L71](https://github.com/k2-fsa/sherpa-onnx/blob/v1.13.8/harmony-os/SherpaOnnxHar/sherpa_onnx/src/main/cpp/keyword-spotting.cc)（`scripts/node-addon-api/src/keyword-spotting.cc` 是指向它的 symlink），本机实测可用。
  - **按 stream 追加关键词**：native `createKeywordStream(handle, keywordsString)` 支持第二个参数（同文件 L150-L155），但 JS 封装 `createStream()`（`keyword-spotter.js:25`）没有透传，需要直接调 `addon.createKeywordStream`。语义是**追加到默认关键词之后**，不是替换（[`keyword-spotter-transducer-impl.h@v1.13.8` L134-L145](https://github.com/k2-fsa/sherpa-onnx/blob/v1.13.8/sherpa-onnx/csrc/keyword-spotter-transducer-impl.h)；本机实测：zh_5.wav 用 per-stream 只加「落实」，结果仍命中默认列表里的「周望军」）。
- `OfflineSpeakerDiarization(config)`（`non-streaming-speaker-diarization.js:7`）：`segmentation.pyannote.model`、`embedding`（同 extractor config）、`clustering{numClusters, threshold}`、`minDurationOn/Off`（`types.js:647-678`）；`process(samples: Float32Array)` → `[{start, end, speaker}]`（`:22`，**同步**）；`setConfig({clustering})` 可在不重建的情况下改聚类参数。
  - native 另有 `offlineSpeakerDiarizationProcessAsync`（`Napi::AsyncWorker`，`non-streaming-speaker-diarization.cc` L322），JS 封装未暴露。
  - 官方「stream-based / per-stream options」diarization API 自 `v2.0.4` 起才有，且只在 C++/C/Dart（[docs: stream-api](https://k2-fsa.github.io/sherpa/onnx/speaker-diarization/stream-api.html)），1.13.8 的 Node 侧没有。**没有在线 / 流式 diarization。**

### 1.3 双平台（部分验证）

- `darwin-arm64`：上述全部类在本机实际构造和运行通过（见第 6 节）。
- `win32-x64`：拉取 `sherpa-onnx-win-x64@1.13.8` tarball，`sherpa-onnx.node` 中 `createSpeakerEmbeddingExtractor`、`speakerEmbeddingManagerVerify`、`createKeywordSpotter`、`createOfflineSpeakerDiarization` 均存在；`sherpa-onnx-c-api.dll` 含对应 `SherpaOnnxCreate*` 符号。**未在 Windows 上加载运行。**

---

## 2. 候选说话人嵌入模型

全部来自官方 release [`speaker-recongition-models`](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-recongition-models)（tag 名的拼写错误是上游原样；体积取 GitHub asset `size`）。sherpa-onnx 官方文档只给 release 链接，**没有给出模型对比或推荐**（[docs: speaker-identification](https://k2-fsa.github.io/sherpa/onnx/speaker-identification/index.html)）。

| 模型（sherpa-onnx 文件名） | 体积 | 训练语种/数据 | 公开 EER（来源模型卡） | 权重许可 | 本机延迟（M5 Max, 5 s 语音, 1 线程 / 2 线程） |
| --- | --- | --- | --- | --- | --- |
| `3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx` | 28.3 MB | 中文，约 20 万说话人（阿里内部数据） | CN-Celeb test **4.32%** | Apache-2.0 | **49.5 ms / 37.1 ms**（dim 192） |
| `3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx` | 28.3 MB | 中英 | CN-Celeb 5.98%，VoxCeleb1-O 1.16% | Apache-2.0 | 未测（与上同结构） |
| `3dspeaker_speech_eres2net_base_200k_sv_zh-cn_16k-common.onnx` | 39.6 MB | 中文 20 万说话人 | CN-Celeb 5.66% | Apache-2.0 | 164.5 ms / 126.3 ms（dim 512） |
| `3dspeaker_speech_eres2netv2_sv_zh-cn_16k-common.onnx` | 71.4 MB | 中文 20 万说话人 | CN-Celeb 3.81% | Apache-2.0 | 未测 |
| `3dspeaker_speech_eres2net_sv_zh-cn_16k-common.onnx` | 220.6 MB | 中文 20 万说话人 | CN-Celeb **2.79%** | Apache-2.0 | 未测 |
| `3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx` | 39.6 MB | 3D-Speaker 数据集（多设备/多距离/多方言） | 3D-Speaker 7.21%（README 基准表） | Apache-2.0 | 未测 |
| `3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx` | 29.6 MB | 英文 VoxCeleb | Vox1-O 0.73%；模型卡单线程 CPU RTF 0.013 | Apache-2.0 | 未测 |
| `wespeaker_zh_cnceleb_resnet34(_LM).onnx` | 26.5 MB | CN-Celeb | CN-Celeb 7.13%（无 LM/AS-Norm）～6.12% | **随数据集：CN-Celeb = CC BY-SA 4.0** | 未测 |
| `wespeaker_en_voxceleb_resnet34 / CAM++ …` | 26–114 MB | VoxCeleb | 见 WeSpeaker 表 | 随数据集：VoxCeleb = CC BY 4.0 | 未测 |
| `nemo_en_titanet_large.onnx` / `_small` | 101.4 / 40.3 MB | 英文 | TitaNet-L Vox1-O 0.66% | CC-BY-4.0 | 未测 |

来源：3D-Speaker 模型卡（ModelScope `iic/speech_campplus_sv_zh-cn_16k-common`、`iic/speech_eres2net_base_200k_sv_zh-cn_16k-common`、`iic/speech_eres2netv2_sv_zh-cn_16k-common`、`iic/speech_eres2net_sv_zh-cn_16k-common`、`iic/speech_campplus_sv_zh_en_16k-common_advanced`、`iic/speech_campplus_sv_en_voxceleb_16k`，均标 `license: Apache License 2.0`）；[3D-Speaker README 基准表](https://github.com/modelscope/3D-Speaker#benchmark)；[WeSpeaker pretrained.md「Model License」](https://github.com/wenet-e2e/wespeaker/blob/master/docs/pretrained.md)（预训练模型沿用数据集许可）与 [cnceleb/v2 RESULTS](https://github.com/wenet-e2e/wespeaker/blob/master/examples/cnceleb/v2/README.md)；[OpenSLR 82 CN-Celeb](https://www.openslr.org/82/)（Attribution-ShareAlike 4.0）；[HF nvidia/speakerverification_en_titanet_large](https://huggingface.co/nvidia/speakerverification_en_titanet_large)（cc-by-4.0，Vox1-O EER 0.66%）。

选型判断（推断）：CAM++ zh-cn 在体积、许可（Apache-2.0，无 share-alike）、中文 EER 和 CPU 速度之间最均衡；如果中英混说比例高，可以考虑 `zh_en_advanced` 变体（同体积，中文 EER 稍差）。WeSpeaker CN-Celeb 模型带 CC BY-SA，NeMo 只有英文，不作首选。

---

## 3. 注册、远场与重叠语音

### 3.1 注册时长

- **没有找到官方的注册时长建议**：sherpa-onnx 文档和以上模型卡都没有给出注册需要几秒（未核实项）。
- 官方 release 自带的注册样例 `fangjun-sr-*.wav` / `leijun-sr-*.wav` / `liudehua-sr-*.wav` 时长 2.3–5.2 s。本机用这些样例测 CAM++ zh-cn：同人余弦 0.69–0.82，异人 0.00–0.25；ERes2Net-base 200k：同人 0.76–0.87，异人 0.04–0.24。`SpeakerEmbeddingManager` 阈值 0.5 时 3 人 search/verify 全部判对。样本只有 3 人、近讲朗读，**不能外推成误识率**。
- `addMulti` 支持一人多段注册（归一化后合并），可以先注册 3–5 段、每段 3–5 s，之后再按实测调整（推断，未核实）。

### 3.2 远场 / 内置麦 / 跨设备

- 没有找到 sherpa-onnx 或模型卡针对「会议远场麦」「笔记本内置麦」的公开指标（未核实）。
- 最接近的公开代理：3D-Speaker 数据集本身覆盖多设备、多距离、多方言（[3dspeaker.github.io](https://3dspeaker.github.io/)）；在其 3D-Speaker 测试集上，CAM++ / ERes2Net-base / ERes2Net-large 的 EER 为 7.75% / 7.21% / 6.34%（README 基准表），明显高于 VoxCeleb（0.5–0.9%）。可以理解为跨设备、跨距离会让 EER 升到 6–8% 量级，但这些是用 3D-Speaker 训练集训练的模型，不是上表的 200k 通用模型（推断）。
- sherpa-onnx 另有语音降噪（`OfflineSpeechDenoiser` / `OnlineSpeechDenoiser`，gtcrn / dpdfnet，同样已导出），可以放在嵌入前；它对说话人 EER 的影响未评估（未核实）。

### 3.3 重叠语音与 diarization

- Node 侧只有离线 diarization：`pyannote-segmentation-3.0`（官方转换，int8 1.5 MB / fp32 5.7 MB，MIT，[docs: models](https://k2-fsa.github.io/sherpa/onnx/speaker-diarization/models.html)）+ 任意嵌入模型 + 聚类（指定 `numClusters`，或用 `threshold`，阈值越大人数越少）。
- 本机实测：官方 `0-four-speakers-zh.wav`（56.9 s，4 人）+ seg-3.0 int8 + CAM++ zh-cn，`threshold=0.9` → 10 段 / **3 人**，耗时 4.5 s（RTF≈0.08，1 线程与 2 线程差别不大），RSS 约 +165 MB。官方文档对这个文件的 0.9 阈值提示是配 ERes2Net-base 的，换嵌入模型后阈值要重新调。
- 另一个 segmentation 包 `sherpa-onnx-reverb-diarization-v1/v2`（10.9 MB / 254 MB）源自 Rev，HF 标 `license: other`，商用条款未核实，不作候选。
- 3D-Speaker README 给出了它自家 Python 全流程在 AISHELL-4 / AliMeeting / AMI-SDM 上的 DER（10.3% / 19.7% / 21.8%），**与 sherpa-onnx 的 seg-3.0 + 聚类实现无关**，只作参考。
- 重叠片段在 sherpa-onnx 输出里是否会给出时间上重叠的两段、还是只取主导说话人：未核实。pyannote seg-3.0 本身是 powerset 多标签（每 10 s 窗口最多 3 人、最多 2 人重叠，据 HF 模型卡，该页需登录同意条款，本次未重读）。

---

## 4. 指名 / 唤醒：关键词检测（KWS）

### 4.1 能力与模型（已验证）

- 官方定义是开放词表 KWS：本质是一个只允许解码给定关键词的小型 ASR，换关键词不需要重训；每个关键词可设 `:boosting score` 和 `#trigger threshold`（[docs: kws](https://k2-fsa.github.io/sherpa/onnx/kws/index.html)）。
- 关键词必须先转成模型的建模单元：中文用 ppinyin（声母 + 带调韵母，如 `x iǎo ài tóng x ué @小爱同学`），中英模型用 `phone+ppinyin`（英文 CMU 音素 + `en.phone` 词典）。官方转换工具 `sherpa-onnx-cli text2token` / `scripts/text2token.py` 只有 Python 版（同上文档）；Node 包里没有对应工具。Phytory 要么在 JS 里实现拼音切分（需要带调拼音和多音字处理），要么在构建期预生成 token（推断）。
- 官方 release [`kws-models`](https://github.com/k2-fsa/sherpa-onnx/releases/tag/kws-models)：

| 包 | 压缩包体积 | 说明 |
| --- | --- | --- |
| `sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20` | 32.9 MB | 中英；解包后真正需要的 int8 encoder 4.4 MB + decoder 742 KB + int8 joiner 85 KB + tokens + `en.phone` 3.2 MB；chunk-16 延迟 320 ms，chunk-8 延迟 160 ms（[docs: kws pretrained](https://k2-fsa.github.io/sherpa/onnx/kws/pretrained_models/index.html)） |
| `sherpa-onnx-kws-zipformer-wenetspeech-3.3M-2024-01-01` | 32.7 MB（`-mobile` 15.3 MB） | 中文 ppinyin |
| `sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01` | 17.6 MB | 英文 |

### 4.2 误唤醒 / 召回（一手公开数据）

来源：[icefall egs/wenetspeech/KWS/RESULTS.md](https://github.com/k2-fsa/icefall/blob/master/egs/wenetspeech/KWS/RESULTS.md)（3.3M 参数 zipformer transducer，ppinyin；负样本为 WenetSpeech test_net 23 h）：

| 测试集 | 原始模型召回 / 误唤醒（次/小时） | 微调后召回 / 误唤醒 |
| --- | --- | --- |
| 20 条真实产品命令（985 条正样本） | 56.8% / 0.30 | 95.9% / 0.04（用 90 h 内部命令数据微调） |
| 100+ 条命令大集 | 46.1% / 2.17 | 89.4% / 1.78 |
| 唤醒词「小云小云」clean / noisy | 70% / 66.3%，0 误唤醒 | （微调集不含该词）60% / 56% |
| 唤醒词「你好问问」 | 79%，0 误唤醒 | 93.6%（全部数据微调）/ 97.7%（只用该词微调） |

要点：开放词表 KWS 不微调时，对自定义称呼的召回大约在 50–80% 区间；误唤醒随关键词数量和阈值变化。sherpa release 中的 `wenetspeech-3.3M-2024-01-01` 与表中「original」是否同一权重：未核实。`zh-en-3M-2025-12-20` 没有公开召回/误唤醒数据（未核实）。

### 4.3 本机实测

- `zh-en-3M` int8 chunk-16，用 `keywordsBuf` 加载官方 `test_wavs/keywords.txt`，**不写关键词文件**：加载 419 ms，RSS +47 MB（含后续解码 +62 MB）；100 ms 分块流式喂入，RTF≈0.017（单线程）。`en_0`→LIGHT_UP、`en_1`→LOVELY_CHILD、`zh_3`→文森特卡索 / 法国、`zh_5`→周望军 / 落实，与官方文档示例输出一致。
- 只测了官方样例，没有测自定义「Phytory 称呼」的召回和长时间误唤醒。

### 4.4 与现有 worker 共存（本机实测）

同一个 `node` 进程中先后构造 `OfflineRecognizer`（SenseVoice int8，模型取自本机 `dsh-home` 缓存）→ `SpeakerEmbeddingExtractor`（CAM++）→ `KeywordSpotter`，三者独立运行无冲突：

| 阶段 | RSS |
| --- | --- |
| node 基线 | 49 MB |
| + SenseVoice int8 加载 | 884 MB |
| SenseVoice 解码 5 s（162 ms，2 线程） | 896 MB |
| + CAM++ 加载并嵌入 5 s（48 ms，2 线程） | 980 MB |
| + KWS 加载并流式解码 8.2 s（162 ms，1 线程） | 1004 MB |

（这次探针没有加载 Silero VAD：本机缓存目录里没有 `silero_vad.onnx`；VAD 模型 1.8 MB，影响可忽略。生产 worker 跑在 `ELECTRON_RUN_AS_NODE=1` 的 Electron 子进程中，`workbench/dsh/voice-runtime.mjs:140-147`，RSS 可能和普通 node 有差别。）

---

## 5. 接入现有隔离流式 worker 的结合点

现状（已验证）：`workbench/dsh/voice-streaming-worker.mjs` 在独立子进程里跑 `Vad` + `OfflineRecognizer`，默认 2 线程（`:29`、`:99`），PCM 经 stdin base64 JSON 行传入，VAD 定句后得到内存 `Float32Array` 段再解码，用完清零（`:5-12`、`:178-200`）。ADR-0040 第 2 条规定模型权重按需下载 + SHA-256 + 离线导入，不进安装包（`docs/adr/0040-…md:17`）。

以下为推断出的接入方式，未实现、未验证：

1. **说话人准入（gate）**：在 `drainVadSegments` 拿到定句段后，用同一块内存 `Float32Array` 先算 CAM++ 嵌入（5 s 句约 40–50 ms），把 `speaker` / `score` 附到 `final` 事件上；嵌入算完即可连同 PCM 一起清零，不写盘，符合 ADR-0040。需要注意 `compute(stream, false)`。
2. **称呼 / 唤醒**：KWS 是流式的，可以和 VAD 并行喂同一帧（每帧都喂，RTF≈0.017）；另一个零新增模型的选项是在 SenseVoice 最终文本里做称呼匹配，但只能在句尾才判定，延迟更高。
3. **diarization**：同步 `process()` 会阻塞 worker 的事件循环（57 s 音频约 4.5 s），只适合在单独 worker 或空闲时对会议片段做事后归属，或者等 dsh 升级到带 async/stream API 的版本。
4. **预算**（本机数字）：内存 +约 120 MB（CAM++ + KWS），CPU 每句额外 ~1% RTF（嵌入）+ 常驻 ~1.7% RTF（KWS，单线程）；对 M 系列影响小，**普通 Windows 笔记本的数字未测**。
5. **模型分发**：沿用现有 `assets.json` 模式（固定 URL + bytes + sha256）即可，CAM++ 单文件 28.3 MB；KWS 包要从 tar.bz2 中拿出约 5.3 MB（int8 encoder/joiner + fp32 decoder + tokens + `en.phone`），或者自己托管解包后的文件。
6. **新增数据类别**：声纹嵌入（192 维 float）是生物特征模板，不是 PCM。ADR-0040 的「零落盘」针对音频；注册后的嵌入是否允许持久化、加密方式和删除入口需要在准入策略设计时明确（策略问题，不是技术限制）。

---

## 6. 本机探针方法与原始数据

- 脚本：[`speaker-gate-probe/bench.js`](./speaker-gate-probe/bench.js)（嵌入/KWS/diarization）、[`speaker-gate-probe/coexist.js`](./speaker-gate-probe/coexist.js)（同进程共存）。运行：`DYLD_LIBRARY_PATH=.build/dsh-runtime/node_modules/sherpa-onnx-darwin-arm64 THREADS=1 node bench.js [sid|kws|sd]`；模型与 wav 从官方 release 下载到脚本同目录（不入仓）。
- 延迟：把 `leijun-test-sr-1.wav` 循环拼接到 1/2/3/5/10 s，预热一次后取 5 次平均。

| 模型 | 线程 | 1 s | 2 s | 3 s | 5 s | 10 s | 加载 | RSS |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| CAM++ zh-cn | 1 | 13.0 ms | 23.0 | 32.7 | 49.5 | 95.8 | 234 ms | 49→138→212 MB |
| CAM++ zh-cn | 2 | 9.9 | 18.0 | 23.4 | 37.1 | 72.0 | 212 ms | 同上 |
| ERes2Net-base 200k | 1 | 28.9 | 58.2 | 88.2 | 164.5 | 338.4 | 86 ms | +67 MB 加载，计算后再 +214 MB |
| ERes2Net-base 200k | 2 | 22.2 | 39.9 | 68.5 | 126.3 | 293.2 | 80 ms | 同上 |

（ERes2Net 行在同一进程中紧接 CAM++ 测量，RSS 为累计增量。）

---

## 7. 未能核实的项

1. `win32-x64` 上实际加载与运行（仅做了导出符号静态检查），以及普通 Windows 笔记本 CPU 上的嵌入 / KWS / diarization 延迟。
2. Electron `ELECTRON_RUN_AS_NODE` 子进程内的 RSS 与延迟（本次在普通 node 进程测）。
3. 官方或模型卡给出的注册时长建议（未找到）；本机相似度只基于 3 个说话人的近讲样例。
4. 会议远场麦、笔记本内置麦、多人重叠条件下的 EER / 误接受率（未找到公开数据，也未实测）。
5. sherpa-onnx 离线 diarization 对重叠片段的输出形式；pyannote seg-3.0 的 powerset 细节（HF 卡需登录，本次未重读）。
6. sherpa release 中 `kws-zipformer-wenetspeech-3.3M-2024-01-01` 与 icefall RESULTS 中「original」模型是否同一权重；`zh-en-3M-2025-12-20` 的召回 / 误唤醒数据。
7. KWS 模型权重的许可证（release 包内无 LICENSE / README；训练数据 WenetSpeech 的使用条款未核对）。
8. 3D-Speaker 20 万说话人训练数据的构成（模型卡只说「内部/中文 20 万说话人」）；权重许可按模型卡 Apache-2.0 记录。
9. Reverb diarization 模型（`license: other`）的具体条款。
10. 在 JS 中把任意中文称呼可靠地转成带调 ppinyin token（含多音字）的方案；Node 包内没有 `text2token`。
11. 自定义「Phytory 称呼」的召回与长时间误唤醒率（未实测）。
