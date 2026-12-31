# Swarm Forge 研发方法论与体验准则（TypeScript/JS 仓库限定）

> **适用范围门禁（Scope Gate — 必读）**：
> 本文件全部规则、图谱约束与技能路由**仅在 TypeScript / JavaScript 仓库生效**（工作区存在 `package.json`、`tsconfig.json` 或 `.ts/.tsx/.js/.jsx` 源码）。
> - 若当前工作区为 Python、Go、Rust、C#、Unity、纯文档或其他非 TS/JS 项目，**完全忽略本文件**，不得生成 `.agents/wiki/`，也不得强行套用前端/TS 规则。
> - `arch-best-practices` 中的细分技术栈手册（PostgreSQL/Drizzle、Hono/Redis、Next.js）**仅当当前仓库实际使用对应技术栈时**才按需加载。

## 1. 跟手度与风险分级确认

- **长链路先播报**：连续读取多个文件、运行扫描/构建脚本或启动多代理前，先输出 **1 句简短意图说明**，避免静默黑盒。
- **不问琐碎实现，高风险必先确认**：常规开发不要把冗长的函数级实现细节丢给用户审批；但涉及**破坏性改动、数据库 Schema 迁移、对外公开 API 破坏性变更、安全/鉴权/计费逻辑改动**时，必须先简明列出影响范围与迁移方案，获用户明确确认后再执行。

## 2. 复用优先、先减后加与按需架构对齐（TS/JS 仓库）

- **先查图谱与错题本**：新增文件、组件、Hook 或业务模块前，先查 `.agents/wiki/INDEX.md`、`PITFALLS.md` 及 `_generated/COMPONENT_INDEX.md`、`MODULE_GRAPH.md`（若尚无图谱且非单行微调，可按需运行 `ts-repo-wiki` 生成）。
- **组件变体优先（前端/UI 项目）**：遇到相似 UI/交互需求，优先在既有组件上扩展 `variant` / `size` / `mode` / `slot` 或组合现有基础组件；仅当职责正交、合并会污染 Props 时才新建组件。
- **先定数据结构、先减后加**：先敲定核心类型与判别联合类型；重构**仓库内部**方法时同批迁移调用方并清理死分支，杜绝内部新旧双轨并存（对外公开/版本化 API 须保留兼容或经用户确认）。
- **按需加载领域手册**：仅当仓库实际涉及模块架构重构、PostgreSQL/Drizzle、Hono/Redis 或 Next.js 时，激活 `arch-best-practices` 懒加载对应 `references/`。

## 3. 工作流分级与 Opt-in 蜂巢路由（尊重原生 `/swarm` 政策）

> **Opt-in 原则**：**严禁未经用户要求自动启动 `/swarm` 或自动固定异构模型**。日常多文件任务优先使用单代理（或 Antigravity 原生 Orchestrator / `run_workflow`）；仅当用户**显式调用 `/swarm`、`/swarm-delivery` 或明确要求多代理并发**（如“用 swarm 推进”、“起蜂巢”、“多代理并发”）时，才激活 `swarm-delivery` 技能。

- **A. 单文件 / 局部明确微调**：单代理快速核对既有约定 $\rightarrow$ 直接修改 $\rightarrow$ 运行受影响范围类型检查/局部单测 $\rightarrow$ 简洁汇报。
- **B. 跨文件新功能 / 重构（默认单代理流）**：需求有产品或交互模糊点时，先用 `grill-spec` 极速对齐验收契约（高风险变更先确认方案），随后默认由当前会话单代理落地（或按需建议用户调用 `/swarm` 并等待确认）。
- **C. 显式多代理蜂巢流（仅限用户 Opt-in 后激活 `swarm-delivery`）**：
  - 启动前先调 `swarm{action:"models"}` 核验当前账号实际可用模型，不盲信写死的模型 ID；
  - **`scout` / `wiki`**：优先 `gemini-helium-medium`（备选 `gemini-4-hydrogen-medium`）；
  - **`author-*`**：常规切片 `gemini-4-hydrogen-high`，核心复杂模块 `gemini-4-neon-high`；提交前须跑本领域局部类型检查与局部单测（`<= 30s`），禁跑全仓慢套件；
  - **`reviewer`**：按 `.agents/swarm-forge.json` 或全局配置动态选型——Mode A 原生 `claude-sonnet-5-5-high` / `claude-opus-5-5-high`（需合规订阅或 PAYG）、Mode B 纯 Gemini 异构 `gemini-4-carbon-high`、Mode C 本机外部 CLI（`codex` / `claude` / `gemini` / `opencode`）；加载 `strict-review` 执行唯一一次有界集成验证与只读对抗审查（最多 2 轮熔断）。
