---
name: setup-ts-deep-modules
description: 仅在检测到 TypeScript 工程信号（tsconfig.json 或 package.json）时浮现，经人工确认后配置 dependency-cruiser 模块边界规则并接入刹车 1 只读门禁 (TypeScript deep-module boundary rules with human confirmation).
user-invocable: true
disable-model-invocation: true
---

# `/setup-ts-deep-modules` — TypeScript 深模块边界约束

本技能严格为仅人工触发（`user-only`），且只在工作区检测到 TypeScript 工程信号（存在 `tsconfig.json`、`tsconfig.base.json` 或声明 TypeScript 依赖的 `package.json`）时浮现；纯 Python 或 R 科研工作区默认隐藏，不主动弹出。

## 执行边界与人工确认

1. **先检测信号，不强行套用**：如果当前工作区缺少 TypeScript 工程信号，直接说明原因并停止，不生成无关配置文件。
2. **先预览规则，再由人类确认落盘**：先在界面展示拟写入的 `dependency-cruiser` 边界规则（禁止循环依赖、限制跨模块直连内部实现、强制从公共入口导入）和对应的只读校验脚本预览，必须得到用户明确确认后才原子写盘。
3. **挂入刹车 1，绝不静默改 Git 钩子**：将规则校验脚本落盘在 `.phytory/checks/` 并挂入**刹车 1（确定性门禁）**只读沙箱运行；严禁静默修改 `.git/hooks/` 或全局用户配置。
4. **与科研账本隔离**：本技能严禁写入 `/api/human-records` 或 `/api/human-decisions`。
