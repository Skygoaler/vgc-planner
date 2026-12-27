/* VGC Team Planner - plays many battles between two teams with the Showdown simulator and the heuristic AI.
 * Needs tools/sim/showdown-sim.js (global PS) and tools/sim/ai.js (global VGCAI). Exposes window.VGCSim.
 *
 *   VGCSim.run({ teamA, teamB, n: 200, seed: 1, samples: 1, names: ['A', 'B'], ai: {depth: 1} | [aiA, aiB] })
 * teamA / teamB: Showdown export text (EVs = SP) or an array of sets.
 * Returns { n, wins: [a, b], ties, winRate, avgTurns, picks, leads, samples: [{ winner, turns, lines }] }.
 *
 * playOne(setsA, setsB, seed, names, wantLog, ai, fixed, orders): wantLog false = nothing more, 'flow' = only the turn-by-turn
 * summary (VGCSim.flow), true = readable lines and the summary. fixed: optional [choiceA, choiceB], a team preview
 * choice ("team 3, 1, 5, 2": the first two lead) that replaces the AI's for that side; null = the AI chooses; an object
 * { lead, must, mega } = the AI chooses within that plan (VGCAI.chooseTeam's want, e.g. from the player's won replays).
 * orders: optional [ordersA, ordersB], what a note of the player asks of that side in every turn (VGCAI.setOrders); the other side does not
 * know them. The result then has orders: [turns in which each order came up] per side.
 * The four of a side, fixed or not, stay hidden from the other one until they are seen (user's decision, 27/12/2026).
 */
(function (g) {
  'use strict';
  const FORMAT = 'gen9championsvgc2026regmd';

  function toSets(team) {
    if (Array.isArray(team)) return team;
    const sets = PS.Teams.import(String(team));
    if (!sets || !sets.length) throw new Error('team not readable');
    for (const s of sets) { s.level = 50; if (!s.ivs) s.ivs = { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }; }
    return sets;
  }

  // ai: options of VGCAI for both sides, or [optsA, optsB]; default the search AI (VGCAI.SEARCH_DEFAULTS).
  // { mode: 'heuristic' } is the quick AI of version 1.
  function playOne(setsA, setsB, seed, names, wantLog, ai, fixed, orders) {
    const opt = Array.isArray(ai) ? ai : [ai, ai];
    const ais = opt.map(o => Object.assign({}, VGCAI.SEARCH_DEFAULTS, o || {}));
    const rnd = VGCAI.rngFrom(seed * 7919 + 17);
    const battle = new PS.Battle({ formatid: FORMAT, seed: VGCAI.gameSeed(seed) });
    battle.setPlayer('p1', { name: names[0], team: setsA });
    battle.setPlayer('p2', { name: names[1], team: setsB });
    if (orders) battle.sides.forEach((s, i) => VGCAI.setOrders(s, orders[i]));
    const picks = []; const errors = [];
    let guard = 0;
    while (!battle.ended && guard++ < 400) {
      for (const side of battle.sides) {
        const req = side.activeRequest;
        if (!req || req.wait || side.isChoiceDone()) continue;
        let choice;
        try {
          if (req.teamPreview) {
            const f = fixed && fixed[side.n];
            choice = typeof f === 'string' ? f : VGCAI.chooseTeam(battle, side, rnd, f || undefined);
            picks.push(choice);
          }
          else if (req.forceSwitch) choice = VGCAI.chooseSwitches(battle, side, rnd, ais[side.n]);
          else choice = VGCAI.chooseMoves(battle, side, rnd, ais[side.n]);
        } catch (e) { choice = null; errors.push('AI: ' + (e && e.message || e)); }
        if (!choice || !battle.choose(side.id, choice)) {
          if (choice) errors.push('scelta rifiutata: ' + choice + ' (' + ((side.choice && side.choice.error) || '') + ')');
          side.clearChoice && side.clearChoice(); side.autoChoose();
        }
      }
      if (battle.allChoicesDone()) {
        // When the last Pokemon of both sides faint in the same residual phase (Perish Song), Showdown declares the
        // winner and then still runs endTurn -> makeRequest('move'), which throws "Choices are done immediately after
        // a request". The battle is already over with a valid result, so that error is ignored; any other is rethrown.
        try { battle.commitChoices(); } catch (e) { if (!battle.ended) throw e; }
      }
      if (battle.turn > 60) { battle.tie(); break; }
    }
    const winner = battle.winner === names[0] ? 0 : battle.winner === names[1] ? 1 : -1;
    const sideTeams = battle.sides.map(s => s.pokemon.map(p => p.species.baseSpecies === p.baseSpecies.baseSpecies ? p.baseSpecies.name : p.species.name));
    // the Pokemon each side was playing for (null when its four were fixed)
    const finisher = battle.sides.map(s => { const p = VGCAI.GAME_PLAN && VGCAI.GAME_PLAN.get(s); return p ? p.pKey.slice(1) : null; });
    return { winner, turns: battle.turn, picks, errors, finisher, lines: wantLog === true ? readable(battle.log, names) : null,
      flow: wantLog ? flow(battle.log) : null, brought: sideTeams, orders: orders ? battle.sides.map(s => VGCAI.ordersLog(s)) : null };
  }

  // Showdown protocol -> short Italian lines (public view, names in English).
  function readable(log, names) {
    const out = [];
    const nick = s => { const m = /^p(\d)[ab]?: (.*)$/.exec(s || ''); return m ? `${m[2]} (${names[+m[1] - 1]})` : s; };
    const pct = hp => { const m = /^(\d+)\/(\d+)/.exec(hp || ''); return m ? Math.round(100 * m[1] / m[2]) + '%' : (hp || '').startsWith('0') ? 'KO' : hp; };
    let skip = false;
    for (const line of log) {
      if (skip) { skip = false; continue; } // after |split| the next line is private, the one after it public
      const p = line.split('|'); const t = p[1];
      if (t === 'split') { skip = true; continue; }
      const from = (p.find(x => x && x.startsWith('[from]')) || '').replace('[from] ', '').replace('item: ', '').replace('ability: ', '');
      switch (t) {
        case 'turn': out.push(''); out.push(`== Turno ${p[2]}`); break;
        case 'switch': case 'drag': out.push(`${nick(p[2])} entra in campo (${pct(p[4])})`); break;
        case 'move': out.push(`${nick(p[2])} usa ${p[3]}${p[4] && !p[4].startsWith('[') && p[4] !== p[2] && !p.includes('[spread]') && !/\[spread\]/.test(line) ? ' su ' + nick(p[4]) : ''}${p.includes('[miss]') ? ' (manca)' : ''}${p.slice(5).some(x => x.startsWith('[notarget]')) ? ' (nessun bersaglio)' : ''}`); break;
        case '-damage': out.push(`   ${nick(p[2])} -> ${pct(p[3])}${from ? ' (' + from + ')' : ''}`); break;
        case '-heal': out.push(`   ${nick(p[2])} recupera -> ${pct(p[3])}${from ? ' (' + from + ')' : ''}`); break;
        case 'faint': out.push(`   ${nick(p[2])} va KO`); break;
        case '-supereffective': out.push(`   superefficace su ${nick(p[2])}`); break;
        case '-resisted': out.push(`   poco efficace su ${nick(p[2])}`); break;
        case '-immune': out.push(`   ${nick(p[2])} non subisce danni${from ? ' (' + from + ')' : ''}`); break;
        case '-crit': out.push('   brutto colpo!'); break;
        case '-miss': out.push(`   ${nick(p[2])} manca il colpo`); break;
        case '-fail': out.push(from ? `   ${nick(p[2])}: nessun effetto (${from})` : `   la mossa di ${nick(p[2])} fallisce`); break;
        case '-activate': if (/Protect|Detect|move: Psychic Terrain/.test(p[3] || '')) out.push(`   ${nick(p[2])}: ${p[3].replace('move: ', '')} blocca`); break;
        case '-singleturn': if (/Protect|Detect|Follow Me|Rage Powder|Helping Hand/.test(p[3] || '')) out.push(`   ${nick(p[2])}: ${p[3].replace('move: ', '')}`); break;
        case 'cant': out.push(`   ${nick(p[2])} non puo agire (${p[3]})`); break;
        case '-status': out.push(`   ${nick(p[2])} ora e ${({ psn: 'avvelenato', tox: 'gravemente avvelenato', par: 'paralizzato', slp: 'addormentato', brn: 'scottato', frz: 'congelato' })[p[3]] || p[3]}`); break;
        case '-curestatus': out.push(`   ${nick(p[2])} guarisce (${p[3]})`); break;
        case '-boost': out.push(`   ${nick(p[2])} ${p[3]} +${p[4]}${from ? ' (' + from + ')' : ''}`); break;
        case '-unboost': out.push(`   ${nick(p[2])} ${p[3]} -${p[4]}${from ? ' (' + from + ')' : ''}`); break;
        case '-mega': out.push(`${nick(p[2])} megaevolve in ${p[3]}-Mega`); break;
        case 'detailschange': break;
        case '-weather': if (p[2] !== 'none' && !p.includes('[upkeep]')) out.push(`   meteo: ${p[2]}${from ? ' (' + from + ')' : ''}`); else if (p[2] === 'none') out.push('   il meteo finisce'); break;
        case '-fieldstart': out.push(`   campo: ${p[2].replace('move: ', '')}${from ? ' (' + from + ')' : ''}`); break;
        case '-fieldend': out.push(`   finisce ${p[2].replace('move: ', '')}`); break;
        case '-sidestart': out.push(`   ${names[+p[2][1] - 1]}: ${p[3].replace('move: ', '')}`); break;
        case '-sideend': out.push(`   ${names[+p[2][1] - 1]}: finisce ${p[3].replace('move: ', '')}`); break;
        case '-enditem': out.push(`   ${nick(p[2])} consuma ${p[3]}`); break;
        case '-ability': if (p[3] === 'Intimidate' || from) out.push(`   ${nick(p[2])}: ${p[3]}`); break;
        case '-start': if (/Substitute|Encore|confusion/.test(p[3] || '')) out.push(`   ${nick(p[2])}: ${p[3].replace('move: ', '')}`); break;
        case 'win': out.push(''); out.push(`Vince ${p[2]}`); break;
        case 'tie': out.push(''); out.push('Pareggio'); break;
      }
    }
    return out;
  }

  // Showdown protocol -> compact summary of a game, used by the flowcharts of the page.
  // { lead: { st, fx }, turns: [{ n, acts: [[side, species, move, target|null, res, spread 0/1]], ko: [[side, species]],
  //   res: 0 ok, 1 missed, 2 protected, 3 no effect (immune), 4 failed, 5 could not move (move = reason: flinch, slp, par...);
  //   1-4 only when no target was hit. Old saved games have [side, species, move, target, miss 0/1].
  //   a Mega Evolution is an fx with a 3rd value, the Mega species (missing in old saved games).
  //   ko has a 4th value 1 when the last damage was not a move (weather, status, recoil, Life Orb...).
  //   ko has a 5th value, why it fell, when it was not a plain hit: 'crit', 'perish' or Showdown's [from] ('Sandstorm', 'psn',
  //   'item: Life Orb'...); missing in old saved games.
  //   ko and sw also carry pos = how many acts of the turn came before (missing in old saved games).
  //   sw: [[side, species]], fx: [[side (-1 = field), label]], st: [[[species, hp%]] x2] (on the field when the turn
  //   ends), left: [a, b] (Pokemon not fainted, of the 4 brought) }] }. Side 0 = p1.
  const WEATHER = { SunnyDay: 'Sole', DesolateLand: 'Sole intenso', RainDance: 'Pioggia', PrimordialSea: 'Pioggia intensa',
    Sandstorm: 'Tempesta di sabbia', Snowscape: 'Neve', Snow: 'Neve', Hail: 'Grandine', DeltaStream: 'Vento' };
  function flow(log) {
    const sp = {}, hp = {}, res = {}, why = {}, crit = {}, fainted = [0, 0], turns = [];
    const slot = s => (/^(p\d[ab])/.exec(s || '') || [])[1];
    const sideOf = s => +String(s)[1] - 1;
    const hpPct = h => { const m = /^(\d+)\/(\d+)/.exec(h || ''); return m ? Math.round(100 * m[1] / m[2]) : (h || '').startsWith('0') ? 0 : null; };
    const of = p => { const x = p.find(y => y && y.startsWith('[of] ')); return x ? sideOf(x.slice(5)) : -1; };
    let cur = { n: 0, acts: [], ko: [], sw: [], fx: [] }, lead = null, skip = false;
    // the move being resolved: its row in cur.acts, its user and what happened to the targets
    let mv = null;
    const close = () => {
      if (!mv) return;
      const r = mv.hit ? 0 : mv.prot ? 2 : mv.miss ? 1 : mv.imm ? 3 : mv.fail ? 4 : 0;
      mv.row[4] = r; mv = null;
    };
    const onOther = x => mv && x && x !== mv.user;
    const snap = () => {
      cur.st = [0, 1].map(k => ['a', 'b'].map(l => 'p' + (k + 1) + l).filter(x => sp[x]).map(x => [sp[x], hp[x]]));
      cur.left = [4 - fainted[0], 4 - fainted[1]];
    };
    for (const line of log) {
      if (skip) { skip = false; continue; } // after |split| the next line is private, the one after it public
      const p = line.split('|'), t = p[1];
      if (t === 'split') { skip = true; continue; }
      const s = slot(p[2]);
      switch (t) {
        case 'switch': case 'drag': if (t === 'switch') close(); sp[s] = p[3].split(',')[0]; why[s] = ''; crit[s] = false; hp[s] = hpPct(p[4]); if (cur.n > 0) cur.sw.push([sideOf(s), sp[s], cur.acts.length]); break;
        case 'detailschange': if (s) sp[s] = p[3].split(',')[0]; break;
        case '-mega': if (s) cur.fx.push([sideOf(s), 'Mega ' + p[3], sp[s]]); break;
        case 'move': close(); for (const k in crit) crit[k] = false; if (s && sp[s]) {
          const tg = slot(p[4]), spread = /\[spread\]/.test(line);
          const row = [sideOf(s), sp[s], p[3], tg && tg !== s && !spread ? sp[tg] || null : null, 0, spread ? 1 : 0];
          cur.acts.push(row);
          mv = { row, user: s, hit: false, miss: p.includes('[miss]'), prot: false, imm: false, fail: false };
        } break;
        case '-anim': { const tg = slot(p[4]); if (mv && !mv.row[3] && !mv.row[5] && tg && tg !== mv.user) mv.row[3] = sp[tg] || null; break; } // Solar Beam in the sun, Electro Shot in the rain: the target comes here
        case 'cant': close(); if (s && sp[s]) cur.acts.push([sideOf(s), sp[s], (p[3] || '').replace('move: ', ''), null, 5, 0]); break;
        case '-miss': if (mv) mv.miss = true; break;
        case '-immune': if (mv) mv.imm = true; break;
        case '-fail': case '-notarget': if (mv) mv.fail = true; break;
        case '-activate': if (mv && /Protect|Detect|Spiky Shield|King's Shield|Baneful Bunker|Silk Trap|Burning Bulwark|Obstruct|Max Guard|Wide Guard|Quick Guard|Crafty Shield|Mat Block/.test(p[3] || '')) mv.prot = true; break;
        case '-crit': if (s) crit[s] = true; break;
        case '-damage': if (s && sp[s]) { hp[s] = hpPct(p[3]); why[s] = (p.find(y => y && y.startsWith('[from] ')) || '').slice(7) || (crit[s] ? 'crit' : ''); crit[s] = false; res[s] = p.some(y => y && y.startsWith('[from]')); if (onOther(s) && !p.some(y => y && y.startsWith('[from]'))) mv.hit = true; } break;
        case '-heal': if (s && sp[s]) hp[s] = hpPct(p[3]); break;
        case '-start': if (p[3] === 'perish0') { why[s] = 'perish'; break; } // falls through
        case '-status': case '-boost': case '-unboost': case '-sethp': case '-clearallboost': case '-transform':
          if (onOther(s) && !p.some(y => y && y.startsWith('[from]'))) mv.hit = true; break;
        case 'upkeep': close(); break;
        case 'faint': if (s && sp[s]) { fainted[sideOf(s)]++; const k = [sideOf(s), sp[s], cur.acts.length]; if (res[s]) k.push(1); if (why[s] && (why[s] === 'perish' || !hp[s])) { k[3] = k[3] || 0; k.push(why[s]); } cur.ko.push(k); delete sp[s]; } break;
        case '-weather': if (p[2] !== 'none' && !p.includes('[upkeep]')) cur.fx.push([of(p), WEATHER[p[2]] || p[2]]); break;
        case '-fieldstart': cur.fx.push([of(p), p[2].replace('move: ', '')]); break;
        case '-sidestart': cur.fx.push([sideOf(p[2]), p[3].replace('move: ', '')]); break;
        case 'turn':
          close(); snap();
          if (cur.n === 0) lead = { st: cur.st, fx: cur.fx }; else turns.push(cur);
          cur = { n: +p[2], acts: [], ko: [], sw: [], fx: [] };
          break;
        case 'win': case 'tie':
          close(); snap(); if (cur.n > 0) turns.push(cur);
          cur = { n: -1, acts: [], ko: [], sw: [], fx: [] };
          break;
      }
    }
    return { lead: lead || { st: [[], []], fx: [] }, turns };
  }

  function run(opts) {
    const n = Math.max(1, Math.min(5000, opts.n || 100));
    const names = opts.names || ['A', 'B'];
    const setsA = toSets(opts.teamA), setsB = toSets(opts.teamB);
    const seed = opts.seed || 1;
    const wantSamples = opts.samples === undefined ? 1 : opts.samples;
    const res = { format: FORMAT, engine: 'Pokemon Showdown ' + PS.COMMIT.slice(0, 7), n, wins: [0, 0], ties: 0, turns: 0,
      leads: [{}, {}], brought: [{}, {}], samples: [], fallbacks: 0, errors: [] };
    const t0 = Date.now();
    for (let i = 0; i < n; i++) {
      const g1 = playOne(setsA, setsB, seed + i, names, i < wantSamples, opts.ai);
      if (g1.winner >= 0) res.wins[g1.winner]++; else res.ties++;
      res.turns += g1.turns;
      res.fallbacks += g1.errors.length;
      for (const e of g1.errors) if (res.errors.length < 10 && !res.errors.includes(e)) res.errors.push(e);
      g1.picks.forEach((c, s) => {
        const idx = c.replace('team ', '').split(',').map(x => +x.trim() - 1);
        const sets = s === 0 ? setsA : setsB;
        const lead = idx.slice(0, 2).map(k => sets[k].species).sort().join(' + ');
        res.leads[s][lead] = (res.leads[s][lead] || 0) + 1;
        for (const k of idx) res.brought[s][sets[k].species] = (res.brought[s][sets[k].species] || 0) + 1;
      });
      if (g1.lines) res.samples.push({ game: i + 1, winner: g1.winner >= 0 ? names[g1.winner] : null, turns: g1.turns, lines: g1.lines });
    }
    res.avgTurns = +(res.turns / n).toFixed(1); delete res.turns;
    res.winRate = +(100 * res.wins[0] / n).toFixed(1);
    res.ms = Date.now() - t0;
    return res;
  }

  g.VGCSim = { FORMAT, run, playOne, toSets, readable, flow };
})(typeof window !== 'undefined' ? window : globalThis);
