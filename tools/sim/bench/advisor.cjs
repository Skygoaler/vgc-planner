/* Bench of tools/sim/advisor.js ("Ottimizza"), development only.
 *   node tools/sim/bench/advisor.cjs --team 1 --opps 2,3,4,5,6 [--games 250] [--full] [--workers 8] [--out f.json]
 *        --team / --opps: positions among the distinct top teams (1 = best). Without --full only the plans and the candidates (no check in games)
 *        --drop 2: takes the 2nd Pokemon away (team to fill)
 *   node tools/sim/bench/advisor.cjs --bad 10 [--from 1] [--games 250]: top teams 1..10, each against the next 5, with one Pokemon (never the Mega)
 *        replaced by a legal but clearly unfit one: how often the search takes out that very one, and with which verdict
 *   node tools/sim/bench/advisor.cjs --null 600 [--team 1 --opps ..]: a team against itself. Plays that many Fast-Sim games per opponent, then draws
 *        4000 searches out of them (base + three finalists that are the same team, all with different games): how often "ok" / "maybe" / "part" come out by luck */
'use strict';
const fs = require('fs'), { isMainThread, parentPort, Worker } = require('worker_threads');
const L = require('./lib.cjs');
// VGC_AI / VGC_ADV: a fixed copy of ai.js / advisor.js, so that a measure does not change when somebody edits the project meanwhile
const ADV = process.env.VGC_ADV || L.ROOT + '/tools/sim/advisor.js';
const loadAdv = () => require('vm').runInThisContext(fs.readFileSync(ADV, 'utf8'), { filename: ADV });

if (!isMainThread) {
  L.load(process.env.VGC_AI); loadAdv();
  parentPort.on('message', m => { let r; try { r = { id: m.id, r: VGCAdvisor.handle(m.job) }; } catch (e) { r = { id: m.id, error: String(e && e.stack || e) }; } parentPort.postMessage(r); });
} else {
  loadAdv();
  /* threads that stay on between calls: env.run(jobs, onDone) */
  const threads = exports.threads = n => {
    const W = Array.from({ length: n }, () => new Worker(__filename));
    const owner = {};
    const run = (jobs, onDone) => new Promise((ok, no) => {
      const out = new Array(jobs.length), next = VGCAdvisor.queue(jobs, owner); let left = jobs.length;
      if (!left) return ok(out);
      W.forEach((w, n) => {
        w.removeAllListeners('message'); w.removeAllListeners('error'); w.on('error', no);
        const feed = () => { const i = next(n); if (i >= 0) w.postMessage({ id: i, job: jobs[i] }); };
        w.on('message', m => { if (m.error) return no(new Error(m.error)); out[m.id] = m.r; if (onDone) onDone(jobs[m.id]); if (--left) feed(); else ok(out); });
        feed();
      });
    });
    return { run, close: () => W.forEach(w => w.terminate()) };
  };
  /* support moves and abilities: the lists of the page */
  const html = fs.readFileSync(L.ROOT + '/index.html', 'utf8'), list = v => JSON.parse(new RegExp('var ' + v + '=(\\[.*?\\]);').exec(html)[1].replace(/'/g, '"'));
  const UMV = list('UTIL_MV'), UAB = list('UTIL_AB');
  const mon = exports.mon = o => { const s = L.data().champ.species[o.id]; return { id: o.id, base: s[8] || o.id, mega: !!s[8], item: o.item || '', text: L.setText(o), util: o.mv.filter(m => UMV.includes(m)).length + (UAB.includes(o.ab) ? 1 : 0), mv: o.mv }; };
  const teamsOf = exports.teamsOf = () => { const seen = new Set(); return L.data().meta.teams.filter(t => { const k = t.sets.map(o => o.id).sort().join('|'); if (seen.has(k) || t.sets.some(o => !L.data().champ.species[o.id])) return false; seen.add(k); return true; }); };
  exports.input = (team, opps, o) => {
    const by = new Map(), all = teamsOf();
    all.forEach((t, a) => t.sets.forEach(s => { const m = mon(s), k = [m.id, m.item, m.mv.slice().sort()].join('|'), x = by.get(k); if (x) { x.n++; x.at.push(a); if (s.sp && !x.own) { x.text = m.text; x.own = 1; } } else by.set(k, Object.assign(m, { n: 1, at: [a], own: s.sp ? 1 : 0 })); }));
    return Object.assign({ team, locked: [], opps: opps.map(t => ({ name: t.who, text: t.sets.map(L.setText).join('\n\n'), pick: null })), pool: [...by.values()], metaTeams: all.map(t => t.sets.map(s => L.data().champ.species[s.id][8] || s.id)), threats: VGCAdvisor.threatsOf(L.data().meta.usage, [...by.values()]), games: 250 }, o);
  };
  const nm = id => L.data().champ.species[id] ? L.data().champ.species[id][0] : id, rank = id => { const s = L.data().champ.species[id], b = s && s[8] || id, u = L.data().meta.usage.findIndex(x => (L.data().champ.species[x.id] || [])[8] === b || x.id === b); return u < 0 ? '50+' : u + 1; };
  const say = p => p.t === 'closer' ? p.foe + ' chiude e ' + (p.two ? 'cade solo con ' + p.two.join(' + ') : p.by.length ? 'lo batte solo ' + p.by[0] : 'nessuno lo batte da solo') : p.t === 'open' ? 'il piano con ' + p.me + ' non toglie ' + p.foe + (p.cover ? ' (solo coperto)' : '') : p.t === 'cond' ? p.cond + ' di ' + p.foe + ' (ne approfitta ' + p.users.join(', ') + ')' : 'piano piu debole di ' + p.d;
  exports.print = (x, r) => {
    console.log('TEAM ' + x.team.map(m => nm(m.id)).join(', '));
    r.reads.forEach((q, k) => { console.log(' contro ' + x.opps[k].name + ' [' + q.foes.join(', ') + '] vinte ' + Math.round(r.diag.by[k]) + '% | mio: ' + q.me.p + ' ' + q.me.speed + ' ' + q.me.weather + ' ' + q.me.s + ' | suo: ' + q.he.p + ' ' + q.he.speed + ' ' + q.he.weather + ' ' + q.he.s); q.probs.forEach(p => console.log('    - ' + say(p))); });
    if (r.diag.fall) console.log(' cade presto: ' + JSON.stringify(r.diag.fall));
    if (r.build) console.log(' ruoli mancanti: ' + (r.build.missing.join(', ') || '-') + ' | debolezze comuni: ' + (r.build.weak.map(w => w.t + ' (' + w.by.length + ' deboli, ' + w.res + ' resistono)').join(', ') || '-') + (r.build.ans ? ' | risposte: ' + x.threats.map((t, k) => nm(t.id) + ' ' + r.build.ans[k].length).join(', ') : ''));
    (r.first || []).concat(r.tried || []).forEach(c => { if (c.bal) console.log(' BILANCIO ' + nm(c.set.id) + ': ' + JSON.stringify(Object.assign({}, c.bal, { weak: c.bal.weak.map(w => w.t), holes: c.bal.holes.map(h => nm(h.id) + ' ' + h.was + '>' + h.now), better: c.bal.better.map(h => nm(h.id) + ' ' + h.was + '>' + h.now), open: c.bal.open.map(h => nm(h.id)) }))); });
    r.cands.forEach(c => console.log(' ' + (c.out ? nm(c.out) : '(posto vuoto)') + ' -> ' + nm(c.set.id) + (c.more ? ' e ' + nm(c.more.out) + ' -> ' + nm(c.more.set.id) : '') + (c.road ? ' [piano nuovo: ' + c.road + ']' : '') + ' @ ' + c.set.item + ' [' + c.set.mv.join(',') + '] ' + c.way + ' punti ' + c.score + ' uso #' + rank(c.set.id) + '\n      toglie: ' + (c.fixes.map(p => x.opps[p.o].name + ': ' + say(p)).join('; ') || '-') + '\n      crea: ' + (c.adds.map(p => x.opps[p.o].name + ': ' + say(p)).join('; ') || '-')));
    (r.tried || []).forEach(t => console.log(' VERIFICA ' + (t.out ? nm(t.out) : '') + ' -> ' + nm(t.set.id) + (t.more ? ' e ' + nm(t.more.out) + ' -> ' + nm(t.more.set.id) : '') + ': ' + t.base.toFixed(1) + ' -> ' + t.wr.toFixed(1) + ' (' + t.diff.toFixed(1) + ', ' + t.lo.toFixed(1) + '..' + t.hi.toFixed(1) + ') ' + t.kind));
  };
  // unfit Pokemon: legal, low stats, no team in the tournaments; their best three damaging moves and Protect
  const UNFIT = ['watchog', 'dedenne', 'ariados', 'persian', 'chimecho'];
  const unfit = exports.unfit = (id, team) => {
    const { champ } = L.data(), s = champ.species[id], cat = s[2][1] >= s[2][3] ? 'Ph' : 'Sp', PS1 = PS.Dex;
    const m = champ.learn[id].map(x => PS1.moves.get(x)).filter(x => x.category === (cat === 'Ph' ? 'Physical' : 'Special') && x.accuracy >= 85 && !x.flags.charge && !x.flags.recharge && !x.selfdestruct && x.basePower <= 100)
      .sort((a, b) => b.basePower * (s[1].includes(b.type) ? 1.5 : 1) - a.basePower * (s[1].includes(a.type) ? 1.5 : 1) || (a.id < b.id ? -1 : 1));
    const pick = []; m.forEach(x => { if (pick.length < 3 && !pick.some(q => q.type === x.type)) pick.push(x); });
    return mon({ id, item: ['leftovers', 'sitrusberry', 'lumberry', 'focussash'].find(x => !team.some(q => String(q.item).toLowerCase().replace(/[^a-z0-9]/g, '') === x)), ab: s[3][0], mv: pick.map(x => x.id).concat('protect') });
  };
  const badTest = async (T, N, from, th, sec, games) => {
    L.load(); let hit = 0, any = 0; const say = L.data().champ.species;
    for (let k = from - 1; k < from - 1 + N; k++) {
      const team = T[k].sets.map(mon); let i = k % 6; while (team[i].mega) i = (i + 1) % 6;
      const was = team[i], b = unfit(UNFIT[k % UNFIT.length], team.filter(q => q !== was)); team[i] = b;
      const x = exports.input(team, [1, 2, 3, 4, 5].map(d => T[k + d]), { games }), r = await VGCAdvisor.search(x, { run: th.run });
      const best = r.tips.find(q => q.out === b.id), ok = !!best && best.kind === 'ok'; if (ok) hit++; if (best) any++;
      console.log(sec() + ' ' + T[k].who + ': ' + nm(was.id) + ' -> ' + nm(b.id) + ' [' + b.mv.join() + '] vinte ' + r.base.wr.toFixed(0) + '% | candidati che lo tolgono ' + r.cands.filter(c => c.out === b.id).length + '/' + r.cands.length + ' | '
        + r.tried.map(q => nm(q.out) + '>' + nm(q.set.id) + ' #' + rank(q.set.id) + ' ' + q.diff.toFixed(1) + ' (' + q.lo.toFixed(1) + '..' + q.hi.toFixed(1) + ') ' + q.kind).join(' ; ') + ' | rifiutate ' + r.fallbacks + ' interrotte ' + r.crashed);
    }
    console.log('GUASTO: confermato ' + hit + ' su ' + N + ', almeno promettente ' + any);
  };
  const main = async () => {
    const T = teamsOf(), A = (k, d) => L.arg(k, d), th = threads(+A('workers', 8)), t0 = Date.now(), sec = () => ((Date.now() - t0) / 1000).toFixed(0) + 's';
    try {
      if (A('bad')) return await badTest(T, +A('bad'), +A('from', 1), th, sec, +A('games', 250));
      const mine = T[+A('team', 1) - 1], opps = String(A('opps', '2,3,4,5,6')).split(',').map(k => T[+k - 1]);
      if (A('null')) {
        const N = +A('null'), size = 20, jobs = [], text = mine.sets.map(L.setText).join('\n\n');
        for (let s = 0; s < N; s += size) opps.forEach((o, k) => jobs.push({ k, op: 'play', mine: text, opp: o.sets.map(L.setText).join('\n\n'), n: size, seed: 900001 + s, ai: 'fast' }));
        const got = opps.map(() => []); (await th.run(jobs)).forEach((r, i) => got[jobs[i].k].push(...r.out));
        let q = 1; const rnd = () => { q = (Math.imul(q, 48271) >>> 0) % 2147483647; return q / 2147483647; }, R = 4000;
        for (const games of VGCAdvisor.CFG.verify) {
          const n = VGCAdvisor.perOpp(games, opps.length); if (4 * n > N) { console.log(games + ': servono ' + 4 * n + ' partite per avversario'); continue; }
          let ok = 0, maybe = 0, some = 0, half = 0;
          for (let i = 0; i < R; i++) {
            const S = got.map(o => { const a = o.slice(); for (let j = 0; j < 4 * n; j++) { const k = j + Math.floor(rnd() * (a.length - j)); [a[j], a[k]] = [a[k], a[j]]; } return a; }), part = v => S.map(a => a.slice(v * n, v * n + n));
            const v = [1, 2, 3].map(c => VGCAdvisor.verdict(part(0), part(c), VGCAdvisor.CFG.z)); half += v[0].hi - v[0].diff;
            if (v.some(x => x.kind === 'ok')) ok++; else if (v.some(x => x.kind === 'maybe')) maybe++; else if (v.some(x => x.kind === 'part')) some++;
          }
          console.log(games + ' partite: ricerche con un falso «confermato» ' + (100 * ok / R).toFixed(1) + '%, con un falso «promettente» ' + (100 * maybe / R).toFixed(1) + '%, con un falso «utile in» ' + (100 * some / R).toFixed(1) + '%, margine ±' + (half / R).toFixed(1));
        }
        console.log(sec() + ' vinte ' + VGCAdvisor.rate(got).toFixed(1) + '% su ' + [].concat(...got).length); return;
      }
      let team = mine.sets.map(mon);
      if (A('drop')) team.splice(+A('drop') - 1, 1);
      const x = exports.input(team, opps, { games: +A('games', 250), estimateOnly: !A('full') });
      const r = await VGCAdvisor.search(x, { run: th.run, estimate: () => {}, phase: (k, n, tot) => console.error(sec() + ' ' + k + ' ' + n + ' ' + (tot || '')) });
      exports.print(x, r); console.log(sec() + ' partite ' + JSON.stringify(r.played) + ' rifiutate ' + r.fallbacks + ' interrotte ' + r.crashed);
      if (A('out')) fs.writeFileSync(A('out'), JSON.stringify(r));
    } finally { th.close(); }
  };
  if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
}
