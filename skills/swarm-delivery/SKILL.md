---
name: swarm-delivery
description: >-
  当用户在活动 `/swarm` 会话中，或显式调用 `/swarm-delivery` / 明确要求多代理蜂巢并发推进 TypeScript 工程交付时使用：
  以可验证的跨模型异构 Swarm 矩阵（Gemini Helium 侦察与图谱 + Gemini 4 Hydrogen/Neon 编码 +
  Claude 5.5 / Gemini 4 Carbon / 本机外部 Coding CLI 跨视角对抗严审）执行端到端工程交付。
---

# 跨模型异构蜂巢并发交付编排（`swarm-delivery`）

本技能将 Antigravity 原生 `/swarm` 蜂巢协作与 **“高吞吐编码 + 异构视角对抗终审 + 增量 Wiki 沉淀”** 结合，消除同源模型“自写自审”的盲区。

> **使用前置条件与轻量替代方案**：
> 1. **仅在活动 `/swarm` 会话或用户显式要求多代理并发时使用**：Antigravity 内置 `native_swarm` 技能设为 `disable-model-invocation: true`，**不要试图从可用技能列表里手动加载内置 `swarm` 技能**。若当前会话尚未处于 `/swarm`（或未挂载 `swarm` 工具），请提示用户先输入 `/swarm` 开启蜂巢，或改用更轻量的原生方案；
> 2. **何时无需完整 Swarm**：若任务仅为单线程“规划 + 执行”，或确定性的分片扇出/预算流水线，优先使用单代理、Antigravity 原生 **Orchestrator** 或 **`run_workflow`**（成本更低、启动更快）；仅在多模块并行编写、需要实时协作与对抗返修时使用完整 Swarm；
> 3. **面板首回合规范**：在首次创建蜂巢的回合结束时，按 `swarm` 工具返回在回复末尾单独一行原样输出 `open_board` 值，方便用户打开实时面板。

## 一、 动态模型分工矩阵（启动前必查 `swarm{action:"models"}`）

**启动前必做两件事**：
1. 依次读取项目 `.agents/swarm-forge.json` $\rightarrow$ 全局 `~/.gemini/config/swarm-forge.json`（项目级覆盖全局）。若两者均不存在，按 `ts-repo-wiki` Step 0 引导配置（若 `ask_question` 不可用则以纯文本编号提问确认后落盘）。
2. 调用 `swarm{action: "models", all: true}` 核验当前账号**真实可用**的模型 ID，**严禁不经核验直接盲传写死的模型 ID**。

> **订阅与 PAYG 额度提示**：`gemini-4-neon-*`、`gemini-4-carbon-*` 以及第三方 `claude-*-5-5-*` 仅在合规的 Pro / Team / PAYG 订阅及策略下可用（Free / Plus / Pro 试用或未开通 PAYG 的 Workspace 账号可能不可用）。若账号缺少某档模型，按 `swarm{action:"models"}` 返回结果回退到可用档位，或切换至 Mode B / Mode C。

| 蜂巢角色 | Roster 命名规范 | 默认推荐模型（须经 `models` 核验，可由配置覆盖） | `workspace` 模式 | 核心职责 |
| :--- | :--- | :--- | :--- | :--- |
| **主控（你）** | `coordinator` | 当前会话模型 | — | 任务切分、面板调度、**`share` 分支合入与冲突仲裁**、最终汇报，不亲自写大段业务代码 |
| **复用侦察兵（按需）** | `scout` | `gemini-helium-medium`（备选 `gemini-4-hydrogen-medium`/`high`） | `inherit` | 仅当复用边界尚不明晰时启用；查 `.agents/wiki/` 与 `arch-best-practices`（陌生库优先 `context7`，不可用则查本地类型/`search_web`） |
| **常规编码工兵** | `author-<slice>` | `gemini-4-hydrogen-high` | 并行编辑/构建用 `share`；单作者或不重叠轻量改动用 `inherit` | 常规业务切片、扩展组件 `variant`、提交前跑局部类型检查与领域单测（`<= 30s`） |
| **核心攻坚工兵** | `author-<core>` | `gemini-4-neon-high` | 同上 | 复杂跨模块数据建模、高并发链路与底层抽象改造 |
| **跨视角终审官** | `reviewer` | 按配置支持 3 种模式（见下） | `inherit` | 对**已合入主工作区**的完整改动执行**唯一一次有界集成验证** + `strict-review` 只读审查 |
| **图谱记忆官** | `wiki` | `gemini-helium-medium`（备选 `gemini-4-hydrogen-medium`） | `inherit` | 终审通过后重跑 AST 图谱脚本（含 `graph-viewer.html`），增量更新 Wiki 与 `PITFALLS.md` |

**`reviewer` 三种交叉评审模式**：
1. **Mode A — Antigravity 原生跨家族 Claude 5.5**：日常 `claude-sonnet-5-5-high`，高危底座/并发锁/权限计费升级 `claude-opus-5-5-high`（需合规订阅/PAYG）；若 Claude 额度不足自动回退 `fallbackModel`（默认 `gemini-4-carbon-high`）。
2. **Mode B — Antigravity 纯 Gemini 异构终审（零 Claude 消耗）**：统一使用 **`gemini-4-carbon-high`**（当 `author-<core>` 为 `gemini-4-neon-high` 时**禁止**复用 `neon` 自审，确保异构视角）。
3. **Mode C — 本机外部 Coding CLI 交叉评审（支持 `codex` / `claude` / `gemini` / `opencode`）**：
   - `reviewer` Worker 本身挂 `gemini-4-neon-medium`（或可用 Gemini 档位）作为外壳执行器：先可靠跑完本地唯一一次有界集成测试，再调用插件根目录的 `scripts/run_cli_review.mjs` 将 `git diff`（含 untracked 新文件）+ 契约 + `strict-review` 规则通过 **stdin** 送入本机外部 CLI 做交叉审查：
     ```bash
     # 优先解析插件根目录脚本（相对本技能为 ../../scripts/run_cli_review.mjs，或 ~/.gemini/config/plugins/swarm-forge/scripts/run_cli_review.mjs）
     # 默认使用目标 CLI 的默认模型，或按用户显式配置追加 --model=<verified-slug>（严禁写死未验证短名）
     node "<resolved-plugin-root>/scripts/run_cli_review.mjs" --repo="<repo>" --base="<task-base>" --cli=codex --spec=".agents/specs/<slug>.md" --round=1
     node "<resolved-plugin-root>/scripts/run_cli_review.mjs" --repo="<repo>" --base="<task-base>" --cli=claude --spec=".agents/specs/<slug>.md" --round=1
     ```
   - `<task-base>` 必须使用 Phase 1 记录的提交，两轮审查共用。仅在仓库尚无首次提交时省略 `--base`，分别检查暂存与未暂存改动。空改动或 Git 报错时停止并核对基准；超过大小限制时改用原生审查，按改动文件清单逐项核查并报告未覆盖的文件。不得将失败或未覆盖完整的审查判为 PASS。
   - **环境与安全注意事项**：
     - **Standalone `npx skills` 降级**：若仅通过 `npx skills` 单独安装了 `skills/` 而缺少插件根 `scripts/run_cli_review.mjs`，自动降级为 Mode A 或 Mode B 原生审查并提示用户；
     - **Terminal Sandbox 与网络权限**：外部 CLI 需访问宿主机 CLI 凭证与外网，在 Antigravity 默认无网 Terminal Sandbox 下会被拦截，需按审批流程在沙箱外执行或自动降级回 `fallbackModel`；
     - **只读边界提醒**：`codex` / `claude` 支持 CLI 级只读模式，而 `opencode` / `gemini` 依赖提示词级只读约束——外部 CLI 返回后必须检查 `git status` 确认未意外改写工作树。

*(注：若某模型报额度或容量耗尽，按规则汇报受限模型，经确认后使用 `swarm{action:"model"}` 切换同档可用模型，不要直接 `kill` 重建。)*

---

## 二、 标准四阶段蜂巢流水线

### Phase 1：建群与切片（首回合快速启动，立即返回 `open_board`）

1. 用 `swarm{action: "title", title: "<简短任务名>"}` 命名蜂巢。
   - **派发前锁定审查基准**：`@coordinator` 在主工作区用 `git rev-parse --verify HEAD` 记录当前提交为 `task-base`，传给 `@reviewer`；不得在合入后重新取值。若尚无首次提交，记录该状态，首次提交前使用 `inherit` 模式。
2. **文件所有权硬隔离**：按不重叠的文件/模块边界切分 `author-*`（严禁两个 Author 改同一批文件！）。
   - 若 `grill-spec` 或现有 `.agents/wiki/` 已摸清复用组件与文件边界，**直接跳过 `scout`**，首回合即添加 `author-*`、`reviewer`、`wiki`；
   - 仅当仓库较大、复用关系尚不明晰时，才先加 `scout`（让 `author-*` 依赖 `scout` 的清单 `#seq`）。
3. **每个 `author-*` 的 `brief` 必须采用标准化 6 字段契约**（明确写出 `workspace` 模式对应的移交对象，防止合入死锁）：

   ```text
   JOB: <一句话说明独占任务目标>
   INPUT & OWNED FILES: <契约 .agents/specs/<slug>.md、必读 .agents/wiki/PITFALLS.md、按栈选读的 arch-best-practices reference，以及独占可修改文件>
   REUSE & NEVER: <必须复用的现有组件/模块；严禁新建重复组件、严禁留内部新旧双轨 API、严禁修改共享边界文件（index.ts/schema.ts/package.json 若未分配给你）、严禁跑全仓慢测试/全量构建>
   DONE WELL: <先定数据结构与判别联合；遵守对应技术栈红线；边界与四态齐全；提交前通过受影响范围的局部类型检查/Lint 与本领域局部单测（硬超时 <= 30s）>
   HANDOFF: <若使用 workspace:"share"：完成清晰 commit 后 @coordinator 汇报分支名与提交摘要请求合入主工作区（严禁直接 @reviewer！）；若使用 workspace:"inherit"：完成后直接 @reviewer 贴出改动摘要与局部验证结果（标明 Round 1/2）>
   ESCALATE IF: <发现需求契约矛盾、需修改非独占共享文件、或返修满 2 轮仍未过时，停止盲改并 @coordinator>
   ```

4. 首回合向用户发 2~3 行简短启动说明，末尾单独一行放 `open_board` 面板入口，结束回合等待唤醒。

### Phase 2：增量编码 + 局部快检 + 显式合入交接（彻底杜绝 Merge Handoff 死锁！）

1. **两级有界验证（避免低级编译错误浪费 Round 1）**：
   - `author-*` **禁止**跑全仓慢测试套件或重型全量生产构建；
   - 但 `author-*` **必须**在移交前执行**受影响范围的快速自检**（硬超时 `<= 30s`）：
     - 局部类型检查/Lint：针对当前改动所属包或文件运行项目实际的 `typecheck` / `tsc --noEmit`（或 lint）以拦截基础语法与类型错误；
     - 局部领域单测：识别 `package.json` 真实测试命令（`vitest` / `jest` / `node --test` 等），只跑当前改动目录或直接关联测试文件（纯样式/文案微调免跑单测）。
2. **明确合入所有权（区分 `share` 与 `inherit`）**：
   - **当 `author-*` 使用 `workspace: "share"`**：
     1. 每个 Author 在独立工作副本完成清晰 Commit 后，**向 `@coordinator` 汇报分支/提交信息并请求合入**（绝不绕过主控直接唤醒 `@reviewer`！因为 `reviewer` 运行在 `inherit` 主工作区且严格只读）；
     2. **`@coordinator` 负责合入与冲突仲裁**：主控按序将各 Author 分支干净合入主工作区，并对共享汇合文件（如 `index.ts` barrel 导出、`schema.ts`、`package.json`、路由注册表）拥有唯一冲突解决权；
     3. **仅在所有分支合入完毕且工作区冲突清零后**，由 `@coordinator` 唤醒 `@reviewer` 对已合入的集成工作树启动 Phase 3。
   - **当 `author-*` 使用 `workspace: "inherit"`**（单作者或完全不重叠的轻量改动）：改动已直接在主工作区生效，Author 完成局部快检后可直接点对点 `@reviewer`。

### Phase 3：唯一一次有界集成测试 + 独立对抗式 Review（最多 2 轮熔断）

1. **有界集成门禁（只跑 1 次，动态适配包管理器与 Diff 基准！）**：
   - 先识别仓库真实包管理器（`pnpm` / `npm` / `yarn` / `bun`）与测试框架（读 `package.json`），**严禁硬编码 `vitest` 或 `pnpm --filter ...[HEAD~1]`**；
   - 使用 `git diff --name-only <task-base> --` 确定自任务开始至当前工作树的全部改动（含已合入的提交）；尚无 HEAD 时分别读 `git diff --cached` 和 `git diff`。两种情况均用 `git ls-files --others --exclude-standard` 补齐未追踪新文件；
   - `reviewer` 统一执行 **唯一一次** 类型检查与按影响面收敛的测试，设硬超时上限（`60s~90s`）：利用 `graph.json` 的 `importedBy` 或测试框架的关联测试模式（如 Vitest `related` / Jest `--findRelatedTests` / 目标测试目录）只测受波及范围，超时即中止并收缩范围。
2. `reviewer`（按配置执行 Mode A / Mode B / Mode C）加载 `strict-review` 与改动实际触及的 `arch-best-practices/references/*.md`，以异构视角逐项核查（不适用维度按 N/A 等比例重分配权重）。
3. **返修闭环、“质疑前提（Attack the Premise）”与最多 2 轮熔断**：
   - **Round 1 未过审（得分 `< 90` 或含 `[Blocker]`/`[Major]`）**：`reviewer` 直接 `@author-*` 给出实证修复指令；若 Author 在 `share` 模式修复，提交后仍经 `@coordinator` 合入再发 `Round 2/2` 复审（`inherit` 模式直接 `@reviewer` 复审）；
   - **Round 2 仍未过审（触发熔断，严禁第 3 轮盲修！）**：`reviewer` 直接 `@coordinator [ESCALATE after 2 rounds]`。主控先执行 **Attack the Premise**——检视前两轮共同依赖的底层假设是否错误，再决定推倒重画、升级模型档位，或向用户确认取舍（优先 `ask_question`，不可用时纯文本提问）。
4. **达到 `>= 90` 分、零 `[Blocker]`/`[Major]` 且有界集成验证全绿**：唤醒 `@wiki` 执行知识库与错题本同步。

### Phase 4：Wiki 与错题本增量回写，干净收尾

1. `wiki` Worker 加载 `ts-repo-wiki` 技能：
   - 运行 `scan_ts_graph.mjs` 更新 `.agents/wiki/_generated/`（含 `COMPONENT_INDEX.md`、`MODULE_GRAPH.md`、`graph.json`、`graph-viewer.html`）；
   - 增量更新 `.agents/wiki/SYSTEM_PATTERNS.md` 或 `domains/<domain>.md`；
   - 若面板中曾发生 Review 打回，按 `- **[domain/topic]** Why: <机制根因> | Rule: <禁止 X -> 必须 Y>` 原位覆写 `.agents/wiki/PITFALLS.md`（满 20 条执行裁剪，硬上限 30 条），完成后向 `@coordinator` 汇报。
2. 主控确认所有分支/改动均已落地主工作区后，`kill` 已完成使命的临时 Worker（避免遗留未合入工作区被删除）。
3. **向用户简洁交付**：先给结论，列出复用/扩展了哪些既有组件、改了哪几个关键文件、验证结果与独立 Review 得分，保持极简清晰。
