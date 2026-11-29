---
name: to-questionnaire
description: 锚定节点发起 1–2 轮访谈并导出异步发现问卷，回收填答后解析事实与留白，仅通过显式升格按钮回填决策票、推进接诊单或写入工作区百科。Draft an async discovery questionnaire for collaborators and parse returned facts/gaps with explicit-promotion-only updates.
disable-model-invocation: true
---

# /to-questionnaire

当推进受限于外部合作者、导师或领域专家的隐性知识时，在当前阻塞中的**决策票**或处于 `needs-info` 的**接诊单**上运行本技能，整理出一份可以直接发出去的**发现问卷**。

## 执行边界

1. **只访谈发问方 1–2 轮**：先把收件人是谁、到底要拍板哪项决策或核实哪条事实问清，再收敛成 3–8 个具体、可以直接作答的问题，不反复追问拖慢节奏。
2. **固定落盘与状态流转**：问卷以纯 Markdown + YAML Frontmatter 写入 `.phytory/artifacts/questionnaires/<slug>.md`，关联触发节点的 `work_item_id`，并在节点上挂出状态芯片（`drafted → sent → returned → processed`），支持一键复制或导出发给对方。
3. **回收解析绝不静默改写工作项**：收到填答后，只负责把内容拆成「已确认事实」和「仍未回答的留白」，严禁静默修改任何**决策票**、**接诊单**、**规格**或**工作区百科**。
4. **仅凭显式升格落盘**：所有写回动作都由用户在问卷卡片上亲自点击**显式升格**按钮触发——回填或结案关联**决策票**、追加 `Triage Notes` 并推进**接诊单**状态，或者按倒序日期格式写入**工作区百科**。
5. **账本硬隔离**：严禁向 `/api/human-records` 或 `/api/human-decisions` 写入任何问卷状态或规划记录。

## 操作步骤

1. **读取触发节点上下文**：确认触发节点的 `workItemId`、标题、当前状态与核心阻塞点。
2. **1–2 轮发问方访谈**：
   - 第 1 轮：确认收件人（角色/姓名）、征询目标（要拍板什么或核实什么）和必须回答的核心问题。
   - 第 2 轮（按需）：补齐背景说明、区分必填与选填项，确保对方不看整个仓库也能直接回答。
3. **落盘并导出**：通过 `POST /thoughtdag/api/phytory/questionnaires` 落盘，提供一键复制 Markdown 或导出文件，发出后标记为 `sent`。
4. **回收填答与解析**：通过 `POST /thoughtdag/api/phytory/questionnaires/:slug/response` 解析出事实清单、留白清单和候选升格动作，状态切到 `returned`，此时保持所有关联工作项原样不动。
5. **等待人工显式升格**：由用户在界面逐项点击「回填/结案决策票」「推进接诊单状态」或「写入工作区百科」，完成后状态转为 `processed`。
