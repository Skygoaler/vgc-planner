/* VGC Team Planner - "Ottimizza": which change of Pokemon helps a team against the match-ups the player chose.
 * Method, limits and measures: README.md, "Ottimizza". Global VGCAdvisor, two halves in one file:
 *  - handle(job): needs the engine (PS, VGCAI, VGCSim). Runs in the Web Worker, or in a Node thread (bench/advisor.cjs).
 *    jobs: { op:'read', mine, opp }                    -> reading of the game plans (readTeam)
 *          { op:'match', sets:[text], opps:[text] }    -> [{ t: traits, v: [[matchup with each foe] per opp] }], Mega form when it has one
 *          { op:'swap', team:[text], pairs:[{ ch:[[out, set text], ...] }], opp }  -> [reading] (out: index or null; one change, or two for a pair)
 *          { op:'traits', sets:[text] }                -> [{ roles, def (type -> damage taken), gives (weathers), wxSpeed, types, psy }]: how a team is built (build)
 *          { op:'play', mine, opp, n, seed, ai:'smart'|'fast', oppPick, keep, from } -> { out:[1|0.5|0|null], fall, fallbacks, games (keep: turn by turn) }
 *          { op:'show', mine, opp, oppPick, neu, tops, games, seed } -> { win:[game], lose:[game] }: the flowcharts (in worker.js, only with env.flows)
 *  - teamwork(input, env): no opponents and no games: how the members of a team work together, and who would fit in each place (README, "Sinergia nella Squadra").
 *    input: { team, pool, threats }, env: { run }, memo: Map kept by the caller (text -> traits), so that after the first time only new sets are read
 *  - tweak(input, env): the same six Pokemon with one set changed ("Ritocca i set"), games only
 *  - search(input, env): the whole path, no engine: it sends jobs through env.run(jobs, onDone) -> Promise<[result]>.
 *    input: { team:[Mon], locked:[index], opps:[{ name, text, pick }], pool:[Mon], metaTeams:[[base id]], games,
 *             threats:[{ id, u, text }] (optional: the most used species of the meta, for the holes a change opens: only told, never used to choose) }
 *    Mon = { id, base, mega (bool), item, text (Showdown set), util (support moves and abilities, 0+), n (times seen, pool only) }
 *    env: { run, phase(name, total games), games(done), estimate(partial result), checked(result without flowcharts), flows (bool: turn-by-turn games for the cards of the advice) }
 * No game is random: same input, same result. Wins are always "out of N games between two AIs". */
(function (g) {
  'use strict';
  const CFG = {
    maxOpp: 5, diag: 200, short: 8, outs: 3, without: 60, perOut: 3, cands: 60, pairs: 16, ones: 44, cores: 42, perSpecies: 3, worse: 0.4, megaUse: 0.4, megas: 15, seen: 5, first: 3, looks: 8, bench: 0.2,
    core: { teams: 5, lift: 0.7 }, // two species that make a core: seen together in at least so many top teams, this much (log2) more often than by chance
    rounds: [{ games: 14, keep: 20 }, { games: 30, keep: 8 }, { games: 60, keep: 4 }, { games: 60, keep: 3 }], verify: [250, 400, 800],
    z: 2.39, zOpp: 2, opp: 8, drop: 3, maybeSe: 1.5, maybe: 3, minOpp: 80, minCase: 5, fall: 0.4, maxCrash: 0.05, build: { weak: 3, res: 1, role: 0.25, type: 0.15, used: 10, very: 20 }, syn: { w: 0.8, low: 0.5 }, mates: { seen: 3, show: 6 }, chunk: { fast: 25, smart: 10 },
    tw: { cands: 12, rounds: [{ games: 60, keep: 7 }, { games: 90, keep: 3 }], shrink: 150, calc: 3 }, // «Ritocca i set»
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
    // a weather goes away only with an ability that brings another one by coming in: Rain Dance by hand costs a turn, and a rare set had won the card with it
    if (cond !== 'tailwind' && cond !== 'trickroom') return [p.ability, lastAb(b, p)].some(a => WX_AB[a] && WX_AB[a] !== cond);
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
  // alt: the best plan that rests on a newcomer (it closes the game, or sets the speed control or the weather); neu: index, or [two indexes]
  function readTeam(mine, opp, neu) {
    const b = battleOf(mine, opp), A = b.sides[0].pokemon, B = b.sides[1].pokemon;
    const PM = VGCAI.gamePlans(b, b.sides[0]), PH = VGCAI.gamePlans(b, b.sides[1]);
    const out = { me: null, he: null, probs: [], foes: B.map(spOf), neu: neu === undefined ? null : [].concat(neu).map(i => spOf(A[i])), alt: null, ans: {}, stop: {} };
    if (!PM.length || !PH.length) return out;
    const M = PM[0], H = PH[0], nA = i => i >= 0 ? spOf(A[i]) : null, nB = i => i >= 0 ? spOf(B[i]) : null, P = out.probs;
    const tell = (p, n) => ({ s: +p.s.toFixed(2), p: n(p.p), mega: n(p.mega), speed: p.speed, setter: n(p.setter), weather: p.weather, wx: n(p.wxSetter), sub: p.sub.map(n) });
    out.me = tell(M, nA); out.he = tell(H, nB);
    if (neu !== undefined) { const N = [].concat(neu), a = PM.find(p => N.includes(p.p) || N.includes(p.setter) || N.includes(p.wxSetter)); if (a) out.alt = tell(a, nA); }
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
      return { v, can, num: p.species.num, sets: ab.map(a => WX_AB[a]).filter(Boolean), gives: [...weathers(b, p)].concat(['tailwind', 'trickroom'].filter(c => hasMv(p, c))), wants: ab.map(a => WX_AB[a] || WX_USE[a]).filter(Boolean) };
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
  // with those the AI chooses in job.n team previews. neu: index of the newcomer (or [two] for a pair) -> in how many of them it is brought (at least one of a pair; all: both) and leads
  function role(job) {
    const a = toSets(job.mine), b = toSets(job.opp); let tops = job.tops;
    if (!tops) {
      tops = [{}, {}];
      for (let i = 0; i < job.n; i++) {
        const x = battleOf(a, b), rnd = VGCAI.rngFrom((job.seed + i) * 7919 + 17), his = job.oppPick;
        tally(tops[0], idxOf(VGCAI.chooseTeam(x, x.sides[0], rnd)), a, false, null, []);
        tally(tops[1], his || idxOf(VGCAI.chooseTeam(x, x.sides[1], rnd)), b, false, null, []);
      }
    }
    const L = tops.map(T => Object.keys(T).map(k => T[k]).sort((p, q) => q.g - p.g || q.w - p.w)), n = L[0].reduce((t, p) => t + p.g, 0), at = f => L[0].reduce((t, p) => t + (f(p) ? p.g : 0), 0);
    if (!L[0].length || !L[1].length) return null;
    const most = o => Object.keys(o).sort((p, q) => o[q] - o[p])[0], x = battleOf(a, b); let plan = null;
    const evolved = p => { const m = most(p.mega); return m && p.lead.concat(p.back).find(s => sameMon(m, s)); };
    // the four to explain: the most used among those with the newcomer when it is brought at least now and then, else the most used of all
    const N = [].concat(job.neu), any = I => N.some(i => I.includes(i)), whole = I => N.every(i => I.includes(i)), all = at(p => whole(p.idx));
    const got = at(p => any(p.idx)), mine = N.length > 1 && all >= CFG.bench * n && L[0].find(p => whole(p.idx)) || got >= CFG.bench * n && L[0].find(p => any(p.idx)) || L[0][0], top = [mine, L[1][0]];
    try { plan = top.map((p, s) => VGCAI.matchPlan(x, x.sides[s], p.idx, most(p.fin), evolved(p))); } catch (e) { plan = null; }
    return { n, got, all, each: N.map(i => at(p => p.idx.includes(i))), lead: at(p => any(p.idx.slice(0, 2))), sim: !!job.tops, top: top.map(p => ({ lead: p.lead, back: p.back, g: p.g, w: p.w, mega: p.mega })), plan };
  }
  // One against one with every foe: [its species, my best move, what it takes away in % of the foe's HP, the foe's best move, its %, do I move first? (priority of those moves, then speed)]
  function duels(job) {
    const set = megaSet(readable(toSets(job.set))[0]);
    const best = (b, p, q) => p.moveSlots.map(s => b.dex.moves.get(s.id)).filter(m => m.category !== 'Status' && m.id !== 'fakeout').map(m => [m.name, Math.round(100 * VGCAI.estimate(b, p, q, m.id, ['allAdjacent', 'allAdjacentFoes'].includes(m.target)) / q.maxhp), m.priority > 0 ? 1 : 0]).sort((x, y) => y[1] - x[1])[0] || ['', 0, 0];
    const spe = p => p.storedStats.spe * (p.item === 'choicescarf' ? 1.5 : 1);
    return job.opps.map(o => { const F = readable(toSets(o)).map(megaSet), b = battleOf([set], F), p = b.sides[0].pokemon[0]; return b.sides[1].pokemon.map(f => { const m = best(b, p, f), h = best(b, f, p); return [spOf(f), m[0], m[1], h[0], h[1], (m[2] !== h[2] ? m[2] > h[2] : spe(p) > spe(f)) ? 1 : 0]; }); });
  }
  // How a set takes part in a team, from its moves, ability and item. Attack-raising and Speed-lowering moves come from the Dex.
  const ROLE_MV = {
    pivot: ['partingshot', 'uturn', 'voltswitch', 'flipturn', 'teleport', 'chillyreception', 'shedtail', 'batonpass'],
    guard: ['reflect', 'lightscreen', 'auroraveil', 'wideguard', 'quickguard', 'willowisp', 'snarl', 'strugglebug', 'lifedew', 'pollenpuff', 'partingshot'],
    disrupt: ['fakeout', 'followme', 'ragepowder', 'spore', 'sleeppowder', 'hypnosis', 'yawn', 'taunt', 'encore', 'disable', 'imprison', 'quash', 'allyswitch'],
    boost: ['helpinghand', 'coaching', 'howl', 'decorate', 'faketears', 'screech'],
    speed: ['tailwind', 'trickroom', 'thunderwave', 'nuzzle', 'scaryface', 'stringshot', 'cottonspore'],
    setup: ['electroshot', 'meteorbeam', 'bellydrum'],
  };
  const ROLE_AB = { pivot: ['regenerator'], guard: ['intimidate', 'hospitality', 'friendguard', 'grassysurge'], disrupt: ['shadowtag'], boost: ['powerspot'], speed: [], setup: ['stamina'], terrain: ['grassysurge', 'psychicsurge', 'electricsurge', 'mistysurge'] };
  // what gives a set one of the roles called missing, for the cards: ['mv', id], ['ab', id], ['item', id] or null (only thanks to a team-mate)
  const SLOW = ['icywind', 'electroweb', 'rocktomb', 'bulldoze', 'lowsweep', 'mudshot', 'glaciate', 'drumbeating', 'pounce'];
  function roleBy(r, mv, abs, item) {
    const m = ROLE_MV[r].concat(r === 'speed' ? SLOW : []).find(q => mv.includes(q)), a = (ROLE_AB[r] || []).concat(r === 'speed' ? ['swiftswim', 'chlorophyll', 'sandrush', 'slushrush', 'unburden'] : []).find(q => abs.includes(q));
    return m ? ['mv', m] : a ? ['ab', a] : r === 'pivot' && item === 'ejectbutton' ? ['item', item] : null;
  }
  const TERRAIN = { grassysurge: 'Grass', psychicsurge: 'Psychic', electricsurge: 'Electric', mistysurge: 'Fairy' };
  // as IMMUNE in index.html
  const AB_DEF = { levitate: { Ground: 0 }, eartheater: { Ground: 0 }, flashfire: { Fire: 0 }, wellbakedbody: { Fire: 0 }, waterabsorb: { Water: 0 }, stormdrain: { Water: 0 }, dryskin: { Water: 0 }, voltabsorb: { Electric: 0 },
    lightningrod: { Electric: 0 }, motordrive: { Electric: 0 }, sapsipper: { Grass: 0 }, thickfat: { Fire: 0.5, Ice: 0.5 }, heatproof: { Fire: 0.5 }, waterbubble: { Fire: 0.5 }, purifyingsalt: { Ghost: 0.5 } };
  const spent = i => !!(i.isBerry || i.isGem || /(seed|herb)$/.test(i.id)); // items that Unburden can count on losing
  function traits(job) {
    return job.sets.map(t => {
      const raw = toSets(t)[0], b = battleOf([raw], [raw]), p = b.sides[0].pokemon[0], mega = megaSpecies(b, p), abs = [p.ability, lastAb(b, p)], roles = [];
      const mv = p.moveSlots.map(s => b.dex.moves.get(s.id)), up = m => m.category === 'Status' && m.target === 'self' && m.boosts && (m.boosts.atk > 0 || m.boosts.spa > 0);
      const slow = m => (m.secondaries || []).some(q => q.chance === 100 && q.boosts && q.boosts.spe < 0);
      Object.keys(ROLE_MV).forEach(r => { if (mv.some(m => ROLE_MV[r].includes(m.id) || (r === 'setup' && up(m)) || (r === 'speed' && slow(m))) || abs.some(a => ROLE_AB[r].includes(a)) || (r === 'pivot' && p.item === 'ejectbutton') || (r === 'speed' && abs.includes('unburden') && spent(b.dex.items.get(p.item)))) roles.push(r); });
      const gives = [...weathers(b, p)]; if (gives.length) roles.push('weather'); if (abs.some(a => ROLE_AB.terrain.includes(a))) roles.push('terrain');
      const types = (mega || p.species).types, ab = AB_DEF[lastAb(b, p)] || {}, def = {};
      b.dex.types.names().filter(q => q !== 'Stellar').forEach(q => { def[q] = (b.dex.getImmunity(q, types) ? Math.pow(2, b.dex.getEffectiveness(q, types)) : 0) * (ab[q] === undefined ? 1 : ab[q]); });
      const q = battleOf([megaSet(raw)], [raw]).sides[0].pokemon[0], att = mv.filter(m => m.category !== 'Status'), stat = m => q.storedStats[m.category === 'Physical' ? 'atk' : 'spa'];
      // what the links between two team-mates need (link)
      const f = { mv: mv.map(m => m.id), abs, item: p.item, ground: !types.includes('Flying') && lastAb(b, p) !== 'levitate', ter: abs.map(a => TERRAIN[a]).filter(Boolean)[0] || '', sets: abs.map(a => WX_AB[a]).filter(Boolean),
        setup: roles.includes('setup'), spe: q.storedStats.spe * (p.item === 'choicescarf' ? 1.5 : 1), bulk: q.maxhp * Math.min(q.storedStats.def, q.storedStats.spd),
        pow: Math.max(0, ...att.map(m => m.basePower * (types.includes(m.type) ? 1.5 : 1) * stat(m) * (Array.isArray(m.multihit) ? 3 : m.multihit || 1))),
        att: att.map(m => ({ id: m.id, t: m.type, all: m.target === 'allAdjacent', spread: /^allAdjacent/.test(m.target), pri: m.priority })) };
      return { f, num: p.species.num, roles, def, gives, types, psy: abs.includes('psychicsurge'), wxSpeed: abs.filter(a => ['swiftswim', 'chlorophyll', 'sandrush', 'slushrush'].includes(a)).map(a => WX_USE[a]) };
    });
  }
  const root = s => s.replace(/-Mega.*$/, '');
  const sameMon = (a, b) => a === b || (/-Mega/.test(a) && (root(a) === b || b.startsWith(root(a) + '-')));
  function handle(job) {
    if (job.op === 'read') return readTeam(readable(toSets(job.mine)), readable(toSets(job.opp)));
    if (job.op === 'match') return match(job);
    if (job.op === 'traits') return traits(job);
    if (job.op === 'play') return play(job);
    if (job.op === 'role') return role(job);
    if (job.op === 'duels') return duels(job);
    if (job.op === 'swap') { const o = readable(toSets(job.opp)); return job.pairs.map(p => readTeam(readable(toSets(swapAll(job.team, p.ch))), o, placesOf(job.team.length, p.ch))); }
    throw new Error('lavoro sconosciuto: ' + job.op);
  }

  // ---------- the half without the engine ----------
  // ch: [[out index or null, set text], ...]; the ones without a place to take go at the end, in order
  const swapAll = (team, ch) => team.map((t, i) => { const c = ch.find(q => q[0] === i); return c ? c[1] : t; }).concat(ch.filter(q => q[0] == null).map(q => q[1])).join('\n\n');
  const swapText = (team, out, set) => swapAll(team, [[out, set]]);
  const placesOf = (n, ch) => { let end = n; const L = ch.map(q => q[0] == null ? end++ : q[0]); return L.length > 1 ? L : L[0]; };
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
      const e = d.length > 1 ? 100 * Math.sqrt(d.reduce((t, x) => t + (x - m) * (x - m), 0) / (d.length - 1) / d.length) : 100;
      byOpp.push({ o: k, base: 100 * mean(b), wr: 100 * mean(c), n: d.length, up: 100 * m >= Math.max(CFG.opp, CFG.zOpp * e) });
    });
    const diff = 100 * mean(D), se = D.length ? 100 * Math.sqrt(varSum) / D.length : 100, lo = diff - z * se, hi = diff + z * se;
    // 'part': no gain on the whole, but a clear one against some of the opponents, and nothing thrown away against the others
    return { kind: lo > 0 ? 'ok' : diff >= Math.max(CFG.maybe, CFG.maybeSe * se) ? 'maybe' : byOpp.length > 1 && diff > -CFG.drop && byOpp.some(q => q.up) ? 'part' : 'no', diff, lo, hi, n,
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
  function shortList(pool, M, foesOf, probs, fall, syn, bar, now, TR) {
    const want = { beat: [], cond: [], guard: [] };
    probs.forEach((P, o) => P.forEach(p => {
      const j = foesOf[o].indexOf(p.foe); if (j < 0) return;
      if (p.t === 'closer' || p.t === 'open') want.beat.push([o, j, p.sev]); else if (p.t === 'cond') want.cond.push([o, j, p.cond]);
    }));
    if (fall) fall.by.forEach(sp => foesOf.forEach((F, o) => F.forEach((f, j) => { if (sameMon(sp, f)) want.guard.push([o, j]); })));
    const all = M.map(m => bar ? worth(m, bar) + mean(bar) + 0.1 * mean(m.v.map(mean)) : mean(m.v.map(mean)));
    const val = {
      solid: k => all[k],
      mate: k => syn && syn[k] > 0.5 ? 2 * syn[k] + 0.3 * all[k] : null, // syn: synergy of each one of the pool with the team, as a place among all (0..1)
      beat: k => want.beat.length ? want.beat.reduce((t, w) => t + w[2] * M[k].v[w[0]][w[1]], 0) / want.beat.reduce((t, w) => t + w[2], 0) + 0.3 * all[k] : null,
      cond: k => { const h = want.cond.filter(w => M[k].can[w[0]][w[1]].d.includes(w[2])).length; return h ? h / want.cond.length + all[k] : null; },
      guard: k => { const h = want.guard.filter(w => M[k].can[w[0]][w[1]].g).length; return h && pool[k].util >= 2 ? h / want.guard.length + all[k] : null; },
      // a role the team lacks; a resistance to a type that hits too many of mine (now: build of my team, TR: traits of the pool)
      role: k => { const h = now ? TR[k].roles.filter(r => now.missing.includes(r)).length : 0; return h ? h / now.missing.length + all[k] : null; },
      cover: k => { const h = now ? now.weak.filter(w => TR[k].def[w.t] < 1).length : 0; return h ? h / now.weak.length + all[k] : null; },
    };
    const out = [], seen = new Set();
    for (const kind of ['beat', 'cond', 'role', 'cover', 'guard', 'mate', 'solid']) {
      const L = pool.map((_, k) => ({ k, s: val[kind](k) })).filter(x => x.s !== null).sort((a, b) => b.s - a.s || a.k - b.k), sp = new Set();
      for (const x of L) { if (sp.size >= CFG.short) break; const b = pool[x.k].base; if (sp.has(b)) continue; sp.add(b); if (!seen.has(x.k)) { seen.add(x.k); out.push({ k: x.k, kind, mu: all[x.k] }); } }
    }
    return out;
  }
  // top teams where b plays with at least two of these
  const together = (x, b, mates) => x.metaTeams.filter(t => t.includes(b) && mates.filter(m => t.includes(m)).length >= 2).length;
  // the species of L that makes the strongest core with b in the top teams: { with, n: teams, lift } or null
  function coreWith(x, b, L) {
    const N = x.metaTeams.length, has = s => x.metaTeams.filter(t => t.includes(s)), B = has(b); let best = null;
    L.forEach(m => { if (m === b) return; const n = B.filter(t => t.includes(m)).length; if (n < CFG.core.teams) return; const lift = Math.log2((n + 2) / (has(m).length * B.length / N + 2)); if (lift >= CFG.core.lift && (!best || lift > best.lift)) best = { with: m, n, lift: +lift.toFixed(2) }; });
    return best;
  }
  // cores of the top teams made of two species that I do not have: [{ a, b (pool indexes, sets seen in the same teams when possible), n, lift }]
  function cores(x, pool) {
    const mine = new Set(x.team.map(m => m.base)), N = x.metaTeams.length, f = {}, co = {}, by = {}, out = [];
    x.metaTeams.forEach(t => { const s = [...new Set(t)].sort(); s.forEach((a, i) => { f[a] = (f[a] || 0) + 1; if (!mine.has(a)) s.slice(i + 1).forEach(b => { if (!mine.has(b)) co[a + '|' + b] = (co[a + '|' + b] || 0) + 1; }); }); });
    pool.forEach((m, k) => (by[m.base] = by[m.base] || []).push(k));
    Object.keys(co).sort().forEach(k => {
      const [a, b] = k.split('|'), n = co[k], lift = Math.log2((n + 2) / (f[a] * f[b] / N + 2));
      if (n < CFG.core.teams || lift < CFG.core.lift || !by[a] || !by[b]) return;
      let best = null;
      by[a].forEach(i => by[b].forEach(j => {
        const p = pool[i], q = pool[j]; if (p.item && p.item === q.item) return;
        const s = (p.at || []).filter(t => (q.at || []).includes(t)).length * 100 + p.n + q.n; if (!best || s > best.s) best = { s, a: i, b: j };
      }));
      if (best) out.push({ a: best.a, b: best.b, n, lift });
    });
    return out;
  }
  // ---------- how the team is built (the player's handbook of team building; README, "Come e costruito il team") ----------
  const NEED = ['speed', 'guard', 'disrupt']; // the roles nearly every top team has (measured): the only ones called missing
  // ---------- synergy: how two sets work together, read from the sets and never from how often they are seen together (README, "Sinergia") ----------
  // weights: fitted on half of the top teams, checked on the other half, then rounded. Links to the left of 0 are clashes
  const LINK = { weather: 5, terrain: 9, trap: 20, draw: 1, cover: 1.2, shield: 0.8, speed: 0.5, types: 1.7, checks: 1.4, wxClash: -1.5, damp: -4, terClash: -12, prio: -3.5, sleep: -20, hit: -1.5, rod: -1, weak: -4 };
  const TER_MV = { Psychic: 'expandingforce', Grass: 'grassyglide', Electric: 'risingvoltage' }, TER_SEED = { Grass: 'grassyseed', Psychic: 'psychicseed', Electric: 'electricseed', Fairy: 'mistyseed' };
  // what a does for b: { kind: [strength 0..1, detail] }. ctx: { u: use of the threats, spe: their speeds, pow, bulk: medians of the pool }
  function helps(a, b, ctx) {
    const A = a.f, B = b.f, out = {}, has = (x, ...m) => m.find(q => x.mv.includes(q)), put = (k, v, d) => { if (v > 0) out[k] = [v, d]; };
    if (!A || !B) return out;
    const lives = a.gives.find(w => b.wxSpeed.includes(w)), uses = lives || a.gives.find(w => B.att.some(m => m.t === WX_BOOST[w] || WX_MOVES[w].includes(m.id)) || B.abs.some(q => WX_USE[q] === w) || (w === 'snowscape' && has(B, 'auroraveil')));
    put('weather', lives ? 1 : uses ? 0.6 : 0, uses);
    if (A.ter) { const m = has(B, TER_MV[A.ter]) || (B.item === TER_SEED[A.ter] ? B.item : ''); put('terrain', m ? 1 : A.ter !== 'Fairy' && B.ground && B.att.some(q => q.t === A.ter) ? 0.5 : 0, m || A.ter); }
    put('trap', A.abs.includes('shadowtag') && has(B, 'perishsong') ? 1 : 0, 'perishsong');
    const rod = A.abs.includes('lightningrod') ? 'Electric' : A.abs.includes('stormdrain') ? 'Water' : ''; put('draw', rod && b.def[rod] > 1 ? 1 : 0, rod);
    const red = has(A, 'followme', 'ragepowder'), fake = has(A, 'fakeout'), g = red ? 1 : fake ? 0.7 : 0, needs = B.setup ? 'setup' : !has(B, 'fakeout') && has(B, 'trickroom', 'tailwind'); if (g && needs) put('cover', g, [red || fake, needs]);
    if (B.pow > ctx.pow && B.bulk < ctx.bulk) put('shield', g || A.abs.includes('intimidate') ? 1 : 0, red || fake || 'intimidate');
    if (ctx.spe.length && B.att.length > 1) {
      const n = c => ctx.spe.filter(c).length, now = n(t => B.spe > t); let v = 0, d = '';
      [['tailwind', 1, t => B.spe * 2 > t], ['trickroom', 1, t => B.spe < t], ['icywind', 0.7, t => B.spe * 1.5 > t], ['electroweb', 0.7, t => B.spe * 1.5 > t]].forEach(q => { if (has(A, q[0])) { const z = q[1] * (n(q[2]) - now); if (z > v) { v = z; d = q[0]; } } });
      put('speed', v / ctx.spe.length, d);
    }
    const W = Object.keys(b.def).filter(t => b.def[t] > 1), R = W.filter(t => a.def[t] < 1); put('types', W.length ? R.length / W.length : 0, R);
    if (a.win && b.win) { const lost = b.win.map((w, i) => i).filter(i => !b.win[i]), mine = lost.filter(i => a.win[i]), sum = L => L.reduce((t, i) => t + ctx.u[i], 0); put('checks', lost.length ? sum(mine) / sum(lost) : 0, mine); }
    return out;
  }
  // how a gets in the way of b
  function harms(a, b) {
    const A = a.f, B = b.f, out = {}, put = (k, v, d) => { if (v > 0) out[k] = [v, d]; };
    if (!A || !B) return out;
    const other = L => A.sets.length && L.length && !L.some(w => A.sets.includes(w));
    put('wxClash', other(B.sets) || other(b.wxSpeed) ? 1 : 0, A.sets[0]);
    const damp = A.sets.includes('sunnyday') ? 'Water' : A.sets.includes('raindance') ? 'Fire' : ''; put('damp', damp && b.types.includes(damp) && B.att.some(m => m.t === damp) ? 1 : 0, [A.sets[0], damp]);
    put('terClash', A.ter && B.ter && A.ter !== B.ter ? 1 : 0, A.ter);
    const pri = B.att.find(m => m.pri > 0); put('prio', A.ter === 'Psychic' && pri ? 1 : 0, pri && pri.id);
    const zzz = B.mv.find(m => ['spore', 'sleeppowder', 'hypnosis', 'yawn'].includes(m)); put('sleep', (A.ter === 'Fairy' || A.ter === 'Electric') && zzz ? 1 : 0, zzz);
    let hit = null; B.att.forEach(m => { const v = m.all ? a.def[m.t] > 1 ? 1 : a.def[m.t] === 1 ? 0.4 : 0 : 0; if (v > (hit ? hit[0] : 0)) hit = [v, m.id]; }); if (hit) out.hit = hit;
    const rod = B.att.find(m => !m.spread && ((m.t === 'Electric' && A.abs.includes('lightningrod')) || (m.t === 'Water' && A.abs.includes('stormdrain')))); put('rod', rod ? 1 : 0, rod && rod.id);
    const W = Object.keys(b.def).filter(t => b.def[t] > 1), R = W.filter(t => a.def[t] > 1); put('weak', W.length ? R.length / W.length : 0, R);
    return out;
  }
  // synergy of a set with its team-mates: s (mean over them) and the links behind it, { k, w: weight, from, to (ids), d: detail }, the strongest first
  function bond(c, mates, ctx) {
    const links = [];
    mates.forEach(m => {
      [[c, m], [m, c]].forEach(q => { const h = helps(q[0], q[1], ctx); Object.keys(h).forEach(k => links.push({ k, w: LINK[k] * h[k][0], from: q[0].id, to: q[1].id, d: h[k][1] })); });
      const x = harms(c, m), y = harms(m, c); Object.keys(Object.assign({}, x, y)).forEach(k => { const one = !y[k] || (x[k] && x[k][0] >= y[k][0]), h = one ? x[k] : y[k]; links.push({ k, w: LINK[k] * h[0], from: one ? c.id : m.id, to: one ? m.id : c.id, d: h[1] }); });
    });
    return { s: mates.length ? links.reduce((t, l) => t + l.w, 0) / mates.length : 0, links: links.sort((p, q) => Math.abs(q.w) - Math.abs(p.w)) };
  }
  // hits to KO and who wins one against one, as hitsFor and duelWin in index.html
  function hitsFor(m, v) { let s = 0, n = 0; const drop = /^(Draco Meteor|Overheat|Leaf Storm|Psycho Boost|Fleur Cannon)$/.test(m); while (s < 100 && n < 20) { s += v / (drop ? n + 1 : 1); n++; } return n; }
  function duelWin(d) { const a = hitsFor(d[1], d[2]), b = hitsFor(d[3], d[4]); return a < b || (a === b && !!d[5]); }
  // L: traits of the members, with id and win ([bool] per threat, when known)
  function build(L) {
    const roles = {}, give = new Set([].concat(...L.map(m => m.gives))), psy = L.some(m => m.psy);
    L.forEach(m => m.roles.forEach(r => { (roles[r] = roles[r] || []).push(m.id); }));
    // a speed ability counts only next to whoever brings its weather
    L.forEach(m => { if (m.wxSpeed.some(w => give.has(w)) && !(roles.speed || []).includes(m.id)) (roles.speed = roles.speed || []).push(m.id); });
    // a repeated type that the plan justifies is no fault: sun, rain, Psychic Terrain
    const excused = (t, m) => (t === 'Water' && give.has('sunnyday')) || (t === 'Fire' && give.has('raindance')) || (psy && m.types.includes('Psychic') && ['Dark', 'Ghost', 'Bug'].includes(t));
    const weak = L.length ? Object.keys(L[0].def).map(t => ({ t, by: L.filter(m => m.def[t] >= 2 && !excused(t, m)).map(m => m.id), res: L.filter(m => m.def[t] < 1).length }))
      .filter(w => w.by.length >= CFG.build.weak && w.res <= CFG.build.res).sort((a, b) => b.by.length - a.by.length || a.res - b.res || (a.t < b.t ? -1 : 1)) : [];
    return { roles, missing: NEED.filter(r => !roles[r]), weak, ans: L.length && L.every(m => m.win) ? L[0].win.map((_, k) => L.filter(m => m.win[k]).map(m => m.id)) : null };
  }
  // the very used species of the meta (usage: [{ id: base id, u: % }], from the most used), each with its most played set in the pool
  function threatsOf(usage, pool) {
    return usage.filter(q => q.u >= CFG.build.used).map(q => { const s = pool.filter(m => m.base === q.id).sort((a, b) => b.n - a.n)[0]; return s && { id: s.id, u: Math.round(q.u), text: s.text }; }).filter(Boolean);
  }
  // before -> after a change. drops: used species left with one answer or none, fewer than before; holes: the very used ones among them, a warning
  // that never takes points away
  function balance(a, b, threats) {
    const has = (x, t) => x.weak.some(w => w.t === t), meta = !a.ans || !b.ans ? [] : threats.map((t, k) => ({ id: t.id, u: t.u, was: a.ans[k].length, now: b.ans[k].length, by: b.ans[k] })), drops = meta.filter(m => m.now <= 1 && m.now < m.was);
    return { plus: Object.keys(b.roles).filter(r => !a.roles[r]), minus: Object.keys(a.roles).filter(r => !b.roles[r]), missing: b.missing, weakOut: a.weak.filter(w => !has(b, w.t)).map(w => w.t), weakIn: b.weak.filter(w => !has(a, w.t)).map(w => w.t), weak: b.weak,
      drops, holes: drops.filter(m => m.u >= CFG.build.very), better: meta.filter(m => m.was <= 1 && m.now > m.was), open: meta.filter(m => m.now <= 1 && m.now >= m.was) };
  }
  // what the balance is worth when choosing what to try in the games (small: the games decide). The meta is left out on purpose
  const need = L => L.filter(r => NEED.includes(r)).length;
  const worthOf = q => CFG.build.role * (need(q.plus) - need(q.minus)) + CFG.build.type * (q.weakOut.length - q.weakIn.length);
  const probKey = p => p.t + '|' + (p.t === 'cond' ? p.cond : p.foe || '');
  // problems of `before` that the newcomer solves by itself (it beats that foe, or takes the condition away), and new ones, per opponent.
  // A problem that disappears only because the opponent's best plan is now another one is not a merit (weak is left out: a score, not a fact)
  function compare(before, after) {
    const fixes = [], adds = [];
    before.forEach((r, o) => {
      const a = after[o].probs.filter(p => p.t !== 'weak'), b = r.probs.filter(p => p.t !== 'weak'), sev = (L, p) => { const x = L.find(q => probKey(q) === probKey(p)); return x ? x.sev : 0; };
      const A = after[o], ans = (r, f) => (r.ans && r.ans[f]) || [], stop = (r, p) => (r.stop && r.stop[p.cond + '|' + p.foe]) || [], neu = [].concat(A.neu || []), me = p => ans(A, p.foe).find(x => neu.includes(x[0]));
      b.forEach(p => { if (sev(a, p) < p.sev && (p.t === 'cond' ? stop(A, p).some(s => neu.includes(s)) : me(p))) fixes.push(Object.assign({ o }, p, { how: p.t === 'cond' ? '' : me(p)[1] })); });
      // lost: fewer of mine beat it by themselves, or the two that took it away together are no longer both there
      const lost = p => ans(A, p.foe).length < ans(r, p.foe).length || (p.t === 'closer' && !p.two && !p.by.length && b.some(q => q.t === 'closer' && q.foe === p.foe && q.two));
      a.forEach(p => { if (sev(b, p) < p.sev && (p.t === 'cond' ? stop(r, p).length > 0 : lost(p))) adds.push(Object.assign({ o }, p)); });
    });
    return { fixes, adds };
  }
  // the ones that go on to the games: the best of each kind of change in turn (no kind is trusted alone), with room for different
  // species and different Pokemon leaving; new Mega Stones take at most CFG.megas places
  function pickCands(list, outs, total) {
    const max = total || CFG.cands, perOut = Math.max(CFG.perOut, Math.ceil(max / Math.max(1, outs))), out = [], sp = {}, by = {};
    const fits = c => !out.includes(c) && (sp[c.set.base] || 0) < CFG.perSpecies && (c.out == null || (by[c.out] || 0) < perOut) && !out.some(x => x.out === c.out && x.set === c.set);
    let megas = 0;
    const add = c => { out.push(c); if (c.set.mega) megas++; sp[c.set.base] = (sp[c.set.base] || 0) + 1; by[c.out] = (by[c.out] || 0) + 1; };
    const L = list.slice().sort((a, b) => b.score - a.score || a.id - b.id), roads = L.filter(q => q.road).sort((a, b) => b.gain - a.gain || a.id - b.id);
    for (let more = true; more && out.length < max;) {
      more = false;
      for (const w of ['beat', 'cond', 'road', 'role', 'cover', 'guard', 'mate', 'solid']) { if (out.length >= max) break; const c = (w === 'road' ? roads : L.filter(q => q.kind === w)).find(q => fits(q) && !(q.set.mega && megas >= CFG.megas)); if (c) { add(c); more = true; } }
    }
    return out.sort((a, b) => b.score - a.score || a.id - b.id);
  }
  // the pairs that go on: in turn the best score and the best new game plan, a species in three of them at most
  function pickPairs(list, max) {
    const road = p => p.gain + 0.5 * Math.min(2, p.core.lift); // a proven core before two that are seldom together
    const by = [list.slice().sort((a, b) => b.score - a.score || a.id - b.id), list.filter(q => q.road).sort((a, b) => road(b) - road(a) || a.id - b.id)], out = [], sp = {};
    const fits = c => !out.some(x => x.set === c.set && x.more.set === c.more.set) && [c.set, c.more.set].every(s => (sp[s.base] || 0) < 3);
    for (let more = true; more && out.length < max;) { more = false; for (const L of by) { const c = out.length < max && L.find(fits); if (c) { out.push(c); [c.set, c.more.set].forEach(s => { sp[s.base] = (sp[s.base] || 0) + 1; }); more = true; } } }
    return out.sort((a, b) => b.score - a.score || a.id - b.id);
  }
  // Who goes on after a round. The mean over the opponents alone would throw away whoever solves one match-up and is neutral in the others:
  // in turn the best mean, the best 'reach' (gains count whole, losses half) and the best of the type (one change or a pair) still missing.
  // L: [{ p, wr, reach }]; last: different species
  function goOn(L, keep, last) {
    const wr = (a, b) => b.wr - a.wr || a.p.id - b.p.id, A = L.slice().sort(wr), R = L.slice().sort((a, b) => b.reach - a.reach || wr(a, b)), out = [];
    const names = c => [c.p.set.base].concat(c.p.more ? c.p.more.set.base : []);
    const fits = c => !out.includes(c) && !(last && out.some(o => !!o.p.more === !!c.p.more && names(o).some(b => names(c).includes(b))));
    const lanes = [() => A.find(fits), () => R.find(fits), () => { const p = out.filter(c => c.p.more).length, want = p * 2 < out.length; return A.find(c => !!c.p.more === want && fits(c)) || A.find(fits); }];
    for (let i = 0; out.length < keep; i++) { const c = lanes[i % 3](); if (!c) break; out.push(c); }
    return out;
  }

  const tellLinks = (links, threats) => {
    const seen = new Set(), L = links.filter(l => { const k = [l.k, l.from, l.to].join('|'); return !seen.has(k) && seen.add(k); }).map(l => ({ k: l.k, w: +l.w.toFixed(2), from: l.from, to: l.to, d: l.k === 'checks' ? l.d.slice(0, 3).map(i => threats[i].id) : l.d }));
    return L.filter(l => l.w > 0).sort((a, b) => b.w - a.w).concat(L.filter(l => l.w < 0 && l.k !== 'weak').sort((a, b) => a.w - b.w));
  };
  const sixes = L => { const out = []; for (let i = 0; i < L.length; i += 6) out.push(L.slice(i, i + 6).map(t => t.text).join('\n\n')); return out; };
  // synergy of the team as it is, and for each place (a free one, or that of a member) the sets that would work best with the others.
  // Only sets of species seen in some top teams (CFG.mates.seen); order: place of the synergy among all the choices, plus what the team was missing (worthOf)
  async function teamwork(x, env, memo) {
    const all = x.team.concat(x.pool), fresh = [...new Map(all.concat(x.threats).filter(m => !memo.has(m.text)).map(m => [m.text, m])).values()], parts = [], foes = sixes(x.threats);
    for (let i = 0; i < fresh.length; i += 40) parts.push(fresh.slice(i, i + 40));
    const T = [].concat(...await env.run(parts.map(q => ({ op: 'traits', sets: q.map(m => m.text) })))), W = await env.run(fresh.map(m => ({ op: 'duels', set: m.text, opps: foes })));
    fresh.forEach((m, i) => memo.set(m.text, Object.assign(T[i], { win: [].concat(...W[i]).map(duelWin) })));
    const tr = m => Object.assign({ id: m.id }, memo.get(m.text)), TM = x.team.map(tr), seen = {}; x.pool.forEach(m => { seen[m.base] = (seen[m.base] || 0) + m.n; });
    const pool = x.pool.filter(m => seen[m.base] >= CFG.mates.seen).map(m => Object.assign({}, m, { num: memo.get(m.text).num })), TR = pool.map(tr), mates = x.team.map((m, i) => Object.assign({}, m, { num: TM[i].num }));
    const mid = k => { const v = TR.map(t => t.f[k]).sort((a, b) => a - b); return v[v.length >> 1] || 0; }, ctx = { u: x.threats.map(t => t.u), spe: x.threats.map(t => memo.get(t.text).f.spe), pow: mid('pow'), bulk: mid('bulk') };
    const now = build(TM), out = { build: now, self: [], slots: [] };
    const places = x.team.map((_, i) => i).concat(x.team.length < 6 ? [null] : []);
    places.forEach(i => {
      const M = TM.filter((_, j) => j !== i), rest = mates.filter((_, j) => j !== i), was = build(M);
      const L = pool.map((m, k) => ({ m, k })).filter(q => legal(rest, null, q.m)).map(q => Object.assign(q, bond(TR[q.k], M, ctx))), S = L.map(q => q.s).sort((a, b) => a - b);
      const rank = s => { let n = 0; while (n < S.length && S[n] < s) n++; return S.length ? n / S.length : 0; };
      let mine = null;
      if (i !== null) { const b = bond(TM[i], M, ctx); mine = rank(b.s); out.self.push({ id: x.team[i].id, p: +mine.toFixed(2), links: tellLinks(b.links, x.threats) }); }
      const had = new Set(), list = L.map(q => { q.p = rank(q.s); q.bal = balance(was, build(M.concat(TR[q.k])), x.threats); q.v = q.p + worthOf(q.bal); return q; }).sort((a, b) => b.v - a.v || b.s - a.s || a.k - b.k)
        .filter(q => (i === null || q.m.base !== x.team[i].base) && !had.has(q.m.base) && had.add(q.m.base)).slice(0, CFG.mates.show);
      out.slots.push({ at: i, list: list.map(q => ({ set: q.m, p: +q.p.toFixed(2), links: tellLinks(q.links, x.threats), plus: q.bal.plus.filter(r => was.missing.includes(r)), weakOut: q.bal.weakOut })) });
    });
    return out;
  }
  // play: versions [text] x opponents, `total` games per version split among the opponents, in small jobs -> [[outcomes per opponent] per version]
  const player = (x, env, res) => async function playAll(texts, total, seed, ai, diag) {
    const K = x.opps.length, n = perOpp(total, K), size = CFG.chunk[ai], jobs = [], at = [];
    for (let from = 0; from < n; from += size) x.opps.forEach((o, k) => texts.forEach((t, v) => { jobs.push({ op: 'play', mine: t, opp: o.text, n: Math.min(size, n - from), seed: seed + from, ai, oppPick: o.pick || undefined, diag: !!diag, keep: !!(diag && ai === 'smart' && env.flows && v), from }); at.push([v, k]); }));
    let done = 0;
    const R = await env.run(jobs, j => { done += j.n; env.games && env.games(done); });
    const out = texts.map(() => x.opps.map(() => [])), raw = texts.map(() => []), opp = texts.map(() => []);
    R.forEach((r, i) => { const [v, k] = at[i]; out[v][k].push(...r.out); raw[v].push(r); opp[v].push(k); res.fallbacks += r.fallbacks; res.crashed += r.out.filter(q => q === null).length; });
    res.played[ai] += n * K * texts.length;
    return { out, raw, opp };
  };

  // The same six Pokemon with one set changed ("Ritocca i set"): which changes to try comes from the damage engine (tools/damage/tweaks.js), here they only play.
  // x: { team:[text], opps:[{ name, text, pick }], list:[{ i (place in the team), text, gain (value of the thresholds) }], games, seed }; env as in search.
  // -> { base:{ wr, n, by }, sel:[{ n, wr }] by item of list, tried:[{ k (item of list), ...verdict }], games, crashed, fallbacks, played }
  // The games of the selection are too few to tell small changes apart: what the calculation says counts too (tw.calc points for each unit of gain, up to two)
  async function tweak(x, env) {
    const T = CFG.tw, K = x.opps.length, games = CFG.verify.includes(x.games) ? x.games : CFG.verify[0], seedOf = k => CFG.seeds[k] + (x.seed || 0), res = { mode: 'set', games, crashed: 0, fallbacks: 0, played: { fast: 0, smart: 0 }, sel: [], tried: [] };
    if (!x.opps.length || K > CFG.maxOpp) throw new Error(x.opps.length ? 'Al massimo ' + CFG.maxOpp + ' team per volta.' : 'Scegli almeno un matchup.');
    if (!x.list.length) return res;
    const playAll = player(x, env, res), phase = (k, name, total) => env.phase && env.phase(k, name, total), base = x.team.join('\n\n'), textOf = q => swapAll(x.team, [[q.i, q.text]]);
    let left = x.list.map((q, k) => ({ q, k, out: x.opps.map(() => []) })).sort((a, b) => b.q.gain - a.q.gain).slice(0, T.cands), seed = seedOf('select'); const zero = x.opps.map(() => []);
    for (const rd of T.rounds) {
      if (left.length <= rd.keep) continue; // nobody to leave out
      phase(2, 'Provo i ritocchi', perOpp(rd.games, K) * K * (left.length + 1));
      const r = await playAll([base].concat(left.map(c => textOf(c.q))), rd.games, seed, 'fast'); seed += perOpp(rd.games, K);
      zero.forEach((o, k) => o.push(...r.out[0][k]));
      left.forEach((c, v) => { c.out.forEach((o, k) => o.push(...r.out[v + 1][k])); const n = okOf([].concat(...c.out)).length; res.sel[c.k] = { n, wr: rate(c.out), base: rate(zero) }; c.s = (rate(c.out) - rate(zero)) * n / (n + T.shrink) + T.calc * Math.min(2, c.q.gain); });
      // the last ones: of different Pokemon, as long as there are enough of them
      const L = left.slice().sort((a, b) => b.s - a.s || a.k - b.k), last = rd === T.rounds[T.rounds.length - 1], one = L.filter((c, a) => !last || L.findIndex(q => q.q.i === c.q.i) === a);
      left = one.concat(L.filter(c => !one.includes(c))).slice(0, rd.keep);
    }
    phase(3, 'Verifico ' + (left.length > 1 ? left.length + ' ritocchi' : 'il ritocco') + ' e il tuo team: ' + perOpp(games, K) + ' partite ciascuno' + (K > 1 ? ' contro ognuno dei ' + K + ' avversari' : ''), perOpp(games, K) * K * (left.length + 1));
    const V = await playAll([base].concat(left.map(c => textOf(c.q))), games, seedOf('verify'), 'smart');
    res.base = { wr: rate(V.out[0]), n: okOf([].concat(...V.out[0])).length, by: V.out[0].map(o => 100 * mean(okOf(o))) };
    res.tried = left.map((c, v) => Object.assign({ k: c.k }, verdict(V.out[0], V.out[v + 1], CFG.z)));
    return res;
  }

  async function search(x, env) {
    const bad = check(x); if (bad) throw new Error(bad);
    const seedOf = k => CFG.seeds[k] + (x.seed || 0); // x.seed: new at every search; within one, every version plays the same games
    const K = x.opps.length, team = x.team.map(m => m.text), games = CFG.verify.includes(x.games) ? x.games : CFG.verify[0];
    const fill = team.length < 6, res = { mode: fill ? 'fill' : 'swap', games, crashed: 0, fallbacks: 0, played: { fast: 0, smart: 0 } };
    const playAll = player(x, env, res);
    const phase = (k, name, total) => env.phase && env.phase(k, name, total || 0);
    // 1) plans and 2) a quick look at where the games are lost
    phase(1, 'Leggo i piani');
    const read = await env.run(x.opps.map(o => ({ op: 'read', mine: team.join('\n\n'), opp: o.text })));
    phase(2, 'Cerco dove perdi', perOpp(CFG.diag, K) * K);
    const diag = await playAll([team.join('\n\n')], CFG.diag, seedOf('diag'), 'fast', true), fall = sumFall(diag.raw[0]).top;
    res.reads = read; res.diag = { rate: rate(diag.out[0]), by: diag.out[0].map(o => 100 * mean(okOf(o))), fall };
    // 3) candidates
    phase(3, 'Scelgo i cambi da provare');
    const open = x.team.map((_, i) => i).filter(i => !x.locked.includes(i));
    let outs = [null];
    const four = team.length === 4; // two free places: only pairs are tried, so that every version has six Pokemon
    if (!fill) {
      // who can leave: the games tell, playing the team without each one (the plans chose almost the opposite; README, "Chi esce")
      phase(3, 'Cerco chi si può cambiare', perOpp(CFG.without, K) * K * open.length);
      const less = await playAll(open.map(i => team.filter((_, k) => k !== i).join('\n\n')), CFG.without, seedOf('diag'), 'fast');
      phase(3, 'Scelgo i cambi da provare');
      res.without = open.map((i, a) => ({ id: x.team[i].id, wr: rate(less.out[a]) }));
      outs = open.map((i, a) => ({ i, wr: res.without[a].wr })).sort((a, b) => b.wr - a.wr || a.i - b.i).slice(0, CFG.outs).map(q => q.i);
    }
    const pool = x.pool.filter(s => outs.some(i => legal(x.team, i, s)));
    const slices = []; for (let i = 0; i < pool.length; i += 40) slices.push(pool.slice(i, i + 40));
    const all = [].concat(...await env.run([x.team].concat(slices).map(s => ({ op: 'match', sets: s.map(m => m.text), opps: x.opps.map(o => o.text) }))));
    const MT = all.slice(0, x.team.length), M = all.slice(x.team.length), mates = x.team.map((m, i) => Object.assign({}, m, { num: MT[i].num }));
    pool.forEach((m, i) => { pool[i] = Object.assign({}, m, { num: M[i].num }); });
    // how the team is built: roles and shared weaknesses choose part of the candidates, the answers to the meta are only told
    const TT = [].concat(...await env.run([x.team].concat(slices).map(s => ({ op: 'traits', sets: s.map(m => m.text) })))).map((t, i) => Object.assign({ id: (i < x.team.length ? x.team[i] : pool[i - x.team.length]).id }, t));
    const TM = TT.slice(0, x.team.length), TR = TT.slice(x.team.length), threats = x.threats || [], now0 = build(TM);
    const after = (gone, ks) => TM.filter((_, i) => !gone.includes(i)).concat(ks.map(k => TR[k]));
    const pace = threats.length ? (await env.run([{ op: 'traits', sets: threats.map(t => t.text) }]))[0].map(t => t.f ? t.f.spe : 0) : [], mid = k => { const v = TR.map(t => t.f ? t.f[k] : 0).sort((a, b) => a - b); return v[v.length >> 1] || 0; };
    const ctx = { u: threats.map(t => t.u), spe: pace, pow: mid('pow'), bulk: mid('bulk') };
    const facing = async L => {
      if (!threats.length || !L.length) return;
      const six = []; for (let i = 0; i < threats.length; i += 6) six.push(threats.slice(i, i + 6).map(t => t.text).join('\n\n'));
      (await env.run(L.map(q => ({ op: 'duels', set: q.text, opps: six })))).forEach((r, i) => { L[i].t.win = [].concat(...r).map(duelWin); });
    };
    await facing(x.team.map((m, i) => ({ text: m.text, t: TM[i] })).concat(pool.map((m, k) => ({ text: m.text, t: TR[k] }))));
    // synergy with the team-mates that stay: its place among all the legal choices for that slot (1 = the best), so that every slot has the same scale
    const scale = {}, rankIn = (gone, s) => {
      const key = gone.join(); if (!scale[key]) { const M = TM.filter((_, i) => !gone.includes(i)), rest = mates.filter((_, i) => !gone.includes(i)); scale[key] = TR.filter((_, k) => legal(rest, null, pool[k])).map(t => bond(t, M, ctx).s).sort((a, b) => a - b); }
      const L = scale[key]; let n = 0; while (n < L.length && L[n] < s) n++; return L.length ? n / L.length : 0;
    };
    const synOf = (gone, ks) => {
      const M = TM.filter((_, i) => !gone.includes(i)), B = ks.map(k => bond(TR[k], M.concat(ks.filter(q => q !== k).map(q => TR[q])), ctx));
      return { p: mean(B.map(b => rankIn(gone.filter(i => i !== null), b.s))), links: [].concat(...B.map(b => b.links)) };
    };
    // what the change is worth in the direct duels: the newcomer against the one that leaves, each only where it would be brought
    const free = L => MT.filter((_, j) => !L.includes(j));
    const gain = (k, i) => { const bar = bars(MT.filter((_, j) => j !== i), K); return worth(M[k], bar) - (i === null ? 0 : worth(MT[i], bar)); };
    const base0 = fill ? obvious({ team: mates, pool, metaTeams: x.metaTeams }) : null, base1 = four && base0 ? obvious({ team: mates.concat(base0), pool, metaTeams: x.metaTeams }) : null;
    // a Pokemon that brings or lives on a weather, next to a team-mate that brings another one
    const clash = (k, out) => { const W = [].concat(...MT.filter((_, i) => i !== out).map(t => t.sets)); return W.length && M[k].wants.length && !M[k].wants.some(w => W.includes(w)); };
    const foesOf = read.map(r => r.foes);
    const list = shortList(pool, M, foesOf, read.map(r => r.probs), fall, pool.map((_, k) => mean(outs.map(i => rankIn(i === null ? [] : [i], bond(TR[k], TM.filter((_, j) => j !== i), ctx).s)))), bars(MT, K), now0, TR);
    const pairs = [], stay = L => mates.filter((_, i) => !L.includes(i));
    const single = () => list.forEach(c => outs.forEach(i => { if (legal(mates, i, pool[c.k]) && !(base0 && base0.base === pool[c.k].base)) pairs.push({ id: pairs.length, out: i, set: pool[c.k], kind: c.kind, mu: gain(c.k, i) - (clash(c.k, i) ? 1 : 0), core: coreWith(x, pool[c.k].base, stay([i]).map(m => m.base)), give: M[c.k].gives }); }));
    if (!four) single();
    // two free or unlocked places: also cores of two Pokemon found in the top teams, which can bring a game plan the team does not have
    const two = fill ? (four ? [[null, null]] : []) : outs.flatMap((i, a) => outs.slice(a + 1).map(j => [i, j]));
    if (two.length) {
      const bar = bars(free(two[0]), K), sp = {}, C = cores(x, pool).map(c => Object.assign(c, { s: Math.min(2.5, c.lift) / 2.5 + worth(M[c.a], bar) + worth(M[c.b], bar) })).sort((p, q) => q.s - p.s || q.n - p.n || p.a - q.a)
        .filter(c => { const b = [pool[c.a].base, pool[c.b].base]; if (b.some(q => (sp[q] || 0) >= 3)) return false; b.forEach(q => { sp[q] = (sp[q] || 0) + 1; }); return true; });
      const fit = (c, I) => { const T = stay(I); return legal(T, null, pool[c.a]) && legal(T.concat(pool[c.a]), null, pool[c.b]); };
      C.filter(c => two.some(I => fit(c, I))).slice(0, Math.max(14, Math.floor(CFG.cores / two.length))).forEach(c => two.forEach(I => {
        if (!fit(c, I)) return;
        const L = [c.a, c.b], b = bars(free(I), K), W = [].concat(...free(I).map(t => t.sets), M[c.a].sets, M[c.b].sets);
        const bad = L.filter(k => M[k].wants.length && W.some(w => !M[k].wants.includes(w))).length;
        pairs.push({ id: pairs.length, out: I[0], set: pool[c.a], more: { out: I[1], set: pool[c.b] }, kind: 'pair', mu: worth(M[c.a], b) + worth(M[c.b], b) - I.reduce((t, i) => t + (i === null ? 0 : worth(MT[i], b)), 0) - bad, core: { with: pool[c.b].base, n: c.n, lift: +c.lift.toFixed(2), own: true }, give: M[c.a].gives.concat(M[c.b].gives) });
      }));
      if (four && !pairs.length) single();
    }
    const chOf = p => [[p.out, p.set.text]].concat(p.more ? [[p.more.out, p.more.set.text]] : []), had = new Set([].concat(...MT.map(t => t.gives)));
    const cut = [], where = []; for (let i = 0; i < pairs.length; i += 6) x.opps.forEach((o, k) => { cut.push({ op: 'swap', team, pairs: pairs.slice(i, i + 6).map(p => ({ ch: chOf(p) })), opp: o.text }); where.push([i, k]); });
    (await env.run(cut)).forEach((R, a) => R.forEach((r, b) => { const p = pairs[where[a][0] + b]; (p.after = p.after || [])[where[a][1]] = r; }));
    const tot = L => L.reduce((t, p) => t + p.sev, 0);
    // gain: how much better than my plan of today the plan resting on the newcomer is, where it is better (another road, not a sum).
    // road: speed control or weather that this plan uses and nobody of mine could give
    pairs.forEach(p => {
      Object.assign(p, compare(read, p.after));
      p.worse = p.after.filter((r, o) => (r.he ? r.he.s : 0) - (read[o].he ? read[o].he.s : 0) > CFG.worse).length;
      p.gain = mean(p.after.map((r, o) => r.alt ? Math.max(0, r.alt.s - (read[o].me ? read[o].me.s : 0)) : 0));
      const R = p.after.map(r => r.alt ? [r.alt.speed, r.alt.weather].filter(c => c && !had.has(c) && p.give.includes(c)) : []), uses = R.filter(c => c.length).length;
      p.road = uses ? [...new Set([].concat(...R))] : null;
      // a second way to win is worth more when it uses the support already in the team: who sets its condition is one of mine
      const S = p.after.flatMap(r => r.alt && r.neu.includes(r.alt.p) ? [[r.alt.speed, r.alt.setter], [r.alt.weather, r.alt.wx]].filter(q => q[0] && q[1] && !r.neu.includes(q[1])) : []);
      p.shares = p.gain > 0 && S.length ? S.filter((q, i) => S.findIndex(z => z[0] === q[0] && z[1] === q[1]) === i) : null;
      p.bal = balance(now0, build(after([p.out].concat(p.more ? p.more.out : []), [p.set].concat(p.more ? p.more.set : []).map(s => pool.indexOf(s)))), []);
      p.syn = synOf([p.out].concat(p.more ? p.more.out : []), [p.set].concat(p.more ? p.more.set : []).map(s => pool.indexOf(s)));
      p.score = (tot(p.fixes) - tot(p.adds)) / K + 0.5 * p.mu + (p.shares ? 0.5 : 0.3) * Math.min(1, p.gain) + worthOf(p.bal) + CFG.syn.w * p.syn.p;
    });
    // a second Mega Stone only if the plan would really evolve it against enough of the opponents
    const used = p => !p.set.mega || !x.team.some((m, i) => m.mega && i !== p.out) || p.after.filter(r => r.me && r.neu.includes(r.me.mega)).length >= CFG.megaUse * K;
    // out only when their plan gets better against more than half of the opponents: one bad match-up is not a reason
    // and only who works with the team: below the middle of the legal choices nobody is tried (unless nobody is above it)
    const sane = pairs.filter(p => (p.more || used(p)) && (fill || p.worse * 2 <= K)), bound = sane.filter(p => p.syn.p >= CFG.syn.low), good = bound.length ? bound : sane, ones = L => L.filter(p => !p.more), twos = pickPairs(good.filter(p => p.more), four ? CFG.cands : CFG.pairs);
    const solo = ones(good).length ? ones(good) : ones(pairs), cands = (solo.length ? pickCands(solo, outs.length, twos.length ? CFG.ones : CFG.cands) : []).concat(twos);
    const nameOut = i => i == null ? null : x.team[i].id;
    // the links to show: each once (of a pair the inner ones come twice), foes as species
    const told = y => ({ p: +y.p.toFixed(2), links: tellLinks(y.links, threats) });
    const tell = p => ({ out: nameOut(p.out), set: p.set, at: p.out == null ? team.length : p.out, more: p.more && { out: nameOut(p.more.out), set: p.more.set, at: p.more.out == null ? team.length + 1 : p.more.out }, way: p.kind, syn: told(p.syn), core: p.core, road: p.road, shares: p.shares, alts: p.after.map(r => r.alt), seen: together(x, p.set.base, x.team.filter((_, i) => i !== p.out).map(m => m.base)), fixes: p.fixes, adds: p.adds, plans: p.after.map(r => ({ me: r.me, he: r.he })), score: +p.score.toFixed(3) });
    res.cands = cands.map(tell);
    // the first ones shown, of different species, with their card: duels, the fours, the plan
    // among the first few species, those the AI would bring in at least one match-up
    const kinds = new Set(), few = res.cands.filter(c => !c.more && !kinds.has(c.set.base) && kinds.add(c.set.base)).slice(0, 2 * CFG.first).concat(res.cands.filter(c => c.more).slice(0, 4));
    const neuOf = t => t.more ? [t.at, t.more.at] : t.at, textOf = t => swapAll(team, [[t.out == null ? null : t.at, t.set.text]].concat(t.more ? [[t.more.out == null ? null : t.more.at, t.more.set.text]] : []));
    const cards = async (L, tops) => {
      const jobs = [], put = [];
      const parts = L.flatMap(t => t.more ? [t, t.more] : [t]), old = [...new Set(parts.map(t => t.out).filter(Boolean))];
      parts.forEach(t => { jobs.push({ op: 'duels', set: t.set.text, opps: x.opps.map(o => o.text) }); put.push(r => { t.duels = r; }); }); L.forEach(t => { t.role = []; });
      old.forEach(id => { jobs.push({ op: 'duels', set: x.team.find(m => m.id === id).text, opps: x.opps.map(o => o.text) }); put.push(r => { parts.forEach(t => { if (t.out === id) t.old = r; }); }); });
      L.forEach((t, v) => x.opps.forEach((o, k) => { jobs.push({ op: 'role', mine: textOf(t), opp: o.text, oppPick: o.pick || undefined, neu: neuOf(t), tops: tops && tops[v][k], n: CFG.looks, seed: seedOf('looks') }); put.push(r => { t.role[k] = r; }); }));
      (await env.run(jobs)).forEach((r, i) => put[i](r));
      // the balance of each change, with the answers to the meta
      const where = q => pool.findIndex(m => m.text === q.set.text), fresh = [...new Set(parts.map(where))].filter(k => k >= 0 && !TR[k].win);
      await facing(fresh.map(k => ({ text: pool[k].text, t: TR[k] })));
      res.build = build(TM);
      L.forEach(t => { const P = t.more ? [t, t.more] : [t], ks = P.map(where); if (!ks.includes(-1)) t.bal = balance(res.build, build(after(P.map(q => q.out == null ? -1 : q.at), ks)), threats); });
    };
    if (env.estimate) { await cards(few); const on = few.filter(t => t.role.some(r => r && r.got >= CFG.bench * r.n)); const F = on.length ? on : few; res.first = F.filter(t => !t.more).slice(0, CFG.first).concat(F.filter(t => t.more).slice(0, CFG.first)); env.estimate(Object.assign({}, res)); }
    if (x.estimateOnly || !cands.length) { res.tips = []; return res; }
    // 4) selection with Fast-Sim, always on new games
    let left = cands.map(p => ({ p, text: swapAll(team, chOf(p)), out: x.opps.map(() => []) })), seed = seedOf('select');
    for (const rd of CFG.rounds) {
      if (left.length <= rd.keep && rd !== CFG.rounds[CFG.rounds.length - 1]) continue;
      phase(4, 'Seleziono i cambi', perOpp(rd.games, K) * K * left.length);
      const r = await playAll(left.map(c => c.text), rd.games, seed, 'fast'); seed += perOpp(rd.games, K);
      left.forEach((c, v) => c.out.forEach((o, k) => o.push(...r.out[v][k])));
      left = left.filter(c => { const a = [].concat(...c.out); return a.filter(q => q === null).length <= CFG.maxCrash * a.length; });
      left.forEach(c => { const g = c.out.map((o, k) => 100 * mean(okOf(o)) - res.diag.by[k]); c.wr = rate(c.out); c.reach = mean(g.map(d => d > 0 ? d : d / 2)); });
      // how each one did here: the first ones shown stay on the page also when they do not go on
      left.forEach(c => { c.p.sel = { n: okOf([].concat(...c.out)).length, wr: rate(c.out) }; });
      left = goOn(left, rd.keep, rd.keep <= 4); // the last ones are of different species, else the finalists would be fewer
    }
    cands.forEach((p, i) => { if (p.sel) res.cands[i].sel = p.sel; });
    // a team to fill has no fair term of comparison without the obvious choice: estimates only
    if (fill && !base0) { res.tips = []; res.tried = []; return res; }
    // 5) check with Deep-Sim on seeds never used: only these numbers are shown
    const now = base0 ? swapAll(team, [[null, base0.text]].concat(base1 ? [[null, base1.text]] : [])) : team.join('\n\n');
    phase(5, 'Provo ' + (left.length > 1 ? left.length + ' cambi' : 'il cambio') + (fill ? ' e il confronto' : ' e il tuo team') + ': ' + perOpp(games, K) + ' partite ciascuno' + (K > 1 ? ' contro ognuno dei ' + K + ' avversari' : ''), perOpp(games, K) * K * (left.length + 1));
    const V = await playAll([now].concat(left.map(c => c.text)), games, seedOf('verify'), 'smart', true);
    res.base = { wr: rate(V.out[0]), n: [].concat(...V.out[0]).filter(q => q !== null).length, by: V.out[0].map(o => 100 * mean(okOf(o))) };
    res.fall = sumFall(V.raw[0]).top;
    res.tried = left.map((c, i) => Object.assign(tell(c.p), verdict(V.out[0], V.out[i + 1], CFG.z)));
    // the fours brought in those very games, by version and opponent
    const fours = V.raw.map((L, v) => x.opps.map((_, k) => { const T = [{}, {}]; L.forEach((r, i) => { if (V.opp[v][i] === k) r.tops.forEach((S, s) => Object.keys(S).forEach(q => { const p = S[q], t = T[s][q] || (T[s][q] = Object.assign({}, p, { g: 0, w: 0, fin: {}, mega: {} })); t.g += p.g; t.w += p.w; ['fin', 'mega'].forEach(f => Object.keys(p[f]).forEach(m => { t[f][m] = (t[f][m] || 0) + p[f][m]; })); })); }); return T; }));
    await cards(res.tried, fours.slice(1));
    // and the usual four of the team as it was, to say who is enough where the newcomer stays out
    res.base.four = fours[0].map(T => { const p = Object.keys(T[0]).map(k => T[0][k]).sort((a, b) => b.g - a.g)[0]; return p ? { lead: p.lead, back: p.back } : null; });
    const rank = { ok: 0, maybe: 1, part: 2 };
    res.tips = res.tried.filter(t => t.kind !== 'no').sort((a, b) => rank[a.kind] - rank[b.kind] || b.diff - a.diff);
    if (base0) { res.obvious = base0; res.obvious2 = base1; if (!res.tips.length) { const t = { kind: 'obvious', out: null, at: team.length, set: base0, more: base1 ? { out: null, at: team.length + 1, set: base1 } : undefined, fixes: [], adds: [] }; await cards([t], [fours[0]]); res.tips = [t]; } }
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
        jobs.push({ op: 'show', mine: textOf(t), opp: o.text, oppPick: o.pick || undefined, neu: neuOf(t), tops: fours[v + 1][k], games, seed: seedOf('verify') }); put.push(f => { t.flows[k] = f; });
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

  g.VGCAdvisor = { roleBy, threatsOf, helps, harms, bond, LINK, build, balance, worthOf, duelWin, queue, CFG, handle, search, tweak, teamwork, check, verdict, rate, perOpp, legal, obvious, shortList, coreWith, cores, compare, pickCands, pickPairs, goOn, swapAll, sumFall, sevOf, swapText };
})(typeof window !== 'undefined' ? window : globalThis);
