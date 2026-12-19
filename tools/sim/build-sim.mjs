// Builds tools/sim/showdown-sim.js: the Pokemon Showdown battle simulator (MIT) as one browser script,
// with only the data the Champions format needs (base gen 9 + mod champions, no learnsets).
//
//   node tools/sim/build-sim.mjs            (downloads the pinned commit into tools/.cache/showdown if missing)
//   node tools/sim/build-sim.mjs --src <dir> (use another Showdown checkout)
//
// Development only: Node.js is needed to build, never to run the app.
// Output: a global `PS` with { Battle, Dex, Teams, PRNG, toID, COMMIT }.
import { existsSync, mkdirSync, readdirSync, writeFileSync, copyFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

export const COMMIT = '71f3f3178ae50583272f9686a29c6c3a877f3e6f'; // smogon/pokemon-showdown master, 2026-12-16

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const argSrc = process.argv.indexOf('--src');
let src = argSrc > 0 ? path.resolve(process.argv[argSrc + 1]) : path.join(root, 'tools', '.cache', 'showdown', `pokemon-showdown-${COMMIT}`);

if (!existsSync(src)) {
  const dir = path.dirname(src);
  mkdirSync(dir, { recursive: true });
  const tgz = path.join(dir, `ps-${COMMIT}.tar.gz`);
  console.log(`download Showdown ${COMMIT}...`);
  const res = await fetch(`https://codeload.github.com/smogon/pokemon-showdown/tar.gz/${COMMIT}`);
  if (!res.ok) throw new Error(`download failed: ${res.status}`);
  writeFileSync(tgz, Buffer.from(await res.arrayBuffer()));
  execFileSync('tar', ['xzf', tgz, '-C', dir], { stdio: 'inherit' });
}
const fwd = p => p.split(path.sep).join('/');
const S = fwd(src);

// Data modules reachable through Showdown's dynamic require(), keyed by the virtual path the sim asks for.
const DATA = ['abilities', 'aliases', 'conditions', 'formats-data', 'items', 'moves', 'natures', 'pokedex', 'rulesets', 'scripts', 'typechart'];
const MOD = 'champions';
const modFiles = readdirSync(path.join(src, 'data', 'mods', MOD)).filter(f => f.endsWith('.ts') && f !== 'learnsets.ts').map(f => f.slice(0, -3));
const mods = readdirSync(path.join(src, 'data', 'mods')).filter(d => statSync(path.join(src, 'data', 'mods', d)).isDirectory());
const entries = [
  ...DATA.map(f => [`/ps/data/${f}`, `${S}/data/${f}.ts`]),
  ...modFiles.map(f => [`/ps/data/mods/${MOD}/${f}`, `${S}/data/mods/${MOD}/${f}.ts`]),
  ['/ps/config/formats', `${S}/config/formats.ts`],
];

const entry = `
${entries.map(([, file], i) => `import * as m${i} from ${JSON.stringify(file)};`).join('\n')}
const map = {${entries.map(([key], i) => `${JSON.stringify(key)}: m${i}`).join(', ')}};
globalThis.__psModules = map;
export { Battle } from ${JSON.stringify(S + '/sim/battle.ts')};
export { Dex, toID } from ${JSON.stringify(S + '/sim/dex.ts')};
export { Teams } from ${JSON.stringify(S + '/sim/teams.ts')};
export { PRNG } from ${JSON.stringify(S + '/sim/prng.ts')};
export const COMMIT = ${JSON.stringify(COMMIT)};
`;

// Dynamic require: look the path up in the static map; unknown paths behave like a missing module.
const banner = `/* Pokemon Showdown battle simulator, commit ${COMMIT} (MIT License, see LICENSE-showdown.txt).
   Bundled for the browser by tools/sim/build-sim.mjs: base gen 9 data + mod ${MOD}, no learnsets. */
var require = function (p) {
  var k = String(p).replace(/\\\\/g, '/').replace(/\\.(ts|js)$/, '');
  var parts = []; k.split('/').forEach(function (s) { if (!s || s === '.') return; if (s === '..') parts.pop(); else parts.push(s); }); k = '/' + parts.join('/');
  var m = globalThis.__psModules && globalThis.__psModules[k];
  if (m) return m;
  var e = new Error('Cannot find module ' + p); e.code = 'MODULE_NOT_FOUND'; throw e;
};`;

const shims = {
  fs: `export function readdirSync() { return ${JSON.stringify(mods)}; }
       export function existsSync() { return false; }
       export default { readdirSync, existsSync };`,
  path: `function norm(p) { const out = []; for (const s of p.split('/')) { if (!s || s === '.') continue; if (s === '..') out.pop(); else out.push(s); } return '/' + out.join('/'); }
         export function resolve(...a) { let p = ''; for (const x of a) { const s = String(x).replace(/\\\\/g, '/'); p = s.startsWith('/') ? s : p + '/' + s; } return norm(p); }
         export function join(...a) { return norm(a.join('/')); }
         export function dirname(p) { return norm(p + '/..'); }
         export function basename(p) { return String(p).split('/').pop(); }
         export const sep = '/';
         export default { resolve, join, dirname, basename, sep };`,
  'node:crypto': `export default globalThis.crypto;`,
  'node:util': `export function isDeepStrictEqual(a, b) {
      if (a === b) return true;
      if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return Number.isNaN(a) && Number.isNaN(b);
      if (Array.isArray(a) !== Array.isArray(b)) return false;
      const ka = Object.keys(a), kb = Object.keys(b);
      if (ka.length !== kb.length) return false;
      return ka.every(k => Object.prototype.hasOwnProperty.call(b, k) && isDeepStrictEqual(a[k], b[k]));
    }
    export default { isDeepStrictEqual };`,
};

const out = path.join(here, 'showdown-sim.js');
const result = await esbuild.build({
  stdin: { contents: entry, resolveDir: here, sourcefile: 'entry.js', loader: 'js' },
  bundle: true,
  format: 'iife',
  globalName: 'PS',
  platform: 'browser',
  target: 'es2020',
  minify: true,
  keepNames: true, // State.serializeBattle writes refs as [ClassName:...]: minified names break Battle.fromJSON
  legalComments: 'none',
  banner: { js: banner },
  define: { __dirname: '"/ps/sim"', 'process.env.NODE_ENV': '"production"' },
  nodePaths: [path.join(here, 'node_modules')],
  logLevel: 'warning',
  logOverride: { 'unsupported-require-call': 'silent', 'require-resolve-not-external': 'silent' },
  plugins: [{
    name: 'node-shims',
    setup(b) {
      b.onResolve({ filter: /^(fs|path|node:crypto|node:util)$/ }, a => ({ path: a.path, namespace: 'shim' }));
      b.onLoad({ filter: /.*/, namespace: 'shim' }, a => ({ contents: shims[a.path], loader: 'js' }));
      // Dynamic require() with a template or a variable: esbuild would bundle every matching file.
      // Route them to the runtime lookup in the banner instead.
      b.onLoad({ filter: /[\\/]sim[\\/](dex|dex-formats|dex-text|teams)\.ts$/ }, async a => {
        const { readFile } = await import('node:fs/promises');
        let code = await readFile(a.path, 'utf8');
        code = code.replace(/\brequire\.resolve\(/g, 'globalThis.require(').replace(/\brequire\((?=[`a-zA-Z_])/g, 'globalThis.require(');
        return { contents: code, loader: 'ts' };
      });
      // Server-only modules that the formats file may reference: not used in battle.
      b.onResolve({ filter: /\/(server|lib\/(fs|net|process-manager|repl|sql|postgres))(\/|\.ts$|$)/ }, a => ({ path: a.path, namespace: 'empty' }));
      b.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({ contents: 'export default {};', loader: 'js' }));
    },
  }],
  outfile: out,
  metafile: true,
});
copyFileSync(path.join(src, 'LICENSE'), path.join(here, 'LICENSE-showdown.txt'));
const kb = Math.round(statSync(out).size / 1024);
console.log(`wrote ${fwd(path.relative(root, out))} (${kb} KB), mods listed: ${mods.length}, data modules: ${entries.length}`);
if (result.warnings.length) console.log(`${result.warnings.length} warnings`);
