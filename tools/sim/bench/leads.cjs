/* Leads of the AI at team preview, and what every lead pair is worth.
 * node tools/sim/bench/leads.cjs preview [--ai <ai.js>] [--team 0] [--opps 100]     leads chosen, share of two-support leads
 * node tools/sim/bench/leads.cjs table [--ai <ai.js>] [--teams 0,3,..] [--mode fast|smart] [--opps 40] [--games 4] [--seed 1] [--from 0] [--out f.json]
 * table: every lead pair forced in turn (the AI picks the back) against the same opponents and seeds. Team numbers are
 * indexes of lib.topTeams(). The best pair of a table is a little lucky (picked out of 15): check it with new seeds. */
'use strict';
const { isMainThread, parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const L = require('./lib.cjs');

function preview(A, B, seed) {
  const b = new PS.Battle({ formatid: L.FORMAT, seed: VGCAI.gameSeed(seed) });
  b.setPlayer('p1', { name: 'A', team: A }); b.setPlayer('p2', { name: 'B', team: B });
  return VGCAI.chooseTeam(b, b.sides[0], VGCAI.rngFrom(seed * 7919 + 17)).slice(5).split(',').map(x => +x - 1);
}
if (isMainThread) main(); else {
  L.load(workerData.ai);
  const T = L.topTeams(), S = new Map(), sets = i => { if (!S.has(i)) S.set(i, VGCSim.toSets(T[i].text)); return S.get(i); };
  parentPort.on('message', j => {
    if (!j) process.exit(0);
    if (j.pv) return parentPort.postMessage(preview(sets(j.a), sets(j.b), j.seed));
    try {
      const g = VGCSim.playOne(sets(j.a), sets(j.b), j.seed, ['A', 'B'], false, workerData.mode === 'smart' ? {} : { mode: 'heuristic' }, [j.l ? { lead: j.l } : null, null]);
      parentPort.postMessage({ w: g.winner === 0 ? 1 : g.winner < 0 ? 0.5 : 0, fb: g.errors.length });
    } catch (e) { parentPort.postMessage({ crash: 1 }); }
  });
}
async function main() {
  const T = L.topTeams(), ai = L.arg('ai'), cmd = process.argv[2];
  const mv = t => t.text.split('\n\n').map(p => p.split('\n').filter(x => x.startsWith('- ')).map(x => x.slice(2)));
  const names = t => t.text.split('\n\n').map(p => p.split('\n')[0].split(' @ ')[0]);
  const top = (c, n, k) => Object.entries(c).sort((a, b) => b[1] - a[1]).slice(0, k).forEach(([x, v]) => console.log((100 * v / n).toFixed(1).padStart(6) + '%  ' + x));
  if (cmd === 'preview') {
    const team = +L.arg('team', 0), opps = +L.arg('opps', 100), jobs = [];
    for (let i = 0; i < T.length && jobs.length < opps * 5; i++) if (i !== team) for (let s = 1; s <= 5; s++) jobs.push({ pv: 1, k: 'one', a: team, b: i, seed: s });
    T.forEach((t, i) => { if (mv(t).filter(L.isSupport).length >= 2) for (let s = 1; s <= 5; s++) jobs.push({ pv: 1, k: 'all', a: i, b: (i * 37 + 11 + s * 53) % T.length, seed: s }); });
    const one = {}, two = {}; let n1 = 0, n2 = 0, d = 0;
    await L.pool(__filename, { ai }, jobs, (r, j) => {
      const nm = names(T[j.a]), key = r.slice(0, 2).map(x => nm[x]).sort().join(' + ');
      if (j.k === 'one') { n1++; one[key] = (one[key] || 0) + 1; return; }
      n2++; const m = mv(T[j.a]);
      if (r.slice(0, 2).every(x => L.isSupport(m[x]))) { d++; two[key] = (two[key] || 0) + 1; }
    });
    console.log(`${T[team].who}: ${n1} previews`); top(one, n1, 8);
    console.log(`teams with two or more supports: ${n2} previews, two supports in the lead ${(100 * d / n2).toFixed(1)}%`); top(two, n2, 10);
    return;
  }
  const teams = String(L.arg('teams', '0')).split(',').map(Number), opps = +L.arg('opps', 40), games = +L.arg('games', 4), seed = +L.arg('seed', 1), from = +L.arg('from', 0);
  const jobs = [], R = {}; let crash = 0, fb = 0; const t0 = Date.now();
  for (const a of teams) {
    const n = names(T[a]).length, pairs = [null];
    for (let x = 0; x < n; x++) for (let y = x + 1; y < n; y++) pairs.push([x, y]);
    for (const l of pairs) for (let o = 0, c = 0; c < opps && o < T.length; o++) { const b = (from + o) % T.length; if (b === a) continue; c++; for (let g = 0; g < games; g++) jobs.push({ a, b, l, seed: seed + g }); }
  }
  await L.pool(__filename, { ai, mode: L.arg('mode', 'fast') }, jobs, (r, j) => {
    if (r.crash) { crash++; return; }
    const k = j.a + '|' + (j.l ? j.l.join(',') : 'ai'), x = R[k] || (R[k] = { n: 0, w: 0 }); x.n++; x.w += r.w; fb += r.fb;
  });
  console.log(`games ${jobs.length}, crashed ${crash}, fallbacks ${fb}, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
  for (const a of teams) {
    const nm = names(T[a]);
    console.log(`\n#${a} ${T[a].who}: ${nm.join(', ')}`);
    Object.entries(R).filter(([k]) => k.startsWith(a + '|')).map(([k, x]) => [k.split('|')[1], 100 * x.w / x.n, x.n]).sort((p, q) => q[1] - p[1])
      .forEach(([k, w, n]) => console.log(w.toFixed(1).padStart(6) + '% ' + n + '  ' + (k === 'ai' ? '(AI choice)' : k.split(',').map(i => nm[i]).join(' + '))));
  }
  const out = L.arg('out'); if (out) fs.writeFileSync(out, JSON.stringify(R));
}
