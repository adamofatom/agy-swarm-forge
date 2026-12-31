#!/usr/bin/env node
/**
 * find_gold_repos.mjs
 * High-signal GitHub open-source exemplar finder for engineering best practices.
 * Filters out tutorial/demo/awesome-list noise and ranks actively maintained,
 * production-grade repositories so agents study real battle-tested architectures.
 *
 * Usage:
 *   node find_gold_repos.mjs "<keywords>" [--lang=TypeScript] [--limit=6]
 *
 * Authentication:
 *   Reads standard GITHUB_TOKEN or GH_TOKEN environment variables if present.
 *
 * Sandbox Note:
 *   Requires outbound HTTPS access to api.github.com. Inside Antigravity's
 *   default Terminal Sandbox, run with BypassSandbox: true if network access is blocked.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NODE_MAJOR = Number(process.versions.node.split('.')[0]);
if (Number.isNaN(NODE_MAJOR) || NODE_MAJOR < 18) {
  console.error(`[find_gold_repos] Node.js >= 18 is required (found ${process.versions.node}).`);
  process.exit(1);
}

export const USAGE_TEXT = `Usage:
  node skills/arch-best-practices/scripts/find_gold_repos.mjs "<keywords>" [--lang=TypeScript] [--limit=6]

Options:
  --lang <language>   GitHub language filter (default: TypeScript; e.g. TypeScript, "C++", Go)
  --limit <int>       Max repositories to return, 1-15 (default: 6)
  --help, -h          Show this help message

Environment:
  GITHUB_TOKEN / GH_TOKEN  Optional personal access token to increase GitHub Search rate limits
`;

export const SLOP_NAME_RE = /(^awesome-|-awesome$|-tutorial|-demo$|-starter$|-boilerplate$|leetcode|interview-questions|cheatsheet|roadmap|hello-world|todo-app|clone$)/i;
export const SLOP_DESC_RE = /\b(awesome list|curated list|tutorial series|youtube tutorial|udemy|bootcamp|homework|my first|practice repo)\b/i;

export const KNOWN_GOLD_ORGS = new Set([
  'vercel', 'supabase', 'drizzle-team', 'honojs', 'calcom', 'dubinc',
  'triggerdotdev', 'medusajs', 'makeplane', 'tanstack', 'trpc', 'colinhacks',
  'upstash', 'cloudflare', 'biomejs', 'vitest-dev', 'fastify'
]);

export function isKnownGoldOrg(owner) {
  if (!owner || typeof owner !== 'string') return false;
  return KNOWN_GOLD_ORGS.has(owner.trim().toLowerCase());
}

export function resolveGitHubToken(env = process.env) {
  const token = env.GITHUB_TOKEN || env.GH_TOKEN || '';
  return typeof token === 'string' ? token.trim() : '';
}

export function validateLanguage(lang) {
  const cleaned = String(lang || '').trim();
  if (!cleaned) {
    throw new Error('Invalid --lang value: cannot be empty');
  }
  if (/[\r\n"\\]/.test(cleaned)) {
    throw new Error(`Invalid --lang value "${cleaned}": contains disallowed characters`);
  }
  return cleaned;
}

export function formatLanguageQualifier(lang) {
  const cleaned = validateLanguage(lang);
  if (/[^A-Za-z0-9_-]/.test(cleaned)) {
    return `language:"${cleaned}"`;
  }
  return `language:${cleaned}`;
}

export function parseGoldArgs(argv) {
  const queryParts = [];
  let lang = 'TypeScript';
  let limit = 6;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      help = true;
      continue;
    }
    if (arg === '--') {
      queryParts.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--lang=')) {
      lang = validateLanguage(arg.slice('--lang='.length));
      continue;
    }
    if (arg === '--lang') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('Missing value for --lang');
      }
      lang = validateLanguage(next);
      i++;
      continue;
    }
    if (arg.startsWith('--limit=')) {
      const raw = arg.slice('--limit='.length);
      if (!/^\d+$/.test(raw) || Number(raw) < 1) {
        throw new Error(`Invalid --limit value "${raw}": expected a positive integer (1-15)`);
      }
      limit = Math.max(1, Math.min(15, Number(raw)));
      continue;
    }
    if (arg === '--limit') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('Missing value for --limit');
      }
      if (!/^\d+$/.test(next) || Number(next) < 1) {
        throw new Error(`Invalid --limit value "${next}": expected a positive integer (1-15)`);
      }
      limit = Math.max(1, Math.min(15, Number(next)));
      i++;
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`Unknown flag: ${arg}`);
    }
    queryParts.push(arg);
  }

  return {
    rawQuery: queryParts.join(' ').trim(),
    lang,
    limit,
    help
  };
}

export function buildSearchQuery(rawQuery, lang, cutoffDate) {
  return `${rawQuery} ${formatLanguageQualifier(lang)} stars:>=150 pushed:>=${cutoffDate} archived:false`;
}

export function formatGitHubApiError(status, bodyText, headers = {}) {
  const getHeader = (name) => {
    if (typeof headers.get === 'function') return headers.get(name);
    const lower = name.toLowerCase();
    for (const [k, v] of Object.entries(headers || {})) {
      if (k.toLowerCase() === lower) return v;
    }
    return null;
  };

  if (status === 403 || status === 429) {
    const remaining = getHeader('x-ratelimit-remaining');
    const resetRaw = getHeader('x-ratelimit-reset');
    const retryAfter = getHeader('retry-after');

    const hints = [];
    if (resetRaw && /^\d+$/.test(String(resetRaw))) {
      const resetMs = Number(resetRaw) * 1000;
      const resetIso = new Date(resetMs).toISOString();
      const minsLeft = Math.max(0, Math.ceil((resetMs - Date.now()) / 60000));
      hints.push(`Rate limit resets at ${resetIso} (~${minsLeft} min remaining).`);
    } else if (retryAfter) {
      hints.push(`Retry after ${retryAfter}s.`);
    }
    if (remaining === '0' || status === 429 || /rate limit/i.test(bodyText || '')) {
      hints.push('Set GITHUB_TOKEN or GH_TOKEN in your environment to increase GitHub Search API rate limits.');
    }
    const detail = hints.length > 0 ? ` ${hints.join(' ')}` : '';
    return `GitHub API ${status} (rate limited or forbidden).${detail} Raw: ${(bodyText || '').slice(0, 300)}`;
  }

  return `GitHub API ${status}: ${(bodyText || '').slice(0, 400)}`;
}

export function formatNetworkError(err) {
  const msg = String(err?.message || err);
  const code = err?.cause?.code || err?.code || '';
  const isNetworkLike = err?.name === 'TimeoutError'
    || /fetch failed|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|network/i.test(`${msg} ${code}`);
  if (isNetworkLike) {
    return `${msg}${code ? ` (${code})` : ''}. Note: GitHub search requires outbound HTTPS access; if running inside Antigravity's Terminal Sandbox, rerun with network access enabled (BypassSandbox: true) or check offline connectivity.`;
  }
  return msg;
}

export function rankRepositories(items, limit = 6, nowMs = Date.now()) {
  const candidates = [];

  for (const repo of items || []) {
    if (repo.fork || repo.archived || repo.disabled) continue;
    if (SLOP_NAME_RE.test(repo.name || '')) continue;
    if (SLOP_DESC_RE.test(repo.description || '')) continue;
    if ((repo.size || 0) < 80) continue; // Tiny empty shells

    const owner = repo.owner?.login || '';
    const pushedMs = repo.pushed_at ? new Date(repo.pushed_at).getTime() : nowMs;
    const daysSincePush = Math.max(1, (nowMs - pushedMs) / 86400000);
    const recencyBoost = daysSincePush <= 30 ? 1.25 : daysSincePush <= 120 ? 1.1 : 1.0;
    const orgBoost = isKnownGoldOrg(owner) ? 1.4 : 1.0;
    const issueSignal = repo.has_issues && repo.open_issues_count > 0 ? 1.05 : 0.95;

    const qualityScore = Math.round(
      Math.log10((repo.stargazers_count || 10) + 1) * 25 * recencyBoost * orgBoost * issueSignal
    );

    candidates.push({
      fullName: repo.full_name,
      url: repo.html_url,
      stars: repo.stargazers_count,
      pushedAt: repo.pushed_at?.slice(0, 10),
      defaultBranch: repo.default_branch,
      topics: (repo.topics || []).slice(0, 6),
      description: repo.description || '',
      qualityScore
    });
  }

  candidates.sort((a, b) => b.qualityScore - a.qualityScore || b.stars - a.stars);
  return candidates.slice(0, limit);
}

async function ghGet(url, headers) {
  let res;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
  } catch (err) {
    throw new Error(formatNetworkError(err));
  }
  if (!res.ok) {
    const bodyText = await res.text().catch(() => res.statusText);
    throw new Error(formatGitHubApiError(res.status, bodyText, res.headers));
  }
  return res.json();
}

export async function main(argv = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parseGoldArgs(argv);
  } catch (err) {
    console.error(JSON.stringify({ ok: false, error: err.message }));
    return 1;
  }

  if (parsed.help) {
    process.stdout.write(USAGE_TEXT);
    return 0;
  }

  if (!parsed.rawQuery) {
    console.error(USAGE_TEXT);
    return 1;
  }

  const token = resolveGitHubToken();
  const headers = {
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'agy-swarm-forge-gold-miner/1.5'
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  // Cutoff: active push within last 14 months
  const cutoffDate = new Date(Date.now() - 425 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const q = buildSearchQuery(parsed.rawQuery, parsed.lang, cutoffDate);
  const searchUrl = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=25`;

  const data = await ghGet(searchUrl, headers);
  const top = rankRepositories(data.items, parsed.limit);

  // If authenticated, also try fetching up to 6 concrete matching source file paths across top repos
  let codeHits = [];
  if (token && top.length > 0) {
    try {
      const repoScope = top.slice(0, 3).map(r => `repo:${r.fullName}`).join(' ');
      const codeQ = `${parsed.rawQuery} ${repoScope} ${formatLanguageQualifier(parsed.lang)}`;
      const codeUrl = `https://api.github.com/search/code?q=${encodeURIComponent(codeQ)}&per_page=6`;
      const codeData = await ghGet(codeUrl, headers);
      codeHits = (codeData.items || []).map(item => ({
        repo: item.repository?.full_name,
        path: item.path,
        htmlUrl: item.html_url
      }));
    } catch {
      // Code search is optional enhancement; ignore rate-limit or query syntax errors
    }
  }

  console.log(JSON.stringify({
    query: parsed.rawQuery,
    language: parsed.lang,
    authenticated: Boolean(token),
    totalFiltered: top.length,
    repositories: top,
    directSourceFiles: codeHits
  }, null, 2));
  return 0;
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
  main()
    .then(code => process.exit(code))
    .catch(err => {
      console.error(JSON.stringify({ ok: false, error: String(err.message || err) }));
      process.exit(1);
    });
}
