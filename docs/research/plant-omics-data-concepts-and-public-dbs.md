# 玉米多组学数据概念盘点与植物多物种公开数据库形态调研

- **关联探索地图**：`GoooIce/phytory#146`（植物多组学领域包 v1 架构与本地内核端到端原型规格）
- **关联决策票**：`GoooIce/phytory#148`（`wayfinder:research`）
- **调研范围约束**：对本机 `/Users/goooice/code/genieyumi` 仅盘点科学概念、术语定义、数据审计文档、数据文件形态及 DuckDB/Parquet 逻辑数据表语义；不涉及、不引用也不复用其应用、插件、服务或界面实现架构。
- **术语基准**：沿用 Phytory 根目录 `GLOSSARY.md` 规范术语，包括**领域包（Domain Pack）**、**领域数据包（Domain Dataset Package）**、**数据集绑定（Dataset Binding）**、**科研专项技能（Research Action Skill）**、**工作区报表台（Workspace Report Stage）**、**预设报表（Preset Report）**、**舞台动作（Stage Action）**与**确定性门禁（Guardrail）**。

---

## 核心结论摘要

1. **本机玉米数据实盘现状与概念剖面**：当前本机 `/Users/goooice/code/genieyumi` 中，全量原始数据（3.2 GB）及派生物（`processed/registry.duckdb`、`processed/parquet/`、`processed/gwas/`、`processed/linear/`、`processed/external/`）**均不在磁盘上**（`processed/` 目录现存 19 MB，仅含验证演示产物）。依据其一级数据审计文档与逻辑表定义，该玉米样本集围绕 **239 份中美自交系 × 低氮/正常氮配对设计** 展开，覆盖 5 类实体（基因、非靶向代谢物特征、根际微生物 ASV、根系表型性状、全基因组 SNP）、6 类层间关联、中介链、共表达模块、三层 GWAS 扫描摘要、cis-eQTL 归档与隔离的 LINEAR 来源报告。
2. **植物多物种扩展的本质差异点**：拟南芥、水稻、玉米、六倍体小麦与古四倍体大豆在 7 个维度存在结构性分歧——基因 ID 命名与双轨制（如水稻 RAP `Os01g...` vs MSU `LOC_Os01g...`、玉米 `GRMZM2G` → `Zm00001d` → `Zm00001eb` 泛基因组前缀）、参考基因组组装与注释版本解耦（如 `TAIR10` 组装 + `Araport11` 注释）、多倍体亚基因组与未锚定序列坐标（如小麦 `1A..7D` + `chrUn` + `HC/LC` 置信度分层、拟南芥细胞器 `ATCG`/`ATMG`、大豆 `Gm01`–`Gm20` + `Glyma.U`）、GFF3 属性字段漂移、跨物种直系同源与亚基因组部分同源（homoeolog triad）的 N:M 映射、表型/条件/代谢物本体体系（PO/TO/PECO/CO + ChEBI/InChIKey/ClassyFire/MSI 1–4 级），以及公开库几乎不直接分发 Parquet/DuckDB。
3. **离线只读「领域数据包」最小契约**：建议将**领域数据包**定位为面向本地只读分析的**编译产物包（`dataset.json` + `integrity.sha256` + `catalog.duckdb` + 按模态/序列分片的 Parquet/JSON）**。其核心必须做到四项去硬编码：（1）染色体/序列标识符采用字符串 `seq_id` 并显式声明 `assembly_id`、`subgenome`、`molecule_type` 与长度表；（2）条件与对照（`ln`/`nn`/`paired_response`）与样本可用性全部行化为 `experimental_condition` 与 `sample_availability`，取消宽表固定条件列；（3）实体主表与外部标识解耦为 `entity_catalog` + `entity_xref` + 通用 `functional_annotation` / `gene_homology`；（4）契合 Phytory 现有 `pack-manager.mjs` 的 `dataset.json`（`schemaVersion`）校验口，同时**禁止**把单个数据集的文件哈希硬编码进**领域包** `manifest.json`，改由数据包自带完整性清单在**数据集绑定**或加载期校验。

---

## 一、玉米多组学概念与数据剖面（本地样本盘点）

### 1.1 本机磁盘文件核实状态

在当前主机对 `/Users/goooice/code/genieyumi` 执行只读目录核查的结果如下：

- **缺失的大体量原始与派生数据**：`processed/registry.duckdb`、`processed/parquet/`、`processed/gwas/`、`processed/linear/`、`processed/external/` 均不存在；仓库根目录也不存在原始 3.2 GB 文件（`基因表达量-*.xls`、`代谢物丰度-*.xls`、`微生物丰度-*.xls`、`根系表型-*.xls`、`基因分型数据.txt`、`材料说明.doc`）。
- **现存内容**：`processed/` 总计约 `19 MB`（`du -sh` 实测），为若干验证与演示子目录；数据审计事实与逻辑库表契约完整留存于 `GLOSSARY.md`、`research/data-audit.md`、`research/prd-v4.md`、`research/root-trait-condition-duplication.md`、`research/gene-gene-module-stability-20261022.md`、`research/gene-gene-pairs-20261024.md`、`research/stage1/public-data-feasibility.md`、`research/external-data-scans/2026-10-28-bx9-benzoxazinoid.md`、`docs/linear-associations.md`、`docs/adr/{0017,0018,0032}-*.md`，以及仅作逻辑数据表盘点参照的 DDL 定义（`pipeline/{config,ingest,genotype,annotations,paired,associate,mediation,modules,gwas,cis_association,ld,linear_associations,classify}.py` 与 `tests/conftest.py`）。

> 校验范围说明：以下原始文件规模与派生表统计量来源于上述只读数据审计与阶段实测文档记录，逻辑表字段来源于本地 DDL 定义；因本机未落盘 `registry.duckdb` 与原始 3.2 GB 文件，未对原始矩阵重新做二次行扫。

### 1.2 原始数据资产、实体类型与量纲剖面

依据 `/Users/goooice/code/genieyumi/research/data-audit.md`（§1–§4）与 `research/prd-v4.md`（§3.1–§3.5），该玉米多组学样本集以 **239 份中美自交系混合群体**（如 `B73`、`MO17`、`PH4CV`、`PH6WC`、`ZHENG58`、`CHANG7-2`、`DAN340`、`YE478`）为公共样本主轴，在 **低氮（`ln`）与正常氮（`nn`）两条件**下同批成对测量，全目录原始体量 **3.2 GB**：

| 实体/数据层 | 原始形态与体量 | 实体规模与 ID 形态 | 有效样本（双条件齐备） | 数值量纲与统计口径 | 核心数据质量问题（DQ） |
|---|---|---|---|---|---|
| **样本/材料（`material`）** | 8 份表型/组学 TSV 首列（行序全同） | 239 份自交系（无统一前缀，含纯数字与连字符） | 四模态全齐 **128** | 行序索引 `1..239` | `DQ-1`：分型文件无样本名列，仅靠行序隐式对齐；GRM 中存在 122 对近重复材料（kinship > 0.9） |
| **基因转录组（`gene`）** | 2 份 TSV（伪 `.xls`，各 98 MB） | LN 30,079 / NN 29,915 / 交集 **29,565**；含 `Zm00001d*`（29,996，B73 RefGen v4）+ `GRMZM5G*`（36，v3 遗留）+ `zma-MIR*`（47，miRNA） | **205**（34 样本在两条件均整行 NA） | 连续归一化表达值（非整数计数，0 值占 5.49%，p99≈409）；配对用 `log2(x+1)` 差值，禁用负二项计数模型 | `DQ-4` 34 样本整行 NA；`DQ-5` 两条件基因集差集（仅 LN 514 / 仅 NN 350）；`DQ-9` 本地无功能注释 |
| **代谢组（`metabolite`）** | 2 份 TSV（各 1.5 MB）+ 分类字典（54 KB） | **925** 个非靶向 LC-MS 特征（`M{mz}T{rt}[_{idx}]` 式，如 `M129T231_4`） | **239**（零星单元缺失约 0.4%） | 对数尺度强度（约 10.5–27.1），跨层关联前不再二次对数变换 | `DQ-7`：仅 340 条有三级分类（`super_class`/`class`/`sub_class`），**585 条（63%）未分类**；化合物名称缺标准品/MS² 确证，特定通路覆盖不全（如苯并噁嗪类仅含 HBOA，缺 DIMBOA/DIBOA/HMBOA） |
| **根际微生物组（`microbe`）** | 2 份 TSV（各 553 KB）+ 分类字典（88 KB） | **915** 个细菌 16S ASV（`ASV_CA34_*`），六级分类（门→种，Proteobacteria 占 61%） | **152**（LN 81 / NN 80 样本整行 NA，13 样本仅单条件） | 计数型绝对丰度（0–1793，含 0.5 步进，**72% 零值**，行和 2,581–4,488 不恒定，非组成型比例） | `DQ-8`：配对上限 n=152；GWAS 前用 `log1p` 变换并按流行率 ≥10% 过滤，排除 Hellinger 组成变换 |
| **根系表型组（`root_trait`）** | 2 份 TSV（87 KB / 106 KB）+ GBK 字典（3 KB） | LN **51** ⊂ NN **64**（13 个节根性状仅 NN 有）；含 REST/DIRT 成像、根解剖、幼苗根三类 | LN 233 / NN 234（但逐性状缺失严重） | 连续测量值与衍生比值/指数（**含负值** −0.32 至 1845，负值性状禁用对数变换） | `DQ-3` 字典 GBK 编码；`DQ-6` 单元缺失 50–65% 且 `TWRN` 无释义；**`DQ-11`**：9 个成像几何性状在 LN/NN 两文件逐值完全相同（paired delta 零方差），真实可配对性状仅 **42 个** |
| **全基因组变异（`variant`）** | 1 份平面矩阵 TSV（**3.0 GB**，非 VCF/HapMap） | **6,537,412** SNP（`chr1_1760` … `chr10_150978905`，坐标上界经 MaizeGDB v4 `.fai` 核验为 B73 RefGen v4） | 239 行（无样本名列） | **0/1/2 加性剂量编码**，空串表示缺失（<0.13%）；**无 REF/ALT 碱基字母** | `DQ-1` 行序对齐风险；`DQ-2` 缺失为空串而非 `NA`；GWAS 导出时 A1/A2 只能写 `ALT`/`REF` 占位符 |

> 另据 `research/data-audit.md`（§2.8、§5）与 `research/prd-v4.md`（§3.5 `DQ-10`）：原始供数方未提供田间试验地点、年份、氮处理浓度、取样生育期等实验元数据，因此平台规则强制要求**留空并显式标注 `not_recorded` / 供数方未提供**，严禁推断补齐。

### 1.3 证据关系语义、分析产物形态与溯源字段

结合 `GLOSSARY.md`、`docs/linear-associations.md`、`docs/adr/{0017,0018,0032}-*.md`、`research/{gene-gene-module-stability-20261022,gene-gene-pairs-20261024,implementation-notes}.md` 及 `pipeline/*.py` 中的逻辑表定义，玉米样本集的衍生只读科学数据与证据语义分为六类：

1. **配对条件响应（`paired_results` / `material_delta`）**：
   - 在交集实体与有效配对样本上计算逐材料响应差值（表达量用 `log2(nn+1) - log2(ln+1)`，其余模态用 `nn - ln`），以 Wilcoxon 符号秩检验 + 按模态分层 BH-FDR 输出 `n_eff`、`median_delta`、`p_raw`、`p_adj`、`fdr_layer`、`method`、`analysis_id`、`dataset_version`（`pipeline/paired.py`）。
2. **跨层统计关联与中介链（`edges` 表：`assoc` / `mediation`）**：
   - **6 类层间对 × 3 口径（`ln` / `nn` / `paired_response`）**：基因–代谢物、基因–微生物、代谢物–微生物、基因–根系性状、代谢物–根系性状、根系性状–微生物（`pipeline/associate.py`）。
   - 采用 Spearman 秩相关 + t 近似 p 值 + 按「层间对 × 口径」分层的 BH-FDR（`fdr_layer`）；含根系性状对按性状逐个完整样本计算独立 `n_eff`；含微生物对附加置换检验（`N_PERM=200`）复核。
   - **中介传导链（`mediation`）**：仅基于 `paired_response` 下显著的「基因→代谢物」与「代谢物→微生物」边构造候选链，以 5,000 次 bootstrap 估计间接效应 `a*b`、95% CI（`mediation_ci_low`、`mediation_ci_high`）、中介比例（`mediation_prop`）与 BH 校正 p 值（`pipeline/mediation.py`）。
3. **共表达模块与稳健性审计（`modules` + `edges(edge_type='module')`）**：
   - 基于 top-5,000 MAD 基因的 signed WGCNA 式流程（Spearman 秩相关 + TOM + 自适应割树），在 `ln`/`nn`/`paired_response` 三口径产出 26 个模块（大小 30–325，2,165 条 `gene → hub_gene` 的 `kME` 边，`research/implementation-notes.md` §共表达模块）。
   - **模块可复现性审计**（`research/gene-gene-module-stability-20261022.md`）：引入亲缘关系感知切分（**Kinship split**，整簇划分避免近亲跨集泄漏），排除星形 hub 后在非核心成员不重复配对，区分 `stable` / `inconclusive` / `unstable`，并以跨模块基因对作为真正阴性对照（而非同 kME 的他模块 hub 边）。
   - **第三基因混杂排查**（`research/gene-gene-pairs-20261024.md`）：控制 5 个基因型 PC 与最强第三共表达基因，区分 `not_replicated` / `marginal_only` / `explained_by_third_gene` / `third_gene_robust`。
4. **全基因组遗传关联、cis-eQTL 与 LD 摘要（`gwas_runs` + 三层产物 + `cis-runs` + LD）**：
   - 采用 GCTA MLMA-LOCO（并用 GEMMA 交叉验证，基因组膨胀系数 λ≈1.01–1.04），受限于单表型原始扫描约 **417 MB**，采用**三层分层存储**（`research/data-audit.md` §7）：
     1. 分箱索引 `*.{50kb,100kb,1mb}.bins.parquet`（`min_p`、`lead_snp`、`beta`、`se`、`maf`、`n_bin`、`n_tested_bin`），强制标注 `coverage=scan_summary` 与 `aggregation=min_p`；
     2. p 值分布诊断 `*.phist.json`（1,000 桶直方图、101 分位点、λGC、Bonferroni 阈值、显式 `permutation_status=not_run`）；
     3. 白名单全扫描 `*.loco.parquet`；若仅留存显著子集（如 `p < 1e-4`），`coverage` 必须标为 `significant_only`，严禁画成全基因组 Manhattan/QQ。
   - **cis-eQTL 归档**（`docs/adr/0032-cis-eqtl-scan-readback.md`、`pipeline/cis_association.py`）：单基因 TSS ± 1 Mb 使用全 GRM 标准 MLMA，独立不可变目录按 `run_id` 与原始输出 `output_sha256` 封存，记录 `reference_assembly`、`chr`、`tss`、`window`、`tested_range`、`n_eff`，不覆写主登记库。
   - **LD 计算**（`pipeline/ld.py`）：直接在按染色体转置分片的 0/1/2 剂量 Parquet（`variants × materials`，`int8` + `zstd`，NULL 表示缺失，`pipeline/genotype.py`）上计算两两完整观测的 Pearson $r^2$，不做插补。
5. **外部报告来源隔离存储（LINEAR 来源报告）**：
   - 外部提供的两份 `modelLINEAR_GWAS_Result_{LN,NN}.xls`（实际为 6 列 TSV：`snps`/`gene`/`statistic`/`pvalue`/`FDR`/`beta`）包含 **LN 63,415,213 行（30,072 基因）与 NN 57,559,747 行（29,897 基因）**，落盘为按来源哈希与条件命名的独立不可变 DuckDB（合计约 **8.4 GB**），通过原子指针文件发布（`docs/linear-associations.md`、`docs/adr/0018-reported-linear-associations.md`）。
   - 核心科学语义约束：保留全部原始重复/冲突行（用 `source_row` 与 `pair_rows` 标记，不静默去重）；`coverage=reported_only`；`reported_fdr` 与项目 BH q 严格区分；未提供的模型、样本量、检验总数、参考基因组、等位基因与校正家族均显式写 `null` 并列于 `missing[]`。
6. **外部功能注释、预测分表与科学治理溯源**：
   - **外部注释隔离与覆盖率核验**（`pipeline/annotations.py`）：引入 Maize GAMER GAF（GO 注释，DOI `10.7946/P2M925`）、MaizeGDB Gramene 4.0（`locus_symbol`、`locus_name`、`gene_products`、`canonical_transcript`、`uniprot_acc`）及 Ensembl Plants release 50 GFF3（`biotype`、`description`、坐标），并在 `annotation_provenance`（URL、SHA-256、抓取日期、许可证）与 `annotation_coverage` 中记录匹配率。
   - **预测与实测严格分表**：代谢物三级分类浅层随机森林预测落于独立表 `metabolite_prediction` + `model_card`，不污染 340 条人工/词典标注（`pipeline/classify.py`）；序列先验打分（DNA 语言模型）强制带 `prior_only=true`，明确不得作为独立科学证据（`GLOSSARY.md` §序列先验）。
   - **版本与治理字段**：`dataset_version`（`dsYYYYMMDD.N` + `source_manifest_sha256`）、`file_provenance`（含 `material_seq_sha256`）、`modality_overview`（对外数字唯一事实源）、`coverage` 闭集枚举（`full_scan` / `scan_summary` / `significant_only` / `reported_only` / `not_recorded`）、以及 `threshold_provenance` 三态闭集（`pre_registered` / `post_hoc` / `not_recorded`，缺失一律读作 `not_recorded`，`docs/adr/0017-threshold-provenance.md`）。

### 1.4 植物多组学共性模型 vs 玉米（B73）特有元数据拆解

| 维度 | 植物多组学共性模型（应进入通用数据包契约） | 玉米（B73 v4）样本特有元数据（必须数据化、禁硬编码） |
|---|---|---|
| **物种与参考基因组** | 多物种/多参考版本声明（`taxon_id`、`assembly_id`、`annotation_version`、序列长度表） | `Zea mays`、`B73 RefGen v4`、`chr1`–`chr10` 固定 10 条染色体长度常量（`pipeline/cis_association.py:19-22`） |
| **实体标识与别名** | 主标识 + 多命名空间交叉引用表（支持历史版本、同义词、符号、本体 ID、跨库 ID） | `Zm00001d[0-9]+` 正则硬校验（`cis_association.py:17`）、`GRMZM5G*` 遗留前缀、`zma-MIR*` miRNA 规则 |
| **变异位点标识与编码** | 任意 `seq_id` + 1-based 物理坐标 + 等位基因编码模式（`vcf_ref_alt` vs `dosage_placeholder`） | `chr([1-9]\|10)_[1-9][0-9]*` 正则校验（`linear_associations.py:112`）、无 REF/ALT 字母的 0/1/2 矩阵 |
| **实验设计与条件** | 任意条件集合（单条件、双条件配对、多梯度、时序、多环境）与显式声明的对照公式 | 写死的 `ln` / `nn` / `paired_response` 枚举与宽表列（`valid_expr_ln`、`in_ln`、`in_nn`、`material_delta.{ln,nn}`） |
| **样本群体与可用性** | 样本注册表 + 归一化「样本 × 模态 × 条件」可用性矩阵 + 样本身份依据标记（显式 ID / 行序假设） | 固定样本数 `239`（`n_eff <= 239`、`r001..r239` 列名）与 4 个固定模态布尔列 |
| **表型与模态目录** | 可扩展多模态（转录、代谢、蛋白、表观、微生物、任意器官/农艺表型）+ 量纲隔离与 `condition_invariant` 标记 | 把表型表命名为 `root_trait`、将 `gene`/`metabolite`/`microbe`/`root_trait`/`variant` 固化为 5 类实体 |
| **外部注释体系** | 通用本体/功能注释表（GO/PO/TO/KEGG/Plant Reactome/InterPro/UniProt）+ 来源哈希与覆盖率表 | 专用表名 `annotation_gamer`、`annotation_maizegdb`、`annotation_ensembl50` |
| **统计证据与溯源** | 统一 `evidence_edge`、三层 GWAS 摘要、隔离的 `reported_only` 来源、独立预测表与 `model_card`、闭集 `coverage` / `threshold_provenance` / `missing[]` | 具体方法字符串（如 GCTA 1.95.4 试点配置）与 `ds20261017.0` 具体版本实例 |

---

## 二、主流植物公开数据库形态与跨物种扩展差异点

本节核查 Ensembl Plants、Gramene、Phytozome（JGI v13）、MaizeGDB、TAIR/Araport、RAP-DB/MSU RGAP、IWGSC/URGI 小麦与 SoyBase/LIS 大豆等一级官方文档，以及 Planteome、Crop Ontology、MIAPPE 与代谢组学国际标准（ChEBI/ClassyFire/RefMet/MetaboLights/Metabolomics Workbench）。

### 2.1 主流植物基因组/多组学公开库对照总览

| 数据库 / 机构 | 覆盖范围与核心定位 | 参考组装与注释代表版本 | 典型基因 ID 形态 | 主要批量下载与查询格式 |
|---|---|---|---|---|
| **Ensembl Plants**（EMBL-EBI）<br>`https://plants.ensembl.org`<br>`https://ftp.ebi.ac.uk/ensemblgenomes/pub/plants/` | 泛植物统一参考库与比较基因组中枢（Compara），涵盖二倍体与复杂多倍体作物 | 按 release 编号（如 release-50/60）发布物种组装与注释；保留历史 release FTP 归档 | 沿用各社区规范 ID（`AT1G...`、`Os01g...`、`Zm00001eb...`、`TraesCS...`、`GLYMA_...`） | FTP：`FASTA`、`GFF3`、`GTF`、`VCF`、`MySQL dumps (.sql.gz)`、Compara `TSV`、MAF/EMF；查询：BioMart、REST API；**不原生分发 Parquet/SQLite** |
| **Gramene**（CSHL/OSU 等）<br>`https://www.gramene.org`<br>`https://plantreactome.gramene.org` | 与 Ensembl Plants 共享基因组底座，侧重比较基因组、代谢通路（Plant Reactome）与本体整合 | 同步 Ensembl Plants 组装版本；Plant Reactome 以水稻为人工策展基准并经直系同源投影至 100+ 植物 | 同 Ensembl Plants；整合 GO、PO、TO、ChEBI、Plant Reactome ID | 同 Ensembl Plants FTP/rsync/Globus、Gramene Mart（BioMart）、Plant Reactome 导出与 Expression Atlas 叠加 |
| **Phytozome**（DOE JGI v13）<br>`https://phytozome-next.jgi.doe.gov`<br>`https://data.jgi.doe.gov` | 面向全绿色植物谱系的统一重注释与基因家族库 | 每物种显式双版本：`{Species}_{GenomeID}_{Assembly}.{Annotation}`（如 `Gmax_508_Wm82.a4.v1`） | 保留社区 Locus ID 并附带稳定内部 **`PACid`**（Plant Annotation Consortium transcript/peptide ID） | JGI Data Portal 批量打包：`FASTA`、`GFF3`（`gene_exons.gff3.gz`）、功能注释 `annotation_info.txt`、InParanoid-DIAMOND 直系同源表；查询：PhytoMine（InterMine REST）、BioMart |
| **MaizeGDB**（USDA-ARS）<br>`https://www.maizegdb.org`<br>`https://download.maizegdb.org` | 玉米群体、泛基因组（26 个 NAM 亲本）与功能基因注释权威库 | B73 `AGPv2/v3` → `Zm-B73-REFERENCE-GRAMENE-4.0`（v4）→ `Zm-B73-REFERENCE-NAM-5.0`（v5）及 25 个 NAM 组装 | v2/v3：`GRMZM2G...`；v4：`Zm00001d...`；v5：`Zm00001eb...`；其他 NAM 品系：`Zm00018ab`（B97）、`Zm00014a`（Mo17）、`Zm00004ab`（W22）等 | HTTP/FTP 批量下载：`FASTA`（含 `.fai`）、`GFF3`、跨版本/泛基因对应表、qTeller 表达矩阵、MaizeMine |
| **TAIR / Araport11**（拟南芥）<br>`https://www.arabidopsis.org` | 拟南芥（*Arabidopsis thaliana* Col-0）模式植物标准基因与文献功能库 | **组装与注释解耦**：物理序列组装为 **`TAIR10`**，基因注释主流为 **`Araport11`**（持续修订） | AGI 位点规范：`AT[1-5]G\d{5}`（核染色体）、**`ATCG`**（叶绿体）、**`ATMG`**（线粒体）；剪接变体加 `.1`/`.2` | `GFF3`（`Araport11_GFF3_genes_transposons.gff.gz`）、`FASTA`、`GAF`（GO/PO）、平面 TSV 注释与别名表 |
| **RAP-DB & MSU RGAP**（水稻）<br>`https://rapdb.dna.naro.go.jp`<br>`https://rice.uga.edu` | 粳稻日本晴（*Oryza sativa* Japonica cv. Nipponbare）**双轨平行注释体系** | 两者共享同一底层组装 **`Os-Nipponbare-Reference-IRGSP-1.0`**，但各自维护独立预测与手工策展基因集（RAP vs RGAP Release 7） | RAP-DB：`Os01g0100100`（转录本 `Os01t...`）；MSU/RGAP：`LOC_Os01g01010`（转录本 `.1`） | 各自提供 `GFF3`、`FASTA`、功能描述 TSV；RAP-DB 提供官方 **RAP ↔ MSU/RGAP 批量 ID 映射表**（多对多非严格 1:1） |
| **IWGSC / URGI**（六倍体小麦）<br>`https://www.wheatgenome.org`<br>`https://wheat-urgi.versailles.inrae.fr` | 异源六倍体普通小麦（*Triticum aestivum* cv. Chinese Spring，2n=6x=42，AABBDD） | `IWGSC RefSeq v1.0/v1.1` → `RefSeq v2.1`（长读长与光学图谱重排校正约 10% 组装区域） | `TraesCS{1-7}{A\|B\|D\|U}{01\|02\|03}G{6位数字}[LC]`；`01`=v1.0、`02`=v1.1/v1.2、`03`=v2.1；`U`/`chrUn`=未锚定；后缀 `LC`=低置信度 | `GFF3`（通常分 **HC 高置信度**与 **LC 低置信度**文件）、`FASTA`、v1.1↔v2.1 ID 映射表；Ensembl Plants 同步提供 Compara `homoeolog` 表 |
| **SoyBase / LIS**（大豆）<br>`https://www.soybase.org`<br>`https://legumeinfo.org` | 古四倍体大豆（*Glycine max* cv. Williams 82，2n=40）及豆科比较基因组库 | `Glyma1.01`（a1.v1）→ `Wm82.a2.v1` → `Wm82.a4.v1` → `Wm82.a6.v1`（PacBio HiFi 近无间隙单倍型参考） | 现代规范：`Glyma.{01-20}G\d{6}` 与未锚定 `Glyma.U...`（GFF3 中带 `.Wm82.a4.v1` 后缀及 `ancestorIdentifier`）；旧版 `Glyma01g00210` | SoyBase Data Store / LIS / JGI：`GFF3`、`FASTA`、QTL/GWAS 汇总表、豆科基因家族与共线性表 |

### 2.2 七大跨物种本质差异与对数据包契约的硬约束

#### 1. 基因 ID 规范的异质性与同物种多轨制
- **无全局统一的正则形态**：拟南芥（`AT1G01010`、`ATCG00020`、`ATMG00010`）、水稻双轨（`Os01g0100100` vs `LOC_Os01g01010`）、玉米多代与泛基因组（`GRMZM2G...` / `Zm00001d...` / `Zm00001eb...` / `Zm00018ab...`）、小麦版本与置信度编码（`TraesCS2A03G...` / `TraesCSU02G...LC`）、大豆（`Glyma.01G000100` / `Glyma.U...`）及非编码 RNA（`zma-MIR*`）的语法完全不同。
- **同一组装上的双轨非 1:1 冲突**：水稻 RAP-DB 与 MSU RGAP 虽同属 `IRGSP-1.0`，但因预测管线差异存在基因拆分、合并与单侧独有模型，转换表本质上是 **N:M 映射**，不能假设单基因总存在唯一标准 ID。
- **玉米与多品系泛基因组常态化**：MaizeGDB 官方命名规范（`Zm[5位基因组号][组装字母][注释字母][序号]`）已将**品系/单倍型编码**内嵌于基因 ID；未来跨自交系/泛基因组分析必须把 `assembly_id` 与 `id_scheme` 作为显式元数据，而非硬编码单品系正则。

#### 2. 参考基因组组装版本与基因注释版本解耦
- **两层版本号独立演化**：拟南芥 `TAIR10`（组装）对应 `Araport11`（注释）；水稻 `IRGSP-1.0`（组装）对应 `RAP-DB` 持续更新与 `MSU Release 7`（注释）；小麦 `RefSeq v1.0` 对应 `v1.1`（`02G`）注释而 `RefSeq v2.1` 对应 `03G` 注释；大豆 Williams 82 已从 `a2.v1` 演进至 `a4.v1`、`a6.v1`。
- **坐标不可跨组装混用**：正如本机玉米数据审计与 `research/stage1/public-data-feasibility.md` 实证，Kremling 表达矩阵为 AGPv3（`GRMZM`）而本地样本集为 AGPv4（`Zm00001d`），跨版本关联必须先经版本映射或坐标 liftover；任何基因坐标、SNP 坐标、cis-eQTL 窗口都必须绑定 `(assembly_id, annotation_version)` 二元组。

#### 3. 多倍体、亚基因组、细胞器与未锚定序列坐标系
- **染色体标识不能假设为整数 `1..N`**：
  - 六倍体小麦含 21 条核染色体（`1A`–`7A`、`1B`–`7B`、`1D`–`7D`）+ 未锚定集合（`Un` / `chrUn`），且单基因常以 A/B/D **部分同源三联体（homoeolog triad, 1:1:1）**共表达或发生亚基因组表达偏倚；
  - 大豆为古多倍体（保留大量全基因组复制旁系同源区块），染色体以 `Gm01`–`Gm20`（或 `Chr01`–`Chr20`）+ 未锚定 scaffold 命名；
  - 拟南芥常规全转录组包含叶绿体（`ChrC`/`Pt`，`ATCG*`）与线粒体（`ChrM`/`Mt`，`ATMG*`）；
  - 不同数据库对同一染色体还存在前缀差异（`1` vs `chr1` vs `Chr01` vs `Gm01`）。
- **契约约束**：坐标系主键必须为字符串 `seq_id`，并配属 `contig_sequence` 字典显式声明 `canonical_name`、`subgenome`（可空）、`molecule_type`（`nuclear | chloroplast | mitochondrial | unanchored`）与 `length_bp`；GWAS 分箱、Manhattan 排序与 cis 窗口校验一律读取该表，不得再硬编码 `chr <= 10` 或 B73 长度元组。

#### 4. 基因结构注释（GFF3 / GTF）与置信度分层
- **GFF3 是植物公开库的事实标准**（覆盖 Ensembl Plants、Gramene、Phytozome、MaizeGDB、TAIR/Araport、RAP-DB/RGAP、IWGSC、SoyBase），以 `ID`/`Parent` 表达 `gene → mRNA → exon/CDS/UTR` 多剪接体层级；Ensembl Plants 同时提供 GTF 便于 RNA-seq 定量工具读取。
- **第 9 列属性键无跨库统一规范**：Ensembl 使用 `gene_id` / `biotype` / `description`，Phytozome 含 `PACid` 与 `ancestorIdentifier`，小麦 IWGSC 区分 `HC`（~10–11 万高置信基因）与 `LC`（低置信/转座子片段），拟南芥/玉米常含转座子与 ncRNA/miRNA。数据包需在 `gene_feature` 中提供统一的 `biotype`、`confidence_tier`（`HC | LC | canonical | not_recorded`）与 `canonical_transcript`，同时保留源属性追溯。

#### 5. 跨物种直系同源、亚基因组部分同源与泛基因映射
- **Ensembl Compara** 通过 FTP 批量提供 TSV 同源表（`/pub/plants/release-XX/tsv/ensembl-compara/homologies/`），核心枚举覆盖 `ortholog_one2one`、`ortholog_one2many`、`ortholog_many2many`、`within_species_paralog` 与多倍体专用的 **`homoeolog_one2one`**（及多拷贝 homoeolog），并附带置信指标 `perc_id`（蛋白序列一致度）、`goc_score`（Gene Order Conservation 局部共线性得分）与 `wga_coverage`（全基因组比对覆盖率）。
- **Phytozome** 提供基于 InParanoid-DIAMOND 的成对直系/旁系同源表及 PhytoMine 基因家族查询；**MaizeGDB** 提供跨 NAM 品系的共线性泛基因（pan-gene）簇；**Plant Reactome** 则依赖水稻人工策展通路向其他植物做同源投影。
- **契约约束**：多倍体与跨物种分析的核心是 **N:M 有向/成组同源关系表**（`gene_homology`），同时携带关系类型、分组 ID（triad / pan-gene / orthogroup）及共线性/序列证据分值，绝不能在基因主表上用单列 `arabidopsis_ortholog` 强行 1:1 拍平。

#### 6. 代谢物与表型/实验条件的标准化本体体系
- **表型与实验条件（Planteome + Crop Ontology + MIAPPE）**：
  - **Planteome** 生态以 **Plant Ontology（PO）** 描述解剖部位与发育阶段、**Plant Trait Ontology（TO）** 描述植物性状概念、**Plant Experimental Conditions Ontology（PECO）** 描述胁迫/养分/环境处理（如低氮胁迫处理）。
  - **Crop Ontology（CO）** 定义了作物观测变量三元组 **`Variable = Trait + Method + Scale`**（区分同一性状在不同成像平台如 REST/DIRT 或手工测量下的口径差异）。
  - **MIAPPE**（Minimum Information About a Plant Phenotyping Experiment）定义了植物表型试验最小元数据模型，落盘格式常用 **ISA-Tab**，程序化交换协议为 **BrAPI**。
- **代谢物标识、化学本体与鉴定置信度（MSI 1–4 级）**：
  - **Metabolomics Standards Initiative（MSI）** 将代谢物鉴定严格划分为 4 级：**Level 1**（真实标准品同条件下 RT + 精确质量 + MS² 确证）、**Level 2**（谱图库/文献推定注释）、**Level 3**（化学大类推定，如 ClassyFire）、**Level 4**（未知特征，仅有 m/z 与 RT，如本机玉米样本的 `M*T*` 特征）。
  - 跨库化学锚点包括 **ChEBI**（生物小分子本体）、**InChIKey**（27 位结构指纹，前 14 位连通性层可用于异构体归并）、**ClassyFire（ChemOnt）**（Kingdom / Superclass / Class / Subclass 四级自动分类——玉米样本中的 `super_class/class/sub_class` 即对应此层级）与 **RefMet**（Metabolomics Workbench 维护的代谢物共识命名词典）。
  - 公开代谢组库中，**MetaboLights**（EMBL-EBI）分发 **ISA-Tab + MAF（Metabolite Assignment File）TSV**，**Metabolomics Workbench**（UCSD）分发 **mwTab / JSON**，HUPO-PSI 推进统一表格格式 **mzTab-M**。
  - **契约约束**：植物代谢组表必须把「质谱物理特征身份（`mz`、`rt`、`ion_mode`、`adduct`）」与「化学结构注释（`msi_level`、`chebi_id`、`inchikey`、`classyfire_*`）」分层表示，避免将 Level 3/4 非靶向特征误当作 Level 1 确证化合物跨研究直接按名称拼接（参见 `research/stage1/public-data-feasibility.md` 的实证教训）。

#### 7. 公开库批量分发形态 vs 本地离线只读查询需求
- 经核查，Ensembl Plants、Gramene、Phytozome、MaizeGDB、TAIR/Araport、RAP-DB/RGAP、IWGSC 与 SoyBase 的主流批量下载格式均为 **FASTA + GFF3/GTF + VCF + TSV/GAF + MySQL dumps（Ensembl）+ ISA-Tab/mwTab**；**主流植物公开库目前普遍不原生提供 DuckDB、SQLite 或 Apache Parquet 分发包**。
- 这决定了 Phytory 植物多组学**领域数据包**的架构定位：它不是公开 FTP 目录的原始镜像，而是经过离线确定性 ETL 编译、标准化清单封装与 SHA-256 封印的**本地只读分析数据包（DuckDB 目录表 + Parquet 宽矩阵/分片 + JSON 摘要与清单）**，从而同时承接科研团队私有实测数据（如玉米 239 份自交系）与从上述公开库编译生成的离线参考包。

---

## 三、物种无关离线只读「领域数据包」最小契约提案

本契约直接对接 Phytory 现行 `ADR-0008`（本地最小领域包内核）、`ADR-0016`（双模式工作台与**工作区报表台**只读报表）及底座 `apps/desktop/src/domain-packs/pack-manager.mjs`（`validateDatasetRequirement`）与 `manifest-validator.mjs`（`dataRequirements[]`）。

### 3.1 与 Phytory 现行底座校验边界的精确对齐（供 #151 重点注意）

审阅 Phytory 底座 `apps/desktop/src/domain-packs/pack-manager.mjs`（lines 219–310）发现，宿主在执行**数据集绑定**校验时已原生支持以下机制：

1. 检查目录存在、非符号链接、禁止路径穿越；
2. 校验**领域包** `manifest.json` 中 `dataRequirements[].requiredFiles` 声明的相对路径文件存在；
3. 读取 `versionFile`（默认为 **`dataset.json`**）中的顶级字段 **`schemaVersion`**，并与 `expectedSchemaVersion` 做字符串精确比对；
4. 可选校验 `dataRequirements[].checksums`。

**关键架构发现（给下游 #151 的硬建议）**：
- **切勿在「领域包」`manifest.json` 中填写具体数据集的 `checksums`**：一旦把具体文件 SHA-256 写进能力包清单，能力包就只能绑定唯一一份固定数据文件，违背「一份植物多组学**领域包**可切换绑定玉米/水稻/拟南芥/小麦等任意合规**领域数据包**」的解耦原则。完整性哈希应由每个**领域数据包**自带 `integrity.sha256`（与 `dataset.json` 绑定），在**数据集绑定**及 sidecar 启动打开只读库前由校验逻辑核验。
- **`schemaVersion` 应采用粗粒度主版本标识**（如 `"plant-omics-dataset/1"`）：因现行 `pack-manager.mjs` 对 `expectedSchemaVersion` 执行精确字符串相等检查（非 semver range），将主契约版本固定在 `schemaVersion`，而把向后兼容的小版本与可选能力矩阵放在 `schemaMinorVersion` 与 `capabilities` 中，可避免每增补一种可选表就破坏宿主校验。
- **`requiredFiles` 仅声明最小必选骨架**：`["dataset.json", "integrity.sha256", "catalog.duckdb"]`。具体哪些模态矩阵、变异分片、GWAS 摘要、外部报告存在，由 `dataset.json` 的 `artifacts` 与 `capabilities` 声明，sidecar 与**预设报表**按需启用或降级提示。

### 3.2 物理目录布局与 `dataset.json` 最小通用元数据清单

```text
<dataset-root>/
├── dataset.json                 # 必选：数据包身份、物种/组装/模态/条件声明与文件索引（含 schemaVersion）
├── integrity.sha256             # 必选：除自身外数据包内全部相对路径文件的 SHA-256 清单
├── catalog.duckdb               # 必选：只读结构化目录、实体注册、交叉引用、统计证据与溯源表
├── matrices/                    # 可选：按模态/条件拆分的定量矩阵 Parquet（严格隔离量纲）
│   └── <modality>/<condition_id>.parquet
├── variants/                    # 可选：按组装与序列名（seq_id）分片的转置基因型 Parquet（int8 + zstd）
│   └── <assembly_id>/<seq_id>.parquet
├── gwas/                        # 可选：三层 GWAS 摘要与 cis-eQTL 不可变归档
│   ├── summary/<condition_id>/<entity_type>/<entity_id>.{50kb,100kb,1mb}.bins.parquet
│   ├── summary/<condition_id>/<entity_type>/<entity_id>.phist.json
│   └── cis-runs/<run_id>/...
└── reported/                    # 可选：与主证据库严格隔离的外部报告只读 DuckDB（如 LINEAR）
    └── <source_id>/<condition_id>.json  # 指向不可变 .duckdb 文件
```

**`dataset.json` 最小通用元数据字段契约**：

| 字段路径 | 类型 / 约束 | 语义与多物种作用 |
|---|---|---|
| `schemaVersion` | string（必选，固定主版本如 `"plant-omics-dataset/1"`） | 直接对接 Phytory `pack-manager.mjs` 的 `expectedSchemaVersion` 门禁 |
| `schemaMinorVersion` | string（必选，如 `"1.0"`） | 标识加法式可选字段/表演进，供 sidecar 能力探测 |
| `datasetId` / `datasetVersion` | string（必选，如 `"maize-root-n-239"` / `"ds20261017.0"`） | 全局数据集标识与不可变数据版本；所有查询结果、图表与**预设报表**强制回带 |
| `createdAt` / `license` / `citation` | string / object（必选，未知显式写 `"not_recorded"`） | 学术复现与合规边界 |
| `organisms[]` | array（必选，≥1 项） | 每项含 `taxonId`（NCBI Taxonomy，如 `4577` 玉米、`3702` 拟南芥、`39947` 粳稻、`4565` 小麦、`3847` 大豆）、`scientificName`、`commonName`、`ploidy`（如 `2x`/`6x`/`paleo-4x`）、`subgenomes[]`（如 `["A","B","D"]` 或 `[]`） |
| `assemblies[]` | array（必选，≥1 项；纯表型/代谢包可为空数组 `[]`） | 每项含 `assemblyId`、`taxonId`、`accession`（INSDC/RefSeq，可 `not_recorded`）、`cultivar`、`annotationVersion`、`idSchemes[]`（如 `["Zm00001d", "GRMZM5G"]` 或 `["RAP-DB", "MSU-RGAP7"]`） |
| `conditions[]` | array（必选） | 取代写死的 `ln`/`nn`：每项含 `conditionId`、`label`、`role`（`treatment \| control \| baseline \| environment \| timepoint`）、`pecoId`（可选 PECO 本体号）、`metadata`（未知显式 `not_recorded`） |
| `contrasts[]` | array（可选） | 取代写死的 `paired_response`：每项含 `contrastId`、`label`、`numeratorConditionId`、`denominatorConditionId`、`paired`（boolean）、`transformRule` |
| `modalities[]` | array（必选） | 每项含 `modality`（`expression \| metabolome \| microbiome \| phenome \| proteome \| epigenome \| genotype`）、`entityType`、`scaleDescription`、`unit`、`missingSemantics`、`entityCount`、`validSampleCounts`（按条件） |
| `capabilities` | object（必选布尔矩阵） | 声明数据包当前启用的只读查询面：`hasMatrices`、`hasGenotype`、`hasEvidenceEdges`、`hasConditionContrasts`、`hasModules`、`hasGwasSummary`、`hasCisEqtl`、`hasReportedSources`、`hasGeneAnnotations`、`hasOrthology`、`hasPredictions`；决定**工作区报表台**哪些**预设报表**与工具可用 |
| `artifacts` | object（必选相对路径表） | 指向 `catalogDb`（`"catalog.duckdb"`）及各可选目录/文件，禁止绝对路径或 `..` |
| `dataQualityNotices[]` | array（可选但强烈建议） | 结构化声明已知局限（如 `code: "DQ-1"` 样本行序假设、`code: "DQ-11"` 9 个条件不变表型、`alleleCoding: "dosage_placeholder"`、`coverageGaps: ["benzoxazinoids: HBOA only"]`），供刹车 1 **确定性门禁**与 Agent 回答显式引用 |

### 3.3 `catalog.duckdb` 逻辑只读表契约（核心必选 vs 可选能力层）

#### Tier 0：核心必选表（任何合规植物多组学**领域数据包**必须具备）

| 表名 | 主键 / 关键列 | 相比旧玉米模型的去硬编码改造 |
|---|---|---|
| `dataset_meta` | `key VARCHAR PRIMARY KEY, value_json VARCHAR` | 存储与 `dataset.json` 一致的 `dataset_id`、`dataset_version`、`source_manifest_sha256`、`pipeline_ref`、`created_at` |
| `file_provenance` | `file_key PK, rel_path, role, sha256, bytes, row_count, feature_count, sample_seq_sha256, note` | 固化原始/编译产物字节指纹与样本序哈希 |
| `genome_assembly` | `assembly_id PK, taxon_id, scientific_name, cultivar, assembly_version, annotation_version, accession, ploidy, source_url, license` | 支持同物种多版本（v4/v5）及跨物种多组装共存 |
| `contig_sequence` | `(assembly_id, seq_id) PK, canonical_name, subgenome, molecule_type, length_bp, ordinal` | **消除 `chr1..chr10` 整数假设**；原生支持小麦 `1A..7D`/`chrUn`、大豆 `Gm01..Gm20`、拟南芥 `ChrC`/`ChrM` |
| `experimental_condition` | `condition_id PK, label, role, peco_id, baseline_condition_id, contrast_formula, is_derived BOOLEAN, metadata_json` | **消除 `ln`/`nn`/`paired_response` 写死枚举**；支持单条件、双条件配对、多处理梯度与时序 |
| `sample_material` | `material_id PK, row_index, taxon_id, accession_xref, population, panel_name, identity_basis` | `identity_basis` 区分 `explicit_id` 与 `row_order_assumed`（透明化 `DQ-1`），不写死 239 样本 |
| `sample_availability` | `(material_id, modality, condition_id) PK, is_valid BOOLEAN, non_missing_features INTEGER, total_features INTEGER` | **替代 `material_modality` 宽表 8 个固定列**，支持任意数量模态与条件 |
| `modality_summary` | `(modality, condition_id) PK, entity_type, entity_count, valid_sample_count, scale_type, scale_note, missing_note, dataset_version` | 单一事实源（Single Source of Truth），支撑**预设报表**总览与口径校验 |
| `entity_catalog` | `(entity_type, entity_id) PK, taxon_id, assembly_id, display_name, subtype, status, metadata_json` | 统一实体入口（支持 `gene`/`metabolite`/`phenotype_trait`/`microbe`/`variant`/`protein` 等开放扩展） |
| `entity_xref` | `(entity_type, entity_id, id_scheme, external_id) PK, relationship_type, source_key` | **核心跨库桥接表**：承载 `Zm00001d↔Zm00001eb↔GRMZM2G`、`RAP↔MSU`（N:M）、`AT1G↔Symbol`、`M*T*↔ChEBI/InChIKey`、`Trait↔TO/CO` |

#### Tier 1：模态特征字典表（按 `modalities[]` 按需存在）

| 表名 | 关键列 | 科学语义保障 |
|---|---|---|
| `gene_feature` | `gene_id PK, assembly_id, seq_id, start_bp, end_bp, strand, subgenome, biotype, confidence_tier, canonical_transcript, symbol, description` | 覆盖 `mRNA/miRNA/lncRNA`、小麦 `HC/LC`、亚基因组标记与任意参考坐标 |
| `metabolite_feature` | `metab_id PK, feature_type, mz, rt, ion_mode, adduct, msi_level, compound_name, chebi_id, inchikey, refmet_name, classyfire_kingdom, classyfire_superclass, classyfire_class, classyfire_subclass, annotation_status` | 严格分离质谱物理特征坐标与化学注释置信度（MSI 1–4）；`annotation_status` 区分 `curated`/`unclassified`（绝不混入模型预测） |
| `phenotype_trait` | `trait_id PK, name_en, name_local, organ_po_id, trait_to_id, crop_ontology_var_id, platform_method, unit, scale_type, allows_negative BOOLEAN, condition_invariant BOOLEAN, note` | **泛化旧 `root_trait`** 至任意器官/农艺/生理表型；用 `condition_invariant` 显式标记 `DQ-11` 类固有属性 |
| `microbe_taxon` | `asv_id PK, marker_gene, kingdom, phylum, class, "order", family, genus, species, is_compositional BOOLEAN` | 支持根际/叶际微生物组，显式标明计数绝对丰度 vs 组成型相对丰度 |
| `feature_prediction` & `model_card` | `feature_prediction(entity_type, entity_id, task, level, pred_label, confidence, probability_json, model_id, dataset_version)`；`model_card(model_id PK, task, model, features, metrics_json, train_n, ...)` | 延续**实测/策展标注与模型预测严格分表**原则 |

#### Tier 2：统计证据、遗传关联与外部报告层（按 `capabilities` 按需存在）

| 表 / 产物 | 关键列 / 文件结构 | 科学治理与去硬编码要点 |
|---|---|---|
| `condition_contrast_result` | `(contrast_id, entity_type, entity_id) PK, n_eff, effect_name, effect_value, test, p_raw, p_adj, fdr_family, method, analysis_id, dataset_version` | 泛化 `paired_results`，支持任意声明的 `contrast_id` 与非配对/配对检验 |
| `sample_contrast_delta` | `(contrast_id, entity_type, entity_id, material_id) PK, value_a, value_b, delta, dataset_version` | 泛化 `material_delta`，消除 `ln`/`nn` 固定列名 |
| `evidence_edge` | `edge_id PK, edge_type, src_type, src_id, dst_type, dst_id, condition_id, mediator_type, mediator_id, stat_name, stat_value, ci_low, ci_high, aux_value, p_raw, p_adj, n_eff, direction, method, fdr_family, coverage, threshold_provenance, analysis_id, dataset_version` | 统一承载 `assoc`、`mediation`、`gwas`、`eqtl` 等统计边；原生保留中介节点 `mediator_*`、置信区间、`coverage` 闭集与 `threshold_provenance` 闭集 |
| `coexpression_module` & `module_membership` | `coexpression_module(module_id PK, modality, condition_id, n_members, n_samples, soft_power, scale_free_r2, hub_entity_id, hub_kme, eigengene_var_explained, is_grey, stability_status, method, analysis_id, dataset_version)`；`module_membership((module_id, entity_id) PK, kme, is_hub, stability_verdict)` | 将模块成员与稳健性审计规范化，不再把模块塞进 `edges` 的临时拓展列 |
| `gwas_run` & 三层产物 | `gwas_run((entity_type, entity_id, condition_id, analysis_source) PK, assembly_id, n_eff, n_tested, maf_min, call_rate_min, lambda_gc, coverage, allele_coding, summary_rel_path, phist_rel_path, full_rel_path, source_sha256, dataset_version)` | 强制记录 `assembly_id`、`coverage` 与 `allele_coding`；分箱 Parquet 内使用字符串 `seq_id`；`significant_only` 禁止标成 Manhattan |
| `cis_scan_run` | `run_id PK, entity_type, entity_id, condition_id, assembly_id, seq_id, anchor_bp, window_start_bp, window_end_bp, tested_start_bp, tested_end_bp, n_tested, n_eff, method, output_sha256, artifacts_rel_dir, dataset_version` | 坐标越界校验改为查 `contig_sequence.length_bp`，零 B73 常量 |
| `reported_source_registry` + 隔离 DuckDB | `source_id PK, condition_id, artifact_rel_path, source_filename, source_sha256, coverage='reported_only', duplicate_policy, missing_fields_json, notice, dataset_version` | 保留外部报告（如 LINEAR）与主证据库的物理隔离；保留 `source_row`、`pair_rows` 与 `reported_fdr` 原义 |

#### Tier 3：通用功能注释与跨物种比较层（按 `capabilities` 按需存在）

| 表名 | 关键列 | 作用 |
|---|---|---|
| `functional_annotation` | `(entity_type, entity_id, ontology_system, term_id, source_key) PK, term_name, aspect, evidence_code, score, assigned_by` | 统一承载 GO（GAMER/TAIR/Ensembl）、PO、TO、KEGG、Plant Reactome、InterPro/PFAM，**取代物种硬编码注释表名** |
| `annotation_provenance` & `annotation_coverage` | `source_key PK, url, sha256, fetched_at, license, version`；`annotation_coverage(source_key, modality, id_space_rate, annotation_rate, note)` | 强制可审计外部注释版本、许可证与覆盖率 |
| `gene_homology` | `(src_gene_id, src_assembly_id, dst_gene_id, dst_assembly_id, source_key) PK, homology_type, group_id, perc_id, goc_score, wga_coverage` | 承载 Ensembl Compara 直系同源（`ortholog_*`）、小麦亚基因组部分同源三联体（`homoeolog_*` + `group_id`）、Phytozome InParanoid 与 MaizeGDB 泛基因簇（`pan_gene_syntenic`） |

### 3.4 五大植物场景契约适配验证表

| 物种 / 场景 | `organisms` & `assemblies` | `contig_sequence` 样例 | `entity_xref` & `gene_feature` 适配 | `gene_homology` & 本体适配 |
|---|---|---|---|---|
| **玉米样本集（v1 实测）** | `taxonId: 4577`, `B73 RefGen v4` (`Zm00001d.2`) | `chr1`..`chr10` (`nuclear`, B73 v4 lengths) | `gene_feature` 收录 `Zm00001d*`/`GRMZM5G*`/`zma-MIR*`；`entity_xref` 映射 MaizeGDB 符号、UniProt 与 v5 `Zm00001eb*`；`phenotype_trait` 标 `condition_invariant=true` 覆盖 DQ-11 9 个性状 | `metabolite_feature` 写 `msi_level=4`（未确证）+ ClassyFire 三级；`functional_annotation` 收录 GAMER GO |
| **玉米泛基因组（NAM v5）** | `taxonId: 4577`, 多组装 `Zm-B73-REFERENCE-NAM-5.0` + 25 NAM | 同上，按 `assembly_id` 隔离各亲本染色体长度 | `idSchemes: ["Zm00001eb", "Zm00018ab", ...]` | `gene_homology` 用 `homology_type='pan_gene_syntenic'` + `group_id` 表达泛基因与 PAV |
| **拟南芥（TAIR10 / Araport11）** | `taxonId: 3702`, `assembly: TAIR10`, `annotation: Araport11` | `Chr1`..`Chr5` (`nuclear`), `ChrC` (`chloroplast`), `ChrM` (`mitochondrial`) | `gene_feature` 支持 `AT1G*`/`ATCG*`/`ATMG*`；`entity_xref` 映射 TAIR 基因符号与同义词 | `functional_annotation` 装载 TAIR GO/PO GAF；`gene_homology` 作为跨物种功能注释参照目标 |
| **水稻（IRGSP-1.0 双轨）** | `taxonId: 39947`, `IRGSP-1.0`（可挂 RAP-DB 与 MSU7 两套注释或以一为主、一为 xref） | `chr01`..`chr12` (`nuclear`) | 主表采用 `Os01g...` 或 `LOC_Os01g...`，`entity_xref` 完整承载官方 **N:M** `RAP↔MSU` 映射并标明 `relationship_type`（`1:1`/`1:many`/`split`） | Plant Reactome 基准通路通过 `functional_annotation(ontology_system='PlantReactome')` 接入 |
| **六倍体小麦（IWGSC RefSeq v2.1）** | `taxonId: 4565`, `ploidy: "6x"`, `subgenomes: ["A","B","D"]`, `IWGSC RefSeq v2.1` | `chr1A`..`chr7D`（带 `subgenome`）+ `chrUn`（`unanchored`） | `gene_feature.confidence_tier` 显式区分 `HC` vs `LC`；`entity_xref` 承载 `02G`（v1.1）↔ `03G`（v2.1）迁移映射 | `gene_homology` 用 `homology_type='homoeolog_one2one'` + `group_id` 表达 A/B/D 三联体，支持亚基因组表达偏倚分析 |
| **大豆（Williams 82 Wm82.a4/a6）** | `taxonId: 3847`, `ploidy: "paleo-4x"`, `Wm82.a4.v1` / `Wm82.a6.v1` | `Gm01`..`Gm20` (`nuclear`) + `unanchored` scaffolds | `gene_feature` 收录 `Glyma.01G*` 与 `Glyma.U*`；`entity_xref` 保留 `ancestorIdentifier`（`a1`/`a2` 历史 ID） | `gene_homology` 用 `within_species_paralog` + `goc_score` 表达古多倍体同源区块 |

---

## 四、面向下游架构票（#151 等）的关键建议与未决风险

1. **底座 `pack-manager.mjs` 与数据包自描述校验分工（给 #151）**：
   - **领域包** `manifest.json` 的 `dataRequirements[]` 仅声明槽位 ID（如 `plant-omics-core`）、`requiredFiles: ["dataset.json", "integrity.sha256", "catalog.duckdb"]` 与主版本 `expectedSchemaVersion: "plant-omics-dataset/1"`；**禁止**在能力包清单中写死具体数据集的 `checksums`。
   - 数据包内每个文件（含按需存在的 Parquet/JSON/隔离 DuckDB）的 SHA-256 应由数据包自身的 `integrity.sha256` 负责，在绑定/启动 sidecar 时一次性只读校验。
2. **多数据包槽位与参考库分离预留**：
   - 后续用户常同时需要「一份本地私有实验数据包（如 239 份玉米多组学矩阵与统计证据）」与「一份共享参考注释/同源数据包（如 Ensembl Plants Compara + GFF3 编译包）」。将 `dataRequirements[]` 设计为 1 个必选研究数据包槽位 + 1 个可选外部参考/同源槽位（`required: false`），即可在不把 GB 级跨物种参考库重复塞进每个实验数据包的前提下支持直系同源跳转。
3. **刹车 1 生物学校验钩子（`workflowHooks`）的数据支撑**：
   - 基于本契约，确定性只读校验钩子可直接自动核查 6 类高频植物科研陷阱，无需模型记忆：
     1. 参考组装/版本一致性（避免 v3/v4/v5 或 RefSeq v1.1/v2.1 混用）；
     2. 坐标越界检查（查 `contig_sequence.length_bp`，兼容多倍体 `1A..7D` 与 `chrUn`）；
     3. 图表与覆盖率匹配（`significant_only`/`reported_only` 禁画 Manhattan/QQ）；
     4. 样本量与模态量纲护栏（标注按模态有效 `n_eff`、标记 `DQ-11` 零方差性状、禁止对负值表型或已对数代谢物做非法变换）；
     5. 代谢物注释置信度与通路覆盖声明（区分 MSI 1–4 级与模型预测，防止把 `absent` 当成阴性结论）；
     6. 阈值溯源显式化（`pre_registered` / `post_hoc` / `not_recorded` 不可静默升级）。
4. **v1 端到端原型实测数据缺口提醒**：
   - 因本机 `/Users/goooice/code/genieyumi/processed/` 当前缺少全量 `registry.duckdb` 与 Parquet 矩阵，后续原型与冒烟验证需明确二选一：（a）从原数据宿主找回并编译完整玉米样本包（按 `plant-omics-dataset/1` 封装）；（b）同时在私有源仓构建一份脱敏微型 `plant-omics-dataset/1` 夹具（保留玉米 v4 + 模拟多倍体/双轨 ID 测试用例），用于离线 CI 与本地端到端闭环回归。

---

## 参考一级来源索引

### A. 本机玉米多组学数据审计、术语与逻辑表定义（仅数据与科学语义）
- `/Users/goooice/code/genieyumi/GLOSSARY.md`（科研证据、假设发现、序列先验、可视化覆盖率与苯并噁嗪覆盖度定义）
- `/Users/goooice/code/genieyumi/research/data-audit.md`（2026-10-16 全部 14 份玉米原始数据只读实测审计、B73 RefGen v4 `.fai` 坐标核验及 GWAS 三层产物策略）
- `/Users/goooice/code/genieyumi/research/prd-v4.md`（§3.1–§3.5 实测数据资产、实体关系、量纲规范与 DQ-1–DQ-10 质量问题清单）
- `/Users/goooice/code/genieyumi/research/root-trait-condition-duplication.md`（DQ-11：9 个根系几何成像性状 LN/NN 逐值相同审计）
- `/Users/goooice/code/genieyumi/research/gene-gene-module-stability-20261022.md`（WGCNA 式模块亲缘感知留出稳健性审计）
- `/Users/goooice/code/genieyumi/research/gene-gene-pairs-20261024.md`（第三基因混杂与 PC 偏相关校验语义）
- `/Users/goooice/code/genieyumi/research/stage1/public-data-feasibility.md`（外部公开玉米面板 Goodman/ZEAMAP/MODEM/CUBIC 匹配核查与 AGPv3/v4、LC-MS m/z+RT+MS² 对齐教训）
- `/Users/goooice/code/genieyumi/research/external-data-scans/2026-10-28-bx9-benzoxazinoid.md`（外部数据扫描与代谢物覆盖度边界）
- `/Users/goooice/code/genieyumi/docs/linear-associations.md` 与 `/Users/goooice/code/genieyumi/docs/adr/0018-reported-linear-associations.md`（LINEAR 隔离来源报告语义与 8.4 GB/1.21 亿行存储剖面）
- `/Users/goooice/code/genieyumi/docs/adr/0017-threshold-provenance.md`（`threshold_provenance` 闭集溯源定义）
- `/Users/goooice/code/genieyumi/docs/adr/0032-cis-eqtl-scan-readback.md`（cis-eQTL 归档溯源字段）
- 逻辑数据表 DDL 与数据常量清单（不涉应用/服务架构）：`/Users/goooice/code/genieyumi/pipeline/{config,ingest,genotype,annotations,paired,associate,mediation,modules,gwas,cis_association,ld,linear_associations,classify}.py`、`/Users/goooice/code/genieyumi/tests/conftest.py`

### B. Phytory 底座契约与术语规范
- `/Users/goooice/code/phytory/GLOSSARY.md`
- `docs/adr/0008-minimal-local-domain-pack-kernel.md`
- `docs/adr/0016-dual-mode-workbench-and-workspace-report-stage.md`
- `apps/desktop/src/domain-packs/pack-manager.mjs`（`validateDatasetRequirement`：`dataset.json`、`schemaVersion`、`requiredFiles`、`checksums`）
- `apps/desktop/src/domain-packs/manifest-validator.mjs`（`dataRequirements[]` 校验）

### C. 国际主流植物多组学公开数据库与标准一级文档
- **Ensembl Plants & Compara**：https://plants.ensembl.org/ 、https://ftp.ebi.ac.uk/ensemblgenomes/pub/plants/ 、https://www.ensembl.org/info/index.html （GFF3/GTF/FASTA/VCF/MySQL/BioMart；Compara homology TSV 含 `ortholog_one2one`、`homoeolog_one2one`、`perc_id`、`goc_score`、`wga_coverage`）
- **Gramene & Plant Reactome**：https://www.gramene.org/ 、https://plantreactome.gramene.org/
- **Phytozome（JGI v13）**：https://phytozome-next.jgi.doe.gov/ 、https://data.jgi.doe.gov/ （GFF3、PACid、InParanoid-DIAMOND、PhytoMine）
- **MaizeGDB**：https://www.maizegdb.org/nomenclature 、https://documents.maizegdb.org/nomenclature/maize_assembly_nomenclature_2016_update.pdf 、https://download.maizegdb.org/ （B73 RefGen_v4 / NAM-5.0 及 NAM 泛基因组命名与 GFF3）
- **TAIR / Araport11**：https://www.arabidopsis.org/ （AGI 位点 `AT1G`–`AT5G` / `ATCG` / `ATMG`、TAIR10 组装与 Araport11 GFF3/GAF）
- **RAP-DB & MSU/UGA RGAP**：https://rapdb.dna.naro.go.jp/download/irgsp1.html 、https://rapdb.dna.naro.go.jp/tools/converter 、https://rice.uga.edu/ （`IRGSP-1.0` 双轨 `Os01g...` vs `LOC_Os01g...` 注释与转换表）
- **IWGSC / URGI Wheat**：https://www.wheatgenome.org/ 、https://wheat-urgi.versailles.inrae.fr/ （RefSeq v1.1 `02G` vs v2.1 `03G`、`1A..7D`/`chrUn`、HC/LC 基因集与部分同源三联体）
- **SoyBase / Legume Information System**：https://www.soybase.org/ 、https://legumeinfo.org/ （Williams 82 `Wm82.a2.v1`/`a4.v1`/`a6.v1`、`Gm01`–`Gm20`、`Glyma.01G*`/`Glyma.U*`、`ancestorIdentifier`）
- **植物本体与表型标准**：Planteome（PO/TO/PECO）https://planteome.org/ ；Crop Ontology https://cropontology.org/ ；MIAPPE https://www.miappe.org/ ；BrAPI https://brapi.org/
- **代谢组学库与化学本体标准**：ChEBI https://www.ebi.ac.uk/chebi/ ；MetaboLights（ISA-Tab / MAF）https://www.ebi.ac.uk/metabolights/ ；Metabolomics Workbench（mwTab / RefMet）https://www.metabolomicsworkbench.org/ ；HUPO-PSI mzTab-M https://psidev.info/mztab ；ClassyFire（ChemOnt）与 MSI Level 1–4 鉴定置信度规范（Sumner et al. 2007, *Metabolomics*）
