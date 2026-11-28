# `/paper-plot` 期刊物理栏宽档位、零篡改校验与占位模板规范（MIT）

本文件为 `/paper-plot` 的「渐进式披露」参考，仅在确定目标期刊物理尺寸、色盲友好配色、`data_sha256` 核验或生成 `MOCK_PLACEHOLDER` 模板脚本时读取。

---

## 一、六套 MIT 期刊物理栏宽档位

绘图画布一律使用**物理毫米（mm）**换算英寸（`inches = mm / 25.4`）直接建图，不在导出后缩放拉伸，以保证最终印刷字号（pt）与线宽（pt）准确。

| 档位 ID | 适用期刊/会议 | 单栏宽 (mm) | 1.5 栏宽 (mm) | 双栏宽 (mm) | 最大高度 (mm) | 推荐字体与字号 | 最低 DPI |
|---|---|---:|---:|---:|---:|---|---:|
| `nature` | Nature / Nature Plants / Nature Genetics | 89 | 120–136 | 183 | 247 | Arial / Helvetica；正文/刻度 5–7 pt，面板标签 **8 pt 粗体小写**（`a`, `b`） | 300（线图 600） |
| `science` | Science / Science Advances | 55 | 120 | 174 | 233 | Helvetica / Arial；标签 6–8 pt，面板标签 **9 pt 粗体大写**（`A`, `B`） | 300（线图 600） |
| `cell_plant_cell` | Cell / Molecular Plant / The Plant Cell | 85 | 114 | 174 | 230 | Arial / Helvetica；坐标标签 6–8 pt，面板标签 **10 pt 粗体大写**（`A`, `B`） | 300（线图 600） |
| `pnas` | PNAS | 87 | 114 | 178 | 225 | Arial / Helvetica；坐标标签 6–8 pt，面板标签 **9 pt 粗体大写**（`A`, `B`） | 300（线图 600） |
| `ieee_cs` | IEEE Trans / NeurIPS / ICML / CVPR | 88.9 | — | 181.6 | 235 | Times / Helvetica（匹配正文）；标签 7–9 pt，清晰矢量嵌入字体 | 300（优先 PDF/SVG） |
| `custom_mm` | 自定义毫米档位 | 按用户指定 | 按用户指定 | 按用户指定 | 按用户指定 | 默认 Helvetica/Arial 7 pt，面板标签 9 pt 粗体 | ≥ 300 |

### 通用印刷排版基线
- **线宽**：坐标轴 `0.5–0.75 pt`，数据主线 `1.0–1.5 pt`，误差棒 `0.5–0.75 pt`；关闭顶部与右侧多余边框（`spines['top'/'right'].set_visible(False)`）。
- **字体嵌入**：Matplotlib 设置 `pdf.fonttype = 42`、`ps.fonttype = 42`、`svg.fonttype = 'none'`，避免审稿/印刷端文字转曲后不可检索。
- **色盲友好色板（Okabe-Ito，MIT 可自由复用）**：
  `#0072B2`（蓝）、`#E69F00`（橙）、`#009E73`（蓝绿）、`#D55E00`（朱红）、`#CC79A7`（紫红）、`#56B4E9`（天蓝）、`#F0E442`（黄）、`#333333`（深灰）。

---

## 二、`verified_data` 主路径：`data_sha256` 零篡改校验

在读取原始数据表或统计结果文件后、绘图脚本运行前后均须计算一致的 SHA-256，并在调用 `emit_publication_figure` 时同时填入 `source_data_sha256` 与 `provenance.data_sha256`：

```python
import hashlib
from pathlib import Path

def sha256_file(path: str | Path) -> str:
    h = hashlib.sha256()
    with Path(path).open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()

before_hash = sha256_file(DATA_PATH)
# ... 仅执行只读加载与期刊样式渲染，不改写原始统计数值 ...
after_hash = sha256_file(DATA_PATH)
assert before_hash == after_hash, f"Input data mutated: {before_hash} != {after_hash}"
```

- 若输入来自内联 JSON/CSV 表格快照，对规范化 UTF-8 字节串计算 `hashlib.sha256(payload_bytes).hexdigest()`。
- 若校验不一致，`emit_publication_figure` 将 fail-closed 拦截发射；此时必须停止并排查脚本是否改动了数据。

---

## 三、`mock_placeholder` 参考图样式模板规范

当画布仅连线 PDF 框选参考图（`reference_excerpt_ref`）而没有任何真实数据表或上游统计脚本时：

1. **严禁像素反推**：不读取或估算参考图坐标点、柱高、显著性星号数值来拼造假数据。
2. **脚本硬标识**：输出的 Python/R 样式模板脚本必须包含字面量 `MOCK_PLACEHOLDER` 与数据 schema 注释，例如：

```python
# MOCK_PLACEHOLDER — 样式模板脚本，仅用于复刻参考图版式与视觉语法，不含任何实验数据。
# 替换真实数据时请提供包含以下列的 CSV/TSV 文件：
#   REQUIRED_COLUMNS = ["group", "condition", "value", "ci_low", "ci_high"]
DATA_MODE = "MOCK_PLACEHOLDER"
```

3. **发射契约**：调用 `emit_publication_figure` 时必须传 `data_mode: "mock_placeholder"`、`reference_excerpt_ref: "<@path>"`，以便 `PublicationFigureViewer` 顶部强制显示「样式模板预览 · 含占位数据」警示横幅。
