---
name: paper-plot
description: 期刊物理栏宽排版精修与参考图风格复刻：内置6套期刊栏宽档位，有数据主路径强制 data_sha256 零篡改校验并输出 300+ DPI SVG/PDF，无数据仅参考图时只产出 MOCK_PLACEHOLDER 样式模板。Publication-grade figure layout and reference style replication (distinct from /flint-charts exploratory stats).
disable-model-invocation: true
metadata:
  license: MIT
---

# 期刊排版精修与参考图风格复刻（`/paper-plot`）

面向投稿级排版定稿的绘图技能，与 `/flint-charts` 严格分工：
- **探索可视化与统计建模**（描述分布、KM 生存、ROC/PR、校准、DCA、RCS、森林图、列线图、中国地图）→ 使用 `/flint-charts`；
- **期刊物理栏宽精修、排版字号规范与参考图视觉风格复刻** → 使用 `/paper-plot`。

6 套期刊物理栏宽表、色盲友好色板、`data_sha256` 校验片段与占位模板规范下沉在 `references/journal-profiles.md`，执行前按需读取。

## 执行步骤

1. **确认目标期刊档位（最多 1 轮澄清）**
   - 读取 `references/journal-profiles.md` 的 6 套 MIT 期刊物理栏宽档位：`Nature`、`Science`、`Cell / Plant Cell`、`PNAS`、`IEEE/CS 顶会`、`自定义毫米（Custom mm）`。
   - 若用户未指定目标期刊/栏宽（单栏、1.5 栏或双栏），同节点内最多发起 **1 轮**带推荐默认项的 `ask_user_question` 确认目标档位与参考图要求。

2. **判定执行路径（严格二选一）**

   ### 路径 A｜有数据或上游脚本（`data_mode: "verified_data"`）
   - 适用于：画布连线了数据表、选列冻结表或上游 `/flint-charts` 可复现脚本（可同时连线 PDF 框选参考图作为样式参照）。
   - **数据零篡改硬校验（自动化检查）**：
     1. 精修前按 `references/journal-profiles.md` 中的方法对输入数据文件/载荷计算 SHA-256（`source_data_sha256`）；
     2. 仅调整物理画布宽高（mm）、字号（pt）、字体、线宽、图例与色盲友好色板，**绝不修改原始统计数值、p 值或样本量**；
     3. 渲染完成后再次核对输入数据 SHA-256 与精修前一致，并产出 **300+ DPI SVG / PDF** 及可复现 Python/R 脚本作为「交接产物」落盘。
   - 调用 `emit_publication_figure` 发射 `analysis-chart/1`（`renderer: "publication_asset"`），必须携带：`journal_profile`、`data_mode: "verified_data"`、`source_data_sha256`、`provenance.data_sha256`（与前者一致）、`width_mm`、`height_mm`、`dpi >= 300`，以及可选 `reference_excerpt_ref`。

   ### 路径 B｜仅连线参考图摘录且无数据（`data_mode: "mock_placeholder"`）
   - 适用于：画布只连线了 PDF 框选参考图（如 `.phytory/materials/excerpt-*.png`），未提供任何实验数据表或上游统计脚本。
   - **严禁造假红线**：**绝不从参考图柱高、散点或曲线像素反推估算数据，绝不伪造实验结果**。
   - 仅拆解参考图的视觉语法（子图网格、字体字号、边距、坐标轴样式、色板与标注层级），编写可复用的样式模板脚本：
     - 脚本源码中必须显式包含 `MOCK_PLACEHOLDER` 标识与顶部注释，写明替换真实数据时所需的**列名 schema** 与单位；
     - 预览图仅展示样式结构，调用 `emit_publication_figure` 时必须声明 `data_mode: "mock_placeholder"`（触发 `PublicationFigureViewer` 顶部「样式模板预览 · 含占位数据」警示横幅）。

3. **交付与人工审查提示**
   - 汇报所用期刊档位、物理尺寸（mm）、DPI、`data_mode`、`data_sha256` 校验结果与落盘路径芯片，提示研究者在右侧抽屉的 `PublicationFigureViewer` 中做视觉与标注的人工审查。

## 硬性边界

- `paper-plot` 产出的是投稿级图表与样式模板，不是冻结证据库的 `Figure spec`（`figure-spec/1`）；**严禁调用 `submit_answer` 或写入 `/api/human-records`**。
- 严禁复制无开源协议仓库的脚本或论文原图截图；所有脚本与色板均采用仓内 MIT 自研规范。
