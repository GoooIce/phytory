---
name: forma
description: 无头参数化 3D 建模与工程图技能：通过底座受管工具 run_forma 执行 Forma-Pipe 脚本，产出可预览的 .glb/.stl/.obj 网格、PNG 多视角渲染与 SVG 工程三视图，并支持本地网格核验。Headless parametric 3D CAD modeling, multi-view rendering, SVG blueprints, and mesh inspection via run_forma.
user-invocable: true
---

# Forma 无头 3D 参数化建模（`run_forma`）

在用户需要构建实验装置、仪器夹具、机械零件、装配原型、多视角渲染预览、工程三视图或核查本地 3D 网格尺寸与拓扑时使用本技能。

## 一、核心工具与标准工作流

始终通过底座内置工具 `run_forma` 调用 Forma 命令行引擎，避免在通用 Shell 中手拼跨平台引号或多行 heredoc。

推荐按以下闭环执行：

1. **查语法（`subcommand: "spec"`）**：不确定原语、变形器、曲线、UV、网格重划或多部件场景写法时，先查规范（可传 `dialect: "pipe"` 与 `topic: "deform" | "curves" | "uv" | "remesh" | "scene"`）。
2. **静态校验（`subcommand: "lint"`）**：在导出前用 `code`（stdin）或工作区相对路径 `file` 快速检查语法、单位（`unit: "mm"`）与严格模式（`strict: true`）。
3. **建模与一站式导出（`subcommand: "eval"`）**：一次调用即可完成求解并同时导出网格（`out`）、多视角预览（`render` + `view` + `size`）和工程蓝图（`draw`）；需要多部件装配时设 `scene: true`，需要几何检查意见时设 `critique: true`。
4. **独立出图（`subcommand: "render"` / `subcommand: "draw"`）**：对既有 `code` 或工作区 `file` 单独生成 PNG（`view`: `quad | iso | front | back | right | left | top`）或 SVG 工程三视图（可传 `unit`、`strict` 与 `dialect`）。
5. **网格体检（`subcommand: "inspect"`）**：对工作区已有 `.glb` / `.obj` / `.stl` 网格检查包围盒尺寸、面片数与水密性（可设 `unit` 与 `yup`）。

## 二、`Forma-Pipe` 编写要点

- **显式单位与参数化**：在文件顶部集中声明尺寸变量（如壁厚、孔径、公差），配合 `unit: "mm"` 或 `unit: "cm"` 保持物理量纲一致。
- **管道式组合**：先构建基础体素（如 `box`、`cylinder`、`sphere`、`cone`），再用管道依次串联平移、旋转、倒角/圆角与布尔运算（并集、差集、交集）。
- **模块化复用**：重复结构（螺栓孔、散热槽、法兰特征）抽成参数化 `def` 定义，多部件装配置于 `scene: true` 并为各零件保持清晰命名。
- **视觉自检**：凡涉及复杂布尔挖孔或装配间隙的任务，优先同步导出 `quad` 或 `iso` 视图的 PNG（如 `size: 512`），并用图片检查工具核对关键结构无穿模或悬空。

## 三、工作区路径隔离与画布预览复用

- **已绑定本地工作区**：所有输出路径（`out` / `render` / `draw`）与输入文件（`file`）必须使用工作区相对路径（推荐写入 `models/` 子目录，如 `models/fixture.glb`、`models/fixture_quad.png`、`models/fixture_blueprint.svg`）。严禁使用 `..` 路径穿越、符号链接或工作区外绝对路径。
- **未绑定本地工作区**：`run_forma` 会自动强制 `--no-fs` 并拦截一切落盘导出与本地文件读取；此时仅执行 `spec`、`lint` 与纯内存 `eval`，如需保存 `.glb` / `.png` / `.svg` 文件，先提示用户绑定本地工作区。
- **直接复用既有预览**：导出到工作区的 `.glb` / `.stl` / `.obj` 直接由 Phytory 底座内置的 `Model3dPreviewView` 与资料阅读器呈现，`.png` / `.svg` 直接复用图片与矢量预览；成功落盘的产物会自动进入确定性实读回执与下游输出引用。

## 四、科研证据与账本边界

- 3D 参数化模型、渲染图与工程蓝图属于工作区设计与装置原型产物，与正式科研存证账本严格隔离。
- 严禁将纯几何仿真、尺寸估计或渲染示意图冒充为实测实验数据或正式统计证据记录。
