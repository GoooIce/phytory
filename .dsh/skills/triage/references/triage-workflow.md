# `/triage` 五步工作流与落盘细则

本文档补充 `SKILL.md` 的详细查重范围、排除记忆格式、结构化 `Triage Notes` 模板以及四类出池流转约定。

## 1. 入池方式与真源约束

- **真源路径**：所有接诊单按顺序号落盘在 `.phytory/work/triage/01-<slug>.md`，标题修改不重命名文件，Frontmatter 保持不可变短 `id`。
- **三种入池途径**：
  1. 在画布工具栏或接诊单轻量区域框直接手动新建；
  2. 从任意思维节点或回收的发现问卷执行非破坏性显式升格（连出非阻塞溯源引用边）；
  3. 在会话中运行 `/triage` 交互立案。
- **五态隔离**：接诊单的 `state` 只允许取 `needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。

## 2. 第一步：四源查重清单

运行 `phytory_triage_analyze` 时会同时检索四类来源：

1. **现存代码与分析产物**：只读扫描工作区源码、分析脚本和 `.phytory/artifacts/` 成品，确认需求是否已有实现或数据脚本覆盖。
2. **活跃工作项**：检索 `.phytory/work/` 下所有进行中或已结案的接诊单、探索地图、决策票、规格、执行切片和故障诊断环。
3. **排除记忆**：检索 `.phytory/out-of-scope/*.md`，比对被拒概念标题、理由和 `## Prior requests`。
4. **`out_of_scope` 决策票**：检索探索地图中已裁定为 `state: out_of_scope` 的决策票以及地图的超出范围列表。

## 3. 第二步：双栖三分类与分诊推荐

| 分类 | 适用对象 | 典型去向 |
| --- | --- | --- |
| `bug` | 代码报错、分析管线失败、回归异常、数值漂移 | `ready-for-agent` → `/diagnosing-bugs` 或 `/implement`；缺复现条件时 `needs-info` |
| `enhancement` | 工程功能增强、界面交互改进、结构重构 | 单点清晰 → `/implement`；范围较大 → `/wayfinder` 或 `/grill-with-docs`；超边界 → `wontfix` 并写入排除记忆 |
| `research-lead` | 审稿意见、合作者请求、新假说、实验对照方向 | 缺口径 → `needs-info` + 发现问卷；清晰研究立题 → `/grill-with-docs` 或 `/wayfinder`；超边界 → `wontfix` 并写入排除记忆 |

## 4. 排除记忆与「已实现」关闭的硬区分

- **写入或追加排除记忆**：仅当 `enhancement` 或 `research-lead` 因超出范围（`wontfixReason: "out-of-scope"`）被拒绝关闭为 `wontfix` 时，按被拒概念写入或追加 `.phytory/out-of-scope/<concept-slug>.md`，保留原有 `## Rationale` 与全部 `## Prior requests` 条目。
- **绝不写入排除记忆**：当关闭原因为「已实现或已有覆盖」（`wontfixReason: "already-implemented"`）时，禁止创建或修改 `.phytory/out-of-scope/` 下的任何文件，只在接诊单的 `## 结案说明` 里写明现存实现路径。

## 5. `needs-info` 的 `Triage Notes` 与发现问卷

条目落为 `needs-info` 时，在正文维护结构化 `## Triage Notes`：

```markdown
## Triage Notes

### 已确认事实
- 已核实的上下文、文件位置或复现现象

### 待补充问题
- 需要用户或外部合作者回答的具体问题
```

确认问题清单后，可通过接诊单卡片起草 `/to-questionnaire` 提示词，在用户指定位置写出 Markdown 征询单。用户提供回收 Markdown 后整理事实与缺口，再经人工显式升格进入接诊单或决策票。

## 6. 四条出池路径

1. **直达 `/implement`**：范围单一、结论清楚的 `ready-for-agent` 或 `ready-for-human` 接诊单直接开始执行，不额外创建空壳规格。
2. **一键转为故障诊断环（`/diagnosing-bugs`）**：在 `.phytory/work/diagnostics/` 创建初始状态为 `open`（`red_repro_recorded: false`）的故障诊断环，关闭原接诊单并连出非阻塞溯源引用边。
3. **显式升格为探索地图（`/wayfinder`）**：在 `.phytory/work/efforts/<slug>/map.md` 创建探索地图并带入初始迷雾条目，关闭原接诊单并连出非阻塞溯源引用边。
4. **显式升格进入 `/grill-with-docs`**：关闭原接诊单，在画布派生预填好的 `/grill-with-docs` 会话节点并连出非阻塞溯源引用边。
