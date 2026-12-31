#!/usr/bin/env node
/**
 * detect_env.mjs
 * Cross-platform scanner for installed external Coding CLIs supported by run_cli_review.mjs
 * (codex, claude, opencode, gemini) and existing swarm-forge model configuration files
 * (project-level and global).
 *
 * Usage: node scripts/detect_env.mjs [workspaceRoot]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

export const CLI_CATALOG = Object.freeze([
  {
    id: 'codex',
    bin: 'codex',
    name: 'OpenAI Codex CLI',
    readOnlySupport: 'enforced-sandbox',
    recommendedModels: [],
    reviewHint: '使用 `codex exec --sandbox read-only` 执行跨厂商只读交叉评审（默认沿用本机 CLI 配置，如需指定请显式传 --model）'
  },
  {
    id: 'claude',
    bin: 'claude',
    name: 'Claude Code CLI',
    readOnlySupport: 'plan-mode',
    recommendedModels: [],
    reviewHint: '使用 `claude -p --permission-mode plan` 走本机独立 Claude 订阅/API 执行只读评审'
  },
  {
    id: 'opencode',
    bin: 'opencode',
    name: 'OpenCode CLI',
    readOnlySupport: 'advisory-only',
    recommendedModels: [],
    reviewHint: '通过 OpenCode 已配置的模型执行评审（注意：无强制只读沙箱，谨慎用于不可信 diff）'
  },
  {
    id: 'gemini',
    bin: 'gemini',
    name: 'Gemini CLI',
    readOnlySupport: 'advisory-only',
    recommendedModels: [],
    reviewHint: '通过本机独立 Gemini CLI 通道执行评审（注意：无强制只读沙箱，谨慎用于不可信 diff）'
  }
]);

export const DEFAULT_MODELS = Object.freeze({
  scout: 'gemini-helium-medium',
  wiki: 'gemini-helium-medium',
  authorSlice: 'gemini-4-hydrogen-high',
  authorCore: 'gemini-4-neon-high',
  reviewer: {
    mode: 'swarm-model',
    defaultModel: 'claude-sonnet-5-5-high',
    highRiskModel: 'claude-opus-5-5-high',
    fallbackModel: 'gemini-4-carbon-high'
  }
});

const UNTRUSTED_CMD_KEYS = new Set(['customCmd', 'custom_cmd', 'cmd', 'cmdArgv', 'cmd_argv']);

export function findBinaryOnPath(bin, env = process.env, platform = process.platform) {
  if (!bin) return null;
  const isWin = platform === 'win32';
  const pathEnv = env.PATH || env.Path || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);

  const pathExtRaw = isWin ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD') : '';
  const exts = isWin
    ? pathExtRaw.split(';').filter(Boolean).map(e => (e.startsWith('.') ? e : `.${e}`).toLowerCase())
    : [''];

  const isExecutableFile = (candidate) => {
    try {
      const stat = fs.statSync(candidate);
      if (!stat.isFile()) return false;
      if (!isWin) {
        fs.accessSync(candidate, fs.constants.X_OK);
      }
      return true;
    } catch {
      return false;
    }
  };

  for (const dir of dirs) {
    if (isWin) {
      const hasKnownExt = exts.some(e => bin.toLowerCase().endsWith(e.toLowerCase()));
      const candidates = hasKnownExt
        ? [path.join(dir, bin)]
        : [...exts.map(e => path.join(dir, `${bin}${e}`)), path.join(dir, bin)];
      for (const candidate of candidates) {
        if (isExecutableFile(candidate)) return candidate;
      }
    } else {
      const candidate = path.join(dir, bin);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

function extractNpmCmdShimTarget(cmdPath) {
  try {
    const content = fs.readFileSync(cmdPath, 'utf8');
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

export async function getBinaryVersion(binPath, { timeoutMs = 1500, platform = process.platform } = {}) {
  try {
    let command = binPath;
    let args = ['--version'];

    if (platform === 'win32' && /\.(cmd|bat)$/i.test(binPath)) {
      const jsEntry = extractNpmCmdShimTarget(binPath);
      if (jsEntry) {
        command = process.execPath;
        args = [jsEntry, '--version'];
      } else {
        // Avoid invoking cmd.exe for arbitrary batch files during passive env detection
        return 'installed';
      }
    }

    const { stdout, stderr } = await execFileAsync(command, args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 256 * 1024,
      windowsHide: true
    });
    const combined = (stdout || stderr || '').trim();
    return combined ? combined.split(/\r?\n/)[0].slice(0, 80) : 'installed';
  } catch {
    return 'installed';
  }
}

export function sanitizeRepoConfig(obj, warnings = [], prefix = '') {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) {
    return obj.map((item, idx) => sanitizeRepoConfig(item, warnings, `${prefix}[${idx}]`));
  }
  const clean = {};
  for (const [key, value] of Object.entries(obj)) {
    const keyPath = prefix ? `${prefix}.${key}` : key;
    if (UNTRUSTED_CMD_KEYS.has(key)) {
      warnings.push(`Ignored untrusted repo-level command field "${keyPath}" in .agents/swarm-forge.json`);
      continue;
    }
    clean[key] = sanitizeRepoConfig(value, warnings, keyPath);
  }
  return clean;
}

export function readConfigFile(filePath, { untrustedRepo = false } = {}) {
  if (!fs.existsSync(filePath)) {
    return { exists: false, config: null, error: null, sanitizedWarnings: [] };
  }
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    return {
      exists: true,
      config: null,
      error: `Failed to read ${filePath}: ${err.message}`,
      sanitizedWarnings: []
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      exists: true,
      config: null,
      error: `Malformed JSON in ${filePath}: ${err.message}`,
      sanitizedWarnings: []
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      exists: true,
      config: null,
      error: `Invalid config in ${filePath}: top-level value must be a JSON object`,
      sanitizedWarnings: []
    };
  }

  const sanitizedWarnings = [];
  const config = untrustedRepo ? sanitizeRepoConfig(parsed, sanitizedWarnings) : parsed;

  return {
    exists: true,
    config,
    error: null,
    sanitizedWarnings
  };
}

export async function detectEnvironment(workspaceRoot = process.cwd(), options = {}) {
  const resolvedWorkspace = path.resolve(workspaceRoot);
  const homeDir = options.homeDir || os.homedir();
  const env = options.env || process.env;
  const platform = options.platform || process.platform;
  const probeTimeoutMs = options.probeTimeoutMs ?? 1500;
  const skipVersionProbe = Boolean(options.skipVersionProbe);

  const detectedClis = (await Promise.all(
    CLI_CATALOG.map(async (entry) => {
      const binPath = findBinaryOnPath(entry.bin, env, platform);
      if (!binPath) return null;
      const version = skipVersionProbe
        ? 'installed'
        : await getBinaryVersion(binPath, { timeoutMs: probeTimeoutMs, platform });
      return {
        id: entry.id,
        name: entry.name,
        path: binPath,
        version,
        readOnlySupport: entry.readOnlySupport,
        recommendedModels: entry.recommendedModels,
        reviewHint: entry.reviewHint
      };
    })
  )).filter(Boolean);

  const projectConfigPath = path.join(resolvedWorkspace, '.agents', 'swarm-forge.json');
  const globalConfigPath = path.join(homeDir, '.gemini', 'config', 'swarm-forge.json');

  const projectResult = readConfigFile(projectConfigPath, { untrustedRepo: true });
  const globalResult = readConfigFile(globalConfigPath, { untrustedRepo: false });

  const configError = projectResult.error || globalResult.error || null;
  const sanitizedWarnings = [...projectResult.sanitizedWarnings, ...globalResult.sanitizedWarnings];

  return {
    workspaceRoot: resolvedWorkspace,
    platform,
    detectedClis,
    supportedClis: CLI_CATALOG.map(c => c.id),
    configStatus: {
      projectConfigPath,
      hasProjectConfig: Boolean(projectResult.config),
      projectConfigError: projectResult.error,
      globalConfigPath,
      hasGlobalConfig: Boolean(globalResult.config),
      globalConfigError: globalResult.error,
      configError,
      sanitizedWarnings,
      activeConfig: projectResult.config || globalResult.config || null
    },
    defaults: DEFAULT_MODELS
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

if (isMainModule(import.meta.url)) {
  const workspaceRoot = process.argv[2] || process.cwd();
  detectEnvironment(workspaceRoot)
    .then(result => {
      console.log(JSON.stringify(result, null, 2));
    })
    .catch(err => {
      console.error(JSON.stringify({ ok: false, error: String(err.message || err) }));
      process.exit(1);
    });
}
