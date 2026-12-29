/* VGC Team Planner - Web Worker for the "Matchup sfavorevoli" section of index.html.
 * Loads the Showdown simulator, the AI and the runner, then plays the matchups the page sends.
 *
 * in : { type:'job', key, mine:<Showdown text>, opp:<Showdown text>, n, seed, names:[mine, opp], ai:'smart'|'fast', pick:[i,j,k,l] }
 *      pick (optional): the 4 of my team to bring, 0-based in the order of mine; the first two lead. Missing = the AI chooses
 *      oppPick (optional): the same for the opponent, 0-based in the order of opp. Missing = the AI chooses (also with prefer)
 *      prefer (optional, ignored with pick): starting plans against this team, [{lead:[i,j], must:[k..], mega:i|null, w:wins}] from my won replays,
 *      with src:'mu' and plan (want.plan of VGCAI.chooseTeam, or null) from the saved match-ups marked by the player; at most 3 of each;
 *      share (default 0.8): part of the games that follow them (game i when i % 10 < share*10), in turn by w; the rest is the AI's choice
 *      result r.rp (with prefer): { plans:[{lead:[sp,sp], must:[sp..], mega:sp|null, w, src, g, won}], g, won (games with a plan), aiG, aiWon (the others) }
 *      orders (optional): { list, want } from the player's note (tools/sim/notes.js), followed by my side in every game. list: the orders of
 *      VGCAI.setOrders with refs [0 mine | 1 his, 0-based index in that team]; want: { lead:[0-2], must, out, late, mega } (0-based) or null, the part
 *      about the four: with it there is no prefer; a full pick wins over it. Result r.orders: [{ g: games in which the order came up, w: won,
 *      e: for a Mega, games in which it evolved; there g = games in which it could, the condition being met with it on the field }]
 *      orders.share (optional, a plan learnt from another match-up): only that part of the games follows them, the same ones as share; the rest
 *      is the AI's choice. Result r.led: { g, w } of the games that followed them
 *      ai 'smart' = the search AI of ai.js (looks ahead, about 8 times slower), 'fast' or missing = the quick heuristic AI
 * out: { type:'progress', key, done, n }   every 10 games
 *      { type:'result', key, r:{ n (games finished), asked, crashed (engine exceptions, left out), wins, ties, winRate, avgTurns, myLeads:{lead:{g,w}}, oppLeads:{lead:n},
 *                                oppBrought:{species:n}, myBrought:{species:{g,w}}, myPicks:[{lead:[sp,sp],back:[sp,sp],g,w,mega:{Mega species: games it evolved in}}] (most played first), oppPicks (the same for the opponent; w = games I won), pick, oppPick (as asked or null), fallbacks, errors, flows:{win:[game x1-3], lose:[game x1-3]} (showGames, below),
 *                                strat, keys (sumGames, below; saved, not shown), plan:[mine, the opponent's] (plansOf, below)|null } }
 *      { type:'error', key, error }
 * in : { type:'adv', key, job } -> out: { type:'adv', key, r }: a piece of "Ottimizza" (VGCAdvisor.handle in advisor.js)
 * Same seed, same result: game i uses seed+i, like VGCSim.run.
 */
/* global importScripts, VGCSim */
importScripts('showdown-sim.js', 'ai.js', 'runner.js', 'advisor.js');

function play(job) {
  const setsA = VGCSim.toSets(job.mine), setsB = VGCSim.toSets(job.opp);
  const names = job.names, n = Math.max(1, Math.min(1000, job.n | 0)), seed = job.seed || 1;
  const ai = job.ai === 'smart' ? {} : { mode: 'heuristic' }; /* the replays below use the same AI: same seed, same game */
  let pick = null;
  if (Array.isArray(job.pick)) {
    pick = job.pick.map(x => x | 0);
    if (pick.length !== 4 || new Set(pick).size !== 4 || pick.some(k => k < 0 || k >= setsA.length)) throw new Error('scelta di lead e back non valida');
  }
  let oppPick = null;
  if (Array.isArray(job.oppPick)) {
    oppPick = job.oppPick.map(x => x | 0);
    if (oppPick.length !== 4 || new Set(oppPick).size !== 4 || oppPick.some(k => k < 0 || k >= setsB.length)) throw new Error('scelta di lead e back dell\'avversario non valida');
  }
  const team = p => p ? 'team ' + p.map(k => k + 1).join(', ') : null;
  const oppFixed = team(oppPick);
  const fixed0 = pick || oppPick ? [team(pick), oppFixed] : null;
  /* starting plans from my won replays and marked match-ups (only without a pick): game i follows one when i % 10 < share*10 (80%: same seed,
     same games), the two sources take turns, the plans of each in turn by their number of won replays; the other games are the AI's own choice */
  const ok = p => p && Array.isArray(p.lead) && p.lead.length === 2 && p.lead.concat(p.must || []).every(k => (k | 0) === k && k >= 0 && k < setsA.length);
  const srcOf = p => p.src === 'mu' ? 'mu' : 'rp', given = !pick && !(job.orders && job.orders.want) && Array.isArray(job.prefer) ? job.prefer.filter(ok) : [];
  const prefer = ['rp', 'mu'].flatMap(s => given.filter(p => srcOf(p) === s).slice(0, 3));
  const share = Math.round(10 * Math.max(0, Math.min(1, job.share == null ? 0.8 : +job.share)));
  const cycles = { rp: [], mu: [] };
  prefer.forEach((p, k) => { for (let w = Math.max(1, Math.min(5, p.w | 0)); w > 0; w--) cycles[srcOf(p)].push(k); });
  const turns = Object.values(cycles).filter(c => c.length);
  const PW = prefer.map(p => ({ lead: p.lead.map(k => setsA[k].species), must: (p.must || []).map(k => setsA[k].species), mega: p.mega != null && setsA[p.mega] ? setsA[p.mega].species : null, w: p.w | 0, src: srcOf(p), g: 0, won: 0 }));
  const planOf = i => {
    if (!turns.length || i % 10 >= share) return -1;
    const slot = Math.floor(i / 10) * share + (i % 10);
    const c = turns[slot % turns.length];
    return c[Math.floor(slot / turns.length) % c.length];
  };
  const note = notesOf(job.orders, setsA, setsB, pick), orders = note && note.list.length ? [note.list, null] : null;
  const led = i => !note || note.share == null || i % 10 < note.share, ordersFor = i => led(i) ? orders : null;
  const fixedFor = i => { if (note && note.want) return !led(i) ? fixed0 : [note.want, oppFixed]; const k = planOf(i); return k < 0 ? fixed0 : [{ lead: prefer[k].lead, must: prefer[k].must || [], mega: prefer[k].mega, plan: prefer[k].plan || undefined }, oppFixed]; };
  const picks4 = [{}, {}];
  const r = { n: 0, asked: n, crashed: 0, wins: [0, 0], ties: 0, turns: 0, myLeads: {}, oppLeads: {}, oppBrought: {}, myBrought: {}, myPicks: [], oppPicks: [], pick, oppPick, fallbacks: 0, errors: [], flows: null,
    rp: prefer.length ? { plans: PW, g: 0, won: 0, aiG: 0, aiWon: 0 } : null, orders: note ? note.list.map(() => ({ g: 0, w: 0 })) : null, led: note && note.share != null ? { g: 0, w: 0 } : null };
  const games = [], G = { n: 0, w: 0, tag: [{}, {}], ev: {} };
  for (let i = 0; i < n; i++) {
    let g;
    /* a game the engine cannot finish (an exception inside Showdown) is left out and counted */
    try { g = VGCSim.playOne(setsA, setsB, seed + i, names, 'flow', ai, fixedFor(i), ordersFor(i)); }
    catch (err) { r.crashed++; const m = 'motore: ' + String(err && err.message || err); if (r.errors.length < 5 && r.errors.indexOf(m) < 0) r.errors.push(m); continue; }
    r.n++;
    const won = g.winner === 0;
    if (r.led && led(i)) { r.led.g++; if (won) r.led.w++; }
    if (g.orders) g.orders[0].forEach((t, k) => { if (t.length) { r.orders[k].g++; if (won) r.orders[k].w++; } });
    if (g.orders) note.list.forEach((o, k) => { if (o.t === 'mega' && g.flow.turns.some(T => g.orders[0][k].includes(T.n) && T.fx.some(x => x[0] === 0 && x[2] && (!o.who.length || o.who.some(q => isMon(x[2], q[1])))))) r.orders[k].e = (r.orders[k].e || 0) + 1; });
    if (r.rp) {
      const k = planOf(i);
      if (k >= 0) { r.rp.g++; PW[k].g++; if (won) { r.rp.won++; PW[k].won++; } } else { r.rp.aiG++; if (won) r.rp.aiWon++; }
    }
    if (g.winner >= 0) r.wins[g.winner]++; else r.ties++;
    r.turns += g.turns;
    r.fallbacks += g.errors.length;
    for (const e of g.errors) if (r.errors.length < 5 && r.errors.indexOf(e) < 0) r.errors.push(e);
    g.picks.forEach((c, s) => {
      const idx = c.replace('team ', '').split(',').map(x => +x.trim() - 1);
      const sets = s === 0 ? setsA : setsB;
      const lead = idx.slice(0, 2).map(k => sets[k].species).join(' + ');
      /* the whole choice: lead in order, back as a pair (its order does not matter) */
      const back = idx.slice(2).map(k => sets[k].species).sort(), pk = lead + ' | ' + back.join(' + ');
      const P = picks4[s][pk] || (picks4[s][pk] = { lead: idx.slice(0, 2).map(k => sets[k].species), back, idx, fin: {}, mega: {}, g: 0, w: 0 }); P.g++; if (won) P.w++;
      /* which of the four Mega Evolved in this game (one per side at most) */
      for (const T of g.flow.turns) for (const x of T.fx) if (x[0] === s && x[2]) P.mega[x[2]] = (P.mega[x[2]] || 0) + 1;
      if (g.finisher && g.finisher[s]) P.fin[g.finisher[s]] = (P.fin[g.finisher[s]] || 0) + 1;
      if (s === 0) {
        const L = r.myLeads[lead] || (r.myLeads[lead] = { g: 0, w: 0 }); L.g++; if (won) L.w++;
        for (const k of idx) { const b = r.myBrought[sets[k].species] || (r.myBrought[sets[k].species] = { g: 0, w: 0 }); b.g++; if (won) b.w++; }
      } else {
        r.oppLeads[lead] = (r.oppLeads[lead] || 0) + 1;
        for (const k of idx) r.oppBrought[sets[k].species] = (r.oppBrought[sets[k].species] || 0) + 1;
      }
    });
    const myLead = g.flow.lead.st[0].map(x => x[0]).join(' + ');
    readGame(G, g, won, myLead);
    if (g.winner >= 0) games.push(gameOf(g, i, 0));
    if ((i + 1) % 10 === 0 && i + 1 < n) postMessage({ type: 'progress', key: job.key, done: i + 1, n });
  }
  if (!r.n) throw new Error(r.errors[0] || 'nessuna partita conclusa');
  Object.assign(r, sumGames(G));
  [r.myPicks, r.oppPicks] = picks4.map(p => Object.keys(p).map(k => p[k]).sort((a, b) => b.g - a.g || b.w - a.w).slice(0, 30));
  r.plan = plansOf(setsA, setsB, [r.myPicks[0], r.oppPicks[0]]);
  const show = i => VGCSim.playOne(setsA, setsB, seed + i, names, true, ai, fixedFor(i), ordersFor(i));
  /* one more game with the usual four of both sides (not told to the foe); it does not count in the percentages */
  const want = [r.myPicks[0], r.oppPicks[0]].map((p, s) => {
    if ([pick, oppPick][s]) return [team(pick), oppFixed][s];
    const mg = evolved(p); return { lead: p.idx.slice(0, 2), must: p.idx.slice(2), mega: mg ? p.idx.find(k => (s ? setsB : setsA)[k].species === mg) : null };
  });
  const more = k => VGCSim.playOne(setsA, setsB, seed + EXTRA + k, names, true, ai, want, orders);
  r.flows = showGames(games, [r.myPicks, r.oppPicks], r.plan, tops => plansOf(setsA, setsB, tops), show, job.ai === 'smart' ? more : null);
  [r.myPicks, r.oppPicks].forEach(l => l.forEach(p => { delete p.idx; delete p.fin; }));
  r.avgTurns = +(r.turns / r.n).toFixed(1); delete r.turns;
  r.winRate = +(100 * r.wins[0] / r.n).toFixed(1);
  r.ai = job.ai === 'smart' ? 'smart' : 'fast';
  return r;
}

/* the orders of the player's note, with the species in place of the indexes; null without a note */
function notesOf(o, setsA, setsB, pick) {
  if (!o || !Array.isArray(o.list)) return null;
  const ref = r => { const s = [setsA, setsB][r[0]], x = s && s[r[1]]; if (!x) throw new Error('nota: Pokémon non trovato'); return [r[0], x.species]; };
  const cond = c => Array.isArray(c) ? c.map(cond) : c && Object.assign({}, c, c.who ? { who: c.who.map(ref) } : null, c.list ? { list: c.list.map(cond) } : null);
  const list = o.list.map(x => Object.assign({}, x, { who: (x.who || []).map(ref), foe: (x.foe || []).map(ref), out: (x.out || []).map(ref), when: cond(x.when), until: cond(x.until) }));
  const w = o.want, idx = l => (l || []).filter(k => k >= 0 && k < setsA.length);
  return { list, share: o.share == null ? null : Math.round(10 * Math.max(0, Math.min(1, +o.share))), want: w && !pick ? { lead: idx(w.lead), must: idx(w.must), out: idx(w.out), late: idx(w.late), mega: w.mega != null ? w.mega : undefined } : null };
}
/* the species, among the four of a pick, that Mega Evolved in most of its games (undefined: none did) */
function evolved(p) {
  const top = Object.keys(p.mega).sort((x, y) => p.mega[y] - p.mega[x])[0];
  return top && p.lead.concat(p.back).find(sp => isMon(top, sp));
}
/* the game plan of each side with the four it brings most often (VGCAI.matchPlan): [mine, the opponent's], null if it cannot be read */
function plansOf(setsA, setsB, tops) {
  try {
    const b = new PS.Battle({ formatid: VGCSim.FORMAT, seed: [1, 2, 3, 4] });
    b.setPlayer('p1', { name: 'A', team: setsA }); b.setPlayer('p2', { name: 'B', team: setsB });
    return tops.map((p, s) => p ? VGCAI.matchPlan(b, b.sides[s], p.idx, Object.keys(p.fin).sort((x, y) => p.fin[y] - p.fin[x])[0], evolved(p)) : null);
  } catch (err) { return null; }
}

/* The games of the two flowcharts: for each side that wins, the main plan and up to two others. The main one is a game with the leads (then the
 * fours) both sides bring most often, the ones the page writes above; when no such game was won by that side, up to TRIES more are played with
 * those fours (Deep-Sim only); if it still never wins, the closest game. The others: its next leads with most wins. Within a group, the game where the
 * plan of the winner works best. The key Pokemon of the loser are the one that closes its plan and those the winner's finisher does not beat (among its
 * four): in a loss all four faint, so what counts is that the key ones fall first; then that the finisher is on the field and survives, that its speed
 * control goes up, a typical length.
 * game: { game (its number, 0 = one of the extra ones), turns, main, lead: [0/1 x2] (main: is the lead of each side the usual one?), n (wins of that side
 *   with this lead), of (its wins), ok (finisher alive at the end and a key Pokemon among the first two KOs), fin: { sp, turn (of its KO, 0 = alive) }|null
 *   when it never came in, key: [{ sp, close (it closes the loser's plan), turn, by, mv (the hit that KOed it, null if not a move) }] by turn,
 *   plan (not in the main one: [mine, his] with the fours of that game), flow, lines (main one only) } */
const EXTRA = 1000000, TRIES = 6;
const leadKey = idx => idx.slice(0, 2).sort().join(), fourKey = idx => idx.slice().sort().join();
function gameOf(g, i, extra) {
  const idx = g.picks.map(c => c.replace('team ', '').split(',').map(x => +x.trim() - 1));
  return { i, extra, w: g.winner, turns: g.turns, flow: g.flow, lines: g.lines, lead: idx.map(leadKey), four: idx.map(fourKey), idx };
}
function showGames(games, picks, plan, plansFor, show, more) {
  const usual = picks.map(l => ({ lead: leadKey(l[0].idx), four: fourKey(l[0].idx) }));
  const tier = (g, W) => (g.lead[W] === usual[W].lead ? 4 : 0) + (g.lead[1 - W] === usual[1 - W].lead ? 2 : 0) + (g.four[0] === usual[0].four && g.four[1] === usual[1].four ? 1 : 0);
  const all = games.slice(), out = {};
  if (more) for (let k = 0; k < TRIES && [0, 1].some(W => !all.some(g => g.w === W && tier(g, W) >= 6)); k++) {
    try { all.push(gameOf(more(k), k, 1)); } catch (err) { /* one less */ }
  }
  [0, 1].forEach(W => {
    const L = all.filter(g => g.w === W), real = games.filter(g => g.w === W), res = out[W ? 'lose' : 'win'] = [];
    if (!L.length) return;
    const add = (c, pl, main) => {
      const b = pickGame(c, W, pl), n = real.filter(g => g.lead[W] === b.g.lead[W]).length;
      let again = b.g; if (!b.g.extra) { try { again = show(b.g.i); } catch (err) { return; } }
      res.push({ game: b.g.extra ? 0 : b.g.i + 1, turns: again.turns, main, lead: [0, 1].map(s => b.g.lead[s] === usual[s].lead ? 1 : 0), n, of: real.length, ok: b.ok, fin: b.fin, key: b.key, plan: main ? null : pl, flow: again.flow, lines: main ? again.lines : null });
    };
    const best = Math.max(...L.map(g => tier(g, W)));
    add(L.filter(g => tier(g, W) === best), plan, true);
    const by = {}; real.forEach(g => { if (g.lead[W] !== usual[W].lead) (by[g.lead[W]] = by[g.lead[W]] || []).push(g); });
    if (best < 4) delete by[L.find(g => tier(g, W) === best).lead[W]];
    Object.keys(by).sort((a, b) => by[b].length - by[a].length).slice(0, 2).forEach(k => {
      /* its most played four with that lead, against the usual four of the other side when there is such a game */
      const c = by[k], top = picks[W].find(p => c.some(g => g.four[W] === fourKey(p.idx) && leadKey(p.idx) === k)) || picks[W][0];
      const same = c.filter(g => g.four[W] === fourKey(top.idx)), base = same.length ? same : c, vs = base.filter(g => g.lead[1 - W] === usual[1 - W].lead), pool = vs.length ? vs : base;
      const foe = picks[1 - W].find(p => p.idx.join() === pool[0].idx[1 - W].join()) || picks[1 - W][0], f2 = pool.filter(g => g.four[1 - W] === fourKey(foe.idx));
      add(f2.length ? f2 : pool, plansFor(W ? [foe, top] : [top, foe]), false);
    });
  });
  return out;
}
/* 'show' of "Ottimizza" (advisor.js): the same flowcharts from the games of the check. The usual four of my team is the one its card explains:
 * the most played with the newcomer (neu) when it is brought at least now and then */
function showAdv(j) { try { return showAdvOf(j); } catch (err) { return null; } } // no flowchart is worth losing the whole search
function showAdvOf(j) {
  const sets = [VGCSim.toSets(j.mine), VGCSim.toSets(j.opp)], picks = j.tops.map(T => Object.keys(T).map(k => T[k]).sort((a, b) => b.g - a.g || b.w - a.w));
  const k = picks[0].findIndex((p => N => N.length > 1 && picks[0].some(q => N.every(i => q.idx.includes(i))) ? q => N.every(i => q.idx.includes(i)) : q => N.some(i => q.idx.includes(i)))()([].concat(j.neu))); if (k > 0) picks[0].unshift(picks[0].splice(k, 1)[0]);
  const games = j.games.sort((a, b) => a.i - b.i).map(g => gameOf(g, g.i, 0));
  const want = picks.map((l, s) => { if (s && j.oppPick) return 'team ' + j.oppPick.map(q => q + 1).join(', '); const p = l[0], mg = evolved(p); return { lead: p.idx.slice(0, 2), must: p.idx.slice(2), mega: mg ? p.idx.find(q => sets[s][q].species === mg) : null }; });
  const f = showGames(games, picks, plansOf(sets[0], sets[1], [picks[0][0], picks[1][0]]), tops => plansOf(sets[0], sets[1], tops), i => games.find(g => g.i === i),
    n => VGCSim.playOne(sets[0], sets[1], j.seed + EXTRA + n, ['A', 'B'], 'flow', {}, want));
  [f.win, f.lose].forEach(l => l.forEach(g => { g.lines = null; }));
  return f;
}
const isMon = (a, sp) => { if (a === sp) return true; if (!/-Mega/.test(a)) return false; const b = a.replace(/-Mega.*$/, ''); return b === sp || sp.startsWith(b + '-') || b.startsWith(sp + '-'); };
function pickGame(list, W, plan) {
  const A = plan && plan[1 - W] && plan[1 - W].a, B = plan && plan[W] && plan[W].a, mine = plan && plan[1 - W] ? Object.keys(plan[1 - W].jobs) : [];
  const keys = A && B ? [A.p].concat(B.obs.map(o => o.foe).filter(x => x !== A.p && mine.includes(x)).slice(0, 2)) : [];
  const med = list.map(x => x.turns).sort((a, b) => a - b)[list.length >> 1];
  const read = g => {
    const T = g.flow.turns, kos = []; let finKo = 0;
    T.forEach(t => t.ko.forEach(k => {
      if (k[0] === W) { if (B && isMon(k[1], B.p)) finKo = t.n; return; }
      const a = k[3] ? null : t.acts[k[2] - 1], hit = a && a[0] === W && a[4] === 0 && (a[3] === k[1] || a[5] || !a[3]) ? a : null;
      kos.push({ name: k[1], turn: t.n, by: hit && hit[1], mv: hit && hit[2] });
    }));
    const key = keys.map(sp => { const n = kos.findIndex(k => isMon(k.name, sp)); return n < 0 ? null : { sp, close: sp === A.p, turn: kos[n].turn, by: kos[n].by, mv: kos[n].mv, n }; }).filter(Boolean).sort((a, b) => a.n - b.n);
    const came = !!B && (g.flow.lead.st[W].some(m => isMon(m[0], B.p)) || T.some(t => t.sw.some(m => m[0] === W && isMon(m[1], B.p))));
    const speed = B && B.speed && T.some(t => t.acts.some(a => a[0] === W && a[4] === 0 && a[2] === (B.speed === 'tailwind' ? 'Tailwind' : 'Trick Room')));
    const early = key.reduce((s, k) => s + (3 - k.n) / 3, 0) / Math.max(1, keys.length);
    const s = 3 * early + (came ? (finKo ? 1 : 3) : 0) + (speed ? 1 : 0);
    return { g, s, far: Math.abs(g.turns - med), ok: came && !finKo && key.some(k => k.n < 2), fin: came ? { sp: B.p, turn: finKo } : null, key: key.map(k => ({ sp: k.sp, close: k.close, turn: k.turn, by: k.by, mv: k.mv })) };
  };
  return list.map(read).sort((a, b) => b.ok - a.ok || b.s - a.s || a.far - b.far || a.g.extra - b.g.extra || a.g.i - b.g.i)[0];
}

/* every game, for "Strategie vincenti" and "Turni chiave" of the page: what each side did (tags) and the moments
 * (events) whose presence changes my win rate the most. Tags are noun phrases ("la modalità Trick Room") that the page
 * prefixes with "Vinta con" / "Persa contro". */
const WEATHER_MV = { 'Sunny Day': 'il Sole', 'Rain Dance': 'la Pioggia', Sandstorm: 'la sabbia', Snowscape: 'la neve', 'Chilly Reception': 'la neve' };
const WEATHER_FX = { Sole: 'il Sole', 'Sole intenso': 'il Sole', Pioggia: 'la Pioggia', 'Pioggia intensa': 'la Pioggia', 'Tempesta di sabbia': 'la sabbia', Neve: 'la neve' };
const SCREENS = { Reflect: 1, 'Light Screen': 1, 'Aurora Veil': 1 };
const REDIRECT = { 'Follow Me': 1, 'Rage Powder': 1 };
const CANT = { slp: 'sonno', par: 'paralisi', frz: 'gelo' };
const setupMemo = {};
function isSetup(name) {
  if (name in setupMemo) return setupMemo[name];
  let ok = false;
  try {
    const m = PS.Dex.moves.get(name);
    if (m && m.exists && m.category === 'Status') {
      const b = m.boosts || (m.self && m.self.boosts) || null;
      const sum = b ? Object.keys(b).reduce((a, k) => a + b[k], 0) : 0;
      ok = m.id === 'bellydrum' || (sum > 0 && (m.target === 'self' || m.target === 'adjacentAllyOrSelf'));
    }
  } catch (e) { ok = false; }
  return (setupMemo[name] = ok);
}
function cnt(o, k, won) { const x = o[k] || (o[k] = { g: 0, w: 0 }); x.g++; if (won) x.w++; }
function readGame(G, g, won, myLead) {
  const f = g.flow; if (!f) return;
  G.n++; if (won) G.w++; if (g.winner === 1) G.l = (G.l || 0) + 1;
  const tags = [new Set(), new Set()], fake = [new Set(), new Set()], ev = {};
  tags[0].add('il lead ' + myLead);
  tags[1].add('il lead ' + f.lead.st[1].map(x => x[0]).join(' + '));
  const fx = x => { if (x[0] >= 0 && WEATHER_FX[x[1]]) tags[x[0]].add(WEATHER_FX[x[1]]); };
  f.lead.fx.forEach(fx);
  let firstKo = false;
  const add = (key, t, turn) => { if (!ev[key]) ev[key] = { t, turn }; };
  const own = (side, name) => name + (side === 0 ? ' (tuo)' : ' (suo)');
  f.turns.forEach(T => {
    T.fx.forEach(fx);
    T.acts.forEach((x, i) => {
      const s = x[0], mv = x[2], ok = x[4] === 0;
      if (x[4] === 5) {
        if (mv === 'flinch') {
          const fo = T.acts.find(y => y[0] !== s && y[2] === 'Fake Out' && y[3] === x[1]);
          add('fo|' + (fo ? fo[1] : '') + '|' + x[1], fo ? 'Fake Out di ' + own(fo[0], fo[1]) + ' su ' + x[1] : own(s, x[1]) + ' tentenna', T.n);
        } else if (CANT[mv]) add('cant|' + x[1] + '|' + mv, own(s, x[1]) + ' non si muove (' + CANT[mv] + ')', T.n);
        return;
      }
      if (ok && mv === 'Trick Room') tags[s].add('la modalità Trick Room');
      if (ok && mv === 'Tailwind') tags[s].add('il Tailwind');
      if (ok && SCREENS[mv]) tags[s].add('gli schermi');
      if (mv === 'Perish Song') tags[s].add('il perish trap');
      if (ok && WEATHER_MV[mv]) tags[s].add(WEATHER_MV[mv]);
      if (ok && REDIRECT[mv]) tags[s].add('il redirect di ' + x[1]);
      if (ok && isSetup(mv)) tags[s].add('il setup di ' + x[1]);
      if (mv === 'Fake Out' && x[4] !== 4) fake[s].add(x[1]);
      /* a move that does nothing to the Pokemon it aimed at: absorbed by an ability or an immunity, better if it just came in */
      if (x[4] === 3 && x[3]) {
        const sw = T.sw.some(y => y[0] !== s && y[1] === x[3] && (y[2] == null || y[2] <= i));
        add('abs|' + x[3] + '|' + mv + '|' + x[1] + (sw ? '|sw' : ''), sw ? 'switch-in di ' + own(1 - s, x[3]) + ' ad assorbire ' + mv + ' di ' + x[1] : own(1 - s, x[3]) + ' assorbe ' + mv + ' di ' + x[1], T.n);
      }
      if (x[4] === 1) add('miss|' + x[1] + '|' + mv, own(s, x[1]) + ' manca ' + mv, T.n);
    });
    const ko = [0, 1].map(s => T.ko.filter(y => y[0] === s));
    if (ko[1].length >= 2) add('dko|1', 'doppio KO sui suoi (' + ko[1].map(y => y[1]).join(' e ') + ')', T.n);
    if (ko[0].length >= 2) add('dko|0', 'doppio KO subito (' + ko[0].map(y => y[1]).join(' e ') + ')', T.n);
    if (!firstKo && T.ko.length) {
      firstKo = true;
      T.ko.forEach(y => add('fko|' + y[0] + '|' + y[1], y[0] === 1 ? 'primo KO: ' + y[1] + ' (suo)' : 'primo KO subito: ' + y[1] + ' (tuo)', T.n));
    }
  });
  [0, 1].forEach(s => {
    if (fake[s].size >= 2) tags[s].add('il doppio Fake Out');
    else if (fake[s].size === 1) tags[s].add('il Fake Out di ' + [...fake[s]][0]);
    const L = [...tags[s]].sort(), T = G.tag[s];
    L.forEach(a => cnt(T, a, won));
    for (let a = 0; a < L.length; a++) for (let b = a + 1; b < L.length; b++) cnt(T, L[a] + '\n' + L[b], won);
  });
  Object.keys(ev).forEach(k => { const e = G.ev[k] || (G.ev[k] = { t: ev[k].t, g: 0, w: 0, turns: [] }); e.g++; if (won) e.w++; e.turns.push(ev[k].turn); });
}
/* out: strat: { win: [{ t: [tag, tag?], g, w, wr, wo }], lose: [...] } (wr = my win % with the tag, wo = without),
 *      keys: [{ t, turn (median), g, wr, wo, good }] ordered by turn */
function sumGames(G) {
  const n = G.n, W = G.w, Lt = G.l || 0;
  if (!n) return { strat: null, keys: [] };
  const pct = x => Math.round(100 * x);
  const pick = (s, need, sign, max) => {
    const T = G.tag[s], c = [];
    Object.keys(T).forEach(k => {
      const x = T[k], rest = n - x.g;
      if (!rest || x.g > n * 0.9) return;
      const wr = x.w / x.g, wo = (W - x.w) / rest, hits = sign > 0 ? x.w : x.g - x.w; /* games I won (my tags) or did not win (theirs) with it */
      if (hits < Math.max(2, need * 0.1) || x.g < Math.max(3, n * 0.05) || sign * (wr - wo) < 0.05) return;
      const parts = k.split('\n');
      if (parts.length === 2 && parts.some(p => { const y = T[p]; return sign * (wr - y.w / y.g) < 0.05; })) return;
      c.push({ t: parts, g: x.g, w: x.w, wr: pct(wr), wo: pct(wo), sc: (hits / need) * sign * (wr - wo) });
    });
    c.sort((a, b) => b.sc - a.sc);
    const out = [], used = new Set();
    for (const x of c) {
      if (out.length >= max) break;
      if (x.t.some(p => used.has(p))) continue;
      x.t.forEach(p => used.add(p)); delete x.sc; out.push(x);
    }
    return out;
  };
  const strat = { win: W ? pick(0, W, 1, 4) : [], lose: Lt ? pick(1, Lt, -1, 2) : [] };
  const keys = [];
  Object.keys(G.ev).forEach(k => {
    const e = G.ev[k], rest = n - e.g;
    if (e.g < Math.max(4, n * 0.08) || e.g > n * 0.92 || !rest) return;
    const wr = e.w / e.g, wo = (W - e.w) / rest, d = wr - wo;
    if (Math.abs(d) < 0.12) return;
    const tu = e.turns.slice().sort((a, b) => a - b);
    keys.push({ t: e.t, turn: tu[tu.length >> 1], g: e.g, wr: pct(wr), wo: pct(wo), good: d > 0, sc: Math.abs(d) * Math.sqrt(e.g / n) });
  });
  keys.sort((a, b) => b.sc - a.sc);
  const top = keys.slice(0, 5).sort((a, b) => a.turn - b.turn || b.sc - a.sc);
  top.forEach(x => delete x.sc);
  return { strat, keys: top };
}

onmessage = function (e) {
  const job = e.data;
  if (job && job.type === 'adv') {
    try { postMessage({ type: 'adv', key: job.key, r: job.job.op === 'show' ? showAdv(job.job) : VGCAdvisor.handle(job.job) }); } catch (err) { postMessage({ type: 'error', key: job.key, error: String(err && err.message || err) }); }
    return;
  }
  if (!job || job.type !== 'job') return;
  try { postMessage({ type: 'result', key: job.key, r: play(job) }); }
  catch (err) { postMessage({ type: 'error', key: job.key, error: String(err && err.message || err) }); }
};
postMessage({ type: 'ready', engine: 'Pokemon Showdown ' + PS.COMMIT.slice(0, 7) });
