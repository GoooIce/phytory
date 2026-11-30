---
name: flint-charts
description: 探索性可视化与统计建模图表（与 /paper-plot 期刊排版精修分工）：通过 emit_analysis_chart 生成 Flint Vega-Lite 描述图与地图，通过 run_statistical_chart 跑 Python/R 临床/组学统计图（KM、ROC/PR、校准、DCA、RCS、森林图、列线图）。Exploratory scientific and clinical statistical charts (`analysis-chart/1`); never replaces frozen `EvidenceRecord`.
---

# Flint Scientific Charts (`analysis-chart/1`)

Use this skill whenever the user asks for descriptive plots, correlation heatmaps, China choropleth maps, or clinical statistical modeling charts (Kaplan-Meier survival, ROC/PR, calibration, DCA/CIC, RCS, Bland-Altman, Meta-analysis forest plots, Logistic/Cox nomograms).

## Core Rules (ADR 0036)

1. **Compact Flint specs over raw ECharts/Vega-Lite JSON**: emit compact `ChartAssemblyInput` objects via `emit_analysis_chart`. Never hand-author verbose raw Vega-Lite/ECharts JSON.
2. **Never do statistical fitting in frontend JS**: for survival, ROC/PR, calibration, DCA/CIC, RCS, Bland-Altman, Meta-analysis, and Nomograms, call `run_statistical_chart` (backed by `.venv/bin/python -m pipeline.stat_charts`). `engine="auto"` always uses Python. Explicit `engine="r"` supports only `meta_forest` with local `Rscript` on PATH and its R packages; all other families reject it.
3. **Preserve provenance & evidence boundary**: every `analysis-chart/1` payload carries `provenance` (`stat_engine`, `script_ref`, `data_sha256`, `dataset_source`, `packages`). Never pass `analysis-chart/1` outputs into `submit_answer` or present them as frozen-dataset `EvidenceRecord` findings.
4. **Offline / LAN safety**: always pass inline `data.values`; never use external `http(s)://` URLs for data or map boundaries. For China provincial maps, set `chart_spec.chartProperties.region = 'china'` so the workbench injects the bundled compliant China boundary GeoJSON with approval attribution.

## Supported Flint `chartType` Values (Vega-Lite Subpath)

- Distribution & comparison: `Histogram`, `Density Plot`, `Ridgeline Plot`, `ECDF Plot`, `Boxplot`, `Violin Plot`, `Strip Plot`, `Bar Chart`, `Grouped Bar Chart`, `Stacked Bar Chart`, `Waterfall Chart`, `Rose Chart`, `Lollipop Chart`, `Ranged Dot Plot`.
- Relationship & curves: `Scatter Plot`, `Regression`, `Line Chart`, `Area Chart`, `Range Area Chart`, `Connected Scatter Plot`, `Slope Chart`.
- Matrix, multivariate & geo: `Heatmap`, `Calendar Heatmap`, `Radar Chart`, `Choropleth`, `Map`.
