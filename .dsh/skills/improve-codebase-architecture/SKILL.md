---
name: improve-codebase-architecture
description: 在 Fresh 只读沙箱中审计代码库与科研分析管线的结构退化，产出零外网离线可交互审计报告并在节点内联讨论、升格规格/切片或记录 ADR (Read-only architecture deepening audit with offline HTML sandbox).
user-invocable: true
disable-model-invocation: true
---

# `/improve-codebase-architecture` — 只读结构深化审计

本技能严格为仅人工触发（`user-only`），只由用户在画布节点主动发起，或从**故障诊断环** Phase 5 的「接缝缺失架构发现」与 `/retro` 复盘界面点击跳转，绝不在后台静默扫描。

## 扫描边界与双轨热点定位

1. **派发 Fresh-Window 只读子代理**：在隔离只读视图里扫描代码库与科研分析管线，严禁改写任何源码、配置或数据文件。
2. **硬排除目录与限幅读取**：强制排除 `.gitignore` 规则命中的路径、`.phytory/runtime/`、依赖目录，以及大体积二进制和原始科研数据目录，防止误读原始数据或撑爆上下文。
3. **Git 与非 Git 自动适配**：在 Git 仓库里结合近期提交变更频率定位热点模块；在无 Git 仓库的科研目录里自动回退，使用近期活跃工作项上下文与受限目录清单定位热点。
4. **双域边界清楚分开**：代码与分析脚本统一使用 `/codebase-design` 的 `module / interface / depth / seam / adapter / leverage / locality` 词表评估；如果用户勾选了「画布碎片化拓扑整理透镜」，则把它作为独立建议区输出，不混用代码模块隐喻，也绝不自动改动画布布局。

## 离线沙箱报告与落盘分级

- 审计报告默认写到 `.phytory/runtime/audits/`（被 `.phytory/.gitignore` 忽略，不弄脏 Git 工作区），界面提供一键「归档到 `.phytory/artifacts/audits/`」。
- 报告严禁引用外网 CDN，由宿主注入本地内置 MIT Mermaid 与基础排版样式，并在无 `allow-same-origin`、CSP 阻断外网请求的 `<iframe sandbox="allow-scripts">` 中呈现，同时保留「系统浏览器打开原文件」兜底。

## 候选项回传、深化讨论与流转

1. 用户在离线报告里点选候选项后，通过白名单消息 `audit:select-candidate` 回传到触发节点。
2. 在触发节点内联启动 `grilling` + `domain-modeling` + `codebase-design` 讨论，按需对比两套接口与验证接缝方案（`design-it-twice`）。
3. 拍板后，支持一键**显式升格**为 `/to-spec` **规格**或单张**执行切片**（保留非阻塞溯源引用边）。
4. 如果用户因外部契约或硬约束拒绝该候选项，先核对 ADR 三条件（存在真实替代方案、具备跨模块长周期约束、值得跨会话留痕），满足时提议调用 `/domain-modeling` 记录新 ADR，避免以后复扫反复重提。
5. 本技能与画布规划态严禁写入 `/api/human-records` 或 `/api/human-decisions`。
