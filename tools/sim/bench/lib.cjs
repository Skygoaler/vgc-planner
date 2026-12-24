/* Shared by the bench scripts (Node, development only): the simulator, the top teams of data/meta.json, a thread pool. */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const { Worker } = require('worker_threads');
const ROOT = path.resolve(__dirname, '..', '..', '..');
const FORMAT = 'gen9championsvgc2026regmd';
const STL = ['HP', 'Atk', 'Def', 'SpA', 'SpD', 'Spe'];

exports.ROOT = ROOT; exports.FORMAT = FORMAT;
exports.arg = (name, def) => { const i = process.argv.indexOf('--' + name); if (i < 0) return def; const v = process.argv[i + 1]; return v === undefined || v.startsWith('--') ? true : v; };

/* loads showdown-sim.js, the given ai.js and runner.js: globals PS, VGCAI, VGCSim */
exports.load = aiPath => {
  for (const f of [ROOT + '/tools/sim/showdown-sim.js', aiPath || ROOT + '/tools/sim/ai.js', ROOT + '/tools/sim/runner.js']) vm.runInThisContext(fs.readFileSync(f, 'utf8'), { filename: f });
};

/* distinct top teams as Showdown text (spreads from data/sets.json, else a plain attacker's), best first: [{ who, text }] */
/* same rule as spreadFor in index.html: the published spread that fits the moves (physical or special set) */
function spreadFor(d, mv, moves) {
  if (!d) return null;
  const n = c => (mv || []).filter(id => moves[id] && moves[id][2] === c).length, ph = n('Ph'), sc = n('Sp');
  const k = ph && !sc ? 'ph' : sc && !ph ? 'sc' : '';
  if (!k) return d;
  if (d[k]) return d[k];
  const use = k === 'ph' ? 1 : 3;
  return d.sp[4 - use] > 8 && d.sp[use] <= 8 ? null : d;
}
exports.spreadFor = spreadFor;
const J = f => JSON.parse(fs.readFileSync(ROOT + '/data/' + f, 'utf8'));
let DATA = null;
const data = exports.data = () => DATA || (DATA = { meta: J('meta.json'), champ: J('champions.json'), SETS: J('sets.json').species });
/* one set of a top team as Showdown text ('' when the species is unknown) */
const setText = exports.setText = o => {
  const { champ, SETS } = data(), s = champ.species[o.id]; if (!s) return '';
  const b = s[8] ? champ.species[s[8]] || s : s, d = spreadFor(SETS[s[8] || o.id], o.mv, champ.moves);
  let sp, nat;
  if (d && d.sp && d.sp.length === 6) { sp = d.sp.map(v => +v || 0); nat = d.nat; }
  else { const phys = b[2][1] >= b[2][3]; sp = phys ? [2, 32, 0, 0, 0, 32] : [2, 0, 0, 32, 0, 32]; nat = phys ? 'Jolly' : 'Timid'; }
  const ab = o.ab && b[3].includes(o.ab) ? o.ab : b[3][0];
  return [b[0] + (o.item ? ' @ ' + o.item : ''), 'Ability: ' + ab, 'Level: 50', 'EVs: ' + sp.map((v, i) => v ? v + ' ' + STL[i] : '').filter(Boolean).join(' / '), (o.nat || nat || 'Serious') + ' Nature']
    .concat((o.mv || []).filter(id => champ.moves[id]).map(id => '- ' + champ.moves[id][0])).join('\n');
};
exports.topTeams = () => {
  const { meta } = data();
  const seen = new Set(), out = [];
  for (const t of meta.teams) {
    const key = t.sets.map(o => o.id).sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    const text = t.sets.map(setText).filter(Boolean).join('\n\n');
    out.push({ who: t.who, text });
  }
  return out;
};

/* runs jobs on threads of `file` (its worker branch answers each message with one result); onResult(result, job) */
exports.pool = (file, workerData, jobs, onResult, workers) => new Promise((ok, no) => {
  let next = 0, alive = 0;
  const n = Math.min(workers || 12, jobs.length);
  if (!n) return ok();
  for (let w = 0; w < n; w++) {
    alive++;
    let cur = null;
    const k = new Worker(file, { workerData });
    const feed = () => { cur = jobs[next++] || null; k.postMessage(cur); };
    k.on('message', r => { onResult(r, cur); feed(); });
    k.on('error', no);
    k.on('exit', () => { if (!--alive) ok(); });
    feed();
  }
});

/* support moves; a "support" here is a set with at least two of them (a rough count, for the metrics only) */
const SUP = new Set(['tailwind', 'trickroom', 'followme', 'ragepowder', 'helpinghand', 'fakeout', 'reflect', 'lightscreen', 'auroraveil', 'thunderwave', 'icywind', 'electroweb', 'willowisp', 'encore', 'taunt', 'spore', 'sleeppowder', 'wideguard', 'partingshot', 'raindance', 'sunnyday', 'perishsong', 'lifedew', 'healpulse', 'coaching', 'snarl', 'nuzzle', 'snowscape', 'quash', 'allyswitch', 'yawn', 'imprison', 'haze']);
exports.isSupport = moves => moves.filter(m => SUP.has(String(m).toLowerCase().replace(/[^a-z0-9]/g, ''))).length >= 2;
