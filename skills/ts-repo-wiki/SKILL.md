---
name: ts-repo-wiki
description: >-
  构建、刷新和增量维护 TypeScript 项目的 `.agents/wiki/` 双层知识库（基于 TS AST 的组件 Props/Variant
  索引、模块依赖 Mermaid 图谱与业务架构语义 Wiki）。当工作区缺少 `.agents/wiki/`、用户要求生成项目图谱、
  或在完成功能迭代收尾需要同步架构记忆时激活此技能。
---

# TypeScript 仓库图谱与增量 Wiki 技能（`ts-repo-wiki`）

本技能通过“**确定性 AST 图谱（零幻觉、秒级生成） + 增量编译型业务 Wiki（Karpathy `llm-wiki` 模式）**”双层结构，解决大项目找不到既有实现、不知道组件有哪些变体、跨会话失忆的问题。

## 目录结构约定（项目根目录下）

```text
.agents/wiki/
├── INDEX.md                      # 知识库总入口（导航 + 模块职责速览，LLM 增量维护）
├── SYSTEM_PATTERNS.md            # 技术栈约定、状态/请求模式、UI 组件扩展规范（LLM 增量维护）
├── PITFALLS.md                   # 高频踩坑与 Review 打回错题本（严控 <= 30 条，原位去重更新）
├── domains/                      # 按业务域/核心特性划分的语义词条卡片（按需创建，增量覆写）
│   └── <domain>.md
└── _generated/                   # 脚本自动生成（禁止手改，随时重跑覆盖）
    ├── COMPONENT_INDEX.md        # 导出组件、Props 类型、Variant/Union 变体清单 + Hooks/Utils 索引
    ├── MODULE_GRAPH.md           # 模块拓扑 Mermaid 图、高频核心基础件榜单（Hubs）、反向依赖查询
    ├── graph.json                # 机器可读的符号与依赖边索引（供内置搜索 / Node 跨平台脚本秒查影响面）
    └── graph-viewer.html         # 面向人类的零依赖离线交互式可视化看板（L1拓扑 / L2爆炸半径 / L3组件变体库）
```

## 操作流程

### 0. 首次初始化向导：探测本机 Coding CLI 并让用户自选各阶段模型

在首次初始化仓库，或检测到项目 `.agents/swarm-forge.json` 与全局 `~/.gemini/config/swarm-forge.json` **均不存在**（或用户要求重新配置模型）时执行：

1. **并行探测环境**：
   - 运行本插件根目录的环境探测脚本（相对本技能路径为 `../../scripts/detect_env.mjs`，全局插件通常位于 `~/.gemini/config/plugins/swarm-forge/scripts/detect_env.mjs`），检测本机已安装的外部 Coding CLI（支持 `codex`、`claude`、`gemini`、`opencode`）：
     ```bash
     node "<resolved-plugin-root>/scripts/detect_env.mjs" "<项目根目录绝对路径>"
     ```
     *(**Standalone `npx skills` 降级**：若仅单独安装了 `skills/` 导致根目录 `scripts/detect_env.mjs` 不存在，跳过该脚本，直接按 `swarm{action:"models"}` 配置原生模型，或按需用 `codex --version` / `claude --version` 手动探测本机 CLI。)*
   - 同步调用 `swarm{action: "models", all: true}`（若当前会话已挂载 `swarm` 工具）核验当前账号真实可用模型，**不盲目假设硬编码 ID 存在**。
2. **用 `ask_question` 弹出 3 个阶段模型自选框（首选项带 `(Recommended)`；若 `ask_question` 不可用则降级为纯文本编号提问等待确认）**：
   - **Q1 扫描与 Wiki 阶段（`scout` / `wiki`）**：默认 `(Recommended) Gemini Helium (Medium) [gemini-helium-medium]`（极速省额），备选 `Gemini 4 Hydrogen (Medium/High)`；
   - **Q2 编码工兵阶段（`author-*`）**：默认 `(Recommended) 常规切片 Gemini 4 Hydrogen (High) + 核心攻坚 Gemini 4 Neon (High)`，可选全 `Gemini 4 Neon (High)` 或全 `Gemini 4 Hydrogen (High)`；
   - **Q3 Review 终审阶段（`reviewer`，兼容不同订阅/PAYG 额度与交叉评审；Neon/Carbon/Claude 5.5 需对应合规订阅或 PAYG 权限）**：
     - `(Recommended) Mode A — Antigravity 原生 Claude 5.5：日常 claude-sonnet-5-5-high，高危升级 claude-opus-5-5-high（需合规订阅/PAYG）`
     - `Mode B — Antigravity 原生纯 Gemini 异构终审（零 Claude 消耗）：统一使用 gemini-4-carbon-high（禁止与 authorCore 同为 neon）`
     - **动态追加本机探测到的受支持外部 Coding CLI（Mode C）**（仅列出实测存在的 `codex` / `claude` / `gemini` / `opencode`；默认走目标 CLI 默认模型，或由用户显式填写已验证的 `--model` 标识，**严禁硬编码未验证短别名**）。
3. **落盘配置文件**：将用户选择写入项目 `.agents/swarm-forge.json`（若用户选择全局生效则写入 `~/.gemini/config/swarm-forge.json`），结构示例：
   ```json
   {
     "scout": "gemini-helium-medium",
     "wiki": "gemini-helium-medium",
     "authorSlice": "gemini-4-hydrogen-high",
     "authorCore": "gemini-4-neon-high",
     "reviewer": {
       "mode": "swarm-model",
       "defaultModel": "claude-sonnet-5-5-high",
       "highRiskModel": "claude-opus-5-5-high",
       "fallbackModel": "gemini-4-carbon-high"
     }
   }
   ```
   *(若用户选了 Mode C 外部 CLI，例如 Codex CLI，可省略 `"model"` 使用 CLI 默认模型或填写用户本机已验证模型名：`"reviewer": { "mode": "external-cli", "cli": "codex", "runnerModel": "gemini-4-neon-medium", "fallbackModel": "gemini-4-carbon-high" }`)*

### 1. 运行 AST 图谱扫描脚本（生成 `_generated/` 与初始化骨架）

仅在 **TypeScript / JavaScript 仓库**运行本技能自带的扫描脚本 [scan_ts_graph.mjs](./scripts/scan_ts_graph.mjs)（位于当前 `SKILL.md` 同级的 `scripts/scan_ts_graph.mjs`；需要 Node.js >= 18，优先动态加载工作区 `node_modules/typescript` 做完整 AST 解析，未安装时自动降级为正则解析）：

```bash
node "<resolved-skill-dir>/scripts/scan_ts_graph.mjs" "<项目根目录绝对路径>"
```

脚本会在数秒内生成/刷新 `_generated/COMPONENT_INDEX.md`、`_generated/MODULE_GRAPH.md`、`_generated/graph.json` 与 `_generated/graph-viewer.html`；若 `INDEX.md` 或 `SYSTEM_PATTERNS.md` 尚不存在，会自动创建初始模板（不会覆盖已有人工/AI 总结）。

### 2. 首次初始化语义层（仅当 `SYSTEM_PATTERNS.md` 仍为初始占位符时）

1. 阅读刚生成的 `_generated/MODULE_GRAPH.md`（看核心 Hub 文件与目录分层）和 `package.json` / `tsconfig.json`。
2. 抽样阅读排名前 3~5 的高频基础组件或核心工具文件，摸清该仓库的真实惯例：
   - UI 与样式体系（如 Tailwind / CSS Modules / shadcn / Antd / Radix / CVA `cva()` 变体写法）；
   - 状态管理与数据请求封装（如 Zustand / TanStack Query / Pinia / Server Actions）；
   - 目录职责边界与命名规范。
3. 将这些事实精炼写入 `.agents/wiki/SYSTEM_PATTERNS.md` 与 `.agents/wiki/INDEX.md`（每个文件控制在 150 行以内，只写架构干货与真实路径，不写空话）。

### 3. 功能迭代后的增量编译回写（Post-Delivery Wiki Update）

每次完成跨文件新功能、新增组件变体或模块重构后：

1. **先重跑扫描脚本**，确保 `_generated/` 中的组件变体表和依赖边与最新代码严格一致。
2. **像维护百科词条一样“原位编译更新”，严禁追加流水账（No Changelog Bloat）**：
   - 若本次为某现有组件新增了变体或使用约束，或在某个业务域沉淀了关键状态流转规则，直接修改 `.agents/wiki/SYSTEM_PATTERNS.md` 或 `.agents/wiki/domains/<domain>.md` 对应章节的当前状态描述；
   - 若删除或废弃了旧模块，直接从词条中清理过时描述；
   - **提炼 Review 错题本与防冲突裁剪（`PITFALLS.md`）**：
     - **记根因不记日志**：若本次开发曾被 `reviewer` 打回，必须按 `- **[domain/topic]** Why: <机制根因> | Rule: <禁止 X -> 必须 Y>` 格式写入（写清“为什么错”而非“哪次错了”，绝不记日期流水账）；
     - **同主键覆写防打架（Keyed Supersede）**：写入前必查现有条目，若已存在相同 `[domain/topic]` 或近似说法，**直接整条覆写淘汰旧表述**，严禁同一毛病并存两三种互相打架的说法；
     - **满 20 条强制裁剪 + 五层结构化退出**：当条目 **> 20 条**（或周度巡检时），执行一次全量裁剪——合并同源条目、解决冲突只留最新权威说法，并将反复出现 2 次以上的失误推动按 **“架构收拢唯一入口 > TS 类型锁死 > Lint/脚本门禁 > 行为测试”** 固化进代码结构，固化后立即从 `PITFALLS.md` 删除该文字规则（硬上限 `<= 30` 条）；
   - 更新 `.agents/wiki/INDEX.md` 中的域词条链接表。

### 4. 可选：周度自我进化巡检（配合 Antigravity `/schedule`）

若用户希望定期迭代团队规范，可建议创建每周一次的定时任务（先用 `swarm{action:"models"}` 选定可用主力模型）：读取 `.agents/wiki/PITFALLS.md` 中反复出现的最高频痛点，向用户提议 **唯一 1 条** 最具杠杆率的 `SYSTEM_PATTERNS.md` 或项目级 `.agents/rules/` 改进草案，待用户确认后生效。
- **降级路径**：若当前环境不支持 `/schedule`，改为人工按周触发一次“复盘 `.agents/wiki/PITFALLS.md` 并提议一条架构固化改进”的常规对话即可。

## 人类可视化浏览支持（双模式，含 CLI 降级）

1. **离线交互式看板（零依赖、全平台可用）**：每次运行 `scan_ts_graph.mjs` 会自动生成 `.agents/wiki/_generated/graph-viewer.html`（支持 L1 三栏模块拓扑与循环依赖标红、L2 单文件上下游爆炸半径追踪、L3 组件变体画廊与实时搜索）。生成完成后直接向用户提供可点击的本地 `file://` 路径链接，浏览器打开即看。
2. **对话内即时交互渲染（`generative_ui` — 仅 Antigravity App 可用）**：
   - 在 **Antigravity App** 中，当用户要求在对话内可视化依赖图/组件关系时，读取 `.agents/wiki/_generated/graph.json`，激活内置 `generative_ui` 技能即时渲染，并附上 `graph-viewer.html` 离线版链接；
   - **CLI / 不可用降级**：在 `agy` CLI 或未挂载 `generative_ui` 的环境中，**不要尝试调用 `generative_ui`**，直接提供 `.agents/wiki/_generated/graph-viewer.html` 的本地可点击路径，并视需要内联输出 `MODULE_GRAPH.md` 的精简 Mermaid 摘要。

## 跨平台检索与影响面分析技巧（Windows / macOS / Linux 通用）

- **查可复用组件或变体**：优先直接使用 Agent 内置文件搜索/读取工具查阅 `.agents/wiki/_generated/COMPONENT_INDEX.md`（无需依赖平台专属 Shell 命令）。
- **区分引用口径**：组件的 `fanIn` 按导入该符号的文件数去重，不计纯类型引用；命名空间或动态导入按所有可见导出估算。文件的 `importedBy` 包含经多层转导出的使用方（含类型依赖），`directImportedBy` 则保留直接导入或转导出该文件的模块。降级解析为启发式识别，关键影响面需与实际代码核对。
- **查改某文件会影响谁（Blast Radius）**：跨平台统一使用内置读文件工具或 Node.js 单行命令（在 Windows PowerShell / macOS / Linux 行为完全一致）：
  ```bash
  node -e "const g = JSON.parse(require('fs').readFileSync('.agents/wiki/_generated/graph.json','utf8')); console.log((g.importedBy['src/components/Button.tsx'] || []).join('\n'));"
  ```
  *(Unix/macOS 且装有 `jq` 时亦可使用 `jq -r '.importedBy["src/components/Button.tsx"][]?' .agents/wiki/_generated/graph.json`。)*
