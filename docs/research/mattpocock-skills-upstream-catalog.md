# 上游 `mattpocock/skills` 全量技能目录与本机未安装技能盘点

> **调研范围与一手基线**
> - **上游仓库**：[`mattpocock/skills`](https://github.com/mattpocock/skills)（默认分支 `main`）
> - **上游核验提交**：`bbadaa631c37af594e5a05c9cefacd9956136b18`（2026-11-27T17:07:41Z，合并 PR #1495；`package.json` 与 `.claude-plugin/plugin.json` 版本 `1.3.2`，另含 8 份待发布 `.changeset/*.md`）
> - **本机对照目录**：`/Users/goooice/.gemini/config/skills`（共软链 56 个技能，由 `/Users/goooice/code/myskillhub/hub.yaml` 镜像生成，上游源 `mattpocock-skills` 当前钉选 `abeeaf9`）
> - **验证方式**：直接检出上游 `main` 源码与本机已链接技能目录做全量文件树比对、逐文件 unified diff 及 GitHub Compare API（`abeeaf9...bbadaa6`）校验。

---

## 1. 核心结论与基线概览

1. **上游全量规模**：`mattpocock/skills@bbadaa6` 共有 **39 个含 `SKILL.md` 的技能**，分布在 4 个目录：
   - `skills/engineering/`：**20 个**（稳定版，全部打入 `.claude-plugin/plugin.json` 并拥有 `docs/engineering/*.md` 说明页）
   - `skills/productivity/`：**7 个**（稳定版，全部打入插件并拥有 `docs/productivity/*.md` 说明页）
   - `skills/in-progress/`：**8 个**（Beta 实验区，不进插件包、无 `docs/` 页，可随时演进或移除）
   - `skills/misc/`：**4 个**（上游 [`SCOPE.md`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/SCOPE.md) 与 [`.out-of-scope/frozen-misc-skills.md`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/.out-of-scope/frozen-misc-skills.md) 明确声明**已冻结、不再维护**）
   - 另：`skills/deprecated/` 当前为空（已退役技能直接删除）；`docs/engineering/resolving-merge-conflicts.md` 为 `v1.3.0`（PR #1120 / `daa01d8`）移除后的归档说明页，官方判定现代模型原生已能胜任冲突解决，无替代技能。
2. **本机安装覆盖度**：本机 `/Users/goooice/.gemini/config/skills` 已链接 **31 / 39** 个上游技能：
   - `engineering` **20 / 20** 全量已装；`productivity` **7 / 7** 全量已装；`in-progress` **4 / 8** 已装（`chief-of-staff`、`claude-handoff`、`writing-fragments`、`writing-shape`）；`misc` **0 / 4** 已装。
   - **本机尚未安装共 8 个**：`in-progress` 4 个（`loop-me`、`setup-ts-deep-modules`、`software-factory`、`writing-beats`）+ `misc` 4 个（`git-guardrails-claude-code`、`migrate-to-shoehorn`、`scaffold-exercises`、`setup-pre-commit`）。注：`myskillhub/hub.yaml` 的拉取路径中虽已列出 `loop-me`、`writing-beats`、`scaffold-exercises`，但未加入 `.gemini/config/skills` 的分发白名单。
3. **本机已装技能 vs 上游最新差异**：6 个已装技能存在文件内容差异，核验后严格拆分为两类：
   - **真正的上游演进（3 个，`abeeaf9...bbadaa6` 共 10 commits / 4 PRs）**：`chief-of-staff`（PR #1473、#1474 架构级精简重构）、`domain-modeling`（PR #1485 新增定义内加粗引用其他术语规范）、`to-tickets`（PR #1495 `## Parent` 增加父议题标题）。
   - **本机主动维护的定制补丁（3 个，上游未变）**：`grilling`、`improve-codebase-architecture`、`wait-what`（均来自 `/Users/goooice/code/myskillhub/patches/`）。其余 **25 个**已装技能与上游 `bbadaa6` 字节级一致。
4. **上游关键架构不变量**（来源：[`.agents/invocation.md`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/.agents/invocation.md)、[`CHANGELOG.md`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/CHANGELOG.md)）：
   - **调用权二分硬不变量**：`user-invoked` 技能（`disable-model-invocation: true` 且 `agents/openai.yaml` 设 `policy.allow_implicit_invocation: false`）只能由人类触发，**任何其他技能都不得调用它**；`model-invoked` 技能可被模型或其他技能通过显式指令 `Call the Skill tool with "<name>"` 调用（PR #878、#880 固化）。
   - **子代理干净窗口不变量**：凡派发子代理的技能（`implement-spec`、`code-review`、`codebase-design`、`improve-codebase-architecture`、`wayfinder`、`research`、`grilling`、`chief-of-staff`）统一强制新开 fresh context window，禁止 fork 主会话上下文（PR #1341）。
   - **领域文档统一命名**：`v1.3.0` 起全面以 `GLOSSARY.md` / `GLOSSARY-MAP.md` 替代历史 `CONTEXT.md` / `CONTEXT-MAP.md`。

---

## 2. 本机尚未安装的 8 个上游技能逐一精读

### 2.1 `in-progress/` 组（4 个，Beta 活跃区）

#### (1) `software-factory`（上游新增核心参考技能）
- **一手出处**：[`skills/in-progress/software-factory/SKILL.md`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/in-progress/software-factory/SKILL.md) 及 5 份配套参考文档：
  - [`EXAMPLE-TASKS.md`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/in-progress/software-factory/EXAMPLE-TASKS.md)（11 类典型无人值守任务：Explore、Implementer、Automated review、Rework、Decompose、Ratchet、Feedback intake、Production monitor、Fix、Architecture、Retro）
  - [`TICKET-TRACKERS.md`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/in-progress/software-factory/TICKET-TRACKERS.md)（6 类工单宿主调研，含 Type 5 Repo-native tracker 如 Beads/Backlog.md 与 Type 6 Build-your-own）
  - [`GIT-HOSTS.md`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/in-progress/software-factory/GIT-HOSTS.md)（6 类代码宿主）
  - [`RUNNERS.md`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/in-progress/software-factory/RUNNERS.md)（5 类一次性执行器）
  - [`OBSERVABILITY-PLATFORMS.md`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/in-progress/software-factory/OBSERVABILITY-PLATFORMS.md)（4 类可观测性平台 + 5 种遥测接入钩子）
- **触发方式**：User-invoked（`disable-model-invocation: true`；当前无 `agents/openai.yaml`）。
- **核心机制**：
  - 建立自动化软件工厂的受控词表（严禁混用 `_Avoid_` 词）：执行侧 4 词（**Task / Trigger / Run / Runner**，强调 Run 是一次性黑盒、绝不挂起等人工，且 Runner 上不留状态）；服务侧 5 槽位（**Ticket tracker / Ticket source / Git host / Orchestrator / Observability platform**）。
  - **Start slow 与三道刹车（Three Brakes）**：每个触发器都是加速器，没有刹车就会变成“垃圾产出大炮（slop cannon）”，必须配齐三道刹车——① **Automated checks**（确定性门禁）、② **Automated review**（冷眼独立审查 Run）、③ **Human review**（人工合入审查，且审查发现反哺为新门禁）；循环重试必须设上限。
  - **完备性校验五问**：每条 Task 须回答「什么触发 / 读写哪些服务 / 触发什么下游 / 人类在哪里重入 / 如何阻止两个 Run 重复做同一件事」；每个 Ticket source 须回答「如何防重复建单」。
- **输入 / 输出产物**：输入为待自动化的工程痛点与选型约束；输出为「全部服务槽位填妥 + 每条 Task/Ticket source 均答完校验问题」的工厂设计方案。
- **前置依赖与衔接关系**：设计词汇参考层，官方建议与 `/grilling` 并行调用（见 `.changeset/software-factory-skill.md`）；其 `EXAMPLE-TASKS.md` 把上游已有技能（`triage`、`to-tickets`、`implement-spec`、`code-review`、`improve-codebase-architecture`、`retro`）编排为跨 Run 的事件驱动流水线。
- **面向 Phytory（科研探索 × 思维导图画布）的融合定位**：**选择性吸收原语，不整包引入远程 CI/云端选型**。Phytory 本期锚定本地优先单机工作区（云端多租户与外部 tracker 双向同步在 Out of Scope），但应直接吸收其**三道刹车模型**（确定性科研检验 → 冷眼独立复核 → 人类重入拍板）、**Run 无状态与防重入锁**，以及 `TICKET-TRACKERS.md` Type 5/6 对本地真源工作区的对照框架。

#### (2) `loop-me`
- **一手出处**：[`skills/in-progress/loop-me/SKILL.md`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/in-progress/loop-me/SKILL.md)
- **触发方式**：User-invoked（`disable-model-invocation: true`、`allow_implicit_invocation: false`；`argument-hint: "A workflow to design, or nothing to go find one"`）。
- **核心机制**：
  - 在当前工作目录运行有状态的 `/grilling` 会话，通过 **Loop lens** 将用户周期性生活/工作活动建模为嵌套循环（**Loop**），再固化为可执行规格（**Workflow**）。
  - 提供按需使用的 4 词受控词表（明确禁止机械当清单套用，不强制每个工作流都要 AI/检查点/定时）：**Trigger**（event 优于 schedule）、**Checkpoint**（人机介入点）、**Push right**（把人工检查点尽可能往右推，做完最大前置工作后一次汇总询问）、**Brief**（检查点仅呈现决策就绪摘要与成品链接，绝不直接堆原始草稿，强调审阅速度）。
  - 完成标准：实施代理拿到 `workflows/*.md` 无需再问任何一个问题。
- **输入 / 输出产物**：维护当前工作区的 `NOTES.md`（用户世界模型、工具、渠道与提纯术语）与 `workflows/*.md`（单循环一文件的规格真源）。
- **前置依赖与衔接关系**：依赖 `grilling` 访谈纪律；角色上类似工作流领域的 `grill-with-docs` + `to-spec`，其产出的周期性工作流可衔接 `chief-of-staff` 的定时委派。
- **面向 Phytory 的融合定位**：**高契合，建议吸收进领域模型与交互规范**。**Push right（后推人工检查点）** 与 **Brief（节点只呈决策摘要 + 证据链接，不倒原始长文）** 与 Phytory 已锁定的「移除前置执行弹窗、轻量边界确认、work/overview 语义缩放」完全同构；同时其「循环→规格」视角可服务科研人员的周期性文献追踪、定时实验巡检与例会简报。

#### (3) `writing-beats`
- **一手出处**：[`skills/in-progress/writing-beats/SKILL.md`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/in-progress/writing-beats/SKILL.md)
- **触发方式**：User-invoked（`disable-model-invocation: true`、`allow_implicit_invocation: false`）。
- **核心机制**：
  - 与本机已安装的 `writing-fragments`（**explore**：无结构采矿，沉淀碎片与 leading word）和 `writing-shape`（**exploit 路径 A**：逐段辩论修辞与排版体裁成形）构成上游 **Writing 三部曲**。`writing-beats` 是 **exploit 路径 B**：把原始素材堆编排为「互动式分支冒险（choose-your-own-adventure）」式的节拍（beat）旅程。
  - 核心约束是 **Grounding（概念接地）**：每个概念必须先作为 **Prerequisite**（开篇即默认受众已知）或由前置节拍 **Introduced**（落地解释并命名），后续节拍才可引用。每轮给出 2–3 个当前“概念可达”的候选节拍，标明各自会新接地哪些概念、解锁哪些后续路径；用户择一后**仅追加写入该节拍**，下次写入前必重读磁盘以绝对保留用户手改。
- **输入 / 输出产物**：只读输入为既有素材堆 Markdown（通常由 `writing-fragments` 生成）；输出为逐节拍增量落盘的成稿 Markdown。
- **前置依赖与衔接关系**：上游直承 `writing-fragments`，与 `writing-shape` 互为并行 exploit 变体；不要求固定目录或 issue tracker。
- **面向 Phytory 的融合定位**：**极高契合，建议与已装 `writing-fragments`/`writing-shape` 合并纳入「科研成稿」支线**。科研论文、综述、实验报告写作的本质正是“概念前置依赖（Grounding DAG）+ 多路径论证展开”；将 Grounding 依赖与候选节拍投影到思维导图画布，可直接把线性写作变成可视化分支叙事编排。

#### (4) `setup-ts-deep-modules`
- **一手出处**：[`skills/in-progress/setup-ts-deep-modules/SKILL.md`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/in-progress/setup-ts-deep-modules/SKILL.md)、[`dependency-cruiser.config.cjs`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/in-progress/setup-ts-deep-modules/dependency-cruiser.config.cjs)
- **触发方式**：User-invoked（`disable-model-invocation: true`、`allow_implicit_invocation: false`）。
- **核心机制**：
  - 将 TypeScript 仓库中 `<packages-root>/<name>/` 约束为深度模块：包根文件即公开入口（鼓励多小入口文件、反对巨型 barrel），任何子目录（约定 `lib/`、`tests/`）均为私有。
  - 安装 `dependency-cruiser` 并写入 5 条 `error` 级规则（`entrypoint-boundary-from-app`、`entrypoint-boundary-across-packages`、`tests-through-entrypoints`、`tests-folder-is-private`、`no-circular`）及可选分层桩；脚手架 `<packages-root>/example/`；核心验收步骤为 **Prove the rules bite**（绿 → 临时注入深层导入变红 → 撤回再绿）；最后写入 `<packages-root>/README.md` 并在 `CLAUDE.md`/`AGENTS.md` 添加单行导航指针。
- **输入 / 输出产物**：修改 `package.json`（devDependency + `lint:boundaries` + 并入总检脚本），新增 `.dependency-cruiser.cjs`、`example/`、`<packages-root>/README.md`，更新 `AGENTS.md`/`CLAUDE.md`。
- **前置依赖与衔接关系**：显式 `Call the Skill tool with "codebase-design"` 复用深度模块术语；可承接 `retro` 或 `improve-codebase-architecture` 产出的结构边界加固动作。
- **面向 Phytory 的融合定位**：**不纳入通用科研画布技能目录**（强绑定 TypeScript/Node 工程）。可作为 Phytory 自身工程仓库（约束 `workbench/` 通用底座与领域包边界）或软件工程类研究项目的可选机械门禁样板。

---

### 2.2 `misc/` 组（4 个，上游已冻结、不进插件包、不再维护）

上游 [`.out-of-scope/frozen-misc-skills.md`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/.out-of-scope/frozen-misc-skills.md) 明确将以下 4 个技能标记为冻结（frozen and unmaintained），仅作原样留存：

| 技能 | 触发方式 | 核心机制 | 输入 / 输出产物 | 前置依赖与已知局限 | Phytory 融合定位 |
| --- | --- | --- | --- | --- | --- |
| [`git-guardrails-claude-code`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/misc/git-guardrails-claude-code/SKILL.md)（附 [`scripts/block-dangerous-git.sh`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/misc/git-guardrails-claude-code/scripts/block-dangerous-git.sh)） | model+user | 配置 Claude Code `PreToolUse` Bash Hook，正则拦截 `git push`/`reset --hard`/`clean -f`/`branch -D`/`checkout .`/`restore .`（exit 2） | 复制脚本到 `.claude/hooks/` 或 `~/.claude/hooks/`，合并写入 `.claude/settings.json` | 依赖 `jq`；上游已记录缺陷：`git -C <dir> push` 绕过（#301）、缺 `jq` 时 fail-open（#898）、未对比原生 deny 规则（#465） | **不纳入**。Phytory 宿主（`dsh` 运行时）的危险操作门禁应由宿主沙箱与权限层原生实现，不依赖 Claude Code 专属正则 Hook。 |
| [`migrate-to-shoehorn`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/misc/migrate-to-shoehorn/SKILL.md) | model+user | 将 TS 测试代码中的 `as Type` / `as unknown as Type` 迁移为 `@total-typescript/shoehorn` 的 `fromPartial()` / `fromAny()` / `fromExact()` | 修改 `*.test.ts`/`*.spec.ts` 与 `package.json` | 仅限 TS 测试代码；强耦合个人 npm 包 | **不纳入**（与科研探索及画布体系无关）。 |
| [`scaffold-exercises`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/misc/scaffold-exercises/SKILL.md) | model+user | 按 `exercises/XX-section/XX.YY-exercise/{problem,solution,explainer}/readme.md` 约定创建课程练习骨架并跑校验 | 批量生成目录与 `readme.md` 桩文件并提交 | 强耦合 `pnpm ai-hero-cli internal lint`（Matt 私有课程脚手架） | **不纳入**（状态化教学需求已由稳定区 `teach` 完整覆盖）。 |
| [`setup-pre-commit`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/misc/setup-pre-commit/SKILL.md) | model+user | 自动检测包管理器并安装 Husky v9 + `lint-staged`（Prettier）+ `typecheck` + `test` 预提交钩子 | 写入 `.husky/pre-commit`、`.lintstagedrc`、`.prettierrc`、更新 `package.json` | 面向 JS/TS 仓库 | **不纳入通用画布核心**；可作为计算/代码类工作区落实 `retro` 确定性 guardrail 的参考。 |

---

## 3. 本机已安装 31 个技能与上游最新版本差异核对

通过 `gh api repos/mattpocock/skills/compare/abeeaf9...bbadaa631c37af594e5a05c9cefacd9956136b18` 与逐文件 diff 核实：本机 `myskillhub` 钉选的 `abeeaf9` 已包含 `v1.3.2` 全部更新及 `.changeset/implementer-fresh-per-ticket.md`（每票新开独立 implementer 子代理），仅落后上游最新 **10 个 commit（4 个 PR，2026-11-24 至 2026-11-27）**。全部 6 处本地/上游文件差异分类如下：

### 3.1 真正的上游演进（3 个技能，均需在 Phytory 领域模型设计时采纳）

1. **`chief-of-staff`**（`skills/in-progress/chief-of-staff/SKILL.md` +22/-42 行、`agents/openai.yaml` +1/-1 行；PR [#1473](https://github.com/mattpocock/skills/commit/6bb33ef)、[#1474](https://github.com/mattpocock/skills/commit/d653911)；对应 `.changeset/chief-of-staff-delegate-remember.md`、`.changeset/chief-of-staff-soften.md`）：
   - **定位重构**：删除旧版“Tactical / Strategic 双轨 DRI”与独立 `## Schedules` 节，聚焦两大职责 **Delegate（委派）** 与 **Remember（记忆）**。
   - **人机边界更清晰**：从“委派每个任务”收窄为“**委派工作（Delegate the work），保留对话在主会话**”——子代理新开窗口执行，提问、访谈与人工确认留在主会话；定时任务改为“观察到明显重复时再按宿主能力提议”。
   - **汇报机制软化**：子代理回报后向用户转述时，**以结果与需决策项开头，仅在影响决策时补充细节**（替代固定行距限制）。
   - **环境改进触发收敛**：旧版要求“每条用户消息都先思考如何改善环境（Strategic View）”，新版收敛为 **`## After friction`**：仅在任务遭遇摩擦（绕路、重试、受阻）后，向用户提出具体环境改进建议（窄接口/数据源/根因修约定），且**一切改动须先提议、经接受再委派**。
   - **Wiki 记忆强化**：明确 `Query` 不仅在决策前读 `index.md`，在**派发子代理前也须先读**；`Lint` 改为定期委派子代理巡检矛盾、孤页与过期断言；延续“写历史不写现在（每条带日期、代码断言必带 `repo@commit`、更新仅追加并标 superseded）”。
   - **Procedures 相对路径技巧**：仍通过相对路径读取 `../retro/SKILL.md`、`../to-spec/SKILL.md`、`../to-tickets/SKILL.md`、`../implement-spec/SKILL.md` 绕开“不能用 Skill 工具调用 user-invoked 技能”的限制（并对约 1/5 子代理会话自动做 retro，优先挑出错会话）。
2. **`domain-modeling`**（`skills/engineering/domain-modeling/GLOSSARY-FORMAT.md` +3/-2 行；PR [#1485](https://github.com/mattpocock/skills/commit/6f7f783)；对应 `.changeset/glossary-bold-terms.md`）：
   - 新增规则：**Bold other glossary terms inside a definition**——术语定义里引用同表其他术语时必须加粗（如 `A request for payment for an **Order**, sent to its **Customer** after delivery.`），借自然句子直接表达实体关系。
   - 对 Phytory 价值：后续重写 `GLOSSARY.md` 应直接遵循此约定，且加粗术语可直接确定性解析为术语关系边。
3. **`to-tickets`**（`skills/engineering/to-tickets/SKILL.md` +1/-1 行；PR [#1495](https://github.com/mattpocock/skills/commit/bbadaa6) / [#1494](https://github.com/mattpocock/skills/issues/1494)；对应 `.changeset/to-tickets-parent-title.md`）：
   - 票据模板 `## Parent` 从“仅写父议题引用”改为「**父议题标题 + 追踪器引用**」（如 `Spec title #1`），免跳转即可识别所属父规格。

### 3.2 本机定制补丁差异（3 个技能，上游未变，属本机有意改造）

| 技能 | 本机补丁来源（`/Users/goooice/code/myskillhub/patches/`） | 差异实质 |
| --- | --- | --- |
| `grilling` | `grilling/001-respect-approved-scope-and-resume.patch` | 继承已确认范围、支持“按推荐”直接收口、常规实现细节自查代码不追问、已获实现授权时不再二次确认 |
| `improve-codebase-architecture` | `improve-codebase-architecture/001-respect-approved-scope-and-resume.patch` + `002-desktop-only-report-preview.patch` | 增加承接已授权阶段段落、无 Git 元数据目录兜底、HTML 报告默认仅按桌面视口验收 |
| `wait-what` | `wait-what/001-reply-in-chinese.patch` + `002-glossary-direct.patch` | 将上游 ASD-STE100 Simplified Technical English + `GLOSSARY-MAP.md` 多上下文查找，定制为简体中文技术白话 + 直读单份 `GLOSSARY.md` |

### 3.3 其余 25 个已安装技能核验结果

`ask-matt`、`code-review`、`codebase-design`、`diagnosing-bugs`、`grill-with-docs`、`implement`、`implement-spec`、`pr`、`prototype`、`research`、`retro`、`setup-matt-pocock-skills`、`tdd`、`to-spec`、`triage`、`wayfinder`、`wizard`、`grill-me`、`handoff`、`teach`、`to-questionnaire`、`writing-for-agents`、`claude-handoff`、`writing-fragments`、`writing-shape` 共 25 个技能，其 `SKILL.md` 与全部配套参考文档均与上游 `bbadaa6` **完全一致**（零新增未同步参考文档）。

---

## 4. 上游全量 39 个技能四层分类总表

> 说明：**上游桶** 对应 `skills/<bucket>/`；**调用** 区分 `user-only`（仅人工触发）与 `model+user`（模型与人工均可触发）；**本机状态** 标明是否已链接到 `/Users/goooice/.gemini/config/skills` 及差异性质。

### 第一层：路由 / 接诊 / 仓库初始化（3 个）

| 技能 | 上游桶 | 调用 | 本机状态 | 配套参考文档 | 核心机制与依赖衔接 | Phytory 科研×思维导图融合定位 |
| --- | --- | --- | --- | --- | --- | --- |
| [`ask-matt`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/ask-matt/SKILL.md) | `engineering` | `user-only` | 已装（一致） | `PHASE-BOUNDARIES.md` | 全技能路由器：定义主干流（`grill-with-docs`→`to-spec`→`to-tickets`→`implement`/`implement-spec`→`retro`）、三条入口坡道（`triage`/`diagnosing-bugs`/`wayfinder`）、Smart Zone（~150k token）与五选一 Phase Boundary 决策树；答复前先读目标 `SKILL.md` | 演变为应用内总路由（`ask-hl` / 科研方法路由），承载阶段边界提示与上下文健康引导 |
| [`triage`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/triage/SKILL.md) | `engineering` | `user-only` | 已装（一致） | `AGENT-BRIEF.md`, `OUT-OF-SCOPE.md` | 对外部涌入的原始问题/请求跑状态机（5 个规范角色标签），核实复现、必要时调用 `grilling`，产出可执行简报；前置 `setup-matt-pocock-skills`，只接外部原始单，不接 `/to-tickets` 成品 | 科研收件箱接诊（外来文献线索、异常实验现象、合作者需求分诊与立案） |
| [`setup-matt-pocock-skills`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/setup-matt-pocock-skills/SKILL.md) | `engineering` | `user-only` | 已装（一致） | `domain.md`, `issue-tracker-{github,gitlab,local}.md`, `triage-labels.md` | 仓库一次性初始化：写入 `AGENTS.md` 指针、`docs/agents/issue-tracker.md`、`triage-labels.md`、`domain.md` 及根 `GLOSSARY.md` | 映射为本地科研工作区初始化向导（配置本地真源、术语布局、领域包扩展点） |

### 第二层：立题 / 破雾 / 规格 / 切片（9 个）

| 技能 | 上游桶 | 调用 | 本机状态 | 配套参考文档 | 核心机制与依赖衔接 | Phytory 科研×思维导图融合定位 |
| --- | --- | --- | --- | --- | --- | --- |
| [`grill-with-docs`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/grill-with-docs/SKILL.md) | `engineering` | `user-only` | 已装（一致） | — | 7 行薄封装：依次调用 `Skill("grilling")` 与 `Skill("domain-modeling")`，在工作区中边拷问边沉淀 `GLOSSARY.md` 与 ADR | 单会话清晰课题立题主入口，直接在画布侧栏/真源同步更新术语与关键约束 |
| [`grill-me`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/productivity/grill-me/SKILL.md) | `productivity` | `user-only` | 已装（一致） | — | 7 行薄封装：仅调用 `Skill("grilling")`，无状态纯访谈（适用于无工作区场景） | 轻量构思/无工作区头脑风暴入口 |
| [`grilling`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/productivity/grilling/SKILL.md) | `productivity` | `model+user` | 已装（本地 patch） | — | 底层访谈原语：设计树 + 逐轮 frontier 并发提问 + 每题附推荐答案且“yes=接受推荐” + 事实由后台新窗口子代理查、决策留给人类 | 思维导图决策树拷问核心原语：每轮 frontier 可直接投影为待决策节点组 |
| [`domain-modeling`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/domain-modeling/SKILL.md) | `engineering` | `model+user` | 已装（**上游演进**） | `ADR-FORMAT.md`, `GLOSSARY-FORMAT.md` | 主动校准术语、反例压测、实时写 `GLOSSARY.md`（**新规：定义内加粗引用其他术语**）与克制记录 ADR | 科研概念词表与方法论硬约束底座；加粗引用可投影为概念关系图谱 |
| [`wayfinder`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/wayfinder/SKILL.md) | `engineering` | `user-only` | 已装（一致） | — | 跨会话迷雾规划：建 `wayfinder:map`（Destination/Notes/Decisions so far/Not yet specified/Out of scope）与子决策票（`research`/`prototype`/`grilling`/`task`），只产决策不产成品，清雾后交棒 `/to-spec`；依赖 `grilling`/`research`/`prototype` | 大型开放科研课题的画布核心骨架：地图与决策票即画布根节点与依赖有向图真源 |
| [`research`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/research/SKILL.md) | `engineering` | `model+user` | 已装（一致） | — | 派发独立后台新窗口子代理，基于一手信源调研并输出带引用的单份 Markdown 报告 | 文献/源码/数据一手核查节点，后台运行并将报告指针挂回画布节点 |
| [`prototype`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/prototype/SKILL.md) | `engineering` | `model+user` | 已装（一致） | `LOGIC.md`, `UI.md` | 制作一次性可运行验证原型（单文件 HTML 状态逻辑或可切换 UI 变体），隔离在 `prototype/<name>` 分支作为一手参考，不合主干 | 科研小规模试算 / 可视化方案对照原型节点 |
| [`to-spec`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/to-spec/SKILL.md) | `engineering` | `user-only` | 已装（一致） | — | 不再追问，将当前会话或清空后的 Wayfinder 地图折叠综合为标准规格（Problem/Solution/User Stories/Decisions/Testing/Out of Scope）并发布 | 将画布已收口决策折叠为可执行《研究设计 / 实验方案规格》 |
| [`to-tickets`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/to-tickets/SKILL.md) | `engineering` | `user-only` | 已装（**上游演进**） | — | 将规格切为垂直 tracer-bullet 切片票，声明阻塞依赖边并建为父议题子单（**新规：`## Parent` 同时写父标题与引用**） | 将研究方案切为可独立验证的实验/分析垂直切片 DAG 节点 |

### 第三层：执行 / 校验 / 交付 / 诊断 / 复盘（8 个）

| 技能 | 上游桶 | 调用 | 本机状态 | 配套参考文档 | 核心机制与依赖衔接 | Phytory 科研×思维导图融合定位 |
| --- | --- | --- | --- | --- | --- | --- |
| [`implement`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/implement/SKILL.md) | `engineering` | `user-only` | 已装（一致） | — | 单票顺序执行：拉取票据标题确认→调用 `Skill("tdd")` 实现→调用 `Skill("code-review")` 收口→提交 | 单切片研究/分析任务同步执行流 |
| [`implement-spec`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/implement-spec/SKILL.md) | `engineering` | `user-only` | 已装（一致） | — | 全规格并行编排：按任务图 frontier 在独立 worktree 为每票启全新 implementer 子代理（驱动 `tdd`）→ merger 合并到集成分支→整分支 `code-review` 并单启新代理修复 | 多切片科研实验并发执行编排器（挂接领域包自定义门禁） |
| [`tdd`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/tdd/SKILL.md) | `engineering` | `model+user` | 已装（一致） | `mocking.md`, `tests.md` | 红-绿-重构垂直切片循环：先约定接缝（每个接缝写清能抓什么/漏什么）→调用 `codebase-design` 词汇→先测后写 | 演变为“假说/断言先行”的科研可复现验证循环（先立检验判据再跑分析/代码） |
| [`code-review`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/code-review/SKILL.md) | `engineering` | `model+user` | 已装（一致） | — | 固定基线双轴并行评审（新窗口双子代理）：**Standards**（规范+Fowler 异味）+ **Spec**（需求忠实度），并排汇总 | 演变为科研交付双轴冷眼复核（方法学规范轴 + 研究方案规格轴） |
| [`pr`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/pr/SKILL.md) | `engineering` | `model+user` | 已装（一致） | `CREDITS.md` | 交付证据摘要规范：最小直观图示 Summary + 前后对照 Evidence + 单向/双向门与影响半径 Merge Danger | 科研阶段成果/冻结证据包摘要标准（与 `Evidence record` 衔接） |
| [`diagnosing-bugs`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/diagnosing-bugs/SKILL.md) | `engineering` | `model+user` | 已装（一致） | `scripts/hitl-loop.template.sh` | 6 阶段硬核排障：先脱敏→构建稳定复现变红闭环→最小化→假说→插桩验证→修复并 diff 验红回归测试 | 科研异常结果/管线报错/数值漂移的严格证伪诊断循环 |
| [`retro`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/retro/SKILL.md) | `engineering` | `user-only` | 已装（一致） | — | 会话复盘：调用 `writing-for-agents`，按严重度提出**环境改进**（导航指针、机械规则转确定性检查、判断规则入标准、工具经济性、信息可见度） | 研究周期结束后反哺工作区规则、检查脚本与领域提示词 |
| [`writing-for-agents`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/productivity/writing-for-agents/SKILL.md) | `productivity` | `model+user` | 已装（一致） | `SKILL-MECHANICS.md` | 面向代理的文档写法：Context pointers、常驻/按需两类负载、完成判据、拆分阈值、Leading words 与裁剪纪律 | Phytory 应用内科研技能与领域包提示词的编写与评审基准 |

### 第四层：结构深化 / 教学 / 问卷 / 向导 / 辅助及其他新增类（19 个）

#### 4A. 结构深化与边界强制（3 个）

| 技能 | 上游桶 | 调用 | 本机状态 | 配套参考文档 | 核心机制与依赖衔接 | Phytory 科研×思维导图融合定位 |
| --- | --- | --- | --- | --- | --- | --- |
| [`improve-codebase-architecture`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/improve-codebase-architecture/SKILL.md) | `engineering` | `user-only` | 已装（本地 patch） | `HTML-REPORT.md` | 扫描热点与结构深化机会→生成临时目录可视化 HTML 报告（Tailwind+Mermaid+SVG 前后对比）→选定候选后调用 `grilling`+`domain-modeling`+`codebase-design` | 科研工作区结构体检（识别冗余脚本、断裂数据流、抽象退化并生成可视化诊断报告） |
| [`codebase-design`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/codebase-design/SKILL.md) | `engineering` | `model+user` | 已装（一致） | `DEEPENING.md`, `DESIGN-IT-TWICE.md` | 深度模块受控词表（Deep/Shallow、Seam、Adapter、Leverage、Locality）与 Design-It-Twice 双方案比较法 | 被 `tdd`/`improve-codebase-architecture` 引用的结构设计底层词表 |
| [`setup-ts-deep-modules`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/in-progress/setup-ts-deep-modules/SKILL.md) | `in-progress` | `user-only` | **未安装** | `dependency-cruiser.config.cjs` | TS 仓库接入 `dependency-cruiser` 强约束包入口边界与无环依赖，并通过故意违规验红；调用 `codebase-design` | 不进通用科研画布；可作 Phytory 工程自建或代码研究仓库的机械边界样板 |

#### 4B. 教学 / 问卷 / 人工向导 / 术语复述 / 交接（6 个）

| 技能 | 上游桶 | 调用 | 本机状态 | 配套参考文档 | 核心机制与依赖衔接 | Phytory 科研×思维导图融合定位 |
| --- | --- | --- | --- | --- | --- | --- |
| [`teach`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/productivity/teach/SKILL.md) | `productivity` | `user-only` | 已装（一致） | `GLOSSARY-FORMAT.md`, `LEARNING-RECORD-FORMAT.md`, `MISSION-FORMAT.md`, `RESOURCES-FORMAT.md` | 以当前目录作跨会话教学工作区，结合最近发展区（ZPD）、流畅度 vs 存储强度与多资产维护持续教学 | 新领域补课/跨学科方法学状态化学习画布模式 |
| [`to-questionnaire`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/productivity/to-questionnaire/SKILL.md) | `productivity` | `user-only` | 已装（一致） | — | `/grill-me` 的逆操作：先访谈发问方明确对象与缺口，生成面向第三方异步填写或访谈的 Markdown 问卷 | 向导师、合作者、临床/领域专家发出异步结构化征询单，回流结果入画布真源 |
| [`wizard`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/engineering/wizard/SKILL.md) | `engineering` | `model+user` | 已装（一致） | `template.sh` | 仅针对“只有人能做”的步骤（凭证、云控制台、一次性迁移），生成可断点续跑的交互式 Bash 向导脚本 | 科研外部数据源授权、实验室仪器/平台人工操作步骤引导脚本 |
| [`wait-what`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/productivity/wait-what/SKILL.md) | `productivity` | `user-only` | 已装（本地 patch） | — | 会话中随时打断重讲：补齐缺失前置背景，用浅白语言与 `GLOSSARY.md`（上游支持 `GLOSSARY-MAP.md`）统一术语复述 | 任意画布节点/对话中的即时“说人话 + 术语对齐”微动作 |
| [`handoff`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/productivity/handoff/SKILL.md) | `productivity` | `user-only` | 已装（一致） | — | 在 OS 临时目录生成可移植交接摘要文档，用于切工具/切目录/交同事/中途分叉支线（非同类 Phase Boundary 首选，详见 `PHASE-BOUNDARIES.md`） | 跨会话/跨工作区/交付合作者的便携式研究交接包 |
| [`claude-handoff`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/in-progress/claude-handoff/SKILL.md) | `in-progress` | `user-only` | 已装（一致） | — | 生成脱敏且带“建议技能”和指针的交接摘要，立即以 `claude --bg --name` 拉起后台新会话继续执行 | 在 Phytory 中对应 `dsh` 宿主的一键后台续跑分叉会话能力（不绑定 `claude` CLI） |

#### 4C. 长程编排 / 循环与工厂设计 / 内容写作（6 个，全部属 `in-progress`）

| 技能 | 上游桶 | 调用 | 本机状态 | 配套参考文档 | 核心机制与依赖衔接 | Phytory 科研×思维导图融合定位 |
| --- | --- | --- | --- | --- | --- | --- |
| [`chief-of-staff`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/in-progress/chief-of-staff/SKILL.md) | `in-progress` | `user-only` | 已装（**上游重大演进**） | — | **Delegate + Remember** 双轴主控：主会话留给人类对话与决策、具体工作全部用 Context Pointers 委派给新窗口子代理；以带日期和 `repo@commit` 的共享 Wiki 做跨会话持久化记忆；遇摩擦后提议环境改良；相对路径调用 `retro`/`to-spec`/`to-tickets`/`implement-spec` | **高价值蓝本**：直接对应 Phytory 长周期课题“主控画布会话 + 后台执行子代理 + 版本化工作区 Wiki 记忆” |
| [`loop-me`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/in-progress/loop-me/SKILL.md) | `in-progress` | `user-only` | **未安装** | — | 用 Loop lens 跑状态化 `/grilling`，沉淀 `NOTES.md` 与 `workflows/*.md`；强调 **Push right** 与决策就绪 **Brief** | **高价值吸收**：周期性科研工作流规格化 + 画布卡片 Brief 与后推确认原则 |
| [`software-factory`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/in-progress/software-factory/SKILL.md) | `in-progress` | `user-only` | **未安装** | `EXAMPLE-TASKS.md`, `TICKET-TRACKERS.md`, `GIT-HOSTS.md`, `RUNNERS.md`, `OBSERVABILITY-PLATFORMS.md` | 自动化工厂设计词表（Task/Trigger/Run/Runner + 五大服务槽位）、三道刹车、五问完备性校验 | 吸收**三道刹车**与**防重入幂等**设计原语；云端多服务选型本期不纳入 |
| [`writing-fragments`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/in-progress/writing-fragments/SKILL.md) | `in-progress` | `user-only` | 已装（一致） | — | 写作 **Explore**：通过拷问持续向单文档静默追加异构原始碎片（重点提炼 **leading word**），绝不提前定结构 | 科研灵感/观察/核心术语采矿节点，作为成稿原料库 |
| [`writing-beats`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/in-progress/writing-beats/SKILL.md) | `in-progress` | `user-only` | **未安装** | — | 写作 **Exploit A**：基于素材堆，按 **Grounding（概念前置接地）** 约束以分支节拍方式逐步成稿 | **极高契合**：科研论文/报告的“概念依赖 DAG + 分支叙事路径”画布成稿流 |
| [`writing-shape`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/in-progress/writing-shape/SKILL.md) | `in-progress` | `user-only` | 已装（一致） | — | 写作 **Exploit B**：同守 Grounding 约束，通过多候选开篇与逐段体裁辩论（正文/列表/表格/引用/代码块）成稿 | 科研论述与图表体裁逐段定型流，与 `writing-beats` 形成双路径互补 |

#### 4D. 上游已冻结杂项 `misc/`（4 个，全部未安装）

| 技能 | 上游桶 | 调用 | 本机状态 | 配套参考文档 | 核心机制与依赖衔接 | Phytory 科研×思维导图融合定位 |
| --- | --- | --- | --- | --- | --- | --- |
| [`git-guardrails-claude-code`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/misc/git-guardrails-claude-code/SKILL.md) | `misc` | `model+user` | **未安装** | `scripts/block-dangerous-git.sh` | Claude Code `PreToolUse` 正则拦截危险 Git 命令（上游已冻结且有已知绕过缺陷） | 不纳入；由 `dsh` 宿主原生权限边界替代 |
| [`migrate-to-shoehorn`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/misc/migrate-to-shoehorn/SKILL.md) | `misc` | `model+user` | **未安装** | — | TS 测试 `as` 断言迁移至 `@total-typescript/shoehorn`（上游已冻结） | 不纳入 |
| [`scaffold-exercises`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/misc/scaffold-exercises/SKILL.md) | `misc` | `model+user` | **未安装** | — | AI Hero 私有课程目录脚手架（上游已冻结） | 不纳入 |
| [`setup-pre-commit`](https://github.com/mattpocock/skills/blob/bbadaa631c37af594e5a05c9cefacd9956136b18/skills/misc/setup-pre-commit/SKILL.md) | `misc` | `model+user` | **未安装** | — | Husky + lint-staged + Prettier + typecheck/test 预提交钩子（上游已冻结） | 不纳入通用科研画布核心 |

> **总计校验**：第一层 `3` + 第二层 `9` + 第三层 `8` + 第四层 `19`（`3 + 6 + 6 + 4`）= **39 个上游活跃技能**，覆盖 `skills/{engineering,productivity,in-progress,misc}/` 全部 `SKILL.md`；另加 1 份已下线归档说明 `docs/engineering/resolving-merge-conflicts.md`。

---

## 5. 对 Phytory 领域模型重写与后续决策票的建议

1. **直接纳入核心领域模型与画布规范（无须新增重型基础设施）**：
   - **长程主控与记忆模型**：采纳 `chief-of-staff` 最新版（PR #1473/#1474）的 **Delegate + Remember + Dated/Commit-cited Wiki + After friction** 结构，作为多会话科研主控与本地工作区记忆的蓝本。
   - **低摩擦交互与节点摘要原则**：采纳 `loop-me` 的 **Push right** 与决策就绪 **Brief**，与 Phytory 既有“轻量边界确认 + 两档语义缩放”自然合流。
   - **执行门禁原语**：从 `software-factory` 收编 **Three Brakes（确定性检查 → 冷眼独立复核 → 人类重入）** 与 **防重复执行约束**，不引入远程云端 Runner/外部工单系统选型。
   - **真源写作规范细节**：立即采纳 `domain-modeling` PR #1485（`GLOSSARY.md` 定义内加粗引用其他术语）与 `to-tickets` PR #1495（切片 `Parent` 同时携带父标题与引用）。
   - **调用权与隔离硬约束**：将 `.agents/invocation.md` 的「user-invoked 不可被其他技能自动调用」与 PR #1341 的「子代理必须新开 fresh context window」作为 Phytory 技能运行时不变量。
2. **值得在中游决策票中明确位置的新增机制**：
   - **科研写作三部曲（补齐未安装的 `writing-beats`）**：`writing-fragments`（发散采矿 + leading word）→ `writing-beats`（概念接地 Grounding DAG 分支节拍） / `writing-shape`（逐段体裁辩论）。由于 Grounding DAG 与分支选路天然适合思维导图画布投影，建议在领域模型票落地时决定是否将其归入“研究产出成稿”域，或按需毕业为独立中游决策票。
3. **明确排除范围（保持 MIT 通用科研底座轻量）**：
   - 全部 4 个上游冻结的 `misc/` 技能（`git-guardrails-claude-code`、`migrate-to-shoehorn`、`scaffold-exercises`、`setup-pre-commit`）、强绑定 TypeScript 的 `setup-ts-deep-modules`，以及上游已退役的 `resolving-merge-conflicts`，均不纳入 Phytory 通用科研技能体系。
