---
name: implement-spec
description: 沿已冻结规格的可执行前沿逐张推进执行切片，遇阻暂停，全部合入后统一复核签收 (Sequential spec execution).
disable-model-invocation: true
user-invocable: true
---

# `/implement-spec` — 整框规格顺序推进

针对已经 `locked` 且完成 `/to-tickets` 拆解的**规格（Spec）**，沿实时派生的**前沿（Frontier）**一次推进一张**执行切片（Execution Slice）**。所有切片使用顶层 Fresh 会话。

## 推进流程

1. 读取规格与切片的 Markdown 真源，确认规格已锁定、切片非空且依赖无环。
2. 重新计算前沿，取第一张可运行切片，按下述双轨策略准备独立执行目录。绑定 `user-only` 技能的切片先停在 `awaiting_user_skill`，等待用户亲自点击启动；可组合调用 `/tdd`、`/flint-charts` 等技能。
3. 在顶层 Fresh 会话中完成切片，等待真实会话结束，将可执行的验证接缝检查交给**刹车 1**运行。会话服务缺失、调用失败或验证未完成都应报失败，不能声称通过。
4. 刹车 1 通过后合入，再重新读取 Markdown 真源计算下一轮前沿。发生冲突、失败、人工技能门禁或人工检查点时立即停止，后续切片保持未启动。已完成切片的状态保留。
5. 全部切片合入后，以整份规格为目标触发**刹车 2**双轴复核，再进入**刹车 3**人类签收。

## 双轨自适应隔离

- **Git 仓库（`git-worktree`）**：创建或复用集成分支 `phytory/spec-<slug>`，每张切片从最新集成分支创建 `.phytory/runtime/runs/<runId>/worktrees/<sliceId>` 独立 `git worktree`。通过刹车 1 后，由 Fresh `merger` 在临时工作树合入集成分支。用户基础分支保持不变；忽略的原始数据只读引用，零拷贝。
- **无 Git 科研工作区（`non-git-sandbox`）**：适用于不宜 `git init` 的数据目录，也支持手动切换。每张切片使用 `.phytory/runtime/runs/<runId>/slices/<sliceId>/` 独立沙箱 `cwd`，父工作区仅作只读参考，写入限于沙箱。后续切片可依赖并改写前序已合入的文件；合入前检查目标文件是否被外部修改，保存回滚快照，再以 `fsync + rename` 原子写入。
- **Windows 边界**：`dsh-sandbox-local` ACL 隔离为 `partial`，执行面板必须显式提示。

## 遇阻与恢复

- 刹车 1 包括验证接缝、`.phytory/checks/` 与领域包的只读 `brake1Validators`。失败或超时受默认 `2` 轮自动返修熔断约束，超限停在「待人工介入」态；刹车 2 自动修复也保留两轮上限。
- Git 合并冲突或非 Git 目标文件外部改动，均暂停当前切片并停止推进后续切片。`/resolve-conflict` 提供顶层会话消解、外部编辑后重验、清理重跑；`/resume` 恢复暂停切片；`/cleanup` 清理执行目录。非 Git 合入保留回滚入口。
- 未预期阻断交给当前节点的顶层交互会话处理；`user-only` 技能只在用户明确点击后运行。
- 需要分别推进互不依赖的切片时，使用多次 `/implement`。

## 边界约束

Markdown 是工作项真源。规划与执行状态严格隔离于**人工署名账本**和**假设裁定账本**；技能不经手凭据。确定性门禁只在刹车 1 只读沙箱或受管 sidecar 中运行，严禁改写 `.git/hooks/` 和用户全局配置。

刹车 3 签收不自动改写用户基础 Git 分支；保留集成分支及交付证据摘要，由用户显式选择后续合入。
