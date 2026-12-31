#!/usr/bin/env node
/**
 * scan_ts_graph.mjs
 * Fast TypeScript/Frontend repository AST scanner for .agents/wiki/_generated/
 * - Uses target repo's local `typescript` compiler API (ts.createSourceFile) if available
 * - Gracefully falls back to lightweight regex/brace parsing if node_modules is absent
 * - Extracts: UI Components + Props/Variant union types, Hooks, Utilities, and Module Dependency Graph
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildGraphViewerHtml } from './render_graph_viewer.mjs';

const WORKSPACE_ROOTS = ['apps', 'packages', 'services', 'libs'];

const ALWAYS_IGNORE_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', '.next', '.next-build',
  '.nuxt', '.turbo', '.vercel', '.output', 'coverage', '.agents', '.agent',
  '.agent-worktrees', '.agent-hub', 'worktrees', '.cursor', '.claude', '.playwright-cli',
  'storybook-static', '.cache'
]);

const ROOT_ONLY_IGNORE_DIRS = new Set([
  'build', 'out', 'public', 'tmp', 'temp', 'runs'
]);

const CODE_EXTS = new Set(['.ts', '.tsx', '.mts', '.cts', '.jsx', '.vue']);
const TEST_FILE_RE = /\.(test|spec|stories|e2e)\.[cm]?[tj]sx?$|__tests__|__mocks__/i;
const VARIANT_PROP_RE = /^(variant|variants|size|intent|tone|color|theme|mode|kind|type|status|appearance|shape|layout|align|placement|asChild|render\w+|slot\w*|icon\w*|footer|header|extra)$/i;
const REACT_FC_TYPE_RE = /^(?:React\.)?(?:FC|FunctionComponent|VFC|ComponentType|ForwardRefExoticComponent|NamedExoticComponent)$/;
const REACT_RETURN_TYPE_RE = /\b(?:JSX\.Element|ReactElement|ReactNode|VNode)\b/;
const COMP_WRAPPER_RE = /\b(?:forwardRef|memo|observer|styled|defineComponent|createComponent|lazy)\b/;

// 1. Try loading TypeScript from workspace or 1-level monorepo subpackages
export function loadTypeScript(rootDir) {
  const candidates = [path.join(rootDir, 'package.json')];
  const homeDir = os.homedir();
  if (homeDir) {
    candidates.push(path.join(homeDir, '.gemini', 'config', 'package.json'));
  }
  for (const wsDir of WORKSPACE_ROOTS) {
    const fullWs = path.join(rootDir, wsDir);
    if (fs.existsSync(fullWs)) {
      try {
        for (const entry of fs.readdirSync(fullWs, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            candidates.push(path.join(fullWs, entry.name, 'package.json'));
          }
        }
      } catch {}
    }
  }
  for (const pkgJson of candidates) {
    if (fs.existsSync(pkgJson)) {
      try {
        const req = createRequire(pkgJson);
        return req('typescript');
      } catch {}
    }
  }
  return null;
}

// 2. String-aware JSONC comment & trailing comma stripper (safe for "@/*" and "src/**/*.ts")
export function stripJsonCommentsAndTrailingCommas(raw) {
  let noComments = '';
  let i = 0;
  const len = raw.length;
  let inString = false;
  let escaped = false;

  while (i < len) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inString) {
      noComments += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      noComments += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && raw[i] !== '\n' && raw[i] !== '\r') i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(raw[i] === '*' && raw[i + 1] === '/')) {
        if (raw[i] === '\n') noComments += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }

    noComments += ch;
    i += 1;
  }

  // Strip trailing commas outside strings
  let out = '';
  inString = false;
  escaped = false;
  for (let j = 0; j < noComments.length; j += 1) {
    const ch = noComments[j];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let k = j + 1;
      while (k < noComments.length && /\s/.test(noComments[k])) k += 1;
      if (noComments[k] === '}' || noComments[k] === ']') {
        continue;
      }
    }
    out += ch;
  }
  return out;
}

export function parseJsonc(raw, tsInstance = null, filePath = 'tsconfig.json') {
  if (tsInstance && typeof tsInstance.parseConfigFileTextToJson === 'function') {
    const res = tsInstance.parseConfigFileTextToJson(filePath, raw);
    if (!res.error && res.config && typeof res.config === 'object') {
      return res.config;
    }
  }
  const stripped = stripJsonCommentsAndTrailingCommas(raw);
  return JSON.parse(stripped);
}

function readTsconfigMerged(configPath, tsInstance = null, visited = new Set()) {
  const absConfig = path.resolve(configPath);
  if (visited.has(absConfig) || !fs.existsSync(absConfig)) {
    return { baseUrlDir: null, pathEntries: [], hasExplicitPaths: false, references: [] };
  }
  visited.add(absConfig);

  let parsed = null;
  try {
    if (tsInstance && typeof tsInstance.readConfigFile === 'function') {
      const res = tsInstance.readConfigFile(absConfig, p => fs.readFileSync(p, 'utf8'));
      if (!res.error && res.config && typeof res.config === 'object') {
        parsed = res.config;
      }
    }
    if (!parsed) {
      parsed = parseJsonc(fs.readFileSync(absConfig, 'utf8'), tsInstance, absConfig);
    }
  } catch {
    return { baseUrlDir: null, pathEntries: [], hasExplicitPaths: false, references: [] };
  }

  const configDir = path.dirname(absConfig);
  let mergedBaseUrlDir = null;
  const mergedPathsMap = new Map(); // pattern -> { targets, resolveBaseDir }

  // Follow relative `extends` (string or string[])
  const extendsList = Array.isArray(parsed?.extends)
    ? parsed.extends
    : (typeof parsed?.extends === 'string' ? [parsed.extends] : []);
  for (const extSpec of extendsList) {
    if (typeof extSpec !== 'string' || !extSpec.startsWith('.')) continue;
    const candidate = path.resolve(configDir, extSpec);
    const parentFile = fs.existsSync(candidate) && fs.statSync(candidate).isFile()
      ? candidate
      : (fs.existsSync(candidate + '.json') ? candidate + '.json' : null);
    if (!parentFile) continue;
    const parentRes = readTsconfigMerged(parentFile, tsInstance, visited);
    if (parentRes.baseUrlDir) mergedBaseUrlDir = parentRes.baseUrlDir;
    for (const entry of parentRes.pathEntries) {
      mergedPathsMap.set(entry.pattern, entry);
    }
  }

  const co = parsed?.compilerOptions || {};
  if (typeof co.baseUrl === 'string' && co.baseUrl.trim()) {
    mergedBaseUrlDir = path.resolve(configDir, co.baseUrl);
  }

  const pathsBaseDir = typeof co.baseUrl === 'string' && co.baseUrl.trim()
    ? path.resolve(configDir, co.baseUrl)
    : (mergedBaseUrlDir || configDir);

  if (co.paths && typeof co.paths === 'object') {
    for (const [pattern, targets] of Object.entries(co.paths)) {
      if (!Array.isArray(targets) || targets.length === 0) continue;
      mergedPathsMap.set(pattern, {
        pattern,
        targets: targets.map(String),
        resolveBaseDir: pathsBaseDir
      });
    }
  }

  const references = Array.isArray(parsed?.references)
    ? parsed.references.map(r => r?.path).filter(p => typeof p === 'string')
    : [];

  return {
    baseUrlDir: mergedBaseUrlDir,
    pathEntries: [...mergedPathsMap.values()],
    hasExplicitPaths: mergedPathsMap.size > 0,
    references
  };
}

function makeAliasRule(pattern, targets, resolveBaseDir) {
  const starIdx = pattern.indexOf('*');
  if (starIdx === -1) {
    return {
      exact: true,
      pattern,
      prefix: pattern,
      suffix: '',
      targets: targets.map(t => ({ raw: t, resolveBaseDir }))
    };
  }
  const prefix = pattern.slice(0, starIdx);
  const suffix = pattern.slice(starIdx + 1);
  return {
    exact: false,
    pattern,
    prefix,
    suffix,
    targets: targets.map(t => ({ raw: t, resolveBaseDir }))
  };
}

function extractPkgImportTargets(val) {
  const out = [];
  if (typeof val === 'string') {
    out.push(val);
  } else if (Array.isArray(val)) {
    for (const item of val) out.push(...extractPkgImportTargets(item));
  } else if (val && typeof val === 'object') {
    for (const key of ['types', 'import', 'module', 'default', 'require']) {
      if (val[key]) out.push(...extractPkgImportTargets(val[key]));
    }
    for (const [k, v] of Object.entries(val)) {
      if (!['types', 'import', 'module', 'default', 'require'].includes(k)) {
        out.push(...extractPkgImportTargets(v));
      }
    }
  }
  return out.filter(t => typeof t === 'string' && t.startsWith('.'));
}

function parsePackageSubpathImports(scopeDir) {
  const rules = [];
  const pkgPath = path.join(scopeDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return rules;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (pkg?.imports && typeof pkg.imports === 'object') {
      for (const [pattern, targetVal] of Object.entries(pkg.imports)) {
        if (!pattern.startsWith('#')) continue;
        const targets = extractPkgImportTargets(targetVal);
        if (targets.length > 0) {
          rules.push(makeAliasRule(pattern, targets, scopeDir));
        }
      }
    }
  } catch {}
  return rules;
}

function discoverWorkspacePackages(rootDir) {
  const rules = [];
  const pkgDirs = new Set();

  for (const wsDir of WORKSPACE_ROOTS) {
    const fullWs = path.join(rootDir, wsDir);
    if (!fs.existsSync(fullWs)) continue;
    try {
      for (const entry of fs.readdirSync(fullWs, { withFileTypes: true })) {
        if (entry.isDirectory() && !entry.name.startsWith('.')) {
          pkgDirs.add(path.join(fullWs, entry.name));
        }
      }
    } catch {}
  }

  for (const pkgDir of pkgDirs) {
    const pkgPath = path.join(pkgDir, 'package.json');
    if (!fs.existsSync(pkgPath)) continue;
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const pkgName = pkg?.name;
      if (typeof pkgName !== 'string' || !pkgName.trim()) continue;

      const rootTargets = [];
      if (pkg.exports && typeof pkg.exports === 'object' && pkg.exports['.']) {
        rootTargets.push(...extractPkgImportTargets(pkg.exports['.']));
      } else if (typeof pkg.exports === 'string') {
        rootTargets.push(pkg.exports);
      }
      if (typeof pkg.module === 'string') rootTargets.push(pkg.module);
      if (typeof pkg.main === 'string') rootTargets.push(pkg.main);
      rootTargets.push('./src/index', './index');

      rules.push(makeAliasRule(pkgName, [...new Set(rootTargets)], pkgDir));
      rules.push(makeAliasRule(`${pkgName}/*`, ['./src/*', './*'], pkgDir));
    } catch {}
  }

  return rules;
}

export function parseTsconfigScope(scopeDir, tsInstance = null, workspaceRules = []) {
  const rules = [];
  let baseUrlDir = null;
  let hasExplicitPaths = false;

  const tsconfigPath = path.join(scopeDir, 'tsconfig.json');
  if (fs.existsSync(tsconfigPath)) {
    const visited = new Set();
    const res = readTsconfigMerged(tsconfigPath, tsInstance, visited);
    baseUrlDir = res.baseUrlDir;
    hasExplicitPaths = res.hasExplicitPaths;
    for (const entry of res.pathEntries) {
      rules.push(makeAliasRule(entry.pattern, entry.targets, entry.resolveBaseDir));
    }
    // Support solution-style tsconfig.json referencing tsconfig.app.json etc.
    if (!hasExplicitPaths && res.references.length > 0) {
      for (const refPath of res.references) {
        const candidate = path.resolve(scopeDir, refPath);
        const refFile = fs.existsSync(candidate) && fs.statSync(candidate).isFile()
          ? candidate
          : (fs.existsSync(path.join(candidate, 'tsconfig.json')) ? path.join(candidate, 'tsconfig.json') : null);
        if (!refFile) continue;
        const refRes = readTsconfigMerged(refFile, tsInstance, visited);
        if (!baseUrlDir && refRes.baseUrlDir) baseUrlDir = refRes.baseUrlDir;
        for (const entry of refRes.pathEntries) {
          rules.push(makeAliasRule(entry.pattern, entry.targets, entry.resolveBaseDir));
          hasExplicitPaths = true;
        }
      }
    }
  }

  // Add package.json #imports rules
  rules.push(...parsePackageSubpathImports(scopeDir));

  // Add workspace package rules
  rules.push(...workspaceRules);

  // Fallback default aliases ONLY if no explicit tsconfig paths exist
  if (!hasExplicitPaths) {
    if (fs.existsSync(path.join(scopeDir, 'src'))) {
      rules.push(makeAliasRule('@/*', ['./src/*'], scopeDir));
      rules.push(makeAliasRule('~/*', ['./src/*'], scopeDir));
    } else {
      rules.push(makeAliasRule('@/*', ['./*'], scopeDir));
    }
  }

  // Sort: exact matches first, then longest prefix+suffix first
  rules.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    const lenDiff = (b.prefix.length + b.suffix.length) - (a.prefix.length + a.suffix.length);
    if (lenDiff !== 0) return lenDiff;
    return a.pattern.localeCompare(b.pattern);
  });

  return { rules, baseUrlDir };
}

// 3. Collect repository files strictly respecting .gitignore (via git ls-files when available)
export function isIgnoredPath(relPosix) {
  const parts = relPosix.split('/');
  for (let i = 0; i < parts.length - 1; i += 1) {
    const seg = parts[i];
    if (ALWAYS_IGNORE_DIRS.has(seg)) return true;
    if (seg.startsWith('.') && seg !== '.storybook') return true;
    if (ROOT_ONLY_IGNORE_DIRS.has(seg)) {
      if (i === 0) return true;
      if (i === 2 && WORKSPACE_ROOTS.includes(parts[0])) return true;
    }
  }
  return false;
}

function collectFilesWalk(rootDir, dir = rootDir, acc = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const relPosix = path.relative(rootDir, full).split(path.sep).join('/');
    if (entry.isDirectory()) {
      if (isIgnoredPath(relPosix + '/_')) continue;
      collectFilesWalk(rootDir, full, acc);
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      if (entry.isSymbolicLink()) {
        try {
          if (!fs.statSync(full).isFile()) continue;
        } catch {
          continue;
        }
      }
      if (entry.name.endsWith('.d.ts')) continue;
      const ext = path.extname(entry.name);
      if (CODE_EXTS.has(ext) && !TEST_FILE_RE.test(relPosix)) {
        acc.push(full);
      }
    }
  }
  return acc;
}

function hasGitInAncestors(startDir) {
  let cur = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(cur, '.git'))) return true;
    const parent = path.dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
}

export function collectFilesGitAware(rootDir) {
  if (hasGitInAncestors(rootDir)) {
    try {
      const out = execFileSync(
        'git',
        ['-C', rootDir, 'ls-files', '--cached', '--others', '--exclude-standard', '-z'],
        { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }
      );
      const files = [];
      for (const rel of out.split('\0')) {
        if (!rel || rel.endsWith('.d.ts')) continue;
        const relPosix = rel.replace(/\\/g, '/');
        if (isIgnoredPath(relPosix)) continue;
        const ext = path.extname(relPosix);
        if (!CODE_EXTS.has(ext) || TEST_FILE_RE.test(relPosix)) continue;
        const abs = path.join(rootDir, rel);
        try {
          if (fs.statSync(abs).isFile()) {
            files.push(abs);
          }
        } catch {
          // Ignore broken symlinks or removed files
        }
      }
      return files;
    } catch {
      // Fallback to directory walk if git fails
    }
  }
  return collectFilesWalk(rootDir);
}

function tryCandidateBase(candidateBase, allFilesSet) {
  const tryPaths = [];

  // Handle ESM TS imports ending in .js / .mjs / .cjs
  if (/\.mjs$/i.test(candidateBase)) {
    const stem = candidateBase.slice(0, -4);
    tryPaths.push(stem + '.mts', stem + '.ts', stem + '.tsx');
  } else if (/\.cjs$/i.test(candidateBase)) {
    const stem = candidateBase.slice(0, -4);
    tryPaths.push(stem + '.cts', stem + '.ts', stem + '.tsx');
  } else if (/\.js$/i.test(candidateBase)) {
    const stem = candidateBase.slice(0, -3);
    tryPaths.push(stem + '.ts', stem + '.tsx', stem + '.mts', stem + '.cts', stem + '.jsx');
  }

  tryPaths.push(
    candidateBase,
    ...['.ts', '.tsx', '.mts', '.cts', '.jsx', '.vue'].map(ext => candidateBase + ext),
    ...['index.ts', 'index.tsx', 'index.mts', 'index.cts', 'index.jsx', 'index.vue'].map(idx => path.join(candidateBase, idx))
  );

  for (const p of tryPaths) {
    if (allFilesSet.has(p)) return p;
  }
  return null;
}

export function createImportResolver(targetRoot, allFilesSet, tsInstance = null) {
  const workspaceRules = discoverWorkspacePackages(targetRoot);
  const aliasScopes = [{ scopeDir: targetRoot, scope: parseTsconfigScope(targetRoot, tsInstance, workspaceRules) }];

  for (const wsDir of WORKSPACE_ROOTS) {
    const fullWs = path.join(targetRoot, wsDir);
    if (fs.existsSync(fullWs)) {
      try {
        for (const entry of fs.readdirSync(fullWs, { withFileTypes: true })) {
          if (entry.isDirectory() && !entry.name.startsWith('.')) {
            const subDir = path.join(fullWs, entry.name);
            aliasScopes.push({ scopeDir: subDir, scope: parseTsconfigScope(subDir, tsInstance, workspaceRules) });
          }
        }
      } catch {}
    }
  }
  aliasScopes.sort((a, b) => b.scopeDir.length - a.scopeDir.length);

  function getScopeForFile(absFile) {
    for (const s of aliasScopes) {
      if (absFile === s.scopeDir || absFile.startsWith(s.scopeDir + path.sep)) return s.scope;
    }
    return aliasScopes[aliasScopes.length - 1].scope;
  }

  return function resolveImport(fromFile, spec) {
    if (!spec || typeof spec !== 'string') return null;

    // 1. Relative imports
    if (spec.startsWith('.')) {
      const candidateBase = path.resolve(path.dirname(fromFile), spec);
      return tryCandidateBase(candidateBase, allFilesSet);
    }

    const { rules, baseUrlDir } = getScopeForFile(fromFile);

    // 2. Alias rules (exact first, then longest prefix+suffix first, multiple targets supported)
    for (const rule of rules) {
      if (rule.exact) {
        if (spec !== rule.pattern) continue;
        for (const target of rule.targets) {
          const candidateBase = path.resolve(target.resolveBaseDir, target.raw);
          const hit = tryCandidateBase(candidateBase, allFilesSet);
          if (hit) return hit;
        }
      } else {
        if (
          spec.startsWith(rule.prefix) &&
          spec.endsWith(rule.suffix) &&
          spec.length >= rule.prefix.length + rule.suffix.length
        ) {
          const captured = spec.slice(rule.prefix.length, spec.length - rule.suffix.length);
          for (const target of rule.targets) {
            const mapped = target.raw.includes('*')
              ? target.raw.replace('*', captured)
              : path.join(target.raw, captured);
            const candidateBase = path.resolve(target.resolveBaseDir, mapped);
            const hit = tryCandidateBase(candidateBase, allFilesSet);
            if (hit) return hit;
          }
        }
      }
    }

    // 3. baseUrl bare imports
    if (baseUrlDir) {
      const candidateBase = path.resolve(baseUrlDir, spec);
      const hit = tryCandidateBase(candidateBase, allFilesSet);
      if (hit) return hit;
    }

    return null;
  };
}

function extractVueScriptInfo(content) {
  const matches = [...content.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  const isTsx = matches.some(m => /lang\s*=\s*["']?[tj]sx["']?/i.test(m[1] || ''));
  return {
    code: matches.map(m => m[2]).join('\n'),
    isTsx
  };
}

function compactText(str, maxLen = 90) {
  const clean = str.replace(/\s+/g, ' ').trim();
  return clean.length > maxLen ? clean.slice(0, maxLen - 1) + '…' : clean;
}

function deriveDefaultComponentName(absPath) {
  const ext = path.extname(absPath);
  let base = path.basename(absPath, ext);
  if (base.toLowerCase() === 'index') {
    base = path.basename(path.dirname(absPath)) || 'DefaultComponent';
  }
  const cleaned = base.replace(/[^A-Za-z0-9_$]+(.)/g, (_, c) => c.toUpperCase()).replace(/[^A-Za-z0-9_$]/g, '');
  if (!cleaned) return 'DefaultComponent';
  return cleaned[0].toUpperCase() + cleaned.slice(1);
}

// String-aware comment stripper for JS/TS fallback parser (preserves line structure)
export function stripJsComments(code) {
  let out = '';
  let i = 0;
  const len = code.length;
  let quote = null; // "'", '"', or '`'
  let escaped = false;

  while (i < len) {
    const ch = code[i];
    const next = code[i + 1];

    if (quote) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && code[i] !== '\n' && code[i] !== '\r') i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(code[i] === '*' && code[i + 1] === '/')) {
        if (code[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }
  return out;
}

// 4A. Parse single file with TS AST (preferred)
export function analyzeFileWithTS(absPath, rawContent, ts) {
  const ext = path.extname(absPath);
  const vueInfo = ext === '.vue' ? extractVueScriptInfo(rawContent) : null;
  const content = vueInfo ? vueInfo.code : rawContent;
  const scriptKind = (ext === '.tsx' || ext === '.jsx' || vueInfo?.isTsx)
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(absPath, content, ts.ScriptTarget.Latest, false, scriptKind);

  const allImports = new Set();
  const runtimeImports = new Set();
  const typeOnlyImports = new Set();
  const importBindings = []; // { spec, isTypeOnly, names: string[] | '*' }
  const reExports = []; // { spec, isTypeOnly, isStar, namespaceAs, named: [{ exported, local }] }
  const rawTypeDefs = new Map(); // TypeName -> { ownProps, refNames, cvaRefs, rawTypeText }
  const cvaVariants = new Map(); // varName -> [{ name, optional, type }]
  const components = [];
  const hooks = [];
  const exportsList = [];
  const exportedSymbols = new Set();

  function hasModifier(node, kind) {
    return Boolean(node.modifiers?.some(m => m.kind === kind));
  }
  function hasExportModifier(node) {
    return hasModifier(node, ts.SyntaxKind.ExportKeyword);
  }
  function hasDefaultModifier(node) {
    return hasModifier(node, ts.SyntaxKind.DefaultKeyword);
  }

  function recordImportSpec(spec, isTypeOnly) {
    if (!spec) return;
    allImports.add(spec);
    if (isTypeOnly) {
      if (!runtimeImports.has(spec)) typeOnlyImports.add(spec);
    } else {
      runtimeImports.add(spec);
      typeOnlyImports.delete(spec);
    }
  }

  function extractVariantPropsRef(typeNode) {
    // Matches VariantProps<typeof buttonVariants>
    if (ts.isTypeReferenceNode(typeNode) && typeNode.typeName.getText(sf) === 'VariantProps') {
      const arg = typeNode.typeArguments?.[0];
      if (arg && ts.isTypeQueryNode(arg)) {
        return arg.exprName.getText(sf);
      }
    }
    return null;
  }

  function extractRawTypeInfo(typeNode) {
    const ownProps = [];
    const refNames = [];
    const cvaRefs = [];
    if (!typeNode) return { ownProps, refNames, cvaRefs };

    if (ts.isTypeLiteralNode(typeNode)) {
      for (const member of typeNode.members) {
        if (ts.isPropertySignature(member) && member.name) {
          const propName = member.name.getText(sf).replace(/^['"]|['"]$/g, '');
          const optional = Boolean(member.questionToken);
          const propType = member.type ? compactText(member.type.getText(sf), 80) : 'unknown';
          ownProps.push({ name: propName, optional, type: propType });
        }
      }
    } else if (ts.isIntersectionTypeNode(typeNode)) {
      for (const sub of typeNode.types) {
        const vpRef = extractVariantPropsRef(sub);
        if (vpRef) {
          cvaRefs.push(vpRef);
        } else if (ts.isTypeLiteralNode(sub) || ts.isIntersectionTypeNode(sub) || ts.isParenthesizedTypeNode(sub)) {
          const inner = extractRawTypeInfo(ts.isParenthesizedTypeNode(sub) ? sub.type : sub);
          ownProps.push(...inner.ownProps);
          refNames.push(...inner.refNames);
          cvaRefs.push(...inner.cvaRefs);
        } else if (ts.isTypeReferenceNode(sub)) {
          refNames.push(sub.typeName.getText(sf));
        }
      }
    } else if (ts.isParenthesizedTypeNode(typeNode)) {
      return extractRawTypeInfo(typeNode.type);
    } else if (ts.isTypeReferenceNode(typeNode)) {
      const vpRef = extractVariantPropsRef(typeNode);
      if (vpRef) cvaRefs.push(vpRef);
      else refNames.push(typeNode.typeName.getText(sf));
    }

    return { ownProps, refNames, cvaRefs };
  }

  function resolveTypeProps(typeName, visited = new Set()) {
    if (visited.has(typeName) || !rawTypeDefs.has(typeName)) {
      return { props: [], cvaRefs: [] };
    }
    visited.add(typeName);
    const def = rawTypeDefs.get(typeName);
    const props = [];
    const seenProp = new Set();
    const cvaRefs = new Set(def.cvaRefs);

    function addProp(p) {
      if (!seenProp.has(p.name)) {
        seenProp.add(p.name);
        props.push(p);
      }
    }

    for (const p of def.ownProps) addProp(p);
    for (const ref of def.refNames) {
      const sub = resolveTypeProps(ref, visited);
      for (const p of sub.props) addProp(p);
      for (const c of sub.cvaRefs) cvaRefs.add(c);
    }
    return { props, cvaRefs: [...cvaRefs] };
  }

  function containsJsxOrCreateElement(node) {
    let found = false;
    function visit(n) {
      if (found) return;
      if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) {
        found = true;
        return;
      }
      if (ts.isCallExpression(n)) {
        const callee = n.expression.getText(sf);
        if (/^(?:React\.)?(?:createElement|cloneElement)$/.test(callee)) {
          found = true;
          return;
        }
      }
      ts.forEachChild(n, visit);
    }
    visit(node);
    return found;
  }

  function hasReactReturnType(fnNode) {
    if (!fnNode?.type) return false;
    return REACT_RETURN_TYPE_RE.test(fnNode.type.getText(sf));
  }

  function collectIdentifiersInNode(node) {
    const ids = new Set();
    if (!node) return ids;
    function visit(n) {
      if (ts.isIdentifier(n)) {
        ids.add(n.text);
      }
      ts.forEachChild(n, visit);
    }
    visit(node);
    return ids;
  }

  // Scan entire AST for dynamic import('...') and require('...')
  function scanDynamicImports(node) {
    if (ts.isCallExpression(node) && node.arguments.length >= 1 && ts.isStringLiteral(node.arguments[0])) {
      const isDynImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      if (isDynImport || isRequire) {
        const spec = node.arguments[0].text;
        recordImportSpec(spec, false);
        importBindings.push({ spec, isTypeOnly: false, names: '*' });
      }
    }
    ts.forEachChild(node, scanDynamicImports);
  }

  // Pass 1: imports, re-exports, interfaces, type aliases, cva/tv variant definitions
  sf.forEachChild(node => {
    if (ts.isImportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      const ic = node.importClause;
      if (!ic) {
        // Side-effect import
        recordImportSpec(spec, false);
        importBindings.push({ spec, isTypeOnly: false, names: [] });
        return;
      }
      let isTypeOnly = Boolean(ic.isTypeOnly);
      const runtimeNames = [];
      const allNames = [];
      let isNamespace = false;

      if (ic.name) {
        allNames.push('default');
        if (!ic.isTypeOnly) runtimeNames.push('default');
      }
      if (ic.namedBindings) {
        if (ts.isNamespaceImport(ic.namedBindings)) {
          isNamespace = true;
        } else if (ts.isNamedImports(ic.namedBindings)) {
          const els = ic.namedBindings.elements;
          for (const el of els) {
            const importedName = (el.propertyName || el.name).text;
            allNames.push(importedName);
            if (!ic.isTypeOnly && !el.isTypeOnly) runtimeNames.push(importedName);
          }
          if (!ic.name && els.length > 0 && els.every(el => el.isTypeOnly)) {
            isTypeOnly = true;
          }
        }
      }

      recordImportSpec(spec, isTypeOnly);
      importBindings.push({
        spec,
        isTypeOnly,
        names: isNamespace ? '*' : (isTypeOnly ? allNames : runtimeNames)
      });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      let isTypeOnly = Boolean(node.isTypeOnly);
      if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        const els = node.exportClause.elements;
        if (els.length > 0 && els.every(el => el.isTypeOnly)) isTypeOnly = true;
        const named = els
          .filter(el => isTypeOnly || !el.isTypeOnly)
          .map(el => ({
            exported: el.name.text,
            local: (el.propertyName || el.name).text
          }));
        for (const n of named) exportedSymbols.add(n.exported);
        recordImportSpec(spec, isTypeOnly);
        reExports.push({ spec, isTypeOnly, isStar: false, namespaceAs: null, named });
      } else if (node.exportClause && ts.isNamespaceExport(node.exportClause)) {
        const nsName = node.exportClause.name.text;
        exportedSymbols.add(nsName);
        recordImportSpec(spec, isTypeOnly);
        reExports.push({ spec, isTypeOnly, isStar: false, namespaceAs: nsName, named: [] });
      } else {
        // export * from './X'
        recordImportSpec(spec, isTypeOnly);
        reExports.push({ spec, isTypeOnly, isStar: true, namespaceAs: null, named: [] });
      }
    } else if (ts.isInterfaceDeclaration(node)) {
      const name = node.name.text;
      if (hasExportModifier(node)) exportedSymbols.add(name);
      const ownProps = [];
      for (const member of node.members) {
        if (ts.isPropertySignature(member) && member.name) {
          const propName = member.name.getText(sf).replace(/^['"]|['"]$/g, '');
          const optional = Boolean(member.questionToken);
          const propType = member.type ? compactText(member.type.getText(sf), 80) : 'unknown';
          ownProps.push({ name: propName, optional, type: propType });
        }
      }
      const refNames = [];
      const cvaRefs = [];
      for (const clause of node.heritageClauses || []) {
        if (clause.token === ts.SyntaxKind.ExtendsKeyword) {
          for (const exprType of clause.types) {
            const baseName = exprType.expression.getText(sf);
            if (baseName === 'VariantProps' && exprType.typeArguments?.[0] && ts.isTypeQueryNode(exprType.typeArguments[0])) {
              cvaRefs.push(exprType.typeArguments[0].exprName.getText(sf));
            } else {
              refNames.push(baseName);
            }
          }
        }
      }
      rawTypeDefs.set(name, { ownProps, refNames, cvaRefs, rawTypeText: null });
    } else if (ts.isTypeAliasDeclaration(node)) {
      const name = node.name.text;
      if (hasExportModifier(node)) exportedSymbols.add(name);
      const info = extractRawTypeInfo(node.type);
      rawTypeDefs.set(name, {
        ownProps: info.ownProps,
        refNames: info.refNames,
        cvaRefs: info.cvaRefs,
        rawTypeText: compactText(node.type.getText(sf), 80)
      });
    } else if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (decl.initializer && ts.isCallExpression(decl.initializer)) {
          const callee = decl.initializer.expression.getText(sf);
          if ((callee === 'cva' || callee === 'tv') && decl.initializer.arguments.length > 0) {
            for (const arg of decl.initializer.arguments) {
              if (ts.isObjectLiteralExpression(arg)) {
                for (const prop of arg.properties) {
                  if (ts.isPropertyAssignment(prop) && prop.name.getText(sf) === 'variants' && ts.isObjectLiteralExpression(prop.initializer)) {
                    const vList = [];
                    for (const vProp of prop.initializer.properties) {
                      if (ts.isPropertyAssignment(vProp) && ts.isObjectLiteralExpression(vProp.initializer)) {
                        const keys = vProp.initializer.properties
                          .map(k => k.name ? k.name.getText(sf).replace(/['"]/g, '') : '')
                          .filter(Boolean);
                        vList.push({
                          name: vProp.name.getText(sf).replace(/^['"]|['"]$/g, ''),
                          optional: true,
                          type: keys.map(k => `'${k}'`).join(' | ')
                        });
                      }
                    }
                    if (vList.length > 0 && ts.isIdentifier(decl.name)) {
                      cvaVariants.set(decl.name.text, vList);
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  });

  scanDynamicImports(sf);

  function resolvePropsFromTypeNode(typeNode) {
    if (!typeNode) return { props: [], cvaRefs: [] };
    const info = extractRawTypeInfo(typeNode);
    const props = [];
    const seen = new Set();
    const cvaRefs = new Set(info.cvaRefs);

    function addProp(p) {
      if (!seen.has(p.name)) {
        seen.add(p.name);
        props.push(p);
      }
    }
    for (const p of info.ownProps) addProp(p);
    for (const ref of info.refNames) {
      const sub = resolveTypeProps(ref);
      for (const p of sub.props) addProp(p);
      for (const c of sub.cvaRefs) cvaRefs.add(c);
    }
    return { props, cvaRefs: [...cvaRefs] };
  }

  function resolvePropsForComponent(compName, paramNode, explicitPropsTypeNode = null, compNode = null) {
    const collected = [];
    const seenNames = new Set();
    const matchedCvaVars = new Set();

    function addProp(p) {
      if (!seenNames.has(p.name)) {
        seenNames.add(p.name);
        collected.push(p);
      }
    }

    if (explicitPropsTypeNode) {
      const res = resolvePropsFromTypeNode(explicitPropsTypeNode);
      for (const p of res.props) addProp(p);
      for (const c of res.cvaRefs) matchedCvaVars.add(c);
    }

    if (collected.length === 0 && paramNode?.type) {
      const res = resolvePropsFromTypeNode(paramNode.type);
      for (const p of res.props) addProp(p);
      for (const c of res.cvaRefs) matchedCvaVars.add(c);
    }

    if (collected.length === 0) {
      for (const candidate of [`${compName}Props`, 'Props', `I${compName}Props`]) {
        if (rawTypeDefs.has(candidate)) {
          const res = resolveTypeProps(candidate);
          for (const p of res.props) addProp(p);
          for (const c of res.cvaRefs) matchedCvaVars.add(c);
          break;
        }
      }
    }

    // Scope cva/tv variants accurately: only attach variants referenced by this component's AST,
    // its VariantProps<typeof ...> type, or matching component name prefix (e.g. buttonVariants -> Button)
    if (cvaVariants.size > 0) {
      const usedIds = compNode ? collectIdentifiersInNode(compNode) : new Set();
      const lowerComp = compName.toLowerCase();
      for (const [varName, vProps] of cvaVariants) {
        const lowerVar = varName.toLowerCase();
        const nameMatches = lowerComp.length >= 2 && (
          lowerVar === `${lowerComp}variants` ||
          lowerVar === `${lowerComp}styles` ||
          lowerVar === `${lowerComp}cva` ||
          lowerVar === `${lowerComp}tv`
        );
        if (matchedCvaVars.has(varName) || usedIds.has(varName) || nameMatches) {
          for (const vp of vProps) addProp(vp);
        }
      }
    }

    return collected;
  }

  // Vue SFC handling (<script setup> defineProps<{...}>() / defineProps({...}))
  if (ext === '.vue') {
    const compName = deriveDefaultComponentName(absPath);
    const props = [];
    const seen = new Set();
    let foundDefineProps = false;

    function addVueProp(p) {
      if (!seen.has(p.name)) {
        seen.add(p.name);
        props.push(p);
      }
    }

    function findDefineProps(node) {
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(sf);
        if (callee === 'defineProps') {
          foundDefineProps = true;
          if (node.typeArguments?.length > 0) {
            const res = resolvePropsFromTypeNode(node.typeArguments[0]);
            for (const p of res.props) addVueProp(p);
            for (const c of res.cvaRefs) {
              for (const vp of cvaVariants.get(c) || []) addVueProp(vp);
            }
          } else if (node.arguments.length > 0) {
            const arg = node.arguments[0];
            if (ts.isObjectLiteralExpression(arg)) {
              for (const p of arg.properties) {
                if (ts.isPropertyAssignment(p) && p.name) {
                  const pName = p.name.getText(sf).replace(/^['"]|['"]$/g, '');
                  const pType = compactText(p.initializer.getText(sf), 60);
                  addVueProp({ name: pName, optional: true, type: pType });
                }
              }
            } else if (ts.isArrayLiteralExpression(arg)) {
              for (const el of arg.elements) {
                if (ts.isStringLiteral(el)) {
                  addVueProp({ name: el.text, optional: true, type: 'unknown' });
                }
              }
            }
          }
        }
      }
      ts.forEachChild(node, findDefineProps);
    }

    findDefineProps(sf);

    if (!foundDefineProps) {
      for (const candidate of [`${compName}Props`, 'Props', `I${compName}Props`]) {
        if (rawTypeDefs.has(candidate)) {
          const res = resolveTypeProps(candidate);
          for (const p of res.props) addVueProp(p);
          break;
        }
      }
    }
    // Attach any cva/tv variants used in Vue SFC
    for (const [, vProps] of cvaVariants) {
      for (const vp of vProps) addVueProp(vp);
    }

    components.push({ name: compName, props });
    exportedSymbols.add('default');
    exportedSymbols.add(compName);
  }

  function inspectComponentCall(callNode) {
    // Unwrap nested memo(forwardRef<Ref, Props>(...))
    let cur = callNode;
    let isWrapper = false;
    let fnArg = null;
    let explicitPropsType = null;

    for (let depth = 0; depth < 4 && ts.isCallExpression(cur); depth += 1) {
      const callee = cur.expression.getText(sf);
      if (!COMP_WRAPPER_RE.test(callee)) break;
      isWrapper = true;

      if (/forwardRef/.test(callee) && cur.typeArguments?.length >= 2 && !explicitPropsType) {
        explicitPropsType = cur.typeArguments[1];
      } else if (/memo|observer|styled/.test(callee) && cur.typeArguments?.length >= 1 && !explicitPropsType) {
        explicitPropsType = cur.typeArguments[0];
      }

      const innerFn = cur.arguments.find(a => ts.isArrowFunction(a) || ts.isFunctionExpression(a));
      if (innerFn) {
        fnArg = innerFn;
        break;
      }
      const innerCall = cur.arguments.find(a => ts.isCallExpression(a));
      if (innerCall) {
        cur = innerCall;
        continue;
      }
      break;
    }

    return { isWrapper, fnArg, explicitPropsType };
  }

  // Pass 2: exported functions, hooks, components, classes, enums, utilities
  const localComponentCandidates = new Map();

  sf.forEachChild(node => {
    if (ts.isFunctionDeclaration(node)) {
      const isExp = hasExportModifier(node);
      const isDef = hasDefaultModifier(node);
      const name = node.name ? node.name.text : (isExp && isDef ? deriveDefaultComponentName(absPath) : null);
      if (!name) return;

      if (isExp) {
        exportedSymbols.add(isDef ? 'default' : name);
        if (node.name) exportedSymbols.add(name);
      }

      const isComponent = (/^[A-Z]/.test(name) || isDef) && (containsJsxOrCreateElement(node) || hasReactReturnType(node));
      if (isComponent) {
        const comp = { name, props: resolvePropsForComponent(name, node.parameters[0], null, node) };
        if (isExp) components.push(comp);
        else localComponentCandidates.set(name, comp);
      } else if (isExp && /^use[A-Z0-9]/.test(name)) {
        hooks.push(name);
      } else if (isExp) {
        exportsList.push(name);
      }
    } else if (ts.isClassDeclaration(node)) {
      const isExp = hasExportModifier(node);
      const isDef = hasDefaultModifier(node);
      const name = node.name ? node.name.text : (isExp && isDef ? deriveDefaultComponentName(absPath) : null);
      if (!name) return;

      if (isExp) {
        exportedSymbols.add(isDef ? 'default' : name);
        if (node.name) exportedSymbols.add(name);
      }

      let isReactClassComp = false;
      let propsTypeArg = null;
      for (const clause of node.heritageClauses || []) {
        if (clause.token === ts.SyntaxKind.ExtendsKeyword) {
          for (const exprType of clause.types) {
            const baseText = exprType.expression.getText(sf);
            if (/^(?:React\.)?(?:Component|PureComponent)$/.test(baseText)) {
              isReactClassComp = true;
              if (exprType.typeArguments?.[0]) propsTypeArg = exprType.typeArguments[0];
            }
          }
        }
      }
      if (!isReactClassComp && /^[A-Z]/.test(name) && containsJsxOrCreateElement(node)) {
        isReactClassComp = true;
      }

      if (isReactClassComp) {
        const comp = { name, props: resolvePropsForComponent(name, null, propsTypeArg, node) };
        if (isExp) components.push(comp);
        else localComponentCandidates.set(name, comp);
      } else if (isExp) {
        exportsList.push(name);
      }
    } else if (ts.isEnumDeclaration(node)) {
      if (hasExportModifier(node)) {
        const name = node.name.text;
        exportedSymbols.add(name);
        exportsList.push(name);
      }
    } else if (ts.isVariableStatement(node)) {
      const isExp = hasExportModifier(node);
      for (const decl of node.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        const name = decl.name.text;
        if (isExp) exportedSymbols.add(name);
        const init = decl.initializer;

        let isCompShape = false;
        let paramNode = null;
        let explicitPropsType = null;

        // Check explicit React.FC<Props> / ComponentType<Props> annotation on decl.type
        if (decl.type && ts.isTypeReferenceNode(decl.type)) {
          const typeName = decl.type.typeName.getText(sf);
          if (REACT_FC_TYPE_RE.test(typeName)) {
            isCompShape = true;
            if (decl.type.typeArguments?.[0]) {
              explicitPropsType = decl.type.typeArguments[0];
            }
          }
        }

        if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
          paramNode = init.parameters[0];
          if (/^[A-Z]/.test(name) && (containsJsxOrCreateElement(init) || hasReactReturnType(init))) {
            isCompShape = true;
          }
        } else if (init && ts.isCallExpression(init)) {
          const { isWrapper, fnArg, explicitPropsType: callPropsType } = inspectComponentCall(init);
          if (isWrapper) {
            isCompShape = true;
            if (fnArg) paramNode = fnArg.parameters[0];
            if (!explicitPropsType && callPropsType) explicitPropsType = callPropsType;
          }
        }

        if (isCompShape && /^[A-Z]/.test(name)) {
          const comp = {
            name,
            props: resolvePropsForComponent(name, paramNode, explicitPropsType, decl)
          };
          if (isExp) components.push(comp);
          else localComponentCandidates.set(name, comp);
          continue;
        }

        if (isExp && /^use[A-Z0-9]/.test(name)) {
          hooks.push(name);
        } else if (isExp) {
          exportsList.push(name);
        }
      }
    } else if (ts.isExportAssignment(node) && !node.isExportEquals && node.expression) {
      exportedSymbols.add('default');
      const expr = node.expression;
      if (ts.isIdentifier(expr)) {
        const defName = expr.text;
        if (localComponentCandidates.has(defName) && !components.some(c => c.name === defName)) {
          components.push(localComponentCandidates.get(defName));
        }
      } else if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) {
        if (containsJsxOrCreateElement(expr) || hasReactReturnType(expr)) {
          const compName = deriveDefaultComponentName(absPath);
          if (!components.some(c => c.name === compName)) {
            components.push({
              name: compName,
              props: resolvePropsForComponent(compName, expr.parameters[0], null, expr)
            });
          }
        }
      } else if (ts.isCallExpression(expr)) {
        // e.g. export default memo(MyComponent) or export default forwardRef(...)
        const firstArg = expr.arguments[0];
        if (firstArg && ts.isIdentifier(firstArg) && localComponentCandidates.has(firstArg.text)) {
          const candidate = localComponentCandidates.get(firstArg.text);
          if (!components.some(c => c.name === candidate.name)) {
            components.push(candidate);
          }
        } else {
          const { isWrapper, fnArg, explicitPropsType } = inspectComponentCall(expr);
          if (isWrapper) {
            const compName = deriveDefaultComponentName(absPath);
            if (!components.some(c => c.name === compName)) {
              components.push({
                name: compName,
                props: resolvePropsForComponent(compName, fnArg?.parameters[0], explicitPropsType, expr)
              });
            }
          }
        }
      }
    } else if (ts.isExportDeclaration(node) && !node.moduleSpecifier && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const el of node.exportClause.elements) {
        const orig = (el.propertyName || el.name).text;
        const exportedName = el.name.text;
        exportedSymbols.add(exportedName);
        if (localComponentCandidates.has(orig) && !components.some(c => c.name === orig)) {
          components.push(localComponentCandidates.get(orig));
        } else if (/^use[A-Z0-9]/.test(exportedName)) {
          hooks.push(exportedName);
        } else {
          exportsList.push(exportedName);
        }
      }
    }
  });

  return {
    imports: [...allImports],
    runtimeImports: [...runtimeImports],
    typeOnlyImports: [...typeOnlyImports],
    importBindings,
    reExports,
    exportedSymbols: [...exportedSymbols],
    components,
    hooks,
    exports: exportsList
  };
}

// 4B. Lightweight Fallback Parser (when `typescript` is unavailable)
function extractBalancedBlock(text, openIdx, openChar = '{', closeChar = '}') {
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let i = openIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === openChar) depth += 1;
    else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) return { content: text.slice(openIdx + 1, i), endIdx: i };
    }
  }
  return null;
}

function parsePropsBlockFallback(blockText) {
  const props = [];
  for (const part of blockText.split(/[;\n]/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const m = trimmed.match(/^(['"]?[A-Za-z0-9_$]+['"]?)(\?)?\s*:\s*(.+)$/);
    if (m) {
      const propName = m[1].replace(/^['"]|['"]$/g, '');
      const cleanType = compactText(m[3].replace(/,\s*$/, ''), 80);
      props.push({ name: propName, optional: Boolean(m[2]), type: cleanType });
    }
  }
  return props;
}

function parseNamedListFallback(inner) {
  const items = [];
  for (const rawPart of inner.split(',')) {
    const part = rawPart.trim();
    if (!part) continue;
    const isType = /^type\s+/.test(part);
    const cleaned = part.replace(/^type\s+/, '').trim();
    const asMatch = cleaned.match(/^([A-Za-z0-9_$]+)\s+as\s+([A-Za-z0-9_$]+)$/);
    if (asMatch) {
      items.push({ local: asMatch[1], exported: asMatch[2], isType });
    } else if (/^[A-Za-z0-9_$]+$/.test(cleaned)) {
      items.push({ local: cleaned, exported: cleaned, isType });
    }
  }
  return items;
}

function extractArrowBodyFallback(content, bodyStart) {
  if (content[bodyStart] === '{') {
    const bBlock = extractBalancedBlock(content, bodyStart, '{', '}');
    return bBlock ? bBlock.content : '';
  }
  if (content[bodyStart] === '(') {
    const pBlock = extractBalancedBlock(content, bodyStart, '(', ')');
    return pBlock ? pBlock.content : '';
  }
  // Unparenthesized single-expression arrow body: stop at top-level `;` or next top-level declaration
  let depthParen = 0;
  let depthBrace = 0;
  let depthBracket = 0;
  let quote = null;
  let escaped = false;
  for (let i = bodyStart; i < content.length; i += 1) {
    const ch = content[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(') depthParen += 1;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '{') depthBrace += 1;
    else if (ch === '}') depthBrace = Math.max(0, depthBrace - 1);
    else if (ch === '[') depthBracket += 1;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
    else if (depthParen === 0 && depthBrace === 0 && depthBracket === 0) {
      if (ch === ';') return content.slice(bodyStart, i);
      if (ch === '\n' && /^\s*(?:export|import|const|let|var|function|class|interface|type|enum)\b/.test(content.slice(i + 1, i + 40))) {
        return content.slice(bodyStart, i);
      }
    }
  }
  return content.slice(bodyStart, Math.min(content.length, bodyStart + 400));
}

function looksLikeJsxSnippet(snippet) {
  if (!snippet) return false;
  return /<[A-Za-z][A-Za-z0-9._-]*[\s/>]|<>|<\/>|\bReact\.createElement\b|\bcreateElement\s*\(/.test(snippet);
}

export function analyzeFileFallback(absPath, rawContent) {
  const ext = path.extname(absPath);
  const rawCode = ext === '.vue' ? extractVueScriptInfo(rawContent).code : rawContent;
  const content = stripJsComments(rawCode);

  const allImports = new Set();
  const runtimeImports = new Set();
  const typeOnlyImports = new Set();
  const importBindings = [];
  const reExports = [];
  const exportedSymbols = new Set();

  function recordSpec(spec, isTypeOnly) {
    if (!spec) return;
    allImports.add(spec);
    if (isTypeOnly) {
      if (!runtimeImports.has(spec)) typeOnlyImports.add(spec);
    } else {
      runtimeImports.add(spec);
      typeOnlyImports.delete(spec);
    }
  }

  // Side-effect imports: import './foo'
  for (const m of content.matchAll(/(?:^|[;\n])\s*import\s+['"]([^'"]+)['"]/g)) {
    recordSpec(m[1], false);
    importBindings.push({ spec: m[1], isTypeOnly: false, names: [] });
  }

  // Standard imports: import [type] <clause> from '...' (supports multiline { ... } without crossing statements)
  for (const m of content.matchAll(/(?:^|[;\n])\s*import\s+(type\s+)?(\*\s+as\s+[A-Za-z0-9_$]+|[A-Za-z0-9_$]+(?:\s*,\s*(?:\*\s+as\s+[A-Za-z0-9_$]+|\{[^}]*\}))?|\{[^}]*\})\s+from\s+['"]([^'"]+)['"]/g)) {
    const isStmtType = Boolean(m[1]);
    const clause = m[2].trim();
    const spec = m[3];
    let isTypeOnly = isStmtType;
    let names = [];

    if (/^\*\s+as\s+/.test(clause)) {
      names = '*';
    } else {
      const braceMatch = clause.match(/\{([^}]*)\}/);
      const beforeBrace = braceMatch ? clause.slice(0, braceMatch.index).replace(/,\s*$/, '').trim() : clause;
      const hasDefault = Boolean(beforeBrace && /^[A-Za-z0-9_$]+$/.test(beforeBrace));
      if (hasDefault) names.push('default');
      if (braceMatch) {
        const parsed = parseNamedListFallback(braceMatch[1]);
        if (!hasDefault && parsed.length > 0 && parsed.every(p => p.isType)) {
          isTypeOnly = true;
        }
        for (const p of parsed) {
          if (isTypeOnly || !p.isType) names.push(p.local);
        }
      }
    }
    recordSpec(spec, isTypeOnly);
    importBindings.push({ spec, isTypeOnly, names });
  }

  // Re-exports: export [type] { ... } from '...'
  for (const m of content.matchAll(/(?:^|[;\n])\s*export\s+(type\s+)?\{([^}]*)\}\s+from\s+['"]([^'"]+)['"]/g)) {
    const isStmtType = Boolean(m[1]);
    const parsed = parseNamedListFallback(m[2]);
    const spec = m[3];
    const isTypeOnly = isStmtType || (parsed.length > 0 && parsed.every(p => p.isType));
    const named = parsed
      .filter(p => isTypeOnly || !p.isType)
      .map(p => ({ exported: p.exported, local: p.local }));
    for (const n of named) exportedSymbols.add(n.exported);
    recordSpec(spec, isTypeOnly);
    reExports.push({ spec, isTypeOnly, isStar: false, namespaceAs: null, named });
  }

  // Star re-exports: export [type] * [as Ns] from '...'
  for (const m of content.matchAll(/(?:^|[;\n])\s*export\s+(type\s+)?\*(?:\s+as\s+([A-Za-z0-9_$]+))?\s+from\s+['"]([^'"]+)['"]/g)) {
    const isTypeOnly = Boolean(m[1]);
    const nsAs = m[2] || null;
    const spec = m[3];
    if (nsAs) exportedSymbols.add(nsAs);
    recordSpec(spec, isTypeOnly);
    reExports.push({ spec, isTypeOnly, isStar: !nsAs, namespaceAs: nsAs, named: [] });
  }

  // Dynamic import('...') & require('...')
  for (const m of content.matchAll(/\b(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    recordSpec(m[1], false);
    importBindings.push({ spec: m[1], isTypeOnly: false, names: '*' });
  }

  // Extract interface & type blocks (supports single-line, indented, extends)
  const rawTypeDefs = new Map(); // name -> { ownProps, extendsNames }
  for (const m of content.matchAll(/(?:^|[;\n])\s*(?:export\s+)?interface\s+([A-Za-z0-9_$]+)(?:\s*<[^>]*>)?(?:\s+extends\s+([^{]+))?\s*\{/g)) {
    const name = m[1];
    const extendsRaw = m[2] || '';
    const openIdx = m.index + m[0].length - 1;
    const block = extractBalancedBlock(content, openIdx, '{', '}');
    if (block) {
      const extendsNames = extendsRaw
        .split(',')
        .map(s => s.trim().replace(/<.*$/, '').trim())
        .filter(Boolean);
      rawTypeDefs.set(name, { ownProps: parsePropsBlockFallback(block.content), extendsNames });
    }
  }
  for (const m of content.matchAll(/(?:^|[;\n])\s*(?:export\s+)?type\s+([A-Za-z0-9_$]+)(?:\s*<[^>]*>)?\s*=\s*([^{;\n]*)\{/g)) {
    const name = m[1];
    const prefix = m[2] || '';
    const openIdx = m.index + m[0].length - 1;
    const block = extractBalancedBlock(content, openIdx, '{', '}');
    if (block) {
      const extendsNames = prefix
        .split('&')
        .map(s => s.trim().replace(/<.*$/, '').trim())
        .filter(s => /^[A-Za-z0-9_$]+$/.test(s));
      rawTypeDefs.set(name, { ownProps: parsePropsBlockFallback(block.content), extendsNames });
    }
  }

  function resolveTypeFallback(typeName, visited = new Set()) {
    if (visited.has(typeName) || !rawTypeDefs.has(typeName)) return [];
    visited.add(typeName);
    const def = rawTypeDefs.get(typeName);
    const props = [...def.ownProps];
    const seen = new Set(props.map(p => p.name));
    for (const base of def.extendsNames) {
      for (const p of resolveTypeFallback(base, visited)) {
        if (!seen.has(p.name)) {
          seen.add(p.name);
          props.push(p);
        }
      }
    }
    return props;
  }

  function findProps(compName, sigTail = '', explicitTypeName = null) {
    if (explicitTypeName && rawTypeDefs.has(explicitTypeName)) {
      return resolveTypeFallback(explicitTypeName);
    }
    const typeRefMatch = sigTail.match(/:\s*([A-Za-z0-9_$]+)/);
    if (typeRefMatch && rawTypeDefs.has(typeRefMatch[1])) {
      return resolveTypeFallback(typeRefMatch[1]);
    }
    const inlineMatch = sigTail.match(/:\s*\{([^}]+)\}/);
    if (inlineMatch) return parsePropsBlockFallback(inlineMatch[1]);
    for (const candidate of [`${compName}Props`, 'Props', `I${compName}Props`]) {
      if (rawTypeDefs.has(candidate)) return resolveTypeFallback(candidate);
    }
    return [];
  }

  const components = [];
  const hooks = [];
  const exportsList = [];

  if (ext === '.vue') {
    const compName = deriveDefaultComponentName(absPath);
    let props = [];
    const dpTypeMatch = content.match(/\bdefineProps\s*<\s*\{/);
    if (dpTypeMatch) {
      const openIdx = dpTypeMatch.index + dpTypeMatch[0].length - 1;
      const block = extractBalancedBlock(content, openIdx, '{', '}');
      if (block) props = parsePropsBlockFallback(block.content);
    } else {
      const dpRefMatch = content.match(/\bdefineProps\s*<\s*([A-Za-z0-9_$]+)\s*>/);
      if (dpRefMatch && rawTypeDefs.has(dpRefMatch[1])) {
        props = resolveTypeFallback(dpRefMatch[1]);
      } else {
        props = findProps(compName);
      }
    }
    components.push({ name: compName, props });
    exportedSymbols.add('default');
    exportedSymbols.add(compName);
  }

  // Exported functions (including anonymous export default function(...))
  for (const m of content.matchAll(/(?:^|[;\n])\s*export\s+(default\s+)?(?:async\s+)?function\s*([A-Za-z0-9_$]+)?\s*\(/g)) {
    const isDef = Boolean(m[1]);
    const name = m[2] || (isDef ? deriveDefaultComponentName(absPath) : null);
    if (!name) continue;
    exportedSymbols.add(isDef ? 'default' : name);
    if (m[2]) exportedSymbols.add(m[2]);

    const parenIdx = m.index + m[0].length - 1;
    const paramsBlock = extractBalancedBlock(content, parenIdx, '(', ')');
    const sig = paramsBlock ? paramsBlock.content : '';
    const afterParams = paramsBlock ? content.slice(paramsBlock.endIdx + 1) : '';
    const bodyStartRel = afterParams.indexOf('{');
    let bodyText = '';
    if (bodyStartRel !== -1 && bodyStartRel < 160) {
      const bodyBlock = extractBalancedBlock(afterParams, bodyStartRel, '{', '}');
      bodyText = bodyBlock ? bodyBlock.content : '';
    }

    if ((/^[A-Z]/.test(name) || isDef) && looksLikeJsxSnippet(bodyText)) {
      components.push({ name, props: findProps(name, sig) });
    } else if (/^use[A-Z0-9]/.test(name)) {
      hooks.push(name);
    } else {
      exportsList.push(name);
    }
  }

  // Exported const declarations (handles : React.FC<Props>, HOCs, arrows, constants)
  for (const m of content.matchAll(/(?:^|[;\n])\s*export\s+const\s+([A-Za-z0-9_$]+)\s*(?::\s*([^=]+?))?\s*=\s*/g)) {
    const name = m[1];
    const typeAnn = (m[2] || '').trim();
    exportedSymbols.add(name);

    const rhsStart = m.index + m[0].length;
    const rhsSlice = content.slice(rhsStart, rhsStart + 800);

    const fcMatch = typeAnn.match(/^(?:React\.)?(?:FC|FunctionComponent|VFC|ComponentType)(?:\s*<\s*([\s\S]+?)\s*>)?$/);
    const wrapperMatch = rhsSlice.match(/^(?:React\.)?(?:forwardRef|memo|observer|styled|defineComponent)\b/);

    let isComp = Boolean(fcMatch || wrapperMatch);
    let sig = '';
    let explicitTypeName = null;
    let inlineFcProps = null;

    if (fcMatch?.[1]) {
      const arg = fcMatch[1].trim();
      if (arg.startsWith('{') && arg.endsWith('}')) {
        inlineFcProps = parsePropsBlockFallback(arg.slice(1, -1));
      } else if (/^[A-Za-z0-9_$]+$/.test(arg)) {
        explicitTypeName = arg;
      }
    }

    if (wrapperMatch) {
      const genericMatch = rhsSlice.match(/forwardRef\s*<\s*[^,>]+,\s*([A-Za-z0-9_$]+)\s*>/);
      if (genericMatch) explicitTypeName = genericMatch[1];
      const innerArrow = rhsSlice.match(/\(([^)]*)\)\s*=>/);
      if (innerArrow) sig = innerArrow[1];
    } else if (/^(?:async\s+)?\(/.test(rhsSlice)) {
      const parenIdx = rhsStart + rhsSlice.indexOf('(');
      const pBlock = extractBalancedBlock(content, parenIdx, '(', ')');
      if (pBlock) {
        sig = pBlock.content;
        const afterParen = content.slice(pBlock.endIdx + 1);
        const arrowMatch = afterParen.match(/^\s*(?::\s*[^=]+)?=>\s*/);
        if (arrowMatch) {
          const bodyStart = pBlock.endIdx + 1 + arrowMatch[0].length;
          const bodySnippet = extractArrowBodyFallback(content, bodyStart);
          if (looksLikeJsxSnippet(bodySnippet)) {
            isComp = true;
          }
        }
      }
    }

    if (isComp && /^[A-Z]/.test(name)) {
      const props = inlineFcProps && inlineFcProps.length > 0
        ? inlineFcProps
        : findProps(name, sig, explicitTypeName);
      components.push({ name, props });
    } else if (/^use[A-Z0-9]/.test(name)) {
      hooks.push(name);
    } else {
      exportsList.push(name);
    }
  }

  return {
    imports: [...allImports],
    runtimeImports: [...runtimeImports],
    typeOnlyImports: [...typeOnlyImports],
    importBindings,
    reExports,
    exportedSymbols: [...exportedSymbols],
    components,
    hooks,
    exports: exportsList
  };
}

// 5. Compute Module-Level Topology (Monorepo-aware for apps/*, packages/*, services/*, libs/*)
export function getModuleBucket(relPath) {
  const parts = relPath.split('/');
  if (WORKSPACE_ROOTS.includes(parts[0]) && parts.length >= 2) {
    if (parts[2] === 'src' && parts.length >= 5) {
      return `${parts[0]}/${parts[1]}/src/${parts[3]}`;
    }
    if (parts.length >= 4) {
      return `${parts[0]}/${parts[1]}/${parts[2]}`;
    }
    return `${parts[0]}/${parts[1]}`;
  }
  if ((parts[0] === 'src' || parts[0] === 'app') && parts.length >= 3) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts.length >= 2 ? parts[0] : 'root';
}

// Markdown table escaping helpers (safe for pipes and backticks / template literal types)
export function formatMdCode(text) {
  const cleaned = String(text ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
  let maxRun = 0;
  for (const m of cleaned.matchAll(/`+/g)) {
    if (m[0].length > maxRun) maxRun = m[0].length;
  }
  const fence = '`'.repeat(maxRun + 1);
  const needsPad = cleaned.startsWith('`') || cleaned.endsWith('`');
  return needsPad ? `${fence} ${cleaned} ${fence}` : `${fence}${cleaned}${fence}`;
}

export function escapeMdCell(text) {
  return String(text ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
}

export function scanRepository(targetRootInput, options = {}) {
  const targetRoot = path.resolve(targetRootInput || process.cwd());
  if (!fs.existsSync(targetRoot)) {
    throw new Error(`[scan_ts_graph] Directory not found: ${targetRoot}`);
  }

  const ts = options.ts !== undefined ? options.ts : loadTypeScript(targetRoot);
  const allFiles = collectFilesGitAware(targetRoot).sort();
  const allFilesSet = new Set(allFiles);
  const resolveImport = createImportResolver(targetRoot, allFilesSet, ts);

  function toRel(absPath) {
    return path.relative(targetRoot, absPath).split(path.sep).join('/');
  }

  // Pass A: parse all files and resolve direct imports/re-exports
  const fileRecords = {};
  const fileMeta = {}; // rel -> { importBindings, reExports, exportedSymbols }
  const directImportedBySets = {}; // targetRel -> Set<callerRel>

  for (const absFile of allFiles) {
    const rel = toRel(absFile);
    let raw = '';
    try {
      raw = fs.readFileSync(absFile, 'utf8');
    } catch {
      continue;
    }

    const parsed = ts ? analyzeFileWithTS(absFile, raw, ts) : analyzeFileFallback(absFile, raw);
    const depsSet = new Set();
    const runtimeDepsSet = new Set();
    const typeOnlyDepsSet = new Set();

    const resolvedBindings = [];
    for (const b of parsed.importBindings) {
      const targetAbs = resolveImport(absFile, b.spec);
      if (targetAbs && targetAbs !== absFile) {
        const targetRel = toRel(targetAbs);
        depsSet.add(targetRel);
        if (b.isTypeOnly) {
          if (!runtimeDepsSet.has(targetRel)) typeOnlyDepsSet.add(targetRel);
        } else {
          runtimeDepsSet.add(targetRel);
          typeOnlyDepsSet.delete(targetRel);
        }
        if (!directImportedBySets[targetRel]) directImportedBySets[targetRel] = new Set();
        directImportedBySets[targetRel].add(rel);
        resolvedBindings.push({ targetRel, isTypeOnly: b.isTypeOnly, names: b.names });
      }
    }

    const resolvedReExports = [];
    for (const re of parsed.reExports) {
      const targetAbs = resolveImport(absFile, re.spec);
      if (targetAbs && targetAbs !== absFile) {
        const targetRel = toRel(targetAbs);
        depsSet.add(targetRel);
        if (re.isTypeOnly) {
          if (!runtimeDepsSet.has(targetRel)) typeOnlyDepsSet.add(targetRel);
        } else {
          runtimeDepsSet.add(targetRel);
          typeOnlyDepsSet.delete(targetRel);
        }
        if (!directImportedBySets[targetRel]) directImportedBySets[targetRel] = new Set();
        directImportedBySets[targetRel].add(rel);
        resolvedReExports.push({
          targetRel,
          isTypeOnly: re.isTypeOnly,
          isStar: re.isStar,
          namespaceAs: re.namespaceAs,
          named: re.named
        });
      }
    }

    // Ensure any import specifier not captured via bindings/reExports is still resolved
    for (const spec of parsed.imports) {
      const targetAbs = resolveImport(absFile, spec);
      if (targetAbs && targetAbs !== absFile) {
        const targetRel = toRel(targetAbs);
        depsSet.add(targetRel);
        if (parsed.runtimeImports.includes(spec)) {
          runtimeDepsSet.add(targetRel);
          typeOnlyDepsSet.delete(targetRel);
        } else if (!runtimeDepsSet.has(targetRel)) {
          typeOnlyDepsSet.add(targetRel);
        }
        if (!directImportedBySets[targetRel]) directImportedBySets[targetRel] = new Set();
        directImportedBySets[targetRel].add(rel);
      }
    }

    fileRecords[rel] = {
      deps: [...depsSet],
      runtimeDeps: [...runtimeDepsSet],
      typeOnlyDeps: [...typeOnlyDepsSet],
      components: parsed.components,
      hooks: [...new Set(parsed.hooks)],
      exports: [...new Set(parsed.exports)]
    };

    fileMeta[rel] = {
      importBindings: resolvedBindings,
      reExports: resolvedReExports,
      exportedSymbols: new Set(parsed.exportedSymbols)
    };
  }

  // Pass B: Propagate fan-in through barrel re-exports (`export { X } from './X'` / `export * from './X'`)
  const importedBySets = {}; // targetRel -> Set<effectiveCallerRel>

  function addEffectiveCaller(targetRel, callerRel) {
    if (!targetRel || targetRel === callerRel) return;
    if (!importedBySets[targetRel]) importedBySets[targetRel] = new Set();
    importedBySets[targetRel].add(callerRel);
  }

  function moduleExportsSymbol(modRel, sym, visited = new Set()) {
    if (visited.has(modRel) || !fileMeta[modRel]) return false;
    visited.add(modRel);
    const meta = fileMeta[modRel];
    if (meta.exportedSymbols.has(sym)) return true;
    for (const re of meta.reExports) {
      if (re.namespaceAs === sym) return true;
      for (const n of re.named) {
        if (n.exported === sym) return true;
      }
      if (re.isStar && moduleExportsSymbol(re.targetRel, sym, visited)) return true;
    }
    return false;
  }

  function resolveBarrelTargets(modRel, requestedNames, visited = new Set()) {
    if (visited.has(modRel) || !fileMeta[modRel]) return [];
    visited.add(modRel);
    const meta = fileMeta[modRel];
    if (meta.reExports.length === 0) return [modRel];

    const targets = new Set();

    if (requestedNames === '*') {
      if (fileRecords[modRel]?.components.length > 0 || fileRecords[modRel]?.hooks.length > 0 || fileRecords[modRel]?.exports.length > 0) {
        targets.add(modRel);
      }
      for (const re of meta.reExports) {
        for (const t of resolveBarrelTargets(re.targetRel, '*', new Set(visited))) {
          targets.add(t);
        }
      }
      return targets.size > 0 ? [...targets] : [modRel];
    }

    if (!Array.isArray(requestedNames) || requestedNames.length === 0) {
      return [modRel];
    }

    for (const sym of requestedNames) {
      let matched = false;
      for (const re of meta.reExports) {
        if (re.namespaceAs === sym) {
          matched = true;
          for (const t of resolveBarrelTargets(re.targetRel, '*', new Set(visited))) {
            targets.add(t);
          }
          continue;
        }
        const namedHit = re.named.find(n => n.exported === sym);
        if (namedHit) {
          matched = true;
          for (const t of resolveBarrelTargets(re.targetRel, [namedHit.local], new Set(visited))) {
            targets.add(t);
          }
        }
      }
      if (matched) continue;

      if (meta.exportedSymbols.has(sym)) {
        targets.add(modRel);
        continue;
      }

      // Check `export * from '...'` targets
      let starHit = false;
      for (const re of meta.reExports) {
        if (re.isStar && moduleExportsSymbol(re.targetRel, sym)) {
          starHit = true;
          for (const t of resolveBarrelTargets(re.targetRel, [sym], new Set(visited))) {
            targets.add(t);
          }
        }
      }
      if (!starHit) {
        targets.add(modRel);
      }
    }

    return [...targets];
  }

  for (const [callerRel, meta] of Object.entries(fileMeta)) {
    for (const binding of meta.importBindings) {
      // Credit direct target (e.g. barrel itself is depended upon by callerRel)
      addEffectiveCaller(binding.targetRel, callerRel);

      // If target is a barrel, also credit underlying re-exported modules (deduplicated via Set)
      if (fileMeta[binding.targetRel]?.reExports.length > 0) {
        const underlying = resolveBarrelTargets(binding.targetRel, binding.names);
        for (const targetRel of underlying) {
          addEffectiveCaller(targetRel, callerRel);
        }
      }
    }
  }

  const importedBy = {};
  for (const [rel, set] of Object.entries(importedBySets)) {
    importedBy[rel] = [...set].sort();
  }
  const directImportedBy = {};
  for (const [rel, set] of Object.entries(directImportedBySets)) {
    directImportedBy[rel] = [...set].sort();
  }

  // Pass C: Compute Module-Level Topology (separate runtime edges for cycle detection)
  const moduleStats = new Map();
  const moduleEdges = new Map();
  const runtimeModuleEdges = new Map();

  for (const [rel, rec] of Object.entries(fileRecords)) {
    const fromMod = getModuleBucket(rel);
    if (!moduleStats.has(fromMod)) {
      moduleStats.set(fromMod, { files: 0, components: 0, hooks: 0 });
    }
    const st = moduleStats.get(fromMod);
    st.files += 1;
    st.components += rec.components.length;
    st.hooks += rec.hooks.length;

    const runtimeSet = new Set(rec.runtimeDeps);
    for (const depRel of rec.deps) {
      const toMod = getModuleBucket(depRel);
      if (fromMod === toMod) continue;
      const edgeKey = `${fromMod}-->${toMod}`;
      moduleEdges.set(edgeKey, (moduleEdges.get(edgeKey) || 0) + 1);
      if (runtimeSet.has(depRel)) {
        runtimeModuleEdges.set(edgeKey, (runtimeModuleEdges.get(edgeKey) || 0) + 1);
      }
    }
  }

  // Write outputs into .agents/wiki/
  const wikiDir = path.join(targetRoot, '.agents', 'wiki');
  const genDir = path.join(wikiDir, '_generated');
  const domainsDir = path.join(wikiDir, 'domains');
  fs.mkdirSync(genDir, { recursive: true });
  fs.mkdirSync(domainsDir, { recursive: true });

  // 7A. COMPONENT_INDEX.md
  const compRows = [];
  const hookRows = [];
  const utilRows = [];

  for (const [rel, rec] of Object.entries(fileRecords)) {
    const fanIn = (importedBy[rel] || []).length;
    for (const comp of rec.components) {
      const visibleProps = comp.props.filter(p => p.name !== '$type');
      const variantProps = visibleProps.filter(p => VARIANT_PROP_RE.test(p.name) || p.type.includes("'") || p.type.includes('"'));
      const otherProps = visibleProps.filter(p => !variantProps.includes(p));
      const vText = variantProps.length > 0
        ? variantProps.map(p => formatMdCode(`${p.name}${p.optional ? '?' : ''}: ${p.type}`)).join(', ')
        : '—';
      const oText = otherProps.length > 0
        ? otherProps.slice(0, 6).map(p => formatMdCode(`${p.name}${p.optional ? '?' : ''}`)).join(', ') + (otherProps.length > 6 ? ` (+${otherProps.length - 6})` : '')
        : '—';
      compRows.push({ name: comp.name, rel, fanIn, vText, oText });
    }
    if (rec.hooks.length > 0) {
      hookRows.push({ rel, fanIn, hooks: rec.hooks });
    }
    if (rec.components.length === 0 && rec.hooks.length === 0 && rec.exports.length > 0 && (/util|helper|lib|service|api|store|shared|common|constant|config|schema|type/i.test(rel) || fanIn >= 2)) {
      utilRows.push({ rel, fanIn, exports: rec.exports });
    }
  }

  compRows.sort((a, b) => b.fanIn - a.fanIn || a.name.localeCompare(b.name));
  hookRows.sort((a, b) => b.fanIn - a.fanIn || a.rel.localeCompare(b.rel));
  utilRows.sort((a, b) => b.fanIn - a.fanIn || a.rel.localeCompare(b.rel));

  const compMd = [
    `# 组件、变体与可复用能力索引（自动生成）`,
    ``,
    `> 解析引擎：\`${ts ? `TypeScript Compiler AST v${ts.version}` : 'Fallback Lightweight Parser'}\` | 扫描源码文件数：\`${allFiles.length}\``,
    `> **防造轮子铁律**：新增组件或 Hook 前，必须先核对下表；优先通过新增 \`variant / size / mode / slot\` Props 扩展既有组件！`,
    ``,
    `## 1. UI 组件与变体清单（共 ${compRows.length} 个，按被复用频次排序）`,
    ``,
    compRows.length === 0
      ? `_当前未检测到导出的前端组件。_`
      : [
          `| 组件名 | 引用次数 | 现有变体 / 关键枚举与插槽 Props | 其他 Props | 文件路径 |`,
          `| :--- | :---: | :--- | :--- | :--- |`,
          ...compRows.map(r => `| **${escapeMdCell(r.name)}** | ${r.fanIn} | ${r.vText} | ${r.oText} | ${formatMdCode(r.rel)} |`)
        ].join('\n'),
    ``,
    `## 2. 自定义 Hooks 索引（共 ${hookRows.length} 处）`,
    ``,
    hookRows.length === 0
      ? `_当前未检测到导出的 \`use*\` Hooks。_`
      : [
          `| Hooks | 引用次数 | 文件路径 |`,
          `| :--- | :---: | :--- |`,
          ...hookRows.map(r => `| ${r.hooks.map(h => formatMdCode(h)).join(', ')} | ${r.fanIn} | ${formatMdCode(r.rel)} |`)
        ].join('\n'),
    ``,
    `## 3. 高频共享模块与工具（共 ${utilRows.length} 处）`,
    ``,
    utilRows.length === 0
      ? `_当前未检测到高频共享工具模块。_`
      : [
          `| 导出符号（前 6 项） | 引用次数 | 文件路径 |`,
          `| :--- | :---: | :--- |`,
          ...utilRows.slice(0, 80).map(r => {
            const ex = r.exports.slice(0, 6).map(e => formatMdCode(e)).join(', ') + (r.exports.length > 6 ? ` (+${r.exports.length - 6})` : '');
            return `| ${ex} | ${r.fanIn} | ${formatMdCode(r.rel)} |`;
          })
        ].join('\n'),
    ``
  ].join('\n');

  fs.writeFileSync(path.join(genDir, 'COMPONENT_INDEX.md'), compMd, 'utf8');

  // 7B. MODULE_GRAPH.md
  const sortedEdges = [...moduleEdges.entries()].sort((a, b) => b[1] - a[1]).slice(0, 35);
  const nodeIds = new Map();
  function mermaidId(modName) {
    if (!nodeIds.has(modName)) {
      nodeIds.set(modName, `M${nodeIds.size + 1}`);
    }
    return nodeIds.get(modName);
  }
  function escapeMermaidLabel(str) {
    return String(str).replace(/"/g, '&quot;');
  }

  const mermaidLines = ['```mermaid', 'flowchart LR'];
  for (const [edgeKey, weight] of sortedEdges) {
    const [fromMod, toMod] = edgeKey.split('-->');
    const fId = mermaidId(fromMod);
    const tId = mermaidId(toMod);
    mermaidLines.push(`  ${fId}["${escapeMermaidLabel(fromMod)}"] -->|${weight}| ${tId}["${escapeMermaidLabel(toMod)}"]`);
  }
  if (sortedEdges.length === 0) {
    mermaidLines.push(`  Root["${escapeMermaidLabel(path.basename(targetRoot))} (单模块或无跨目录引用)"]`);
  }
  mermaidLines.push('```');

  const topHubs = Object.entries(importedBy)
    .map(([rel, callers]) => ({ rel, count: callers.length, callers }))
    .sort((a, b) => b.count - a.count || a.rel.localeCompare(b.rel))
    .slice(0, 25);

  const sortedModules = [...moduleStats.entries()].sort((a, b) => b[1].files - a[1].files || a[0].localeCompare(b[0]));

  const graphMd = [
    `# 模块依赖拓扑与核心枢纽图谱（自动生成）`,
    ``,
    `## 1. 顶层模块依赖图（Top ${sortedEdges.length} 跨模块引用边）`,
    ``,
    ...mermaidLines,
    ``,
    `## 2. 目录模块规模速览`,
    ``,
    `| 模块目录 | 源码文件数 | 组件数 | Hooks 数 |`,
    `| :--- | :---: | :---: | :---: |`,
    ...sortedModules.map(([mod, st]) => `| ${formatMdCode(mod)} | ${st.files} | ${st.components} | ${st.hooks} |`),
    ``,
    `## 3. 核心底座枢纽（Top Fan-In 被依赖最多的文件，修改需警惕爆炸半径）`,
    ``,
    topHubs.length === 0
      ? `_暂无跨文件引用记录。_`
      : [
          `| 被依赖文件 | 被引用次数 | 示例调用方（前 3 个） |`,
          `| :--- | :---: | :--- |`,
          ...topHubs.map(h => `| ${formatMdCode(h.rel)} | ${h.count} | ${h.callers.slice(0, 3).map(c => formatMdCode(c)).join(', ')}${h.count > 3 ? ' …' : ''} |`)
        ].join('\n'),
    ``
  ].join('\n');

  fs.writeFileSync(path.join(genDir, 'MODULE_GRAPH.md'), graphMd, 'utf8');

  // 7C. graph.json + zero-dependency offline interactive HTML viewer (graph-viewer.html)
  const compactGraph = {
    generatedAt: new Date().toISOString(),
    parser: ts ? `typescript-${ts.version}` : 'fallback',
    totalFiles: allFiles.length,
    importedBy,
    directImportedBy,
    files: fileRecords
  };
  fs.writeFileSync(path.join(genDir, 'graph.json'), JSON.stringify(compactGraph, null, 2), 'utf8');

  const viewerHtml = buildGraphViewerHtml({
    repoName: path.basename(targetRoot),
    compactGraph,
    moduleStats,
    moduleEdges,
    runtimeModuleEdges
  });
  fs.writeFileSync(path.join(genDir, 'graph-viewer.html'), viewerHtml, 'utf8');

  // 7D. Initialize semantic Wiki templates ONLY if missing
  const indexPath = path.join(wikiDir, 'INDEX.md');
  if (!fs.existsSync(indexPath)) {
    fs.writeFileSync(indexPath, [
      `# 项目架构与知识图谱总索引（Wiki Index）`,
      ``,
      `> 本目录由 **Swarm Forge** 维护：\`_generated/\` 为 AST 脚本确定性提取，其余文档为迭代过程中持续增量编译的语义词条。`,
      ``,
      `## 1. 结构与复用必查索引`,
      `- [组件变体与 Hooks 清单](./_generated/COMPONENT_INDEX.md) — **新建任何组件/Hook 前必查**`,
      `- [模块依赖图谱与爆炸半径](./_generated/MODULE_GRAPH.md) — **跨模块改动与定位实现必查**`,
      `- [交互式可视化架构看板](./_generated/graph-viewer.html) — **面向人类：浏览器直接打开查看 L1 模块拓扑 / L2 爆炸半径 / L3 组件变体库**`,
      `- [系统技术约定与设计模式](./SYSTEM_PATTERNS.md) — 状态管理、接口请求、样式与变体扩展规范`,
      `- [高频踩坑与错题本](./PITFALLS.md) — **编码与 Review 前必读，防止重犯历史扣分项**`,
      ``,
      `## 2. 业务域词条（Domains）`,
      `_随着功能迭代在 \`./domains/\` 下按模块沉淀，原位更新当前设计，不记流水账。_`,
      ``
    ].join('\n'), 'utf8');
  }

  const patternsPath = path.join(wikiDir, 'SYSTEM_PATTERNS.md');
  if (!fs.existsSync(patternsPath)) {
    fs.writeFileSync(patternsPath, [
      `# 系统技术约定与复用模式（System Patterns）`,
      ``,
      `> 待首次任务或 \`ts-repo-wiki\` 技能根据真实代码补全以下核心约定（保持精炼，原位更新）：`,
      ``,
      `## 1. UI 组件与样式变体规范`,
      `- **基础组件目录**：_待补充_`,
      `- **变体扩展方式**（如 \`variant\` 联合类型 / \`cva\` / 插槽 Props）：_待补充_`,
      ``,
      `## 2. 状态流转与数据请求约定`,
      `- **全局/局部状态**：_待补充_`,
      `- **API 调用与错误处理封装**：_待补充_`,
      ``,
      `## 3. 增量开发禁区`,
      `- 严禁绕过既有请求层裸写 \`fetch\` 或脱离基础组件库重复造弹窗/表格/按钮。`,
      ``
    ].join('\n'), 'utf8');
  }

  const pitfallsPath = path.join(wikiDir, 'PITFALLS.md');
  if (!fs.existsSync(pitfallsPath)) {
    fs.writeFileSync(pitfallsPath, [
      `# 项目高频踩坑与错题本（Pitfalls & Guardrails）`,
      ``,
      `> **写入铁律**：只记「为什么被打回（机制根因）」，严禁记「哪次被打回（日期日志）」。`,
      `> **格式**：\`- **[domain/topic]** Why: <机制根因> | Rule: <禁止 X -> 必须 Y>\``,
      `> **防冲突裁剪**：同 \`[domain/topic]\` 主键必须整条覆写（只留最新权威说法）；超过 **20 条**触发一次全量裁剪（合并近似项、淘汰已被 TS 类型/Lint/架构锁死的条目，硬上限 **30 条**）。`,
      ``,
      `- _暂无历史打回记录；首次发生 Review 返修后由 \`wiki\` 节点按上述主键根因格式沉淀。_`,
      ``
    ].join('\n'), 'utf8');
  }

  return {
    ok: true,
    parser: ts ? `typescript-${ts.version}` : 'fallback',
    scannedFiles: allFiles.length,
    components: compRows.length,
    hooks: hookRows.length,
    crossModuleEdges: moduleEdges.size,
    outputDir: path.relative(targetRoot, wikiDir),
    compactGraph,
    moduleStats,
    moduleEdges,
    runtimeModuleEdges
  };
}

// CLI entrypoint
const isMain = (() => {
  if (!process.argv[1]) return false;
  const a = path.resolve(process.argv[1]);
  const b = path.resolve(fileURLToPath(import.meta.url));
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
})();

if (isMain) {
  try {
    const result = scanRepository(process.argv[2] || process.cwd());
    console.log(JSON.stringify({
      ok: result.ok,
      parser: result.parser,
      scannedFiles: result.scannedFiles,
      components: result.components,
      hooks: result.hooks,
      crossModuleEdges: result.crossModuleEdges,
      outputDir: result.outputDir
    }));
  } catch (err) {
    console.error(err.message || String(err));
    process.exit(1);
  }
}
