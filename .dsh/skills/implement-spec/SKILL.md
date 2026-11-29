---
name: implement-spec
description: 针对已冻结规格按可执行前沿并发推进多张执行切片，支持 Git worktree 集成分支与无 Git 沙箱双轨隔离、AFK 子代理排队、user-only 人工门禁、刹车 1 两轮熔断与单切片冲突局部隔离 (Frontier-driven dual-track spec execution).
disable-model-invocation: true
user-invocable: true
---

# `/implement-spec` — 整框规格双轨并发推进

针对已经 `locked` 且完成 `/to-tickets` 拆解的**规格（Spec）**，沿实时派生的**前沿（Frontier）**安全并发推进多张**执行切片（Execution Slice）**。

## 双轨自适应隔离

1. **Git 仓库模式（`git-worktree`）**：
   - 自动创建或复用单条集成分支 `phytory/spec-<slug>`，默认不改写用户当前基础分支。
   - 前沿中每张并发切片各自在 `.phytory/runtime/runs/<runId>/worktrees/<sliceId>` 的独立 `git worktree` 中以 Fresh 环境运行；被 `.gitignore` 忽略或大体积原始科研数据目录只读直接引用，绝不拷贝。
   - 切片通过**刹车 1** 后，由独立的 Fresh `merger` 在临时合并工作树里合入 `phytory/spec-<slug>`。
2. **无 Git 科研工作区模式（`non-git-sandbox`）**：
   - 面向含数十 GB 原始数据、不宜执行 `git init` 的目录自动启用，也支持手动切换。
   - 每张并发切片分配 `.phytory/runtime/runs/<runId>/slices/<sliceId>/` 作为独立沙箱 `cwd`：父工作区零拷贝只读放行，写入严格限制在 `cwd` 内。
   - 合入主工作区前强制执行目标路径碰撞检查，通过后留存合入前回滚备份快照，再以 `fsync + rename` 原子写入。
   - 在 Windows 平台上，`dsh-sandbox-local` ACL 隔离属于 `partial` 级别，执行面板会显式提示该平台边界。

## 顶层会话与 AFK 子代理分流

- **顶层 Fresh 会话**：未预锁**验证接缝**、需要**运行时宿主审批**或含人工步骤的切片走顶层 Fresh 会话。
- **AFK 并发子代理排队**：条件齐全的 AFK 切片经宿主排队器派发 Fresh 子代理，默认前台并发上限为 `3`（低于 `dsh` 硬上限 `8`），超额切片按队列顺序等待。
- **遇阻原地接管**：AFK 子代理遇到未预期阻断时，系统立即释放该子代理与并发槽位，在原切片节点原地切回可交互的顶层 Fresh 会话交给人类接管。
- **可选共享探索笔记**：需要共享代码库或数据结构背景时，可先派一个探索子代理把笔记写到 `.phytory/runtime/runs/spec-<slug>/exploration.md`，供全部并发切片只读复用，并在结案清理阶段移除。

## 技能调用权红线、刹车 1 与单切片冲突隔离

1. **`user-only` 科研技能硬暂停**：切片可由执行代理直接调用 `composable` 技能（如 `/flint-charts`、`/tdd`）；若切片绑定了 `user-only` 科研专项技能（`/lit-review`、`/paper-plot`、`/paper-draft`、`/paper-review`），执行到该切片时必然停在可点击启动态，绝不静默自动运行。
2. **刹车 1 与 2 轮熔断**：每张切片合入前必须通过工程或科研**刹车 1（确定性门禁）**及 `.phytory/checks/`、领域包只读 `brake1Validators`；失败或超时最多自动返修 `2` 轮，超限立即熔断并停在「待人工介入」态。
3. **冲突局部暂停**：Git `merger` 合并冲突或无 Git 目标路径碰撞只暂停涉冲突的这一张切片，并列出冲突文件清单（支持顶层会话消解、外部编辑器手动解决后重验或清理重跑），其余无阻塞依赖的并发前沿继续推进。

## 边界约束

- 严禁静默修改 `.git/hooks/` 或用户全局配置；严禁向**人工署名账本**和**假设裁定账本**写入规划或执行状态。
