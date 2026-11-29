---
name: implement
description: 在顶层 Fresh 会话中端到端推进单张执行切片，支持当前分支或可选单票独立分支、无 Git 沙箱隔离与刹车 1 确定性门禁 (Implement a single execution slice end-to-end).
disable-model-invocation: true
user-invocable: true
---

# `/implement` — 单票端到端实现

在顶层 Fresh 会话中推进单张**执行切片（Execution Slice）**，按**验证接缝（Verification Seam）**完成实现与**刹车 1（确定性门禁）**校验，然后交由后续复核与人类签收。

## 启动前检查

1. 确认目标切片处于 `open` 且没有未结案的前置阻塞依赖（`blocked_by` 均已结案）。
2. 先通读所属**规格（Spec）**的 `## Verification Seam` 与当前切片正文，明确本票外部可观测验收口径。
3. 检查切片绑定的技能调用权：
   - 属于 `composable` 的技能（如 `/tdd`、`/flint-charts`）可以直接在执行过程中调用。
   - 属于 `user-only` 的科研专项技能（`/lit-review`、`/paper-plot`、`/paper-draft`、`/paper-review`）严禁静默自动执行，必须停在可点击启动态，等待用户亲自点击触发。

## 双轨隔离模式

执行引擎会按当前工作区自动选择隔离方式：

- **Git 仓库**：单票 `/implement` 默认作用于当前分支，也可以按需勾选单票独立分支（`phytory/slice-<id>`）在隔离 `git worktree` 中完成开发与提交。被 `.gitignore` 忽略或大体积原始数据目录一律只读直接引用，不拷贝。
- **无 Git 科研工作区（或手动切到非 Git 沙箱模式）**：为本次执行分配 `.phytory/runtime/runs/<runId>/slices/<sliceId>/` 作为独立沙箱 `cwd`；读取父工作区零拷贝放行，写入严格限制在 `cwd` 内。产出经目标路径碰撞检查通过后，留存合入前备份快照并以 `fsync + rename` 原子合入主工作区。在 Windows 平台上，因为 `dsh-sandbox-local` ACL 隔离属于 `partial` 级别，界面会明确标注这一平台边界。

## 刹车 1 确定性门禁与 2 轮熔断

合入前必须通过**刹车 1**，不得静默跳过失败或超时：

- **代码与管线切片**：执行 `/tdd` 约定的**验证接缝**测试以及类型、静态检查。
- **科研分析与绘图切片**：执行确定性校验（输入数据 `data_sha256` 未篡改、声明产物存在且非空、零 `MOCK_PLACEHOLDER` 残留、启用时通过**科学预测**预注册校验），不替代也不改写冻结 `EvidenceRecord`。
- **只读插件门禁**：自动串联工作区 `.phytory/checks/` 与领域包声明的只读 `brake1Validators`，严禁静默修改 `.git/hooks/` 或用户全局配置。
- **硬熔断上限**：刹车 1 失败或超时最多允许自动返修 `2` 轮；第 `2` 轮仍未通过时立刻熔断，切片停在「待人工介入」态并展示脱敏后的失败日志。

## 边界约束

- **禾络技能**与切片执行状态严格隔离于**人工署名账本**和**假设裁定账本**，严禁向两类只追加账本写入规划或执行状态。
