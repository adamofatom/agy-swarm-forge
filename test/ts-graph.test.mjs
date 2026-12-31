import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  stripJsonCommentsAndTrailingCommas,
  parseJsonc,
  parseTsconfigScope,
  createImportResolver,
  isIgnoredPath,
  collectFilesGitAware,
  stripJsComments,
  analyzeFileWithTS,
  analyzeFileFallback,
  formatMdCode,
  scanRepository,
  loadTypeScript
} from '../skills/ts-repo-wiki/scripts/scan_ts_graph.mjs';

import {
  escHtml,
  serializeSafeJson,
  detectModuleCycles,
  buildGraphViewerHtml
} from '../skills/ts-repo-wiki/scripts/render_graph_viewer.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCAN_SCRIPT = path.resolve(__dirname, '../skills/ts-repo-wiki/scripts/scan_ts_graph.mjs');

function makeTempDir(prefix = 'ts-graph-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFiles(rootDir, filesMap) {
  for (const [rel, content] of Object.entries(filesMap)) {
    const abs = path.join(rootDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
}

test('tsconfig JSONC parsing preserves "@/*" and "src/**/*.ts" alongside real comments and trailing commas', () => {
  const raw = `{
    // Line comment before compilerOptions
    "compilerOptions": {
      "baseUrl": ".", /* inline block comment */
      "paths": {
        "@/*": ["./src/*"],
        "@ui/*": ["./src/ui/*", "./src/shared-ui/*"],
      },
    },
    "include": ["src/**/*.ts", "src/**/*.tsx",],
  }`;

  const stripped = stripJsonCommentsAndTrailingCommas(raw);
  const parsed = JSON.parse(stripped);
  assert.deepEqual(parsed.compilerOptions.paths['@/*'], ['./src/*']);
  assert.deepEqual(parsed.compilerOptions.paths['@ui/*'], ['./src/ui/*', './src/shared-ui/*']);
  assert.deepEqual(parsed.include, ['src/**/*.ts', 'src/**/*.tsx']);

  const parsedViaHelper = parseJsonc(raw, null, 'tsconfig.json');
  assert.deepEqual(parsedViaHelper, parsed);
});

test('tsconfig extends, baseUrl, longest-prefix-first, exact-alias boundary, multiple targets, workspace packages, #imports, and .cts/index.mts/index.cts', () => {
  const tmp = makeTempDir('ts-alias-');
  try {
    writeFiles(tmp, {
      'tsconfig.base.json': `{
        "compilerOptions": {
          "baseUrl": ".",
          "paths": {
            "@/*": ["./src/*"],
            "@utils": ["./src/utils/index.ts"]
          }
        }
      }`,
      'tsconfig.json': `{
        // Extends relative base and overrides/adds paths
        "extends": "./tsconfig.base.json",
        "compilerOptions": {
          "paths": {
            "@ui/*": ["./src/ui-primary/*", "./src/ui-fallback/*"],
            "@/*": ["./src/*"]
          }
        },
        "include": ["src/**/*.ts", "src/**/*.tsx"]
      }`,
      'package.json': JSON.stringify({
        name: 'root-monorepo',
        imports: {
          '#internal/*': {
            types: './src/internal/*.ts',
            default: './src/internal/*.ts'
          }
        }
      }),
      'packages/shared/package.json': JSON.stringify({
        name: '@acme/shared',
        exports: { '.': './src/index.ts' }
      }),
      'packages/shared/src/index.ts': 'export const sharedFn = () => 1;\n',
      'src/app.tsx': 'export const App = () => <div />;\n',
      'src/ui-primary/Button.tsx': 'export const Button = () => <button />;\n',
      'src/ui-fallback/Badge.tsx': 'export const Badge = () => <span />;\n',
      'src/utils/index.ts': 'export const u = 1;\n',
      'src/utils-extra/foo.ts': 'export const f = 2;\n',
      'src/bare/helper.ts': 'export const h = 3;\n',
      'src/internal/secret.ts': 'export const s = 4;\n',
      'src/esm/mod.cts': 'export const c = 5;\n',
      'src/esm/mts-dir/index.mts': 'export const m = 6;\n',
      'src/esm/cts-dir/index.cts': 'export const mc = 7;\n'
    });

    const allFiles = collectFilesGitAware(tmp);
    const allFilesSet = new Set(allFiles);
    const resolveImport = createImportResolver(tmp, allFilesSet, null);
    const fromApp = path.join(tmp, 'src', 'app.tsx');

    // Longest-prefix-first & multiple targets
    assert.equal(resolveImport(fromApp, '@ui/Button'), path.join(tmp, 'src', 'ui-primary', 'Button.tsx'));
    assert.equal(resolveImport(fromApp, '@ui/Badge'), path.join(tmp, 'src', 'ui-fallback', 'Badge.tsx'));

    // Exact alias boundary check: @utils resolves, @utils-extra/foo does NOT match @utils
    assert.equal(resolveImport(fromApp, '@utils'), path.join(tmp, 'src', 'utils', 'index.ts'));
    assert.equal(resolveImport(fromApp, '@utils-extra/foo'), null);

    // Wildcard alias from tsconfig.json
    assert.equal(resolveImport(fromApp, '@/bare/helper'), path.join(tmp, 'src', 'bare', 'helper.ts'));

    // baseUrl bare import
    assert.equal(resolveImport(fromApp, 'src/bare/helper'), path.join(tmp, 'src', 'bare', 'helper.ts'));

    // package.json #imports
    assert.equal(resolveImport(fromApp, '#internal/secret'), path.join(tmp, 'src', 'internal', 'secret.ts'));

    // Workspace package import
    assert.equal(resolveImport(fromApp, '@acme/shared'), path.join(tmp, 'packages', 'shared', 'src', 'index.ts'));

    // .cts, index.mts, index.cts and .cjs -> .cts mapping
    assert.equal(resolveImport(fromApp, './esm/mod'), path.join(tmp, 'src', 'esm', 'mod.cts'));
    assert.equal(resolveImport(fromApp, './esm/mod.cjs'), path.join(tmp, 'src', 'esm', 'mod.cts'));
    assert.equal(resolveImport(fromApp, './esm/mts-dir'), path.join(tmp, 'src', 'esm', 'mts-dir', 'index.mts'));
    assert.equal(resolveImport(fromApp, './esm/cts-dir'), path.join(tmp, 'src', 'esm', 'cts-dir', 'index.cts'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('fallback parser ignores commented-out imports across lines and supports multiline imports + type-only distinction', () => {
  const code = `
export const foo = 1;
// borrowed from 'evil-pkg'
/* import fake from 'evil-block' */
import type { UserType } from './types';
import { type OnlyType } from './only-type';
import {
  Button,
  Modal
} from './components';
import './polyfill';
`;
  const stripped = stripJsComments(code);
  assert.ok(!stripped.includes('evil-pkg'));
  assert.ok(!stripped.includes('evil-block'));

  const res = analyzeFileFallback('/repo/src/page.tsx', code);
  assert.ok(!res.imports.includes('evil-pkg'), 'commented line must not be matched');
  assert.ok(!res.imports.includes('evil-block'), 'block comment must not be matched');
  assert.ok(res.imports.includes('./components'));
  assert.ok(res.imports.includes('./polyfill'));
  assert.ok(res.runtimeImports.includes('./components'));
  assert.ok(res.runtimeImports.includes('./polyfill'));
  assert.ok(!res.runtimeImports.includes('./types'));
  assert.ok(!res.runtimeImports.includes('./only-type'));
  assert.ok(res.typeOnlyImports.includes('./types'));
  assert.ok(res.typeOnlyImports.includes('./only-type'));
});

test('.tsx constants and non-JSX helpers are NOT misclassified as UI components; real components & Vue defineProps are extracted', () => {
  const tsxCode = `
interface BaseProps {
  id: string;
}
interface ButtonProps extends BaseProps {
  variant?: "primary" | "ghost";
  label: string;
}
export const API_URL = 'https://api.example.com';
export const MAX_RETRIES = 3;
export const FormatTitle = (s: string) => s.trim().toUpperCase();
export function ComputeHash(input: string) { return input.length; }

export const Button: React.FC<ButtonProps> = ({ variant, label }) => {
  return <button data-v={variant}>{label}</button>;
};

export default function({ title }: { title: string }) {
  return <section>{title}</section>;
}
`;
  const res = analyzeFileFallback('/repo/src/components/Panel.tsx', tsxCode);
  const compNames = res.components.map(c => c.name);
  assert.ok(!compNames.includes('API_URL'), 'UPPER_SNAKE_CASE constant must not be a component');
  assert.ok(!compNames.includes('MAX_RETRIES'), 'numeric constant must not be a component');
  assert.ok(!compNames.includes('FormatTitle'), 'plain PascalCase arrow helper must not be a component');
  assert.ok(!compNames.includes('ComputeHash'), 'plain PascalCase function helper must not be a component');

  assert.ok(compNames.includes('Button'), 'React.FC component must be detected');
  assert.ok(compNames.includes('Panel'), 'anonymous default export function returning JSX must be detected');

  const btn = res.components.find(c => c.name === 'Button');
  assert.ok(btn.props.some(p => p.name === 'variant' && p.type.includes('"primary"')));
  assert.ok(btn.props.some(p => p.name === 'id'), 'inherited BaseProps prop must be resolved');

  // Vue <script setup> defineProps should extract defineProps and ignore unrelated internal interfaces
  const vueCode = `
<template><button>{{ label }}</button></template>
<script setup lang="ts">
interface InternalApiPayload {
  secretToken: string;
}
const props = defineProps<{
  label: string;
  size?: 'sm' | 'lg';
}>();
</script>
`;
  const vueRes = analyzeFileFallback('/repo/src/components/VueBtn.vue', vueCode);
  assert.equal(vueRes.components.length, 1);
  assert.equal(vueRes.components[0].name, 'VueBtn');
  assert.ok(vueRes.components[0].props.some(p => p.name === 'label'));
  assert.ok(vueRes.components[0].props.some(p => p.name === 'size'));
  assert.ok(!vueRes.components[0].props.some(p => p.name === 'secretToken'), 'unrelated Vue interface must not leak into props');
});

test('IGNORE_DIRS preserves nested valid feature dirs like src/features/runs while ignoring root build/out/runs/public', () => {
  assert.equal(isIgnoredPath('src/features/runs/RunList.tsx'), false);
  assert.equal(isIgnoredPath('src/utils/build/helper.ts'), false);
  assert.equal(isIgnoredPath('apps/web/src/features/runs/Page.tsx'), false);
  assert.equal(isIgnoredPath('runs/artifact.ts'), true);
  assert.equal(isIgnoredPath('build/bundle.ts'), true);
  assert.equal(isIgnoredPath('public/sw.ts'), true);
  assert.equal(isIgnoredPath('apps/web/public/asset.ts'), true);
  assert.equal(isIgnoredPath('src/node_modules/pkg/index.ts'), true);
});

test('barrel re-export fan-in propagation credits underlying components without double counting', () => {
  const tmp = makeTempDir('ts-barrel-');
  try {
    writeFiles(tmp, {
      'tsconfig.json': `{
        "compilerOptions": {
          "baseUrl": ".",
          "paths": { "@/*": ["./src/*"] }
        },
        "include": ["src/**/*.ts", "src/**/*.tsx"]
      }`,
      'src/components/Button.tsx': `
export interface ButtonProps {
  variant?: \`btn-\${string}\` | "primary" | "ghost";
  items?: Array<string>;
}
export function Button({ variant }: ButtonProps) {
  return <button className={variant} />;
}
`,
      'src/components/Modal.tsx': `
export function Modal() {
  return <div role="dialog" />;
}
`,
      'src/components/index.ts': `
export { Button } from './Button';
export * from './Modal';
`,
      'src/pages/PageA.tsx': `
import { Button } from '@/components';
export function PageA() { return <Button />; }
`,
      'src/pages/PageB.tsx': `
import { Button } from '@/components';
import { Button as DirectButton } from '@/components/Button';
export function PageB() { return <><Button /><DirectButton /></>; }
`,
      'src/pages/PageC.tsx': `
import { Button } from '../components';
export function PageC() { return <Button />; }
`,
      'src/pages/PageD.tsx': `
import { Modal } from '@/components';
export function PageD() { return <Modal />; }
`,
      'src/features/runs/RunList.tsx': `
export const API_URL = 'https://runs.example.com';
export function RunList() { return <ul />; }
`
    });

    const result = scanRepository(tmp, { ts: null });
    const graph = result.compactGraph;

    // Button is used by PageA, PageB (both via barrel and directly -> must NOT double count), PageC => 3
    assert.deepEqual(graph.importedBy['src/components/Button.tsx'], [
      'src/pages/PageA.tsx',
      'src/pages/PageB.tsx',
      'src/pages/PageC.tsx'
    ]);

    // Modal is only used by PageD => 1 (via `export * from './Modal'`)
    assert.deepEqual(graph.importedBy['src/components/Modal.tsx'], [
      'src/pages/PageD.tsx'
    ]);

    // Nested valid dir `src/features/runs/RunList.tsx` was scanned, and API_URL was NOT classified as a component
    assert.ok(graph.files['src/features/runs/RunList.tsx']);
    assert.deepEqual(
      graph.files['src/features/runs/RunList.tsx'].components.map(c => c.name),
      ['RunList']
    );

    // Check COMPONENT_INDEX.md markdown table escaping for template literal backticks & pipes
    const compMd = fs.readFileSync(path.join(tmp, '.agents', 'wiki', '_generated', 'COMPONENT_INDEX.md'), 'utf8');
    assert.ok(compMd.includes('| **Button** | 3 |'), 'Button fan-in should be 3 in COMPONENT_INDEX.md');
    const buttonRow = compMd.split('\n').find(l => l.startsWith('| **Button** |'));
    assert.ok(buttonRow, 'Button row exists');
    // Unescaped pipes in row should be exactly 6 (5 columns -> 6 outer/inner delimiters)
    const unescapedPipes = buttonRow.replace(/\\\|/g, '').split('|').length - 1;
    assert.equal(unescapedPipes, 6, `Markdown table pipes broken in row: ${buttonRow}`);
    // Template literal backticks must be safely wrapped with double backticks
    assert.ok(buttonRow.includes('``'), 'backticks in prop type should be fenced with double backticks');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('collectFilesGitAware discovers parent .git when scanning a subdirectory and survives broken symlinks', () => {
  const tmp = makeTempDir('ts-git-subdir-');
  try {
    execFileSync('git', ['init', '-q', tmp], { stdio: 'ignore' });
    writeFiles(tmp, {
      '.gitignore': 'ignored-dir/\n',
      'packages/web/src/App.tsx': 'export function App() { return <main />; }\n',
      'packages/web/ignored-dir/skip.ts': 'export const skip = 1;\n'
    });

    // Try creating a broken symlink (skip symlink step gracefully if OS permissions disallow it)
    const brokenLink = path.join(tmp, 'packages', 'web', 'src', 'broken.ts');
    try {
      fs.symlinkSync(path.join(tmp, 'does-not-exist.ts'), brokenLink);
    } catch {
      // Windows without Developer Mode may disallow symlink creation; continue testing subdir git awareness
    }

    const webDir = path.join(tmp, 'packages', 'web');
    const files = collectFilesGitAware(webDir);
    const rels = files.map(f => path.relative(webDir, f).split(path.sep).join('/'));
    assert.ok(rels.includes('src/App.tsx'));
    assert.ok(!rels.includes('ignored-dir/skip.ts'), 'gitignored file must be excluded via parent .git');
    assert.ok(!rels.includes('src/broken.ts'), 'broken symlink must be safely skipped');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('detectModuleCycles detects 3-node cycles and ignores type-only reverse edges', () => {
  // 3-node runtime cycle: A -> B -> C -> A
  const threeNode = detectModuleCycles([
    { from: 'src/a', to: 'src/b', weight: 1, runtimeWeight: 1 },
    { from: 'src/b', to: 'src/c', weight: 2, runtimeWeight: 2 },
    { from: 'src/c', to: 'src/a', weight: 1, runtimeWeight: 1 },
    { from: 'src/entry', to: 'src/a', weight: 1, runtimeWeight: 1 }
  ]);
  assert.equal(threeNode.cycleGroups.length, 1);
  assert.equal(threeNode.cycleGroups[0].length, 3);
  assert.ok(threeNode.circularEdges.has('src/a-->src/b'));
  assert.ok(threeNode.circularEdges.has('src/b-->src/c'));
  assert.ok(threeNode.circularEdges.has('src/c-->src/a'));
  assert.ok(!threeNode.circularEdges.has('src/entry-->src/a'));

  // Type-only reverse edge must NOT trigger a cycle
  const typeOnly = detectModuleCycles([
    { from: 'src/feature', to: 'src/core', weight: 2, runtimeWeight: 2 },
    { from: 'src/core', to: 'src/feature', weight: 1, runtimeWeight: 0 }
  ]);
  assert.equal(typeOnly.cycleGroups.length, 0);
  assert.equal(typeOnly.circularEdges.size, 0);
});

test('render_graph_viewer blocks </script > XSS, escapes <title> and innerHTML, renders TS generics, detects 3-node cycles, filters $type, matches double-quoted variants, and curves same-column SVG edges', () => {
  const xssRepoName = 'repo</title><script>alert(1)</script>';
  const xssPropType = '</script ><img src=x onerror=alert(1)>';
  const genericPropType = 'Array<string> | Record<string, unknown>';

  const compactGraph = {
    generatedAt: '2026-01-01T00:00:00.000Z',
    parser: 'fallback',
    totalFiles: 3,
    importedBy: {
      'src/a/index.ts': ['src/c/index.ts'],
      'src/b/index.ts': ['src/a/index.ts'],
      'src/c/index.ts': ['src/b/index.ts']
    },
    files: {
      'src/a/index.ts': {
        deps: ['src/b/index.ts'],
        components: [{
          name: 'Alert<Evil>',
          props: [
            { name: '$type', optional: false, type: 'synthetic' },
            { name: 'mode', optional: true, type: '"dark" | "light"' },
            { name: 'data', optional: false, type: genericPropType },
            { name: 'payload', optional: true, type: xssPropType }
          ]
        }],
        hooks: ['useHook<T>'],
        exports: []
      },
      'src/b/index.ts': { deps: ['src/c/index.ts'], components: [], hooks: [], exports: [] },
      'src/c/index.ts': { deps: ['src/a/index.ts'], components: [], hooks: [], exports: [] }
    }
  };

  const moduleStats = new Map([
    ['src/a', { files: 1, components: 1, hooks: 1 }],
    ['src/b', { files: 1, components: 0, hooks: 0 }],
    ['src/c', { files: 1, components: 0, hooks: 0 }]
  ]);
  const moduleEdges = new Map([
    ['src/a-->src/b', 1],
    ['src/b-->src/c', 1],
    ['src/c-->src/a', 1]
  ]);

  const html = buildGraphViewerHtml({
    repoName: xssRepoName,
    compactGraph,
    moduleStats,
    moduleEdges
  });

  // 1. Title escaped
  assert.ok(html.includes(`<title>${escHtml(xssRepoName)} · Architecture Graph Viewer</title>`));
  assert.ok(!html.includes('<title>repo</title><script>'));

  // 2. Embedded JSON has zero raw `<` or `</script` and parses back identically
  const dataScriptMatch = html.match(/<script id="graph-data" type="application\/json">([\s\S]*?)<\/script>/);
  assert.ok(dataScriptMatch, 'graph-data script tag exists');
  const rawEmbedded = dataScriptMatch[1];
  assert.ok(!rawEmbedded.includes('<'), 'embedded JSON must not contain raw <');
  assert.ok(!rawEmbedded.includes('>'), 'embedded JSON must not contain raw >');
  assert.ok(!/<\/script/i.test(rawEmbedded), 'no raw script close');
  assert.ok(rawEmbedded.includes('\\u003c/script \\u003e'), 'closing script tag must be unicode-escaped');
  const parsedPayload = JSON.parse(rawEmbedded);
  assert.equal(parsedPayload.files['src/a/index.ts'].components[0].props[3].type, xssPropType);
  assert.equal(parsedPayload.files['src/a/index.ts'].components[0].props[2].type, genericPropType);

  // 3. Execute the viewer script in a mock DOM VM to verify live rendering across L1/L2/L3 + Inspector
  const scriptMatches = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/g)];
  const viewerScript = scriptMatches[1][1];

  const elements = new Map();
  let resizeListeners = 0;

  function makeEl(id, attrs = {}) {
    const listeners = new Map();
    return {
      id,
      _html: '',
      textContent: '',
      value: '',
      scrollWidth: 800,
      scrollHeight: 600,
      attrs: { ...attrs },
      classList: { toggle() {} },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      addEventListener(evt, fn) { listeners.set(evt, fn); },
      querySelectorAll(sel) {
        if (sel === '.mod-card') {
          // Simulate all 3 cards in the SAME column (x === 0) to verify same-column SVG curving!
          return ['src/a', 'src/b', 'src/c'].map((m, idx) => ({
            getAttribute: () => m,
            getBoundingClientRect: () => ({ left: 20, top: 40 + idx * 120, width: 220, height: 90 }),
            onclick: null
          }));
        }
        return [];
      },
      getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; },
      get innerHTML() { return this._html; },
      set innerHTML(v) { this._html = String(v); }
    };
  }

  for (const id of ['repo-title', 'meta-info', 'stats-bar', 'canvas', 'inspector', 'search', 'reset-btn', 'topo-wrap', 'topo-svg']) {
    elements.set(id, makeEl(id));
  }
  const graphDataEl = makeEl('graph-data');
  graphDataEl.textContent = rawEmbedded;
  elements.set('graph-data', graphDataEl);

  const tabBtns = ['topology', 'blast', 'components'].map(v => makeEl('tab-' + v, { 'data-view': v }));
  const rafQueue = [];

  const sandbox = {
    document: {
      getElementById: id => elements.get(id) || null,
      querySelectorAll: sel => (sel === '.tab' ? tabBtns : [])
    },
    window: {
      addEventListener: (evt, fn) => {
        if (evt === 'resize') resizeListeners += 1;
      }
    },
    requestAnimationFrame: fn => rafQueue.push(fn),
    setTimeout,
    clearTimeout,
    console
  };

  vm.runInNewContext(viewerScript, sandbox);
  while (rafQueue.length > 0) rafQueue.shift()();

  // Check resize listener registered
  assert.ok(resizeListeners >= 1, 'window resize listener must be registered');

  // Check L1 stats bar detects 3-node cycle
  const statsHtml = elements.get('stats-bar').innerHTML;
  assert.ok(statsHtml.includes('1 处模块循环依赖'), `Expected 3-node cycle pill in stats bar, got: ${statsHtml}`);
  assert.ok(!statsHtml.includes('零模块循环依赖'));

  // Check L1 same-column SVG edges curve outward (both x1 and x2 on right edge 240, control points > 240)
  const svgHtml = elements.get('topo-svg').innerHTML;
  assert.ok(svgHtml.includes('M240,'), `Same-column edges should anchor on right edge x=240, got: ${svgHtml}`);
  assert.ok(!svgHtml.includes(' 20,'), 'Same-column edges must NOT cut across card to left edge x=20');

  // Switch to L2 Blast view
  tabBtns[1].onclick();
  const blastHtml = elements.get('canvas').innerHTML;
  assert.ok(!blastHtml.includes('<img src=x'), 'XSS payload must be escaped in L2');
  assert.ok(blastHtml.includes('Array&lt;string&gt; | Record&lt;string, unknown&gt;'), 'TS generics must be HTML-escaped in L2');
  assert.ok(!blastHtml.includes('$type'), 'synthetic $type must be filtered out in L2');
  assert.ok(blastHtml.includes('prop-chip mono variant'), 'double-quoted literal union must get variant class in L2');

  // Switch to L3 Components view
  tabBtns[2].onclick();
  const compHtml = elements.get('canvas').innerHTML;
  assert.ok(!compHtml.includes('<img src=x'), 'XSS payload must be escaped in L3');
  assert.ok(compHtml.includes('Alert&lt;Evil&gt;'), 'component name must be escaped in L3');
  assert.ok(!compHtml.includes('$type'), 'synthetic $type must be filtered out in L3');
  assert.ok(compHtml.includes('prop-chip variant mono">mode?: &quot;dark&quot; | &quot;light&quot;'), 'double-quoted literal union must be marked as variant in L3');
});

test('CLI scan_ts_graph.mjs runs end-to-end and preserves output file contracts + loadTypeScript Windows safety', () => {
  // loadTypeScript must work cleanly even if HOME env var is unset (Windows safety via os.homedir())
  const prevHome = process.env.HOME;
  delete process.env.HOME;
  try {
    assert.doesNotThrow(() => loadTypeScript(os.tmpdir()));
  } finally {
    if (prevHome !== undefined) process.env.HOME = prevHome;
  }

  const tmp = makeTempDir('ts-cli-e2e-');
  try {
    writeFiles(tmp, {
      'src/ui/Tag.tsx': `
export interface TagProps { tone?: "info" | "warn"; }
export function Tag({ tone }: TagProps) { return <span>{tone}</span>; }
`,
      'src/app/Main.tsx': `
import { Tag } from '../ui/Tag';
export function Main() { return <Tag tone="info" />; }
`
    });

    const stdout = execFileSync(process.execPath, [SCAN_SCRIPT, tmp], { encoding: 'utf8' });
    const summary = JSON.parse(stdout.trim());
    assert.equal(summary.ok, true);
    assert.equal(summary.scannedFiles, 2);
    assert.equal(summary.components, 2);

    const wikiDir = path.join(tmp, '.agents', 'wiki');
    const genDir = path.join(wikiDir, '_generated');
    for (const f of ['graph.json', 'MODULE_GRAPH.md', 'COMPONENT_INDEX.md', 'graph-viewer.html']) {
      assert.ok(fs.existsSync(path.join(genDir, f)), `Missing generated file: ${f}`);
    }
    for (const f of ['INDEX.md', 'SYSTEM_PATTERNS.md', 'PITFALLS.md']) {
      assert.ok(fs.existsSync(path.join(wikiDir, f)), `Missing template file: ${f}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('formatMdCode safely escapes pipes and backticks', () => {
  assert.equal(formatMdCode('a | b'), '`a \\| b`');
  assert.equal(formatMdCode('`btn-${Size}` | "solid"'), '`` `btn-${Size}` \\| "solid" ``');
});

test('serializeSafeJson escapes <, >, &, U+2028, and U+2029', () => {
  const raw = { a: '</script ><!--', b: 'x&y', c: 'line\u2028sep\u2029end' };
  const out = serializeSafeJson(raw);
  assert.ok(!out.includes('<'));
  assert.ok(!out.includes('>'));
  assert.ok(!out.includes('&'));
  assert.ok(!out.includes('\u2028'));
  assert.ok(!out.includes('\u2029'));
  assert.deepEqual(JSON.parse(out), raw);
});

test('loadTypeScript discovers typescript inside services/* and libs/* monorepo directories', () => {
  for (const ws of ['services', 'libs']) {
    const tmp = makeTempDir(`ts-load-${ws}-`);
    try {
      writeFiles(tmp, {
        [`${ws}/core/package.json`]: JSON.stringify({ name: `@acme/${ws}-core` }),
        [`${ws}/core/node_modules/typescript/package.json`]: JSON.stringify({ name: 'typescript', main: 'index.js' }),
        [`${ws}/core/node_modules/typescript/index.js`]: `module.exports = { version: 'mock-${ws}' };\n`
      });
      const loaded = loadTypeScript(tmp);
      assert.ok(loaded, `Expected loadTypeScript to discover typescript in ${ws}/*`);
      assert.equal(loaded.version, `mock-${ws}`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test('analyzeFileWithTS scopes cva variants per component, rejects .tsx constants/helpers, handles React.FC/extends/forward types/import type/Vue defineProps', () => {
  // Minimal deterministic mock of the TypeScript AST compiler API used by analyzeFileWithTS
  const K = {
    ExportKeyword: 1, DefaultKeyword: 2, ExtendsKeyword: 3, ImportKeyword: 4,
    ImportDeclaration: 10, ExportDeclaration: 11, InterfaceDeclaration: 12,
    TypeAliasDeclaration: 13, VariableStatement: 14, FunctionDeclaration: 15,
    ClassDeclaration: 16, EnumDeclaration: 17, ExportAssignment: 18,
    StringLiteral: 20, Identifier: 21, CallExpression: 22, ObjectLiteralExpression: 23,
    PropertyAssignment: 24, PropertySignature: 25, TypeLiteral: 26,
    IntersectionType: 27, TypeReference: 28, TypeQuery: 29, ParenthesizedType: 30,
    ArrowFunction: 31, FunctionExpression: 32, JsxElement: 33, JsxSelfClosingElement: 34,
    JsxFragment: 35, NamedImports: 36, NamespaceImport: 37, NamedExports: 38,
    NamespaceExport: 39, ArrayLiteralExpression: 40
  };
  const node = (kind, extra = {}, children = []) => ({
    kind,
    _children: children,
    getText() { return extra._text ?? extra.text ?? ''; },
    ...extra
  });
  const id = text => node(K.Identifier, { text, _text: text });
  const str = text => node(K.StringLiteral, { text, _text: `'${text}'` });
  const propSig = (name, typeText, optional = false) =>
    node(K.PropertySignature, { name: id(name), questionToken: optional ? {} : null, type: node(0, { _text: typeText }) });

  let currentStatements = [];
  const mockTs = {
    ScriptTarget: { Latest: 99 },
    ScriptKind: { TS: 3, TSX: 4 },
    SyntaxKind: K,
    createSourceFile() {
      return {
        _children: currentStatements,
        forEachChild(cb) { for (const s of currentStatements) cb(s); }
      };
    },
    forEachChild(n, cb) {
      if (!n) return;
      for (const c of n._children || []) cb(c);
    },
    isImportDeclaration: n => n?.kind === K.ImportDeclaration,
    isExportDeclaration: n => n?.kind === K.ExportDeclaration,
    isInterfaceDeclaration: n => n?.kind === K.InterfaceDeclaration,
    isTypeAliasDeclaration: n => n?.kind === K.TypeAliasDeclaration,
    isVariableStatement: n => n?.kind === K.VariableStatement,
    isFunctionDeclaration: n => n?.kind === K.FunctionDeclaration,
    isClassDeclaration: n => n?.kind === K.ClassDeclaration,
    isEnumDeclaration: n => n?.kind === K.EnumDeclaration,
    isExportAssignment: n => n?.kind === K.ExportAssignment,
    isStringLiteral: n => n?.kind === K.StringLiteral,
    isIdentifier: n => n?.kind === K.Identifier,
    isCallExpression: n => n?.kind === K.CallExpression,
    isObjectLiteralExpression: n => n?.kind === K.ObjectLiteralExpression,
    isPropertyAssignment: n => n?.kind === K.PropertyAssignment,
    isPropertySignature: n => n?.kind === K.PropertySignature,
    isTypeLiteralNode: n => n?.kind === K.TypeLiteral,
    isIntersectionTypeNode: n => n?.kind === K.IntersectionType,
    isTypeReferenceNode: n => n?.kind === K.TypeReference,
    isTypeQueryNode: n => n?.kind === K.TypeQuery,
    isParenthesizedTypeNode: n => n?.kind === K.ParenthesizedType,
    isArrowFunction: n => n?.kind === K.ArrowFunction,
    isFunctionExpression: n => n?.kind === K.FunctionExpression,
    isJsxElement: n => n?.kind === K.JsxElement,
    isJsxSelfClosingElement: n => n?.kind === K.JsxSelfClosingElement,
    isJsxFragment: n => n?.kind === K.JsxFragment,
    isNamedImports: n => n?.kind === K.NamedImports,
    isNamespaceImport: n => n?.kind === K.NamespaceImport,
    isNamedExports: n => n?.kind === K.NamedExports,
    isNamespaceExport: n => n?.kind === K.NamespaceExport,
    isArrayLiteralExpression: n => n?.kind === K.ArrayLiteralExpression
  };

  // Build synthetic .tsx AST:
  // - import type { T } from './types'
  // - import { helper } from './helper'
  // - type ForwardProps = BaseProps & { label: string }
  // - interface BaseProps { id: string }
  // - const buttonVariants = cva('btn', { variants: { intent: { primary: '', danger: '' } } })
  // - export const API_URL = 'https://api.example.com' (must NOT be a component!)
  // - export function PlainHelper() { return 1; } (must NOT be a component!)
  // - export function Button(props: ForwardProps) { buttonVariants(); return <button />; } (gets buttonVariants + ForwardProps + BaseProps)
  // - export const Badge: React.FC<{ count: number }> = () => <span /> (must NOT receive buttonVariants!)
  const cvaObj = node(K.ObjectLiteralExpression, {
    properties: [
      node(K.PropertyAssignment, {
        name: id('variants'),
        initializer: node(K.ObjectLiteralExpression, {
          properties: [
            node(K.PropertyAssignment, {
              name: id('intent'),
              initializer: node(K.ObjectLiteralExpression, {
                properties: [
                  node(K.PropertyAssignment, { name: id('primary') }),
                  node(K.PropertyAssignment, { name: id('danger') })
                ]
              })
            })
          ]
        })
      })
    ]
  });

  currentStatements = [
    node(K.ImportDeclaration, {
      moduleSpecifier: str('./types'),
      importClause: { isTypeOnly: true, namedBindings: node(K.NamedImports, { elements: [{ name: id('T'), isTypeOnly: false }] }) }
    }),
    node(K.ImportDeclaration, {
      moduleSpecifier: str('./helper'),
      importClause: { isTypeOnly: false, namedBindings: node(K.NamedImports, { elements: [{ name: id('helper'), isTypeOnly: false }] }) }
    }),
    node(K.TypeAliasDeclaration, {
      name: id('ForwardProps'),
      type: node(K.IntersectionType, {
        types: [
          node(K.TypeReference, { typeName: id('BaseProps') }),
          node(K.TypeLiteral, { members: [propSig('label', 'string')] })
        ]
      })
    }),
    node(K.InterfaceDeclaration, {
      name: id('BaseProps'),
      members: [propSig('id', 'string')]
    }),
    node(K.VariableStatement, {
      declarationList: {
        declarations: [{
          name: id('buttonVariants'),
          initializer: node(K.CallExpression, { expression: id('cva'), arguments: [str('btn'), cvaObj] })
        }]
      }
    }),
    node(K.VariableStatement, {
      modifiers: [{ kind: K.ExportKeyword }],
      declarationList: { declarations: [{ name: id('API_URL'), initializer: str('https://api.example.com') }] }
    }),
    node(K.FunctionDeclaration, {
      modifiers: [{ kind: K.ExportKeyword }],
      name: id('PlainHelper'),
      parameters: []
    }),
    node(K.FunctionDeclaration, {
      modifiers: [{ kind: K.ExportKeyword }],
      name: id('Button'),
      parameters: [{ type: node(K.TypeReference, { typeName: id('ForwardProps') }) }]
    }, [id('buttonVariants'), node(K.JsxSelfClosingElement)]),
    node(K.VariableStatement, {
      modifiers: [{ kind: K.ExportKeyword }],
      declarationList: {
        declarations: [{
          name: id('Badge'),
          type: node(K.TypeReference, {
            typeName: id('React.FC'),
            typeArguments: [node(K.TypeLiteral, { members: [propSig('count', 'number')] })]
          }),
          initializer: node(K.ArrowFunction, { parameters: [] }, [node(K.JsxSelfClosingElement)])
        }]
      }
    })
  ];

  const tsxResult = analyzeFileWithTS('/repo/src/ui/Buttons.tsx', '', mockTs);
  assert.deepEqual(tsxResult.runtimeImports, ['./helper']);
  assert.deepEqual(tsxResult.typeOnlyImports, ['./types']);
  const names = tsxResult.components.map(c => c.name);
  assert.deepEqual(names, ['Button', 'Badge']);
  assert.ok(tsxResult.exports.includes('API_URL'));
  assert.ok(tsxResult.exports.includes('PlainHelper'));

  const buttonComp = tsxResult.components.find(c => c.name === 'Button');
  assert.ok(buttonComp.props.some(p => p.name === 'label'), 'own prop resolved');
  assert.ok(buttonComp.props.some(p => p.name === 'id'), 'forward-referenced BaseProps resolved');
  assert.ok(buttonComp.props.some(p => p.name === 'intent' && p.type === "'primary' | 'danger'"), 'cva variant attached to Button');

  const badgeComp = tsxResult.components.find(c => c.name === 'Badge');
  assert.ok(badgeComp.props.some(p => p.name === 'count'), 'React.FC inline prop resolved');
  assert.ok(!badgeComp.props.some(p => p.name === 'intent'), 'buttonVariants must NOT leak onto unrelated Badge component');

  // Verify Vue <script setup> defineProps ignores unrelated internal interfaces in AST mode
  currentStatements = [
    node(K.InterfaceDeclaration, {
      name: id('InternalApiShape'),
      members: [propSig('secret', 'string')]
    }),
    node(K.VariableStatement, {
      declarationList: {
        declarations: [{
          name: id('props'),
          initializer: node(K.CallExpression, {
            expression: id('defineProps'),
            typeArguments: [node(K.TypeLiteral, { members: [propSig('tone', "'ok' | 'err'", true)] })],
            arguments: []
          })
        }]
      }
    }, [node(K.CallExpression, {
      expression: id('defineProps'),
      typeArguments: [node(K.TypeLiteral, { members: [propSig('tone', "'ok' | 'err'", true)] })],
      arguments: []
    })])
  ];
  const vueResult = analyzeFileWithTS('/repo/src/ui/StatusPill.vue', '<script setup lang="ts"></script>', mockTs);
  assert.equal(vueResult.components.length, 1);
  assert.equal(vueResult.components[0].name, 'StatusPill');
  assert.deepEqual(vueResult.components[0].props.map(p => p.name), ['tone']);
});

