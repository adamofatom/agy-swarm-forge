<div align="center">
  <img src="./assets/logo.svg" width="96" height="96" alt="Swarm Forge Logo" />
  <h1>agy-swarm-forge</h1>
  <p><strong>From "60% Vibe Coding" to "95% Autonomous Delivery": A Heterogeneous Multi-Agent Engineering Methodology Plugin for Google Antigravity &amp; TypeScript</strong></p>
  <p>
    English · <a href="./README.zh-CN.md">简体中文</a>
  </p>
</div>

---

**`agy-swarm-forge`** is an end-to-end software engineering methodology plugin built for **Google Antigravity**, purpose-built for medium-to-large **TypeScript** full-stack and frontend codebases. *(Skills-only installation via `npx skills` is also possible with reduced functionality; see [Quick Start](#quick-start).)*

## Illustrative Before / After Workflow Example

<p align="center">
  <img src="./assets/before-after-en.png" alt="Illustrative Workflow Example: Unstructured Legacy /swarm vs agy-swarm-forge" width="100%" />
</p>

> [!NOTE]
> The `15 min vs 4 min` visual above is an **illustrative workflow example** from a single TypeScript feature run (comparing an unstructured legacy `/swarm` run against an `agy-swarm-forge` run configured with Mode A / Claude Sonnet 5.5), **not** a universal or reproducible benchmark.

- **Unstructured Legacy `/swarm` Example (15 min)**: Long opaque thinking blocks (`196s` / `74s` / `55s` / `148s`) with zero status broadcasts, repeated board polling (`#49–#51`) and mid-run model switching, and no locked spec contract or independent quality gate.
- **Structured `agy-swarm-forge` Example (4 min end-to-end)**:
  1. **14s Transparent Alignment**: Reads `.agents/wiki/` first, broadcasts intent in one sentence, and locks a concise spec contract instead of dumping a 500-line boilerplate plan.
  2. **3 min Heterogeneous Parallelism**: Dispatches `Gemini 4 Hydrogen` (`author-sidebar`) and `Gemini 4 Neon` (`author-inbox`) concurrently in isolated shared workspaces, followed by clean integration.
  3. **1 min Cross-Architecture Review & Wiki Sync**: Hands off to an independent cross-family reviewer (Claude Sonnet 5.5 in this Mode A run) for read-only adversarial review + bounded impact tests (**95/100 PASS**), then refreshes the repo AST graph & Wiki.

### When to Use Native Antigravity vs. `agy-swarm-forge`

Modern Google Antigravity natively solves many low-level multi-agent coordination problems out of the box:

- **Native `/swarm`** now includes `swarm_wait`, `swarm_monitor`, `channels`, peer-to-peer `@name` handoffs, and `[done]` completion signals.
- **Native Orchestrator** (`gemini-pro-orchestrator` / `gemini-pro-orchestrator-neon`) provides built-in planner/executor heterogeneity without custom swarm scripts.
- **Native `run_workflow`** supports deterministic, budgeted `parallel` / `pipeline` / `phase` orchestration in Python.

Use those native Antigravity capabilities directly for general-purpose, polyglot, or ad-hoc multi-agent tasks. Reach for **`agy-swarm-forge`** when you want an opinionated **TypeScript engineering methodology** layered on top: deterministic TS AST component-variant indexing & blast-radius visualization, empirical `grill-spec` interviews, stack playbooks, variant-over-new-component discipline, and evidence-backed cross-family adversarial review rubrics.

---

## Why `agy-swarm-forge`?

Modern AI coding agents are capable coders, yet in growing production repositories they routinely stall at **60–70% quality**, leaving developers to babysit the remaining 30%:

1. **Reinventing Components Instead of Extending Variants**: Given a new UI requirement, agents tend to create brand-new components or parallel silos from scratch rather than adding a `variant`, `size`, or `slot` prop to existing primitives.
2. **Cross-Session Amnesia & Missing Blast-Radius Awareness**: Without a structural codebase graph and persistent architecture wiki, agents lose track of shared hubs and accidentally break upstream callers.
3. **500-Line Implementation Plan Fatigue**: Dumping walls of internal technical boilerplate for human approval wastes developer attention while still missing critical UX edge states (while high-risk DB migrations or public API breaks still deserve explicit human sign-off).
4. **Self-Review Bias & Latency Tradeoffs**: An agent reviewing its own code in the same context window rubber-stamps missing edge cases; conversely, pinning the heaviest frontier reasoning model to the main chat makes everyday interaction sluggish.

---

## Workflow Architecture

```mermaid
flowchart LR
  A["User Request"] --> B{"Smart Tiering (TS/JS Repos)"}
  B -->|"Single-file / <5 min tweak"| C["Fast Path\nCheck Reuse -> Edit -> Scoped Check"]
  B -->|"Multi-file Feature / Refactor"| D["1. grill-spec\nSilent Repo Scan + Multiple-Choice Interview"]
  D --> E["Lock Concise Spec\n.agents/specs/*.md"]
  E --> F{"Execution Mode"}
  F -->|"Default / Single-Agent"| F1["Single-Agent / Orchestrator /\nrun_workflow"]
  F -->|"User Opts Into /swarm"| F2["2. swarm-delivery\nHeterogeneous Swarm Execution"]
  subgraph Swarm["Cross-Family Heterogeneous Swarm Loop"]
    S1["scout (gemini-helium-medium / hydrogen)\nAST Graph + Arch Best Practices"] --> S2["author-* (gemini-4-hydrogen-high / neon-high)\n6-Field NEVER Brief + Scoped Check & Local Tests"]
    S2 --> M["coordinator Merge\nCleanly Merge share Workspaces"]
    M --> S3["reviewer (Claude 5.5 / Gemini 4 Carbon / External CLI)\nCross-Family Review + Bounded Tests >= 90"]
    S3 -->|"< 90 (Max 2 Rounds)"| S2
    S3 -->|"2-Round Cap Hit: Attack Premise"| H["Model Upgrade or\nSingle-Point User Decision"]
    S3 -->|">= 90: Pass"| S4["wiki (gemini-helium-medium / hydrogen)\nRefresh AST Graph + Semantic Wiki + PITFALLS.md"]
  end
  F2 --> Swarm
  Swarm --> G["Deliver Production-Ready Result"]
```

---

## What's Inside

| Module | Kind | What It Does |
| :--- | :---: | :--- |
| **`rules/AGENTS.md`** | TypeScript-Scoped Always-On Rule | Scoped to TypeScript/JS repositories (never hijacks Python/Go/Rust/Unity/docs repos); enforces 1-line intent broadcasts, **Variant-over-New-Component**, concise planning (still pausing for high-risk migrations or breaking public APIs), and opt-in `/swarm` routing |
| **`ts-repo-wiki`** | Skill + AST Script + Interactive Viewer | **Zero npm runtime dependencies** (requires Node.js >= 18 and `git`; dynamically loads the target repo's `typescript` for full AST analysis with a regex fallback). Generates `COMPONENT_INDEX.md`, `MODULE_GRAPH.md`, `graph.json`, and an **offline interactive `graph-viewer.html`** (L1 Module Topology + Circular-Dep Alerts, L2 Blast-Radius Focus, L3 Component Variant Gallery) paired with `PITFALLS.md` |
| **`arch-best-practices`** | Skill + References + Script | Progressive-disclosure software engineering & stack playbooks loaded only when relevant (**Software Architecture**, **PostgreSQL + Drizzle**, **Hono + Redis**, **Next.js + Strict TS**), plus `find_gold_repos.mjs` (reads optional `GITHUB_TOKEN`/`GH_TOKEN`) to find production OSS exemplars |
| **`grill-spec`** | Skill | Explores codebase & empirical facts *before* asking questions, then uses `ask_question` with `(Recommended)` defaults (with plain-text fallback) to lock a concise spec while allowing confirmation on high-risk schema/API changes |
| **`swarm-delivery`** | Skill | Opt-in heterogeneous `/swarm` orchestration with **6-field `NEVER` briefs**, **merge-then-review coordination** for `workspace: "share"` authors, **Two-Tier Bounded Verification** (authors run scoped typecheck + domain-local fast tests; reviewer runs unified affected-scope checks once with hard timeouts), and a **Max 2-Round `Attack-the-Premise` Circuit Breaker** |
| **`strict-review`** | Skill | Evidence-backed read-only adversarial review rubric scoring **Reuse & Variant Design (25%)**, **Architecture & Stack Red Lines (25%)**, **UX 4-State Completeness (20%)**, **Type System Discipline (15%)**, and **Bounded Affected Verification (15%)**, with proportional N/A weight redistribution for non-UI or non-PGSQL/Hono repos |
| **`hooks.json`** | `SessionStart` Hook | Cross-platform startup hook (`node ./scripts/session_start.mjs`, works on Windows/macOS/Linux with no `jq` dependency) that detects TypeScript workspaces and `.agents/wiki/` status on turn 1 |

### Platform, Sandbox & Language Notes

- **Internal Prompt Language**: The plugin's internal rule and skill prompts (`rules/AGENTS.md`, `skills/*/SKILL.md`, and `skills/arch-best-practices/references/*.md`) are authored in **Chinese**, while review verdicts and interactive responses adapt to the user's language.
- **App vs. CLI Preview**: In-chat `generative_ui` preview for the dependency graph is **Antigravity App-only**. In `agy` CLI, `ts-repo-wiki` links directly to the generated local `.agents/wiki/_generated/graph-viewer.html` file.
- **Terminal Sandbox & Network Access**: Mode C external CLI review (`scripts/run_cli_review.mjs`) and GitHub exemplar search (`skills/arch-best-practices/scripts/find_gold_repos.mjs`) require network/host access outside Antigravity's default Terminal Sandbox (unsandboxed / `BypassSandbox` execution).
- **Mode C review scope**: Save `git rev-parse HEAD` before starting work. Pass that same commit as `--base=<sha>` to `scripts/run_cli_review.mjs` after merging and on retries. Without it, only uncommitted changes are reviewed. Empty reviews, Git errors and tracked diffs over 60,000 bytes stop before submission; use native per-file review for larger changes.

---

## Cross-Family Model Matrix (Heterogeneous Builders + Configurable Reviewers)

Same-family self-review suffers from correlated blind spots: a model reviewing its own family's code tends to forgive the exact shortcuts it would have taken itself. **`agy-swarm-forge` pairs high-velocity Gemini builders with configurable cross-family or cross-tier reviewers** (while also load-balancing across quota pools).

Always verify live available model IDs in your workspace via `swarm{action:"models"}` before pinning models.

| Swarm Role | Recommended Model ID | Rationale |
| :--- | :--- | :--- |
| **`coordinator`** | Active session model (`Gemini 4 Neon` recommended if available) | Responsive human-facing orchestration; merges `workspace: "share"` branches before review and avoids blocking chat with heavy implementation |
| **`scout` / `wiki`** | `gemini-helium-medium` *(alternative: `gemini-4-hydrogen-medium` / `high`)* | Fast, low-latency AST graph scanning, component reuse auditing, and post-merge wiki compilation |
| **`author-<slice>`** | `gemini-4-hydrogen-high` | High-velocity execution for component variant extensions, standard slices, scoped typechecks, and domain unit tests |
| **`author-<core>`** | `gemini-4-neon-high` | High-capability workhorse for complex cross-module state flows, PGSQL/Redis concurrency, and core abstractions |
| **`reviewer`** | **Configurable at init (3 modes)**:<br>1. **Mode A — Anthropic**: `claude-sonnet-5-5-high` / `claude-opus-5-5-high`<br>2. **Mode B — Gemini Diversity**: `gemini-4-carbon-high` *(not `gemini-4-neon-high` when `author-<core>` uses Neon, preserving diversity without Claude quota)*<br>3. **Mode C — External Coding CLI**: `codex`, `claude`, `gemini`, or `opencode` via `scripts/run_cli_review.mjs` *(uses the CLI's default model or an explicit `--model <id>` override)* | During initialization, `detect_env.mjs` scans installed local CLIs (`codex`, `claude`, `gemini`, `opencode`) and prompts you to pick your per-stage models (saved to `.agents/swarm-forge.json`). *Note: `aider` and `goose` are not supported by `run_cli_review.mjs`.* |

> [!IMPORTANT]
> **Antigravity Plan & Billing Eligibility**: `Gemini 4 Neon`, `Gemini 4 Carbon`, and `Claude 5.5` (`claude-sonnet-5-5-high` / `claude-opus-5-5-high`) require eligible **Pro / Team / PAYG** plans. Neon and Carbon are unavailable on Free, Plus, Pro-trial, and unlicensed Workspace tiers; Claude 5.5 is additionally unavailable on Workspace Starter editions and requires admin-enabled PAYG credits on Workspace Team plans. Use **Mode B** (`gemini-4-carbon-high`) to avoid Claude quota, **Mode C** (external CLI) on any subscription tier, or check live available models via `swarm{action:"models"}`.

---

## Quick Start

### Option 1: Official Antigravity Plugin CLI (Recommended)

```bash
git clone https://github.com/MICAHFANG/agy-swarm-forge.git
cd agy-swarm-forge

# Validate plugin manifest and structure
agy plugin validate --strict .

# Install with the official Antigravity CLI
agy plugin install .
```

### Option 2: Cross-Platform Installer (`install.mjs` / `install.sh`)

Requires **Node.js >= 18**. Project-local installation (`--project`) is recommended so `rules/AGENTS.md` only loads in TypeScript repositories rather than consuming rules budget across unrelated workspaces.

```bash
git clone https://github.com/MICAHFANG/agy-swarm-forge.git

# Recommended: project-local install inside a TypeScript repo (.agents/plugins/swarm-forge)
# Works on Windows (PowerShell/CMD), macOS, and Linux
cd /path/to/your-ts-repo
node /path/to/agy-swarm-forge/install.mjs --project

# Or install globally into ~/.gemini/config/plugins/swarm-forge
cd /path/to/agy-swarm-forge
node install.mjs

# Or symlink for live local customization & development (supports --target=<dir> as well)
node install.mjs --link
```

On macOS / Linux, you can also run the shell wrapper:

```bash
bash install.sh --project   # or: bash install.sh / bash install.sh --link
```

Use a dedicated plugin directory for `--target`. Both installers refuse to replace unrelated files or non-empty directories belonging to other projects. Upgrades replace the existing Swarm Forge installation, including local edits inside it.

Takes effect automatically on your next conversation turn—no restart required. You can toggle or inspect the plugin anytime under **Plugins** in Antigravity.

### Option 3: Standalone Skills Only (`npx skills` — Partial Functionality)

```bash
npx skills add MICAHFANG/agy-swarm-forge
```

> [!WARNING]
> **`npx skills` installs only `skills/*/`**. It does **not** install `rules/AGENTS.md`, `hooks.json` (and `scripts/session_start.mjs`), or root `scripts/` (`detect_env.mjs` and `run_cli_review.mjs`). In addition, several skills integrate with Antigravity-native tools (`/swarm`, `ask_question`, `generative_ui`). For hooks, always-on TypeScript rules, environment detection, and Mode C external CLI review, use **Option 1** or **Option 2** (full Antigravity plugin installation).

---

## Everyday Workflow

1. **Bootstrap Existing TypeScript Repos**: Open any TS project and ask:
   > *"Scan this repo and initialize the `.agents/wiki` component variant index and module dependency graph."*
2. **Build Features End-to-End**: Describe what you want to build. In TS repos, the agent checks existing component variants first, interviews you on genuine product/UX branches with `(Recommended)` defaults via `grill-spec`, and executes cleanly (or suggests `/swarm` when parallel multi-agent delivery makes sense).
3. **Opt Into Heterogeneous Swarm Mode**: Invoke `/swarm` (or explicitly ask to *"run this with swarm"* / `/swarm-delivery`) to run full multi-agent parallel execution, coordinator merge, and independent cross-family adversarial review.

---

## Testing & Development

The repository uses Node.js's built-in test runner with **zero npm runtime dependencies** (requires **Node.js >= 18**):

Run `npm ci` before testing to install the development-only TypeScript compiler. The scanner tests exercise both the compiler and the dependency-free fallback.

```bash
# Run the full test suite
npm test
# Equivalent:
node --test

# Validate the Antigravity plugin manifest & layout
agy plugin validate --strict .
```

---

## License

[MIT](./LICENSE)
