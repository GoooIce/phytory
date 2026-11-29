/**
 * Metadata-driven Phytory Skills catalog and invocation policy guard (Spec #33, Ticket #37).
 *
 * Single source of truth shared by:
 *   - Host skills discovery & invocation guard (`workbench/dsh/skills.mjs`)
 *   - Desktop domain-pack reserved-symbol checks (`apps/desktop/src/domain-packs/manifest-validator.mjs`)
 *   - Workbench `/` slash autocomplete & `/ask-phytory` pure router (`workbench/src/lib/canvas-slash-skills.ts`)
 *
 * Strictly enforces:
 *   - Canonical Phytory Skills naming only (ADR-0002, zero retired aliases)
 *   - Explicit role (`methodology` | `research-action`) and invocationPolicy (`user-only` | `composable`)
 *   - Workspace visibility signals (e.g. `setup-ts-deep-modules` requires `typescript`)
 *   - Hard guard preventing other skills or subagents from silently invoking `user-only` skills
 */

export const EXCLUDED_UPSTREAM_MISC_SKILLS = Object.freeze([
  'git-guardrails-claude-code',
  'migrate-to-shoehorn',
  'scaffold-exercises',
  'setup-pre-commit',
]);

export const SKILL_ROLES = Object.freeze(['methodology', 'research-action']);
export const SKILL_INVOCATION_POLICIES = Object.freeze(['user-only', 'composable']);
export const WORKSPACE_SIGNALS = Object.freeze(['typescript', 'git']);

/**
 * All 35 included upstream methodology skills (27 stable + 8 experimental, with
 * `claude-handoff` recorded as absorbed into `handoff` and hidden from menu duplication).
 */
export const PHYTORY_METHODOLOGY_SKILLS = Object.freeze([
  // ── 1. Router & Workspace Init ────────────────────────────────────────
  Object.freeze({
    name: 'ask-phytory',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'router',
    titleZh: '禾络技能纯路由',
    description: '根据当前节点上下文匹配全部禾络技能，输出结构化直达入口与必要辨析 (Pure router for Phytory Skills)',
    order: 10,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['route', 'router', 'choose', 'skill', '入口', '路由', '选哪个', '不知道用什么'],
  }),
  Object.freeze({
    name: 'init-workspace',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'router',
    titleZh: '初始化本地工作区',
    description: '初始化本地 .phytory/ 真源目录、忽略规则与工作区基线 (Initialize local .phytory/ workspace)',
    order: 20,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['init', 'workspace', 'setup', '初始化', '工作区'],
  }),

  // ── 2. Triage, Grilling, Domain Modeling & Wayfinder Planning Chain ───
  Object.freeze({
    name: 'triage',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'planning',
    titleZh: '接诊分诊与查重',
    description: '对外部线索、故障或请求做三分类查重与五态分诊，写入接诊单或排除记忆 (Triage inbox & dedup)',
    order: 30,
    requiresInitializedWorkspace: true,
    workItemTargetKind: 'triage',
    keywords: ['triage', 'inbox', 'bug', 'lead', '接诊', '分诊', '线索', '查重'],
    confusables: Object.freeze([
      Object.freeze({
        withSkill: 'diagnosing-bugs',
        distinction: '只收线索、查重并分诊时用 /triage；已确认是具体故障要复现定位时用 /diagnosing-bugs。',
      }),
    ]),
  }),
  Object.freeze({
    name: 'grill-with-docs',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'planning',
    titleZh: '立题拷问并沉淀文档',
    description: '在单节点内联开展多轮立题访谈，拍板即同步写回 GLOSSARY.md 与 ADR (Multi-turn grilling with docs)',
    order: 40,
    requiresInitializedWorkspace: true,
    workItemTargetKind: 'decision',
    keywords: ['grill', 'docs', 'glossary', 'adr', '立题', '拷问', '术语', '方案'],
    confusables: Object.freeze([
      Object.freeze({
        withSkill: 'wayfinder',
        distinction: '单会话能拍板定稿的清晰课题用 /grill-with-docs；跨多会话、需拆调研与原型的大课题用 /wayfinder。',
      }),
    ]),
  }),
  Object.freeze({
    name: 'grill-me',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'planning',
    titleZh: '轻量方案压力测试',
    description: '对想法或草稿做多轮追问与边界压力测试，不强制绑定完整文档沉淀 (Pressure-test a plan or idea)',
    order: 45,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['grill-me', 'stress-test', '压力测试', '追问', '思路'],
  }),
  Object.freeze({
    name: 'grilling',
    role: 'methodology',
    invocationPolicy: 'composable',
    category: 'planning',
    titleZh: '结构化多轮拷问内核',
    description: '供立题与决策票复用的结构化前沿多轮问答原语 (Composable structured multi-turn grilling)',
    order: 50,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['grilling', 'decision tree', '前沿问答'],
  }),
  Object.freeze({
    name: 'domain-modeling',
    role: 'methodology',
    invocationPolicy: 'composable',
    category: 'planning',
    titleZh: '领域建模与 ADR 记录',
    description: '校验并原子维护根目录 GLOSSARY.md 术语定义与 docs/adr/ 决策记录 (Domain glossary & ADR authoring)',
    order: 55,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['domain', 'glossary', 'adr', '术语表', '领域建模'],
  }),
  Object.freeze({
    name: 'wayfinder',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'planning',
    titleZh: '大课题探索地图',
    description: '为跨会话开放课题建立探索地图、决策票、迷雾区与超出范围边界 (Wayfinder exploration map)',
    order: 60,
    requiresInitializedWorkspace: true,
    workItemTargetKind: 'effort',
    keywords: ['wayfinder', 'effort', 'map', 'fog', '破雾', '探索地图', '大课题'],
    confusables: Object.freeze([
      Object.freeze({
        withSkill: 'grill-with-docs',
        distinction: '存在多个待调研或待验证子问题的大课题用 /wayfinder；范围较集中时直接用 /grill-with-docs。',
      }),
    ]),
  }),
  Object.freeze({
    name: 'research',
    role: 'methodology',
    invocationPolicy: 'composable',
    category: 'planning',
    titleZh: '一手资料专题调研',
    description: '针对明确问题查阅一手源码与官方文档并输出可引用调研笔记 (Primary-source technical research)',
    order: 65,
    requiresInitializedWorkspace: false,
    workItemTargetKind: 'decision',
    keywords: ['research', 'investigate', 'docs', '调研', '源码核查'],
  }),
  Object.freeze({
    name: 'prototype',
    role: 'methodology',
    invocationPolicy: 'composable',
    category: 'planning',
    titleZh: '一次性设计原型验证',
    description: '构建最小可弃置原型验证状态模型或交互假设，再回填决策结论 (Throwaway design prototype)',
    order: 70,
    requiresInitializedWorkspace: false,
    workItemTargetKind: 'decision',
    keywords: ['prototype', 'poc', '原型', '验证假设'],
  }),
  Object.freeze({
    name: 'to-spec',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'planning',
    titleZh: '冻结规格与验证接缝',
    description: '通读已结案决策票与调研结论，确认最高层验证接缝并冻结规格 (Freeze spec & verification seam)',
    order: 80,
    requiresInitializedWorkspace: true,
    workItemTargetKind: 'spec',
    keywords: ['spec', 'freeze', 'seam', '规格', '定稿', '验证接缝'],
  }),
  Object.freeze({
    name: 'to-tickets',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'planning',
    titleZh: '垂直切片与依赖图落盘',
    description: '先展示切片草案并完成拍板，再两阶段原子落盘执行切片与依赖边 (Slice spec into dependency DAG)',
    order: 90,
    requiresInitializedWorkspace: true,
    workItemTargetKind: 'slice',
    keywords: ['tickets', 'slices', 'dag', '切片', '任务图', '拆分'],
  }),

  // ── 3. Execution, Three Brakes & Delivery ─────────────────────────────
  Object.freeze({
    name: 'implement',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'execution',
    titleZh: '单票端到端实现',
    description: '在顶层 Fresh 会话推进单张执行切片并完整通过三道刹车 (Implement a single execution slice)',
    order: 100,
    requiresInitializedWorkspace: true,
    workItemTargetKind: 'slice',
    keywords: ['implement', 'slice', '单票', '执行', '实现'],
    confusables: Object.freeze([
      Object.freeze({
        withSkill: 'implement-spec',
        distinction: '只推进单张切片或需频繁交互时用 /implement；按前沿并发推进整份规格时用 /implement-spec。',
      }),
    ]),
  }),
  Object.freeze({
    name: 'implement-spec',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'execution',
    titleZh: '整框规格并发推进',
    description: '按可执行前沿在双轨隔离环境并发推进多张切片并统一复核签收 (Parallel spec execution)',
    order: 110,
    requiresInitializedWorkspace: true,
    workItemTargetKind: 'spec',
    keywords: ['implement-spec', 'parallel', 'worktree', '整框', '并发', '前沿'],
  }),
  Object.freeze({
    name: 'tdd',
    role: 'methodology',
    invocationPolicy: 'composable',
    category: 'execution',
    titleZh: '测试驱动红绿循环',
    description: '在验证接缝上按红灯到绿灯垂直切片编写测试与最小实现 (Test-driven red-green workflow)',
    order: 120,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['tdd', 'test', 'red-green', '测试驱动'],
  }),
  Object.freeze({
    name: 'code-review',
    role: 'methodology',
    invocationPolicy: 'composable',
    category: 'execution',
    titleZh: '冷眼双轴代码复核',
    description: '以独立视角分栏输出规范轴（Standards）与规格轴（Spec）复核结论 (Dual-axis code review)',
    order: 130,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['code-review', 'review', 'standards', '复核', '代码评审'],
    confusables: Object.freeze([
      Object.freeze({
        withSkill: 'paper-review',
        distinction: '复核代码实现与工程规格用 /code-review；审阅科研论文手稿与主张边界用 /paper-review。',
      }),
    ]),
  }),
  Object.freeze({
    name: 'pr',
    role: 'methodology',
    invocationPolicy: 'composable',
    category: 'execution',
    titleZh: '交付证据摘要（Show-Me）',
    description: '生成结构化交付证据摘要、影响半径与前后对照，用于刹车 3 人工签收 (PR & delivery brief)',
    order: 140,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['pr', 'delivery', 'brief', 'show-me', '交付', '签收', '证据摘要'],
  }),

  // ── 4. Diagnostics & Retrospective ────────────────────────────────────
  Object.freeze({
    name: 'diagnosing-bugs',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'diagnosis',
    titleZh: '六阶段故障诊断环',
    description: '按脱敏、实跑变红、最小化、假说、单变量探针与回归修复排查代码与管线故障 (Six-phase bug diagnosis)',
    order: 150,
    requiresInitializedWorkspace: true,
    workItemTargetKind: 'diagnostic',
    keywords: ['bug', 'debug', 'diagnose', 'error', 'drift', '报错', '故障', '排查', '数值漂移'],
  }),
  Object.freeze({
    name: 'retro',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'diagnosis',
    titleZh: '阶段复盘与门禁沉淀',
    description: '在只读 Fresh 会话回溯脱敏日志，生成可勾选规范与确定性门禁提案 (Retrospective & guardrails)',
    order: 160,
    requiresInitializedWorkspace: true,
    workItemTargetKind: null,
    keywords: ['retro', 'retrospective', 'guardrail', '复盘', '门禁', '经验沉淀'],
  }),

  // ── 5. Architecture & Deep Modules ────────────────────────────────────
  Object.freeze({
    name: 'improve-codebase-architecture',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'architecture',
    titleZh: '架构深化只读审计',
    description: '在只读沙箱审计代码与分析管线结构退化，产出离线可交互审计报告 (Architecture deepening audit)',
    order: 170,
    requiresInitializedWorkspace: true,
    workItemTargetKind: null,
    keywords: ['architecture', 'audit', 'refactor', 'deep module', '架构审计', '重构'],
  }),
  Object.freeze({
    name: 'codebase-design',
    role: 'methodology',
    invocationPolicy: 'composable',
    category: 'architecture',
    titleZh: '深模块设计词汇',
    description: '提供模块边界、接缝与深接口设计评估标准，供审计与立题复用 (Deep-module design vocabulary)',
    order: 175,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['codebase-design', 'module', 'interface', 'seam', '深模块', '边界'],
  }),
  Object.freeze({
    name: 'setup-ts-deep-modules',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'architecture',
    titleZh: 'TS 深模块边界约束',
    description: '为 TypeScript 工程配置模块边界与依赖方向校验规则 (TypeScript deep-module boundary checks)',
    order: 180,
    requiresInitializedWorkspace: true,
    requiresWorkspaceSignals: Object.freeze(['typescript']),
    workItemTargetKind: null,
    keywords: ['typescript', 'ts', 'dependency-cruiser', 'deep-modules', '边界规则'],
  }),

  // ── 6. Human Collaboration, Learning, Handoff & Chief of Staff ────────
  Object.freeze({
    name: 'teach',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'collaboration',
    titleZh: '状态化学习工作区',
    description: '建立隔离局部词表的跨学科学习分支与离线交互课节，学懂后再升格术语 (Stateful learning workspace)',
    order: 190,
    requiresInitializedWorkspace: true,
    workItemTargetKind: null,
    keywords: ['teach', 'learn', 'course', '学习', '补课', '课节'],
  }),
  Object.freeze({
    name: 'to-questionnaire',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'collaboration',
    titleZh: '异步发现问卷',
    description: '向合作者或领域专家导出结构化征询问卷，回收后再人工升格回填 (Async discovery questionnaire)',
    order: 200,
    requiresInitializedWorkspace: true,
    workItemTargetKind: null,
    keywords: ['questionnaire', 'survey', 'collaborator', '问卷', '征询', '合作者'],
  }),
  Object.freeze({
    name: 'wizard',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'collaboration',
    titleZh: '密钥零经手人工向导',
    description: '用桌面分步抽屉或脚本模板完成需人工操作的凭证与迁移步骤，密钥不入上下文 (Zero-secret human wizard)',
    order: 210,
    requiresInitializedWorkspace: true,
    workItemTargetKind: null,
    keywords: ['wizard', 'secret', 'env', 'credential', '向导', '密钥', '配置', '凭证'],
  }),
  Object.freeze({
    name: 'wait-what',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'collaboration',
    titleZh: '原地白话拆解概念',
    description: '在当前会话原地用平实中文讲清生词或机制，不建节点也不写盘 (Zero-side-effect term explanation)',
    order: 220,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['wait-what', 'explain', 'jargon', '白话', '解释', '什么意思'],
  }),
  Object.freeze({
    name: 'handoff',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'collaboration',
    titleZh: '跨会话便携交接包',
    description: '生成脱敏指针交接信封，一键拉起 Fresh 顶层会话续跑或导出 Markdown (Portable session handoff)',
    order: 230,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['handoff', 'context', 'fresh', '交接', '换窗', '续跑'],
  }),
  Object.freeze({
    name: 'claude-handoff',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'collaboration',
    titleZh: '跨工具便携交接（已并入 /handoff）',
    description: '上游跨会话交接能力，已统一吸收进 /handoff 出口 (Absorbed into /handoff)',
    order: 231,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    absorbedInto: 'handoff',
    hiddenFromMenu: true,
    keywords: ['claude-handoff', 'handoff'],
  }),
  Object.freeze({
    name: 'chief-of-staff',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'collaboration',
    titleZh: '长程课题主控台',
    description: '依托工作区百科统筹跨会话长周期课题，自动委派只读巡检并汇报决策简报 (Long-horizon coordinator)',
    order: 240,
    requiresInitializedWorkspace: true,
    workItemTargetKind: null,
    keywords: ['chief-of-staff', 'wiki', 'coordinator', '主控台', '长期统筹', '百科'],
  }),
  Object.freeze({
    name: 'writing-for-agents',
    role: 'methodology',
    invocationPolicy: 'composable',
    category: 'collaboration',
    titleZh: '编写 Agent 协作文档',
    description: '起草或精简 AGENTS.md、技能说明与项目规则，保持清晰低歧义 (Authoring agent docs & skills)',
    order: 245,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['writing-for-agents', 'agents.md', 'skill', '规则文档'],
  }),

  // ── 7. Long-Form Writing Trilogy (Strictly Isolated from /paper-draft) ─
  Object.freeze({
    name: 'writing-fragments',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'writing',
    titleZh: '长文素材碎片整理',
    description: '在用户内容目录收集并整理零 Frontmatter 的纯净 Markdown 写作素材 (Pure Markdown writing fragments)',
    order: 250,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['writing-fragments', 'fragments', 'notes', '素材', '碎片', '写作'],
    confusables: Object.freeze([
      Object.freeze({
        withSkill: 'paper-draft',
        distinction: '写博客、科普或叙事长文用 writing-* 系列；写受冻结证据门禁约束的学术论文用 /paper-draft。',
      }),
    ]),
  }),
  Object.freeze({
    name: 'writing-beats',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'writing',
    titleZh: '概念接地与节拍编排',
    description: '围绕概念接地约束规划 2–3 条候选叙事节拍，先确立前提再推进论述 (Concept-grounded writing beats)',
    order: 255,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['writing-beats', 'beats', 'outline', '节拍', '大纲', '概念接地'],
  }),
  Object.freeze({
    name: 'writing-shape',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'writing',
    titleZh: '长文成稿与润色',
    description: '写前重读磁盘保留手改，按概念接地顺序把节拍塑形为完整 Markdown 文稿 (Shape draft preserving edits)',
    order: 260,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['writing-shape', 'essay', 'blog', '成稿', '长文'],
  }),

  // ── 8. Periodic Loops & Software Factory ──────────────────────────────
  Object.freeze({
    name: 'loop-me',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'automation',
    titleZh: '只读周期循环巡检',
    description: '把文献追踪、百科巡检等重复工作沉淀为只读周期循环，只推送决策简报 (Read-only periodic loop)',
    order: 270,
    requiresInitializedWorkspace: true,
    workItemTargetKind: null,
    keywords: ['loop', 'loop-me', 'periodic', 'schedule', '周期循环', '定时巡检'],
    confusables: Object.freeze([
      Object.freeze({
        withSkill: 'software-factory',
        distinction: '只读巡检和定期汇报用 /loop-me；涉及写态改动或批量分析流水线时用 /software-factory。',
      }),
    ]),
  }),
  Object.freeze({
    name: 'software-factory',
    role: 'methodology',
    invocationPolicy: 'user-only',
    category: 'automation',
    titleZh: '自动化工厂蓝图',
    description: '建模含三道刹车与分级激活门禁的无人值守批量分析或工程流水线 (Automated factory blueprint)',
    order: 280,
    requiresInitializedWorkspace: true,
    workItemTargetKind: null,
    keywords: ['factory', 'software-factory', 'pipeline', 'batch', '自动化工厂', '批量流水线'],
  }),
]);

/**
 * Base Research Action Skills (can be extended by domain packs).
 */
export const PHYTORY_RESEARCH_ACTION_SKILLS = Object.freeze([
  Object.freeze({
    name: 'lit-review',
    role: 'research-action',
    invocationPolicy: 'user-only',
    category: 'research-action',
    titleZh: '开放文献检索与审计',
    description: '检索学术数据库并产出结构化文献审计卡与撤稿核验清单 (Open literature search & citation audit)',
    order: 310,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['literature', 'papers', 'citation', 'prisma', '文献', '综述', '查论文'],
  }),
  Object.freeze({
    name: 'flint-charts',
    role: 'research-action',
    invocationPolicy: 'composable',
    category: 'research-action',
    titleZh: '探索与统计图表',
    description: '调用 Python 或 R 统计脚本生成带数据哈希溯源的交互式分析图表 (Exploratory & statistical charts)',
    order: 320,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['chart', 'plot', 'stats', 'statistics', '图表', '统计', '可视化'],
  }),
  Object.freeze({
    name: 'paper-plot',
    role: 'research-action',
    invocationPolicy: 'user-only',
    category: 'research-action',
    titleZh: '期刊出版级图表',
    description: '基于已核验数据或显式占位模板生成符合期刊规格的矢量图 (Publication-grade figures)',
    order: 330,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['paper-plot', 'figure', 'svg', 'pdf', '期刊图', '出版图', '排版图'],
  }),
  Object.freeze({
    name: 'paper-draft',
    role: 'research-action',
    invocationPolicy: 'user-only',
    category: 'research-action',
    titleZh: '学术论文草稿起草',
    description: '基于冻结证据与非主张表起草学术文稿，执行六层去 AI 腔门禁 (Evidence-gated academic paper draft)',
    order: 340,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['paper-draft', 'manuscript', 'draft', '论文', '手稿', '起草'],
  }),
  Object.freeze({
    name: 'paper-review',
    role: 'research-action',
    invocationPolicy: 'user-only',
    category: 'research-action',
    titleZh: '只读四维学术审稿',
    description: '从证据边界、统计方法、叙事结构与表达四维只读审阅论文手稿 (Read-only 4D academic peer review)',
    order: 350,
    requiresInitializedWorkspace: false,
    workItemTargetKind: null,
    keywords: ['paper-review', 'peer-review', '审稿', '论文评审'],
  }),
]);

export const PHYTORY_SKILLS_CATALOG = Object.freeze([
  ...PHYTORY_METHODOLOGY_SKILLS,
  ...PHYTORY_RESEARCH_ACTION_SKILLS,
]);

const BASE_SKILL_MAP = new Map(PHYTORY_SKILLS_CATALOG.map((skill) => [skill.name, skill]));

export const BASE_PHYTORY_SLASH_COMMANDS = Object.freeze(
  PHYTORY_SKILLS_CATALOG.map((skill) => skill.name),
);

export const METHODOLOGY_TRUTH_SKILL_NAMES = Object.freeze(
  PHYTORY_METHODOLOGY_SKILLS
    .filter((skill) => skill.requiresInitializedWorkspace === true)
    .map((skill) => skill.name),
);

export function getPhytorySkillMetadata(rawName) {
  if (typeof rawName !== 'string') return undefined;
  const normalized = rawName.trim().replace(/^\/+/, '').toLowerCase();
  return BASE_SKILL_MAP.get(normalized);
}

/**
 * Filter catalog skills by workspace signals and menu visibility.
 */
export function filterVisibleCatalogSkills(
  skills,
  { workspaceSignals = [], includeHidden = false } = {},
) {
  const signalSet = new Set(
    (Array.isArray(workspaceSignals) ? workspaceSignals : [])
      .map((s) => String(s).trim().toLowerCase())
      .filter(Boolean),
  );
  return (Array.isArray(skills) ? skills : []).filter((skill) => {
    if (!skill || typeof skill.name !== 'string') return false;
    if (!includeHidden && skill.hiddenFromMenu === true) return false;
    const reqs = Array.isArray(skill.requiresWorkspaceSignals) ? skill.requiresWorkspaceSignals : [];
    for (const req of reqs) {
      if (!signalSet.has(String(req).trim().toLowerCase())) {
        return false;
      }
    }
    return true;
  });
}

/**
 * Build the effective skills catalog combining base 35 methodology + 5 research-action
 * skills with domain pack registered extensions, enforcing base symbol protection and
 * workspace visibility signals.
 */
export function buildEffectiveSkillsCatalog({
  workspaceSignals = [],
  domainSkills = [],
  includeHidden = false,
} = {}) {
  const combined = [...PHYTORY_SKILLS_CATALOG];
  const seen = new Set(combined.map((s) => s.name));
  let domainOrder = 400;

  for (const raw of Array.isArray(domainSkills) ? domainSkills : []) {
    if (!raw || typeof raw !== 'object' || typeof raw.name !== 'string') continue;
    const name = raw.name.trim().replace(/^\/+/, '');
    if (!name || seen.has(name) || EXCLUDED_UPSTREAM_MISC_SKILLS.includes(name)) continue;
    if (name.startsWith('ask-') && name !== 'ask-phytory') continue;
    seen.add(name);
    const role = raw.role === 'methodology' ? 'methodology' : 'research-action';
    const invocationPolicy = raw.invocationPolicy === 'composable' ? 'composable' : 'user-only';
    const requiresWorkspaceSignals = Array.isArray(raw.requiresWorkspaceSignals)
      ? Object.freeze(raw.requiresWorkspaceSignals.map((s) => String(s).trim()).filter(Boolean))
      : undefined;
    combined.push(
      Object.freeze({
        name,
        role,
        invocationPolicy,
        category: role === 'methodology' ? 'planning' : 'research-action',
        titleZh: typeof raw.titleZh === 'string' && raw.titleZh.trim() ? raw.titleZh.trim() : name,
        description: typeof raw.description === 'string' && raw.description.trim()
          ? raw.description.trim()
          : '领域包扩展科研技能',
        order: typeof raw.order === 'number' && Number.isFinite(raw.order) ? raw.order : domainOrder++,
        requiresInitializedWorkspace: raw.requiresInitializedWorkspace === true,
        workItemTargetKind: raw.workItemTargetKind ?? null,
        ...(requiresWorkspaceSignals?.length ? { requiresWorkspaceSignals } : {}),
        ...(typeof raw.domainPackId === 'string' && raw.domainPackId.trim()
          ? { domainPackId: raw.domainPackId.trim() }
          : {}),
        ...(typeof raw.insertAfter === 'string' && raw.insertAfter.trim()
          ? { insertAfter: raw.insertAfter.trim() }
          : {}),
        ...(Array.isArray(raw.keywords) ? { keywords: Object.freeze([...raw.keywords]) } : {}),
      }),
    );
  }

  return filterVisibleCatalogSkills(combined, { workspaceSignals, includeHidden });
}

export class SkillInvocationGuardError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'SkillInvocationGuardError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

/**
 * Enforce the `user-only` redline: no other skill, model turn, or subagent may
 * silently invoke a `user-only` skill (including `lit-review`, `paper-plot`,
 * `paper-draft`, `paper-review`, `improve-codebase-architecture`, etc.).
 */
export function assertSkillInvocationAllowed({
  targetSkill,
  callerSkill = null,
  invokedBy = 'user',
  catalog = PHYTORY_SKILLS_CATALOG,
}) {
  const normalizedTarget = typeof targetSkill === 'string'
    ? targetSkill.trim().replace(/^\/+/, '').toLowerCase()
    : '';
  if (!normalizedTarget) {
    return {
      allowed: false,
      code: 'INVALID_SKILL_NAME',
      message: '目标技能名称为空，无法校验调用权。',
    };
  }
  if (normalizedTarget.startsWith('ask-') && normalizedTarget !== 'ask-phytory') {
    return {
      allowed: false,
      code: 'RETIRED_SKILL',
      message: `旧路由入口 /${normalizedTarget} 已停用，请改用 /ask-phytory。`,
    };
  }

  const list = Array.isArray(catalog) ? catalog : PHYTORY_SKILLS_CATALOG;
  const meta = list.find((s) => s && s.name === normalizedTarget) ?? BASE_SKILL_MAP.get(normalizedTarget);

  if (invokedBy === 'user' && !callerSkill) {
    return { allowed: true, skill: meta ?? null };
  }

  const isUserOnly = meta
    ? meta.invocationPolicy === 'user-only' || meta.modelInvocable === false
    : false;

  if (isUserOnly) {
    const callerLabel = callerSkill ? `技能 /${String(callerSkill).replace(/^\/+/, '')}` : `非人工调用方（${invokedBy}）`;
    return {
      allowed: false,
      code: 'USER_ONLY_SKILL_FORBIDDEN',
      skill: meta,
      message: `/${normalizedTarget} 属于仅人工触发（user-only）技能，禁止由 ${callerLabel} 静默调用；请停在可点击状态，等待用户主动触发。`,
    };
  }

  return { allowed: true, skill: meta ?? null };
}

export function guardSkillInvocation(input) {
  const result = assertSkillInvocationAllowed(input);
  if (!result.allowed) {
    throw new SkillInvocationGuardError(result.code, result.message, {
      targetSkill: input?.targetSkill,
      callerSkill: input?.callerSkill ?? null,
      invokedBy: input?.invokedBy ?? 'unknown',
    });
  }
  return result;
}
