/* VGC Team Planner - Web Worker for the "Matchup sfavorevoli" section of index.html.
 * Loads the Showdown simulator, the AI and the runner, then plays the matchups the page sends.
 *
 * in : { type:'job', key, mine:<Showdown text>, opp:<Showdown text>, n, seed, names:[mine, opp], ai:'smart'|'fast', pick:[i,j,k,l] }
 *      pick (optional): the 4 of my team to bring, 0-based in the order of mine; the first two lead. Missing = the AI chooses
 *      oppPick (optional): the same for the opponent, 0-based in the order of opp. Missing = the AI chooses (also with prefer)
 *      prefer (optional, ignored with pick): starting plans from my won replays against this team, [{lead:[i,j], must:[k..], mega:i|null, w:wins}];
 *      share (default 0.7): part of the games that follow them (game i when i % 10 < share*10), in turn by w; the rest is the AI's choice
 *      result r.rp (with prefer): { plans:[{lead:[sp,sp], must:[sp..], mega:sp|null, w, g, won}], g, won (games with a plan), aiG, aiWon (the others) }
 *      ai 'smart' = the search AI of ai.js (looks ahead, about 8 times slower), 'fast' or missing = the quick heuristic AI
 * out: { type:'progress', key, done, n }   every 10 games
 *      { type:'result', key, r:{ n (games finished), asked, crashed (engine exceptions, left out), wins, ties, winRate, avgTurns, myLeads:{lead:{g,w}}, oppLeads:{lead:n},
 *                                oppBrought:{species:n}, myBrought:{species:{g,w}}, myPicks:[{lead:[sp,sp],back:[sp,sp],g,w}] (most played first), oppPicks (the same for the opponent; w = games I won), pick, oppPick (as asked or null), fallbacks, errors, loss:{game,turns,lines}|null,
 *                                win:{game,turns,lead,leadWins,wins,flow,lines}|null (a won game, see VGCSim.flow), lossFlow:(sumLoss, below)|null,
 *                                strat, keys (sumGames, below) } }
 *      { type:'error', key, error }
 * Same seed, same result: game i uses seed+i, like VGCSim.run.
 */
/* global importScripts, VGCSim */
importScripts('showdown-sim.js', 'ai.js', 'runner.js');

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
  /* starting plans from my won replays (only without a pick): game i follows one when i % 10 < share*10 (70%: same seed,
     same games), the plans in turn by their number of won replays; the other games are the AI's own choice */
  const ok = p => p && Array.isArray(p.lead) && p.lead.length === 2 && p.lead.concat(p.must || []).every(k => (k | 0) === k && k >= 0 && k < setsA.length);
  const prefer = !pick && Array.isArray(job.prefer) ? job.prefer.filter(ok).slice(0, 3) : [];
  const share = Math.round(10 * Math.max(0, Math.min(1, job.share == null ? 0.7 : +job.share)));
  const cycle = [];
  prefer.forEach((p, k) => { for (let w = Math.max(1, Math.min(5, p.w | 0)); w > 0; w--) cycle.push(k); });
  const PW = prefer.map(p => ({ lead: p.lead.map(k => setsA[k].species), must: (p.must || []).map(k => setsA[k].species), mega: p.mega != null && setsA[p.mega] ? setsA[p.mega].species : null, w: p.w | 0, g: 0, won: 0 }));
  const planOf = i => {
    if (!cycle.length || i % 10 >= share) return -1;
    const slot = Math.floor(i / 10) * share + (i % 10);
    return cycle[slot % cycle.length];
  };
  const fixedFor = i => { const k = planOf(i); return k < 0 ? fixed0 : [{ lead: prefer[k].lead, must: prefer[k].must || [], mega: prefer[k].mega }, oppFixed]; };
  const picks4 = [{}, {}];
  const r = { n: 0, asked: n, crashed: 0, wins: [0, 0], ties: 0, turns: 0, myLeads: {}, oppLeads: {}, oppBrought: {}, myBrought: {}, myPicks: [], oppPicks: [], pick, oppPick, fallbacks: 0, errors: [], loss: null, win: null, lossFlow: null,
    rp: prefer.length ? { plans: PW, g: 0, won: 0, aiG: 0, aiWon: 0 } : null };
  const wins = [], L = { n: 0, turns: 0, lead: [{}, {}], t: [] }, G = { n: 0, w: 0, tag: [{}, {}], ev: {} };
  for (let i = 0; i < n; i++) {
    let g;
    /* a game the engine cannot finish (an exception inside Showdown) is left out and counted */
    try { g = VGCSim.playOne(setsA, setsB, seed + i, names, 'flow', ai, fixedFor(i)); }
    catch (err) { r.crashed++; const m = 'motore: ' + String(err && err.message || err); if (r.errors.length < 5 && r.errors.indexOf(m) < 0) r.errors.push(m); continue; }
    r.n++;
    const won = g.winner === 0;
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
      const P = picks4[s][pk] || (picks4[s][pk] = { lead: idx.slice(0, 2).map(k => sets[k].species), back, g: 0, w: 0 }); P.g++; if (won) P.w++;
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
    if (won) wins.push({ i, lead: myLead, turns: g.turns });
    else if (g.winner === 1) addLoss(L, g, myLead);
    /* first lost game: replay the same seed with the readable log (identical game) */
    if (!r.loss && g.winner === 1) {
      try { const again = VGCSim.playOne(setsA, setsB, seed + i, names, true, ai, fixedFor(i)); r.loss = { game: i + 1, turns: again.turns, lines: again.lines }; } catch (err) { /* no log */ }
    }
    if ((i + 1) % 10 === 0 && i + 1 < n) postMessage({ type: 'progress', key: job.key, done: i + 1, n });
  }
  if (!r.n) throw new Error(r.errors[0] || 'nessuna partita conclusa');
  r.lossFlow = sumLoss(L);
  Object.assign(r, sumGames(G));
  [r.myPicks, r.oppPicks] = picks4.map(p => Object.keys(p).map(k => p[k]).sort((a, b) => b.g - a.g || b.w - a.w).slice(0, 30));
  /* the won game for the "winning" flowchart: my lead that won most often, then the game closest to the median length */
  if (wins.length) {
    const byLead = {}; wins.forEach(w => { byLead[w.lead] = (byLead[w.lead] || 0) + 1; });
    const lead = Object.keys(byLead).sort((a, b) => byLead[b] - byLead[a])[0];
    const c = wins.filter(w => w.lead === lead), med = c.map(w => w.turns).sort((a, b) => a - b)[c.length >> 1];
    const w = c.slice().sort((a, b) => Math.abs(a.turns - med) - Math.abs(b.turns - med) || a.i - b.i)[0];
    try {
      const again = VGCSim.playOne(setsA, setsB, seed + w.i, names, true, ai, fixedFor(w.i));
      r.win = { game: w.i + 1, turns: again.turns, lead, leadWins: c.length, wins: wins.length, flow: again.flow, lines: again.lines };
    } catch (err) { /* no flowchart */ }
  }
  r.avgTurns = +(r.turns / r.n).toFixed(1); delete r.turns;
  r.winRate = +(100 * r.wins[0] / r.n).toFixed(1);
  r.ai = job.ai === 'smart' ? 'smart' : 'fast';
  return r;
}

/* lost games, turn by turn, for the "losing" flowchart (an average of all the losses) */
const MAXT = 20;
function inc(o, k) { o[k] = (o[k] || 0) + 1; }
function addLoss(L, g, myLead) {
  const f = g.flow;
  L.n++; L.turns += g.turns;
  inc(L.lead[0], myLead); inc(L.lead[1], f.lead.st[1].map(x => x[0]).join(' + '));
  f.turns.forEach((T, k) => {
    if (k >= MAXT) return;
    const a = L.t[k] || (L.t[k] = { g: 0, end: 0, act: [{}, {}], bad: [{}, {}], ko: [{}, {}], sw: [{}, {}], left: [0, 0], fx: {} });
    a.g++;
    if (k === f.turns.length - 1) a.end++;
    const seen = {};
    /* key "species|move|cant"; blocked uses (missed, protected, no effect, failed) counted apart in a.bad */
    T.acts.forEach(x => {
      const key = x[1] + '|' + x[2] + (x[4] === 5 ? '|5' : ''), sk = x[0] + key;
      if (!seen[sk]) { seen[sk] = 1; inc(a.act[x[0]], key); if (x[4] >= 1 && x[4] <= 4) inc(a.bad[x[0]], key); }
    });
    T.ko.forEach(x => inc(a.ko[x[0]], x[1]));
    /* switch-ins: "species|1" after all the moves of the turn (replacing a KO), "species|0" before or between them */
    const ss = {};
    T.sw.forEach(x => { const key = x[1] + '|' + (x[2] == null || x[2] >= T.acts.length ? 1 : 0); if (!ss[x[0] + key]) { ss[x[0] + key] = 1; inc(a.sw[x[0]], key); } });
    a.left[0] += T.left[0]; a.left[1] += T.left[1];
    const fs = {};
    T.fx.forEach(x => { const key = x[0] + '|' + x[1]; if (!fs[key]) { fs[key] = 1; inc(a.fx, key); } });
  });
}
function top(o, k) { return Object.keys(o).map(x => [x, o[x]]).sort((a, b) => b[1] - a[1]).slice(0, k); }
/* out: { n, avgTurns, lead: [[[lead, n]] x2], turns: [{ n, g (losses still going), end (ended in this turn), act: [[["species|move[|5 = could not move]", n, blocked]] x2],
 *        ko: [[[species, n]] x2], sw: [[["species|late 0/1", n]] x2], left: [avg, avg], fx: [["side|label", n]] }] }; turns shown while at least a quarter of the losses go on */
function sumLoss(L) {
  if (!L.n) return null;
  const min = Math.max(1, Math.ceil(L.n * 0.25));
  const turns = [];
  for (let k = 0; k < L.t.length; k++) {
    const a = L.t[k]; if (!a || a.g < min) break;
    const acts = s => top(a.act[s], 4).map(x => x.concat(a.bad[s][x[0]] || 0));
    turns.push({ n: k + 1, g: a.g, end: a.end, act: [acts(0), acts(1)], ko: [top(a.ko[0], 3), top(a.ko[1], 3)],
      sw: [top(a.sw[0], 3), top(a.sw[1], 3)], left: [+(a.left[0] / a.g).toFixed(1), +(a.left[1] / a.g).toFixed(1)], fx: top(a.fx, 3) });
  }
  return { n: L.n, avgTurns: +(L.turns / L.n).toFixed(1), lead: [top(L.lead[0], 3), top(L.lead[1], 3)], turns };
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
  if (!job || job.type !== 'job') return;
  try { postMessage({ type: 'result', key: job.key, r: play(job) }); }
  catch (err) { postMessage({ type: 'error', key: job.key, error: String(err && err.message || err) }); }
};
postMessage({ type: 'ready', engine: 'Pokemon Showdown ' + PS.COMMIT.slice(0, 7) });
