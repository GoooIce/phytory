# 现有 `.dsh/skills`、`ask-hl` 路由、`workbench-state` 与 `human-ledger` 命名及职责边界调研

- **调研票据**：`GoooIce/phytory#25`
- **基线提交**：`origin/main`（`fce1fe9ae6009c8484c3e8d39e5232f2542e875b`）
- **前置基线**：`GoooIce/phytory#4`（`docs/research/canvas-wayfinder-architecture.md`）
- **验证范围**：全部结论基于仓内一手源码与测试静态核查，均附文件路径与行号出处。

---

## 一、现有 `.dsh/skills/*` 全量盘点与前端耦合机制

### 1.1 仓内全部 6 个既有技能矩阵

仓内 `.dsh/skills/` 共包含 6 个技能目录（由 `workbench/dsh/skills-catalog.test.mjs#L15-L17` 按 ADR 0038 分为 5 个 MIT 学术技能与 1 个双语既有技能 `flint-charts`）：

| 技能目录 | 调用权限（frontmatter） | 参考/脚本文件 | 输入与澄清约束 | 宿主工具依赖与输出契约 | Claim / 证据与账本边界 |
|---|---|---|---|---|---|
| `ask-hl` | `disable-model-invocation: true`（仅用户 `/` 触发） | `.dsh/skills/ask-hl/SKILL.md`<br>`.dsh/skills/ask-hl/references/routes-and-confusables.md` | 模式 A 路由领航（4 条固定路线）；模式 B 立题破雾（最多 1 轮 `ask_user_question` 锁定 Endpoint / Frontier / Exclusions） | **无专用 `emit_*` 工具**；依赖自由 Markdown 输出 `[route-step: /skill-name \| 标题 \| 预填提示]` 芯片与最多 1 条「易混淆辨析」；用户确认后可在工作区根目录 `GLOSSARY.md` 末尾只追加四段词条 | 属于研究咨询，不产生冻结科学证据；明确禁止调用 `submit_answer` 或写入 `/api/human-records`（`SKILL.md#L48`） |
| `lit-review` | `disable-model-invocation: true` | `.dsh/skills/lit-review/SKILL.md`<br>`references/open-apis-and-audit-schema.md`<br>`scripts/lit_search.py` | 最多 1 轮 `ask_user_question` 确认时间窗、主题/物种、纳入排除口径；支持 `@path` 传入本地 PDF（`--local-pdfs`） | 执行零外部依赖 Python 3 标准库脚本 `scripts/lit_search.py`（5 零密钥开放源：`openalex`/`crossref`/`europe_pmc`/`pubmed`/`arxiv`）；落盘 `research/literature-reviews/<slug>/{review.md,references.bib,citations.json}`；调用宿主工具 `emit_literature_audit`（`workbench/dsh/academic-tools.mjs#L222-L326`）发射 `literature-review/1` | 强制 `provenance.evidence_boundary === "external_not_evidence"`（`academic-tools.mjs#L200-L202`）；四级状态 `verified_fulltext`/`abstract_only`/`retracted`/`unverified`；严禁编造引文、抓取受限库、调用 `submit_answer` 或写 `/api/human-records`（`SKILL.md#L43-L45`） |
| `flint-charts` | **未声明 `disable-model-invocation`**（默认 `modelInvocable: true`，见 `workbench/dsh/skills.mjs#L179-L183`） | `.dsh/skills/flint-charts/SKILL.md`（无 `references/`） | 接收连线数据表或统计建模诉求；强制内联 `data.values`，禁止外网 URL | 依赖两个宿主工具：① `emit_analysis_chart`（`workbench/dsh/analysis-chart-tool.mjs#L22-L139`，`renderer: "flint"` Vega-Lite 描述图与中国地图）；② `run_statistical_chart`（`workbench/dsh/stat-chart-tool.mjs#L40-L115`，调用 `.venv/bin/python -m pipeline.stat_charts` 及可选 `Rscript` 跑 10 类临床/组学统计模型）。输出 `analysis-chart/1` | 探索/统计图表必须携带 `provenance`（`stat_engine`/`script_ref`/`data_sha256`/`dataset_source`/`packages`）；严禁传入 `submit_answer` 或冒充冻结 `EvidenceRecord`（`SKILL.md#L14`） |
| `paper-plot` | `disable-model-invocation: true` | `.dsh/skills/paper-plot/SKILL.md`<br>`references/journal-profiles.md` | 最多 1 轮 `ask_user_question` 确认 6 套 MIT 物理毫米栏宽档位（`nature`/`science`/`cell_plant_cell`/`pnas`/`ieee_cs`/`custom_mm`） | 严格二选一路径调用 `emit_publication_figure`（`workbench/dsh/academic-tools.mjs#L328-L579`）输出 `analysis-chart/1`（`renderer: "publication_asset"`）：路径 A（`data_mode: "verified_data"`）在宿主侧强制 `data_sha256` 零篡改复算（`#L465-L516`）并输出 300+ DPI SVG/PDF；路径 B（`data_mode: "mock_placeholder"`）仅无数据参考图时运行，fail-closed 校验 `script_content` 含 `MOCK_PLACEHOLDER` 且 `dataset_source` 含 `mock\|placeholder`（`#L517-L525`） | 投稿排版产物或样式模板，**非**冻结证据包 `Figure spec`（`figure-spec/1`）；严禁像素反推造假、调用 `submit_answer` 或写 `/api/human-records`（`SKILL.md#L35,L45`） |
| `paper-draft` | `disable-model-invocation: true` | `.dsh/skills/paper-draft/SKILL.md`<br>`references/claim-boundary-and-humanizer.md` | 最多 1 轮 `ask_user_question` 确认章节、期刊风格、语言；硬前置门禁要求 claim 敏感章节必须 `fan-in` 连线已校验 `Evidence record` 或 `research/paper-audits/<slug>.md` | **无专用 `emit_*` 工具**；依赖通用文件写入工具落盘 `docs/drafts/<slug>.md` 与 MIT 六层去 AI 腔版 `docs/drafts/<slug>.humanized.md`（由前端 `collectMarkdownWriteArtifact` 与 `[artifact: <kind> \| <workspace_path>]` 捕获，`workbench/src/lib/academic/contracts.ts#L352-L378`） | 顶部强制声明 `内部草稿 · 非 manuscript_export · 对外使用前须真实博士后/课题负责人（PI）复核` 与非主张边界表；严禁篡改数字/DOI/`verdict`/`claim_level`/`export_tier`、调用 `submit_answer` 或写 `/api/human-records`（`SKILL.md#L30-L32,L44-L45`） |
| `paper-review` | `disable-model-invocation: true` | `.dsh/skills/paper-review/SKILL.md`<br>`references/review-dimensions-and-schema.md` | 定位待审 `draft_path` 与可选 `audit_source_path`（缺路径最多 1 轮 `ask_user_question`）；支持默认 `four_dimension` 或单视角 `sessions.fork` 深审 | 落盘只读审稿备忘录 `docs/drafts/<slug>-review-memo.md`（或 `-review-<scope>.md`）；调用 `emit_paper_review`（`workbench/dsh/academic-tools.mjs#L581-L748`）发射 `paper-review/1`，强制 `read_only === true` 且 `summary.{major,minor,polish}` 与 `items` 精确相等 | 绝对只读，严禁改写原稿、调用 `submit_answer` 或写 `/api/human-records`（`SKILL.md#L36,L48-L49`）；三态人工决策由前端保存在节点 `paperReviewState`，派生修订后由 `compareRevisionInvariance` 校验事实不变性（`workbench/src/lib/dsh-canvas-session.ts#L393`） |

**重要存量发现**：
1. `ask-hl` 的路线 1 与芯片示例引用了 `/external-data-scout`（`.dsh/skills/ask-hl/SKILL.md#L25,L40`、`references/routes-and-confusables.md#L13,L17,L20`），但基础仓 `.dsh/skills/` 中**并不存在**该技能——它是预期由外部领域包通过 `domain-extensions.ts` 的 `slashSkills` 动态注入的技能。
2. `workbench/dsh/skills-catalog.test.mjs#L11,L15,L96` 对 5 个学术技能硬编码了名称校验、`SKILL.md < 5120 bytes`、双语 `description <= 500 chars`、`disable-model-invocation: true` 以及对 `paper-draft`/`paper-review` 的 MIT 自包含无 CC BY-NC ARS 依赖检查（`#L20-L26,L108-L120`）。
3. 宿主工具注册层（`workbench/dsh/index.mjs#L51-L52`、`workbench/dsh/academic-tools.mjs#L1-L7,L750-L789`）将 `emit_literature_audit`、`emit_publication_figure`、`emit_paper_review`、`emit_analysis_chart`、`run_statistical_chart` 直接注册在通用 `dsh` 工具集（`standard` preset 可用），依赖领域 preset 白名单自动隔离。

### 1.2 前端斜杠菜单与 `[route-step: ...]` 耦合机制

#### （1）技能发现与斜杠菜单编排
- **宿主发现路由**：`GET /thoughtdag/api/skills?workspaceId=&sessionId=`（`workbench/dsh/skills.mjs#L136-L215`），按 `session cwd -> workspaceRegistry -> workingDirectory -> process.cwd()` 解析工作目录，剔除 `userInvocable === false`，并经 `inferSkillSource`（`workbench/dsh/host-utils.mjs#L187-L195`）把路径归类为 `project-dsh`、`user-dsh`、`project-agents`、`user-agents`、`unknown`。
- **草稿输入框消费**：`workbench/src/canvas/ResearchCanvasDraftInput.tsx`
  - 优先请求 `/thoughtdag/api/skills`（30s 内存缓存，`#L51-L111`），404/失败时回退 `window.__dshThoughtDagHost.canvasExecution.listSkills`（`#L115-L135`）。
  - 不可用兜底文案硬编码提及 `/ask-hl`（`#L533`：「仍可直接输入 `/ask-hl` 等命令发送」）。
  - 通过 `detectSlashQuery`（`workbench/src/lib/canvas-slash-skills.ts#L55-L68`，正则 `/(?:^|\s)\/([a-z0-9-]*)$/i`）触发菜单；支持裸命令直接回车提交（`shouldSubmitExactSlashOnEnter`，`#L76-L88`，如输入 `/ask-hl` 无空格直接 Enter 提交）。
- **分组与排序耦合**：`workbench/src/lib/canvas-slash-skills.ts`
  - 硬编码基础 6 技能顺序常量 `PROJECT_SKILL_WORKFLOW_ORDER = ['ask-hl', 'lit-review', 'flint-charts', 'paper-plot', 'paper-draft', 'paper-review']`（`#L23-L30`）。
  - 通过 `getDomainSlashSkills()`（`workbench/src/lib/domain-extensions.ts#L261-L274`）支持领域包按 `insertAfter` 动态插入扩展斜杠技能（`#L32-L46`）。
  - 分组规则（`#L106-L182`）：`source === 'project-dsh'`（或路径含 `/.dsh/skills/` 且非用户主目录）归入顶部默认展开的 **`禾络科研技能`** 组；其余归入默认折叠（有搜索词时展开）的 **`更多工作区/全局技能`** 组。

#### （2）`[route-step: ...]` 与「易混淆辨析」解析耦合
- **纯文本正则解析器**：`workbench/src/lib/academic/ask-hl-routes.ts`
  - `ROUTE_STEP_RE = /\[route-step:\s*([^|\]]+?)\s*\|\s*([^|\]]+?)\s*\|\s*([^\]]*)\]/gi`（`#L22`），技能名校验 `VALID_SKILL_RE = /^\/?[a-z0-9]+(?:-[a-z0-9]+)*$/i`（`#L23`），按 `(skill, title, prompt)` 去重。
  - `parseSingleConfusable`（`#L24-L76`）从 Markdown 行中扫描最多 1 条 `> **易混淆辨析**：...` 或行内 `易混淆辨析：...`。
- **全局无差别挂载**：`AskHlGuidanceBar.tsx`（`#L9-L79`）在以下 3 处被**无条件**挂载到任意非 `researchConsultation`、非 `running` 且 `data.response !== ''` 的节点，而不校验该节点是否实际调用了 `/ask-hl`：
  1. `workbench/src/canvas/nodes/ThoughtNodeCard.tsx#L408-L410`（卡片紧凑态 `variant="compact"`）；
  2. `workbench/src/canvas/nodes/ThoughtNodeCard.tsx#L758-L760`（全屏态 `variant="drawer"`）；
  3. `workbench/src/canvas/CanvasRightDrawer.tsx#L454-L456`（右侧抽屉 `variant="drawer"`）。
- **单节点硬编码派生**：点击路线芯片调用 `createRightPrefilledSkillDraft`（`ask-hl-routes.ts#L113-L122`），固定执行：
  1. `openBranchDraft(parentNodeId)`（向右只建 1 张子草稿卡）；
  2. `saveBranchQuestionText(childId, "/<skill> <prompt>")`；
  3. `updateNodeData(childId, { dshPreset: 'standard' }, false)`（**硬编码锁死 `standard` preset**，无法创建多节点草稿 DAG，也无法路由到科学 preset 或携带依赖边）。
- **学术卡片与分叉的独立耦合**：
  - `extractAcademicCardsFromTurn`（`workbench/src/lib/academic/contracts.ts#L387-L445`）明确**不解析自由 Markdown**为审计/审稿卡，仅从工具结果（`emit_literature_audit`/`emit_paper_review`/`emit_publication_figure`）、文件写工具与 `[artifact: ...]` 标记提取；
  - `DraftPerspectiveForkBar.tsx#L19-L96` 检测 `/paper-draft` 或非 `review_memo` 的 `.md`/`.humanized.md` 产物，提供 4 个审稿视角一键 `sessions.fork`（设 `dshPreset: 'standard', forceFork: true`）。

---

## 二、`human-ledger` 与 `hl` 命名碰撞及架构边界审计

### 2.1 `human-ledger-core.mjs` 的真实职责、存储与调用拓扑

`packages/workbench-protocols/src/human-ledger-core.mjs`（727 行）是**领域无关的只追加（append-only）SQLite 人工账本内核**（文件头注释 `#L1-L7`），提供两组 HTTP 处理工厂函数：

| 导出工厂 | 目标 API 路径 | SQLite 结构与完整性机制 | 业务动作与语义 |
|---|---|---|---|
| `createHumanRecordsLedgerHandler`（`#L142-L464`） | `/api/human-records` | 单表 `events(sequence PK, request_id UNIQUE, request_hash, type, object_id, dataset_version, event_json, receipt)`；`PRAGMA user_version=1`，默认 `PRAGMA application_id=1197036114`（`#L14,L103-L115,L145`）；SHA-256 `canonical(event)` 存为 `receipt`（`#L17-L24,L438`），读取时全链重算校验防篡改 | 支持 `record`/`correct`/`withdraw`、乐观并发 `expected_head`、幂等 `request_id` 重放；通过 `recordTypes` 注册可插拔领域类型及生命周期/跨引用校验；强制 `attribution: { operator, verified: false }` |
| `createHumanDecisionsLedgerHandler`（`#L466-L727`） | `/api/human-decisions` | 单表 `events(sequence PK, request_id UNIQUE, request_hash, hypothesis_id, revision, dataset_version, event_json, receipt)`；`PRAGMA user_version=1`（`#L15,L469`）；同样全链 SHA-256 `receipt` 与 `expected_head` 链校验 | 针对 `(hypothesis_id, revision, dataset_version)` 记录人工 `decision`（`selected`/`deferred`/`rejected`、`budget`、`override_reason`）、`correction`、`withdrawal`；内置 `verifySource` 核查上游假设是否 `vanished`（若 `vanished === true && decision === 'selected'` 且无 `override_reason` 返回 `400 OVERRIDE_REQUIRED`，`#L612-L624`） |

#### 全量调用方核查（一手事实）
1. **本仓后端调用方：零运行时挂载**。经全仓 grep 核验，`packages/workbench-protocols/src/human-ledger-core.mjs` 在 `GoooIce/phytory` 基础仓内**仅被单元测试 `packages/workbench-protocols/tests/human-ledger-core.test.mjs`（`#L12-L24`）导入**，`workbench/dsh/` 与 `apps/desktop/` 均未挂载 `/api/human-records` 或 `/api/human-decisions`。这两条路由由外部领域包服务端加载本内核模块并注入具体 `recordTypes` 与 `verifySource` 后挂载。
2. **本仓前端客户端与 UI 面板（均属假设/治理账本域）**：
   - `workbench/src/lib/hypothesis/human-records.ts`（`const path = '/api/human-records'`，`#L79`；浏览器待核对键 `genieyumi.humanRecord.pending.v1:...`，`#L82`），支持 5 种 `HumanRecordType`（`#L35`）：
     - `artifact` → `workbench/src/evidence/hypothesis/ArtifactReferencesPanel.tsx`（标题「外部材料引用」）
     - `identity` → `workbench/src/evidence/hypothesis/IdentityAttestationsPanel.tsx`（标题「工作站身份声明」）
     - `package` → `workbench/src/evidence/hypothesis/HostedPackagePanel.tsx`（配合 `PackageAssemblyView.tsx`、`PackageDraftForm.tsx`，工作站留存组包）
     - `proposal` → `workbench/src/evidence/HostedProposalPanel.tsx`（标题「工作站治理讨论记录」）
     - `claim_context` → `workbench/src/evidence/hypothesis/ClaimContextPanel.tsx`（标题「工作站 claim 上下文声明」）
   - `workbench/src/lib/hypothesis/human-decisions.ts`（`const endpoint = '/api/human-decisions'`，`#L33`；浏览器键 `genieyumi.humanDecision.{pending,rejection,draft}.v1:...`，`#L49-L53`）：
     - 由 `workbench/src/evidence/HypothesisLedgerRoute.tsx#L22` 消费，服务于假设账本的人工裁定与恢复流。
   - 共享样式：`workbench/src/evidence/hypothesis/human-records.css`（`.wb-human-records*`）。

### 2.2 `hl` 命名碰撞全景审计

经全仓检索，`hl` / `HL` 存在**多义碰撞风险**（其中品牌与账本两套语境直接冲突，且另外两处缩写亦落入同一字母组合）：

| 语境 | 全称与真实含义 | 仓内实际出处（文件与符号） | 当前是否已使用 `hl` 缩写 |
|---|---|---|---|
| **语境 1：禾络（品牌/技能体系）** | **禾络（HeLuo）**，`Phytory` 的官方中文品牌名 | `workbench/brand.json#L3-L4`（`"chineseName": "禾络"`, `"displayName": "Phytory 禾络"`）；`packages/workbench-protocols/src/desktop-ipc-contract.mjs#L11`（`DESKTOP_APP_DISPLAY_NAME_ZH = '禾络（Phytory）'`）；`.dsh/skills/ask-hl/SKILL.md#L2,L9`；`workbench/src/lib/canvas-slash-skills.ts#L24,L170`（`'ask-hl'`、`禾络科研技能`）；`workbench/src/lib/academic/ask-hl-routes.ts`（`AskHlRouteStep`/`AskHlConfusableTip`/`AskHlGuidance`/`parseAskHlGuidance`）；`workbench/src/academic/AskHlGuidanceBar.tsx`（`AskHlGuidanceBar`、`data-ask-hl-*`、`.wb-ask-hl-*`）；`workbench/src/canvas/ResearchCanvasDraftInput.tsx#L533`；`workbench/src/canvas/research-canvas-examples.css#L1104-L1176` | **是**（`ask-hl`、`AskHl*`、`wb-ask-hl-*`） |
| **语境 2：人工账本（Human Ledger）** | **Human Ledger**，跨浏览器的只追加 SQLite 人工记录/裁定留痕内核 | `packages/workbench-protocols/src/human-ledger-core.mjs`；`packages/workbench-protocols/tests/human-ledger-core.test.mjs`；`/api/human-records`、`workbench/src/lib/hypothesis/human-records.ts`；`/api/human-decisions`、`workbench/src/lib/hypothesis/human-decisions.ts`；`workbench/src/evidence/hypothesis/human-records.css` | **否**（代码与 API 全程拼写为 `human-ledger` / `human-records` / `human-decisions`，未缩写为 `hl`） |
| **语境 3：假设账本（Hypothesis Ledger）** | **Hypothesis Ledger**，领域假设追踪与验真视图 | `workbench/src/evidence/HypothesisLedgerRoute.tsx`；`workbench/src/lib/hypothesis/ledger.ts` | **否**（拼写为 `hypothesis` / `HypothesisLedger`），但在英文缩写与口头讨论中极易同 `Human Ledger` 一并简称为 `HL` |
| **语境 4：划词高亮（Highlight）** | **Highlight**，PDF 选区高亮 / 节点摘录标记 | `workbench/src/canvas/nodes/ContentNodeCard.tsx#L130-L134`（`const hl = focusRequest.pdfHighlight`）；`workbench/src/lib/corpus.ts#L996-L1012`（示例高亮 ID `'hl-root-1'`、`'hl-root-2'`、`'hl-child-1'`） | **局部使用**（局部变量与示例 fixture ID） |

### 2.3 架构与命名硬边界结论
1. **职责完全正交，绝不可混层**：
   - **禾络技能体系（`.dsh/skills/*` / 未来全量 HL Skills）** 运行在画布 Agent 回合层，产出临时/可迭代的研究规划、文献综述、探索图表、论文草稿与审稿清单；所有交互状态（`literatureAuditState`、`paperReviewState`）均留在画布节点 JSON 或工作区文件，**严禁写入 `/api/human-records` 或 `/api/human-decisions`**（已在 `contracts.ts#L6-L8`、`LiteratureAuditCard.tsx#L12-L13`、`PeerReviewChecklistCard.tsx#L12-L13` 及全部 5 个学术 `SKILL.md` 明文固化）。
   - **`human-ledger-core.mjs`（Human Ledger）** 是领域包承载人类署名声明（`artifact`/`identity`/`package`/`proposal`/`claim_context`）与假设裁定（`human-decisions`）的加密防篡改 SQLite 留痕内核；其 `attribution.verified` 恒为 `false`，本身也不构成科学证据，且不承载画布规划/技能工作流状态。
2. **命名去歧义规范建议**：
   - `human-ledger` / `human-records` / `human-decisions` 与 `hypothesis-ledger` 在代码、协议、文档与 `GLOSSARY.md` 中**严禁缩写为 `hl` / `HL`**，始终保留完整英文词根或明确中文术语（「人工记录账本」「假设账本」）。
   - 若未来收编全量「禾络技能（HL Skills）」，需在 `GLOSSARY.md` 正式登记 `hl` 仅指代品牌「禾络（Phytory）」的用户侧技能命名空间，同时避免在新的内部协议 ID（如 Wayfinder 协议、画布状态 schema）中继续使用无语义的 `hl` 缩写。

---

## 三、存量持久化状态面与兼容/淘汰边界盘点

### 3.1 四层存量持久化结构实测清单

#### 1. 宿主本地准核心状态（`workbench/dsh/workbench-state.mjs` + `packages/workbench-protocols/src/workbench-state-contract.mjs`）
- **路由前缀与目录**：`/thoughtdag/api/workbench/state/*`（注册于 `workbench/dsh/index.mjs#L55`），落盘于 `$PHYTORY_DATA_DIR` 或 `~/.phytory/data/`（`workbench-state.mjs#L183-L187`），`schemaVersion: 1`，原子临时文件 + `fsync` + `rename`，拒绝符号链接并执行 `Host`/`Origin` 围栏（`#L62-L103,L224`）。
- **仅承载 4 类资源**（`workbench-state-contract.mjs#L7-L12`、`workbench-state.mjs#L190-L365`），**不含**画布图拓扑、科学证据或 Wayfinder 状态：

| 资源路由 | 落盘文件 | Schema 结构 | 前端主调用方与本地回退键 |
|---|---|---|---|
| `/session-associations` | `session-associations.json` | `{ schemaVersion: 1, associations: SessionAssociation[], projects: [] }` | `workbench/src/lib/session-associations.ts#L9-L11`（`phytory.session-associations.v1` + 兼容读 `genieyumi.session-associations.v1`） |
| `/workspace-bindings` | `workspace-bindings.json` | `{ schemaVersion: 1, bindings: Record<projectId, workspaceId> }` | `workbench/src/lib/canvas-workspace-selection.ts#L8-L10`（`phytory.canvas-workspace.v1:` + 兼容读 `genieyumi.canvas-workspace.v1:`） |
| `/role-library` | `role-library.json` | `{ schemaVersion: 1, custom: [], hidden: [] }` | `workbench/src/evidence/SettingsRoute.tsx#L30-L32`（`phytory.roleLib` + 兼容读 `thoughtdag.roleLib`） |
| `/staging-materials`（及 `/:id`） | `staging-materials/index.json` + `<id>.{md,png}` | `{ schemaVersion: 1, items: [{ id, kind: 'markdown'\|'png', file, bytes, createdAt, filename?, provenance?, metadata? }] }` | `workbench/src/lib/materials/staging-materials.ts#L6-L90` |

#### 2. 画布项目双后端存储结构（IndexedDB vs `shared-canvases.mjs`）
- **存储键空间**（`workbench/src/lib/model.ts#L20-L23`）：
  - `thoughtdag:projects`：画布目录 `{ projects: [{ id, name?, createdAt, updatedAt, archived }], activeId?, canvasLifecycle?: { version: 1, projects: [{ projectId, projectName, lifecycle: 'active'\|'archived'\|'deleted' }] } }`（`workbench/src/lib/graph-storage.ts#L22-L50,L400-L437`）。
  - `thoughtdag:project:<projectId>`：Zustand 风格信封 `{ version: 1, source: 'project', projectId, updatedAt, state: { nodes: RawNode[], edges: RawEdge[] } }`（`graph-storage.ts#L401-L402`、`model.ts#L616-L659`）。
  - `thoughtdag:workbench:graph`：本地示例/演示暂存图（`model.ts#L1036-L1047`）。
- **双持久化后端**：
  - 默认浏览器 IndexedDB：`createStore('keyval-store', 'keyval')`（`graph-storage.ts#L159`）。
  - 桌面端/共享模式：`workbench/dsh/shared-canvases.mjs`（当 `sharedCanvases`/`desktopPersistence`/`PHYTORY_DESKTOP_HOST=1` 时启用，`#L209`），路由 `GET /api/workbench/canvases` 与 `POST /api/workbench/canvases/commit`（`#L9-L10,L213-L214`），落盘 `$PHYTORY_DATA_DIR/canvases/workbench.json` + 并发锁 `.lock.sqlite`（`#L87-L112,L164-L169`），以 `revision` + `ETag` 与前端 `shared-canvas-merge.ts` 做三路合并。
- **无损回写不变量**：`decodeGraph` 保留 `rawNodes`/`rawEdges`（`model.ts#L648-L658`），`encodeProjectMutation`（`graph-storage.ts#L162-L194`）按字段 diff 增量打补丁，确保前端未拥有/历史节点字段原样保留。

#### 3. 节点级核心持久化协议与字段实盘

| 持久化面 | 节点/边/宿主持久化字段 | 源码权威定义 | 语义与不可变约束 |
|---|---|---|---|
| **冻结 `EvidenceRecord`（科学证据）** | 节点：`data.evidence` / `evidenceRecord` / `record`（`EvidenceRecord`）、`data.validation`（`EvidenceValidation`）、`evidenceSummary`、`canvasAnswer`、`importIdentity`、`importSource`、`importSessionId`、`importTurnIndex`、`importTurn`、`replayOf`、`hypothesisId`、`answeredByNodeId`；边：`isEvidenceLineage` | `workbench/src/lib/evidence/types.ts#L149-L189`<br>`workbench/src/lib/model.ts#L320-L356,L955-L981`<br>`workbench/src/lib/evidence/storage.ts#L98-L180` | **最高冻结级别**：`encodeNode` 禁止覆盖已存在的 `evidenceRecordOf(rawData)`、`canvasAnswer`、`importIdentity`（`model.ts#L955-L976`）；含 `provenance.research`（`investigation.v1`）、`validation.attempts[].diff` 与 `figureSpec`；由 `evidence/storage.ts` 与 `evidence/persisted.ts` 跨画布只读索引。 |
| **`canvas-prediction.v1`（科学预测）** | 请求节点：`data.canvasPublicPredictions: CanvasPredictionReceipt[]`（含 `nodeId`, `attemptId`, `sessionId`, `requestId`, `userMessageId`, `turn`, `turnSeq`, `callId`, `callSeq`, `resultSeq`, `prediction: { prediction_id, text, target_condition, supersedes_call_id? }`, `firstReadSeq`） | `packages/workbench-protocols/src/canvas-prediction.mjs#L27-L75`<br>`canvas-view-control.mjs#L55-L104`<br>`workbench/src/lib/canvas-view-prediction.ts#L26-L108`<br>`model.ts#L538,L946` | 对应 `GLOSSARY.md#L35-L39` 的「科学预测（Scientific Prediction）」：记录读取科学数据前的预注册假说，`first_science_read_seq` 由宿主在工具调用时校验；被 `verification-criterion.ts`、`canvas-view-material.ts`、`ResearchVerificationBranch.tsx` 引用。注意：解码依赖领域 `predictionPolicy`（`canvas-view-prediction.ts#L10-L21`）。 |
| **`research-consultation.v1`（旧研究咨询）** | 请求/草稿节点：`questionDraft.researchGoal.protocol === 'research-consultation.v1'`、`canvasExecution`（含单条 `questionReply`）、`consultationNodeId`（删除防重建账本）；产物子节点：`id = consultation:<sessionId>:<publicationCallId>`、`data.researchConsultation: ConsultationCapture`（含 `receipt.result.{summary, limitations[1..8], nextSteps[0..3]}`）、`consultationRecordInvalid`；边：`id = <id>:request` 且 `data.isConsultationOrigin: true`；宿主盘：`~/.phytory/research-task-admissions/{sessions,tasks}/<sha256>.json` | `packages/workbench-protocols/src/research-consultation*.mjs`<br>`workbench/dsh/research-tasks.mjs#L67-L82,L129-L158,L234-L237`<br>`workbench/src/lib/research-consultation*.ts`<br>`workbench/src/lib/canvas-consultation.ts#L9-L56`<br>`model.ts#L432-L438,L527-L528,L637-L641,L948-L949` | 强约束为 `control` 记录（`model.ts#L434-L438` 强制清空 `record`/`evidence`/`validation`）；但运行时硬锁死单会话单回合（`lastTurn === 0`）、最多 1 次 `ask_user_question`（`research-consultation.mjs#L121-L124`）、`nextSteps` 仅限 0–3 条固定枚举（`consultation`/`local_evidence`/`public_source`），点击仅开人工编辑器。**额外历史耦合**：`reopenFailedDshDraft`（`dsh-canvas-session.ts#L796-L803`）在重开失败的 ADR 0035 根节点草稿时，仍会兜底伪造 `protocol: 'research-consultation.v1'`。 |
| **ADR 0035/0036/0037/0038 与控制捕获字段** | ADR 0035：`dshPreset`/`dshModel`/`dshSessionId`/`dshTurnSeq`/`dshTurnState`/`dshTurnError`；ADR 0036：`analysisCharts`/`chartProjectionTurnSeq`；ADR 0037：`workspacePath*`/`entries`/`reader`/`columnSelections`/`dbSelections`；ADR 0038：`literatureAudits`/`literatureAuditState`/`paperReviews`/`paperReviewState`/`revisionInvarianceCheck`/`forceFork`/`revisionBaseline`/`academicArtifacts`；其他控制捕获：`researchOpportunity`/`researchOpportunityIds`/`canvasResearchView*`/`researchArtifact*` | `workbench/src/lib/model.ts#L92-L174,L477-L555,L867-L954` | 均为画布节点上的增量/扩展载荷，与冻结 `EvidenceRecord` 分离保存，通过 `encodeNode` 显式回写或靠 `rawNodes` 无损保留。 |

#### 4. 浏览器 `localStorage` 历史遗留键（`genieyumi.*` / `thoughtdag.*`）
当前代码仍保留对旧品牌前缀的兼容读写：`genieyumi.session-associations.v1`（`session-associations.ts#L10`）、`genieyumi.canvas-workspace.v1:`（`canvas-workspace-selection.ts#L9`）、`genieyumi.shared-canvas.active`（`shared-canvas-client.ts#L7`）、`thoughtdag.roleLib`（`SettingsRoute.tsx#L31`），以及尚未迁出 `genieyumi.` 前缀的 `human-records`/`human-decisions`/`hostedProposal`/`hostedPackage`/`hypotheses.unit` 草稿与 pending 键（`human-records.ts#L82`、`human-decisions.ts#L50-L53`、`HostedProposalPanel.tsx#L60`、`HostedPackagePanel.tsx#L30`、`HypothesisLedgerRoute.tsx#L88`）。

---

### 3.2 明确边界：必须保留兼容的历史数据面 vs 应淘汰/替换的旧规划逻辑

#### A. 必须保留兼容的冻结证据与历史数据面（不可破坏读写）
1. **冻结 `EvidenceRecord` 与审计溯源链**：`node.data.{evidence, record, validation, canvasAnswer, importIdentity, replayOf, hypothesisId}`、边 `isEvidenceLineage`、`evidence/storage.ts` 跨画布扫描与 `model.ts#L955-L981` 不可变护栏。
2. **科学预测存证（`canvas-prediction.v1`）**：`node.data.canvasPublicPredictions` 与 `publish_canvas_prediction` 协议回执，作为 `GLOSSARY.md` 定义的「科学预测」预注册存证，供领域验真分支（`verification-criterion.ts`）持续核对。
3. **`human-ledger-core.mjs` SQLite 账本协议与客户端**：`PRAGMA user_version=1` / `application_id=1197036114` 表结构、SHA-256 `receipt` 算法、`/api/human-records` 与 `/api/human-decisions` 线协议及浏览器 pending 恢复键（避免已有领域包 SQLite 账本与待核对记录失效）。
4. **画布持久化信封与 `workbench-state.mjs` 四项准核心资源**：`thoughtdag:projects` / `thoughtdag:project:<id>` 结构（IndexedDB 与 `shared-canvases.mjs` 共用）、`decodeGraph`/`encodeProjectMutation` 未知字段无损保留契约，以及 `/thoughtdag/api/workbench/state/{session-associations,workspace-bindings,role-library,staging-materials}`（`schemaVersion: 1`）与既有 `genieyumi.*`/`thoughtdag.*` 迁移读取。
5. **历史 `researchConsultation` / `researchOpportunity` 已落盘节点的只读解码兼容**：保留 `decodeConsultationCapture`、`decodeResearchOpportunity`、`model.ts#L431-L438,L526-L529,L636-L647` 与只读展示，确保老画布中的历史控制记录不丢失、不被误转为 `EvidenceRecord`，也不被 `encodeProjectMutation` 覆盖。
6. **ADR 0036/0037/0038 增量节点数据面**：`analysisCharts`、`literatureAudits`/`literatureAuditState`、`paperReviews`/`paperReviewState`、`academicArtifacts`、`revisionBaseline`/`revisionInvarianceCheck` 与本地材料 `entries`/`reader`/选列状态。

#### B. 应淘汰或替换为新架构的旧规划/路由逻辑
1. **`research-consultation.v1` 主动规划/创建链路**：
   - `CanvasQuestionComposer.tsx` 的咨询创建入口（`#L114,L142,L251,L355`）、`research-consultation.mjs` 的单回合/单次 `ask_user_question`/0–3 固定枚举 `nextSteps` 规划协议、`ResearchConsultationPanel.tsx` 的纯人工编辑器跳转，以及 `dsh-canvas-session.ts#L796-L803` 在 `reopenFailedDshDraft` 中对失败根节点硬塞 `research-consultation.v1` 的遗留逻辑。
   - **替代方向**：由应用内 Wayfinder 多轮 grilling + 结构化草稿 DAG 提案协议取代，旧 `research-consultation.v1` 降级为**仅历史只读兼容**（停止新发起）。
2. **`ask-hl` 自由文本 `[route-step: ...]` 正则路由与 `standard`-only 单节点派生器**：
   - `.dsh/skills/ask-hl/` 中写死的 4 条静态路线（含基础仓缺失的 `/external-data-scout` 引用）、`ask-hl-routes.ts` 对任意节点 Markdown 正文的无差别正则抓取、`AskHlGuidanceBar.tsx` 在卡片/全屏/抽屉三处的硬耦合挂载，以及 `createRightPrefilledSkillDraft` 锁死单子节点与 `dshPreset: 'standard'` 的限制。
   - **替代方向**：改为结构化 Wayfinder 决策/路由与草稿 DAG 物化协议，同时通过统一技能目录元数据管理全量 HL Skills。
3. **前端硬编码 6 技能清单与散落品牌缩写耦合**：
   - `canvas-slash-skills.ts#L23-L30` 的硬编码 `PROJECT_SKILL_WORKFLOW_ORDER`、`ResearchCanvasDraftInput.tsx#L533` 兜底文案中的 `/ask-hl` 硬编码、`skills-catalog.test.mjs#L15` 对 5 技能名列表的静态写死，应演进为声明式技能元数据驱动分组/排序（如分类、顺序权重、依赖工具与证据边界声明）。
4. **规划场景对一次性任务准入与单条 `questionReply` 的耦合**：
   - 继承 `#4` 结论：`workbench/dsh/research-tasks.mjs#L366-L368` 的 `lastTurn === 0` 一次性会话锁与 `CanvasExecution.questionReply` 单条结构无法支撑多轮 grilling；规划态应与一次性领域验真任务解耦（保留 `research-tasks.mjs` 仅服务于受控领域任务或升级为支持多轮会话的 Wayfinder 适配器）。
