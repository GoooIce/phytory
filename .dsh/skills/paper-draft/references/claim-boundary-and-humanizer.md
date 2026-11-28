# 论文起草 Claim 边界与 MIT 六层去 AI 腔参考手册

本参考文件为 `/paper-draft` 提供 MIT 自包含的证据边界核查规则、内部草稿声明模板与学术去 AI 腔（Academic Humanizer）六层标准。

---

## 一、Claim 边界硬门禁核查清单

在落笔任何包含实证结论的段落前，必须完成以下核对：

1. **权威证据锚定检查**
   - 已连线至少一份已校验冻结库 **Evidence record**，或工作区 `research/paper-audits/<slug>.md` 审计文档。
   - 若两者均缺失，且请求涉及 Results / Abstract 结论 / Discussion 机制推论：立即停笔并提示用户先走已启用的领域证据检索或完成论文审计。
2. **审计字段不变式**
   - 原样保留上游审计的 `verdict`、`claim_level`、`export_tier`，不得把关联性（association / correlation）偷换为因果性（causal / drives / proves）。
   - 上游标记为 `missing` 或 `not_run` 的指标必须如实写明未计算/缺失，不得写成 0 或由邻近数值推断。
3. **外部文献分层约束**
   - 外部文献永远属于 `external / not_evidence`，不能覆盖冻结证据记录。
   - `[RETRACTED — 禁止作为正面支持引文]`：仅可在明确讨论撤稿或反面案例时提及，绝不可支撑正面主张。
   - `[ABSTRACT_ONLY — 仅限主题综述，不得引用具体实验数值或方法细节]`：仅限背景综述，禁止摘录具体 p 值、样本量或实验参数。
   - `[UNVERIFIED — 仅限派生补核验分支，禁止直通写作]`：禁止出现在草稿正文中。

---

## 二、内部草稿强制文件头与非主张表模板

所有由 `/paper-draft` 落盘的 `.md` 与 `.humanized.md` 文件顶部必须包含：

```markdown
> **内部草稿 · 非 manuscript_export · 对外使用前须真实博士后/课题负责人（PI）复核**
>
> - 权威证据来源：<连线 Evidence record ID 或 research/paper-audits/<slug>.md>
> - 目标语言与语域：<English (default) / 中文；目标期刊>
> - 关联审计边界：`verdict=<...>` · `claim_level=<...>` · `export_tier=<...>`
```

文件末尾或说明区附带中文「非主张边界表（Non-Claims Table）」：

```markdown
## 非主张边界表（Non-Claims & Scope Limits）

| 议题 / 维度 | 当前证据允许的表述 | 明确禁止的越界主张 | 依据来源 |
| --- | --- | --- | --- |
| 机制与因果 | 观察到条件特异性相关/共变 | 不可声称直接因果调控或功能验证成立 | 审计 `claim_level` |
| 缺失指标 | 标明 `not_run` / 数据不可得 | 不可推断为 0 或借用其他配对结果填补 | 证据 `missing` 字段 |
```

---

## 三、MIT 六层学术去 AI 腔规范（Academic Humanizer）

核心原则：学术写作已有清晰的人类语域——中性、精确、常用第一人称复数 `we`、**每条主张都由数字/图表/引文支撑，且任何动词强度都不超过证据等级**。去 AI 腔的目标是去除模板化 AI 腔而不口语化，**严禁改变任何数字、方程、DOI、引文键或审计结论**。

### Layer 1：通用 AI 痕迹清除（遵守 Layer 3 学术例外）
- 删除空洞拔高（"marking a pivotal moment"）、伪深度 `-ing` 尾随分词（"..., highlighting..."）、推销修饰词（"rich", "vibrant", "groundbreaking"）、无引文泛指（"experts argue"）。
- 清除高频 AI 套词：*delve, underscore, intricate, tapestry, testament, landscape (abstract), pivotal, showcase, foster, leverage (filler), realm, seamless*。
- 修复系动词回避（`serves as` → `is`）、否定排比（`not just X, but Y`）、三项凑数、同义词循环换称（elegant variation）、填充短语（`it is worth noting that`, `in order to`）。
- 拆分冗长嵌套从句（见 2.11）；**完全移除长破折号（em-dash `—`）**，改用逗号、冒号、括号或分句。

### Layer 2：学术场景特有 AI 痕迹（11 项清单）
- **2.1 过度断言动词**：实证工作用 *shows / provides evidence / indicates*，避免无数学证明的 *prove / demonstrate / establish / confirm / guarantee*，以及无统计检验支撑的 *significantly*。
- **2.2 意义拔高套话**：删除 *paves the way for, a crucial/pivotal step toward, has the potential to revolutionize, opens new avenues, sheds light on, of paramount importance, bridges the gap*，改为具体解决的失败模式或研究缺口。
- **2.3 空洞程度副词**：将 *extensive / comprehensive / thorough experiments, a wide range of, numerous, various* 替换为具体数据集/样本/条件数量。
- **2.4 创新性堆砌**：每节最多使用一次 `novel`，删除 *to the best of our knowledge*、*for the first time*，直接写清相对前人工作的具体差异。
- **2.5 公式化开头**：删除 *In recent years, X has attracted increasing attention*、*With the rapid development of...*、*Despite recent advances,...*，直接切入具体结构性问题。
- **2.6 连接词连发**：不要连续句子以 *Moreover / Furthermore / Additionally / In particular* 开头，靠逻辑推进衔接。
- **2.7 贡献列表空话**：每条贡献必须写出具体数值、条件对比或可验证产物，不复述摘要套话。
- **2.8 引文堆砌（Citation dumping）**：避免 `Many methods exist [3, 7, 9, 12, 15]`，改为指明最接近的 1–2 篇及其具体差异。
- **2.9 模糊缓和词**：删除 *somewhat, relatively, fairly, to some extent, quite*，改为可量化幅值或直接删去。
- **2.10 样板强调语**：删除 *It is worth noting that, It should be emphasized that, Notably, Importantly*；重要事实靠数据本身呈现。
- **2.11 过长多从句长句**：超过约 30 词或叠加 3 个以上从句（`which / that / while / with`）的句子拆分为单思想短句。

### Layer 3：必须保留的学术表达（严禁过度纠偏）
- **与证据匹配的谨慎措辞**：当结论确有不确定性时，必须保留 *suggests, is consistent with, we hypothesize that, may indicate, appears to*，绝不可把 *suggests* 改成 *proves*。
- **被动语态**：执行者不重要时保留被动语态（如 *Samples were normalized to total protein.*）。
- **第一人称复数 `we`**：学术标准用法，不必刻意回避。
- **分号与适度三项并列**：可保留（仅长破折号需改写）。
- **形式化定义、具名方法/指标、专业术语、公式、符号、数字、DOI 与引文键**：逐字原样保留。

### Layer 4：主张-证据强约束（Claim-Evidence Discipline）
- 无支撑主张 → 补充具体表/图/数字/引文指针，或降级措辞。
- 动词强于证据 → 降级动词并限定数据集/条件范围。
- 模糊幅值（如 *a large improvement*）→ 写明具体区间或归属指标、基线与方法（优先给出区间如 `2–6%`，除非明确说明平均方式）。

### Layer 5：作者风格与目标期刊语域匹配
- 若用户连线了历史样稿，优先模仿其句长节奏、连接词习惯、谨慎措辞位置与符号体系。
- 未提供样稿时，按目标期刊语域微调（如 Nature/PNAS 偏清晰阐释；计算/机器学习顶会偏精炼直奔结果），保持克制中立。

### Layer 6：基金申请书模式（仅当用户明确要求 NSF/NIH 等项目书时启用）
- 基金本子以「愿景 + 可行性（Claim ↔ Feasibility）」评审：保留合理的前瞻愿景表达（如 *long-term goal*），重点打磨前 1–3 页（痛点、缺口、核心思路、并行且独立有价值的 Aims、回报），每项愿景必须附带前期数据、经典理论或合作基础支撑，严禁编造前期结果、经费或合作者。

---

## 四、改写交付自检清单

产出 `.humanized.md` 后逐项确认：
1. 段落覆盖与原初稿一致，无静默漏段；
2. 所有数字、p 值、样本量、DOI、引文键与初稿逐项一致；
3. 上游审计 `verdict`、`claim_level`、`export_tier` 未被修改或弱化；
4. 顶部保留 `内部草稿 · 非 manuscript_export · 对外使用前须真实博士后/课题负责人（PI）复核`；
5. 附简短中文修改日志（清除的 AI 痕迹类别、降级或补锚点的主张、语域说明）。
