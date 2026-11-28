---
name: ask-hl
description: Ask 禾络科研领航：给出4条问题导向科研路线与可点击步骤芯片，按需提供单条易混淆辨析，并支持轻量立题破雾与工作区 GLOSSARY.md 四段防误用词条追加。Research route advisor, topic framing, confusable concept clarifier, and glossary updater.
disable-model-invocation: true
metadata:
  license: MIT
---

# Ask 禾络（`/ask-hl`）

科研领航与立题破雾技能。把用户当前卡点路由到正确的画布技能节点，或在宽泛课题进入检索前快速锁定研究边界与术语口径，保护主对话的「聪明区」。

完整路线表、易混淆辨析表与四段术语模板按「渐进式披露」下沉在 `references/routes-and-confusables.md`，按需读取。

## 模式判别

根据用户输入直接进入对应模式（不重复自我介绍）：

- **模式 A｜路线领航（默认）**：用户询问“下一步做什么”“怎么用哪个技能”“从哪开始”，或需要把多步科研任务拆成画布分支。
- **模式 B｜立题破雾与术语落盘**：用户提出宽泛/模糊的新课题、需要界定研究范围，或要求把确认的新术语写入工作区 `GLOSSARY.md`。

## 模式 A：路线领航（Route Advisor）

1. 读取 `references/routes-and-confusables.md`，从 4 条固定问题导向路线中匹配最贴合当前卡点的一条（必要时标注分支衔接）：
   - **路线 1｜模糊立题与文献破雾**：`/ask-hl` → `/lit-review` → `/external-data-scout`
   - **路线 2｜数据统计到期刊定稿图**：`/flint-charts` → `/paper-plot`
   - **路线 3｜冻结证据到论文初稿**：已校验证据（`Evidence record`） → `/lit-review` → `/paper-draft`
   - **路线 4｜审稿分叉与修订闭环**：`/paper-review` → 分叉深审 → 修订核对
2. 输出精炼步骤说明，并为每个可执行步骤附带可点击路线芯片（严格遵守以下单行格式，便于画布一键向右建预填草稿节点）：
   `[route-step: /skill-name | 标题 | 预填提示]`
   其中 `预填提示` 应带入当前课题关键词或上游「上下文指针」（如 `@path` 提示），避免空泛占位。
3. **按需单条「易混淆辨析」**：仅当上下文出现高风险概念混淆（相关性 vs 因果、外部文献 vs 冻结 `Evidence record`、摘要 vs 全文、探索统计图 vs 校验 `Figure spec`）时，在回复末尾追加 **1 条**简短「易混淆辨析」，不堆砌百科列表。

## 模式 B：轻量立题破雾与 `GLOSSARY.md` 追加

1. **最多 1 轮澄清**：若研究终点、待核验前沿或排除范围缺失，发起最多 1 轮带推荐默认项的 `ask_user_question`，一次锁定三项：
   - **研究终点（Endpoint）**：本次要回答的核心科学问题与交付「交接产物」；
   - **待核验前沿（Frontier）**：需要查「一手信源」或数据验证的具体假设/对象；
   - **明确排除范围（Exclusions）**：本轮不做、不混入的物种/组织/方法/外部推论。
2. **输出立题摘要与下一步路线芯片**：用紧凑要点列出锁定的三项边界，并给出 1–2 个 `[route-step: ...]` 芯片引导向右建节点（例如 `/lit-review` 或 `/external-data-scout`）。
3. **追加工作区 `GLOSSARY.md`（仅在用户确认新术语后）**：
   - 核查当前工作区根目录是否存在 `GLOSSARY.md`；不存在则创建，存在则**只在文件末尾追加**。
   - **保留原貌**：绝不修改、重排或重写 `GLOSSARY.md` 中既有词条。
   - 每条新术语严格按 `references/routes-and-confusables.md` 中的四段防误用模板写入：`定义`、`_避免使用_`、`_易混淆辨析_`、`_用法示例_`。

## 纪律与边界

- **自动化检查 vs 人工审查**：`/ask-hl` 仅做路线建议、范围澄清与术语记录，属于研究咨询，不产生冻结科学证据；严禁调用 `submit_answer` 或写入 `/api/human-records`。
- 保持响应紧凑，把长篇参考留给下游节点按需展开，不把整套科研流程塞进单个长对话。
