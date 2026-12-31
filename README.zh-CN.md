<div align="center">
  <img src="./assets/logo.svg" width="96" height="96" alt="Swarm Forge Logo" />
  <h1>agy-swarm-forge</h1>
  <p><strong>从 60 分“能跑就行”到 95 分“免督促一次交付”的 TypeScript 异构多代理工程方法论插件</strong></p>
  <p>
    <a href="./README.md">English</a> · 简体中文
  </p>
</div>

---

**`agy-swarm-forge`** 是一套专为 **Google Antigravity** 打造的端到端研发方法论插件，面向中大型 **TypeScript** 全栈与前端工程团队。*（也支持通过 `npx skills` 仅安装部分 Skills，详见[快速安装](#快速安装)。）*

## 工作流示例对比（Before / After 演示）

<p align="center">
  <img src="./assets/before-after-zh.png" alt="工作流示例对比：无结构早期原生 /swarm vs agy-swarm-forge" width="100%" />
</p>

> [!NOTE]
> 上图中的 `15 分钟 vs 4 分钟` 为**单次 TypeScript 需求交付的示意性工作流示例**（对比无契约的早期裸开 `/swarm` 与启用 `agy-swarm-forge` 模式 A / Claude Sonnet 5.5 审查的流程），**并非**通用或可复现的基准评测数据。

- **无结构早期 `/swarm` 示例（15 分钟）**：单轮黑盒思考动辄 2~3 分钟（`196s` / `74s` / `55s` / `148s`）且全程零播报；任务在公告板 `#49–#51` 反复查板空转，中途临时切模；缺少前置需求契约与独立终审门禁。
- **结构化 `agy-swarm-forge` 示例（4 分钟闭环）**：
  1. **14 秒透明对齐**：先读 `.agents/wiki/` 知识库，一句话播报意图并将边界落盘为极简契约，不倾倒冗长样板技术计划；
  2. **3 分钟异构并发**：按模块复杂度并行派发 `Gemini 4 Hydrogen`（`author-sidebar`）与 `Gemini 4 Neon`（`author-inbox`）在隔离工作区推进，再由主控干净合入；
  3. **1 分钟跨家族终审 + 图谱同步**：移交独立跨家族终审官（本次模式 A 示例使用 Claude Sonnet 5.5）执行只读对抗式审查与有界影响面测试，**95/100 PASS** 交付并自动同步仓库 AST 图谱与 Wiki。

### 原生 Antigravity 能力与 `agy-swarm-forge` 的分工

当前版本的 Google Antigravity 已在平台层原生解决了许多底层多代理协同问题：

- **原生 `/swarm`** 已内置 `swarm_wait`、`swarm_monitor`、`channels`、点对点 `@name` 交接与 `[done]` 完结信号；
- **原生 Orchestrator**（`gemini-pro-orchestrator` / `gemini-pro-orchestrator-neon`）开箱即提供规划/执行异构分工；
- **原生 `run_workflow`** 支持基于 Python 的确定性、带预算控制的 `parallel` / `pipeline` / `phase` 编排。

如果是通用、多语言或临时性的多代理任务，建议直接使用上述 Antigravity 原生能力；当你希望在 **TypeScript 工程仓库**中叠加一套成体系的方法论（确定性 TS AST 组件变体索引与爆炸半径图谱、`grill-spec` 实证式需求拷问、技术栈范式库、组件变体优先纪律、以及实证制跨家族对抗终审评分卡）时，再启用 **`agy-swarm-forge`**。

---

## 为什么做这个项目？

AI 编程代理单点编码能力已经很强，但在真实中大型项目里往往卡在 **60~70 分**，剩下 30 分需要开发者反复催促返工：

1. **爱重复造轮子**：新需求一来直接新建组件/新模块，而不是在既有组件上扩展 `variant / size / slot` Props 或顺着既有链路增量演进；
2. **跨会话失忆 & 缺少全局视野**：项目变大后不知道已有能力在哪、改一个底层文件会影响哪些调用方；
3. **冗长技术计划浪费人类注意力**：动辄输出几百行内部样板细节求审批，而真正重要的交互边界与异常四态却没对齐（同时对高危数据库迁移或破坏性公共 API 变更，仍保留人工确认）；
4. **自己写自己审必然放水**：缺乏独立只读视角的对抗式 Code Review；单挂重推理模型又会导致日常对话卡顿不跟手。

---

## 核心工作流架构

```mermaid
flowchart LR
  A["用户提出需求"] --> B{"颗粒度路由（TS/JS 仓库）"}
  B -->|"5分钟内单文件微调"| C["极速直出通道\n查复用 -> 修改 -> 局部自检"]
  B -->|"跨文件新功能 / 重构"| D["1. grill-spec\n静默查图谱 + 选择题拷问边界"]
  D --> E["锁定极简契约\n.agents/specs/*.md"]
  E --> F{"执行模式"}
  F -->|"默认 / 单代理推进"| F1["单代理 / Orchestrator /\nrun_workflow"]
  F -->|"用户显式启用 /swarm"| F2["2. swarm-delivery\n异构模型蜂巢并发推进"]
  subgraph Swarm["跨模型家族异构 Swarm 蜂巢闭环"]
    S1["scout (gemini-helium-medium / hydrogen)\nAST图谱 + 领域架构最佳实践"] --> S2["author-* (gemini-4-hydrogen-high / neon-high)\n6字段NEVER契约 + 局部类型检查与秒测"]
    S2 --> M["coordinator 合入\n干净合并 share 工作区分支"]
    M --> S3["reviewer (Claude 5.5 / Gemini 4 Carbon / 外部 CLI)\n跨架构对抗终审 + 有界影响面测试 >= 90"]
    S3 -->|"未达标打回 (最多2轮)"| S2
    S3 -->|"满2轮先质疑前提防空转"| H["主控升模或提炼单点决策"]
    S3 -->|"通过"| S4["wiki (gemini-helium-medium / hydrogen)\n刷新AST图谱 + Wiki + PITFALLS错题本"]
  end
  F2 --> Swarm
  Swarm --> G["向用户交付生产级成品"]
```

---

## 核心模块（Skills + Rules + AST Graph + Hook）

| 组件 | 类型 | 作用说明 |
| :--- | :---: | :--- |
| **`rules/AGENTS.md`** | TS 作用域常驻规则 | 仅在 TypeScript/JS 仓库生效（绝不劫持 Python/Go/Rust/Unity/文档仓库）；包含一句话意图播报、**组件变体优先（Variant over New Component）**、务实计划确认（跳过样板细节，保留高危迁移/破坏性变更确认）与用户显式触发 `/swarm` 路由 |
| **`ts-repo-wiki`** | Skill + AST 脚本 + 可视化看板 | **零 npm 运行时依赖**（需 Node.js >= 18 与 `git`；动态加载目标仓库的 `typescript` 进行完整 AST 分析，缺失时自动降级为正则扫描）。生成 `COMPONENT_INDEX.md`、`MODULE_GRAPH.md`、`graph.json` 及**面向人类的离线交互式看板 `graph-viewer.html`**（L1 模块拓扑与循环依赖标红 / L2 单文件爆炸半径 / L3 组件变体库），配合 `PITFALLS.md` 错题本 |
| **`arch-best-practices`** | Skill + References + 脚本 | 按技术栈按需懒加载工程范式库（**经典分层与设计模式、PostgreSQL + Drizzle 调优、Hono + Redis 高并发、Next.js + 严格 TS**），附带 `find_gold_repos.mjs`（可选读取 `GITHUB_TOKEN`/`GH_TOKEN`）检索生产级开源标杆 |
| **`grill-spec`** | Skill | 代码可查事实与实验可证事实绝不问人，用带 `(Recommended)` 的 `ask_question` 选择题（不可用时降级为纯文本提问）敲定产品与交互边界，并允许高危架构/Schema 变更前的人工确认 |
| **`swarm-delivery`** | Skill | 显式启用的异构 `/swarm` 编排：采用**含 `NEVER` 禁区的 6 字段契约**、`workspace: "share"` **先合入再终审协调机制**、**两级有界验证**（Author 跑局部类型检查与本领域快测；Reviewer 统一执行一次带硬超时的影响面收敛测试）+ **2 轮质疑前提熔断** |
| **`strict-review`** | Skill | 实证制只读终审评分卡：覆盖**复用与变体设计（25分）、软件架构与技术栈红线（25分）、UI四态完整度（20分）、TS类型系统纪律（15分）、有界影响面测试（15分）**，对非 UI 或非 PGSQL/Hono 仓库按比例重分配不适用权重，输出语言自动匹配用户语言 |
| **`hooks.json`** | `SessionStart` Hook | 跨平台会话启动 Hook（`node ./scripts/session_start.mjs`，原生兼容 Windows / macOS / Linux，无需 `jq`），在首轮自动检测 TS 仓库与 `.agents/wiki/` 状态 |

### 平台、沙盒与提示词语言说明

- **内部提示词语言**：插件内部的规则与技能提示词（`rules/AGENTS.md`、`skills/*/SKILL.md` 及 `skills/arch-best-practices/references/*.md`）目前以**中文**编写，审查结论与用户交互会自动适配用户所使用的语言。
- **App 与 CLI 预览差异**：对话内 `generative_ui` 交互式图谱预览为 **Antigravity App 专属能力**；在 `agy` CLI 环境下，`ts-repo-wiki` 会直接提供本地 `.agents/wiki/_generated/graph-viewer.html` 文件链接供浏览器打开。
- **终端沙盒与网络权限**：模式 C 外部 CLI 审查（`scripts/run_cli_review.mjs`）与 GitHub 开源标杆检索（`skills/arch-best-practices/scripts/find_gold_repos.mjs`）需要访问网络或宿主机 CLI，须在 Antigravity 默认 Terminal Sandbox 之外（非沙盒 / `BypassSandbox` 模式）运行。
- **模式 C 审查范围**：开始任务前用 `git rev-parse HEAD` 记录基准提交。合入后及复审时向 `scripts/run_cli_review.mjs` 传入同一个 `--base=<sha>`。省略时只审查未提交改动。没有改动、Git 失败或已跟踪文件的差异超过 60,000 字节时，脚本会在提交审查前停止；大改动请改用原生逐文件审查。

---

## 跨家族异构模型分工矩阵（异构编码 + 三模式可配终审）

同一模型家族既写代码又做审查，容易出现“同源盲区（自己觉得顺眼的漏洞审不出来）”。**`agy-swarm-forge` 将高速 Gemini 编码工兵与可配置的跨家族/跨层级终审官组合配对**（同时在不同配额池之间分流）。

配置前请始终通过 `swarm{action:"models"}` 核实当前账号实时可用的模型 ID。

| 蜂巢角色 | 推荐模型 ID | 设计原因 |
| :--- | :--- | :--- |
| **`coordinator`（主控）** | 当前会话模型（若套餐可用，推荐 `Gemini 4 Neon`） | 保持主界面跟手响应，负责调度、合入 `workspace: "share"` 分支与仲裁，不下场写重代码 |
| **`scout` / `wiki`** | `gemini-helium-medium` *（备选：`gemini-4-hydrogen-medium` / `high`）* | 低延迟完成 AST 图谱扫描、复用审计与收尾 Wiki 同步 |
| **`author-<slice>`（常规工兵）** | `gemini-4-hydrogen-high` | 高速完成组件变体扩展、常规业务切片、局部类型检查与本领域单测 |
| **`author-<core>`（核心攻坚）** | `gemini-4-neon-high` | 处理复杂跨模块状态流、PGSQL/Redis 并发链路与核心底层抽象 |
| **`reviewer`（跨架构终审官）** | **初始化时自选（3 种模式）**：<br>1. **模式 A — Anthropic 跨家族**：`claude-sonnet-5-5-high` / `claude-opus-5-5-high`<br>2. **模式 B — Gemini 异构兜底（免耗 Claude 额度）**：`gemini-4-carbon-high`*（当 `author-<core>` 使用 Neon 时不再复用 `gemini-4-neon-high`，保持模型多样性）*<br>3. **模式 C — 本机外部 Coding CLI**：通过 `scripts/run_cli_review.mjs` 调用 `codex`、`claude`、`gemini` 或 `opencode`*（默认使用对应 CLI 自带配置模型，或通过 `--model <id>` 显式指定）* | 首次初始化时自动运行 `detect_env.mjs` 扫描本机已装的受支持 CLI（`codex`、`claude`、`gemini`、`opencode`），并让你按自身订阅额度自选各阶段模型（落盘 `.agents/swarm-forge.json`）。*注：`run_cli_review.mjs` 不支持 `aider` 与 `goose`。* |

> [!IMPORTANT]
> **Antigravity 套餐与计费资格提示**：`Gemini 4 Neon`、`Gemini 4 Carbon` 与 `Claude 5.5`（`claude-sonnet-5-5-high` / `claude-opus-5-5-high`）需要符合条件的 **Pro / Team / PAYG** 套餐。Neon 与 Carbon 在 Free / Plus / Pro 试用及未授权 Workspace 套餐中不可用；Claude 5.5 在 Workspace Starter 版本中同样不可用，且在 Workspace Team 套餐中需要管理员开启 PAYG 额度。若当前套餐不含相应额度，可切换至**模式 B**（`gemini-4-carbon-high`）、**模式 C**（本机外部 CLI），或通过 `swarm{action:"models"}` 查看实时可用模型。

---

## 快速安装

### 方式一：使用 Antigravity 官方插件 CLI（推荐）

```bash
git clone https://github.com/MICAHFANG/agy-swarm-forge.git
cd agy-swarm-forge

# 严格校验插件清单与目录结构
agy plugin validate --strict .

# 通过 Antigravity 官方 CLI 安装
agy plugin install .
```

### 方式二：跨平台安装脚本（`install.mjs` / `install.sh`）

需 **Node.js >= 18**。推荐优先使用 **`--project` 项目级安装**，将插件限定在 TypeScript 仓库内，避免 `rules/AGENTS.md` 在非 TS 项目中占用全局规则上下文预算。

```bash
git clone https://github.com/MICAHFANG/agy-swarm-forge.git

# 推荐：项目级安装到 TypeScript 仓库的 .agents/plugins/swarm-forge
# 原生支持 Windows (PowerShell/CMD)、macOS 与 Linux
cd /path/to/your-ts-repo
node /path/to/agy-swarm-forge/install.mjs --project

# 或全局安装到 ~/.gemini/config/plugins/swarm-forge
cd /path/to/agy-swarm-forge
node install.mjs

# 本地修改调试可使用软链接模式（同样支持 --target=<dir> 指定目录）
node install.mjs --link
```

在 macOS / Linux 下也可使用 Shell 包装脚本：

```bash
bash install.sh --project   # 或：bash install.sh / bash install.sh --link
```

请为 `--target` 指定独立的插件目录。两种安装方式都会拒绝覆盖无关文件或非空的非插件目录。升级会替换已有的 Swarm Forge 安装，包括安装目录内的本地修改。

安装后无需重启 Antigravity，下一轮对话起自动生效，也可在左侧 **Plugins** 面板中随时一键开关或查看状态。

### 方式三：仅安装 Skills（`npx skills` — 部分功能）

```bash
npx skills add MICAHFANG/agy-swarm-forge
```

> [!WARNING]
> **`npx skills` 仅安装 `skills/*/` 目录**，**不包含** `rules/AGENTS.md`（常驻规则）、`hooks.json`（及 `scripts/session_start.mjs` 启动 Hook）和根目录 `scripts/`（`detect_env.mjs` 与 `run_cli_review.mjs`）。此外，部分 Skill 依赖 Antigravity 原生工具（`/swarm`、`ask_question`、`generative_ui`）。如需完整的 Hook、规则、环境探测与模式 C 外部 CLI 审查能力，请使用**方式一**或**方式二**完成整包插件安装。

---

## 日常使用姿势

1. **老项目首次建图谱**：打开任意 TypeScript 仓库，输入：
   > “扫描当前仓库，初始化 `.agents/wiki` 组件变体与模块依赖图谱”
2. **开发新功能**：直接描述你的业务诉求。在 TS 仓库中，Agent 会先查现有组件变体，并通过 `grill-spec` 抛出带 `(Recommended)` 的关键选择题对齐边界，随后按复杂度推进（或在适合并发时建议拉起 `/swarm`）。
3. **显式拉起异构蜂巢**：需要完整的多代理并发、主控合入与跨家族独立终审时，显式调用 **`/swarm`**（或输入“用 swarm 推进” / **`/swarm-delivery`**）。

---

## 测试与开发

本仓库使用 Node.js 内置测试运行器，**零 npm 运行时依赖**（需 **Node.js >= 18**）：

测试前运行 `npm ci` 安装仅供开发使用的 TypeScript 编译器。扫描器测试同时覆盖真实编译器与无依赖降级解析器。

```bash
# 运行完整测试套件
npm test
# 等价命令：
node --test

# 校验 Antigravity 插件清单与结构
agy plugin validate --strict .
```

---

## License

[MIT](./LICENSE)
