---
status: accepted
---

# 禾络技能与人工及假设账本严格隔离并废止 HL 缩写

仓内 `human-ledger-core.mjs` 与假设治理界面共享 `hl` 首字母，历史上品牌路由 `/ask-hl` 与局部高亮变量亦复用 `hl`，导致规划状态与防篡改科研账本在语义与边界上存在碰撞风险。我们决定在领域语言与代码规范中彻底废止 `HL` 缩写（体系正名为**禾络技能（Phytory Skills）**，总路由改名 `/ask-phytory` 且不保留 `/ask-hl` 输入别名），并确立硬架构隔离：**禾络技能**、本地工作项真源与画布规划状态严禁写入 `/api/human-records` 或 `/api/human-decisions`。

## Considered Options

- **复用 `human-decisions` SQLite 账本持久化 Wayfinder 决策**：看似省去本地工作项存储层，但会混淆科学假设裁定/人工署名存证与高频演化的工程规划状态，且不可逆污染只追加账本的防篡改收据链。
- **保留 `/ask-hl` 作为旧输入别名并局部沿用 HL 简称**：会延续 `hl` 与 `human-ledger`、`hypothesis-ledger`、`highlight` 的歧义，增加新成员与 Agent 的误路由风险。

## Consequences

- `human-ledger-core.mjs` 的 SQLite 表结构、`receipt` 防篡改算法及 `/api/human-records`、`/api/human-decisions` 线协议继续保持只读/回写兼容，仅专责领域包署名声明与假设裁定留痕。
- 核心软件工程技能斜杠命令保持原名（如 `/tdd`、`/code-review`、`/pr`、`/diagnosing-bugs`），仅更名含 `hl` 或绑定上游仓库的两个入口（`/ask-phytory`、`/init-workspace`）。*(2026-11 修订：通用架构审计技能 `/improve-codebase-architecture`、`/codebase-design` 及 `/setup-ts-deep-modules` 已从科研画布底座移除，不再纳入保留命令清单。)*
