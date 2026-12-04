# 植物多组学科研工作流与专业技能能力版图调研（含领域参考坐标系对照）

- **关联探索地图**：[GoooIce/phytory#146](https://github.com/GoooIce/phytory/issues/146)（植物多组学领域包 v1 架构与本地内核端到端原型规格）
- **关联决策票**：[GoooIce/phytory#149](https://github.com/GoooIce/phytory/issues/149)（本调研票） → 下游拷问票 [GoooIce/phytory#152](https://github.com/GoooIce/phytory/issues/152)（植物多组学 v1 **科研专项技能**目录与单机/外部管线执行边界）
- **调研范围与合规声明**：本报告仅依据一手源码、架构决策记录（ADR）、官方文档与高层次学科目录索引完成；对外部目录参考（`/Users/goooice/code/codar/plugins/*/market-package.json`）仅统计插件分类与组件标题覆盖度，未阅读、引用或移植任何第三方实现代码与技能提示词正文。全文严格遵循根目录 `GLOSSARY.md` 规范术语。

---

## 核心结论摘要

1. **植物多组学端到端科研工作流可清晰划分为 8 大任务簇（T1–T8）**：从原始测序/跨版本参考基因组预处理（T1）、群体遗传/GWAS/QTL 与田间表型混合模型（T2）、转录组表达与共表达调控网络（T3）、代谢组/离子组与次生代谢通路（T4）、表观组/蛋白组（T5），汇聚到最具植物科研区分度的**基因/位点中心多组学证据三角验证（T6）**与**跨物种直系同源/植物功能注释体系（T7）**，最终收敛于试验设计与论文图表交付（T8）。
2. **领域参考坐标系暴露四类结构性缺口，直接决定 Phytory 应避免的弯路**：统计 `/Users/goooice/code/codar/plugins/` 下 14 个生物/农业/通用方法分类的 `market-package.json` 索引可见：（a）`codar-agriculture-food` 的 20 项技能中有 15 项（75%）是通用文献/写作/PPT/图表流程的学科套壳，几乎缺乏植物分子多组学能力；（b）通用生物组学包与 26 个科研数据服务连接器高度偏向人类与临床医学（WES、PRS、药物靶点、临床试验、ChEMBL，零植物数据库），缺失多倍体 GWAS、RIL/NAM/MAGIC 连锁定位、田间 BLUE/BLUP、CG/CHG/CHH 非对称甲基化、MapMan/PlantTFDB/PlantCyc 与跨版本基因 ID 迁移；（c）9 个核心生物/农业包合计 228 项技能中有 83 项（36.4%）为单个 `nf-core` 重算力管线的逐一拆包，且包含上游已弃用或尚未发布的管线；（d）偏重无监督矩阵分解（MOFA/DIABLO），缺乏本地**领域数据包**驱动的秒级基因/位点证据闭环。
3. **与 Phytory MIT 底座的互补边界清晰，严禁重复造轮子**：底座已通过 `packages/workbench-protocols/src/phytory-skills-catalog.mjs` 提供 24 项**方法论编排技能**和 5 项通用**科研专项技能**（`/lit-review`、`/flint-charts`、`/paper-plot`、`/paper-draft`、`/paper-review`）。植物多组学**领域包**不应复制文献检索、通用绘图、论文起草、审稿或流程规划技能，而应聚焦四类专有增量：（i）本地**领域数据包**秒级只读查询与**工作区报表台**联动；（ii）基于底座内置 Python 3.13 + DuckDB/Parquet 的下游统计与整合闭环；（iii）刹车 1 声明式生物学校验钩子（`workflowHooks.brake1Validators`）；（iv）重算力外部管线的参数化脚本与回流验收编排。
4. **桌面单机执行与外部集群存在明确工程红线**：依据 `apps/desktop/src/python-runtime.mjs`、`requirements.txt` 及 `packaging/python-runtime/requirements-*.lock`，Phytory 桌面端运行于隔离只读 CPython 3.13（`-I -B`），**BLAS 线程硬上限为 2**，底座已锁定 `duckdb==2.0.1`、`numpy==2.5.5`、`pandas==3.1.1`、`scipy==1.18.1`、`scikit-learn==1.9.1`、`fastapi==0.165.0` 等 37 个包，**不含** `statsmodels`、`pydeseq2`、`gseapy`、`anndata`、R 或 C/C++ 比对器。据此应划定 **Tier A（底座内置依赖纯本机闭环）**、**Tier B（可选本机增强 + 脚本降级）** 与 **Tier C（仅产出外部 HPC/Nextflow/Snakemake/SLURM 可复现配置与回流校验包）** 三层边界。
5. **建议 #152 以「6 项核心基线 + 3 项可选扩展」收口 v1 首批科研专项技能**：确保与底座 29 项保留斜杠命令零冲突、明确区分 `composable`（3 项只读查询/原子分析/质控原语）与 `user-only`（6 项多步分析/外部管线/报告交付技能），完整覆盖从**数据集绑定**查询到集群回流的核心闭环。

---

## 一、调研依据与一手信息源清单

本调研核查的每一项事实均溯源至以下一手文件或官方文档：

| 来源类别 | 一手路径 / 官方入口 | 核查内容 |
| --- | --- | --- |
| Phytory 技能目录与调用权契约 | `packages/workbench-protocols/src/phytory-skills-catalog.mjs`、`workbench/dsh/skills.mjs` | 24 项**方法论编排技能**、5 项基础**科研专项技能**、保留符号保护、`user-only` vs `composable` 硬红线 |
| Phytory 基础科研专项技能实现 | `.dsh/skills/{lit-review,flint-charts,paper-plot,paper-draft,paper-review}/SKILL.md`、`pipeline/stat_charts.py` | 开放文献检索 API、Flint Vega-Lite 与 10 类统计图、6 套期刊栏宽（含 `Cell / Plant Cell`）与 `data_sha256` 校验、权威证据源门禁与只读四维审稿 |
| Phytory 领域包与报表台契约 | `docs/adr/0002-phytory-skills-ledger-isolation.md`、`0004-dual-track-execution-isolation-and-guardrails.md`、`0006-writing-gate-isolation-and-unattended-automation-boundaries.md`、`0008-minimal-local-domain-pack-kernel.md`、`0009-canvas-node-ergonomics-and-composed-views.md`、`0016-dual-mode-workbench-and-workspace-report-stage.md`、`apps/desktop/src/domain-packs/manifest-validator.mjs`、`packages/workbench-protocols/src/workflow-hooks-contract.mjs`、`packages/workbench-protocols/src/workspace-report-stage-contract.mjs`、`fixtures/smoke-fixture-pack/manifest.json` | `.phytorypack` 最小本地内核、`dataRequirements`、`workflowHooks`、`reportPresets[]`、命名空间**舞台动作**与两本账本严格隔离红线 |
| Phytory 桌面端受管 Python 运行时 | `requirements.txt`、`packaging/python-runtime/requirements-darwin-arm64.lock`、`packaging/python-runtime/requirements-win32-x64.lock`、`apps/desktop/src/python-runtime.mjs` | CPython 3.13 隔离启动参数、BLAS 2 线程上限、37 个已锁定二进制 wheel 清单 |
| 领域参考分类索引（仅目录清单） | `/Users/goooice/code/codar/plugins/*/market-package.json`（14 个生物/农业/通用方法分类） | 仅使用 `jq` 统计组件类别、数量与 `nfcore-*` 占比；未读取任何技能实现或提示词正文 |
| 生物信息学主流工作流官方文档 | [nf-core pipelines](https://nf-co.re/pipelines)（`rnaseq`、`sarek`、`pangenome`、`genomeannotation`、`rnavar`、`radseq`、`methylseq`、`atacseq`、`differentialabundance`、`metaboigniter`、`quantms`、`reportho`、`gwas` 状态）、[genepi/nf-gwas](https://github.com/genepi/nf-gwas)、[GAPIT](https://github.com/jiabowang/GAPIT)、[rMVP](https://github.com/hewm2008/rMVP)、[TASSEL](https://www.maizegenetics.net/tassel)、[OrthoFinder](https://github.com/davidemms/OrthoFinder)、[PyDESeq2](https://pydeseq2.readthedocs.io/)、[WGCNA](https://horvath.genetics.ucla.edu/html/CoexpressionNetwork/Rpackages/WGCNA/)、[GSEApy](https://gseapy.readthedocs.io/)、GWASpoly / R/qtl2 / SpATS / rrBLUP / MapMan & Mercator4 / PlantTFDB / PlantCyc 公开规范 | 植物多组学标准算法分工、工具维护状态与 Python 3.13 / NumPy 2.x 生态兼容性 |

---

## 二、植物多组学端到端科研工作流版图（8 大任务簇）

与人类生物医学（单一二倍体参考基因组、临床队列、疾病诊断与药靶）相比，植物多组学科研具有显著不同的科学结构：**跨物种与多倍体普遍存在、基因组转座子（TE）比例高且参考版本迭代频繁（如玉米 B73 v3/v4/v5）、田间多环境互作（G×E）强、次生代谢物与激素调控极为丰富、且高价值产出聚焦于“农艺/抗逆性状 → 候选基因挖掘 → 育种标记或基因编辑靶点”**。

按科研项目生命周期与数据形态演进，植物多组学端到端工作流可清晰划分为 **8 大任务簇**：

| 任务簇 | 核心科研问题 | 典型输入数据 | 核心交付产物 | 植物学特有难点（区别于人类生信） | 代表性标准工具 / 管线 |
| --- | --- | --- | --- | --- | --- |
| **T1｜参考基因组、跨版本 ID 与原始测序上游预处理** | 从下机原始数据获得可信比对、表达定量或变异集合，并统一参考坐标体系 | 原始 FASTQ/uBAM、参考基因组 FASTA/GFF3、样本元数据表 | MultiQC 报告、gene×sample 定量矩阵、过滤后 VCF/GVCF、泛基因组图或跨版本 ID 映射表 | 高重复 TE 占比与大基因组（玉米 ~2.3 Gb、小麦 ~16 Gb）；异源/同源多倍体亚基因组错配；叶绿体/线粒体读段污染；多版参考注释间基因 ID 转换 | `nf-core/rnaseq`（STAR/HISAT2/Salmon）、`nf-core/sarek`、`nf-core/radseq`、`nf-core/rnavar`、`nf-core/pangenome`、`nf-core/genomeannotation` |
| **T2｜群体遗传、GWAS/QTL 定位与田间表型混合模型** | 校正田间空间与环境噪声，定位控制产量/品质/抗逆性状的显著遗传位点并预测育种值 | 多地点/多年份田间表型表、群体基因型（VCF/PLINK/HapMap）、系谱/亲缘矩阵 | BLUE/BLUP 校正表型、广义遗传力 $H^2$、GWAS 汇总统计（SNP/P/Effect）、曼哈顿/QQ 图、QTL 置信区间、GEBV 预测精度、选择清除区域 | 多环境 G×E 空间异质性；同时存在自然群体（GWAS）与双亲/多亲本群体（F2/RIL/NAM/MAGIC 连锁定位）；多倍体等位基因剂量；驯化瓶颈导致的强群体结构与长 LD 衰减 | SpATS / `lme4`（BLUE/BLUP）、GAPIT（FarmCPU/BLINK）、rMVP、TASSEL、GWASpoly、R/qtl2、rrBLUP / BGLR、`genepi/nf-gwas` |
| **T3｜转录组表达谱、胁迫动态与共表达/调控网络** | 识别组织特异性、发育时期或干旱/盐碱/病害胁迫下的差异基因、共表达模块与核心转录因子 | 基因 counts / TPM / FPKM 矩阵、样本分组/时间序列设计、转录因子列表 | DEG 清单与火山图/热图、WGCNA 共表达模块-性状相关矩阵、枢纽基因与 TF-靶基因调控子网 | 植物昼夜节律与取样光周期强混杂；胁迫响应多为时间序列动态轨迹；多倍体存在亚基因组表达偏向（HEB）；大量植物特有 TF 家族（WRKY、NAC、MYB、AP2/ERF 等） | DESeq2 / PyDESeq2 / limma、WGCNA、`nf-core/differentialabundance`、PlantTFDB / PlantRegMap |
| **T4｜代谢组、离子组与专门代谢通路分析** | 量化胁迫或发育中的次生代谢物、植物激素与矿质元素变化，解析代谢调控位点 | 原始质谱 mzML 或已寻峰定量矩阵（LC-MS/GC-MS/ICP-MS）、代谢物注释表、样本 QC 序列 | 归一化与批次校正后代谢矩阵、差异代谢物（VIP/FC/FDR）、mGWAS/mQTL 位点、通路映射图 | 植物次生代谢物结构多样性极大（苯丙素、黄酮、萜类、生物碱、苯并噁嗪类等）且数据库注释覆盖率偏低；植物激素（ABA/JA/SA/GA/IAA）痕量靶向定量；矿质营养离子组（ICP-MS）高频使用 | `nf-core/metaboigniter`、GNPS / SIRIUS、MetaboAnalyst、PlantCyc / KEGG / MapMan |
| **T5｜表观基因组与蛋白质组/修饰组** | 解析非编码调控区、DNA 甲基化动态及蛋白/磷酸化层面的翻译后调控 | WGBS/EM-seq、ATAC-seq/DAP-seq/ChIP-seq、DDA/DIA/TMT 质谱原始数据或定量表 | DMR 区域列表、开放染色质峰（ACR）与基序富集、差异蛋白/磷酸化位点与激酶-底物线索 | 植物 DNA 甲基化同时存在于 `CG`、`CHG`、`CHH` 三类序列上下文并涉及 RdDM 通路（极少使用人类甲基化芯片）；植物顺式调控鉴定广泛采用 DAP-seq 与 ATAC-seq | `nf-core/methylseq`、`nf-core/atacseq`、`nf-core/chipseq`、`nf-core/quantms` |
| **T6｜基因/位点中心的多组学证据三角验证与候选基因优先排序** | 将数十至数百个 GWAS 峰/QTL 区间或差异模块收敛为 Top 5–20 个高置信度因果候选基因 | GWAS/QTL 汇总区间 + 本地多物种**领域数据包**（基因注释、eQTL/mQTL、表达图谱、共表达、同源功能）或用户多组学矩阵 | 带分项证据得分与溯源锚点的候选基因排序表、基因-代谢物/表型相关性网络、区间多轨道联合视图 | **植物多组学最核心、最高频的日常决策环节**：单个显著 SNP 附近常覆盖数个至数十个基因，必须结合局部 LD 衰减窗口、cis-eQTL/TWAS、组织/胁迫表达特异性、mQTL 与共表达枢纽度做综合裁定 | 本地 DuckDB/Parquet 聚合引擎、DIABLO / MOFA / 偏相关网络、多证据加权评分模型 |
| **T7｜跨物种直系同源、共线性与植物功能注释体系** | 把拟南芥、水稻等模式植物已验证的基因功能迁移至目标作物，并完成通路富集解释 | 目标基因集（或蛋白 FASTA）、跨物种直系同源群/共线性块、GO/KEGG/MapMan/PlantCyc 注释库 | 直系同源映射表（含一对多/多倍体拷贝展开）、ORA/GSEA 富集表与通路气泡图 | 非模式作物大量基因缺乏直接实验注释，严重依赖跨物种直系同源映射与植物专属功能分类（MapMan/Mercator4 Bins、PlantCyc、PlantTFDB），通用人类基因集库（如 MSigDB Hallmark）不可直接套用 | OrthoFinder、`nf-core/reportho`、MCScanX / JCVI、MapMan / Mercator4、GSEApy / GOATOOLS |
| **T8｜试验与育种设计、科研合规存证与论文图表交付** | 设计具备统计功效的胁迫/田间取样方案，将核验通过的证据转化为投稿级图表、手稿与可复现包 | 研究问题、预实验方差、已核验分析产物与**实读回执** | 试验采样与区组设计书、期刊物理栏宽矢量图、证据绑定论文草稿、审稿备忘录、可复现脚本包 | 需兼顾农业期刊排版规格（如 *Plant Cell*、*Molecular Plant*、*Plant Physiology*）及严格区分实验实测证据、预测功能注释与外部文献结论 | Phytory MIT 底座（`/flint-charts`、`/paper-plot`、`/lit-review`、`/paper-draft`、`/paper-review`）+ 领域包生物学校验钩子 |

---

## 三、领域参考坐标系对照：通用生物/农业技能目录的结构诊断

为避免在 Phytory 植物多组学**领域包**中陷入“大而全菜单膨胀”或“人类医学范式错配”，本节仅对照 `/Users/goooice/code/codar/plugins/*/market-package.json` 的高层次分类清单（共核查 9 个核心生物/农业包、3 个邻近组学包与 2 个通用科研/方法包），统计其组件分布与覆盖偏差。

### 3.1 参考目录分类覆盖度量化统计

> 以下数字直接由 `jq` 对 `/Users/goooice/code/codar/plugins/*/market-package.json` 统计得出（核查时间基线：当前本机快照）。

| 分类包 ID | 分类名称 | 总组件 | 技能数 | MCP 数 | `nfcore-*` 技能数 | `nfcore-*` 占比 | 学科重心与植物多组学适配度观察 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| `codar-agriculture-food` | Agriculture & Food Science | 20 | 20 | 0 | 0 | 0.0% | 15/20（75%）为通用写作/综述/PPT/图表/流水线套壳（`agri-*`/`food-*`）；仅 5 项涉农方法（田间混合模型、作物模型、遥感、土壤、食物系统），**无植物分子多组学** |
| `codar-genomics` | 01 基因组学 | 57 | 57 | 0 | 27 | 47.4% | 高度偏重上游重算力测序/组装/变异检测；偏人类临床术语（胚系 CNV、LOH、WES、线粒体异质性）；含已弃用 `nf-core/genomeannotator` |
| `codar-population-genetics` | 02 群体遗传学 | 32 | 32 | 0 | 10 | 31.3% | 偏人类统计遗传（PRS、药物靶点因果排序、两样本孟德尔随机化、PheWAS、跨祖源荟萃）；含尚处开发中的 `nf-core/gwas`；缺多倍体 GWAS 与双亲/多亲本 QTL |
| `codar-epigenomics` | 03 表观基因组学 | 28 | 28 | 0 | 13 | 46.4% | 覆盖 ATAC/ChIP/Hi-C/WGBS，但含人类甲基化芯片预处理（`methylarray`），缺乏植物 `CG`/`CHG`/`CHH` 与 DAP-seq 视角 |
| `codar-transcriptomics` | 04 转录组学 | 31 | 31 | 0 | 19 | 61.3% | 逾六成为 `nf-core` 上游测序管线包装；下游差异表达与 TF 活性推断具备植物迁移价值，但需适配植物 TF 库与多倍体表达偏向 |
| `codar-proteomics` | 07 蛋白质组学 | 17 | 17 | 0 | 7 | 41.2% | 覆盖 DDA/DIA/TMT 定量与 PTM，偏质谱重算力处理（`nf-core/quantms` 等） |
| `codar-metabolomics` | 08 代谢组学 | 18 | 18 | 0 | 2 | 11.1% | 涵盖非靶向/靶向、QC 归一化、ICP-MS 离子组与通路富集；偏重人类暴露组与标志物，缺植物次生代谢物与 mGWAS/mQTL 范式 |
| `codar-multi-omics-integration` | 10 多组学整合 | 10 | 10 | 0 | 3 | 30.0% | 聚焦矩阵级统计整合（MOFA、DIABLO、SNF、对齐标准化）；缺少面向基因/QTL 区间的多组学本地知识库检索与候选基因打分闭环 |
| `codar-network-systems-biology` | 11 网络与系统生物学 | 15 | 15 | 0 | 2 | 13.3% | 包含 WGCNA、GSEA、通路富集、GRN 与网络可视化（本地闭环潜力高），但混入网络药理学与人类疾病模块发现 |
| **核心 9 包合计** | — | **228** | **228** | **0** | **83** | **36.4%** | **超三分之一为重算力 `nf-core` 逐条拆包，且缺乏植物分子多组学一体化主线** |
| `codar-single-cell-virtual-cell` | 05 单细胞与虚拟细胞 | 39 | 39 | 0 | 8 | 20.5% | 偏动物/临床单细胞（CITE-seq、药物响应模拟、细胞通讯）；植物单细胞根/叶图谱适合列为 v1.1/v2 演进方向 |
| `codar-spatial-omics` | 06 空间组学 | 14 | 14 | 0 | 7 | 50.0% | 空间转录/空间代谢尚处植物前沿探索阶段，非 v1 基线重点 |
| `codar-metagenomics-microbiome` | 09 宏基因组与微生物组 | 36 | 36 | 0 | 22 | 61.1% | 根际微生物与植物-病原体双 RNA-seq 有长期价值，但超六成为外部重管线，非 v1 核心 |
| `codar-science-core` | 00 通用科研与数据服务 | 74 | 48 | 26 | 8 | 16.7% | 26 个数据服务连接器高度生物医学化（`cancer-models`、`chembl`、`clinical-genomics`、`clinical-trials`、`drug-regulatory`、`human-genetics`、`zinc` 等），**零植物专业数据库**；48 项通用技能与 Phytory 底座高度重叠 |
| `codar-research-methods` | Cross-disciplinary Research Methods | 54 | 54 | 0 | 0 | 0.0% | 文献检索、综述矩阵、论文写作、审稿、返修、实验设计、可复现管理等，与 Phytory 底座 24+5 项**禾络技能**大面积重叠 |

### 3.2 对 Phytory 植物多组学 v1 技能设计的四项关键警示

1. **杜绝“通用技能学科套壳”**：像 `agri-paper`、`agri-review`、`agri-deep-research`、`food-figure` 这类在通用动作前加学科前缀的做法，不仅会造成 `/` 斜杠菜单严重膨胀，还会直接与 Phytory 底座既有**禾络技能**（`/lit-review`、`/flint-charts`、`/paper-plot`、`/paper-draft`、`/paper-review`）产生职责冲突。
2. **拒绝把上百个 `nf-core` 管线一对一拆成技能**：参考目录中 9 个核心包里有 83 项（加上单细胞/空间/宏基因组共 120 项）是对单一 `nf-core` 管线的平铺包装。经查 [nf-core 官方文档](https://nf-co.re/pipelines) 与 GitHub 一手仓库，其中 `nf-core/genomeannotator` 已被上游正式弃用（由 `nf-core/genomeannotation` 接替），`nf-core/gwas` 仍标记为 *UNDER CONSTRUCTION*（生产环境多采用独立维护的 `genepi/nf-gwas` 或作物界主流的 `GAPIT`/`rMVP`）。在桌面端把重算力管线拆成几十个零散技能，既增加维护漂移成本，又误导用户以为笔记本电脑能直接跑全基因组比对。
3. **补齐人类生物医学目录的“植物盲区”**：通用生物组学目录几乎完全缺席植物科研的五大特色场景——**（1）多物种本地参考图谱与跨基因组版本 ID 转换**、**（2）多环境田间表型 BLUE/BLUP 与双亲/多亲本/多倍体 GWAS-QTL 体系**、**（3）围绕 GWAS/QTL 区间结合局部 LD、eQTL/mQTL、表达谱与同源注释的候选基因三角验证**、**（4）植物次生代谢物/激素与 MapMan/PlantTFDB/PlantCyc 注释体系**、**（5）植物特有生物学校验（版本错配、CG/CHG/CHH 上下文、重复数与多重检验门禁）**。这五处正是植物多组学研究者真正产生差异化使用粘性的核心切面。
4. **以本地**领域数据包**闭环替代远程临床 MCP 堆叠**：参考目录的数据层偏向远程生物医学 API，而 Phytory 依据 `ADR-0008` 与 `ADR-0016` 走「本地优先 + **领域包**与**领域数据包**解耦 + 受管只读 Python sidecar + **工作区报表台**」路线，天然适合将离线植物多组学参考库（DuckDB/Parquet）与用户的本地实验表打通，提供毫秒至秒级的隐私安全闭环。

---

## 四、与 Phytory 开源 MIT 底座的互补切面分析

依据 `packages/workbench-protocols/src/phytory-skills-catalog.mjs`（第 37–436 行）与 `.dsh/skills/*/SKILL.md`，Phytory MIT 底座已完整内建 **24 项方法论编排技能**（16 项 `user-only` + 8 项 `composable`）和 **5 项基础科研专项技能**（4 项 `user-only` + 1 项 `composable`），且 `manifest-validator.mjs`（`BASE_RESERVED_SYMBOLS`）对全部 29 项基础斜杠命令、7 项底座工具与 4 项基础**舞台动作**实施静态碰撞硬拦截。

### 4.1 底座已覆盖能力 vs 植物多组学领域包增量切面

| 科研环节 | Phytory MIT 底座现行能力（已覆盖，**严禁重复实现**） | 植物多组学**领域包**应提供的专有增量能力 | 协同接线机制（依据 ADR-0004 / 0008 / 0016） |
| --- | --- | --- | --- |
| **立题、破雾、规格与任务编排** | `/wayfinder`、`/grill-with-docs`、`/grill-me`、`/to-spec`、`/to-tickets`、`/implement`、`/implement-spec`、`/handoff`、`/retro` | **不新增通用规划技能**；仅提供植物多组学领域专用问题模板与试验/采样设计专项技能 | 用户照常使用底座规划链；切片执行时自动加载领域包 `workflowHooks.brake1Validators` |
| **线索分诊与分析故障排查** | `/triage`（三分类查重 + 五态分诊）、`/diagnosing-bugs`（六阶段证伪环） | **不新增 `plant-triage` / `plant-debug`**；通过声明式钩子补充植物生信线索归类与数值漂移探针 | 在 `manifest.json` 声明 `workflowHooks.triageMatchers`（如 ID 错配/坐标越界/批次效应线索）与 `diagnosticProbes`（只读 phase 1/4 探针，严禁覆写五态分诊角色） |
| **开放文献检索与撤稿审计** | `/lit-review`（零密钥查询 OpenAlex / Crossref / Europe PMC / PubMed / arXiv + 本地 PDF `@path` + PRISMA 漏斗 + 撤稿核验，`external/not_evidence` 隔离） | **不新增植物文献爬虫技能**；在候选基因或通路解读报告中显式区分「本地**领域数据包**实测证据」与「外部文献线索」，并建议用户显式触发 `/lit-review` 补核验 | 遵循 `user-only` 红线：领域包技能不得静默调用 `/lit-review`，只输出带推荐检索词（物种学名 + 基因别名 + 性状）的下一步引导 |
| **探索统计图与期刊出版级排版** | `/flint-charts`（`composable`，Vega-Lite 20+ 描述图/热图/地图 + `pipeline/stat_charts.py` 10 类统计图）；`/paper-plot`（`user-only`，6 套期刊物理栏宽含 **`Cell / Plant Cell`**，强制 `data_sha256` 零篡改校验输出 300+ DPI SVG/PDF） | **不复制通用画图技能**；专注产出植物生信专属结构化结果表（富集气泡表、火山图矩阵、GWAS 峰表、基因-代谢物相关边表），并由**工作区报表台**的**预设报表**、命名空间**舞台动作**与 1–2 个轻量隔离面板承接重交互视图（如基因组区域/Manhattan-LD 联动、共表达子网） | 探索阶段可组合调用 `/flint-charts` 或发 `emit_stage_action`（`<packId>:<actionName>`）刷新中栏报表台；投稿精修阶段落盘带 `data_sha256` 的数据表与脚本交接给用户手动触发 `/paper-plot` |
| **论文起草与四维只读审稿** | `/paper-draft`（`user-only`，硬性权威证据源门禁 + 非主张边界表 + MIT 六层去 AI 腔）；`/paper-review`（`user-only`，四维只读审稿 + 分叉深审） | **不新增农业论文写作/审稿技能**；为 `/paper-draft` 产出带数据哈希、基因组版本、统计口径与样本量锚点的结构化分析证据与非主张提示（如相关性 ≠ 因果、同源预测 ≠ 湿实验功能验证） | 严禁领域技能写入**人工署名账本**（`/api/human-records`）或**假设裁定账本**（`/api/human-decisions`），所有结果落盘于工作区分析目录供画布连线引用 |
| **跨合作者征询与凭据配置** | `/to-questionnaire`（异步 Markdown 问卷）、`/wizard`（密钥零经手人工向导） | 湿实验采样核对单或外部 HPC 集群账号/路径配置可复用底座 `/to-questionnaire` 与 `/wizard`，领域包仅产出内容草案或无密钥参数模板 | 绝不在技能或 sidecar 中读取/保存任何外部集群密码或 API Token（`python-runtime.mjs` 已强制剥离密钥环境变量） |

### 4.2 植物多组学领域包真正不可替代的四类核心增量

剥离底座已覆盖的通用科研基础设施后，植物多组学**领域包**的独特价值清晰收敛于四类能力：

1. **本地多物种**领域数据包**即时只读检索与交互报表台联动**：将离线 Parquet/DuckDB 科学图谱（基因注释、跨版本 ID 映射、多组织/胁迫表达、GWAS/QTL/eQTL/mQTL、直系同源、通路与 TF 注释）通过受管 Python sidecar 暴露为受控只读查询与**预设报表**，让对话追问与中栏**工作区报表台**经只读**舞台动作**实时同步。
2. **桌面端零外部依赖的植物多组学下游分析闭环**：针对科研人员手里最常遇到的标准化表格（GWAS 汇总统计、QTL 区间、表达矩阵、代谢物定量表、田间表型表），直接用底座内置 Python 3.13 + DuckDB/NumPy/Pandas/SciPy/scikit-learn 跑通候选基因优先排序、功能富集、共表达模块关联、转录×代谢联合分析与表型质量控制。
3. **面向植物生信高频踩坑的确定性生物学校验**：通过 `workflowHooks.brake1Validators`（只读 `sidecar` 或 `declarative-check` 模式）与可复用质控技能，拦截“参考基因组版本混用导致坐标漂移”“跨版本基因 ID 失配”“多重检验未做 FDR/Bonferroni 校正”“样本重复不足强下显著结论”“把拟南芥同源预测当成目标作物实测功能”等典型学术风险。
4. **“桌面设计/解读 ⇄ 外部 HPC 跑重管线”的可复现桥接**：承认笔记本电脑的算力边界，用参数化编排技能替研究者生成可直接上集群的 Nextflow/Snakemake/SLURM/R 工程包与 QC 验收表，并定义标准化回流表结构，让集群产出的汇总结果无缝回到 Phytory 本地分析与报表台。

---

## 五、本机单机执行 vs 外部重算力管线的技术分界

### 5.1 Phytory 桌面端受管 Python 3.13 运行时基线（源码实测核验）

根据 `apps/desktop/src/python-runtime.mjs`、`requirements.txt` 以及 `packaging/python-runtime/requirements-{darwin-arm64,win32-x64}.lock`，Phytory 桌面客户端为**领域包** sidecar 与本地脚本提供的实际运行时具备以下硬约束：

1. **隔离只读 CPython 3.13**：打包态固定以 `-I -B` 启动（禁止读取用户全局 `site-packages` 与写入 `.pyc`），确保离线确定性与宿主安全；跨平台锁定 `darwin-arm64` 与 `win32-x64` 纯二进制 wheel（`--only-binary :all:`）。
2. **CPU 并发硬限流**：`buildManagedPythonEnv()` 强制设置 `OMP_NUM_THREADS=2`、`OPENBLAS_NUM_THREADS=2`、`MKL_NUM_THREADS=2`、`VECLIB_MAXIMUM_THREADS=2`、`NUMEXPR_NUM_THREADS=2`，防止本地 sidecar 或分析脚本打满桌面机器并卡死前端交互。
3. **已内置核心依赖（共 37 个锁定包）**：
   - 列存查询与数值统计：`duckdb==2.0.1`、`numpy==2.5.5`、`pandas==3.1.1`、`scipy==1.18.1`、`scikit-learn==1.9.1`（含 `joblib==1.6.0`、`threadpoolctl==3.8.0`）
   - Sidecar 服务与契约校验：`fastapi==0.165.0`、`uvicorn==0.55.0`、`pydantic==2.14.4`、`jsonschema==4.26.0`
   - 表格与文档 I/O：`openpyxl==3.1.5`、`xlsxwriter==3.3.4`、`python-docx==1.2.0`、`python-pptx==1.0.2`、`pillow==13.0.0`、`lxml==6.2.0`
4. **未内置组件**：
   - 未内置 `statsmodels`、`pydeseq2`、`gseapy`、`goatools`、`networkx`、`anndata`/`scanpy`、`matplotlib`/`seaborn`；
   - 未内置 R 运行时（`pipeline/stat_charts.py` 仅在显式请求时通过 `shutil.which("Rscript")` 做可选探测）、Java（TASSEL）、Docker/Singularity/Nextflow/Snakemake 或任何 C/C++ 序列比对/变异检测二进制程序（BWA/STAR/HISAT2/minimap2/samtools/bcftools/GATK/PLINK2/DIAMOND/OrthoFinder）。
5. **非集群调度器原则（ADR-0006 Tier2-A）**：Phytory 桌面宿主不内置周期调度器、后台任务队列或集群作业编排器，所有重计算作业由用户通过外部 HPC / Nextflow / Snakemake / SLURM 显式运行。

> **关键工程推论（供 #152 决策参考）**：
> `duckdb + numpy + pandas + scipy + scikit-learn` 已经足以原生、确定性、零新增外部二进制依赖地支撑**绝大多数下游植物多组学闭环计算**——包括 GB 级本地 Parquet 多表关联、超几何/Fisher 精确检验 + BH-FDR 富集、preranked GSEA 置换检验、PCA/PLS/CCA 多组学关联、Spearman/Pearson 偏相关网络、WGCNA 风格共表达相关性与模块特征向量（第一主成分）性状关联、标准化方差分析/轻量化线性混合效应估算，以及候选基因多证据加权打分。而像 `PyDESeq2`（依赖 `anndata` + `formulaic` + `numpy>=2.0`）或 R `DESeq2`/`GAPIT`/`rMVP`/`SpATS` 若强行塞入 MIT 底座会破坏轻量打包和跨平台二进制兼容性，更适合划入条件增强或外部脚本导出边界。

### 5.2 三层执行边界矩阵（Tier A / Tier B / Tier C）

| 执行层级 | 运行环境与依赖前提 | 适用数据形态与规模红线 | 覆盖的植物多组学任务 | 输入校验、防幻觉与工作区落盘约定 |
| --- | --- | --- | --- | --- |
| **Tier A｜本机单机闭环执行** | Phytory 受管 Python 3.13（仅使用底座内置 `duckdb`、`numpy`、`pandas`、`scipy`、`scikit-learn` + 领域包纯 Python 模块） | 本地只读**领域数据包**（DuckDB/Parquet，百万级行索引查询）；用户工作区汇总表（基因表达矩阵 ≤ ~10 万行 × 数百样本、GWAS 汇总统计、代谢物定量表、田间表型表） | • 多物种基因全景检索与跨版本 ID 映射<br>• GWAS/QTL 候选区间解析与多证据候选基因优先排序<br>• GO/KEGG/MapMan/PlantCyc/PlantTFDB 富集（ORA + preranked GSEA）与跨物种同源迁移<br>• 转录×代谢×表型相关性网络、PCA/PLS 与通路共富集<br>• 差异表达/代谢下游解读、预计算共表达模块查询与模块-性状关联<br>• 田间表型 QC、基础 ANOVA 与广义遗传力估算<br>• 多组学表/基因组版本一致性审计与生物学校验 | 1. 执行前先跑只读 schema/版本/样本对齐校验；<br>2. 全部统计量由本地脚本确定性计算并记录 `data_sha256`、输入路径、工具版本与参数；<br>3. 严禁模型口算 p 值/FDR 或凭记忆补齐缺失基因注释；<br>4. 产物统一落盘至工作区结果目录（如 `analysis/<slug>/`），并按需发只读**舞台动作**更新**工作区报表台** |
| **Tier B｜本机条件增强 / 外部脚本平滑降级** | 优先只读探测可选本机 R（`Rscript` + 目标包）或可选用户 Python 环境；未就绪或超规模时自动降级输出可复现脚本 | 中等规模矩阵（如 20–200 样本原始 RNA-seq counts 负二项 GLM、数百材料自然群体 GWAS、多环境田间空间样条模型、数千基因从头构建 WGCNA TOM 矩阵） | • 完整负二项分布 GLM 差异表达（`PyDESeq2` / R `DESeq2` / `edgeR`）<br>• 全量从头 WGCNA 软阈值寻优与模块切分<br>• 复杂空间样条与多环境 BLUP（R `SpATS` / `lme4`）<br>• 中等规模自然群体 GWAS（R `rMVP` / `GAPIT` / `GWASpoly`）、双亲 QTL（`R/qtl2`）与基因组选择（`rrBLUP`） | 1. 绝不静默向用户系统 `pip install` 或安装 R 包；<br>2. 先用只读探针汇报缺失依赖与样本规模评估；<br>3. 未就绪时确定性生成**参数化完整脚本 + 环境锁定文件（`environment.yml` / `renv.lock` 说明）+ 运行命令与预期输出表头校验清单**，绝不拿近似替代算法伪装成官方 DESeq2/GAPIT 结果 |
| **Tier C｜外部 HPC/集群管线编排与回流验收** | **禁止在桌面端假装执行**；仅在桌面端做样本表/路径只读预检，产出可复现工程包交外部 Linux/HPC/SLURM/云端执行 | 原始测序 FASTQ/uBAM/CRAM（数十 GB–TB）、大群体全基因组 VCF（百万至千万 SNP）、长读长组装、全蛋白组跨物种直系同源建树、原始质谱 mzML/RAW | • RNA-seq 上游比对定量（`nf-core/rnaseq`）<br>• WGS/重测序/RADseq/RNA 变异检测（`nf-core/sarek`、`nf-core/radseq`、`nf-core/rnavar`）<br>• 真核基因组从头组装与注释（`nf-core/genomeannotation`，**禁用已弃用的 `genomeannotator`**）<br>• 泛基因组图构建（`nf-core/pangenome`）<br>• WGBS 甲基化与 ATAC/ChIP 上游峰检测（`nf-core/methylseq`、`nf-core/atacseq`、`nf-core/chipseq`）<br>• 原始质谱寻峰与定量（`nf-core/metaboigniter`、`nf-core/quantms`）<br>• 大规模 GWAS/填充（Beagle + PLINK2 + `genepi/nf-gwas` / GAPIT / rMVP）与全蛋白组 `OrthoFinder` | 1. 严守 ADR-0006：不提供伪集群调度或假进度条；<br>2. 仅产出经校验的 `samplesheet.csv`、`params.json`、`nextflow.config` / `Snakefile`、`slurm.sh`、容器/版本号锁定清单与 MultiQC 验收门限；<br>3. 明确规定**回流契约**（集群产物中哪几张紧凑 TSV/Parquet 表拖回 Phytory 工作区后可直接接入 Tier A 技能与**工作区报表台**） |

---

## 六、面向决策票 #152 的 v1 植物多组学科研专项技能候选清单

为直接支撑拷问票 #152 的选型决策，本节在以下约束下整理出 **9 项候选科研专项技能**（建议 **6 项作为 v1 核心基线** + **3 项作为可选扩展供 #152 裁决取舍**）：

- **零符号碰撞**：全部候选名称均已对照 `packages/workbench-protocols/src/phytory-skills-catalog.mjs` 中 29 项基础技能、已退役技能与 `ask-*` 保留前缀核查，零冲突；
- **多物种通用**：无任何单一物种或参考版本（如 `B73` / `Zm00001d`）硬编码，所有物种与基因组版本均从**数据集绑定**清单或用户输入元数据声明式读取；
- **调用权纪律**：严格遵循 `assertSkillInvocationAllowed()` 红线——仅将无破坏性、只读或原子计算型技能设为 `composable`（供其他技能或切片编排复用），凡涉及多步研究决策、外部集群脚本生成或成套分析报告落盘的技能一律设为 `user-only`。

### 6.1 v1 核心基线推荐（6 项）

| 序号 | 候选技能名（待 #152 终审） | 角色 / 建议调用权 | 执行层级 | **数据集绑定**前提 | 目标用户问题 | 核心确定性输入校验 | 标准化落盘产物与**工作区报表台**联动 | 与底座技能协同 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **1** | `plant-gene-atlas` | `research-action` / **`composable`** | **Tier A**（DuckDB sidecar） | **必选**（需绑定至少 1 个物种的参考多组学**领域数据包**） | “这个基因/别名/基因组区间在当前物种里有哪些功能注释、组织与胁迫表达、GWAS/QTL/eQTL 信号和拟南芥/水稻同源基因？” | 核验基因 ID 格式与版本声明；自动执行跨版本 ID 映射并标注一对多/未命中项；区间查询校验染色体名与坐标边界 | 输出结构化基因档案 Markdown + `gene-atlas-<query>.json`/`.tsv`；通过命名空间只读**舞台动作**聚焦中栏基因总览/表达谱**预设报表** | 作为其他技能的前置证据原语；可引导用户手动触发 `/lit-review` 核查最新文献 |
| **2** | `gwas-qtl-prioritize` | `research-action` / **`user-only`** | **Tier A**（DuckDB + SciPy/Pandas） | **必选/强依赖**（无绑定时仅可退化为纯坐标区间提取，必须显式声明受限） | “拿到 GWAS 显著 SNP 或 QTL 区间后，如何结合局部 LD 窗口、表达谱、eQTL/mQTL、共表达与同源注释把候选基因缩到 Top 10？” | 核验输入表必选列（CHR/POS/P 或区段起止）、参考基因组版本与当前**数据集绑定**一致、显著性阈值（Bonferroni/FDR）与 LD 窗口大小合法 | 落盘 `candidate-genes-ranked.tsv`（含可审计分项证据列与透明权重）、`evidence-summary.md`（带 `data_sha256`）；联动中栏曼哈顿/区域**预设报表**或隔离基因组区域面板 | 候选表可直接交 `/flint-charts` 绘分项证据热图、交 `/paper-plot` 出投稿级区间图，并为 `/paper-draft` 提供带溯源锚点的分析证据 |
| **3** | `omics-pathway-enrich` | `research-action` / **`composable`** | **Tier A**（SciPy + NumPy + DuckDB） | **可选增强**（有绑定则直接调用本地物种 GO/KEGG/MapMan/PlantCyc/PlantTFDB 与直系同源库；无绑定支持用户自定义 GMT/注释表） | “这批差异基因/共表达模块/GWAS 候选基因富集在哪些植物代谢或胁迫通路、哪类 TF 家族？在拟南芥/水稻中的直系同源功能是什么？” | 核验前景基因集与背景基因集（Universe）口径一致、跨版本 ID 命中率警告、严格执行 BH-FDR 多重检验校正并区分 ORA 与 preranked GSEA | 落盘 `enrichment-results.tsv`、`ortholog-transfer.tsv` 与脚本快照；推送紧凑气泡图/条形图载荷至**工作区报表台** | `composable` 供 `gwas-qtl-prioritize`、`plant-deg-coexpr`、`transcript-metabolite-link` 复用；可直接交 `/flint-charts` 与 `/paper-plot` |
| **4** | `plant-deg-coexpr` | `research-action` / **`user-only`** | **Tier A / B**（下游解读与模块-性状关联走 Tier A；完整原始 counts 负二项 GLM 或全量 WGCNA 建模走 Tier B 探测/脚本降级） | **可选增强**（有绑定可叠加参考组织表达基线、预计算共表达网络与植物 TF 注释） | “如何对我的胁迫/组织转录组矩阵做规范质控、差异基因解读，并找出与农艺/代谢性状最相关的共表达模块及核心调控 TF？” | 样本名与分组表严格对齐检查、最小生物重复数门禁（`n < 3` 强告警）、区分原始整数 counts 与已归一化 TPM/FPKM（严禁对 TPM 跑负二项 GLM）、PCA 离群样本提示 | 落盘 `deg-summary.tsv`、`module-trait-correlation.tsv`、`hub-tfs.tsv`、可选 R/PyDESeq2 复现脚本与 `qc-report.md`；联动报表台或共表达子网视图 | 可复用 `omics-pathway-enrich` 与 `/flint-charts`（火山图/热图/PCA 散点），定稿交 `/paper-plot` |
| **5** | `transcript-metabolite-link` | `research-action` / **`user-only`** | **Tier A**（NumPy + SciPy + scikit-learn + DuckDB） | **可选增强**（有绑定可加载 PlantCyc/KEGG 植物酶-底物/产物映射与 mQTL 注释） | “同一批材料测了转录组和代谢组（及表型），如何找出驱动关键次生代谢物或植物激素积累的调控基因与通路？” | 跨组学样本 ID 交集对齐审计、代谢物缺失值比例与归一化口径校验（log/Pareto/Z-score）、相关性多重检验 BH-FDR 校正、强制声明“相关性不等于因果调控”非主张边界 | 落盘 `gene-metabolite-pairs.tsv`、`pls-loadings.tsv`、`joint-pathway-hits.tsv` 与 `multiomics-integration-report.md`；推送双组学关联卡片至报表台 | 可组合调用 `omics-pathway-enrich` 与 `/flint-charts`；分析报告为 `/paper-draft` 提供明确因果边界说明 |
| **6** | `plant-omics-pipeline-kit` | `research-action` / **`user-only`** | **Tier C**（纯桌面端编排脚本生成 + 回流验收规范） | **无需绑定**（可选读取已绑定物种的参考基因组版本元信息，避免路径与版本错配） | “我手头有原始 FASTQ/BAM/全基因组 VCF/mzML 或千份材料 GWAS 数据，笔记本跑不动，如何一键生成规范可复现的集群管线配置并在跑完后无缝回流 Phytory？” | 只读扫描样本清单校验文件配对（R1/R2）、样本命名合法性、参考基因组版本锁定；自动规避上游已弃用管线（如以 `nf-core/genomeannotation` 替代 `genomeannotator`，以 GAPIT/rMVP/`genepi/nf-gwas` 替代未完工 `nf-core/gwas`） | 落盘独立工程目录 `pipelines/<workflow-slug>/`：含 `samplesheet.csv`、`params.json`、`nextflow.config` 或 `Snakefile`/`run-gwas.R`、`slurm.sh`、`qc-acceptance-checklist.md` 与 `reimport-schema.json` | 与底座 `/wizard` 配合处理集群路径/非密钥配置；集群产物回流后直接进入本清单技能 2–5 与 `/diagnosing-bugs` |

### 6.2 高价值可选扩展（3 项，建议在 #152 拷问决定纳入 v1 还是排入 v1.1）

| 序号 | 候选技能名 | 角色 / 建议调用权 | 执行层级 | **数据集绑定**前提 | 核心价值与 #152 取舍权衡 |
| --- | --- | --- | --- | --- | --- |
| **7** | `field-trait-blup` | `research-action` / **`user-only`** | **Tier A / B**（基础 QC + ANOVA/轻量化 LMM 走 Tier A；复杂空间样条走 Tier B 导出 `SpATS`/`lme4` R 脚本） | **无需绑定** | 填补从多环境田间试验表型到 GWAS/QTL 建模的前置缺口（离群检测、G×E 方差分解、广义遗传力 $H^2$ 与 BLUE/BLUP 估算）。若 v1 目标用户包含作物育种与田间 GWAS 团队，价值极高；若 v1 首版聚焦纯组学数据查询，可排入 v1.1。 |
| **8** | `plant-stress-exp-design` | `research-action` / **`user-only`** | **Tier A**（功效与样本量估算 + 规范模板） | **可选增强** | 在湿实验取样前把关生物重复数、胁迫时间点、昼夜节律/取样部位混杂控制与多组学配对采样方案，可衔接底座 `/to-questionnaire` 供湿实验合作者核签。区分度强，但使用频次低于已有数据的分析技能。 |
| **9** | `plant-omics-qc-audit` | `research-action` / **`composable`** | **Tier A**（纯只读静态与数值审计，与 `workflowHooks.brake1Validators` 共享规则核心） | **可选增强** | 将植物多组学常见错误（跨版本基因组坐标混用、基因 ID 映射断层、样本错配、未校正 p 值、缺失率超限、预测注释冒充实验验证）封装为独立可组合质控原语。若决定直接将核心规则内嵌进刹车 1 `brake1Validators` 与技能 1–5 的前置校验，则无需单独暴露到 `/` 菜单，以保持菜单精简。 |

---

## 七、面向拷问票 #152 的待决问题清单

以下 6 项结构性决策已备齐事实输入，可直接作为 #152 `/grilling` 的前沿问题树：

1. **v1 首批技能收口规模**：首批交付是否锁定为 **Core 6 项**（`plant-gene-atlas`、`gwas-qtl-prioritize`、`omics-pathway-enrich`、`plant-deg-coexpr`、`transcript-metabolite-link`、`plant-omics-pipeline-kit`），还是将 `field-trait-blup`（田间表型 BLUE/BLUP）、`plant-stress-exp-design` 或 `plant-omics-qc-audit` 中的 1–2 项一并纳入 v1（建议总计控制在 6–8 项，避免 `/` 菜单过载）？
2. **领域包斜杠命令命名规范**：采用语义直观的无统一前缀名（如 `/gwas-qtl-prioritize`、`/omics-pathway-enrich`），还是强制带领域命名空间前缀（如 `/plant-*`），以兼顾未来与微生物组/动物组学等多**领域包**并存时的可读性与静态符号防碰撞（ADR-0008）？
3. **Tier B 技能（完整负二项 GLM、全量 WGCNA、复杂田间混合模型/GWAS）的运行时策略**：v1 是否坚持 **零新增底座 Python 二进制依赖**（仅依赖已锁定的 `duckdb + numpy + pandas + scipy + scikit-learn`，遇到需 `DESeq2`/`GAPIT`/`SpATS` 时统一探针检测本机可选环境并在未就绪时确定性降级导出可复现脚本），避免破坏桌面端 Python 3.13 / NumPy 2.x 打包稳定性？
4. **`composable` 调用权最小授权边界**：是否仅开放只读查询与原子富集/质控技能（`plant-gene-atlas`、`omics-pathway-enrich`、以及若保留的 `plant-omics-qc-audit`）为 `composable`，而将所有涉及多步参数决策、报告落盘或外部集群脚本生成的技能统一锁为 `user-only`？
5. **外部管线编排技能的粒度切分**：`plant-omics-pipeline-kit` 是保留为 **1 个按组学类型路由的统一编排技能**（保持菜单简洁），还是拆分为「上游测序预处理（RNA-seq/WGS/RADseq/Methyl/ATAC）」与「群体 GWAS/QTL/GS 建模（GAPIT/rMVP/GWASpoly/R/qtl2）」**2 个独立技能**？
6. **生物学校验的职责分层（刹车 1 钩子 vs 专项技能步骤）**：哪些硬规则应注册为 `manifest.json` 的只读 `workflowHooks.brake1Validators`（如输出表必含 `genome_version` 与 `data_sha256`、坐标区间未越界、显著结论表必须含校正后 `fdr`/`padj` 列、严禁写两本账本），哪些保留在技能执行对话中作为交互式确认提醒？

---

## 附：一手参考资料与核查边界说明

- **代码与契约核查（已在 `GoooIce/phytory` 当前工作树直接读取源码核实）**：
  - `packages/workbench-protocols/src/phytory-skills-catalog.mjs`
  - `packages/workbench-protocols/src/workflow-hooks-contract.mjs`
  - `packages/workbench-protocols/src/workspace-report-stage-contract.mjs`
  - `apps/desktop/src/domain-packs/manifest-validator.mjs`
  - `apps/desktop/src/python-runtime.mjs`
  - `workbench/dsh/skills.mjs`
  - `.dsh/skills/{lit-review,flint-charts,paper-plot,paper-draft,paper-review}/SKILL.md`
  - `pipeline/stat_charts.py`
  - `requirements.txt`、`packaging/python-runtime/requirements-darwin-arm64.lock`、`packaging/python-runtime/requirements-win32-x64.lock`
  - `docs/adr/0002-phytory-skills-ledger-isolation.md`、`0004-dual-track-execution-isolation-and-guardrails.md`、`0006-writing-gate-isolation-and-unattended-automation-boundaries.md`、`0008-minimal-local-domain-pack-kernel.md`、`0009-canvas-node-ergonomics-and-composed-views.md`、`0016-dual-mode-workbench-and-workspace-report-stage.md`
  - `GLOSSARY.md`、`fixtures/smoke-fixture-pack/manifest.json`
- **领域参考目录核查（仅通过只读清单索引统计，未接触实现代码与提示词正文）**：
  - `/Users/goooice/code/codar/plugins/*/market-package.json`（上述 14 个分类索引）
- **外部科学工作流官方文档核查（已通过公开官方入口核实管线定位与维护状态）**：
  - nf-core 官方管线文档：`https://nf-co.re/pipelines`（含 `rnaseq`、`sarek`、`pangenome`、`genomeannotation` / 已弃用 `genomeannotator`、`rnavar`、`radseq`、`methylseq`、`atacseq`、`differentialabundance`、`metaboigniter`、`quantms`、`reportho`、开发中 `gwas`）
  - 植物群体遗传、多组学与功能注释主流官方门户：GAPIT (`https://github.com/jiabowang/GAPIT`)、rMVP (`https://github.com/hewm2008/rMVP`)、TASSEL (`https://www.maizegenetics.net/tassel`)、genepi/nf-gwas (`https://github.com/genepi/nf-gwas`)、OrthoFinder (`https://github.com/davidemms/OrthoFinder`)、PyDESeq2 (`https://pydeseq2.readthedocs.io/`)、WGCNA (`https://horvath.genetics.ucla.edu/html/CoexpressionNetwork/Rpackages/WGCNA/`)、GSEApy (`https://gseapy.readthedocs.io/`)，以及植物领域通用方法规范（SpATS、rrBLUP、GWASpoly、R/qtl2、MapMan/Mercator4、PlantTFDB、PlantCyc）。
