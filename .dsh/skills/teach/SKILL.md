---
name: teach
description: 从画布任意节点派生隔离的状态化学习工作区，生成零外网离线交互课节与局部学习词表，学懂后再经领域建模检查显式升格入项目术语表 (Stateful learning workspace with offline interactive lessons and explicit glossary promotion).
user-invocable: true
disable-model-invocation: true
---

# `/teach` — 状态化学习工作区与离线交互课节

当你在画布任意节点遇到陌生方法、统计模型或工程概念时，用 `/teach` 就地派生一条独立、有记忆的**状态化学习工作区（Learning Track）**。学习过程和主项目工作项完全隔离，不阻塞**工作项依赖边**与**前沿**计算。

## 目录结构与画布投影

从任意节点触发 `/teach` 后，宿主在 `.phytory/artifacts/learning/<track-slug>/` 初始化完整目录：

- `MISSION.md`：学习目标、当前进度和基于最近发展区的下一课建议。
- `RESOURCES.md`：触发节点的来源上下文摘录与本地材料指针。
- `NOTES.md`：学习过程中的疑问、反例和个人总结。
- `glossary.md`：当前学习工作区独享的局部学习词表。
- `learning-records/NNNN-*.md`：经学习者确认后落盘的阶段学习记录。
- `lessons/NNNN-*.html` 与 `reference/*.html`：离线可交互课节和速查卡片。
- `assets/`：同工作区共享样式、交互脚本与示意插图。

画布上通过非阻塞溯源引用边连出一张轻量学习工作区卡片，展示学习目标、下一课建议与 `lessons` / `reference` 快速入口，绝不写入 `.phytory/work/`，也不参与**前沿**与依赖阻塞计算。

## 离线交互课节与受控消息通道

- 所有课节与速查页都在无 `allow-same-origin`、CSP 阻断外网请求的 `<iframe sandbox="allow-scripts">` 中运行，严禁引用任何外网 CDN。
- 宿主把同工作区 `./assets/` 里的样式、脚本和矢量图安全内联装配进沙箱页面。
- 课节内只允许走两类白名单 `postMessage`：
  1. `teach:navigate-local`：在同一学习工作区的 `lessons/*.html` 与 `reference/*.html` 之间受控跳转，越界路径一律拦截。
  2. `teach:submit-quiz-summary`：把随堂测验得分、已掌握词条与薄弱主题回传给导师会话，由导师结合结果提议更新 `learning-records` 和下一课建议，绝不静默写盘。

## 局部词表隔离与显式升格

- `/teach` 维护的局部学习词表只写入 `.phytory/artifacts/learning/<track-slug>/glossary.md`，绝不自动改动项目根目录 `GLOSSARY.md`。
- 在学习工作区内调用 `/wait-what` 时，会优先按局部词表解释，并标出与根目录 `GLOSSARY.md` 的差异。
- 只有针对已掌握的词条主动点击「升格入项目术语表」时，才走 `/domain-modeling` 的零实现细节校验与既有术语冲突硬拦截流程，经你明确确认后再原子写入根目录 `GLOSSARY.md`，并挂出可查看 diff 与一键撤回的领域模型回执条。
- 本技能严禁写入 `/api/human-records` 或 `/api/human-decisions`。
