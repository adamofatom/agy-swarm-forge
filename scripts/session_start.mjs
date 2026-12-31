#!/usr/bin/env node
/**
 * session_start.mjs
 * Fast, cross-platform SessionStart hook for Antigravity (Windows, macOS, Linux).
 * Inspects all workspacePaths from stdin JSON, checks .agents/wiki status,
 * detects genuine TypeScript repositories (ignoring plain JS repos), and emits
 * valid Antigravity SessionStart protojson without requiring jq or python3.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TS_EXT_RE = /\.(?:[cm]?ts|tsx)$/i;
const DTS_RE = /\.d\.(?:[cm]?ts)$/i;
const TSCONFIG_RE = /^tsconfig(?:\.[^.]+)*\.json$/i;
const TS_DEPS = ['typescript', 'tsx', 'ts-node'];

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function hasTsSourceFilesShallow(dirPath) {
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (entry.isFile() && TS_EXT_RE.test(entry.name) && !DTS_RE.test(entry.name)) {
      return true;
    }
  }
  return false;
}

export function isGenuineTypeScriptRepo(workspaceDir) {
  if (!isDir(workspaceDir)) return false;

  // 1. Any root tsconfig.json or tsconfig.*.json
  let rootEntries = [];
  try {
    rootEntries = fs.readdirSync(workspaceDir, { withFileTypes: true });
  } catch {
    return false;
  }

  for (const entry of rootEntries) {
    if (entry.isFile() && TSCONFIG_RE.test(entry.name)) {
      return true;
    }
    if (entry.isFile() && TS_EXT_RE.test(entry.name) && !DTS_RE.test(entry.name)) {
      return true;
    }
  }

  // 2. package.json explicitly declares TypeScript tooling in dependencies
  const pkgPath = path.join(workspaceDir, 'package.json');
  if (isFile(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const depMaps = [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies];
      for (const deps of depMaps) {
        if (!deps || typeof deps !== 'object') continue;
        for (const depName of TS_DEPS) {
          if (Object.prototype.hasOwnProperty.call(deps, depName)) {
            return true;
          }
        }
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  // 3. Shallow check inside src/ (or app/) for .ts/.tsx files
  for (const sub of ['src', 'app']) {
    const subDir = path.join(workspaceDir, sub);
    if (isDir(subDir) && hasTsSourceFilesShallow(subDir)) {
      return true;
    }
  }

  return false;
}

export function extractWorkspacePaths(payload) {
  const candidates = [];
  if (payload && Array.isArray(payload.workspacePaths)) {
    for (const entry of payload.workspacePaths) {
      if (typeof entry === 'string' && entry.trim()) {
        candidates.push(entry.trim());
      }
    }
  }
  if (candidates.length === 0 && payload && typeof payload.cwd === 'string' && payload.cwd.trim()) {
    candidates.push(payload.cwd.trim());
  }

  const seen = new Set();
  const workspaces = [];
  for (const raw of candidates) {
    const resolved = path.resolve(raw);
    if (!isDir(resolved)) continue;
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    workspaces.push(resolved);
  }
  return workspaces;
}

export function evaluateSessionStart(payload, options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const workspaces = extractWorkspacePaths(payload);
  if (workspaces.length === 0) return {};

  const globalCfgPath = path.join(homeDir, '.gemini', 'config', 'swarm-forge.json');
  const hasGlobalCfg = isFile(globalCfgPath);
  const multi = workspaces.length > 1;

  const notices = [];
  for (const ws of workspaces) {
    const label = multi ? `[${path.basename(ws)}] ` : '';
    const hasProjectCfg = isFile(path.join(ws, '.agents', 'swarm-forge.json'));
    const cfgTag = hasProjectCfg
      ? '.agents/swarm-forge.json'
      : (hasGlobalCfg ? '~/.gemini/config/swarm-forge.json' : 'none');

    if (isFile(path.join(ws, '.agents', 'wiki', 'INDEX.md'))) {
      notices.push(`${label}Wiki: .agents/wiki/INDEX.md, PITFALLS.md, _generated/COMPONENT_INDEX.md | ModelConfig: ${cfgTag}`);
    } else if (isGenuineTypeScriptRepo(ws)) {
      notices.push(`${label}TS repo uninitialized (.agents/wiki/ missing) | ModelConfig: ${cfgTag} | Run ts-repo-wiki on first multi-file task.`);
    }
  }

  if (notices.length === 0) return {};

  const message = `[Swarm Forge] ${notices.join(' ; ')}`;
  return {
    injectSteps: [
      {
        systemMessage: {
          systemMessage: message
        }
      }
    ]
  };
}

function readStdinText() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve('');
      return;
    }
    let data = '';
    const maxBytes = 1024 * 1024;
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      if (data.length < maxBytes) {
        data += chunk;
      }
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(''));
  });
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
  readStdinText()
    .then((raw) => {
      if (!raw || !raw.trim()) {
        process.stdout.write('{}\n');
        return;
      }
      let payload;
      try {
        payload = JSON.parse(raw);
      } catch {
        process.stdout.write('{}\n');
        return;
      }
      const output = evaluateSessionStart(payload);
      process.stdout.write(`${JSON.stringify(output)}\n`);
    })
    .catch(() => {
      process.stdout.write('{}\n');
    });
}
