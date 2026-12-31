#!/usr/bin/env node
/**
 * install.mjs
 * Cross-platform Node (>=18) installer for Swarm Forge Antigravity plugin.
 *
 * Usage:
 *   node install.mjs [--link] [--project] [--target=<dir>] [--help]
 *
 * Defaults to global plugin scope (~/.gemini/config/plugins/swarm-forge).
 * Pass --project to install into project-local .agents/plugins/swarm-forge instead.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NODE_MAJOR = Number(process.versions.node.split('.')[0]);
if (Number.isNaN(NODE_MAJOR) || NODE_MAJOR < 18) {
  console.error(`[Swarm Forge] Node.js >= 18 is required (found ${process.versions.node}).`);
  process.exit(1);
}

export const PLUGIN_ENTRIES = Object.freeze([
  'plugin.json',
  'hooks.json',
  'package.json',
  'LICENSE',
  'README.md',
  'README.zh-CN.md',
  'install.mjs',
  'install.sh',
  'rules',
  'skills',
  'scripts',
  'assets'
]);

export const EXECUTABLE_FILES = Object.freeze([
  'scripts/session_start.sh',
  'scripts/session_start.mjs',
  'scripts/detect_env.mjs',
  'scripts/run_cli_review.mjs',
  'skills/ts-repo-wiki/scripts/scan_ts_graph.mjs',
  'skills/ts-repo-wiki/scripts/render_graph_viewer.mjs',
  'skills/arch-best-practices/scripts/find_gold_repos.mjs',
  'install.mjs',
  'install.sh'
]);

export const USAGE_TEXT = `Usage:
  node install.mjs [options]

Options:
  --link            Symlink (or Windows directory junction) instead of copying files
  --project         Install into project-local .agents/plugins/swarm-forge (recommended for TS-only repos)
  --target <dir>    Install into an explicit target directory (overrides --project / global default)
  --help, -h        Show this help message

Default target (when neither --project nor --target is set):
  ~/.gemini/config/plugins/swarm-forge
`;

export function parseInstallArgs(argv) {
  const opts = {
    link: false,
    project: false,
    target: '',
    help: false
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--link') {
      opts.link = true;
    } else if (arg === '--project') {
      opts.project = true;
    } else if (arg.startsWith('--target=')) {
      opts.target = arg.slice('--target='.length);
      if (!opts.target) throw new Error('Missing value for --target=');
    } else if (arg === '--target') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('Missing value for --target');
      }
      opts.target = next;
      i++;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return opts;
}

function normalizeForCompare(p, platform = process.platform) {
  const resolved = path.resolve(p);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isSameOrAncestor(candidateDir, sourceReal, platform = process.platform) {
  const normCandidate = normalizeForCompare(candidateDir, platform);
  const normSource = normalizeForCompare(sourceReal, platform);
  if (normCandidate === normSource) return true;
  const rel = path.relative(normCandidate, normSource);
  if (!rel || rel === '.') return true;
  if (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
    return true;
  }
  return false;
}

function isSwarmForge(dir) {
  const manifest = path.join(dir, 'plugin.json');
  if (!fs.lstatSync(manifest, { throwIfNoEntry: false })?.isFile()) return false;
  try {
    return JSON.parse(fs.readFileSync(manifest, 'utf8'))?.name === 'swarm-forge';
  } catch (err) {
    if (err instanceof SyntaxError) return false;
    throw err;
  }
}

function hasReplaceableTarget(target, source, platform) {
  const stat = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!stat) return false;
  if (stat.isDirectory()) {
    if (isSameOrAncestor(fs.realpathSync(target), source, platform)) {
      throw new Error(`[Swarm Forge] Refusing to remove target "${target}": it resolves to or contains the source repository "${source}".`);
    }
    const entries = fs.readdirSync(target);
    if (!entries.length || (!entries.includes('.git') && isSwarmForge(target))) return true;
  } else if (stat.isSymbolicLink() && isSwarmForge(target)) {
    // Move the link itself, never the directory it points to.
    return true;
  }
  throw new Error(`[Swarm Forge] Refusing to replace "${target}": choose an empty directory or an existing Swarm Forge installation.`);
}

function setPosixExecutableBits(rootDir, platform = process.platform) {
  if (platform === 'win32') return;
  for (const rel of EXECUTABLE_FILES) {
    const filePath = path.join(rootDir, rel);
    if (fs.existsSync(filePath)) {
      try {
        fs.chmodSync(filePath, 0o755);
      } catch {
        // Ignore chmod errors on read-only filesystems
      }
    }
  }
}

export function installPlugin(options = {}) {
  const sourceDir = path.resolve(options.sourceDir || path.dirname(fileURLToPath(import.meta.url)));
  const cwd = path.resolve(options.cwd || process.cwd());
  const homeDir = options.homeDir || os.homedir();
  const platform = options.platform || process.platform;
  const link = Boolean(options.link);
  const project = Boolean(options.project);

  const scope = options.target
    ? 'custom'
    : (project ? 'project' : 'global');

  const rawTarget = options.target
    ? path.resolve(cwd, options.target)
    : (project
      ? path.join(cwd, '.agents', 'plugins', 'swarm-forge')
      : path.join(homeDir, '.gemini', 'config', 'plugins', 'swarm-forge'));

  const sourceReal = fs.realpathSync(sourceDir);
  const targetResolved = path.resolve(rawTarget);
  const replace = hasReplaceableTarget(targetResolved, sourceReal, platform);
  if (!isSwarmForge(sourceReal)) {
    throw new Error(`[Swarm Forge] Invalid plugin.json in "${sourceReal}".`);
  }

  // Stage on the target filesystem so publication and rollback are renames.
  const parent = path.dirname(targetResolved);
  fs.mkdirSync(parent, { recursive: true });
  const temp = fs.mkdtempSync(path.join(parent, '.swarm-forge-'));
  const staged = path.join(temp, 'new');
  const backup = path.join(temp, 'previous');
  const copiedEntries = [];
  let preserveBackup = false;
  try {
    if (link) {
      fs.symlinkSync(sourceReal, staged, platform === 'win32' ? 'junction' : 'dir');
    } else {
      fs.mkdirSync(staged);
      for (const entry of PLUGIN_ENTRIES) {
        fs.cpSync(path.join(sourceReal, entry), path.join(staged, entry), { recursive: true });
        copiedEntries.push(entry);
      }
    }
    setPosixExecutableBits(staged, platform);

    if (replace) fs.renameSync(targetResolved, backup);
    try {
      fs.renameSync(staged, targetResolved);
    } catch (err) {
      if (replace) {
        // If rollback itself fails, leave the previous installation for recovery.
        preserveBackup = true;
        fs.renameSync(backup, targetResolved);
        preserveBackup = false;
      }
      throw err;
    }
  } finally {
    if (!preserveBackup) fs.rmSync(temp, { recursive: true, force: true });
  }

  return {
    mode: link ? 'link' : 'copy',
    scope,
    sourceDir: sourceReal,
    targetDir: targetResolved,
    copiedEntries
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
    opts = parseInstallArgs(argv);
  } catch (err) {
    console.error(`[Swarm Forge] ${err.message}`);
    console.error(USAGE_TEXT);
    return 1;
  }

  if (opts.help) {
    process.stdout.write(USAGE_TEXT);
    return 0;
  }

  try {
    const result = installPlugin({
      link: opts.link,
      project: opts.project,
      target: opts.target
    });

    if (result.mode === 'link') {
      console.log(`[Swarm Forge] Linked (${result.scope}) ${result.targetDir} -> ${result.sourceDir}`);
    } else {
      console.log(`[Swarm Forge] Installed (${result.scope}) to ${result.targetDir}`);
    }
    console.log(`[Swarm Forge] Validate with: agy plugin validate --strict "${result.targetDir}"`);
    if (result.scope === 'global') {
      console.log('[Swarm Forge] Note: Global plugins load across all workspaces. Prefer `node install.mjs --project` inside TS repos if you want project-local scope.');
    }
    return 0;
  } catch (err) {
    console.error(err.message);
    return 1;
  }
}

if (isMainModule(import.meta.url)) {
  process.exit(main());
}
