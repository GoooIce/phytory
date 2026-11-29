# 画布全量二次确认流与高频交互摩擦审计

> 对应工单：`GoooIce/phytory#3`（Map `#1`：画布交互重构与 Wayfinder 协同规格）  
> 审计范围：`workbench/src/canvas/` 及其直接挂载的确认组件（`workbench/src/evidence/RequestConfirmation.tsx`、`InspectorPanel.tsx`、`FeedbackLayer.tsx`、`academic/LiteratureAuditCard.tsx`、`store.ts`、`lib/canvas-drafts.ts`、`lib/research-canvas-send.ts` 等）  
> 验证方式：全量源码静态审计（精确至文件路径、行号、Hook/组件名与 DOM 选择器）

## 1. 核心结论

本次盘点共识别出 **5 类阻塞式确认弹窗/弹层**、**5 类重复勾选或状态门禁**，并核对了 **6 条高频画布操作路径** 的实际点击步数，发现两个结构性失衡：

1. **双轨架构分裂导致体验割裂**：ADR 0035 引入的内联对话流（`ResearchCanvasDraftInput` + `sendDshTurn`）已做到 1 步回车直发、零确认弹窗；但经由 `CanvasQuestionComposer` 进入的结构化路径（多选合并提问、编辑高级参数、核验分支、账本研究、准备新修订）仍停留在「弹窗保存草稿 → 打开右侧抽屉 → 点击核对并执行 → 阻塞式 `useActionConfirmation` 弹窗 → 点击确认」的 **5–7 步确认迷宫**。
2. **确认密度与风险等级倒挂**：
   - **过度保护低风险/已确认步骤**：`CanvasExecutionPanel` 的 `useActionConfirmation` 弹窗重复渲染了面板上已展示的上下文与完整预览；「同条件复查」在 `ResearchVerificationBranch` 与 `VerificationScopeControl` 重复设闸，且改动任意表单项都会重置勾选；草稿变更核对（`data-canvas-draft-reconcile`）绑定完整文本快照，每改一个字就会清空勾选。
   - **高危/不可逆动作反而缺少轻反馈**：`deleteNodes`（含批量删除与活跃研究任务停止）全程零确认、无撤销 Toast 提示；内联 `sendDshTurn` 直接消耗模型额度也无前置弹窗，与结构化研究路径形成鲜明反差。

---

## 2. 阻塞式确认弹窗 / 弹层全量清单

| # | 名称与机制 | 源码位置 | 触发条件 | 额外步数与交互特征 | 保护的风险 | 是否可逆 | 精简建议 |
|---|---|---|---|---|---|---|---|
| M1 | **画布执行授权弹窗**<br>`useActionConfirmation`<br>`<dialog data-execution-confirmation>` | `canvas/CanvasExecutionPanel.tsx:104, 275-282, 445, 559`<br>`evidence/RequestConfirmation.tsx:27-106, 149-152` | 点击执行面板「核对并执行」（`data-canvas-execute`），且非 `consultation`、非 `branchSend` | **+1 次点击**；默认焦点故意落在「取消」键（`RequestConfirmation.tsx:40`），无法回车确认；弹窗内重复渲染 `facts`、`criterion`、`contextSources` 与默认展开的 `完整执行输入` | 误触创建 Agent 会话、消耗模型额度、`opportunity` 模式读取外部公开 URL | 外部调用与额度消耗**不可逆**；运行中可取消任务（`CanvasExecutionPanel.tsx:457`），草稿保留 | **移除或合并**：面板自身（427-445 行）已展示相同预览，仅保留外部 URL 抓取或高预算阈值提示即可 |
| M2 | **旧版 dsh 重试目标选择弹窗**<br>`useRequestConfirmation`<br>`<dialog data-request-confirmation>` | `canvas/nodes/ThoughtNodeCard.tsx:90, 156-174, 242, 679-688`<br>`evidence/RequestConfirmation.tsx:27-106, 135-147` | `researchPending === true` 且 `researchDelivery` 非 `sent`/`pending`/`unknown` 时点「重试发送」（`data-request-retry`） | **+3 步**（点重试 → 展开下拉框选会话/手动入口 → 点「确认目标并发送」）；下拉框 `choice` 强制默认空 `""`，确认键默认禁用 | 发错 dsh 会话（参与者可见、无法撤回）、重复投递失效目标、实体身份异常（`researchQuestionIdentityIssues`） | 发往外部会话**不可逆**；选「手动入口」仅复制文本（可逆） | **降级/统一**：记住上次会话或默认选中原目标；长期随 ADR 0035 迁至 `sendDshTurn` |
| M3 | **证据检验抽屉——重跑目标选择弹窗**<br>`useRequestConfirmation` | `evidence/InspectorPanel.tsx:117, 197-215, 296`<br>挂载于 `canvas/CanvasRightDrawer.tsx:339-340` | 在右侧抽屉「校验与审计」点击重跑（`replay`）旧证据节点 | **+3 步**（同 M2，强制手选目标会话再点确认） | 同 M2；保护旧证据不被覆盖（重跑新建请求节点） | 外部会话写入**不可逆**；原证据只读保留 | **降级/统一**：同 M2 |
| M4 | **审计包敏感路径导出确认弹窗**<br>`useWorkbench.requestConfirm`<br>`FeedbackLayer` (`role="dialog"`) | `evidence/InspectorPanel.tsx:87, 229-255`<br>`FeedbackLayer.tsx:94-116`<br>`store.ts:314, 1018-1035` | 在右侧抽屉点击导出审计包 JSON，且 `sensitivePathScan.status === 'found'` 命中疑似本机绝对路径 | 条件触发；命中时 **+1 次点击**（「仍然导出」/「取消」），默认聚焦确认键 | 本机文件系统绝对路径随审计 JSON 对外泄露 | 本地下载可删，但对外分享后**不可逆** | **保留**：仅异常命中时触发，信噪比高 |
| M5 | **撤稿文献二次确认内联弹框**<br>`role="alertdialog"` | `academic/LiteratureAuditCard.tsx:241, 548-578`<br>`lib/academic/contracts.ts:537-565`<br>挂载于 `ThoughtNodeCard.tsx:419-436`、`CanvasRightDrawer.tsx:335-336` | 勾选 `status === 'retracted'` 的撤稿/重大勘误文献条目 | 条目下方展开警示面板，需 **+1 次点击**「确认仅作撤稿案例勾选」，并强制注入 `[RETRACTED]` 硬标签 | 误将撤稿文献带入 `/paper-draft` 或综合分析造成学术污染 | 勾选本身**可逆**，但污染下游文稿后纠错成本高 | **保留**：精准拦截低频高危条目 |

### 对照：画布中其他非确认型弹窗与运行时审批

以下元素使用 `<dialog>` 或确认按钮，但不属于「前置二次确认」，改造时需注意边界：

- **表单/工具型 `<dialog>`**：`CanvasQuestionComposer.tsx:102, 154, 214`（完整问题草稿编辑器）、`CanvasImportDialog.tsx:25, 37, 83`（文件导入弹窗，画布已支持直接拖拽到舞台免弹窗）、`CanvasQuickSearch.tsx:21, 30`（⌘K 速查）、`CardFullscreenModal.tsx:26`（全屏阅读）。其中 `CanvasQuestionComposer` 与 M1 叠加，构成双弹窗体验。
- **运行时宿主审批与澄清（内联，非弹窗）**：`CanvasExecutionPanel.tsx:524-533`（Agent 运行中触发的工具单次审批「仅允许本次」/「拒绝本次」）与 `ResearchQuestionPanel.tsx:36-57`（Agent 澄清提问「提交回复并继续」/「跳过」）。此类交互为运行时安全边界，不可前置移除。

---

## 3. 重复勾选门禁与隐性阻塞清单

| # | 门禁名称与选择器 | 源码位置 | 触发条件与重置行为 | 额外操作 | 保护的风险 | 是否可逆 | 精简建议 |
|---|---|---|---|---|---|---|---|
| G1 | **「同条件复查」重复勾选**<br>`data-verification-same-condition` | `canvas/ResearchVerificationBranch.tsx:124-125, 246-251`<br>`canvas/VerificationScopeControl.tsx:21-26`<br>挂载于 `CanvasQuestionComposer.tsx:231-232`、`VerificationDraftRecovery.tsx:38` | `condition === selectedPair.condition` 时禁用提交按钮，强制勾选确认。<br>**高摩擦点**：(1) 在 `ResearchVerificationBranch` 中修改 `gap`/`pair`/`condition`/`criterionSource`/`excerpt`/`selectedAsCriterion` 任意一项都会清空 `confirmedKey`（108, 178, 181, 186, 205, 219, 225 行）；(2) 勾选后进入 `CanvasQuestionComposer` 仍再次展示同一复选框；(3) `VerificationDraftRecovery` 切条件时再次清空 `scope` | **+1 至 +2 次勾选**（每次微调都要重勾） | 误将「同条件复查」当作「跨条件核验」，错误认为跨条件缺口已填补 | 草稿准备阶段**完全可逆** | **合并与去重**：保留一处清晰标签/徽章（如「同条件复查 · 不填补跨条件缺口」），不再因改文案重置勾选，且不跨弹窗重复渲染 |
| G2 | **逐字判据确认勾选**<br>`data-verification-criterion-confirm` | `canvas/ResearchVerificationBranch.tsx:32, 83, 108, 110, 220, 224-225, 251` | 即使点击「引用这段全文」（220 行）或从原调查 `prefill` 精确带入选区（83 行），`selectedAsCriterion` 仍强制置 `false`，未勾选则禁用「准备核验分支」 | **+1 次勾选** | 防止自动套用无关句子作为核验判据 | 草稿准备阶段**完全可逆** | **隐式确认**：用户主动点击「引用这段全文」或手动划选引用即视为已选判据，去掉多余复选框 |
| G3 | **草稿变更核对勾选**<br>`data-canvas-draft-reconcile` | `canvas/CanvasQuestionComposer.tsx:77, 131-135, 374-378`<br>`canvas/CanvasExecutionPanel.tsx:434-436, 445`<br>`lib/canvas-drafts.ts:138-164` | 上游节点文本变化、连线集合/顺序变化、或 `contextText` 与快照有任意差异时触发 `reconciliation`：<br>(1) 执行面板直接禁用「核对并执行」，逼用户点「编辑草稿并重新核对」回到弹窗；<br>(2) 弹窗内 `reconciliationKey` 绑定完整 `text` 与 `sources`，**每改一个字就失效重勾** | **+1 次勾选**（若从执行面板打回则 **+5 步**） | 上游静默修改导致实际发送 prompt 与上次预览不一致 | 保存草稿**完全可逆** | **改为行内差异提示**：在执行面板或编辑器内联提示「上游已更新」，将按钮文案改为「同步最新上下文并保存/发送」，去掉强制复选框 |
| G4 | **示例转实测数据版本重读门禁**<br>`exampleVersionRequired` / `exampleConfirmedDatasetVersion` | `canvas/ResearchCanvasDraftInput.tsx:635-645`<br>`canvas/CanvasQuestionComposer.tsx:39, 44-46, 123-128, 136, 290-297`<br>`lib/research-canvas-send.ts:6-22`<br>`lib/canvas-drafts.ts:49-58`<br>`lib/canvas-example-guard.ts:5-13` | 示例节点点「转为实测」后强制弹出 `CanvasQuestionComposer`，并将 `datasetVersion` 抹成 `null`（46 行），禁用保存按钮；用户必须手动点「重新读取版本」（`data-research-goal-refresh-version`）拉取 `liveVersion` 后才能保存，再返回发送 | **+3 至 +4 步**（点转为实测 → 点重读版本 → 保存草稿 → 再发送） | 示例中的 fixture 占位版本号被误当作真实科研数据集版本发送 | 读取版本与保存草稿**完全可逆** | **自动预读**：点「转为实测」时自动异步拉取当前 `liveVersion` 并在卡片内联展示确认徽章（失败时才显式报错重试） |
| G5 | **普通研究数据版本缺失门禁**<br>`canvasDraftVersionIssue` / `missingInvestigationVersion` | `lib/canvas-drafts.ts:49-58`<br>`canvas/CanvasQuestionComposer.tsx:134-135, 290-298`<br>`canvas/CanvasExecutionPanel.tsx:132, 435-436, 445` | `evidence` / `investigation.v1` / `precise` 模式下 `datasetVersion` 为空或 `not_recorded` 时禁用保存（多步调查）或禁用执行，要求点「编辑草稿并选择版本」→「重新读取版本」 | **+3 步**（从执行面板跳回弹窗 → 重读版本 → 保存） | 查询未绑定确定、可复现的冻结数据集版本 | 读取版本**完全可逆** | **原地读取**：在执行面板直接提供「读取当前数据版本」内联按钮，避免跳回弹窗 |

---

## 4. 六大高频画布操作路径审计

| 高频操作 | 主路径（现状） | 步数 | 高摩擦分支路径（现状） | 分支步数 | 多余步骤与阻塞根因 | 可逆性 |
|---|---|---|---|---|---|---|
| **1. 新建** | 工具栏「新建对话」(`CanvasToolbar.tsx:113`) / 空画布按钮(`CanvasRoute.tsx:1108`) / 右键画布(`NodeContextMenu.tsx:130`) → `launchInlineNode()` 直接落内联草稿卡并聚焦输入框 | **1–2 步** | 多选 ≥2 节点 → 点「合并选中来源…」/「合并提问」(`CanvasRoute.tsx:841, 1141`) → **强制打开 `CanvasQuestionComposer` 弹窗** | **3–6 步** | Fan-in 合并提问未接入内联卡片，直接掉回旧版弹窗流 | 可逆（`⌘Z` 撤销或点卡片 `×` 删除） |
| **2. 提问** | 在 `ResearchCanvasDraftInput.tsx` 输入文本（支持 `/` 技能、切换 preset/model）→ `Enter` 或点「发送」直接调用 `sendDshTurn` | **2 步**（含新建） | 经 `CanvasQuestionComposer`（证据研究 / 机会研究 / 精确编辑）：输入 → **只能点「保存未发送草稿」**(384 行) → 关弹窗 → 打开右侧抽屉「运行与上下文」→ 点「核对并执行」→ M1 弹窗点「新建会话并执行一次」 | **5–7 步**（跨 2 弹窗 + 1 抽屉） | 仅 `consultation` 模式有「发送咨询」直发键（385-389 行）；其他模式强迫「保存」与「执行」两阶段分离，再叠加 M1 | 写草稿可逆；发往模型不可逆 |
| **3. 执行** | 内联 `sendDshTurn`（`ResearchCanvasDraftInput.tsx:329`）及出错后「继续当前会话 / 重开新会话 / 重试」（`ThoughtNodeCard.tsx:539-590`）均零确认直发 | **1 步** | (a) `CanvasExecutionPanel` 点「核对并执行」→ M1 弹窗（焦点在取消键）→ 点确认；<br>(b) 命中 G3 变更核对或 G5 版本缺失 → 跳回弹窗勾选/重读 → 保存 → 再回面板过 M1；<br>(c) 旧版 `ThoughtNodeCard` 重试 / `InspectorPanel` 重跑 → M2/M3 选会话确认 | **(a) 2 步**<br>**(b) 6–7 步**<br>**(c) 3 步** | 与内联路径标准不一；M1 与执行面板信息完全重复；G3/G5 缺少原地修复能力 | 外部执行与额度消耗**不可逆**；运行中可点「停止/取消」 |
| **4. 追问** | 卡片底部「继续追问…」（`ThoughtNodeCard.tsx:606-620`） / 右键「继续追问」（`NodeContextMenu.tsx:166-178`） / 输出口拖线到空白（`CanvasRoute.tsx:983-991`）→ `openBranchDraft()` 落内联卡 → 输入 + `Enter` | **2 步** | `CanvasExecutionPanel` 的「从此请求准备新分支」(555 行)、「准备新修订」(460 行)、「改为研究咨询/补充公开来源」(484-485 行) 全部走 `CanvasQuestionComposer` 弹窗；父轮运行中时内联卡直接禁发（`parentWaiting`，`ResearchCanvasDraftInput.tsx:235-236`） | **5–7 步**（弹窗入口） | 面板内追问/修订入口未对齐内联卡片；内联卡不支持排队自动发送（旧版 `requestBranchSend` 支持 `waiting` 自动发送） | 创建草稿可逆；发送不可逆 |
| **5. 连线** | 拖线到空白处新建追问卡（`CanvasRoute.tsx:979-991`）；拖线到内联草稿卡 / `material-in` / 追问条直接加入引用并弹 Toast（`CanvasRoute.tsx:946-978, 1025-1045`） | **1 次拖拽** | 拖线到**结构化草稿节点**（非内联）→ `connect()` 建边 → 立即触发 `inspectCanvasDraft` 报「请求的上下文连线已变化」（`canvas-drafts.ts:150-153`）→ 锁死执行，逼用户重开弹窗勾选 G3 保存 | **1 次拖拽 + 5 步修复** | 视觉连线与结构化草稿的 `sourceNodeIds` 未自动同步，用户主动连线反而触发防篡改报警 | 可逆（点引用「移除」或选中边点 `×` / `Delete`，`ThoughtEdgeView.tsx:118-147`） |
| **6. 删除** | `Delete`/`Backspace`（`CanvasRoute.tsx:670-683`、`ThoughtNodeCard.tsx:187-190`）、右键「删除节点」（`NodeContextMenu.tsx:236`）、多选工具栏「删除」（`SelectionToolbar.tsx:51`）、草稿卡 `×`（`CanvasDraftNodeCard.tsx:106-117`）→ 直接调用 `deleteNodes` / `deleteEdges`（`store.ts:735-793`） | **1–2 步**（零确认） | 删除含活跃 `opportunity` / 受管任务的节点（`store.ts:753-778`）：异步调用 `stopOpportunityTasksForDeletion` 停止后台任务后再移除节点，期间无进度反馈 | **1 步**（异步延迟生效） | 无多余确认，但**缺少带「撤销」按钮的 Toast 兜底**；批量误删或停止活跃任务时风险不透明 | 普通删除靠内存 `⌘Z` **可逆**（刷新后不可逆）；停止后台任务**不可逆** |

---

## 5. 确认精简决策清单（分层建议）

为后续交互重构规格提供直接可落地的分层动作：

1. **直接移除 / 合并（收益最高）**
   - 移除 `CanvasExecutionPanel` 的 `useActionConfirmation` 模态弹窗（M1），或仅在 `opportunity` 外部 URL 抓取时保留轻量确认；常规执行改为面板内一键触发。
   - 为 `CanvasQuestionComposer` 的非咨询模式补齐「保存并执行」主按钮，消除「保存草稿 → 找抽屉 → 点执行 → 过弹窗」的 4 步断层；Fan-in 合并提问优先落为内联草稿卡。
   - 合并 G1（同条件复查）与 G2（逐字判据确认）：用显式语义徽章替代双层复选框，取消表单任意改动即清空勾选的惩罚性重置；主动点击「引用全文」直接视为已选判据。
   - 移除 G3（`data-canvas-draft-reconcile`）强制复选框：上游变更或用户主动拖线连入结构化草稿时，自动同步或提供一键「同步最新上下文并发送」。
2. **降级为自动预填 / 原地操作**
   - G4（示例转实测）与 G5（数据版本缺失）：点击「转为实测」时自动拉取 `liveVersion` 并内联展示版本号；执行面板支持原地点击读取版本，不再强跳弹窗。
   - M2 / M3（旧版 `useRequestConfirmation`）：记忆或预填原目标会话，避免下拉框默认空值；中长期随 ADR 0035 收敛至 `sendDshTurn`。
3. **保留为硬安全门禁**
   - M4（审计包敏感路径检测确认）、M5（撤稿文献二次确认 `alertdialog`）、运行时宿主工具审批（`CanvasExecutionPanel.tsx:524-533`）与澄清问答（`ResearchQuestionPanel.tsx`）。
4. **补齐轻量防误操作保护（非阻塞）**
   - `deleteNodes`（尤其多选批量删除或删除已生成回答/证据节点）后弹出带「撤销」按钮的 Toast，替代阻塞弹窗；删除活跃运行中任务时给出明确停止提示。
