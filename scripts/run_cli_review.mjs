#!/usr/bin/env node
/**
 * run_cli_review.mjs
 * Read-only cross-model adversarial review bridge for external local Coding CLIs
 * (Codex CLI, Claude Code CLI, OpenCode CLI, Gemini CLI, or opt-in custom argv).
 *
 * Usage:
 *   node run_cli_review.mjs --repo=<path> --cli=<codex|claude|opencode|gemini> [--base=<commit>] [--model=<slug>] [--spec=<rel-path>] [--round=1] [--timeout=120]
 *   node run_cli_review.mjs --repo <path> --cli custom --allow-custom-cmd --cmd-argv='["my-reviewer","--read-only"]'
 *
 * Note:
 *   External CLIs require outbound network access and local CLI binaries.
 *   Inside Antigravity's Terminal Sandbox, run this command with BypassSandbox: true
 *   if network or host CLI access is blocked.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const SUPPORTED_CLIS = Object.freeze(['codex', 'claude', 'opencode', 'gemini']);

const DISALLOWED_SHELL_BINS = new Set([
  'sh', 'bash', 'zsh', 'dash', 'fish', 'ksh', 'csh', 'tcsh', 'ash',
  'cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe'
]);

const VALUE_FLAGS = new Set(['repo', 'base', 'cli', 'model', 'spec', 'round', 'timeout', 'cmd-argv', 'cmd']);
const BOOLEAN_FLAGS = new Set(['allow-custom-cmd', 'dry-run', 'help']);

export const USAGE_TEXT = `Usage:
  node scripts/run_cli_review.mjs --cli=<codex|claude|opencode|gemini> [options]

Options:
  --cli <name>            Required. One of: codex, claude, opencode, gemini, custom
  --repo <path>           Target git repository (default: current working directory)
  --base <commit>         Compare the working tree to the pre-task commit (default: HEAD)
  --model <slug>          Optional explicit model slug (omitted unless specified)
  --spec <path>           Optional spec file path strictly inside --repo
  --round <int>           Review round number, positive integer (default: 1)
  --timeout <seconds>     Timeout in seconds, positive integer (default: 120, range 5-600)
  --allow-custom-cmd      Required opt-in when using --cli=custom
  --cmd-argv <json-array> Non-shell JSON argv array for --cli=custom, e.g. '["tool","--read-only"]'
  --dry-run               Print invocation metadata (JSON) without spawning the CLI
  --help, -h              Show this help message

Security & Sandbox Notes:
  - Review prompts are always passed via stdin (never huge argv strings) to avoid ARG_MAX / Windows CLI limits.
  - --cli=codex enforces --sandbox read-only; --cli=claude uses --permission-mode plan.
  - --cli=opencode and --cli=gemini do NOT enforce hard read-only sandboxing; review untrusted diffs with caution.
  - External CLIs require outbound network access (outside Antigravity's default Terminal Sandbox).
`;

export function parseCliArgs(argv) {
  const opts = {
    repo: '',
    base: '',
    cli: '',
    model: '',
    spec: '',
    round: 1,
    timeout: 120,
    allowCustomCmd: false,
    cmdArgvRaw: '',
    rawCmd: '',
    dryRun: false,
    help: false
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      opts.help = true;
      continue;
    }
    if (!token.startsWith('--')) {
      throw new Error(`Unexpected positional argument: ${token}`);
    }

    const eqIdx = token.indexOf('=');
    const key = eqIdx === -1 ? token.slice(2) : token.slice(2, eqIdx);
    const hasInlineVal = eqIdx !== -1;
    let val = hasInlineVal ? token.slice(eqIdx + 1) : '';

    if (BOOLEAN_FLAGS.has(key)) {
      if (hasInlineVal) {
        if (val !== 'true' && val !== 'false') {
          throw new Error(`Flag --${key} expects true/false or no value, got: ${val}`);
        }
        val = val === 'true';
      } else {
        val = true;
      }
      if (key === 'allow-custom-cmd') opts.allowCustomCmd = Boolean(val);
      else if (key === 'dry-run') opts.dryRun = Boolean(val);
      else if (key === 'help') opts.help = Boolean(val);
      continue;
    }

    if (!VALUE_FLAGS.has(key)) {
      throw new Error(`Unknown flag: --${key}`);
    }

    if (!hasInlineVal) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new Error(`Missing value for flag --${key}`);
      }
      val = next;
      i++;
    }

    if (key === 'repo') opts.repo = val;
    else if (key === 'base') {
      if (!val) throw new Error('Missing value for flag --base');
      opts.base = val;
    } else if (key === 'cli') opts.cli = val.toLowerCase();
    else if (key === 'model') opts.model = val;
    else if (key === 'spec') opts.spec = val;
    else if (key === 'cmd-argv') opts.cmdArgvRaw = val;
    else if (key === 'cmd') opts.rawCmd = val;
    else if (key === 'round') {
      if (!/^\d+$/.test(val) || Number(val) < 1) {
        throw new Error(`Invalid --round value "${val}": expected a positive integer`);
      }
      opts.round = Number(val);
    } else if (key === 'timeout') {
      if (!/^\d+$/.test(val) || Number(val) < 1) {
        throw new Error(`Invalid --timeout value "${val}": expected a positive integer (seconds)`);
      }
      opts.timeout = Math.min(600, Math.max(5, Number(val)));
    }
  }

  return opts;
}

function isPathInside(rootDir, candidatePath) {
  const rel = path.relative(rootDir, candidatePath);
  if (!rel || rel === '.') return false;
  if (rel === '..' || rel.startsWith(`..${path.sep}`)) return false;
  if (path.isAbsolute(rel)) return false;
  return true;
}

function safeRealpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

export function resolveSafeSpecPath(repoDir, specPath) {
  if (!specPath) return null;
  const repoResolved = path.resolve(repoDir);
  const candidate = path.resolve(repoResolved, specPath);

  if (!isPathInside(repoResolved, candidate)) {
    throw new Error(`[run_cli_review] Refusing --spec outside repository root: ${specPath}`);
  }

  if (fs.existsSync(candidate)) {
    const repoReal = safeRealpath(repoResolved);
    const candidateReal = safeRealpath(candidate);
    if (!isPathInside(repoReal, candidateReal)) {
      throw new Error(`[run_cli_review] Refusing --spec symlink escaping repository root: ${specPath}`);
    }
    const stat = fs.statSync(candidateReal);
    if (!stat.isFile()) {
      throw new Error(`[run_cli_review] --spec path is not a regular file: ${specPath}`);
    }
  }

  return candidate;
}

function runGit(repoDir, gitArgs, { maxBuffer = 8 * 1024 * 1024, allowMissing = false } = {}) {
  const res = spawnSync('git', ['-C', repoDir, ...gitArgs], { encoding: 'utf8', maxBuffer });
  if (res.error?.code === 'ENOBUFS') {
    throw new Error(`[run_cli_review] git ${gitArgs[0]} exceeded the ${maxBuffer}-byte limit. Review the affected files separately; no review was submitted.`);
  }
  if (res.error) throw new Error(`[run_cli_review] Failed to execute git: ${res.error.message}`);
  if (allowMissing && res.status === 1) return '';
  if (res.status !== 0) {
    throw new Error(`[run_cli_review] git ${gitArgs.join(' ')} failed: ${res.stderr.trim() || res.signal || res.status}`);
  }
  return res.stdout;
}

function collectTrackedDiff(repoDir, reference, maxDiffBytes) {
  const diff = (...args) => runGit(repoDir, ['diff', ...args, '--'], { maxBuffer: maxDiffBytes });
  if (reference) return diff(reference);

  // An unborn branch has no HEAD to compare against. Both layers can be non-empty.
  const staged = diff('--cached');
  const unstaged = diff();
  if (Buffer.byteLength(staged) + Buffer.byteLength(unstaged) > maxDiffBytes) {
    throw new Error(`[run_cli_review] Combined git diff exceeded the ${maxDiffBytes}-byte limit. Review staged and unstaged changes separately.`);
  }
  return [staged && `=== STAGED ===\n${staged}`, unstaged && `=== UNSTAGED ===\n${unstaged}`].filter(Boolean).join('\n');
}

function readOptionalText(filePath, maxLen = 6000) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return '';
    return fs.readFileSync(filePath, 'utf8').slice(0, maxLen);
  } catch {
    return '';
  }
}

function readBoundedUntrackedFile(filePath, maxBytes) {
  let fd;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return { skipped: 'not-a-file', text: '' };
    const readSize = Math.min(stat.size, maxBytes + 1);
    const buf = Buffer.alloc(readSize);
    fd = fs.openSync(filePath, 'r');
    const bytesRead = fs.readSync(fd, buf, 0, readSize, 0);
    const slice = buf.subarray(0, bytesRead);
    // Treat files containing NUL bytes in prefix as binary
    if (slice.includes(0)) return { skipped: 'binary', text: '' };
    const truncated = stat.size > maxBytes;
    const textBuf = truncated ? slice.subarray(0, maxBytes) : slice;
    return {
      skipped: null,
      truncated,
      text: textBuf.toString('utf8')
    };
  } catch {
    return { skipped: 'unreadable', text: '' };
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

export function collectReviewContext(repoDir, options = {}) {
  const {
    base = '',
    specPath = '',
    maxDiffBytes = 60000,
    maxUntrackedTotal = 20000,
    maxUntrackedFile = 4000,
    maxUntrackedFiles = 30
  } = options;

  const resolvedRepo = path.resolve(repoDir);
  if (!fs.existsSync(resolvedRepo) || !fs.statSync(resolvedRepo).isDirectory()) {
    throw new Error(`[run_cli_review] Repository path does not exist or is not a directory: ${resolvedRepo}`);
  }

  if (runGit(resolvedRepo, ['rev-parse', '--is-inside-work-tree']).trim() !== 'true') {
    throw new Error(`[run_cli_review] Target directory is not a git repository: ${resolvedRepo}`);
  }

  const safeSpec = resolveSafeSpecPath(resolvedRepo, specPath);
  const hasHead = Boolean(runGit(resolvedRepo, ['rev-parse', '--verify', '--quiet', 'HEAD'], { allowMissing: true }));
  const reference = base
    ? runGit(resolvedRepo, ['rev-parse', '--verify', '--end-of-options', `${base}^{commit}`]).trim()
    : (hasHead ? 'HEAD' : '');
  const statusOut = runGit(resolvedRepo, ['status', '--short']).trimEnd();
  const diffOut = collectTrackedDiff(resolvedRepo, reference, maxDiffBytes);
  const untrackedFiles = runGit(resolvedRepo, ['ls-files', '--others', '--exclude-standard', '-z'])
    .split('\0').filter(Boolean);

  const repoReal = safeRealpath(resolvedRepo);
  const untrackedSections = [];
  let untrackedBudgetUsed = 0;

  for (let idx = 0; idx < untrackedFiles.length; idx++) {
    const relPath = untrackedFiles[idx];
    if (idx >= maxUntrackedFiles) {
      untrackedSections.push(`...[${untrackedFiles.length - maxUntrackedFiles} additional untracked file(s) omitted]...`);
      break;
    }
    const fullPath = path.resolve(resolvedRepo, relPath);
    if (!isPathInside(resolvedRepo, fullPath)) continue;
    const realFile = safeRealpath(fullPath);
    if (!isPathInside(repoReal, realFile)) continue;

    const remaining = maxUntrackedTotal - untrackedBudgetUsed;
    if (remaining <= 0) {
      untrackedSections.push(`...[remaining untracked file(s) omitted after ${Math.round(maxUntrackedTotal / 1000)}KB budget]...`);
      break;
    }

    const fileBudget = Math.min(maxUntrackedFile, remaining);
    const { skipped, truncated, text } = readBoundedUntrackedFile(realFile, fileBudget);
    if (skipped === 'binary') {
      untrackedSections.push(`--- /dev/null\n+++ b/${relPath}\n[binary file omitted]`);
      continue;
    }
    if (skipped) continue;

    const section = `--- /dev/null\n+++ b/${relPath}\n${text}${truncated ? '\n...[file truncated]...' : ''}`;
    untrackedSections.push(section);
    untrackedBudgetUsed += text.length;
  }

  const untrackedOut = untrackedSections.join('\n\n');
  const specText = safeSpec ? readOptionalText(safeSpec, 6000) : '';
  const pitfallsText = readOptionalText(path.join(resolvedRepo, '.agents', 'wiki', 'PITFALLS.md'), 3000);
  const compIdxText = readOptionalText(path.join(resolvedRepo, '.agents', 'wiki', '_generated', 'COMPONENT_INDEX.md'), 5000);

  return {
    repoDir: resolvedRepo,
    hasHead,
    statusOut,
    diffOut,
    untrackedFiles,
    untrackedOut,
    specText,
    pitfallsText,
    compIdxText
  };
}

export function buildReviewPrompt(ctx, round = 1) {
  return `You are a strict, read-only adversarial Principal Architect reviewer (Round ${round}/2).
DO NOT modify any files or execute mutating commands. Inspect the diff below against 5 hard gates (100 points total):
1. Reuse & Variant Design (25 pts): Flag reinvented UI components or leaving 2 parallel APIs.
2. Architecture & Stack Red Lines (25 pts): Flag shallow pass-through layers, PGSQL N+1 / missing FK indexes / OFFSET pagination / network IO inside db.transaction(), Redis loops or missing TTL, unvalidated API boundaries.
3. Spec & UX 4-State Completeness (20 pts): Loading, Empty, Error/Retry, Normal states.
4. Strict TypeScript Discipline (15 pts): Zero new \`any\`, bare \`as\`, or optional-field bags instead of discriminated unions.
5. Evidence & Blast Radius (15 pts): Only report findings proven by concrete \`file:line\` paths.

Output strictly in this format:
### [Review 裁决 | Round ${round}/2] 得分：<XX>/100 — <PASS | CHANGES_REQUESTED | ESCALATE>
- **[Blocker]** \`file:line\` — issue & exact fix
- **[Major]** \`file:line\` — issue & exact fix
- **[Nit]** \`file:line\` — optional polish

${ctx.specText ? `=== SPEC ===\n${ctx.specText}\n` : ''}${ctx.pitfallsText ? `=== PITFALLS ===\n${ctx.pitfallsText}\n` : ''}${ctx.compIdxText ? `=== EXISTING COMPONENTS (EXCERPT) ===\n${ctx.compIdxText}\n` : ''}=== GIT STATUS ===
${ctx.statusOut || '(clean)'}

=== GIT DIFF ===
${ctx.diffOut || '(no tracked diff found)'}
${ctx.untrackedOut ? `\n=== UNTRACKED NEW FILES ===\n${ctx.untrackedOut}\n` : ''}`;
}

export function parseCustomCmdArgv(rawJson) {
  if (!rawJson) {
    throw new Error('[run_cli_review] --cli=custom requires --cmd-argv=\'["<executable>","<arg1>"]\'');
  }
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('[run_cli_review] Shell string execution is disabled for security. Pass --cmd-argv as a JSON array of strings, e.g. --cmd-argv=\'["my-cli","--read-only"]\'.');
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every(item => typeof item === 'string' && item.length > 0)) {
    throw new Error('[run_cli_review] --cmd-argv must be a non-empty JSON array of non-empty strings.');
  }
  const baseBin = path.basename(parsed[0]).toLowerCase();
  if (DISALLOWED_SHELL_BINS.has(baseBin)) {
    throw new Error(`[run_cli_review] Refusing shell executable "${parsed[0]}" in --cmd-argv.`);
  }
  return parsed;
}

export function buildCliInvocation({ cli, model = '', repoDir, reviewPrompt, allowCustomCmd = false, cmdArgvRaw = '', rawCmd = '' }) {
  const cleanModel = model && model !== 'default' ? model : '';

  if (cli === 'codex') {
    const cmdArgs = ['exec', '--sandbox', 'read-only', '-C', repoDir];
    if (cleanModel) cmdArgs.push('-m', cleanModel);
    cmdArgs.push('-'); // read prompt from stdin
    return {
      bin: 'codex',
      args: cmdArgs,
      stdin: reviewPrompt,
      readOnlyMode: 'enforced-sandbox',
      warning: null
    };
  }

  if (cli === 'claude') {
    const cmdArgs = ['-p', '--permission-mode', 'plan'];
    if (cleanModel) cmdArgs.push('--model', cleanModel);
    return {
      bin: 'claude',
      args: cmdArgs,
      stdin: reviewPrompt,
      readOnlyMode: 'plan-mode',
      warning: null
    };
  }

  if (cli === 'opencode') {
    const cmdArgs = ['run'];
    if (cleanModel) cmdArgs.push('-m', cleanModel);
    cmdArgs.push('Follow the strict read-only adversarial review instructions provided on stdin. Do not edit files.');
    return {
      bin: 'opencode',
      args: cmdArgs,
      stdin: reviewPrompt,
      readOnlyMode: 'advisory-only',
      warning: '[run_cli_review] WARNING: opencode CLI cannot enforce hard read-only sandboxing. Avoid reviewing untrusted diffs with write-capable tools enabled.'
    };
  }

  if (cli === 'gemini') {
    const cmdArgs = [];
    if (cleanModel) cmdArgs.push('-m', cleanModel);
    cmdArgs.push('-p', 'Follow the strict read-only adversarial review instructions provided on stdin. Do not edit files.');
    return {
      bin: 'gemini',
      args: cmdArgs,
      stdin: reviewPrompt,
      readOnlyMode: 'advisory-only',
      warning: '[run_cli_review] WARNING: gemini CLI cannot enforce hard read-only sandboxing. Avoid reviewing untrusted diffs with write-capable tools enabled.'
    };
  }

  if (cli === 'custom') {
    if (!allowCustomCmd) {
      throw new Error('[run_cli_review] --cli=custom requires explicit --allow-custom-cmd opt-in and a JSON --cmd-argv array (shell execution is disabled).');
    }
    const rawArgv = cmdArgvRaw || rawCmd;
    const argv = parseCustomCmdArgv(rawArgv);
    return {
      bin: argv[0],
      args: argv.slice(1),
      stdin: reviewPrompt,
      readOnlyMode: 'unverified-custom',
      warning: '[run_cli_review] WARNING: custom CLI command does not enforce a hard read-only sandbox.'
    };
  }

  throw new Error(`Unsupported --cli=${cli || '(empty)'}. Use codex, claude, opencode, gemini, or custom (with --allow-custom-cmd --cmd-argv='[...]').`);
}

export function findExecutableOnPath(bin, env = process.env, platform = process.platform) {
  if (!bin) return null;
  const isWin = platform === 'win32';

  const checkFile = (filePath) => {
    try {
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) return false;
      if (!isWin) fs.accessSync(filePath, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };

  const hasSep = bin.includes('/') || (isWin && bin.includes('\\'));
  const pathExtRaw = isWin ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD') : '';
  const exts = isWin
    ? pathExtRaw.split(';').filter(Boolean).map(e => (e.startsWith('.') ? e : `.${e}`).toLowerCase())
    : [''];

  const candidatesForDir = (dir, name) => {
    if (!isWin) return [path.join(dir, name)];
    const ext = path.extname(name).toLowerCase();
    const results = [];
    if (ext && exts.some(e => e.toLowerCase() === ext)) {
      results.push(path.join(dir, name));
    } else {
      for (const e of exts) results.push(path.join(dir, `${name}${e}`));
      results.push(path.join(dir, name));
    }
    return results;
  };

  if (hasSep) {
    const resolved = path.resolve(bin);
    if (checkFile(resolved)) return resolved;
    if (isWin) {
      for (const e of exts) {
        if (checkFile(`${resolved}${e}`)) return `${resolved}${e}`;
      }
    }
    return null;
  }

  const pathEnv = env.PATH || env.Path || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const candidate of candidatesForDir(dir, bin)) {
      if (checkFile(candidate)) return candidate;
    }
  }
  return null;
}

export function extractNpmCmdShimTarget(cmdPath) {
  try {
    const content = fs.readFileSync(cmdPath, 'utf8');
    // Matches standard npm/pnpm .cmd shims pointing to "%dp0%\node_modules\...\bin.js"
    const match = content.match(/"%dp0%\\([^"\r\n]+\.(?:[cm]?js))"/i)
      || content.match(/"%~dp0\\([^"\r\n]+\.(?:[cm]?js))"/i);
    if (!match) return null;
    const target = path.resolve(path.dirname(cmdPath), match[1].replace(/\\/g, path.sep));
    if (fs.existsSync(target) && fs.statSync(target).isFile()) {
      return target;
    }
  } catch {}
  return null;
}

export function resolveSpawnTarget(bin, cmdArgs, options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const resolved = findExecutableOnPath(bin, env, platform) || bin;

  if (platform === 'win32' && /\.(cmd|bat)$/i.test(resolved)) {
    const jsEntry = extractNpmCmdShimTarget(resolved);
    if (jsEntry) {
      return {
        command: process.execPath,
        args: [jsEntry, ...cmdArgs]
      };
    }
    // Non-npm .cmd/.bat shim: never allow cmd metacharacters in argv
    const unsafeMeta = /[&|<>^%!\r\n"]/;
    if (unsafeMeta.test(resolved) || cmdArgs.some(a => unsafeMeta.test(a))) {
      throw new Error(`[run_cli_review] Refusing to invoke Windows batch shim "${resolved}" with shell metacharacters in arguments.`);
    }
    return {
      command: env.ComSpec || 'cmd.exe',
      args: ['/d', '/c', resolved, ...cmdArgs]
    };
  }

  return {
    command: resolved,
    args: cmdArgs
  };
}

function isMainModule(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(metaUrl)) === fs.realpathSync(path.resolve(process.argv[1]));
  } catch {
    return fileURLToPath(metaUrl) === path.resolve(process.argv[1]);
  }
}

export function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseCliArgs(argv);
  } catch (err) {
    console.error(`[run_cli_review] ${err.message}`);
    console.error(USAGE_TEXT);
    return 1;
  }

  if (opts.help) {
    process.stdout.write(USAGE_TEXT);
    return 0;
  }

  if (!opts.cli) {
    console.error('[run_cli_review] Missing required --cli=<codex|claude|opencode|gemini|custom>');
    console.error(USAGE_TEXT);
    return 1;
  }

  const repoDir = path.resolve(opts.repo || process.cwd());
  let ctx;
  try {
    ctx = collectReviewContext(repoDir, { specPath: opts.spec, base: opts.base });
    if (!ctx.diffOut && !ctx.untrackedOut) {
      throw new Error('[run_cli_review] No changes to review. For committed changes, pass --base=<pre-task commit>.');
    }
  } catch (err) {
    console.error(err.message);
    return 1;
  }

  const reviewPrompt = buildReviewPrompt(ctx, opts.round);
  let invocation;
  try {
    invocation = buildCliInvocation({
      cli: opts.cli,
      model: opts.model,
      repoDir: ctx.repoDir,
      reviewPrompt,
      allowCustomCmd: opts.allowCustomCmd,
      cmdArgvRaw: opts.cmdArgvRaw,
      rawCmd: opts.rawCmd
    });
  } catch (err) {
    console.error(err.message);
    return 1;
  }

  if (invocation.warning) {
    console.error(invocation.warning);
  }

  if (opts.dryRun) {
    console.log(JSON.stringify({
      ok: true,
      cli: opts.cli,
      bin: invocation.bin,
      args: invocation.args,
      readOnlyMode: invocation.readOnlyMode,
      warning: invocation.warning,
      stdinBytes: Buffer.byteLength(invocation.stdin, 'utf8'),
      untrackedCount: ctx.untrackedFiles.length,
      hasHead: ctx.hasHead
    }, null, 2));
    return 0;
  }

  let target;
  try {
    target = resolveSpawnTarget(invocation.bin, invocation.args);
  } catch (err) {
    console.error(err.message);
    return 1;
  }

  const res = spawnSync(target.command, target.args, {
    cwd: ctx.repoDir,
    input: invocation.stdin,
    encoding: 'utf8',
    timeout: opts.timeout * 1000,
    maxBuffer: 8 * 1024 * 1024,
    shell: false
  });

  if (res.error) {
    console.error(`[run_cli_review] Failed to launch ${invocation.bin}: ${res.error.message}`);
    console.error('[run_cli_review] Note: External CLIs require local installation and outbound network access (outside Antigravity default sandbox).');
    return 1;
  }
  if (res.stdout) process.stdout.write(res.stdout);
  if (res.status !== 0) {
    if (res.stderr) process.stderr.write(res.stderr);
    return res.status || 1;
  }
  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exit(main());
}
