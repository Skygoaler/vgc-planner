/* A/B harness: new ai.js against an older copy, top-team pairs of data/meta.json at swapped sides.
 * node tools/sim/bench/ab.cjs --old <copy of ai.js> --new tools/sim/ai.js --ai fast|smart --pairs 50 --games 20 [--seed 1] [--workers 14]
 *      [--check] [--teams <move or ability ids, comma separated>] [--mix] [--out result.json]
 * --check: compares the battle state before and after every choice (the AI must not change the game).
 * --teams: only top teams with one of those moves / abilities; --mix: those teams against any top team.
 * Behaviour metrics come from metrics.cjs (choices and log); DBG=<moveid> prints the log around wasted uses.
 * Each pair (a, b): `games` games with NEW on side 1 (team a) and OLD on side 2 (team b), then the same seeds with
 * NEW on team b / side 2 and OLD on team a / side 1. Reports NEW win rate, crashes, fallbacks, state checks, behaviour. */
'use strict';
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.resolve(__dirname, '..', '..', '..'); // project folder

function arg(name, def) { const i = process.argv.indexOf('--' + name); if (i < 0) return def; const v = process.argv[i + 1]; return (v === undefined || v.startsWith('--')) ? true : v; }

if (isMainThread) {
  const oldPath = arg('old'), newPath = arg('new');
  const mode = arg('ai', 'fast'), P = +arg('pairs', 50), G = +arg('games', 20), seed0 = +arg('seed', 1);
  const W = +arg('workers', 14), check = !!arg('check', false), filter = arg('teams', 'all');
  const meta = JSON.parse(fs.readFileSync(ROOT + '/data/meta.json', 'utf8'));
  const champ = JSON.parse(fs.readFileSync(ROOT + '/data/champions.json', 'utf8'));
  const SETS = JSON.parse(fs.readFileSync(ROOT + '/data/sets.json', 'utf8')).species;
  const STL = ['HP', 'Atk', 'Def', 'SpA', 'SpD', 'Spe'];
  const toText = t => t.sets.map(o => {
    const s = champ.species[o.id]; if (!s) return '';
    const b = s[8] ? champ.species[s[8]] || s : s, bid = s[8] || o.id;
    const d = SETS[bid];
    let sp, nat;
    if (d && d.sp && d.sp.length === 6) { sp = d.sp.map(v => +v || 0); nat = d.nat; }
    else { const phys = b[2][1] >= b[2][3]; sp = phys ? [2, 32, 0, 0, 0, 32] : [2, 0, 0, 32, 0, 32]; nat = phys ? 'Jolly' : 'Timid'; }
    const ab = o.ab && b[3].includes(o.ab) ? o.ab : b[3][0];
    const L = [b[0] + (o.item ? ' @ ' + o.item : ''), 'Ability: ' + ab, 'Level: 50'];
    const ev = sp.map((v, i) => v ? v + ' ' + STL[i] : '').filter(Boolean); if (ev.length) L.push('EVs: ' + ev.join(' / '));
    L.push((nat || 'Serious') + ' Nature');
    for (const id of o.mv || []) { const m = champ.moves[id]; if (m) L.push('- ' + m[0]); }
    return L.join('\n');
  }).filter(Boolean).join('\n\n');
  const seen = new Set(), teams = [];
  for (const t of meta.teams) { const k = t.sets.map(o => o.id).sort().join('|'); if (seen.has(k)) continue; seen.add(k); teams.push({ who: t.who, text: toText(t), t }); }
  let pool = teams;
  if (filter !== 'all') {
    const ids = String(filter).split(',');
    pool = teams.filter(x => x.t.sets.some(o => ids.some(id => (o.mv || []).includes(id) || o.ab && o.ab.toLowerCase().replace(/[^a-z]/g, '') === id)));
  }
  const D = pool.length, mix = !!arg('mix', false);
  const pairs = [];
  for (let i = 0; pairs.length < P && i < P * 10; i++) {
    const a = (i * 37 + 3) % D, b = (a + 1 + (i * 53 + 7) % (D - 1)) % D;
    if (mix) { const tb = teams[(i * 61 + 11) % teams.length]; const ta = pool[i % D]; if (ta !== tb) pairs.push([ta, tb]); } else if (a !== b) pairs.push([pool[a], pool[b]]);
  }
  const jobs = [];
  pairs.forEach(([ta, tb], pi) => { const a = teams.indexOf(ta), b = teams.indexOf(tb); { for (let o = 0; o < 2; o++) for (let g = 0; g < G; g++) jobs.push({ pi, a, b, o, seed: seed0 + g }); } });
  console.log(`teams ${D} (of ${teams.length}), pairs ${pairs.length}, games ${jobs.length}, ai ${mode}, workers ${W}`);
  const tot = { n: 0, newW: 0, oldW: 0, ties: 0, crashed: 0, fb: [0, 0], checks: 0, diffs: 0, diffEx: [], turns: 0, m: [{}, {}], errs: [] };
  let next = 0, done = 0, alive = 0;
  const t0 = Date.now();
  const texts = teams.map(x => x.text);
  for (let w = 0; w < Math.min(W, jobs.length); w++) {
    alive++;
    const wk = new Worker(__filename, { workerData: { oldPath, newPath, mode, check, texts } });
    // a worker plays all the games of a pair: the lead trials of a match-up are then made once
    const mine = [];
    const feed = () => { if (!mine.length && next < jobs.length) { const pi = jobs[next].pi; while (next < jobs.length && jobs[next].pi === pi) mine.push(jobs[next++]); } wk.postMessage(mine.length ? mine.shift() : null); };
    wk.on('message', r => {
      done++;
      if (r.crashed) { tot.crashed++; if (tot.errs.length < 5) tot.errs.push(r.crashed); }
      else {
        tot.n++; tot.turns += r.turns;
        if (r.newWon === 1) tot.newW++; else if (r.newWon === 0) tot.oldW++; else tot.ties++;
        tot.fb[0] += r.fb[0]; tot.fb[1] += r.fb[1];
        if (r.fbEx && tot.errs.length < 8) tot.errs.push(r.fbEx);
        tot.checks += r.checks; tot.diffs += r.diffs; if (r.diffEx && tot.diffEx.length < 3) tot.diffEx.push(r.diffEx);
        for (let k = 0; k < 2; k++) for (const [key, v] of Object.entries(r.m[k])) tot.m[k][key] = (tot.m[k][key] || 0) + v;
      }
      if (done % 100 === 0) process.stderr.write(`${done}/${jobs.length} ${((Date.now() - t0) / 1000).toFixed(0)}s\n`);
      feed();
    });
    wk.on('error', e => { console.error('worker error', e); });
    wk.on('exit', () => { if (--alive === 0) report(); });
    feed();
  }
  function report() {
    const n = tot.n, wr = 100 * (tot.newW + tot.ties / 2) / Math.max(1, n), moe = 100 / Math.sqrt(Math.max(1, n));
    console.log(`NEW win rate ${wr.toFixed(1)}% on ${n} games (+-${moe.toFixed(1)}); new ${tot.newW} old ${tot.oldW} ties ${tot.ties}; crashed ${tot.crashed}; avg turns ${(tot.turns / Math.max(1, n)).toFixed(1)}`);
    console.log(`fallbacks new ${tot.fb[0]} old ${tot.fb[1]}; checks ${tot.checks} diffs ${tot.diffs}; time ${((Date.now() - t0) / 1000).toFixed(0)}s`);
    if (tot.errs.length) console.log('errors:', tot.errs);
    if (tot.diffEx.length) console.log('diff examples:', tot.diffEx);
    const keys = [...new Set(Object.keys(tot.m[0]).concat(Object.keys(tot.m[1])))].sort();
    console.log('metric'.padEnd(34) + 'NEW'.padStart(8) + 'OLD'.padStart(8));
    for (const k of keys) console.log(k.padEnd(34) + String(tot.m[0][k] || 0).padStart(8) + String(tot.m[1][k] || 0).padStart(8));
    const out = arg('out'); if (out) fs.writeFileSync(out, JSON.stringify({ wr, n, tot }, null, 1));
  }
} else {
  // ---------- worker ----------
  const { oldPath, newPath, mode, check, texts } = workerData;
  vm.runInThisContext(fs.readFileSync(ROOT + '/tools/sim/showdown-sim.js', 'utf8'), { filename: 'showdown-sim.js' });
  vm.runInThisContext(fs.readFileSync(oldPath, 'utf8'), { filename: 'old-ai.js' }); const OLD = globalThis.VGCAI;
  vm.runInThisContext(fs.readFileSync(newPath, 'utf8'), { filename: 'new-ai.js' }); const NEW = globalThis.VGCAI;
  delete globalThis.VGCAI;
  const ext = path.join(__dirname, 'metrics.cjs'); const MET = fs.existsSync(ext) ? require(ext) : null; if (MET) MET.AI = NEW;
  const PS = globalThis.PS, FORMAT = 'gen9championsvgc2026regmd';
  const setsCache = new Map();
  const toSets = i => { if (!setsCache.has(i)) { const s = PS.Teams.import(texts[i]); for (const x of s) { x.level = 50; if (!x.ivs) x.ivs = { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }; } setsCache.set(i, s); } return setsCache.get(i); };
  const stateOf = b => {
    const keep = b.__vgcSearch; delete b.__vgcSearch;
    let j; try { j = b.toJSON(); } finally { if (keep) b.__vgcSearch = keep; }
    let s = JSON.stringify(j);
    return s.replace(/,?"target":(?:"[^"]*"|null),?/g, ',').replace(/,}/g, '}').replace(/{,/g, '{');
  };
  function playOne(setsA, setsB, seed, mods, labels) {
    const opts = mods.map(M => Object.assign({}, M.SEARCH_DEFAULTS, mode === 'fast' ? { mode: 'heuristic' } : {}));
    const rnd = NEW.rngFrom(seed * 7919 + 17);
    const battle = new PS.Battle({ formatid: FORMAT, seed: NEW.gameSeed(seed) });
    battle.setPlayer('p1', { name: 'A', team: setsA });
    battle.setPlayer('p2', { name: 'B', team: setsB });
    const caches = [undefined, undefined];
    const res = { fb: [0, 0], checks: 0, diffs: 0, diffEx: null, fbEx: null, m: [{}, {}] };
    let guard = 0;
    while (!battle.ended && guard++ < 400) {
      for (const side of battle.sides) {
        const req = side.activeRequest;
        if (!req || req.wait || side.isChoiceDone()) continue;
        const M = mods[side.n], L = labels[side.n];
        let choice;
        const before = check ? stateOf(battle) : null;
        const logLen = battle.log.length;
        battle.__vgcSearch = caches[side.n];
        try {
          if (req.teamPreview) choice = M.chooseTeam(battle, side, rnd);
          else if (req.forceSwitch) choice = M.chooseSwitches(battle, side, rnd, opts[side.n]);
          else choice = M.chooseMoves(battle, side, rnd, opts[side.n]);
        } catch (e) { choice = null; if (!res.fbEx) res.fbEx = 'AI error ' + (e && e.stack || e).toString().slice(0, 300); }
        caches[side.n] = battle.__vgcSearch; delete battle.__vgcSearch;
        if (check) {
          res.checks++;
          const after = stateOf(battle);
          if (after !== before || battle.log.length !== logLen) {
            res.diffs++;
            if (!res.diffEx) { let i = 0; while (i < before.length && before[i] === after[i]) i++; res.diffEx = before.slice(Math.max(0, i - 120), i + 80) + ' ||| ' + after.slice(Math.max(0, i - 120), i + 80); }
          }
        }
        if (choice && MET && !req.teamPreview && !req.forceSwitch) MET.atChoice(battle, side, choice, res.m[L]);
        if (!choice || !battle.choose(side.id, choice)) {
          res.fb[L]++;
          if (!res.fbEx) res.fbEx = 'refused ' + choice + ' (' + ((side.choice && side.choice.error) || '') + ')';
          side.clearChoice && side.clearChoice(); side.autoChoose();
        }
      }
      if (battle.allChoicesDone()) { try { battle.commitChoices(); } catch (e) { if (!battle.ended) throw e; } }
      if (battle.turn > 60) { battle.tie(); break; }
    }
    if (MET && MET.atEnd) MET.atEnd(battle, labels, res.m);
    res.winner = battle.winner === 'A' ? 0 : battle.winner === 'B' ? 1 : -1;
    res.turns = battle.turn;
    return res;
  }
  parentPort.on('message', job => {
    if (!job) { process.exit(0); }
    // o = 0: NEW plays team a on side 1; o = 1: NEW plays team b on side 2 (OLD has team a on side 1)
    const mods = job.o === 0 ? [NEW, OLD] : [OLD, NEW];
    const labels = job.o === 0 ? [0, 1] : [1, 0]; // label 0 = NEW
    const A = job.o === 0 ? job.a : job.a, B = job.b;
    let r;
    try { r = playOne(toSets(A), toSets(B), job.seed, mods, labels); }
    catch (e) { parentPort.postMessage({ crashed: String(e && e.message || e).slice(0, 200) }); return; }
    const newSide = job.o === 0 ? 0 : 1;
    r.newWon = r.winner < 0 ? -1 : (r.winner === newSide ? 1 : 0);
    // fb indexed by label already
    parentPort.postMessage(r);
  });
}
