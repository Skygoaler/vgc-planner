/* VGC Team Planner - "Ottimizza": which change of Pokemon helps a team against the match-ups the player chose.
 * Method, limits and measures: README.md, "Ottimizza". Global VGCAdvisor, two halves in one file:
 *  - handle(job): needs the engine (PS, VGCAI, VGCSim). Runs in the Web Worker, or in a Node thread (bench/advisor.cjs).
 *    jobs: { op:'read', mine, opp }                    -> reading of the game plans (readTeam)
 *          { op:'match', sets:[text], opps:[text] }    -> [{ t: traits, v: [[matchup with each foe] per opp] }], Mega form when it has one
 *          { op:'swap', team:[text], pairs:[{ out, set }], opp }  -> [reading] (out: index or null)
 *          { op:'play', mine, opp, n, seed, ai:'smart'|'fast', oppPick, keep, from } -> { out:[1|0.5|0|null], fall, fallbacks, games (keep: turn by turn) }
 *          { op:'show', mine, opp, oppPick, neu, tops, games, seed } -> { win:[game], lose:[game] }: the flowcharts (in worker.js, only with env.flows)
 *  - search(input, env): the whole path, no engine: it sends jobs through env.run(jobs, onDone) -> Promise<[result]>.
 *    input: { team:[Mon], locked:[index], opps:[{ name, text, pick }], pool:[Mon], metaTeams:[[base id]], games }
 *    Mon = { id, base, mega (bool), item, text (Showdown set), util (support moves and abilities, 0+), n (times seen, pool only) }
 *    env: { run, phase(name, total games), games(done), estimate(partial result), checked(result without flowcharts), flows (bool: turn-by-turn games for the cards of the advice) }
 * No game is random: same input, same result. Wins are always "out of N games between two AIs". */
(function (g) {
  'use strict';
  const CFG = {
    maxOpp: 5, diag: 200, short: 8, outs: 3, perOut: 3, cands: 16, perSpecies: 2, worse: 0.4, megaUse: 0.4, megas: 5, seen: 5, first: 3, looks: 8, bench: 0.2,
    rounds: [{ games: 40, keep: 8 }, { games: 60, keep: 4 }, { games: 120, keep: 2 }], verify: [250, 400, 800],
    z: 2.24, maybeSe: 1.3, maybe: 3, minOpp: 80, minCase: 5, fall: 0.4, maxCrash: 0.05, chunk: { fast: 25, smart: 10 },
    seeds: { looks: 300001, diag: 100001, select: 400001, verify: 500001 },
  };

  // ---------- the half with the engine ----------
  const WX_AB = { drizzle: 'raindance', drought: 'sunnyday', sandstream: 'sandstorm', snowwarning: 'snowscape', orichalcumpulse: 'sunnyday' };
  const WX_MV = { raindance: 1, sunnyday: 1, sandstorm: 1, snowscape: 1, chillyreception: 'snowscape' };
  const WX_USE = { swiftswim: 'raindance', chlorophyll: 'sunnyday', sandrush: 'sandstorm', slushrush: 'snowscape', solarpower: 'sunnyday', sandforce: 'sandstorm' };
  const WX_BOOST = { sunnyday: 'Fire', raindance: 'Water' };
  const WX_MOVES = { sunnyday: ['solarbeam', 'solarblade'], raindance: ['thunder', 'hurricane', 'electroshot'], snowscape: ['blizzard', 'auroraveil'], sandstorm: [] };
  const INTIM_PROOF = ['clearbody', 'whitesmoke', 'fullmetalbody', 'hypercutter', 'innerfocus', 'owntempo', 'oblivious', 'scrappy', 'guarddog', 'defiant', 'competitive', 'mirrorarmor']; // as in ai.js
  const NO_PRIORITY = ['armortail', 'dazzling', 'queenlymajesty'];
  function toSets(text) { return VGCSim.toSets(text); }
  // for reading plans and duels: without the moves that cost the next turn (Hyper Beam...), whose price neither of them counts
  function readable(sets) {
    return sets.map(s => { const m = s.moves.filter(x => !PS.Dex.moves.get(x).flags.recharge); return m.length === s.moves.length || !m.some(x => PS.Dex.moves.get(x).category !== 'Status') ? s : Object.assign({}, s, { moves: m }); });
  }
  function battleOf(a, b) {
    const x = new PS.Battle({ formatid: VGCSim.FORMAT, seed: [1, 2, 3, 4] });
    x.setPlayer('p1', { name: 'A', team: a }); x.setPlayer('p2', { name: 'B', team: b });
    return x;
  }
  const spOf = p => p.set.species;
  const hasMv = (p, id) => p.moveSlots.some(s => s.id === id);
  function megaSpecies(b, p) { let n = null; try { n = b.actions.canMegaEvo(p); } catch (e) { n = null; } const s = n && b.dex.species.get(n); return s && s.exists ? s : null; }
  const lastAb = (b, p) => { const m = megaSpecies(b, p); return m ? String(m.abilities[0]).toLowerCase().replace(/[^a-z0-9]/g, '') : p.ability; };
  // weathers a Pokemon can set, by ability (base or Mega form) or by move
  function weathers(b, p) {
    const out = new Set([WX_AB[p.ability], WX_AB[lastAb(b, p)]].filter(Boolean));
    p.moveSlots.forEach(s => { const w = WX_MV[s.id]; if (w) out.add(w === 1 ? s.id : w); });
    return out;
  }
  function usesWeather(b, p, W) {
    if ([p.ability, lastAb(b, p)].some(a => WX_USE[a] === W)) return true;
    return p.moveSlots.some(s => { const m = b.dex.moves.get(s.id); return m.category !== 'Status' && m.type === WX_BOOST[W] || (WX_MOVES[W] || []).includes(s.id); });
  }
  // can p stop the condition (tailwind, trickroom or a weather) that `setter` sets? Its own Tailwind only evens the speeds, which is enough
  function denies(b, p, cond, setter, terrain) {
    if (cond !== 'tailwind' && cond !== 'trickroom') return [...weathers(b, p)].some(w => w !== cond);
    if (hasMv(p, 'trickroom') || (cond === 'tailwind' && hasMv(p, 'tailwind'))) return true;
    if (!hasMv(p, 'taunt') || setter.item === 'mentalherb' || ['oblivious', 'aromaveil'].includes(setter.ability)) return false;
    // Taunt must come first: from Prankster (not on Dark types), or from a faster user when the setter has no Prankster
    // and the priority must get through: not Armor Tail and the like on their side, not Psychic Terrain when the setter is on the ground
    const shut = setter.side.pokemon.some(q => NO_PRIORITY.includes(q.ability)) || ((terrain || setter.side.pokemon.some(q => q.ability === 'psychicsurge')) && !setter.getTypes().includes('Flying') && setter.ability !== 'levitate');
    if (p.ability === 'prankster' && !shut) return !setter.getTypes().includes('Dark') && (setter.ability !== 'prankster' || p.storedStats.spe > setter.storedStats.spe);
    return (setter.ability !== 'prankster' || shut) && (cond === 'trickroom' || p.storedStats.spe > setter.storedStats.spe);
  }
  // What the plans of both sides say about my team. Problems, each { t, sev, ... } with species names:
  //  closer { foe, by:[the only one that beats it], two:[pair]|null }: who closes the opponent's plan is beaten by nobody (3) or by one (1)
  //  open   { foe, cover }: an obstacle of my best plan that none of its four removes
  //  cond   { cond, foe (who sets it), users }: its plan rests on Tailwind, Trick Room or a weather that I cannot take away
  //  weak   { d }: its best plan is worth more than mine (shown, never used to rank)
  // ans: foe -> [[mine that beats it by itself, '' or the speed control it needs]]; stop: 'condition|setter' -> mine that can take it away.
  // Two readings are compared through them (compare), because the opponent's best plan may simply become another one. neu (index): the newcomer
  function readTeam(mine, opp, neu) {
    const b = battleOf(mine, opp), A = b.sides[0].pokemon, B = b.sides[1].pokemon;
    const PM = VGCAI.gamePlans(b, b.sides[0]), PH = VGCAI.gamePlans(b, b.sides[1]);
    const out = { me: null, he: null, probs: [], foes: B.map(spOf), neu: neu === undefined ? null : spOf(A[neu]), ans: {}, stop: {} };
    if (!PM.length || !PH.length) return out;
    const M = PM[0], H = PH[0], nA = i => i >= 0 ? spOf(A[i]) : null, nB = i => i >= 0 ? spOf(B[i]) : null, P = out.probs;
    const tell = (p, n) => ({ s: +p.s.toFixed(2), p: n(p.p), mega: n(p.mega), speed: p.speed, setter: n(p.setter), weather: p.weather, wx: n(p.wxSetter), sub: p.sub.map(n) });
    out.me = tell(M, nA); out.he = tell(H, nB);
    const beats = (i, j) => PM.some(p => p.p === i && p.beats.includes(j)) && !(H.speed === 'trickroom' && j === H.p && H.beats.includes(i));
    B.forEach((q, j) => { out.ans[nB(j)] = A.map((p, i) => i).filter(i => beats(i, j)).map(i => [nA(i), PM.some(p => p.p === i && !p.speed && p.beats.includes(j)) ? '' : PM.find(p => p.p === i && p.beats.includes(j)).speed]); });
    const terrain = A.some(p => p.ability === 'psychicsurge');
    B.forEach((q, j) => ['tailwind', 'trickroom'].filter(c => hasMv(q, c)).concat([...weathers(b, q)]).forEach(c => { out.stop[c + '|' + nB(j)] = A.filter(p => denies(b, p, c, q, terrain)).map(spOf); }));
    const by = A.map((p, i) => i).filter(i => beats(i, H.p)), ob = M.obstacles.find(o => o.foe === H.p), two = ob && ob.both && !ob.by.length ? ob.both.map(nA) : null;
    if (by.length < 2) P.push({ t: 'closer', sev: by.length || two ? 1 : 3, foe: nB(H.p), by: by.map(nA), how: by.length ? out.ans[nB(H.p)].find(x => x[0] === nA(by[0]))[1] : '', two: by.length ? null : two });
    for (const j of M.open) if (j !== H.p || by.length >= 2) { const c = M.obstacles.some(o => o.foe === j); P.push({ t: 'open', sev: c ? 0.5 : 1, foe: nB(j), me: nA(M.p), cover: c }); }
    const stop = (cond, k, users) => { if (!(out.stop[cond + '|' + nB(k)] || []).length) P.push({ t: 'cond', sev: 1.5, cond, foe: nB(k), users }); };
    if (H.speed) { const s0 = Math.max(...PH.filter(p => !p.speed).map(p => p.s)); if (H.s - s0 >= 0.5) stop(H.speed, H.setter, [nB(H.p)]); }
    if (H.weather) { const u = H.sub.filter(i => i !== H.wxSetter && usesWeather(b, B[i], H.weather)); if (u.length) stop(H.weather, H.wxSetter, u.map(nB)); }
    if (H.s > M.s) P.push({ t: 'weak', sev: Math.min(2, H.s - M.s), d: +(H.s - M.s).toFixed(1) });
    return out;
  }
  // a set as it fights: in its Mega form when it holds its stone
  function megaSet(set) {
    const b = battleOf([set], [set]), m = megaSpecies(b, b.sides[0].pokemon[0]);
    return m ? Object.assign({}, set, { species: m.name, name: m.name, ability: m.abilities[0] }) : set;
  }
  function match(job) {
    const foes = job.opps.map(t => readable(toSets(t)).map(megaSet));
    return job.sets.map(t => {
      const raw = readable(toSets(t)), set = megaSet(raw[0]);
      const v = foes.map(F => { const b = battleOf([set], F), p = b.sides[0].pokemon[0]; return b.sides[1].pokemon.map(f => +VGCAI.matchup(b, p, [f]).toFixed(3)); });
      // what it can do about each problem: conditions it stops (by opponent and setter), and how it covers a team-mate from each foe
      const can = job.opps.map(o => {
        const b = battleOf(raw, toSets(o)), p = b.sides[0].pokemon[0], B = b.sides[1].pokemon;
        return B.map(f => {
          const hits = f.moveSlots.map(s => b.dex.moves.get(s.id)).filter(m => m.category !== 'Status'), ph = hits.filter(m => m.category === 'Physical').length, ty = f.getTypes();
          const single = hits.some(m => !['allAdjacent', 'allAdjacentFoes'].includes(m.target)), terrain = B.some(q => q.ability === 'psychicsurge') || p.ability === 'psychicsurge';
          return { d: ['tailwind', 'trickroom', 'raindance', 'sunnyday', 'sandstorm', 'snowscape'].filter(c => denies(b, p, c, f)),
            g: (single && hasMv(p, 'followme')) || (single && hasMv(p, 'ragepowder') && !ty.includes('Grass') && f.ability !== 'overcoat' && f.item !== 'safetygoggles')
              || (hasMv(p, 'fakeout') && !ty.includes('Ghost') && !terrain && !['innerfocus', 'shielddust', 'armortail', 'queenlymajesty', 'dazzling'].includes(f.ability) && f.item !== 'covertcloak')
              || (((p.ability === 'intimidate' && !INTIM_PROOF.includes(f.ability) && !['clearamulet', 'whiteherb'].includes(f.item)) || hasMv(p, 'reflect')) && ph * 2 > hits.length) || (hasMv(p, 'lightscreen') && ph * 2 < hits.length) || hasMv(p, 'auroraveil') ? 1 : 0 };
        });
      });
      // the weathers it brings by ability or lives on (Swift Swim...), and its number in the Pokedex (two forms of a species cannot be together)
      const b = battleOf(raw, raw), p = b.sides[0].pokemon[0], ab = [p.ability, lastAb(b, p)];
      return { v, can, num: p.species.num, sets: ab.map(a => WX_AB[a]).filter(Boolean), wants: ab.map(a => WX_AB[a] || WX_USE[a]).filter(Boolean) };
    });
  }
  // games of one version against one opponent. fall: in how many of my losses the Pokemon the AI was playing for fell by turn 2, and to whom
  function play(job) {
    const a = toSets(job.mine), b = toSets(job.opp), ai = job.ai === 'smart' ? {} : { mode: 'heuristic' };
    const fixed = job.oppPick ? [null, 'team ' + job.oppPick.map(k => k + 1).join(', ')] : null;
    const r = { out: [], fallbacks: 0, fall: {}, tops: [{}, {}], games: [] };
    for (let i = 0; i < job.n; i++) {
      let x; try { x = VGCSim.playOne(a, b, job.seed + i, ['A', 'B'], job.diag ? 'flow' : false, ai, fixed); } catch (e) { r.out.push(null); continue; }
      r.out.push(x.winner === 0 ? 1 : x.winner === 1 ? 0 : 0.5); r.fallbacks += x.errors.length;
      if (job.diag && x.picks) x.picks.forEach((c, s) => tally(r.tops[s], idxOf(c), s ? b : a, x.winner === s, x.finisher && x.finisher[s], x.flow.turns.flatMap(t => t.fx).filter(q => q[0] === s && q[2]).map(q => q[2])));
      if (job.keep && x.winner >= 0) r.games.push({ i: job.from + i, picks: x.picks, winner: x.winner, turns: x.turns, flow: x.flow });
      const key = job.diag && x.winner === 1 && x.finisher && x.finisher[0];
      if (!key) continue;
      const f = r.fall[key] || (r.fall[key] = { loss: 0, early: 0, by: {} }); f.loss++;
      for (const t of x.flow.turns) if (t.n <= 2) for (const k of t.ko) if (k[0] === 0 && sameMon(k[1], key)) {
        f.early++; const h = k[3] ? null : t.acts[k[2] - 1]; if (h && h[0] === 1 && h[4] === 0) f.by[h[1]] = (f.by[h[1]] || 0) + 1;
      }
    }
    return r;
  }
  // the fours a side brings: { 'a,b|c,d': { lead, back (species), idx, g, w, fin, mega } }, as r.myPicks in worker.js
  const idxOf = c => c.replace('team ', '').split(',').map(x => +x.trim() - 1);
  function tally(T, idx, sets, won, fin, megas) {
    const lead = idx.slice(0, 2), back = idx.slice(2, 4).sort((p, q) => p - q), k = lead + '|' + back;
    const P = T[k] || (T[k] = { lead: lead.map(i => sets[i].species), back: back.map(i => sets[i].species), idx: lead.concat(back), g: 0, w: 0, fin: {}, mega: {} });
    P.g++; if (won) P.w++; if (fin) P.fin[fin] = (P.fin[fin] || 0) + 1; megas.forEach(m => { P.mega[m] = (P.mega[m] || 0) + 1; });
  }
  // The game plan of my team against one opponent, with the fours really brought (tops: [mine, theirs], from the games) or, before any game,
  // with those the AI chooses in job.n team previews. neu: index of the newcomer -> in how many of them it is brought and leads
  function role(job) {
    const a = toSets(job.mine), b = toSets(job.opp); let tops = job.tops;
    if (!tops) {
      tops = [{}, {}];
      for (let i = 0; i < job.n; i++) {
        const x = battleOf(a, b), rnd = VGCAI.rngFrom((job.seed + i) * 7919 + 17), his = job.oppPick;
        tally(tops[0], idxOf(VGCAI.chooseTeam(x, x.sides[0], rnd, undefined, his || undefined)), a, false, null, []);
        tally(tops[1], his || idxOf(VGCAI.chooseTeam(x, x.sides[1], rnd)), b, false, null, []);
      }
    }
    const L = tops.map(T => Object.keys(T).map(k => T[k]).sort((p, q) => q.g - p.g || q.w - p.w)), n = L[0].reduce((t, p) => t + p.g, 0), at = f => L[0].reduce((t, p) => t + (f(p) ? p.g : 0), 0);
    if (!L[0].length || !L[1].length) return null;
    const most = o => Object.keys(o).sort((p, q) => o[q] - o[p])[0], x = battleOf(a, b); let plan = null;
    const evolved = p => { const m = most(p.mega); return m && p.lead.concat(p.back).find(s => sameMon(m, s)); };
    // the four to explain: the most used among those with the newcomer when it is brought at least now and then, else the most used of all
    const got = at(p => p.idx.includes(job.neu)), mine = got >= CFG.bench * n && L[0].find(p => p.idx.includes(job.neu)) || L[0][0], top = [mine, L[1][0]];
    try { plan = top.map((p, s) => VGCAI.matchPlan(x, x.sides[s], p.idx, s ? null : job.oppPick || null, most(p.fin), evolved(p))); } catch (e) { plan = null; }
    return { n, got, lead: at(p => p.idx.slice(0, 2).includes(job.neu)), sim: !!job.tops, top: top.map(p => ({ lead: p.lead, back: p.back, g: p.g, w: p.w, mega: p.mega })), plan };
  }
  // One against one with every foe: [its species, my best move, what it takes away in % of the foe's HP, the foe's best move, its %, do I move first? (priority of those moves, then speed)]
  function duels(job) {
    const set = megaSet(readable(toSets(job.set))[0]);
    const best = (b, p, q) => p.moveSlots.map(s => b.dex.moves.get(s.id)).filter(m => m.category !== 'Status' && m.id !== 'fakeout').map(m => [m.name, Math.round(100 * VGCAI.estimate(b, p, q, m.id, ['allAdjacent', 'allAdjacentFoes'].includes(m.target)) / q.maxhp), m.priority > 0 ? 1 : 0]).sort((x, y) => y[1] - x[1])[0] || ['', 0, 0];
    const spe = p => p.storedStats.spe * (p.item === 'choicescarf' ? 1.5 : 1);
    return job.opps.map(o => { const F = readable(toSets(o)).map(megaSet), b = battleOf([set], F), p = b.sides[0].pokemon[0]; return b.sides[1].pokemon.map(f => { const m = best(b, p, f), h = best(b, f, p); return [spOf(f), m[0], m[1], h[0], h[1], (m[2] !== h[2] ? m[2] > h[2] : spe(p) > spe(f)) ? 1 : 0]; }); });
  }
  const root = s => s.replace(/-Mega.*$/, '');
  const sameMon = (a, b) => a === b || (/-Mega/.test(a) && (root(a) === b || b.startsWith(root(a) + '-')));
  function handle(job) {
    if (job.op === 'read') return readTeam(readable(toSets(job.mine)), readable(toSets(job.opp)));
    if (job.op === 'match') return match(job);
    if (job.op === 'play') return play(job);
    if (job.op === 'role') return role(job);
    if (job.op === 'duels') return duels(job);
    if (job.op === 'swap') { const o = readable(toSets(job.opp)); return job.pairs.map(p => readTeam(readable(toSets(swapText(job.team, p.out, p.set))), o, p.out == null ? job.team.length : p.out)); }
    throw new Error('lavoro sconosciuto: ' + job.op);
  }

  // ---------- the half without the engine ----------
  const swapText = (team, out, set) => (out == null ? team.concat([set]) : team.map((t, i) => i === out ? set : t)).join('\n\n');
  const sevOf = r => r.probs.reduce((t, p) => t + (p.t === 'weak' ? 0 : p.sev), 0);
  const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
  const perOpp = (total, k) => Math.ceil(total / k);
  const okOf = o => o.filter(x => x !== null);
  // win % with every opponent worth the same; games the engine could not finish are left out
  function rate(outs) { return 100 * mean(outs.map(okOf).filter(o => o.length).map(mean)); }
  // game by game difference on the same seeds, stratified by opponent
  function verdict(base, cand, z) {
    let n = 0, varSum = 0; const byOpp = [], D = [];
    base.forEach((o, k) => {
      const b = [], c = []; o.forEach((x, i) => { const y = cand[k][i]; if (x !== null && y !== null && y !== undefined) { b.push(x); c.push(y); } });
      if (!b.length) return;
      const d = b.map((x, i) => c[i] - x), m = mean(d);
      D.push(m); n += d.length; varSum += d.length > 1 ? d.reduce((t, x) => t + (x - m) * (x - m), 0) / (d.length - 1) / d.length : 1;
      byOpp.push({ o: k, base: 100 * mean(b), wr: 100 * mean(c), n: d.length });
    });
    const diff = 100 * mean(D), se = D.length ? 100 * Math.sqrt(varSum) / D.length : 100, lo = diff - z * se, hi = diff + z * se;
    return { kind: lo > 0 ? 'ok' : diff >= Math.max(CFG.maybe, CFG.maybeSe * se) ? 'maybe' : 'no', diff, lo, hi, n,
      base: mean(byOpp.map(x => x.base)), wr: mean(byOpp.map(x => x.wr)), byOpp };
  }
  function sumFall(list) {
    const F = {}; let losses = 0;
    list.forEach(r => { r.out.forEach(x => { if (x === 0) losses++; }); Object.keys(r.fall).forEach(k => { const f = F[k] || (F[k] = { sp: k, loss: 0, early: 0, by: {} }), x = r.fall[k]; f.loss += x.loss; f.early += x.early; Object.keys(x.by).forEach(b => { f.by[b] = (f.by[b] || 0) + x.by[b]; }); }); });
    const top = Object.keys(F).map(k => F[k]).filter(f => f.early >= CFG.minCase && f.early >= CFG.fall * f.loss).sort((a, b) => b.early - a.early)[0];
    return { losses, top: top ? { sp: top.sp, loss: top.loss, early: top.early, by: Object.keys(top.by).sort((a, b) => top.by[b] - top.by[a]).slice(0, 2) } : null };
  }
  function check(x) {
    if (!x.opps.length) return 'Scegli almeno un matchup.';
    if (x.opps.length > CFG.maxOpp) return 'Al massimo ' + CFG.maxOpp + ' team per volta.';
    if (x.team.length < 4) return 'Servono almeno 4 Pokémon con mosse.';
    if (x.team.length > 5 && x.locked.length >= x.team.length) return 'Sblocca almeno un Pokémon.';
    return null;
  }
  // may this set take the place of `out`? No repeated species or item, two Mega Stones at most (or as many as before)
  function legal(team, out, s) {
    const rest = team.filter((_, i) => i !== out), stones = rest.filter(m => m.mega).length;
    return !rest.some(m => m.base === s.base || (s.num && m.num === s.num) || (s.item && m.item === s.item)) && !(s.mega && stones >= 2) && !(out != null && team[out].base === s.base);
  }
  // the most common team-mate in the top teams that already have two of mine (or one, or any): what anyone would add
  function obvious(x) { for (const n of [2, 1, 0]) { const s = obviousOf(x, n); if (s) return Object.assign({}, s, { shared: n }); } return null; }
  function obviousOf(x, least) {
    const mine = new Set(x.team.map(m => m.base)), c = {};
    x.metaTeams.forEach(t => { if (t.filter(b => mine.has(b)).length >= least) t.forEach(b => { if (!mine.has(b)) c[b] = (c[b] || 0) + 1; }); });
    for (const b of Object.keys(c).sort((p, q) => c[q] - c[p] || (p < q ? -1 : 1))) { const s = x.pool.filter(m => m.base === b && legal(x.team, null, m)).sort((p, q) => q.n - p.n)[0]; if (s) return s; }
    return null;
  }
  // the short list by kind of change. M = match results, foesOf = species of each opponent, probs = [[problems] per opponent], fall: from the games
  // Only 4 of 6 are brought: against an opponent it does badly with, a Pokemon stays on the bench and costs nothing. Its worth there is never below
  // that of the 4th best of the others (bar: one per opponent)
  const bars = (L, K) => Array.from({ length: K }, (_, o) => { const v = L.map(m => mean(m.v[o])).sort((a, b) => b - a); return v[Math.min(3, v.length - 1)]; });
  const worth = (m, bar) => mean(m.v.map((v, o) => Math.max(0, mean(v) - bar[o])));
  function shortList(pool, M, foesOf, probs, fall, syn, bar) {
    const want = { beat: [], cond: [], guard: [] };
    probs.forEach((P, o) => P.forEach(p => {
      const j = foesOf[o].indexOf(p.foe); if (j < 0) return;
      if (p.t === 'closer' || p.t === 'open') want.beat.push([o, j, p.sev]); else if (p.t === 'cond') want.cond.push([o, j, p.cond]);
    }));
    if (fall) fall.by.forEach(sp => foesOf.forEach((F, o) => F.forEach((f, j) => { if (sameMon(sp, f)) want.guard.push([o, j]); })));
    const all = M.map(m => bar ? worth(m, bar) + mean(bar) + 0.1 * mean(m.v.map(mean)) : mean(m.v.map(mean)));
    const val = {
      solid: k => all[k],
      mate: k => syn && syn[pool[k].base] > 0 ? syn[pool[k].base] + all[k] : null,
      beat: k => want.beat.length ? want.beat.reduce((t, w) => t + w[2] * M[k].v[w[0]][w[1]], 0) / want.beat.reduce((t, w) => t + w[2], 0) + 0.3 * all[k] : null,
      cond: k => { const h = want.cond.filter(w => M[k].can[w[0]][w[1]].d.includes(w[2])).length; return h ? h / want.cond.length + all[k] : null; },
      guard: k => { const h = want.guard.filter(w => M[k].can[w[0]][w[1]].g).length; return h && pool[k].util >= 2 ? h / want.guard.length + all[k] : null; },
    };
    const out = [], seen = new Set();
    for (const kind of ['beat', 'cond', 'guard', 'mate', 'solid']) {
      const L = pool.map((_, k) => ({ k, s: val[kind](k) })).filter(x => x.s !== null).sort((a, b) => b.s - a.s || a.k - b.k), sp = new Set();
      for (const x of L) { if (sp.size >= CFG.short) break; const b = pool[x.k].base; if (sp.has(b)) continue; sp.add(b); if (!seen.has(x.k)) { seen.add(x.k); out.push({ k: x.k, kind, mu: all[x.k] }); } }
    }
    return out;
  }
  // how much more often than by chance each species is found next to mine in the top teams (mean log2 lift, damped when seen little)
  // top teams where b plays with at least two of these
  const together = (x, b, mates) => x.metaTeams.filter(t => t.includes(b) && mates.filter(m => t.includes(m)).length >= 2).length;
  // more often together than their use alone would say; only for those seen in at least CFG.seen teams with two of mine
  function synergy(x) {
    const N = x.metaTeams.length, f = {}, co = {}, mine = x.team.map(m => m.base), out = {};
    x.metaTeams.forEach(t => { const s = new Set(t); s.forEach(b => { f[b] = (f[b] || 0) + 1; mine.forEach(m => { if (m !== b && s.has(m)) co[m + '|' + b] = (co[m + '|' + b] || 0) + 1; }); }); });
    Object.keys(f).forEach(b => { if (!mine.includes(b) && together(x, b, mine) >= CFG.seen) out[b] = mean(mine.map(m => Math.log2(((co[m + '|' + b] || 0) + 2) / ((f[m] || 0) * f[b] / N + 2)))); });
    return out;
  }
  const probKey = p => p.t + '|' + (p.t === 'cond' ? p.cond : p.foe || '');
  // problems of `before` that the newcomer solves by itself (it beats that foe, or takes the condition away), and new ones, per opponent.
  // A problem that disappears only because the opponent's best plan is now another one is not a merit (weak is left out: a score, not a fact)
  function compare(before, after) {
    const fixes = [], adds = [];
    before.forEach((r, o) => {
      const a = after[o].probs.filter(p => p.t !== 'weak'), b = r.probs.filter(p => p.t !== 'weak'), sev = (L, p) => { const x = L.find(q => probKey(q) === probKey(p)); return x ? x.sev : 0; };
      const A = after[o], ans = (r, f) => (r.ans && r.ans[f]) || [], stop = (r, p) => (r.stop && r.stop[p.cond + '|' + p.foe]) || [], me = p => ans(A, p.foe).find(x => x[0] === A.neu);
      b.forEach(p => { if (sev(a, p) < p.sev && (p.t === 'cond' ? stop(A, p).includes(A.neu) : me(p))) fixes.push(Object.assign({ o }, p, { how: p.t === 'cond' ? '' : me(p)[1] })); });
      // lost: fewer of mine beat it by themselves, or the two that took it away together are no longer both there
      const lost = p => ans(A, p.foe).length < ans(r, p.foe).length || (p.t === 'closer' && !p.two && !p.by.length && b.some(q => q.t === 'closer' && q.foe === p.foe && q.two));
      a.forEach(p => { if (sev(b, p) < p.sev && (p.t === 'cond' ? stop(r, p).length > 0 : lost(p))) adds.push(Object.assign({ o }, p)); });
    });
    return { fixes, adds };
  }
  // the ones that go on to the games: the best of each kind of change in turn (no kind is trusted alone), with room for different
  // species and different Pokemon leaving; new Mega Stones take at most CFG.megas places
  function pickCands(list, outs) {
    const perOut = Math.max(CFG.perOut, Math.ceil(CFG.cands / Math.max(1, outs))), out = [], sp = {}, by = {};
    const fits = c => !out.includes(c) && (sp[c.set.base] || 0) < CFG.perSpecies && (c.out == null || (by[c.out] || 0) < perOut) && !out.some(x => x.out === c.out && x.set === c.set);
    let megas = 0;
    const add = c => { out.push(c); if (c.set.mega) megas++; sp[c.set.base] = (sp[c.set.base] || 0) + 1; by[c.out] = (by[c.out] || 0) + 1; };
    const L = list.slice().sort((a, b) => b.score - a.score || a.id - b.id);
    for (let more = true; more && out.length < CFG.cands;) {
      more = false;
      for (const w of ['beat', 'cond', 'guard', 'mate', 'solid']) { if (out.length >= CFG.cands) break; const c = L.find(q => q.kind === w && fits(q) && !(q.set.mega && megas >= CFG.megas)); if (c) { add(c); more = true; } }
    }
    return out.sort((a, b) => b.score - a.score || a.id - b.id);
  }

  async function search(x, env) {
    const bad = check(x); if (bad) throw new Error(bad);
    const K = x.opps.length, team = x.team.map(m => m.text), games = CFG.verify.includes(x.games) ? x.games : CFG.verify[0];
    const fill = team.length < 6, res = { mode: fill ? 'fill' : 'swap', games, crashed: 0, fallbacks: 0, played: { fast: 0, smart: 0 } };
    // play: versions [text] x opponents, `total` games per version split among the opponents, in small jobs -> [[outcomes per opponent] per version]
    async function playAll(texts, total, seed, ai, diag) {
      const n = perOpp(total, K), size = CFG.chunk[ai], jobs = [], at = [];
      for (let from = 0; from < n; from += size) x.opps.forEach((o, k) => texts.forEach((t, v) => { jobs.push({ op: 'play', mine: t, opp: o.text, n: Math.min(size, n - from), seed: seed + from, ai, oppPick: o.pick || undefined, diag: !!diag, keep: !!(diag && ai === 'smart' && env.flows && v), from }); at.push([v, k]); }));
      let done = 0;
      const R = await env.run(jobs, j => { done += j.n; env.games && env.games(done); });
      const out = texts.map(() => x.opps.map(() => [])), raw = texts.map(() => []), opp = texts.map(() => []);
      R.forEach((r, i) => { const [v, k] = at[i]; out[v][k].push(...r.out); raw[v].push(r); opp[v].push(k); res.fallbacks += r.fallbacks; res.crashed += r.out.filter(q => q === null).length; });
      res.played[ai] += n * K * texts.length;
      return { out, raw, opp };
    }
    const phase = (k, name, total) => env.phase && env.phase(k, name, total || 0);
    // 1) plans and 2) a quick look at where the games are lost
    phase(1, 'Leggo i piani');
    const read = await env.run(x.opps.map(o => ({ op: 'read', mine: team.join('\n\n'), opp: o.text })));
    phase(2, 'Cerco dove perdi', perOpp(CFG.diag, K) * K);
    const diag = await playAll([team.join('\n\n')], CFG.diag, CFG.seeds.diag, 'fast', true), fall = sumFall(diag.raw[0]).top;
    res.reads = read; res.diag = { rate: rate(diag.out[0]), by: diag.out[0].map(o => 100 * mean(okOf(o))), fall };
    // 3) candidates
    phase(3, 'Scelgo i cambi da provare');
    const open = x.team.map((_, i) => i).filter(i => !x.locked.includes(i));
    let outs = [null];
    if (!fill) {
      const less = await env.run(open.flatMap(i => x.opps.map(o => ({ op: 'read', mine: team.filter((_, k) => k !== i).join('\n\n'), opp: o.text }))));
      outs = open.map((i, a) => { const R = less.slice(a * K, a * K + K); return { i, s: mean(R.map(sevOf)), h: mean(R.map(r => r.he ? r.he.s : 0)) - mean(R.map(r => r.me ? r.me.s : 0)) }; })
        .sort((a, b) => a.s - b.s || a.h - b.h || a.i - b.i).slice(0, CFG.outs).map(q => q.i);
    }
    const pool = x.pool.filter(s => outs.some(i => legal(x.team, i, s)));
    const slices = []; for (let i = 0; i < pool.length; i += 40) slices.push(pool.slice(i, i + 40));
    const all = [].concat(...await env.run([x.team].concat(slices).map(s => ({ op: 'match', sets: s.map(m => m.text), opps: x.opps.map(o => o.text) }))));
    const MT = all.slice(0, x.team.length), M = all.slice(x.team.length), mates = x.team.map((m, i) => Object.assign({}, m, { num: MT[i].num }));
    pool.forEach((m, i) => { pool[i] = Object.assign({}, m, { num: M[i].num }); });
    // what the change is worth in the direct duels: the newcomer against the one that leaves, each only where it would be brought
    const gain = (k, i) => { const bar = bars(MT.filter((_, j) => j !== i), K); return worth(M[k], bar) - (i === null ? 0 : worth(MT[i], bar)); };
    const base0 = fill ? obvious({ team: mates, pool, metaTeams: x.metaTeams }) : null;
    // a Pokemon that brings or lives on a weather, next to a team-mate that brings another one
    const clash = (k, out) => { const W = [].concat(...MT.filter((_, i) => i !== out).map(t => t.sets)); return W.length && M[k].wants.length && !M[k].wants.some(w => W.includes(w)); };
    const foesOf = read.map(r => r.foes);
    const list = shortList(pool, M, foesOf, read.map(r => r.probs), fall, synergy(x), bars(MT, K));
    const pairs = []; list.forEach(c => outs.forEach(i => { if (legal(mates, i, pool[c.k]) && !(base0 && base0.base === pool[c.k].base)) pairs.push({ id: pairs.length, out: i, set: pool[c.k], kind: c.kind, mu: gain(c.k, i) - (clash(c.k, i) ? 1 : 0) }); }));
    const cut = [], where = []; for (let i = 0; i < pairs.length; i += 6) x.opps.forEach((o, k) => { cut.push({ op: 'swap', team, pairs: pairs.slice(i, i + 6).map(p => ({ out: p.out, set: p.set.text })), opp: o.text }); where.push([i, k]); });
    (await env.run(cut)).forEach((R, a) => R.forEach((r, b) => { const p = pairs[where[a][0] + b]; (p.after = p.after || [])[where[a][1]] = r; }));
    const he0 = mean(read.map(r => r.he ? r.he.s : 0));
    const tot = L => L.reduce((t, p) => t + p.sev, 0);
    pairs.forEach(p => { p.he = mean(p.after.map(r => r.he ? r.he.s : 0)) - he0; Object.assign(p, compare(read, p.after)); p.score = (tot(p.fixes) - tot(p.adds)) / K + 0.5 * p.mu; });
    // a second Mega Stone only if the plan would really evolve it against enough of the opponents
    const used = p => !p.set.mega || !x.team.some((m, i) => m.mega && i !== p.out) || p.after.filter(r => r.me && r.me.mega === r.neu).length >= CFG.megaUse * K;
    const good = pairs.filter(p => used(p) && (fill || p.he <= CFG.worse));
    const cands = pickCands(good.length ? good : pairs, outs.length);
    const tell = p => ({ out: p.out == null ? null : x.team[p.out].id, set: p.set, at: p.out == null ? team.length : p.out, way: p.kind, seen: together(x, p.set.base, x.team.filter((_, i) => i !== p.out).map(m => m.base)), fixes: p.fixes, adds: p.adds, plans: p.after.map(r => ({ me: r.me, he: r.he })), score: +p.score.toFixed(3) });
    res.cands = cands.map(tell);
    // the first ones shown, of different species, with their card: duels, the fours, the plan
    // among the first few species, those the AI would bring in at least one match-up
    const kinds = new Set(), few = res.cands.filter(c => !kinds.has(c.set.base) && kinds.add(c.set.base)).slice(0, 2 * CFG.first);
    const cards = async (L, tops) => {
      const jobs = [], put = [];
      const old = [...new Set(L.map(t => t.out).filter(Boolean))];
      L.forEach(t => { jobs.push({ op: 'duels', set: t.set.text, opps: x.opps.map(o => o.text) }); put.push(r => { t.duels = r; }); t.role = []; });
      old.forEach(id => { jobs.push({ op: 'duels', set: x.team.find(m => m.id === id).text, opps: x.opps.map(o => o.text) }); put.push(r => { L.forEach(t => { if (t.out === id) t.old = r; }); }); });
      L.forEach((t, v) => x.opps.forEach((o, k) => { jobs.push({ op: 'role', mine: swapText(team, t.out == null ? null : t.at, t.set.text), opp: o.text, oppPick: o.pick || undefined, neu: t.at, tops: tops && tops[v][k], n: CFG.looks, seed: CFG.seeds.looks }); put.push(r => { t.role[k] = r; }); }));
      (await env.run(jobs)).forEach((r, i) => put[i](r));
    };
    if (env.estimate) { await cards(few); const on = few.filter(t => t.role.some(r => r && r.got >= CFG.bench * r.n)); res.first = (on.length ? on : few).slice(0, CFG.first); env.estimate(Object.assign({}, res)); }
    if (x.estimateOnly || !cands.length) { res.tips = []; return res; }
    // 4) selection with Fast-Sim, always on new games
    let left = cands.map(p => ({ p, text: swapText(team, p.out, p.set.text), out: x.opps.map(() => []) })), seed = CFG.seeds.select;
    for (const rd of CFG.rounds) {
      if (left.length <= rd.keep && rd !== CFG.rounds[CFG.rounds.length - 1]) continue;
      phase(4, 'Seleziono i cambi', perOpp(rd.games, K) * K * left.length);
      const r = await playAll(left.map(c => c.text), rd.games, seed, 'fast'); seed += perOpp(rd.games, K);
      left.forEach((c, v) => c.out.forEach((o, k) => o.push(...r.out[v][k])));
      left = left.filter(c => { const a = [].concat(...c.out); return a.filter(q => q === null).length <= CFG.maxCrash * a.length; });
      left.sort((a, b) => rate(b.out) - rate(a.out) || a.p.id - b.p.id);
      // how each one did here: the first ones shown stay on the page also when they do not go on
      left.forEach(c => { c.p.sel = { n: okOf([].concat(...c.out)).length, wr: rate(c.out) }; });
      const sp = new Set(), last = rd === CFG.rounds[CFG.rounds.length - 1];
      left = left.filter(c => { if (!last) return true; if (sp.has(c.p.set.base)) return false; sp.add(c.p.set.base); return true; }).slice(0, rd.keep);
    }
    cands.forEach((p, i) => { if (p.sel) res.cands[i].sel = p.sel; });
    // a team to fill has no fair term of comparison without the obvious choice: estimates only
    if (fill && !base0) { res.tips = []; res.tried = []; return res; }
    // 5) check with Deep-Sim on seeds never used: only these numbers are shown
    const now = base0 ? swapText(team, null, base0.text) : team.join('\n\n');
    phase(5, 'Verifico i finalisti', perOpp(games, K) * K * (left.length + 1));
    const V = await playAll([now].concat(left.map(c => c.text)), games, CFG.seeds.verify, 'smart', true);
    res.base = { wr: rate(V.out[0]), n: [].concat(...V.out[0]).filter(q => q !== null).length, by: V.out[0].map(o => 100 * mean(okOf(o))) };
    res.fall = sumFall(V.raw[0]).top;
    res.tried = left.map((c, i) => Object.assign(tell(c.p), verdict(V.out[0], V.out[i + 1], CFG.z)));
    // the fours brought in those very games, by version and opponent
    const fours = V.raw.map((L, v) => x.opps.map((_, k) => { const T = [{}, {}]; L.forEach((r, i) => { if (V.opp[v][i] === k) r.tops.forEach((S, s) => Object.keys(S).forEach(q => { const p = S[q], t = T[s][q] || (T[s][q] = Object.assign({}, p, { g: 0, w: 0, fin: {}, mega: {} })); t.g += p.g; t.w += p.w; ['fin', 'mega'].forEach(f => Object.keys(p[f]).forEach(m => { t[f][m] = (t[f][m] || 0) + p[f][m]; })); })); }); return T; }));
    await cards(res.tried, fours.slice(1));
    // and the usual four of the team as it was, to say who is enough where the newcomer stays out
    res.base.four = fours[0].map(T => { const p = Object.keys(T[0]).map(k => T[0][k]).sort((a, b) => b.g - a.g)[0]; return p ? { lead: p.lead, back: p.back } : null; });
    res.tips = res.tried.filter(t => t.kind !== 'no').sort((a, b) => (b.kind === 'ok') - (a.kind === 'ok') || b.diff - a.diff);
    if (base0) { res.obvious = base0; if (!res.tips.length) { const t = { kind: 'obvious', out: null, at: team.length, set: base0, fixes: [], adds: [] }; await cards([t], [fours[0]]); res.tips = [t]; } }
    // the check is over: whoever stops from here on keeps its result, only without the flowcharts
    if (env.checked) env.checked(Object.assign({}, res));
    // flowcharts of the advice: games already played (and a few more), where the newcomer is brought
    const shown = res.tips.filter(t => t.kind !== 'obvious');
    if (env.flows && shown.length) {
      phase(5, 'Preparo i piani');
      const jobs = [], put = [];
      shown.forEach(t => { const v = res.tried.indexOf(t); t.flows = x.opps.map(() => null); x.opps.forEach((o, k) => {
        const r = t.role[k]; if (!r || r.got < CFG.bench * r.n) return;
        const games = [].concat(...V.raw[v + 1].filter((_, i) => V.opp[v + 1][i] === k).map(q => q.games));
        jobs.push({ op: 'show', mine: swapText(team, t.out == null ? null : t.at, t.set.text), opp: o.text, oppPick: o.pick || undefined, neu: t.at, tops: fours[v + 1][k], games, seed: CFG.seeds.verify }); put.push(f => { t.flows[k] = f; });
      }); });
      (await env.run(jobs)).forEach((f, i) => put[i](f));
    }
    return res;
  }

  // Which job next for each worker. The AI prepares every match-up once per worker (about a second): the games of a version against an
  // opponent stay on the same worker while there is other work. owner (key -> worker) lasts for the whole search.
  function queue(jobs, owner) {
    const G = new Map(), rest = [];
    jobs.forEach((j, i) => { if (j.op !== 'play') { rest.push(i); return; } const k = j.mine + '\n#' + j.opp; if (!G.has(k)) G.set(k, []); G.get(k).push(i); });
    return w => {
      if (rest.length) return rest.shift();
      let own = null, free = null, big = null;
      for (const [k, L] of G) { if (!L.length) continue; if (owner[k] === w) own = own || k; else if (owner[k] === undefined) free = free || k; else if (!big || L.length > G.get(big).length) big = k; }
      const k = own || free || big; if (!k) return -1;
      if (owner[k] === undefined) owner[k] = w;
      return G.get(k).shift();
    };
  }

  g.VGCAdvisor = { queue, CFG, handle, search, check, verdict, rate, perOpp, legal, obvious, shortList, synergy, compare, pickCands, sumFall, sevOf, swapText };
})(typeof window !== 'undefined' ? window : globalThis);
