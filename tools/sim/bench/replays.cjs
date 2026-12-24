/* The AI against real players: public Showdown replays of the format (best of three, open team sheets).
 * node tools/sim/bench/replays.cjs --get 100          downloads up to 100 replays not yet in tools/.cache/replays (slowly, stops at the first error)
 * node tools/sim/bench/replays.cjs [--ai <ai.js>] [--max 120] [--workers 6]
 *   preview: how many of the player's four, and of the lead pair, the AI would have chosen from the same two team sheets
 *   backs:   how well the AI guesses the back (foeBacks) once it has seen the lead; score = mean of -log(probability), lower is better
 * The players are of every level: agreeing with them is a check against habits no player has, not a target. The sheets have no
 * SP: the spreads are those of data/sets.json. Names of the players are never printed. */
'use strict';
const { isMainThread, parentPort, workerData } = require('worker_threads');
const fs = require('fs'), L = require('./lib.cjs');
const DIR = L.ROOT + '/tools/.cache/replays/', FMT = 'gen9championsvgc2026regmdbo3', K = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
const id = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const wait = ms => new Promise(r => setTimeout(r, ms));

async function get(n) {
  fs.mkdirSync(DIR, { recursive: true });
  for (let page = 1, got = 0; page <= 5 && got < n; page++) {
    const r = await fetch(`https://replay.pokemonshowdown.com/search.json?format=${FMT}&page=${page}`);
    if (!r.ok) return console.log('search', r.status);
    for (const x of await r.json()) {
      if (got >= n || !/^[a-z0-9-]+$/.test(x.id) || fs.existsSync(DIR + x.id + '.json')) continue;
      await wait(700);
      const g = await fetch('https://replay.pokemonshowdown.com/' + x.id + '.json');
      if (!g.ok) return console.log('replay', g.status);
      fs.writeFileSync(DIR + x.id + '.json', await g.text()); got++;
    }
    console.log('page', page, 'new replays', got);
  }
}
/* [{ team: '...' , seen: [names in order of entry], lead: 2 }, ...] for the two sides */
function read(file) {
  const j = JSON.parse(fs.readFileSync(DIR + file, 'utf8')), P = [{ seen: [] }, { seen: [] }];
  for (const l of j.log.split('\n')) {
    const c = l.split('|'), s = /^p[12]/.test(c[2] || '') ? +c[2][1] - 1 : -1;
    if (s < 0) continue;
    if (c[1] === 'showteam') P[s].team = c.slice(3).join('|');
    else if (c[1] === 'switch' || c[1] === 'drag') P[s].seen.push(c[3].split(',')[0]);
  }
  return P;
}
const cases = () => fs.readdirSync(DIR).sort().flatMap(f => { const P = read(f); return P[0].team && P[1].team ? [0, 1].map(s => ({ f, s, P })) : []; });

let champ, SETS;
function team(text) {
  return text.split(']').filter(Boolean).map(x => {
    const c = x.split('|'), sp = c[1] || c[0], mv = c[4].split(',').map(id), d = L.spreadFor(SETS[id(sp)], mv, champ.moves);
    const n = k => mv.filter(m => champ.moves[m] && champ.moves[m][2] === k).length, e = d ? d.sp : n('Ph') >= n('Sp') ? [2, 32, 0, 0, 0, 32] : [2, 0, 0, 32, 0, 32];
    return { name: sp, species: sp, item: c[2], ability: c[3], moves: mv, nature: c[5] || (d && d.nat) || 'Serious', evs: Object.fromEntries(K.map((k, i) => [k, +e[i] || 0])), ivs: Object.fromEntries(K.map(k => [k, 31])), level: 50 };
  });
}
function one(c, i) {
  const t = c.P.map(p => team(p.team)), b = new PS.Battle({ formatid: L.FORMAT, seed: [1, 2, 3, 4] });
  b.setPlayer('p1', { name: 'A', team: t[0] }); b.setPlayer('p2', { name: 'B', team: t[1] });
  const base = x => id(b.dex.species.get(x).baseSpecies), idx = x => { const k = t[c.s].findIndex(q => id(q.species) === id(x)); return k >= 0 ? k : t[c.s].findIndex(q => base(q.species) === base(x)); };
  const seen = [...new Set(c.P[c.s].seen.map(idx))], lead = seen.slice(0, 2);
  if (seen.includes(-1) || seen.length < 2 || seen.length > 4) return null;
  const pick = VGCAI.chooseTeam(b, b.sides[c.s], VGCAI.rngFrom(i + 1)).slice(5).split(',').map(x => +x - 1);
  const out = { all: seen.length === 4, four: pick.filter(x => seen.includes(x)).length, lead: pick.slice(0, 2).filter(x => lead.includes(x)).length };
  if (VGCAI.foeBacks && seen.length > 2) {
    const mine = 'team 1, 2, 3, 4', his = 'team ' + lead.concat([0, 1, 2, 3, 4, 5].filter(x => !lead.includes(x)).slice(0, 2)).map(x => x + 1).join(', ');
    b.choose(c.s ? 'p1' : 'p2', mine); b.choose(c.s ? 'p2' : 'p1', his);
    const l = VGCAI.foeBacks(b, b.sides[1 - c.s]), back = seen.slice(2), ok = o => back.every(x => o.back.includes(x));
    out.p = l.filter(ok).reduce((s, o) => s + o.w, 0); out.even = l.filter(ok).length / l.length; out.rank = l.findIndex(ok);
  }
  return out;
}
async function main() {
  const n = L.arg('get'); if (n) return get(+n || 50);
  const all = cases(), max = +L.arg('max', 0) || all.length, step = all.length / Math.min(max, all.length), jobs = [];
  for (let i = 0; i < Math.min(max, all.length); i++) jobs.push({ i: Math.floor(i * step) });
  const R = [];
  await L.pool(__filename, { ai: L.arg('ai') }, jobs, r => { if (r) R.push(r); }, +L.arg('workers', 6));
  const F = R.filter(r => r.all), G = R.filter(r => r.p), pct = (a, b) => (100 * a / b).toFixed(0) + '%', mean = (l, f) => l.reduce((t, x) => t + f(x), 0) / l.length;
  console.log(`${R.length} previews, ${F.length} with all four seen`);
  console.log(`four:  ${mean(F, r => r.four).toFixed(2)} of 4 in common (by chance 2.67), the same four ${pct(F.filter(r => r.four === 4).length, F.length)} (7%)`);
  console.log(`lead:  ${mean(R, r => r.lead).toFixed(2)} of 2 in common (by chance 0.67), the same pair ${pct(R.filter(r => r.lead === 2).length, R.length)} (7%)`);
  if (G.length) { const H = G.filter(r => r.all); console.log(`backs: score ${mean(G, r => -Math.log(r.p)).toFixed(3)} (by chance ${mean(G, r => -Math.log(r.even)).toFixed(3)}); first guess ${pct(H.filter(r => r.rank === 0).length, H.length)} (17%), first three ${pct(H.filter(r => r.rank < 3).length, H.length)} (50%)`); }
}
if (isMainThread) main(); else {
  L.load(workerData.ai);
  champ = JSON.parse(fs.readFileSync(L.ROOT + '/data/champions.json', 'utf8')); SETS = JSON.parse(fs.readFileSync(L.ROOT + '/data/sets.json', 'utf8')).species;
  const all = cases();
  parentPort.on('message', j => { if (!j) process.exit(0); let r = null; try { r = one(all[j.i], j.i); } catch (e) { r = null; } parentPort.postMessage(r); });
}
