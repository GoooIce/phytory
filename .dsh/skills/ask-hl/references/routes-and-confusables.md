# `/ask-hl` 科研路线表、易混淆辨析与 `GLOSSARY.md` 四段模板

本文件为 `/ask-hl` 的「渐进式披露」参考，仅在需要精确路由、辨析易混淆概念或向工作区 `GLOSSARY.md` 追加术语时读取。

---

## 一、四条固定问题导向科研路线

所有可执行步骤均可通过 `[route-step: /skill-name | 标题 | 预填提示]` 渲染为画布右侧一键新建草稿节点的动作芯片。

### 路线 1｜模糊立题与文献破雾
- **适用卡点**：研究题目宽泛、边界不清，或需要结合开放文献与外部补充数据确认可行性。
- **链路**：`/ask-hl` → `/lit-review` → `/external-data-scout`
- **分工**：
  - `/ask-hl`：锁定研究终点、待核验前沿、排除范围，并沉淀新术语至 `GLOSSARY.md`。
  - `/lit-review`：用纯开放零密钥 API 与本地拖入 PDF 做系统文献检索、PRISMA 统计与撤稿核验，输出 `external / not_evidence` 综述与 `LiteratureAuditCard`。
  - `/external-data-scout`：当冻结库缺少目标特征/代谢物/基因时，按六项匹配规则检索公开数据集（保留 accession、license 与非证据声明）。
- **芯片示例**：
  - `[route-step: /lit-review | 开展开放文献检索与引文审计 | 围绕<课题关键词>检索近5年开放文献，输出 PRISMA 漏斗与撤稿核验表]`
  - `[route-step: /external-data-scout | 检索外部公开补充数据 | 核查冻结库缺失特征<特征名>在公开数据库中的可用 accession 与许可]`

### 路线 2｜数据统计到期刊定稿图
- **适用卡点**：已有数据表或分析结果，需要先跑统计模型/探索分布，再按目标期刊物理栏宽精修成投稿级矢量图。
- **链路**：`/flint-charts` → `/paper-plot`
- **分工**：
  - `/flint-charts`：探索性可视化与统计建模（Flint Vega-Lite 描述图、中国地图，以及 Python/R 临床统计图 KM / ROC-PR / 校准 / DCA / RCS / 森林图 / 列线图）。
  - `/paper-plot`：6 套期刊物理栏宽排版精修（Nature / Science / Cell & Plant Cell / PNAS / IEEE-CS / 自定义 mm）、参考图视觉语法复刻与 `data_sha256` 零篡改校验，输出 300+ DPI SVG/PDF。
- **芯片示例**：
  - `[route-step: /flint-charts | 生成探索图或统计模型图 | 基于连线数据表绘制<图表类型/统计模型>，保留脚本与 data_sha256 溯源]`
  - `[route-step: /paper-plot | 按期刊栏宽精修投稿级矢量图 | 按 <Nature/Cell/Science 单栏或双栏> 规范精修上游图表并校验 data_sha256 零篡改]`

### 路线 3｜冻结证据到论文初稿
- **适用卡点**：已通过领域包或冻结数据集拿到校验结果或论文审计文档，希望汇总文献背景与图表起草内部稿件。
- **链路**：已校验证据（`Evidence record`） → `/lit-review` → `/paper-draft`
- **分工**：
  - **领域证据检索（在已启用领域包的证据预设下运行）**：查询冻结数据集并生成校验后的 `Evidence record` 与 `Figure spec`（唯一科学证据真源）。
  - `/lit-review`：补充外部背景文献，并经 `LiteratureAuditCard` 剔除撤稿/未核验条目。
  - `/paper-draft`（Phase 2）：通过画布多源 `fan-in` 连线汇聚权威证据卡/论文审计文档、文献与图表起草内部草稿，执行去 AI 腔复核并明示非 `manuscript_export`。
- **芯片示例**：
  - `[route-step: /lit-review | 补齐背景文献并核验撤稿 | 针对<核心基因/表型>检索近5年一手文献，标记撤稿与仅摘要条目]`
  - `[route-step: /paper-draft | 汇聚证据卡与图表起草内部稿 | 基于已连线的校验证据卡、筛选文献与定稿图起草<章节>，严守 claim 边界]`

### 路线 4｜审稿分叉与修订闭环
- **适用卡点**：已有内部论文草稿，需要四维只读审稿、按视角分叉深审，并在修订后校验数字/DOI/`verdict` 不变性。
- **链路**：`/paper-review` → 分叉深审（`sessions.fork`） → 修订核对
- **分工**：
  - `/paper-review`（Phase 2）：单卡只读四维审稿（证据与主张边界 / 方法与统计可复现 / 叙事结构与逻辑 / 学术表达与去 AI 腔），产出 `PeerReviewChecklistCard`，绝不改动原稿。
  - 分叉深审：在抽屉一键按单视角拉出 `sessions.fork` 并行深审分支，避免上下文互污。
  - 修订核对：在清单逐条做出 `采纳 / 部分采纳+批注 / 驳回+理由` 三态决策后向右派生修订节点，自动核查数字、DOI 与 `verdict`/`claim_level` 不变性。
- **芯片示例**：
  - `[route-step: /paper-review | 发起四维只读审稿 | 对连线草稿执行只读四维审稿并定位到段落与行号，不修改原文件]`

---

## 二、高风险概念「易混淆辨析」表（按需单条触发）

仅在检测到用户或上下文出现对应混淆时输出**单条**辨析：

| 混淆对 | 核心区别 | 画布操作红线 |
|---|---|---|
| **相关性 vs 因果（Correlation vs Causation）** | 统计相关、偏相关或组学共表达仅说明变量在样本中共变，不证明调控方向或因果机制。 | 未经干预实验或明确因果设计，不得在结论或草稿中升级为“驱动/导致/调控”。 |
| **外部文献 vs 冻结 `Evidence record`** | `/lit-review` 与 `/external-data-scout` 产出均为 `external / not_evidence` 上下文；只有 Relation Agent 校验通过的冻结库查询才是 `Evidence record`。 | 外部文献绝不写入冻结证据库、不触发 `submit_answer`、不提升既有审计的 `verdict` 或 `claim_level`。 |
| **摘要 vs 全文（Abstract vs Full text）** | 仅检索到摘要（`abstract_only`）无法核实样本量、统计检验细节、阴性对照与补充表；全文（`verified_fulltext`）才是一手核查依据。 | `abstract_only` 条目仅限主题背景综述，不得引用具体实验数值或方法参数。 |
| **探索统计图 vs 校验 `Figure spec`** | `/flint-charts` 与 `/paper-plot` 输出的 `analysis-chart/1` 是通用探索/排版产物；`Figure spec`（`figure-spec/1`）是随冻结证据答案包校验绑定的确定性声明。 | 不得把探索图或占位样式模板冒充为冻结证据答案包的 `Figure spec`。 |

---

## 三、`GLOSSARY.md` 四段防误用追加模板

仅在用户明确确认新术语后，追加到当前工作区根目录 `GLOSSARY.md` 末尾（若文件不存在，先以 `# Glossary` 为标题新建；**绝不改动已有词条**）：

```markdown
**<中文术语> / <English Term>**:
<一句话精确定义：说明它是什么、适用边界与生命周期位置。>
_避免使用_: <容易误导或含义过宽的禁用词/近义词列表>
_易混淆辨析_: <与最相邻概念的关键区分点，防止混用>
_用法示例_: <一句正确用法示例（可附一句误用对照）>
```
