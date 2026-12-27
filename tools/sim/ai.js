/* VGC Team Planner - heuristic battle AI for the Pokemon Showdown simulator (tools/sim/showdown-sim.js).
 * Doubles, Pokemon Champions. Plain browser JavaScript, no dependencies; exposes window.VGCAI.
 *
 * Every turn each side:
 *   1. estimates the damage of every move on every target with the simulator's own formula
 *      (average roll, no crit; items, abilities, weather, terrain, boosts included);
 *   2. scores each action (damage, KO, accuracy, turn order, threat on itself, support moves);
 *   3. scores the pairs of actions of its two Pokemon (no wasted double KO) and samples one
 *      with a softmax: strong choices are likely, not certain, so many games differ.
 * Team preview: picks 4 of 6 by matchup against the 6 opponents and by the team's game plan (weather and its users,
 * Trick Room, Tailwind, Aurora Veil, perish trap), then the lead pair that starts the plan.
 * Mega Evolution is a choice, not automatic: the base form's ability can be worth more than the Mega (Raichu with
 * Lightning Rod beside its rain partners). Team preview may bring a Mega Stone holder to stay in its base form; in
 * battle the AI compares the two forms every turn (megaSlot), and the search also plays the other Mega options.
 * The AI reads only what the player could know with open team sheets: sets of both teams,
 * HP, boosts, field. It never reads the opponent's choice for the current turn.
 */
(function (g) {
  'use strict';

  // ---------- small helpers ----------
  function rngFrom(seed) { // mulberry32
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // Battle seed of game n. The engine's generator is linear: seeds that differ in one word only (n, n+1, ...) give
  // rolls that move together from game to game, so that "it hits" and "its secondary effect happens" were linked
  // (30% effects of moves with accuracy below 100 happened 37% of the time on turn 1). All four words are mixed.
  function gameSeed(n) { return seedFrom(rngFrom(Math.imul(n, 0x9E3779B1) ^ 0x5EED)); }
  function softmaxPick(items, score, temp, rnd) {
    if (!items.length) return null;
    const best = Math.max(...items.map(score));
    const w = items.map(x => Math.exp((score(x) - best) / temp));
    let r = rnd() * w.reduce((a, b) => a + b, 0);
    for (let i = 0; i < items.length; i++) { r -= w[i]; if (r <= 0) return items[i]; }
    return items[items.length - 1];
  }
  const alive = p => p && !p.fainted && p.hp > 0;

  const ABILITY_IMMUNE = {
    flashfire: ['Fire'], wellbakedbody: ['Fire'],
    waterabsorb: ['Water'], stormdrain: ['Water'], dryskin: ['Water'],
    voltabsorb: ['Electric'], lightningrod: ['Electric'], motordrive: ['Electric'],
    sapsipper: ['Grass'], eartheater: ['Ground'],
  };
  const REDIRECT = { lightningrod: 'Electric', stormdrain: 'Water' };
  const PROTECT = new Set(['protect', 'detect', 'spikyshield', 'kingsshield', 'banefulbunker', 'obstruct', 'silktrap', 'burningbulwark']);
  const REDIRECT_MOVES = new Set(['followme', 'ragepowder', 'spotlight']);
  // Does a redirection move draw move m of src? Never a spread move; Rage Powder not from Grass types, Overcoat and Safety Goggles.
  const NO_FOLLOW_AB = ['stalwart', 'propellertail'];
  function drawnBy(battle, id, src, m) {
    if (!m || isSpread(m, battle, src) || m.id === 'snipeshot' || NO_FOLLOW_AB.includes(src.ability)) return false;
    return id !== 'ragepowder' || !(src.hasType('Grass') || src.ability === 'overcoat' || src.item === 'safetygoggles');
  }
  const SINGLE_TARGET = new Set(['normal', 'any', 'adjacentFoe', 'randomNormal']);

  // ---------- damage estimate with the simulator formula, without side effects ----------
  // Everything getDamage may touch (resist berries call eatItem, abilities set flags...).
  const FLAGS = ['item', 'lastItem', 'usedItemThisTurn', 'ateBerry', 'itemKnockedOff', 'hp', 'status', 'ability', 'lastDamage',
    'statsRaisedThisTurn', 'statsLoweredThisTurn', 'hurtThisTurn', 'timesAttacked', 'fainted', 'faintQueued'];
  const OBJS = ['itemState', 'abilityState', 'statusState', 'boosts', 'volatiles'];
  function snapshot(p) {
    const s = {};
    for (const k of FLAGS) s[k] = p[k];
    for (const k of OBJS) s[k] = p[k]; // keep the same object...
    s.copies = OBJS.map(k => Object.assign({}, p[k])); // ...and its contents
    return s;
  }
  function same(o, c) { // same keys in the same order, same values: nothing to put back (deleting keys makes an object slow for good)
    const a = Object.keys(o), b = Object.keys(c);
    return a.length === b.length && a.every((k, i) => k === b[i] && o[k] === c[k]);
  }
  function restore(p, s) {
    for (const k of FLAGS) p[k] = s[k];
    OBJS.forEach((k, i) => { const o = s[k]; if (same(o, s.copies[i])) { p[k] = o; return; } for (const x of Object.keys(o)) delete o[x]; Object.assign(o, s.copies[i]); p[k] = o; });
  }

  function hitsOf(move, src) {
    if (Array.isArray(move.multihit)) return src.hasAbility('skilllink') ? move.multihit[1] : (move.multihit[0] === 2 && move.multihit[1] === 5 ? 3.1 : (move.multihit[0] + move.multihit[1]) / 2);
    return move.multihit || 1;
  }

  // Average damage (HP) of moveId from src to tgt; 0 if immune. spread: the move hits more than one Pokemon.
  // Cache of estimates used by the search: battle.__sig (set by evaluate) plus monSig of attacker and target describe
  // everything getDamage can read (weather, terrain, field and side conditions, the species and ability of every
  // active Pokemon; species, ability, item, status, boosts, volatiles and full HP of the two Pokemon), so the same key
  // gives the same damage in every copy of the battle.
  const ECACHE = new Map();
  let ecacheOwner = null;
  function ownCache(battle) { if (ecacheOwner !== battle) { ECACHE.clear(); WXDMG.clear(); ecacheOwner = battle; } }
  function fieldSig(b) {
    const f = b.field;
    let s = f.weather + '/' + f.terrain + '/' + Object.keys(f.pseudoWeather).join(',');
    for (const side of b.sides) {
      s += '#' + side.totalFainted + Object.keys(side.sideConditions).join(','); // the fallen count for Last Respects
      // partners matter only through their species and ability (Friend Guard, Power Spot, Ruin abilities...)
      for (const p of side.active) s += ';' + (alive(p) ? p.species.id + ',' + p.ability : '-');
    }
    return s;
  }
  function monSig(p) {
    const bo = p.boosts;
    return p.side.n + '' + p.position + p.species.id + ',' + p.ability + ',' + p.item + ',' + p.status + ',' + (p.hp === p.maxhp ? 'F' : p.hp * 3 <= p.maxhp ? 'L' : p.hp * 2 <= p.maxhp ? 'H' : '') + (p.abilityState.fallen || '') + ','
      + bo.atk + bo.def + bo.spa + bo.spd + bo.spe + bo.accuracy + bo.evasion + ',' + Object.keys(p.volatiles).join('.');
  }
  function estimate(battle, src, tgt, moveId, spread) {
    if (battle.__sig === undefined) return estimateRaw(battle, src, tgt, moveId, spread);
    const dexMove = battle.dex.moves.get(moveId);
    const key = battle.__sig + '|' + monSig(src) + '>' + monSig(tgt) + '|' + moveId + (spread ? 's' : '') + (dexMove.basePowerCallback ? src.hp + ',' + tgt.hp : '');
    let v = ECACHE.get(key);
    if (v === undefined) {
      v = estimateRaw(battle, src, tgt, moveId, spread);
      if (ECACHE.size > 60000) ECACHE.clear();
      ECACHE.set(key, v);
    }
    return v;
  }
  // The engine switches off the ability and the item of a Pokemon that is not on the field (ignoringAbility, ignoringItem),
  // so an estimate at team preview or for the bench would miss Life Orb, No Guard, Aerilate, Assault Vest... Estimates
  // always answer "if both were on the field".
  function onField(src, tgt, fn) {
    const a = src.isActive, b = tgt ? tgt.isActive : false;
    src.isActive = true; if (tgt) tgt.isActive = true;
    try { return fn(); } finally { src.isActive = a; if (tgt) tgt.isActive = b; }
  }
  function estimateRaw(battle, src, tgt, moveId, spread) { return onField(src, tgt, () => estimateNow(battle, src, tgt, moveId, spread)); }
  function estimateNow(battle, src, tgt, moveId, spread) {
    const dexMove = battle.dex.moves.get(moveId);
    if (!dexMove.exists || dexMove.category === 'Status') return 0;
    const saveS = snapshot(src), saveT = snapshot(tgt);
    const form = src.species.baseSpecies === 'Aegislash' ? saveForm(src) : null; // Stance Change changes form in ModifyMove
    const logLen = battle.log.length;
    const prng = battle.prng, am = battle.activeMove, ap = battle.activePokemon, at = battle.activeTarget, eo = battle.effectOrder;
    const tAb = tgt.ability, tFull = tgt.hp === tgt.maxhp, tItem = tgt.item;
    let dmg = 0, hits = 1;
    try {
      battle.prng = new battle.prng.constructor([1, 2, 3, 4]);
      battle.randomizer = d => battle.trunc(battle.trunc(d * 92) / 100); // average roll (85..100)
      let move = battle.dex.getActiveMove(moveId);
      move.willCrit = false;
      battle.activeMove = move; battle.activePokemon = src; battle.activeTarget = tgt;
      // what the engine does before a move hits (useMoveInner): the move's own type and power changes (Weather Ball,
      // Terrain Pulse...), then those of abilities and items (Pixilate / Aerilate / Refrigerate / Dragonize, Liquid
      // Voice, Normalize; Mold Breaker ignoring the target's ability, Infiltrator through screens, Skill Link...)
      battle.singleEvent('ModifyType', move, null, src, tgt, move, move);
      battle.singleEvent('ModifyMove', move, null, src, tgt, move, move);
      let r = battle.runEvent('ModifyType', src, tgt, move, move); if (r && typeof r === 'object') move = r;
      r = battle.runEvent('ModifyMove', src, tgt, move, move); if (r && typeof r === 'object') move = r;
      move.spreadHit = !!spread;
      move.hit = 1;
      battle.activeMove = move;
      // ability immunities that act in TryHit (not in getDamage), unless the move ignores abilities (Mold Breaker)
      const ign = move.ignoreAbility;
      if (!ign && ((ABILITY_IMMUNE[tAb] && ABILITY_IMMUNE[tAb].includes(move.type)) || (tAb === 'soundproof' && move.flags.sound)
        || (tAb === 'bulletproof' && move.flags.bullet) || (tAb === 'windrider' && move.flags.wind))) {
        dmg = 0;
      } else {
        const d = battle.actions.getDamage(src, tgt, move, true);
        hits = hitsOf(move, src);
        dmg = typeof d === 'number' ? d * hits : 0;
        // a move that charges for a turn (Electro Shot without rain, Solar Beam without sun...) hits every other turn
        if (dexMove.flags.charge && !chargesNow(battle, src, dexMove)) dmg *= 0.5;
        // Focus Sash / Sturdy at full HP: a single hit leaves 1 HP (a second hit or the end of turn then KOs)
        if (dmg >= tgt.hp && tFull && hits <= 1 && ((tItem === 'focussash' && tAb !== 'klutz') || (tAb === 'sturdy' && !ign))) dmg = tgt.hp - 1;
      }
    } catch (e) {
      dmg = 0;
    } finally {
      delete battle.randomizer;
      battle.prng = prng; battle.activeMove = am; battle.activePokemon = ap; battle.activeTarget = at; battle.effectOrder = eo;
      restore(src, saveS); restore(tgt, saveT);
      if (form) restoreForm(src, form);
      battle.log.length = logLen;
    }
    return dmg;
  }
  // Form of a Pokemon (species, types, stats...), to put back after a hypothetical change (Stance Change, Mega).
  function saveForm(p) {
    return { species: p.species, types: p.types, addedType: p.addedType, apparentType: p.apparentType, knownType: p.knownType,
      weighthg: p.weighthg, baseStoredStats: p.baseStoredStats, storedStats: Object.assign({}, p.storedStats), speed: p.speed, ability: p.ability,
      details: p.details, baseAbility: p.baseAbility };
  }
  function restoreForm(p, s) {
    p.species = s.species; p.types = s.types; p.addedType = s.addedType; p.apparentType = s.apparentType; p.knownType = s.knownType;
    p.weighthg = s.weighthg; p.baseStoredStats = s.baseStoredStats; Object.assign(p.storedStats, s.storedStats); p.speed = s.speed; p.ability = s.ability;
    p.details = s.details; p.baseAbility = s.baseAbility;
  }

  function chargesNow(battle, src, m) {
    if (src.volatiles.twoturnmove || src.item === 'powerherb') return true;
    const w = battle.field.effectiveWeather();
    if ((m.id === 'solarbeam' || m.id === 'solarblade') && (w === 'sunnyday' || w === 'desolateland')) return true;
    if (m.id === 'electroshot' && (w === 'raindance' || w === 'primordialsea')) return true;
    return false;
  }

  function moveType(battle, src, dexMove) {
    let type = dexMove.type;
    const ab = src.ability;
    if (type === 'Normal') {
      if (ab === 'pixilate') type = 'Fairy'; else if (ab === 'aerilate') type = 'Flying';
      else if (ab === 'refrigerate') type = 'Ice'; else if (ab === 'galvanize') type = 'Electric'; else if (ab === 'dragonize') type = 'Dragon';
    }
    if (ab === 'liquidvoice' && dexMove.flags.sound) type = 'Water';
    if (ab === 'normalize') type = 'Normal';
    if (dexMove.id === 'weatherball') {
      const w = battle.field.effectiveWeather();
      if (w === 'sunnyday' || w === 'desolateland') type = 'Fire';
      else if (w === 'raindance' || w === 'primordialsea') type = 'Water';
      else if (w === 'sandstorm') type = 'Rock'; else if (w === 'snowscape' || w === 'hail') type = 'Ice';
    }
    if (dexMove.id === 'ragingbull' || dexMove.id === 'ivycudgel') type = dexMove.type;
    return type;
  }

  function accuracyOf(battle, src, tgt, dexMove) { return dexMove.accuracy === true ? 1 : onField(src, tgt, () => accuracyNow(battle, src, tgt, dexMove)); }
  function accuracyNow(battle, src, tgt, dexMove) {
    if (dexMove.accuracy === true) return 1;
    if (src.hasAbility('noguard') || (tgt && tgt.hasAbility('noguard'))) return 1;
    let acc = dexMove.accuracy / 100;
    const w = battle.field.effectiveWeather();
    if ((dexMove.id === 'thunder' || dexMove.id === 'hurricane') && w === 'raindance') acc = 1;
    if ((dexMove.id === 'thunder' || dexMove.id === 'hurricane') && w === 'sunnyday') acc = 0.5;
    if (dexMove.id === 'blizzard' && (w === 'snowscape' || w === 'hail')) acc = 1;
    if (src.hasAbility('compoundeyes')) acc = Math.min(1, acc * 1.3);
    // accuracy of the user and evasion of the target, -6..+6 (Showdown table: +1 = 4/3, -1 = 3/4...); Keen Eye /
    // Mind's Eye / Illuminate ignore the target's evasion boosts, Unaware on either side ignores the other's; OHKO moves none
    if (!dexMove.ohko) {
      const ign = p => p && p.hasAbility('unaware');
      let a = ign(tgt) ? 0 : src.boosts.accuracy || 0;
      let e = !tgt || ign(src) ? 0 : tgt.boosts.evasion || 0;
      if (e > 0 && src.hasAbility(['keeneye', 'mindseye', 'illuminate'])) e = 0;
      const st = Math.max(-6, Math.min(6, a - e));
      if (st) acc = Math.min(1, acc * (st > 0 ? (3 + st) / 3 : 3 / (3 - st)));
    }
    return acc;
  }

  function priorityOf(battle, p, dexMove) {
    let pr = dexMove.priority || 0;
    if (dexMove.category === 'Status' && p.hasAbility('prankster')) pr += 1;
    if (dexMove.type === 'Flying' && p.hasAbility('galewings') && p.hp === p.maxhp) pr += 1;
    if (dexMove.flags && dexMove.flags.heal && p.hasAbility('triage')) pr += 3;
    if (dexMove.id === 'grassyglide' && battle.field.isTerrain('grassyterrain') && p.isGrounded()) pr += 1;
    return pr;
  }
  // Speed with every modifier (Tailwind, Swift Swim, Choice Scarf, paralysis...). getStat runs the ModifySpe event,
  // whose speedSort shuffles tied handlers with the battle's PRNG: a spare PRNG keeps the real one untouched.
  const SPARE_PRNG = new WeakMap();
  function speedOf(p) {
    const b = p.battle, prng = b.prng;
    let spare = SPARE_PRNG.get(b);
    if (!spare) { spare = new prng.constructor([5, 6, 7, 8]); SPARE_PRNG.set(b, spare); }
    try { b.prng = spare; return p.getStat('spe', false, false); } catch (e) { return p.storedStats.spe; } finally { b.prng = prng; }
  }
  // true if a acts before b with the given priorities
  function actsFirst(battle, a, prA, b, prB) {
    if (prA !== prB) return prA > prB;
    const tr = !!battle.field.pseudoWeather.trickroom;
    const sa = speedOf(a), sb = speedOf(b);
    return tr ? sa < sb : sa > sb;
  }

  // ---------- threat model ----------
  // Best average damage that foe can do to p (single-target assumption), with the move id.
  function bestHit(battle, foe, p) {
    let best = { dmg: 0, id: null, pr: 0 };
    for (const slot of foe.moveSlots) {
      const m = battle.dex.moves.get(slot.id);
      if (m.category === 'Status' || slot.pp <= 0) continue;
      if (m.id === 'fakeout' && foe.activeMoveActions > 0) continue;
      let d = estimate(battle, foe, p, m.id, isSpread(m, battle, foe) && battle.gameType === 'doubles');
      d *= accuracyOf(battle, foe, p, m);
      if (priorityBlocked(battle, foe, p, m)) d = 0;
      if (d > 0 && redirector(battle, foe, p, m)) d = 0; // pulled by Lightning Rod / Storm Drain on the field
      if (d > best.dmg) best = { dmg: d, id: m.id, pr: priorityOf(battle, foe, m) };
    }
    return best;
  }
  // Spread move: hits both foes (and the partner for allAdjacent). Expanding Force too, from a grounded user in Psychic Terrain.
  function isSpread(m, battle, src) {
    return m.target === 'allAdjacentFoes' || m.target === 'allAdjacent'
      || (!!battle && m.id === 'expandingforce' && battle.field.isTerrain('psychicterrain') && src.isGrounded());
  }
  // Priority moves that never reach a foe: Psychic Terrain (on the ground), Armor Tail and the like (the whole side).
  const NO_PRIORITY = new Set(['armortail', 'dazzling', 'queenlymajesty']);
  const MOLD = new Set(['moldbreaker', 'teravolt', 'turboblaze']);
  function priorityBlocked(battle, src, tgt, m) {
    if (tgt.isAlly(src) || priorityOf(battle, src, m) <= 0) return false;
    if (battle.field.isTerrain('psychicterrain') && tgt.isGrounded()) return true;
    return !MOLD.has(src.ability) && tgt.side.active.some(q => alive(q) && NO_PRIORITY.has(q.ability));
  }
  // The Pokemon on the field (not src, not tgt) whose Lightning Rod / Storm Drain pulls src's single-target move m
  // aimed at tgt, or null. Partners redirect too: a Lightning Rod beside the attacker pulls its own partner's move.
  const MEGA_P = 0.75; // chance that a foe holding its Mega Stone Mega Evolves this turn
  const NO_REDIRECT_AB = ['moldbreaker', 'teravolt', 'turboblaze', 'stalwart', 'propellertail'];
  function redirector(battle, src, tgt, m) {
    if (!SINGLE_TARGET.has(m.target) || !tgt.isActive || m.id === 'snipeshot') return null;
    let type = null;
    for (const side of battle.sides) for (const q of side.active) {
      if (!alive(q) || q === src || q === tgt || !REDIRECT[q.ability]) continue;
      if (type === null) { if (src.hasAbility(NO_REDIRECT_AB)) return null; type = moveType(battle, src, m); }
      if (REDIRECT[q.ability] === type) return q;
    }
    return null;
  }
  // Expected damage on p this turn from the active foes (the most dangerous foe fully, the other at half).
  function threatOn(battle, p, foes) {
    const hits = foes.filter(alive).map(f => {
      const h = Object.assign(bestHit(battle, f, p), { src: f });
      // a foe that can still Mega Evolve hits mostly as its Mega (Pixilate, Drought, Mega stats)
      if (!f.isActive || !megaOf(battle, f)) return h;
      const hm = withMegas(battle, [f], () => bestHit(battle, f, p));
      return Object.assign({}, hm, { src: f, dmg: MEGA_P * hm.dmg + (1 - MEGA_P) * h.dmg });
    }).sort((a, b) => b.dmg - a.dmg);
    if (!hits.length) return { dmg: 0, first: null };
    return { dmg: hits[0].dmg + (hits[1] ? hits[1].dmg * 0.5 : 0), top: hits[0] };
  }

  // ---------- setup (Calm Mind, Swords Dance, Dragon Dance...) ----------
  // A boost lasts as long as its user stays on the field, so its value is in the foes still to beat, not in the next two
  // turns. setupWorth: what the boosts of p change against each living foe: share of HP it takes more, share it loses
  // less, foes it now outspeeds. A foe on the bench counts fully, one on the field less (the damage race sees it already).
  const SETUP = { field: 0.6, speed: 0.25, value: 0.35, most: 4, least: 0.15 };
  const coversSetup = x => x.id === 'fakeout' && x.score > 0 || REDIRECT_MOVES.has(x.id);
  const setupBoosts = m => m.category !== 'Status' ? null : m.boosts && m.target === 'self' ? m.boosts : m.self && m.self.boosts || null;
  const isSetup = m => { const b = setupBoosts(m); return !!b && ['atk', 'def', 'spa', 'spd', 'spe'].some(k => b[k] > 0); };
  function withBoosts(p, boosts, fn) {
    const old = p.boosts; p.boosts = boosts;
    try { return fn(); } finally { p.boosts = old; }
  }
  function setupWorth(battle, p, from, to) {
    const foes = p.side.foe.pokemon.filter(alive), tr = !!battle.field.pseudoWeather.trickroom;
    const look = bo => withBoosts(p, bo, () => {
      const v = speedOf(p);
      return foes.map(q => {
        const x = speedOf(q);
        return [Math.min(1, bestHit(battle, p, q).dmg / Math.max(1, q.hp)), Math.min(1, bestHit(battle, q, p).dmg / Math.max(1, p.hp)), (tr ? v < x : v > x) ? 1 : 0];
      });
    });
    const A = look(from), B = look(to);
    return foes.reduce((t, q, j) => t + (q.isActive ? SETUP.field : 1) * (B[j][0] - A[j][0] + A[j][1] - B[j][1] + SETUP.speed * (B[j][2] - A[j][2])), 0);
  }
  // What the boosts already taken are worth to the side of p.
  function boostWorth(battle, p) {
    const bo = p.boosts;
    if (!(bo.atk > 0 || bo.def > 0 || bo.spa > 0 || bo.spd > 0 || bo.spe > 0)) return 0;
    const flat = Object.assign({}, bo);
    for (const k of ['atk', 'def', 'spa', 'spd', 'spe']) flat[k] = Math.min(0, bo[k]);
    return Math.max(0, setupWorth(battle, p, flat, bo));
  }
  // Score of a setup move: its worth, less the more the foes hurt me now (threat: damage as a fraction of my HP).
  function setupScore(gain, threat) { return threat >= 1 ? 2 : 10 + 120 * Math.min(1.2, gain) * (1 - 0.6 * threat); }
  // The partner opens the turn for the setup: Fake Out stops a foe, Follow Me takes the single-target hits.
  function setupCover(ctx, me, a, b) {
    if (!a.gain || b.kind !== 'move') return 0;
    let foes = ctx.foes.filter(alive);
    if (b.id === 'fakeout' && b.score > 0) foes = foes.filter(f => f !== ctx.foes[b.loc - 1]);
    else if (!REDIRECT_MOVES.has(b.id)) return 0;
    let th = foes.length ? threatOn(ctx.battle, me, foes) : { dmg: 0 };
    // what still hits: the foes whose best attack is not drawn (spread moves, a Grass type through Rage Powder)
    if (REDIRECT_MOVES.has(b.id)) {
      const left = foes.filter(f => { const h = bestHit(ctx.battle, f, me); return h.id && !drawnBy(ctx.battle, b.id, f, ctx.battle.dex.moves.get(h.id)); });
      th = left.length ? threatOn(ctx.battle, me, left) : { dmg: 0 };
    }
    return Math.max(0, setupScore(a.gain, th.dmg / Math.max(1, me.hp)) - a.score);
  }

  // ---------- scoring of one action ----------
  // ctx: {battle, side, me, ally, foes, threat(map), turn}
  function targetsOf(ctx, m, targetLoc) {
    const { me, ally, foes } = ctx;
    if (m.target === 'allAdjacentFoes' || (targetLoc > 0 && isSpread(m, ctx.battle, me))) return foes.filter(alive);
    if (m.target === 'allAdjacent') return foes.filter(alive).concat(alive(ally) ? [ally] : []);
    if (SINGLE_TARGET.has(m.target)) {
      if (targetLoc > 0) { const t = foes[targetLoc - 1]; return alive(t) ? [t] : foes.filter(alive).slice(0, 1); }
      if (targetLoc < 0) return alive(ally) ? [ally] : [];
    }
    return [];
  }

  function scoreDamaging(ctx, m, targetLoc) {
    const { battle, me, foes } = ctx;
    let targets = targetsOf(ctx, m, targetLoc);
    const type = moveType(battle, me, m);
    // Lightning Rod / Storm Drain pull single-target moves of their type. A foe that can still Mega Evolve into a
    // form without that ability may lose it this turn (Mega Evolution comes first): the move then keeps half its value.
    let pulledIfBase = false;
    if (targets.length === 1 && SINGLE_TARGET.has(m.target) && m.id !== 'snipeshot' && !me.hasAbility(NO_REDIRECT_AB)) {
      for (const p of foes.concat([ctx.ally])) {
        if (!alive(p) || p === targets[0] || REDIRECT[p.ability] !== type) continue;
        const mg = foes.includes(p) ? megaOf(battle, p) : null;
        if (mg && REDIRECT[toId(mg.abilities[0])] !== type) pulledIfBase = true;
        else return { score: -10, kills: [] };
      }
    }
    const spread = targets.length > 1;
    let score = 0; const kills = []; const dealt = [];
    for (const t of targets) {
      let d = estimate(battle, me, t, m.id, spread);
      if (priorityBlocked(battle, me, t, m)) d = 0;
      let acc = accuracyOf(battle, me, t, m);
      // a foe that can still Mega Evolve does it before the moves: its Mega's ability, types and stats count most
      // (Delphox: Levitate against Ground moves, Mega Clefable: Magic Bounce...)
      const tm = !t.isAlly(me) && t.isActive ? megaOf(battle, t) : null;
      if (tm) {
        const [dm, am] = withMegas(battle, [t], () => [priorityBlocked(battle, me, t, m) ? 0 : estimate(battle, me, t, m.id, spread), accuracyOf(battle, me, t, m)]);
        d = MEGA_P * dm + (1 - MEGA_P) * d; acc = MEGA_P * am + (1 - MEGA_P) * acc;
      }
      const frac = Math.min(1, d / Math.max(1, t.hp));
      let v = frac * 100 * (t.hp / t.maxhp > 0 ? 1 : 0);
      if (d >= t.hp) { v += 55; kills.push(t); }
      v += frac * 20 * (1 - t.hp / t.maxhp > 0 ? 0 : 0);
      v *= acc;
      if (t.isAlly(me)) v = -1.3 * v; // hitting the partner
      score += v;
      dealt.push({ t, d: d * acc, full: d });
    }
    // recoil / Life Orb / self drops: small penalty
    if (m.recoil || m.id === 'woodhammer' || m.id === 'bravebird' || m.id === 'flareblitz') score -= 6;
    if (m.self && m.self.boosts) { const s = m.self.boosts; score -= 3 * (-(s.spa || 0) - (s.atk || 0) - (s.def || 0) - (s.spd || 0)); }
    // I may faint before moving
    const myPr = priorityOf(battle, me, m);
    const th = ctx.threat.get(me);
    if (th && th.top && th.dmg >= me.hp) {
      const danger = foes.filter(alive).some(f => {
        const h = bestHit(battle, f, me);
        return h.dmg >= me.hp * 0.9 && actsFirst(battle, f, h.pr, me, myPr);
      });
      if (danger) score *= 0.45;
    }
    if (pulledIfBase) { score *= 0.5; for (const x of dealt) x.d *= 0.5; }
    else if (score > -5) score += dropValue(ctx, m, targets, kills) + secondaryValue(ctx, m, targets, kills, myPr) + pivotValue(ctx, m, myPr);
    return { score, kills, dealt, pib: pulledIfBase };
  }

  // Stat drops on the targets, weighted by their probability: sure ones (Icy Wind, Electroweb, Rock Tomb, Bulldoze, Snarl, Breaking Swipe...) and
  // possible ones (Moonblast, Earth Power, Shadow Ball...): Speed by
  // the speed match-ups with my active Pokemon it turns (none under Trick Room), Attack / Sp. Atk by how much the
  // target hurts my side with that category. Blocked by Covert Cloak, Shield Dust, Sheer Force on the user, Clear
  // Body and similar; Defiant / Competitive punish it.
  const DROP_BLOCK_AB = ['clearbody', 'whitesmoke', 'fullmetalbody', 'mirrorarmor', 'shielddust'];
  function dropValue(ctx, m, targets, kills) {
    if (ctx.me.hasAbility('sheerforce')) return 0;
    let v = 0;
    for (const sec of m.secondaries || []) if (sec.boosts) v += secChance(ctx, m, sec) * dropOf(ctx, m, sec.boosts, targets, kills);
    return v;
  }
  function dropOf(ctx, m, b, targets, kills) {
    const { battle } = ctx;
    const mine = ctx.mine.filter(alive);
    let v = 0;
    for (const t of targets) {
      if (kills.includes(t) || t.isAlly(ctx.me) || t.item === 'covertcloak') continue;
      if (t.hasAbility(DROP_BLOCK_AB) && !ctx.me.hasAbility(['moldbreaker', 'teravolt', 'turboblaze'])) continue;
      if (t.hasAbility(['defiant', 'competitive'])) { v -= 12; continue; }
      if (t.volatiles.substitute) continue;
      const acc = accuracyOf(battle, ctx.me, t, m);
      if (b.spe && t.boosts.spe > -6 && !battle.field.pseudoWeather.trickroom) {
        const ts = speedOf(t), k = 2 / (2 - b.spe);
        v += acc * 9 * mine.filter(p => ts > speedOf(p) && ts * k < speedOf(p)).length;
      }
      for (const [stat, cat] of [['atk', 'Physical'], ['spa', 'Special']]) {
        if (!b[stat] || t.boosts[stat] <= -6) continue;
        let hurt = 0;
        for (const p of mine) {
          const h = bestHit(battle, t, p);
          if (h.id && battle.dex.moves.get(h.id).category === cat) hurt = Math.max(hurt, Math.min(1, h.dmg / Math.max(1, p.hp)));
        }
        v += acc * 12 * hurt;
      }
      // Def / Sp. Def: how much my active Pokemon hurt it with that category
      for (const [stat, cat] of [['def', 'Physical'], ['spd', 'Special']]) {
        if (!b[stat] || t.boosts[stat] <= -6) continue;
        let hurt = 0;
        for (const p of mine) {
          const h = bestHit(battle, p, t);
          if (h.id && battle.dex.moves.get(h.id).category === cat) hurt = Math.max(hurt, Math.min(1, h.dmg / Math.max(1, t.hp)));
        }
        v += acc * 12 * -b[stat] * hurt;
      }
      if (b.accuracy && t.boosts.accuracy > -6) v += acc * 8;
    }
    return v;
  }
  // Probability that a secondary effect happens when the move hits: Serene Grace doubles it, every hit of a
  // multi-hit move rolls again.
  function secChance(ctx, m, sec) {
    let p = (sec.chance === undefined ? 100 : sec.chance) / 100;
    if (ctx.me.hasAbility('serenegrace')) p = Math.min(1, 2 * p);
    return 1 - Math.pow(1 - p, hitsOf(m, ctx.me));
  }
  // The other secondary effects, at their expected value (probability x what the effect is worth): status, flinch
  // (only on a target that has not moved yet), confusion, boosts of the user (Ancient Power, Meteor Mash...).
  // Nothing on a target the move knocks out. Fake Out's flinch is scored in actionsFor.
  const SEC_STATUS = { direclaw: ['psn', 'par', 'slp'], triattack: ['brn', 'par', 'frz'] }; // one of the three at random
  function secondaryValue(ctx, m, targets, kills, myPr) {
    const { battle, me } = ctx;
    if (!m.secondaries || m.id === 'fakeout' || me.hasAbility('sheerforce')) return 0;
    const foes = targets.filter(t => !t.isAlly(me));
    const mold = me.hasAbility(['moldbreaker', 'teravolt', 'turboblaze']);
    let v = 0;
    for (const sec of m.secondaries) {
      const p = secChance(ctx, m, sec);
      if (sec.self && sec.self.boosts && foes.length) {
        const up = Object.entries(sec.self.boosts).reduce((s, [k, n]) => s + (me.boosts[k] < 6 ? n : 0), 0);
        const th = ctx.threat.get(me);
        v += p * accuracyOf(battle, me, foes[0], m) * 9 * up * (th && th.dmg >= me.hp ? 0.3 : 1); // lost if I faint
      }
      const sts = sec.status ? [sec.status] : SEC_STATUS[m.id] || [];
      if (!sts.length && !sec.volatileStatus) continue;
      for (const t of foes) {
        if (kills.includes(t) || t.item === 'covertcloak' || (t.hasAbility('shielddust') && !mold)) continue;
        if (t.volatiles.substitute && !m.flags.bypasssub && !me.hasAbility('infiltrator')) continue;
        let x = 0;
        for (const st of sts) if (!statusBlocked(battle, me, t, { status: st, secondary: true })) x += statusValue(battle, ctx, t, st) / sts.length;
        if (sec.volatileStatus === 'flinch' && (mold || !t.hasAbility('innerfocus'))) {
          let hit = 0, pr = 0;
          for (const q of ctx.mine.filter(alive)) { const h = bestHit(battle, t, q), d = Math.min(1, h.dmg / Math.max(1, q.hp)); if (d > hit) { hit = d; pr = h.pr; } }
          if (actsFirst(battle, me, myPr, t, pr)) x += 25 + 30 * hit; // like Fake Out
        } else if (sec.volatileStatus === 'confusion' && !t.volatiles.confusion && (mold || !t.hasAbility('owntempo'))
          && !(battle.field.isTerrain('mistyterrain') && t.isGrounded())) x += 14;
        v += p * accuracyOf(battle, me, t, m) * x;
      }
    }
    return v;
  }
  // U-turn / Volt Switch / Flip Turn: the user leaves after hitting. Worth what the best Pokemon on the bench gains
  // over the user in this match-up, a little more if the user is in danger and moves first.
  const PIVOT = new Set(['uturn', 'voltswitch', 'flipturn', 'partingshot']);
  // The Pokemon of the bench that stands best against the foes on the field: { p, v }, or null.
  function bestIn(ctx, foes) {
    let best = null;
    for (const p of ctx.bench) { const v = matchup(ctx.battle, p, foes) * 40 + switchInValue(ctx.battle, p, foes); if (!best || v > best.v) best = { p, v }; }
    return best;
  }
  function pivotValue(ctx, m, myPr) {
    if (!PIVOT.has(m.id) || !ctx.bench.length) return 0;
    const { battle, me } = ctx;
    const foes = ctx.foes.filter(alive);
    if (!foes.length) return 0;
    const here = matchup(battle, me, foes) * 40;
    let v = Math.max(0, bestIn(ctx, foes).v - here) * 0.4;
    const th = ctx.threat.get(me);
    if (th && th.dmg >= me.hp * 0.8 && foes.every(f => actsFirst(battle, me, myPr, f, bestHit(battle, f, me).pr))) v += 10;
    return Math.min(30, v);
  }

  // Parting Shot: the boosts of t after it (checked on the engine, Champions mod), or null when nothing changes: then the user does
  // not leave either. It is a status move (Covert Cloak and Shield Dust do not stop it) and a sound (it passes Substitute). The two
  // drops come one at a time, so Defiant and Competitive answer both. Mirror Armor sends them back, but the user leaves all the same.
  function partedBoosts(battle, me, t) {
    const b = t.boosts, ab = MOLD.has(me.ability) ? '' : t.ability;
    if (['clearbody', 'whitesmoke', 'fullmetalbody', 'soundproof'].includes(ab) || t.item === 'clearamulet') return null;
    if (ab !== 'mirrorarmor' && t.hasType('Grass') && t.side.active.some(q => alive(q) && q.ability === 'flowerveil')) return null;
    if (ab === 'mirrorarmor') return b;
    const to = Object.assign({}, b), k = ab === 'contrary' ? 1 : -1;
    if (ab !== 'hypercutter') to.atk += k;
    to.spa += k;
    if (ab === 'defiant') to.atk += 4; else if (ab === 'competitive') to.spa += 4;
    for (const x of ['atk', 'spa']) to[x] = Math.max(-6, Math.min(6, to[x]));
    if (to.atk === b.atk && to.spa === b.spa) return null;
    return t.item === 'whiteherb' && k < 0 ? b : to;
  }
  // Damage taken off my Pokemon: a, b = share of HP each one loses before and after, W = points per share (40 a turn, as in guardValue).
  const relief = (a, b, W) => a.reduce((s, x, i) => s + W * (Math.min(1, x) - Math.min(1, b[i])) + (x >= 1 ? 20 : 0) - (b[i] >= 1 ? 20 : 0), 0);
  // Worth of Parting Shot on the foe t: the damage it takes off t's best hit on the Pokemon that stay on the field (my partner and who
  // comes in for the user), on the scale of guardValue, plus the change itself (pivotValue: who comes in, the danger of who leaves).
  // A foe that can still Mega Evolve does it first: it counts mostly as its Mega (Metagross loses Clear Body, Clefable gets Magic Bounce).
  function partingValue(ctx, t, m) {
    const { battle, me } = ctx;
    if (!alive(t)) return -10;
    const foes = ctx.foes.filter(alive), pr = priorityOf(battle, me, m), next = ctx.bench.length ? bestIn(ctx, foes).p : me;
    const stay = [alive(ctx.ally) ? ctx.ally : null, next].filter(Boolean);
    const turn = pivotValue(ctx, m, pr);
    // the drops last: two turns of the foe's attacks when I move before it, one when it has already hit
    const W = actsFirst(battle, me, pr, t, bestHit(battle, t, next).pr) ? 80 : 40;
    const look = () => {
      if (statusFails(battle, me, t, m)) return -20;
      const to = partedBoosts(battle, me, t);
      if (!to) return -20;
      const hits = () => stay.map(p => bestHit(battle, t, p).dmg / Math.max(1, p.hp)), a = hits(), b = withBoosts(t, to, hits);
      return turn + relief(a, b, W);
    };
    let v = megaOf(battle, t) ? MEGA_P * withMegas(battle, [t], look) + (1 - MEGA_P) * look() : look();
    // knocked out before it moves: nothing happens, as for an attack
    if (v > 0 && foes.some(f => { const h = bestHit(battle, f, me); return h.dmg >= me.hp * 0.9 && actsFirst(battle, f, h.pr, me, pr); })) v *= 0.45;
    return Math.min(60, v);
  }

  // Encore: three turns on the same move. A status move: nobody is hit. An attack: how much less the foe can do to
  // my two on the field with that move alone (weak, resisted, or Fake Out, which only works on the first turn), over two turns: a
  // single-target move counts on the one of mine it hurts most, a spread move on both. Only if I
  // move first: otherwise the lock falls on the move it is about to use. Nothing on a foe already locked (Encore, Choice item).
  function encoreValue(ctx, t, m) {
    const { battle, me } = ctx, lm = battle.dex.moves.get(t.lastMove.id), slot = t.getMoveData(lm.id);
    if (t.volatiles.encore || !slot || slot.pp <= 0 || lm.flags.failencore || t.item === 'mentalherb' || t.side.active.some(q => alive(q) && q.ability === 'aromaveil')) return -10;
    if (lm.category === 'Status') return PROTECT.has(lm.id) ? 30 : 38;
    if (t.volatiles.choicelock || !actsFirst(battle, me, priorityOf(battle, me, m), t, bestHit(battle, t, me).pr)) return 2;
    const mine = ctx.mine.filter(alive);
    const can = x => {
      if (x.category === 'Status' || x.id === 'fakeout') return 0;
      const spread = isSpread(x, battle, t), h = mine.map(p => {
        const d = priorityBlocked(battle, t, p, x) || redirector(battle, t, p, x) ? 0 : estimate(battle, t, p, x.id, spread) * accuracyOf(battle, t, p, x) / Math.max(1, p.hp);
        return Math.min(1, d) * 80 + (d >= 1 ? 20 : 0); // 40 a turn and 20 for a KO, as in guardValue
      });
      return spread ? h.reduce((a, b) => a + b, 0) : Math.max(0, ...h);
    };
    const best = Math.max(0, ...t.moveSlots.filter(q => q.pp > 0).map(q => can(battle.dex.moves.get(q.id))));
    return Math.max(5, Math.min(60, best - can(lm)));
  }

  // A status move aimed at a foe that the game would make fail whatever it does: Prankster on a Dark type, Good as Gold,
  // Magic Bounce (it comes back), a priority move that is blocked.
  function statusFails(battle, me, t, m) {
    if (me.ability === 'prankster' && t.hasType('Dark')) return true;
    if (!MOLD.has(me.ability) && me.ability !== 'myceliummight' && (t.ability === 'goodasgold' || (t.ability === 'magicbounce' && m.flags && m.flags.reflectable))) return true;
    return priorityBlocked(battle, me, t, m);
  }
  function scoreStatus(ctx, m, targetLoc) {
    const { battle, side, me, ally, foes } = ctx;
    if (targetLoc > 0 && alive(foes[targetLoc - 1]) && statusFails(battle, me, foes[targetLoc - 1], m)) return { score: -20 };
    const th = ctx.threat.get(me) || { dmg: 0 };
    const hpFrac = me.hp / me.maxhp;
    const threatened = th.dmg / Math.max(1, me.hp);
    const id = m.id;
    if (PROTECT.has(id)) {
      if (me.volatiles.stall) return { score: 2 };
      let v = threatened >= 1 ? 55 : threatened >= 0.6 ? 30 : 8;
      if (ctx.turn <= 1) v -= 5;
      return { score: v + stallValue(ctx) };
    }
    if (id === 'wideguard' || id === 'quickguard') return { score: guardValue(ctx, id === 'wideguard') };
    if (id === 'reflect' || id === 'lightscreen' || id === 'auroraveil') return { score: screenValue(ctx, id) };
    if (id === 'haze') return { score: hazeValue(ctx) };
    if (id === 'trick' || id === 'switcheroo') return { score: trickValue(ctx, foes[targetLoc - 1]) };
    if (id === 'coaching') return { score: coachingValue(ctx) };
    if (id === 'taunt') return { score: tauntValue(ctx, foes[targetLoc - 1], m) };
    if (id === 'yawn') {
      const t = foes[targetLoc - 1];
      if (!alive(t) || foeStatusBlocked(battle, me, t, m)) return { score: -10 };
      // it falls asleep at the end of next turn unless it switches out: a strong foe is worth more
      const hit = Math.max(0, ...ctx.mine.filter(alive).map(p => Math.min(1, bestHit(battle, t, p).dmg / Math.max(1, p.hp))));
      return { score: 10 + 14 * hit };
    }
    if (id === 'fakeout') return { score: 0 }; // damaging, handled with a bonus
    if (id === 'tailwind') {
      if (side.sideConditions.tailwind) return { score: -40 };
      const mine = [me, ally].filter(alive), theirs = foes.filter(alive);
      let gain = 0;
      for (const a of mine) for (const f of theirs) if (speedOf(f) > speedOf(a) && speedOf(f) < 2 * speedOf(a)) gain++;
      if (battle.field.pseudoWeather.trickroom) return { score: -20 };
      return { score: 12 + 11 * gain - (threatened >= 1 ? 15 : 0) };
    }
    if (id === 'trickroom') {
      const mine = [me, ally].filter(alive), theirs = foes.filter(alive);
      const avg = a => a.reduce((s, p) => s + speedOf(p), 0) / Math.max(1, a.length);
      if (battle.field.pseudoWeather.trickroom) return { score: avg(mine) > avg(theirs) ? 20 : -40 };
      return { score: avg(mine) < avg(theirs) * 0.85 ? 50 : -15 };
    }
    if (id === 'helpinghand') {
      if (!alive(ally)) return { score: -10 };
      let best = 0;
      for (const slot of ally.moveSlots) {
        const am = battle.dex.moves.get(slot.id); if (am.category === 'Status') continue;
        for (const f of foes.filter(alive)) best = Math.max(best, Math.min(1, estimate(battle, ally, f, am.id, isSpread(am, battle, ally)) / f.hp) * 100);
      }
      return { score: best * 0.3 + 4 };
    }
    if (REDIRECT_MOVES.has(id)) {
      if (!alive(ally)) return { score: -10 };
      const tha = ctx.threat.get(ally) || { dmg: 0 };
      const allyDanger = tha.dmg / Math.max(1, ally.hp);
      if (allyDanger < 1) return { score: allyDanger > 0.5 ? 18 : 4 };
      // together the foes may knock me out: still good when I take the hit meant for the partner
      if (tha.top && tha.top.id && !drawnBy(battle, id, tha.top.src, battle.dex.moves.get(tha.top.id))) return { score: 6 }; // spread moves are not redirected
      const top = tha.top && tha.top.id ? estimate(battle, tha.top.src, me, tha.top.id, false) : me.hp;
      if (threatened < 1) return { score: 45 };
      return { score: top < me.hp ? 30 : 24 }; // 24: still a candidate (TACTICS), the table decides if the trade is good
    }
    if (id === 'encore') {
      const t = foes[targetLoc - 1];
      if (!alive(t) || !t.lastMove) return { score: 0 };
      return { score: encoreValue(ctx, t, m) };
    }
    if (id === 'substitute') return { score: hpFrac > 0.5 && threatened < 0.5 && !me.volatiles.substitute ? 18 : -5 };
    if (id === 'partingshot') return { score: partingValue(ctx, foes[targetLoc - 1], m) };
    if (isSetup(m)) {
      const b = setupBoosts(m), to = Object.assign({}, me.boosts);
      for (const k in b) to[k] = Math.max(-6, Math.min(6, to[k] + b[k]));
      if (Math.max(...Object.keys(b).filter(k => b[k] > 0).map(k => me.boosts[k])) >= SETUP.most) return { score: 2 };
      const gain = Math.max(0, setupWorth(battle, me, me.boosts, to));
      return { score: setupScore(gain, threatened), gain };
    }
    if (m.weather && WX_AB[m.weather]) {
      // the team's weather: worth a turn when its Pokemon profit (and the foes' weather goes away)
      if (battle.field.weather === m.weather) return { score: (battle.field.weatherState.duration || 8) <= 1 ? 8 : -30 };
      const d = weatherSwing(battle, side, m.weather);
      return { score: Math.max(-20, Math.min(55, 4 + 16 * d - (threatened >= 1 ? 12 : 0))) };
    }
    if (m.weather || m.terrain || m.pseudoWeather) return { score: 10 };
    if (m.status || m.volatileStatus) {
      const t = foes[targetLoc - 1];
      if (alive(t) && (m.status || m.volatileStatus === 'yawn') && foeStatusBlocked(battle, me, t, m)) return { score: -10 };
      if (alive(t) && m.status) return { score: statusValue(battle, ctx, t, m.status) };
      return { score: 6 };
    }
    if (m.heal || m.flags.heal) return { score: hpFrac < 0.5 ? 30 : 0 };
    return { score: 5 };
  }

  // Protect also buys a turn, and the end of the turn still comes (residualOf). A foe that the end of the turn knocks
  // out (sand, poison, burn, Salt Cure, Leech Seed) spends its last attack on my Protect: worth its threat to me.
  // Other end-of-turn damage on the foes counts a little (bad poison grows); mine counts against, and Protect is
  // worthless if the end of the turn knocks me out anyway. A turn of the foes' Tailwind, Trick Room or weather runs
  // out; one of mine is wasted.
  function stallValue(ctx) {
    const { battle, side, me } = ctx;
    const foes = ctx.foes.filter(alive);
    const r = residualOf(battle, me);
    if (r < 0 && -r >= me.hp) return -40;
    let v = r < 0 ? -12 * -r / me.hp : 0;
    for (const f of foes) {
      const d = -residualOf(battle, f);
      if (d <= 0) continue;
      if (d >= f.hp) v += 5 + 25 * Math.min(1, bestHit(battle, f, me).dmg / Math.max(1, me.hp));
      else v += 15 * d / f.hp;
    }
    if (side.foe.sideConditions.tailwind) v += 6;
    if (side.sideConditions.tailwind) v -= 6;
    if (battle.field.pseudoWeather.trickroom && foes.length) {
      const avg = l => l.reduce((t, p) => t + speedOf(p), 0) / Math.max(1, l.length);
      v += avg(ctx.mine.filter(alive)) > avg(foes) ? 6 : -6; // Trick Room helps the slower side
    }
    const W = battle.field.weather;
    if (W && WX_AB[W] && foes.length) {
      const mine = side.pokemon.filter(alive), theirs = side.foe.pokemon.filter(alive);
      const sum = (l, o) => l.reduce((t, p) => t + wxValue(battle, p, W, o) * (p.isActive ? 1 : 0.6), 0);
      v += 4 * Math.max(-2, Math.min(2, sum(theirs, mine) - sum(mine, theirs)));
    }
    return v;
  }

  // Wide Guard (wide) / Quick Guard: what they stop this turn, on the same scale as Protect. For each foe on the field
  // its best spread attack (Wide Guard) or attack with raised priority (Quick Guard: Fake Out on its first turn,
  // Sucker Punch, Extreme Speed, Grassy Glide in Grassy Terrain...) on both my active Pokemon, as a fraction of their
  // HP plus a KO bonus; the most dangerous foe fully, the other at half. They share the Protect counter.
  function guardValue(ctx, wide) {
    const { battle, me, foes } = ctx;
    if (me.volatiles.stall) return 1;
    const mine = ctx.mine.filter(alive);
    const per = [];
    for (const f of foes.filter(alive)) {
      let best = 0;
      for (const s of f.moveSlots) {
        const m = battle.dex.moves.get(s.id);
        if (m.category === 'Status' || s.pp <= 0) continue;
        if (wide ? !isSpread(m, battle, f) : priorityOf(battle, f, m) <= 0) continue;
        const first = m.id === 'fakeout';
        if (first && f.activeMoveActions > 0) continue;
        let v = 0;
        for (const p of mine) {
          if (priorityBlocked(battle, f, p, m)) continue;
          const d = estimate(battle, f, p, m.id, wide && battle.gameType === 'doubles') * accuracyOf(battle, f, p, m);
          const frac = Math.min(1, d / Math.max(1, p.hp));
          let x = frac * 40 + (d >= p.hp ? 20 : 0);
          if (first) x += 14; // the flinch
          if (!wide) x = Math.max(v, x) - v; // a priority attack hits one target: count the best one
          v += x;
        }
        best = Math.max(best, v);
      }
      if (best > 0) per.push(best);
    }
    per.sort((a, b) => b - a);
    if (!per.length) return -6;
    return Math.min(70, 0.75 * per[0] + 0.35 * (per[1] || 0));
  }

  // Reflect / Light Screen / Aurora Veil: the damage they would take off my two active Pokemon. For each foe on the
  // field its best hit of the categories the screen covers on each of them (fraction of HP); a screen lasts 5 turns
  // (8 with Light Clay) and in doubles cuts about a third. Fails: the screen is already up, Aurora Veil without snow.
  function screenValue(ctx, id) {
    const { battle, side, me, foes } = ctx;
    const sc = side.sideConditions;
    if (sc[id] || (id !== 'auroraveil' && sc.auroraveil)) return -30;
    const w = battle.field.effectiveWeather();
    if (id === 'auroraveil' && w !== 'snowscape' && w !== 'hail') return -30;
    const cats = id === 'reflect' ? ['Physical'] : id === 'lightscreen' ? ['Special'] : ['Physical', 'Special'];
    const covered = id === 'reflect' ? sc.lightscreen : id === 'lightscreen' ? sc.reflect : null;
    let total = 0;
    const mine = ctx.mine.filter(alive);
    for (const f of foes.filter(alive)) {
      for (const p of mine) {
        let best = 0, any = 0;
        for (const s of f.moveSlots) {
          const m = battle.dex.moves.get(s.id);
          if (m.category === 'Status' || s.pp <= 0) continue;
          const d = Math.min(1, estimate(battle, f, p, m.id, isSpread(m, battle, f) && battle.gameType === 'doubles') * accuracyOf(battle, f, p, m) / Math.max(1, p.hp));
          any = Math.max(any, d);
          if (cats.includes(m.category)) best = Math.max(best, d);
        }
        // only the hits the foe would choose: a covered category that is far from its best counts less
        total += best >= any * 0.8 ? best : best * 0.5;
      }
    }
    if (covered) total *= 0.8;
    let v = 6 + 24 * total * (me.item === 'lightclay' ? 1.3 : 1);
    const th = ctx.threat.get(me);
    if (th && th.dmg >= me.hp && priorityOf(battle, me, battle.dex.moves.get(id)) <= 0) v -= 15;
    return Math.max(0, Math.min(60, v));
  }

  // Haze: clears every stat change. Worth it against the foes' boosts (or several drops of mine, Intimidate twice...),
  // minus my own boosts and the foes' drops it would lose; drops count half.
  const HAZE_W = { atk: 1, spa: 1, spe: 0.9, def: 0.6, spd: 0.6, accuracy: 0.5, evasion: 0.7 };
  function hazeValue(ctx) {
    const sum = (l, sign) => l.filter(alive).reduce((t, p) => t + Object.keys(HAZE_W).reduce((u, k) => u + Math.max(0, sign * (p.boosts[k] || 0)) * HAZE_W[k], 0), 0);
    const up = sum(ctx.foes, 1), down = sum(ctx.mine, -1);
    if (up < 1 && down < 2) return -8;
    const net = up + 0.5 * down - sum(ctx.mine, 1) - 0.5 * sum(ctx.foes, -1);
    return net <= 0.5 ? -8 : Math.min(55, 6 + 12 * net);
  }
  // Trick / Switcheroo: worth it when my item hurts its holder (Choice items on a foe that needs several moves,
  // Flame / Toxic Orb, Iron Ball, Lagging Tail, Sticky Barb) and the swap can happen (no Mega Stone on either side,
  // no Sticky Hold, no Substitute, the foe holds something or I give it a bad item).
  const TRICK_BAD = { choicescarf: 1, choicespecs: 1, choiceband: 1, ironball: 1, laggingtail: 1, flameorb: 0.8, toxicorb: 0.8, stickybarb: 0.6, blacksludge: 0.4 };
  function trickValue(ctx, t) {
    const { battle, me } = ctx;
    if (!alive(t) || !me.item || !TRICK_BAD[me.item]) return -10;
    const megaStone = it => !!(it && battle.dex.items.get(it).megaStone);
    if (megaStone(me.item) || megaStone(t.item) || t.hasAbility('stickyhold') || t.volatiles.substitute) return -10;
    if (t.item && TRICK_BAD[t.item]) return -10;
    let v = 20 * TRICK_BAD[me.item];
    if (me.item.startsWith('choice')) {
      const status = t.moveSlots.filter(s => battle.dex.moves.get(s.id).category === 'Status').length;
      v += 6 * Math.min(3, status); // Protect, Trick Room, Follow Me... a locked support loses them
      if (me.volatiles.choicelock) v += 8; // and I am free again
    }
    if (me.item === 'flameorb' && (t.hasType('Fire') || t.hasAbility(['guts', 'waterveil', 'magicguard']))) v = -10;
    if (me.item === 'toxicorb' && (t.hasType('Poison') || t.hasType('Steel') || t.hasAbility(['poisonheal', 'guts', 'magicguard', 'immunity']))) v = -10;
    if (me.item === 'ironball' && battle.field.pseudoWeather.trickroom) v *= 0.4;
    return v;
  }
  // Coaching: +1 Atk and +1 Def to the partner; worth it when the partner attacks physically and is not boosted yet.
  function coachingValue(ctx) {
    const { battle, ally } = ctx;
    if (!alive(ally)) return -10;
    const phys = ally.moveSlots.some(s => { const m = battle.dex.moves.get(s.id); return m.category === 'Physical' && m.basePower >= 50; });
    if (ally.boosts.atk >= 2) return 2;
    const th = ctx.threat.get(ctx.me);
    return (phys ? 22 : 10) - (th && th.dmg >= ctx.me.hp ? 12 : 0);
  }
  // Taunt: the status moves it would stop (Trick Room, Tailwind, Follow Me, screens, sleep, setup...), more for the
  // foe's plan move while its effect is not up. Fails on Oblivious / Aroma Veil, a Taunted foe, or Mental Herb.
  function tauntValue(ctx, t, m) {
    const { battle, side, me } = ctx;
    if (!alive(t) || t.volatiles.taunt || t.item === 'mentalherb') return -10;
    if (t.hasAbility(['oblivious', 'aromaveil']) || t.side.active.some(q => alive(q) && q !== t && q.ability === 'aromaveil')) return -10;
    if (me.hasAbility('prankster') && t.hasType('Dark')) return -10;
    let v = 0;
    for (const s of t.moveSlots) {
      const x = battle.dex.moves.get(s.id);
      if (x.category !== 'Status' || PROTECT.has(x.id)) continue;
      if (x.id === 'trickroom') v += battle.field.pseudoWeather.trickroom ? 6 : 22;
      else if (x.id === 'tailwind') v += t.side.sideConditions.tailwind ? 4 : 16;
      else if (PLAN_MOVES.has(x.id) || REDIRECT_MOVES.has(x.id) || x.id === 'spore' || x.id === 'sleeppowder' || x.id === 'reflect' || x.id === 'lightscreen') v += 12;
      else v += 6;
    }
    if (!v) return -8;
    const th = ctx.threat.get(me);
    if (th && th.dmg >= me.hp && priorityOf(battle, me, m) <= 0) v -= 12;
    return Math.min(50, 4 + v);
  }

  // ---------- status conditions: immunities and value ----------
  // True if the status move m from src cannot affect tgt (the engine would fail it): already a status, type
  // immunities (Electric vs paralysis, Thunder Wave on Ground, Fire vs burn, Poison / Steel vs poison without
  // Corrosion), powder moves on Grass / Overcoat / Safety Goggles, abilities (Limber, Water Veil, Insomnia, Vital
  // Spirit, Sweet Veil and Pastel Veil also for the partner, Purifying Salt, Comatose, Leaf Guard in sun, Good as
  // Gold, Magic Bounce), Misty Terrain and, against sleep, Electric Terrain for grounded targets, Safeguard,
  // Substitute, a Prankster status move on a Dark type. Covert Cloak blocks only secondary effects, not status moves.
  const ST_IMMUNE_AB = {
    par: ['limber'], brn: ['waterveil', 'waterbubble', 'thermalexchange'], slp: ['insomnia', 'vitalspirit', 'sweetveil'],
    psn: ['immunity', 'pastelveil'], tox: ['immunity', 'pastelveil'], frz: ['magmaarmor'],
  };
  const ST_ALLY_AB = { slp: ['sweetveil'], psn: ['pastelveil'], tox: ['pastelveil'] };
  // Also blocked if the foe's Mega would block it (it Mega Evolves before the moves: Magic Bounce, Purifying Salt...).
  function foeStatusBlocked(battle, src, tgt, m) {
    if (statusBlocked(battle, src, tgt, m)) return true;
    return !tgt.isAlly(src) && tgt.isActive && !!megaOf(battle, tgt) && withMegas(battle, [tgt], () => statusBlocked(battle, src, tgt, m));
  }
  function statusBlocked(battle, src, tgt, m) {
    const st = m.status || (m.volatileStatus === 'yawn' ? 'slp' : null);
    if (!st) return false;
    if (tgt.status) return true;
    if (m.volatileStatus === 'yawn' && tgt.volatiles.yawn) return true;
    if (tgt.volatiles.substitute && !(m.flags && m.flags.bypasssub) && !src.hasAbility('infiltrator')) return true;
    const types = tgt.getTypes();
    if (m.flags && m.flags.powder && (types.includes('Grass') || tgt.hasAbility('overcoat') || tgt.item === 'safetygoggles')) return true;
    if (m.ignoreImmunity === false && !battle.dex.getImmunity(m.type, types)) return true; // Thunder Wave on Ground
    if (st === 'par' && types.includes('Electric')) return true;
    if (st === 'brn' && types.includes('Fire')) return true;
    if ((st === 'psn' || st === 'tox') && (types.includes('Poison') || types.includes('Steel')) && !src.hasAbility('corrosion')) return true;
    // secondary effects of attacks: Prankster, Good as Gold and Magic Bounce concern only status moves
    if (st === 'frz' && (types.includes('Ice') || ['sunnyday', 'desolateland'].includes(battle.field.effectiveWeather()))) return true;
    if (!m.secondary && src.hasAbility('prankster') && types.includes('Dark') && !tgt.isAlly(src)) return true;
    const mold = src.hasAbility(['moldbreaker', 'teravolt', 'turboblaze']);
    if (!mold) {
      const ab = tgt.ability;
      if ((ST_IMMUNE_AB[st] || []).includes(ab) || ab === 'purifyingsalt' || ab === 'comatose' || (!m.secondary && (ab === 'goodasgold' || ab === 'magicbounce'))) return true;
      if (ab === 'leafguard' && ['sunnyday', 'desolateland'].includes(battle.field.effectiveWeather())) return true;
      const mate = tgt.side.active.find(q => alive(q) && q !== tgt);
      if (mate && (ST_ALLY_AB[st] || []).includes(mate.ability)) return true;
      if (mate && mate.ability === 'flowerveil' && types.includes('Grass')) return true;
    }
    if (tgt.isGrounded()) {
      if (battle.field.isTerrain('mistyterrain')) return true;
      if (st === 'slp' && battle.field.isTerrain('electricterrain')) return true;
    }
    if (tgt.side.sideConditions.safeguard && !src.hasAbility('infiltrator')) return true;
    return false;
  }
  // Value of putting status st on the foe t (it can be affected): sleep 30; burn by how much t hurts my side with
  // physical moves; paralysis by the speed match-ups it turns (t faster than my Pokemon, no Trick Room); poison 16.
  function statusValue(battle, ctx, t, st) {
    if (st === 'slp' || st === 'frz') return 30;
    const mine = ctx.mine.filter(alive);
    if (st === 'brn') {
      if (t.hasAbility(['guts', 'magicguard'])) return 2;
      let phys = 0;
      for (const p of mine) {
        const h = bestHit(battle, t, p);
        if (h.id && battle.dex.moves.get(h.id).category === 'Physical') phys = Math.max(phys, Math.min(1, h.dmg / Math.max(1, p.hp)));
      }
      return 10 + 26 * phys;
    }
    if (st === 'par') {
      if (t.hasAbility(['guts', 'quickfeet'])) return 6;
      if (battle.field.pseudoWeather.trickroom) return 8;
      const ts = speedOf(t);
      const turned = mine.filter(p => ts > speedOf(p) && ts * 0.5 < speedOf(p)).length;
      return 10 + 9 * turned;
    }
    if ((st === 'psn' || st === 'tox') && t.hasAbility(['poisonheal', 'guts', 'magicguard'])) return 2;
    return 16;
  }

  // All legal actions of active slot i with their score.
  function actionsFor(ctx, i, req) {
    const { battle, me, foes } = ctx;
    const out = [];
    const ar = req.active[i];
    ar.moves.forEach((mv, k) => {
      if (mv.disabled || (mv.pp !== undefined && mv.pp <= 0)) return;
      const m = battle.dex.moves.get(mv.id);
      const needsTarget = ['normal', 'any', 'adjacentFoe', 'adjacentAlly', 'adjacentAllyOrSelf'].includes(mv.target);
      let locs = [0];
      if (needsTarget) {
        locs = [];
        if (mv.target !== 'adjacentAlly' && mv.target !== 'adjacentAllyOrSelf') foes.forEach((f, j) => { if (alive(f)) locs.push(j + 1); });
        if ((mv.target === 'adjacentAlly' || mv.target === 'adjacentAllyOrSelf') && alive(ctx.ally)) locs.push(-(ctx.ally.position + 1));
        if (!locs.length) {
          // Helping Hand with the partner fainted: Showdown still wants the partner's slot as target (it then fails)
          locs = mv.target === 'adjacentAlly' ? [-(2 - i)] : [1];
        }
      }
      for (const loc of locs) {
        let r;
        if (m.category === 'Status') r = scoreStatus(ctx, m, loc);
        else {
          r = scoreDamaging(ctx, m, loc);
          if (m.id === 'fakeout') {
            const t = foes[loc - 1];
            const immune = !alive(t) || t.hasType('Ghost') || t.hasAbility(['innerfocus', 'shielddust']) || priorityBlocked(battle, me, t, m);
            const th = alive(t) ? Math.max(...ctx.mine.filter(alive).map(p => Math.min(1, bestHit(battle, t, p).dmg / p.hp))) : 0;
            r.score += immune ? -20 : 25 + 30 * th;
          }
        }
        out.push({ slot: i, kind: 'move', k: k + 1, loc: needsTarget && loc !== null ? loc : null, id: m.id, score: r.score, dealt: r.dealt || [], pib: !!r.pib, gain: r.gain || 0 });
      }
    });
    // voluntary switch when the Pokemon is in danger and does little
    if (!ar.trapped && !ar.maybeTrapped) {
      const bestMove = out.reduce((s, a) => Math.max(s, a.score), -999);
      const th = ctx.threat.get(me);
      if (bestMove < 25 && th && th.dmg >= me.hp * 0.8) {
        for (const p of ctx.bench) {
          const mu = matchup(battle, p, foes.filter(alive));
          out.push({ slot: i, kind: 'switch', target: p, score: 10 + mu * 40 - (th.dmg >= me.hp ? 0 : 10) });
        }
      }
    }
    if (!out.length) out.push({ slot: i, kind: 'default', score: 0 });
    return out;
  }

  // Matchup of p against the foes: offense minus defense, roughly -2..+2.
  function matchup(battle, p, foes) {
    let s = 0;
    for (const f of foes) {
      const off = Math.min(1, bestHit(battle, p, f).dmg / f.maxhp);
      const h = bestHit(battle, f, p);
      let def = Math.min(1, h.dmg / p.maxhp);
      // a faster foe that KOs p hits first: worse than the reverse
      if (h.dmg >= p.maxhp * 0.9 && actsFirst(battle, f, h.pr, p, 0)) def *= 1.5;
      s += off - def;
    }
    return s / Math.max(1, foes.length);
  }

  // ---------- game plans (win conditions) ----------
  // What a team is built to do, read from the sets (open team sheet): a weather with the Pokemon that use it, Trick
  // Room with slow attackers, Tailwind with attackers that it makes faster, perish trap. Used at team preview (bring
  // and lead the plan), in the scores of the quick AI (weather moves, switching a setter back in) and in evaluate()
  // (turns left of weather / Tailwind / Trick Room for the side that profits, setters still alive).
  const WX_SET_AB = { drizzle: 'raindance', drought: 'sunnyday', sandstream: 'sandstorm', snowwarning: 'snowscape', orichalcumpulse: 'sunnyday' };
  const WX_SET_MV = { raindance: 'raindance', sunnyday: 'sunnyday', sandstorm: 'sandstorm', snowscape: 'snowscape', chillyreception: 'snowscape' };
  const WEATHERS = ['raindance', 'sunnyday', 'sandstorm', 'snowscape'];
  const WX_AB = {
    raindance: { swiftswim: 1, raindish: 0.15, dryskin: 0.3, hydration: 0.15 },
    sunnyday: { chlorophyll: 1, solarpower: 0.8, protosynthesis: 0.6, flowergift: 0.5, harvest: 0.3 },
    sandstorm: { sandrush: 1, sandforce: 0.8, sandveil: 0.2 },
    snowscape: { slushrush: 1, icebody: 0.2, snowcloak: 0.2 },
  };
  const WX_SPEED_AB = { swiftswim: 'raindance', chlorophyll: 'sunnyday', sandrush: 'sandstorm', slushrush: 'snowscape' };
  const WX_TYPE = { raindance: 'Water', sunnyday: 'Fire' }; // x1.5
  const WX_WEAK = { raindance: 'Fire', sunnyday: 'Water' }; // x0.5
  const WX_MV = { raindance: ['thunder', 'hurricane', 'electroshot', 'weatherball'], sunnyday: ['solarbeam', 'solarblade', 'weatherball', 'hydrosteam', 'growth'],
    sandstorm: ['weatherball', 'shoreup'], snowscape: ['blizzard', 'auroraveil', 'weatherball'] };
  const WX_MV_BIG = { raindance: ['electroshot'], sunnyday: ['solarbeam', 'solarblade'] }; // no charging turn
  const WX_DEF = { sandstorm: 'Rock', snowscape: 'Ice' }; // SpD / Def x1.5
  const SAND_SAFE_AB = ['sandveil', 'sandrush', 'sandforce', 'overcoat', 'magicguard'];
  const PLAN_MOVES = new Set(['tailwind', 'trickroom', 'raindance', 'sunnyday', 'sandstorm', 'snowscape', 'chillyreception', 'auroraveil']);
  const TRAP_AB = ['shadowtag', 'arenatrap'];
  const toId = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  // The Mega form p can still take (its stone, Mega not used yet by its team), or null. Pokemon in NO_MEGA count as
  // staying in their base form (team preview: a Mega Stone holder brought without Mega Evolving).
  let NO_MEGA = null;
  function megaOf(battle, p) {
    if (p.species.isMega || p.canMegaEvo === false || (NO_MEGA && NO_MEGA.has(p))) return null;
    let name = null;
    try { name = battle.actions.canMegaEvo(p); } catch (e) { name = null; }
    if (!name) return null;
    const sp = battle.dex.species.get(name);
    return sp && sp.exists ? sp : null;
  }
  // Ability and types the Pokemon plays with: those of its Mega if it can still Mega Evolve.
  function planAbility(battle, p) { const m = megaOf(battle, p); return m ? toId(m.abilities[0]) : p.ability; }
  function planTypes(battle, p) { const m = megaOf(battle, p); return m ? m.types : p.getTypes(); }
  function typeWithAbility(m, ab) {
    if (ab === 'liquidvoice' && m.flags.sound) return 'Water';
    if (m.type !== 'Normal') return m.type;
    return ({ pixilate: 'Fairy', aerilate: 'Flying', refrigerate: 'Ice', galvanize: 'Electric', dragonize: 'Dragon' })[ab] || m.type;
  }
  // Weather the Pokemon sets by ability (its Mega's if it can still Mega Evolve).
  function abilityWeather(battle, p) { return WX_SET_AB[planAbility(battle, p)] || null; }
  function weathersSetBy(battle, p) {
    const out = {};
    const a = abilityWeather(battle, p);
    if (a) out[a] = 'ab';
    for (const s of p.moveSlots) { const w = WX_SET_MV[s.id]; if (w && !out[w]) out[w] = 'mv'; }
    return out;
  }
  // How much the Pokemon gains from weather W, about -0.4..1.3 (Swift Swim / Chlorophyll... 1, boosted STAB 0.5,
  // weather moves 0.4, Electro Shot / Solar Beam without charging 0.7, Rock in sand / Ice in snow 0.25; weakened STAB
  // and sand damage are negative).
  const WXCACHE = new Map();
  function wxBenefit(battle, p, W) {
    const ab = planAbility(battle, p), types = planTypes(battle, p);
    const key = p.species.id + '|' + ab + '|' + types.join('/') + '|' + W + '|' + p.moveSlots.map(s => s.id).join(',');
    let v = WXCACHE.get(key);
    if (v !== undefined) return v;
    v = (WX_AB[W] && WX_AB[W][ab]) || 0;
    let mv = 0, weak = 0;
    for (const s of p.moveSlots) {
      const m = battle.dex.moves.get(s.id);
      if (WX_MV[W] && WX_MV[W].includes(m.id)) mv = Math.max(mv, 0.4);
      if (WX_MV_BIG[W] && WX_MV_BIG[W].includes(m.id)) mv = Math.max(mv, 0.7);
      if (m.category === 'Status' || m.basePower < 50) continue;
      const t = typeWithAbility(m, ab);
      if (WX_TYPE[W] && t === WX_TYPE[W]) mv = Math.max(mv, types.includes(t) ? 0.5 : 0.25);
      if (WX_WEAK[W] && t === WX_WEAK[W] && types.includes(t)) weak = 0.3;
    }
    v += mv - weak;
    if (WX_DEF[W] && types.includes(WX_DEF[W])) v += 0.25;
    if (W === 'sandstorm' && !types.some(t => t === 'Rock' || t === 'Ground' || t === 'Steel') && !SAND_SAFE_AB.includes(ab) && p.item !== 'safetygoggles') v -= 0.1;
    v = Math.max(-0.5, Math.min(1.3, v));
    if (WXCACHE.size > 5000) WXCACHE.clear();
    WXCACHE.set(key, v);
    return v;
  }
  // Speed without Tailwind and Trick Room: boosts (on the field), weather speed abilities, Choice Scarf, paralysis.
  function speedPlain(battle, p) {
    let s = p.storedStats.spe;
    if (p.isActive) { const bo = p.boosts.spe; s = Math.floor(s * (bo >= 0 ? (2 + bo) / 2 : 2 / (2 - bo))); }
    const ab = planAbility(battle, p);
    if (WX_SPEED_AB[ab] && battle.field.weather === WX_SPEED_AB[ab]) s *= 2;
    if (p.item === 'choicescarf') s *= 1.5;
    if (p.status === 'par') s *= 0.5;
    return s;
  }
  // Weather for evaluate(), in Pokemon (side 0 minus side 1): the side that profits from the weather in play gains
  // for its turns left (up to 4); a setter still alive can bring its weather back. Profit from wxValue (the engine's
  // damage in that weather and the abilities it does not show).
  function weatherTerm(b) {
    const W = b.field.weather;
    const L = W ? (b.field.weatherState.duration || 8) : 0;
    let v = 0;
    b.sides.forEach((s, i) => {
      const live = s.pokemon.filter(alive), sign = i ? -1 : 1;
      const foes = s.foe.pokemon.filter(alive);
      if (W && WX_AB[W]) {
        let ben = 0;
        for (const p of live) ben += wxValue(b, p, W, foes) * (p.isActive ? 1 : 0.6);
        v += sign * 0.15 * Math.min(L, 4) / 4 * ben;
      }
      let back = 0;
      for (const p of live) {
        const W2 = abilityWeather(b, p);
        if (!W2 || (W2 === W && L > 2)) continue;
        let ben = 0;
        for (const q of live) ben += wxValue(b, q, W2, foes);
        back = Math.max(back, ben);
      }
      v += sign * 0.04 * Math.min(back, 3);
    });
    return v;
  }
  // Tailwind and Trick Room for evaluate(), in Pokemon (side 0 minus side 1): how many speed match-ups between the
  // Pokemon still alive each condition turns, weighted by its turns left (up to 4); Pokemon on the field count more.
  function speedTerm(b) {
    const live = b.sides.map(s => s.pokemon.filter(alive));
    if (!live[0].length || !live[1].length) return 0;
    const tw = b.sides.map(s => s.sideConditions.tailwind ? (s.sideConditions.tailwind.duration || 1) : 0);
    const trs = b.field.pseudoWeather.trickroom;
    const tr = trs ? (trs.duration || 1) : 0;
    if (!tw[0] && !tw[1] && !tr) return 0;
    const sp = live.map(l => l.map(p => ({ s: speedPlain(b, p), w: p.isActive ? 1 : 0.6 })));
    const S = (t0, t1, r) => {
      let t = 0;
      for (const a of sp[0]) for (const f of sp[1]) {
        const x = a.s * (t0 ? 2 : 1), y = f.s * (t1 ? 2 : 1);
        if (x !== y) t += a.w * f.w * (((x > y) !== r) ? 1 : -1);
      }
      return t;
    };
    const all = S(!!tw[0], !!tw[1], !!tr);
    let v = 0;
    if (tw[0]) v += (all - S(false, !!tw[1], !!tr)) * Math.min(tw[0], 4) / 4;
    if (tw[1]) v += (all - S(!!tw[0], false, !!tr)) * Math.min(tw[1], 4) / 4;
    if (tr) v += (all - S(!!tw[0], !!tw[1], false)) * Math.min(tr, 4) / 4;
    return Math.max(-0.6, Math.min(0.6, v * 0.03));
  }
  function planTerm(b) { return weatherTerm(b) + speedTerm(b); }
  // ---------- weather in battle, from the engine's damage ----------
  // What weather W changes between p and f: p's best hit on f minus f's best hit on p (fractions of max HP, with
  // accuracy), in W minus without weather. The engine's damage has everything (Water / Fire x1.5 / x0.5, Rock Sp. Def
  // x1.5 in sand, Ice Def x1.5 in snow, Weather Ball, Solar Power, Sand Force, Solar Beam / Electro Shot without
  // charging, Thunder / Hurricane / Blizzard accuracy). Cached per game by the two Pokemon (form, ability, item,
  // status, boosts), the weather and the terrain; one order of the pair is computed, the other is its opposite.
  const WXDMG = new Map();
  function wxSig(q) {
    const bo = q.boosts;
    return q.side.n + q.name + ',' + q.species.id + ',' + q.ability + ',' + q.item + ',' + q.status + ',' + bo.atk + bo.def + bo.spa + bo.spd + (q.volatiles.twoturnmove ? 't' : '');
  }
  function pairWx(battle, p, f, W) {
    if (p.side.n > f.side.n) return -pairWx(battle, f, p, W);
    const f0 = battle.field;
    const sup = typeof f0.suppressingWeather === 'function' && f0.suppressingWeather();
    if (sup) return 0; // Cloud Nine / Air Lock on the field
    const key = wxSig(p) + '>' + wxSig(f) + '|' + W + '|' + f0.terrain;
    let v = WXDMG.get(key);
    if (v !== undefined) return v;
    const w0 = f0.weather, sg = battle.__sig;
    const net = () => Math.min(1, bestHit(battle, p, f).dmg / f.maxhp) - Math.min(1, bestHit(battle, f, p).dmg / p.maxhp);
    try {
      delete battle.__sig; // the estimate cache does not know the weather changed
      f0.weather = W; const a = net();
      f0.weather = ''; v = a - net();
    } finally { f0.weather = w0; if (sg !== undefined) battle.__sig = sg; }
    if (WXDMG.size > 20000) WXDMG.clear();
    WXDMG.set(key, v);
    return v;
  }
  // How much p gains from weather W against the foes, in the units of wxBenefit: abilities the damage does not show
  // (Swift Swim / Chlorophyll / Sand Rush / Slush Rush, Rain Dish, Dry Skin, Protosynthesis...), weather status moves
  // (Aurora Veil, Growth, Shore Up), sand damage, plus the damage swing with each foe (foes on the field count more).
  const WX_AB_DMG = new Set(['solarpower', 'sandforce']); // already in the engine's damage
  function wxValue(battle, p, W, foes) {
    if (!W || !WX_AB[W]) return 0;
    const ab = planAbility(battle, p);
    let v = WX_AB_DMG.has(ab) ? 0 : WX_AB[W][ab] || 0;
    if (WX_MV[W] && p.moveSlots.some(s => WX_MV[W].includes(s.id) && battle.dex.moves.get(s.id).category === 'Status')) v += 0.4;
    if (W === 'sandstorm' && !p.hasType(['Rock', 'Ground', 'Steel']) && !SAND_SAFE_AB.includes(ab) && p.item !== 'safetygoggles') v -= 0.1;
    let d = 0, n = 0;
    for (const f of foes) { const w = f.isActive ? 1 : 0.6; d += w * pairWx(battle, p, f, W); n += w; }
    return v + (n ? d / n : 0);
  }
  // Value for a side of setting weather W now: what its Pokemon gain minus what the foes gain, plus the weather it
  // replaces seen the other way round (from the engine's damage in each weather). About -2..+3.
  function weatherSwing(battle, side, W) {
    const mine = side.pokemon.filter(alive), theirs = side.foe.pokemon.filter(alive);
    if (!mine.length || !theirs.length) return 0;
    const sum = (l, o, w) => l.reduce((t, p) => t + wxValue(battle, p, w, o) * (p.isActive ? 1 : 0.6), 0);
    let d = sum(mine, theirs, W) - sum(theirs, mine, W);
    const W0 = battle.field.weather;
    if (W0 && W0 !== W && WX_AB[W0]) d += sum(theirs, mine, W0) - sum(mine, theirs, W0);
    return d;
  }

  // Mega forms in place of the base forms while fn runs (team preview: a Mega Stone holder plays as its Mega).
  function withMegas(battle, mons, fn) {
    const saved = [];
    for (const p of mons) {
      const m = megaOf(battle, p);
      if (!m) continue;
      saved.push({ p, species: p.species, types: p.types, addedType: p.addedType, apparentType: p.apparentType, knownType: p.knownType,
        weighthg: p.weighthg, baseStoredStats: p.baseStoredStats, storedStats: Object.assign({}, p.storedStats), speed: p.speed, ability: p.ability });
      try { p.setSpecies(m); p.ability = toId(m.abilities[0]); } catch (e) { /* keep the base form */ }
    }
    try { return fn(); } finally {
      for (const s of saved) {
        const p = s.p;
        p.species = s.species; p.types = s.types; p.addedType = s.addedType; p.apparentType = s.apparentType; p.knownType = s.knownType;
        p.weighthg = s.weighthg; p.baseStoredStats = s.baseStoredStats; Object.assign(p.storedStats, s.storedStats); p.speed = s.speed; p.ability = s.ability;
      }
    }
  }
  // The Pokemon count as staying in their base form while fn runs (abilities and plans of the base form).
  function withNoMega(mons, fn) {
    const keep = NO_MEGA;
    NO_MEGA = new Set([...(keep || []), ...mons]);
    try { return fn(); } finally { NO_MEGA = keep; }
  }

  // ---------- Mega Evolution: when, and whether at all ----------
  // A Mega Stone holder can be worth more in its base form: Raichu with Lightning Rod pulls the foes' Electric moves
  // away from its rain partners (Mega Raichu has Electric Surge or No Guard), Gyarados keeps Intimidate... The AI
  // compares the two forms instead of always Mega Evolving at once; the option stays open for the next turns.
  // Value of p's Lightning Rod / Storm Drain for its partner: the foes' best single-target hit of that type on the
  // partner (fraction of its HP, at most 1), averaged over the foes. Same units as matchup().
  function shieldValue(battle, p, ally, foes) {
    const T = REDIRECT[p.ability];
    if (!T || !alive(ally) || !foes.length) return 0;
    let v = 0;
    for (const f of foes) {
      if (f.hasAbility(NO_REDIRECT_AB)) continue;
      let best = 0;
      for (const s of f.moveSlots) {
        const m = battle.dex.moves.get(s.id);
        if (m.category === 'Status' || s.pp <= 0 || !SINGLE_TARGET.has(m.target) || m.id === 'snipeshot' || moveType(battle, f, m) !== T) continue;
        best = Math.max(best, Math.min(1, estimate(battle, f, ally, m.id, false) * accuracyOf(battle, f, ally, m) / Math.max(1, ally.hp)));
      }
      v += best;
    }
    return v / foes.length;
  }
  // Same at team preview: the foes' best hit of that type on the two of my other Pokemon it hurts most (the partners
  // the redirection is for), in the weather my team sets by ability (rain: Electro Shot without charging).
  function shieldPreview(battle, p, mates, foes) {
    const T = REDIRECT[p.ability];
    if (!T || !mates.length) return 0;
    const W = mates.concat([p]).map(q => abilityWeather(battle, q)).find(Boolean) || null;
    const f0 = battle.field, w0 = f0.weather;
    let v = 0;
    try {
      if (W && !w0) f0.weather = W;
      for (const f of foes) {
        if (f.hasAbility(NO_REDIRECT_AB)) continue;
        let best = 0;
        for (const s of f.moveSlots) {
          const m = battle.dex.moves.get(s.id);
          if (m.category === 'Status' || !SINGLE_TARGET.has(m.target) || m.id === 'snipeshot' || moveType(battle, f, m) !== T) continue;
          const hit = mates.map(q => Math.min(1, estimate(battle, f, q, m.id, false) * accuracyOf(battle, f, q, m) / q.maxhp)).sort((a, b) => b - a);
          best = Math.max(best, (hit[0] + (hit[1] !== undefined ? hit[1] : hit[0])) / 2);
        }
        v += best;
      }
    } finally { f0.weather = w0; }
    return v / foes.length;
  }
  // What Mega Evolving the active Pokemon in slot i gains now, in matchup units (about -1..+1): match-up against the
  // active foes as Mega minus as base form, with the base form's redirection for its partner and the weather the
  // Mega's ability would set (Charizard Mega Y: Drought).
  function megaGain(battle, side, i) {
    const p = side.active[i], ally = side.active[1 - i], foes = side.foe.active.filter(alive);
    const mg = megaOf(battle, p);
    if (!mg) return -9;
    if (!foes.length) return 0.1;
    const val = () => matchup(battle, p, foes) + shieldValue(battle, p, ally, foes);
    const base = val();
    let gain = withMegas(battle, [p], val) - base;
    const W = WX_SET_AB[toId(mg.abilities[0])];
    if (W && battle.field.weather !== W) gain += 0.1 * Math.max(-1, Math.min(3, weatherSwing(battle, side, W)));
    const W0 = WX_SET_AB[p.ability]; // the base form's weather is already up (it came in with it)
    if (W0 && !W) gain -= 0.02;
    return gain;
  }
  // Which slot Mega Evolves this turn (-1 = none). With two holders on the field, the one that gains more; the team
  // preview's plan (MEGA_PLAN: who was meant to Mega Evolve, or nobody) tilts the choice. Mega Evolving is slightly
  // favoured when it is about even, since the base form's edge often lasts only while some foes are on the field.
  const MEGA_PLAN = new WeakMap(); // side -> Pokemon meant to Mega Evolve, or null for none
  const MEGA_BIAS = 0.03;
  const SHIELD_W = 1; // weight of shieldPreview at team preview (0, 0.5 and 1 play equally well; 1 brings the base form more often)
  function megaSlot(battle, side, req, ord) {
    let best = -1, bv = 0;
    const plan = MEGA_PLAN.has(side) ? MEGA_PLAN.get(side) : undefined;
    for (let i = 0; i < req.active.length; i++) {
      const p = side.active[i];
      if (!req.active[i] || !req.active[i].canMegaEvo || !alive(p) || req.active[i].commanding) continue;
      if (ord && ord.mega[i] === 'must') return i;
      if (ord && ord.mega[i] === 'no') continue;
      let v = megaGain(battle, side, i) + MEGA_BIAS;
      if (plan !== undefined) {
        if (plan === p) v += 0.1;
        else if (plan === null) v -= 0.08;
        else if (alive(plan) && side.pokemon.includes(plan) && !plan.isActive) v -= 0.12; // keep it for the planned one
      }
      if (v > bv) { bv = v; best = i; }
    }
    return best;
  }

  // ---------- the player's orders (a note written before the simulation, tools/sim/notes.js) ----------
  // An order binds every decision of the side that has it, and only that side: it is applied to the actions this side may choose, never to
  // the copies of the battle nor to the table of the other side, which goes on guessing my moves as always. An order that cannot be
  // followed now (fainted, disabled, target not there) is skipped. The first order of the note wins over the next ones.
  // order: { t: 'mega'|'attack' (not: true: it does not)|'move'|'avoid'|'focus'|'spare'|'keep'|'in'|'leave'|'stay', who: [ref], foe: [ref], out: [ref], move, cat, how: 'must'|'may'|'never',
  //   rep (a move played every time, not once), one (a move: the first of who that can), any (focus: these are its targets, in the order the search prefers; otherwise the first of the list), when, until }; ref: [0 my side | 1 the foe's, species]
  // condition, or a list that must hold together: { k: 'ko'|'turn'|'field'|'seen'|'mega'|'lost'|'fx'|'hp'|'used' (my move, n times)|'safe' (no KO risked)|'or' (list), who: [ref], all, n, from, id, side, end, lt, not }
  const ORDERS = new WeakMap(); // side -> { list, log: per order the turns it came up in, pp, did, fx }
  const ORDER_TEMP = 0.03; // how sharply the best of the ordered choices is preferred, in the units of evaluate
  const ORDER_W = 0.6; // weight in evaluate of who must fall first and of who must be kept
  function setOrders(side, list) {
    if (list && list.length) ORDERS.set(side, { list, log: list.map(() => new Set()), pp: {}, did: new Set(), fx: new Set() }); else ORDERS.delete(side);
  }
  function ordersLog(side) { const S = ORDERS.get(side); return S ? S.log.map(x => [...x]) : null; }
  const refMon = (side, r) => (r[0] ? side.foe : side).pokemon.find(p => p.set.species === r[1]);
  // home: not among the four. A foe is known to be at home only when all four have been seen.
  function refState(side, r) {
    const p = refMon(side, r);
    if (!r[0]) return !p ? 'home' : !alive(p) ? 'ko' : p.isActive ? 'field' : 'bench';
    if (p && wasSeen(p)) return !alive(p) ? 'ko' : p.isActive ? 'field' : 'bench';
    return side.foe.pokemon.every(wasSeen) ? 'home' : 'unseen';
  }
  function fxOn(battle, side, c) {
    if (c.id === 'trickroom') return !!battle.field.pseudoWeather.trickroom;
    if (/terrain$/.test(c.id)) return battle.field.terrain === c.id;
    if (WEATHERS.includes(c.id)) return battle.field.weather === c.id;
    const on = s => !!s.sideConditions[c.id];
    return c.side === 0 ? on(side) : c.side === 1 ? on(side.foe) : on(side) || on(side.foe);
  }
  function orderMet(battle, side, S, c) {
    if (Array.isArray(c)) return c.map(x => orderMet(battle, side, S, x)).every(Boolean); // all of them are read
    if (c.k === 'or') return c.list.map(x => orderMet(battle, side, S, x)).some(Boolean);
    const st = (c.who || []).map(r => refState(side, r)), some = f => c.all ? st.every(f) : st.some(f);
    let v = false;
    if (c.k === 'ko') { const in4 = st.filter(x => x !== 'home'); v = !in4.length || (c.all ? in4.every(x => x === 'ko') : in4.some(x => x === 'ko')); } // who stayed at home cannot fall
    else if (c.k === 'turn') v = c.from ? battle.turn >= c.n : battle.turn === c.n;
    else if (c.k === 'field') v = some(x => x === 'field');
    else if (c.k === 'seen') v = some(x => x !== 'home' && x !== 'unseen');
    else if (c.k === 'mega') v = (c.side ? side.foe : side).pokemon.some(p => p.species.isMega && (!c.who || !c.who.length || c.who.some(r => r[1] === p.set.species)));
    else if (c.k === 'lost') v = (c.side ? side.foe : side).pokemon.filter(p => !alive(p)).length >= c.n;
    else if (c.k === 'hp') v = c.who.some((r, i) => st[i] === 'ko' || (st[i] === 'field' || st[i] === 'bench') && refMon(side, r).hp * 100 < c.lt * refMon(side, r).maxhp);
    else if (c.k === 'used') v = c.who.some(r => { const p = refMon(side, r), m = p && p.moveSlots.find(x => x.id === c.move); return !!m && m.maxpp - m.pp >= (c.n || 1); });
    else if (c.k === 'safe') { // off the field it is neither safe nor at risk
      if (!st.includes('field')) return false;
      v = c.who.every((r, i) => st[i] !== 'field' || threatOn(battle, refMon(side, r), side.foe.active).dmg < refMon(side, r).hp);
    }
    else if (c.k === 'fx') { const on = fxOn(battle, side, c), key = c.id + c.side; if (on) S.fx.add(key); v = c.end ? !on && S.fx.has(key) : on; }
    return c.not ? !v : v;
  }
  // A move of the note that would do nothing now (immune target, Encore on who has not moved, Trick Room already up: it would end it) is
  // put off, not wasted.
  const powderHits = t => !(t.hasType('Grass') || t.hasAbility('overcoat') || t.item === 'safetygoggles');
  function orderIdle(battle, p, m, t) {
    if (m.id === 'fakeout' && p.activeMoveActions > 0 || PROTECT.has(m.id) && p.volatiles.stall) return true; // only on the first turn; a second one in a row fails
    if (t && redirector(battle, p, t, m)) return true; // Lightning Rod, Storm Drain: it would not reach the target
    if (m.category !== 'Status') return !!t && (estimate(battle, p, t, m.id, false) <= 0 || priorityBlocked(battle, p, t, m));
    if (t && (statusFails(battle, p, t, m) || statusBlocked(battle, p, t, m) || m.flags.powder && !powderHits(t) || m.id === 'encore' && (!t.lastMove || t.volatiles.encore || t.lastMove.flags.failencore) || t.volatiles[m.id])) return true;
    if (m.id === 'helpinghand') return !p.side.active.some(q => q !== p && alive(q));
    return !!(m.sideCondition && p.side.sideConditions[toId(m.sideCondition)] || m.pseudoWeather && battle.field.pseudoWeather[m.pseudoWeather]
      || m.weather && battle.field.weather === WX_SET_MV[m.id] || m.id === 'auroraveil' && battle.field.weather !== 'snowscape');
  }
  // What the orders ask of this decision: per slot the action to play (only), those left out (drop) and the Mega ('must', 'no'); who comes
  // in; who stays in the back; the weights for evaluate. null: this side has no orders.
  function ordersNow(battle, side) {
    const S = ORDERS.get(side);
    if (!S) return null;
    const req = side.activeRequest, moves = !!req.active, T = battle.turn;
    const out = { mega: [null, null], only: [null, null], drop: [[], []], stay: [false, false], focus: [], enter: [], keep: [], w: [] };
    const live = S.list.map(o => {
      // both are read, so that an effect is remembered from the turn it starts
      const a = !o.when || orderMet(battle, side, S, o.when), b = !!o.until && orderMet(battle, side, S, o.until);
      return a && !b;
    });
    const bench = side.pokemon.filter(p => alive(p) && !p.isActive);
    // enough different replacements for the switches already ordered plus this one (to: who comes in; none: anybody)
    const room = to => { const l = out.only.filter(Boolean), used = l.map(x => x.to).concat(to).filter(Boolean); return bench.filter(p => !used.includes(p)).length >= l.filter(x => x.leave).length + (to ? 0 : 1); };
    const at = r => r[0] ? -1 : side.active.findIndex(p => alive(p) && p.set.species === r[1]);
    // who Mega Evolves: nobody else while the one of the note can still do it
    if (moves) side.active.forEach((p, i) => {
      if (!alive(p) || !req.active[i] || !req.active[i].canMegaEvo) return;
      let own = null, got = false, other = false, no = false;
      S.list.forEach((o, k) => {
        if (o.t !== 'mega') return;
        const me = !(o.who || []).length || o.who.some(r => at(r) === i);
        if (o.how === 'never') { if (me && live[k]) { no = true; S.log[k].add(T); } return; }
        if (me) { if (live[k]) { S.log[k].add(T); if (!got) own = o.how; got = true; } else own = own || 'no'; } else if (o.who.some(r => ['field', 'bench'].includes(refState(side, r)))) other = true;
      });
      out.mega[i] = no ? 'no' : own || (other ? 'no' : null);
    });
    S.list.forEach((o, k) => {
      if (!live[k] || o.t === 'mega') return;
      const hit = () => S.log[k].add(T);
      if (o.t === 'focus') {
        const left = o.foe.filter(x => ['field', 'bench'].includes(refState(side, x))), here = left.filter(x => refState(side, x) === 'field');
        (o.any ? left : left.slice(0, 1)).forEach((x, _, l) => out.w.push([refMon(side, x), ORDER_W / l.length]));
        if (!here.length || !moves) return;
        // one target (or group) per slot: the order written first
        const slots = [0, 1].map(i => alive(side.active[i]) && (!(o.who || []).length || o.who.some(x => at(x) === i)) && !out.focus.some(f => f.slots[i]));
        if (slots.some(Boolean)) { out.focus.push({ ts: (o.any ? here : here.slice(0, 1)).map(x => refMon(side, x)), slots }); hit(); }
        return;
      }
      if (o.t === 'spare') {
        const r = o.foe.find(x => refState(side, x) === 'field');
        if (r && moves && side.foe.pokemon.filter(alive).length > 1) { // the last one left is attacked anyway
           [0, 1].forEach(i => { if (!(o.who || []).length || o.who.some(x => at(x) === i)) out.drop[i].push({ spare: side.foe.active.indexOf(refMon(side, r)), cat: o.cat }); }); hit(); }
        return;
      }
      if (o.t === 'attack') { // no status move but Protect; with not: no attack
        if (moves) [0, 1].forEach(i => { if (alive(side.active[i]) && !out.only[i] && (!(o.who || []).length || o.who.some(x => at(x) === i))) { out.drop[i].push({ cls: o.not ? 'hit' : 'status' }); hit(); } });
        return;
      }
      for (const r of o.who) {
        const p = refMon(side, r), i = at(r), st = refState(side, r);
        if (!p || !alive(p)) continue;
        if (o.t === 'keep') { out.keep.push(p); out.w.push([p, ORDER_W]); if (st === 'bench') hit(); }
        else if (o.t === 'stay') { if (moves && i >= 0) { out.drop[i].push({ kind: 'switch' }); out.stay[i] = true; hit(); } }
        else if (o.t === 'leave') {
          if (st !== 'field') { if (S.pp['l' + k + r[1]]) S.did.add(k + r[1]); continue; } // it has left: once is enough
          if (!moves || S.did.has(k + r[1]) || out.only[i] || out.stay[i] || !req.active[i] || req.active[i].trapped || req.active[i].maybeTrapped) continue;
          if (room(null)) { S.pp['l' + k + r[1]] = 1; out.only[i] = { leave: true }; hit(); }
        }
        else if (o.t === 'in') {
          if (p.isActive) { S.did.add(k + r[1]); continue; }
          if (S.did.has(k + r[1])) continue;
          const outs = (o.out || []).map(at).filter(q => q >= 0);
          if (!moves) { if (outs.every(q => req.forceSwitch[q])) { out.enter.push(p); hit(); } continue; }
          // without a time and without who leaves, it comes in at the next replacement (a KO, a pivot), it does not spend a turn
          if ((o.out || []).length ? !outs.length : !o.when) continue;
          if (out.only.some(x => x && x.to === p) || !room(p)) continue;
          const free = (outs.length ? outs : [0, 1].filter(q => alive(side.active[q])).sort((x, y) => switchNeed(battle, side, y) - switchNeed(battle, side, x)))
            .find(q => !out.only[q] && !out.stay[q] && req.active[q] && !req.active[q].trapped && !req.active[q].maybeTrapped);
          if (free !== undefined) { out.only[free] = { to: p }; hit(); }
        } else if (moves && i >= 0 && req.active[i] && !req.active[i].commanding) {
          const list = req.active[i].moves, m = battle.dex.moves.get(o.move), foes = (o.foe || []).filter(x => x[0]);
          const slot = list.findIndex(x => x.id === m.id && !x.disabled && !(x.pp <= 0));
          const j = foes.map(x => refState(side, x) === 'field' ? side.foe.active.indexOf(refMon(side, x)) : -1).find(x => x >= 0);
          if (slot < 0 || foes.length && j === undefined) continue;
          if (o.t === 'avoid') { out.drop[i].push({ id: m.id, j }); hit(); continue; }
          if (out.only[i]) continue;
          if (orderIdle(battle, p, m, j === undefined ? null : side.foe.active[j])) continue;
          // without a turn, a target to hit or «every turn» it is used once; its PP tell when it has been
          const ms = p.moveSlots.find(x => x.id === m.id), exact = [].concat(o.when || []).some(c => c.k === 'turn' && !c.from);
          if (!o.rep && (m.category === 'Status' || !foes.length) && !exact && ms) { const key = k + r[1]; if (S.pp[key] === undefined) S.pp[key] = ms.pp; else if (ms.pp < S.pp[key]) continue; }
          out.only[i] = { id: m.id, j }; hit(); if (o.one) { out.drop[1 - i].push({ id: m.id, j }); break; } // whoever has it: one of them, not both on the same turn
        }
      }
    });
    return out;
  }
  // The actions of slot i that the orders leave.
  function ordered(ord, i, acts, battle, side) {
    const one = ord.only[i], onto = (a, j) => j === undefined || a.loc === null || a.loc === undefined || a.loc === j + 1;
    if (one) {
      if (one.leave) {
        const mate = ord.only[1 - i], foes = side.foe.active.filter(alive), all = side.pokemon.filter(p => alive(p) && !p.isActive && !(mate && mate.to === p)), l = all.filter(p => !ord.keep.includes(p));
        return (l.length > (mate && mate.leave ? 1 : 0) ? l : all).map(p => ({ slot: i, kind: 'switch', target: p, score: 30 + 40 * matchup(battle, p, foes) }));
      }
      if (one.to) return [acts.find(a => a.kind === 'switch' && a.target === one.to) || { slot: i, kind: 'switch', target: one.to, score: 30 }];
      const l = acts.filter(a => a.kind === 'move' && a.id === one.id && onto(a, one.j));
      if (l.length) return l;
    }
    let l = acts;
    const cut = f => { const x = l.filter(a => !f(a)); if (x.length) l = x; };
    for (const d of ord.drop[i]) {
      if (d.kind) cut(a => a.kind === d.kind || PIVOT.has(a.id)); // who must stay does not leave with Flip Turn either
      else if (d.cls) cut(a => { const m = a.kind === 'move' && battle.dex.moves.get(a.id); return !!m && (m.category === 'Status' ? d.cls === 'status' && !PROTECT.has(m.id) : d.cls === 'hit'); });
      else if (d.id) cut(a => a.id === d.id && onto(a, d.j));
      else cut(a => { const m = a.kind === 'move' && a.loc === d.spare + 1 && battle.dex.moves.get(a.id); return m && m.category !== 'Status' && (!d.cat || m.category === d.cat); });
    }
    // who must fall first: the attacks on it are always among those looked at
    const fc = ord.focus.find(f => f.slots[i]);
    if (fc) { const on = a => (a.dealt || []).some(x => fc.ts.includes(x.t) && x.d >= FOCUS_MIN * x.t.maxhp); l = l.filter(on).concat(l.filter(a => !on(a))); }
    if (ord.keep.length && side.pokemon.some(p => alive(p) && !p.isActive && !ord.keep.includes(p))) cut(a => a.kind === 'switch' && ord.keep.includes(a.target));
    return l;
  }
  // Attack this one first: no single-target attack of a Pokemon that can hurt it goes elsewhere, unless the partner is already enough for the KO.
  const FOCUS_MIN = 0.12; // of its HP: less is not worth calling an attack on it
  function focusPairs(ord, pairs) {
    for (const f of ord ? ord.focus : []) {
      const foes = f.ts[0].side.active, dealt = (x, t) => (x.dealt || []).reduce((n, y) => n + (y.t === t ? y.d : 0), 0);
      const can = [0, 1].map(i => f.slots[i] && pairs.some(p => f.ts.some(t => dealt(i ? p.b : p.a, t) >= FOCUS_MIN * t.maxhp)));
      const away = x => x.kind === 'move' && x.loc > 0 && !f.ts.includes(foes[x.loc - 1]) && (x.dealt || []).length > 0, open = x => f.ts.some(t => dealt(x, t) < t.hp);
      const l = pairs.filter(p => !(can[0] && away(p.a) && open(p.b)) && !(can[1] && away(p.b) && open(p.a)));
      if (l.length) pairs = l;
    }
    return pairs;
  }
  // The bench without who is kept for later, when somebody else is there.
  function benchFor(ord, ctx) {
    const l = ord && ord.keep.length ? ctx.bench.filter(p => !ord.keep.includes(p)) : [];
    if (l.length) ctx.bench = l;
    return ctx;
  }
  // The replacements (one list per choice) that the orders leave after a KO.
  function orderedSwitches(ord, combos) {
    const n = l => l.filter(p => ord.enter.includes(p)).length, top = Math.max(0, ...combos.map(n)), l = combos.filter(c => n(c) === top);
    const k = c => c.filter(p => ord.keep.includes(p) && !ord.enter.includes(p)).length, low = Math.min(...l.map(k));
    return l.filter(c => k(c) === low);
  }
  function orderWeights(ord, w) { if (ord) for (const [p, v] of ord.w) w.set(whoKey(p), (w.get(whoKey(p)) || 1) + v); return w; }

  function choiceString(a, mega) {
    if (a.kind === 'switch') return 'switch ' + (a.target.position + 1 + 0) + '';
    if (a.kind === 'pass') return 'pass';
    if (a.kind === 'default') return 'move 1'; // no usable move listed: 'default' is not valid inside a doubles choice
    return 'move ' + a.k + (a.loc !== null ? ' ' + a.loc : '') + (mega ? ' mega' : '');
  }
  function switchIndex(side, p) { return side.pokemon.indexOf(p) + 1; }

  // ---------- public API ----------
  function context(battle, side) {
    const foeSide = side.foe;
    const mine = side.active.slice(), foes = foeSide.active.slice();
    const threat = new Map();
    for (const p of mine) if (alive(p)) threat.set(p, threatOn(battle, p, foes));
    const bench = side.pokemon.filter(p => alive(p) && !p.isActive && side.pokemon.indexOf(p) < side.pokemon.length);
    return { battle, side, mine, foes, threat, bench, turn: battle.turn };
  }

  // A support move that the partner's action makes useless: Helping Hand without an attack to help, Follow Me / Rage Powder
  // for a partner that is already behind Protect.
  function wasted(battle, a, b) {
    if (a.id === 'helpinghand') return b.kind !== 'move' ? 20 : battle.dex.moves.get(b.id).category === 'Status' ? 30 : 0;
    return REDIRECT_MOVES.has(a.id) && PROTECT.has(b.id) ? 30 : 0;
  }

  // Helping Hand (x1.5) that turns the partner's hit into a KO: worth as much as two attacks that KO together, and the foe
  // falls before it can move if the partner is faster. Less against a foe that can still Protect: both actions would be lost.
  function helped(side, a, b) {
    if (a.id !== 'helpinghand') return 0;
    return Math.max(0, ...(b.dealt || []).filter(x => x.t.side !== side && x.full < x.t.hp && x.full * 1.5 >= x.t.hp)
      .map(x => !x.t.volatiles.stall && x.t.moveSlots.some(s => PROTECT.has(s.id) && s.pp > 0) ? 10 : 35));
  }

  // Scored pairs of actions of the two active Pokemon, best first, each with its choice string.
  // wide: also keep Protect and voluntary switches for every slot (candidates of the search).
  function scoredPairs(battle, side, wide, ord) {
    const req = side.activeRequest;
    const ctx0 = benchFor(ord, context(battle, side));
    const per = [];
    for (let i = 0; i < req.active.length; i++) {
      const me = side.active[i];
      if (!alive(me) || req.active[i].commanding || me.volatiles.commanding) { per.push([{ slot: i, kind: 'pass', score: 0 }]); continue; } // Commander: Showdown skips Tatsugiri inside Dondozo
      const ctx = Object.assign({}, ctx0, { me, ally: side.active[1 - i] });
      let acts = actionsFor(ctx, i, req).sort((a, b) => b.score - a.score);
      if (ord) acts = ordered(ord, i, acts, battle, side);
      if (wide) {
        const keep = acts.slice(0, 5);
        for (const x of acts) if (TACTICS.has(x.id) && x.score >= 24 && !keep.includes(x)) keep.push(x);
        for (const x of acts) if (x.gain > SETUP.least && !keep.includes(x)) keep.push(x);
        // with a setup beside it, the partner's Fake Out and Follow Me are always looked at
        const mate = side.active[1 - i];
        if (alive(mate) && mate.moveSlots.some(q => isSetup(battle.dex.moves.get(q.id)))) for (const x of acts) if (coversSetup(x) && !keep.includes(x)) keep.push(x);
        const prot = acts.find(a => PROTECT.has(a.id));
        if (prot && !keep.includes(prot)) keep.push(prot);
        const ar = req.active[i];
        if (!ar.trapped && !ar.maybeTrapped && !acts.some(a => a.kind === 'switch')) {
          const foes = ctx.foes.filter(alive);
          const sw = ctx.bench.map(p => ({ slot: i, kind: 'switch', target: p, score: matchup(battle, p, foes) * 40 + switchInValue(battle, p, foes) - 20 }))
            .sort((a, b) => b.score - a.score);
          if (sw.length) keep.push(sw[0]);
        } else { const s = acts.find(a => a.kind === 'switch'); if (s && !keep.includes(s)) keep.push(s); }
        acts = ord ? ordered(ord, i, keep, battle, side) : keep;
      } else acts = acts.slice(0, 7);
      per.push(acts);
    }
    const A = per[0], B = per[1] || [{ slot: 1, kind: 'pass', score: 0 }];
    const megaI = megaSlot(battle, side, req, ord);
    const pairs = [];
    for (const a of A) for (const b of B) {
      if (a.kind === 'switch' && b.kind === 'switch' && a.target === b.target) continue;
      let s = a.score + b.score;
      for (const x of a.dealt || []) for (const y of b.dealt || []) {
        if (x.t === y.t && !x.t.isAlly(side.active[0] || side.active[1])) {
          if (x.d >= x.t.hp || y.d >= x.t.hp) s -= Math.min(x.d, y.d) / x.t.maxhp * 60;
          else if (x.d + y.d >= x.t.hp) s += 35;
        }
      }
      s += setupCover(ctx0, side.active[0], a, b) + setupCover(ctx0, side.active[1], b, a);
      s += helped(side, a, b) + helped(side, b, a) - wasted(battle, a, b) - wasted(battle, b, a);
      pairs.push({ a, b, s, choice: pairChoice(side, req, a, b, megaI), megaI });
    }
    if (!pairs.length && ord && ord.only.some(Boolean)) return scoredPairs(battle, side, wide, Object.assign({}, ord, { only: [null, null] })); // never no choice at all
    return focusPairs(ord, pairs).sort((x, y) => y.s - x.s);
  }
  // Choice string of a pair of actions; megaI: the slot that Mega Evolves (-1 none; only if that slot uses a move).
  function pairChoice(side, req, a, b, megaI) {
    return [a, b].slice(0, req.active.length).map((x, i) => {
      if (x.kind === 'switch') return 'switch ' + switchIndex(side, x.target);
      return choiceString(x, i === megaI && x.kind === 'move' && !!(req.active[i] && req.active[i].canMegaEvo));
    }).join(', ');
  }
  // Value of an entry effect: Intimidate against physical attackers, weather setters (the team's weather back).
  function switchInValue(battle, p, foes) {
    let v = 0;
    const W = WX_SET_AB[p.ability]; // by ability on entry (a Mega Stone holder sets it only after Mega Evolving)
    if (W && battle.field.weather !== W) v += 12 * Math.max(-1, Math.min(2, weatherSwing(battle, p.side, W)));
    if (p.ability === 'intimidate') {
      for (const f of foes) {
        if (f.hasAbility(['clearbody', 'whitesmoke', 'fullmetalbody', 'hypercutter', 'innerfocus', 'owntempo', 'oblivious', 'scrappy', 'guarddog'])) continue;
        if (f.hasAbility(['defiant', 'competitive'])) { v -= 8; continue; }
        const phys = f.moveSlots.some(s => { const m = battle.dex.moves.get(s.id); return m.category === 'Physical' && m.basePower >= 60; });
        if (phys) v += 10;
      }
    }
    return v;
  }

  function chooseMoves(battle, side, rnd, opts) {
    if (opts && opts.mode === 'search') return searchMoves(battle, side, rnd, opts);
    const hide = opts && opts.hide !== undefined ? opts.hide : 1;
    if (hide) return withBack(battle, side, scenarios(battle, side, hide)[0].back, () => chooseMoves(battle, side, rnd, Object.assign({}, opts, { hide: 0 })));
    const req = side.activeRequest;
    const ord = ordersNow(battle, side), ctx0 = benchFor(ord, context(battle, side));
    const per = [];
    for (let i = 0; i < req.active.length; i++) {
      const me = side.active[i];
      if (!alive(me) || req.active[i].commanding || me.volatiles.commanding) { per.push([{ slot: i, kind: 'pass', score: 0 }]); continue; } // Commander: Showdown skips Tatsugiri inside Dondozo
      const ctx = Object.assign({}, ctx0, { me, ally: side.active[1 - i] });
      const all = actionsFor(ctx, i, req).sort((a, b) => b.score - a.score);
      per.push((ord ? ordered(ord, i, all, battle, side) : all).slice(0, 7));
    }
    // joint scoring
    const pairs = [];
    const A = per[0], B = per[1] || [{ slot: 1, kind: 'pass', score: 0 }];
    for (const a of A) for (const b of B) {
      if (a.kind === 'switch' && b.kind === 'switch' && a.target === b.target) continue;
      let s = a.score + b.score;
      // do not waste a second attack on a target the first already KOs
      for (const x of a.dealt || []) for (const y of b.dealt || []) {
        if (x.t === y.t && !x.t.isAlly(side.active[0] || side.active[1])) {
          if (x.d >= x.t.hp || y.d >= x.t.hp) s -= Math.min(x.d, y.d) / x.t.maxhp * 60;
          else if (x.d + y.d >= x.t.hp) s += 35; // double target for the KO
        }
      }
      s += setupCover(ctx0, side.active[0], a, b) + setupCover(ctx0, side.active[1], b, a);
      s += helped(side, a, b) + helped(side, b, a) - wasted(battle, a, b) - wasted(battle, b, a);
      pairs.push({ a, b, s });
    }
    const pick = softmaxPick(focusPairs(ord, pairs), p => p.s, (opts && opts.temperature) || 9, rnd);
    // mega: the slot that gains from it (megaSlot), if that slot uses a move
    return pairChoice(side, req, pick.a, pick.b, megaSlot(battle, side, req, ord));
  }

  // ---------- search AI (version 2) ----------
  // For the turn to play, each side gets a short list of candidate pairs of actions (the best of the heuristic,
  // plus Protect and a switch for each slot). Every pair of candidates of the two sides is played for real on a
  // copy of the battle (Showdown engine, new random seed, same seed for every cell of the turn), forced switches
  // included, optionally followed by more turns played with the quick heuristic (depth). The position reached is
  // scored by evaluate(), which also looks further ahead with a damage race. The table of results is solved as a
  // simultaneous-move zero-sum game (regret matching) and the choice is drawn from the resulting mixed strategy:
  // that is what makes it Protect when the foe will hit, attack into a predictable Protect less often, etc.
  // The idea (candidates x replies table, engine stepping, regret matching) follows the search of the mikumiku bot
  // described by its author; the code is ours.
  const SEARCH_DEFAULTS = { mode: 'search', depth: 1, race: 2, width: 5, iters: 400, seeds: 1, alive: 0.35, blend: 0.65, plan: 1, roles: 1, hide: 1, setup: SETUP.value };

  function snapshotJSON(battle) {
    const keep = battle.__vgcSearch;
    delete battle.__vgcSearch;
    let j;
    try { j = battle.toJSON(); } finally { if (keep) battle.__vgcSearch = keep; }
    j.log = []; j.inputLog = []; j.messageLog = [];
    return JSON.stringify(j);
  }
  function cloneFrom(battle, json, seed) {
    const c = battle.constructor.fromJSON(json);
    c.prng = new battle.prng.constructor(seed);
    c.send = () => {};
    // a choice already sent by the other side this turn must not be seen by the search
    for (const s of c.sides) if (s.activeRequest) s.clearChoice();
    return c;
  }
  function safeChoose(c, side, choice) {
    let ok = false;
    try { ok = c.choose(side.id, choice); } catch (e) { ok = false; }
    if (!ok) { try { side.clearChoice(); side.autoChoose(); } catch (e) { /* engine will refuse */ } }
  }
  // Battle.choose plays the turn by itself as soon as the last side has chosen: usually there is nothing left to commit
  // (and allChoicesDone() already speaks of the next request, so its answer says nothing about the turn just played).
  function commit(c) {
    if (c.ended || !c.allChoicesDone()) return;
    try { c.commitChoices(); } catch (e) { if (!c.ended) throw e; }
  }
  // Forced switches of both sides with the quick choice, until a move request or the end.
  function settle(c, rnd) {
    for (let g = 0; g < 4 && !c.ended && c.requestState === 'switch'; g++) {
      for (const s of c.sides) {
        const r = s.activeRequest;
        if (!r || !r.forceSwitch || s.isChoiceDone()) continue; // the first side's choice may already have closed the request
        safeChoose(c, s, quickSwitches(c, s));
      }
      commit(c);
    }
  }
  function playTurn(c, choices, rnd) {
    c.sides.forEach((s, i) => { const r = s.activeRequest; if (r && !r.wait && !s.isChoiceDone()) safeChoose(c, s, choices[i]); });
    commit(c);
    settle(c, rnd);
  }
  function quickMoves(c, s) {
    const pairs = scoredPairs(c, s, false);
    return pairs.length ? pairs[0].choice : 'default';
  }
  function quickSwitches(c, s) {
    const req = s.activeRequest, foes = s.foe.active.filter(alive), used = new Set(), own = c.__sig;
    c.__sig = fieldSig(c);
    try { return req.forceSwitch.map(must => {
      if (!must) return 'pass';
      let best = null, bs = -1e9;
      for (const p of s.pokemon) {
        if (!alive(p) || p.isActive || used.has(p)) continue;
        const v = matchup(c, p, foes) * 50 + switchInValue(c, p, foes);
        if (v > bs) { bs = v; best = p; }
      }
      if (!best) return 'pass';
      used.add(best);
      return 'switch ' + switchIndex(s, best);
    }).join(', '); } finally { if (own === undefined) delete c.__sig; else c.__sig = own; }
  }

  // Score of the position for side 0, about -1..+1 (a won battle +-2).
  // Material now and after a damage race of `race` turns between the active Pokemon: every active Pokemon uses its
  // best move (simulator damage with the current boosts, abilities, items, weather, terrain, screens), in speed order
  // with Tailwind / Trick Room / paralysis / priority; asleep or frozen Pokemon do not move; KOs are removed.
  // ---------- the plan during the battle ----------
  // Who matters now, from the Pokemon still alive and their HP: for each side the finisher (it wins most duels, and what it
  // cannot beat a team-mate can remove), its obstacles, and who alone can remove one. Redone every turn, so when the finisher
  // falls or a foe shows its Mega the plan changes by itself. The plan chosen at team preview keeps an edge, but only in the
  // eyes of the side that chose it: the other side's table does not have it.
  // Returns, per side that looks, Map(whoKey -> weight in evaluate): the weights of the living average 1.
  const ROLE = { finisher: 0.4, only: 0.25, obstacle: 0.25, keep: 0.6 };
  function rolesNow(battle, si, mineLook, D) {
    const side = battle.sides[si], M = side.pokemon.filter(alive), Q = side.foe.pokemon.filter(alive);
    // the finisher is spared by setup and balance; offence spends its attackers while the speed is on its side (sparing them wasted
    // the last turn of Tailwind). A plan read from four fixed by the user gives the style only.
    const g = mineLook && GAME_PLAN.get(side), planned = g && (g.style === 'setup' || g.style === 'balance' && !g.read) && g.pKey;
    let best = null;
    M.forEach((p, i) => {
      let s = whoKey(p) === planned ? ROLE.keep : 0; const obs = [];
      Q.forEach((q, j) => {
        if (D[i][j] > 0) { s += D[i][j]; return; }
        const by = M.filter((x, k) => k !== i && D[k][j] > PLAN.answer);
        obs.push({ q, by }); s += by.length ? PLAN.remove * Math.max(...by.map(x => D[M.indexOf(x)][j])) : Math.min(-0.2, D[i][j]);
      });
      if (!best || s > best.s) best = { p, s, obs };
    });
    return best;
  }
  function duelsNow(battle) {
    const S = battle.sides.map(s => s.pokemon.filter(alive)), tr = battle.field.pseudoWeather.trickroom, slow = !!tr && (tr.duration || 1) > 2;
    const own = battle.__sig; battle.__sig = fieldSig(battle);
    try {
      return withMegas(battle, S[0].concat(S[1]), () => {
        battle.__sig = fieldSig(battle) + '|m';
        const hit = (p, q) => { const h = bestHit(battle, p, q); return { f: Math.min(2, h.dmg / Math.max(1, q.hp)), pr: h.pr, id: h.id, sash: q.hp === q.maxhp && (q.item === 'focussash' || q.ability === 'sturdy') }; };
        const spe = S.map(l => l.map(p => speedPlain(battle, p)));
        const A = S[0].map(p => S[1].map(q => hit(p, q))), B = S[1].map(q => S[0].map(p => hit(q, p)));
        const one = (a, b, x, y) => duel(a, b, a.pr !== b.pr ? a.pr > b.pr : slow ? x < y : x > y);
        return [S[0].map((p, i) => S[1].map((q, j) => one(A[i][j], B[j][i], spe[0][i], spe[1][j]))), S[1].map((q, j) => S[0].map((p, i) => one(B[j][i], A[i][j], spe[1][j], spe[0][i])))];
      });
    } finally { if (own === undefined) delete battle.__sig; else battle.__sig = own; }
  }
  // The plan of a side whose four were not chosen from a plan (fixed by the user or taken from its replays): read once, from its four
  // against the foes as this side knows them.
  function planOf(battle, side) {
    if (GAME_PLAN.has(side)) return GAME_PLAN.get(side);
    if (side.pokemon.length > 4 || !side.pokemon.every(alive) || !side.foe.pokemon.every(alive)) return null;
    const g = gamePlans(battle, side)[0], p = g ? Object.assign({}, g, { pKey: whoKey(side.pokemon[g.p]), read: true }) : null;
    GAME_PLAN.set(side, p);
    return p;
  }
  // The style in play now, for evaluate: a setup plan lasts while its Pokemon stands, an offence plan while there are two Pokemon
  // to use the speed; then the side plays as balance.
  function styleNow(battle, side) {
    const g = GAME_PLAN.get(side); if (!g) return null;
    const live = side.pokemon.filter(alive);
    if (g.style === 'setup') return live.some(p => whoKey(p) === g.pKey) ? { key: g.pKey } : null;
    return g.style === 'offence' && live.length > 1 ? { clock: STYLE.clock } : null;
  }
  function whoKey(p) { return p.side.n + p.set.species; } // one of each species per team; nicknames may repeat
  function planWeights(battle) {
    const D = duelsNow(battle), key = whoKey;
    return [0, 1].map(look => {
      const w = new Map(); w.style = styleNow(battle, battle.sides[look]);
      const add = (p, v) => w.set(key(p), w.get(key(p)) + v);
      for (const s of battle.sides) for (const p of s.pokemon) w.set(key(p), 1);
      for (const si of [0, 1]) {
        const g = rolesNow(battle, si, si === look, D[si]);
        if (!g) continue;
        add(g.p, ROLE.finisher);
        const only = new Set();
        for (const o of g.obs) { add(o.q, ROLE.obstacle); if (o.by.length === 1) only.add(o.by[0]); }
        for (const p of only) add(p, ROLE.only);
      }
      for (const s of battle.sides) {
        const l = s.pokemon.filter(alive), m = l.reduce((x, p) => x + w.get(key(p)), 0) / Math.max(1, l.length);
        for (const p of l) w.set(key(p), w.get(key(p)) / m);
      }
      return w;
    });
  }
  // With w.views (planWeights) the result is a pair, the position in the eyes of each side.
  function evaluate(b, race, w) {
    const views = w && w.views;
    const ALIVE = w && w.alive !== undefined ? w.alive : 0.35, BLEND = w && w.blend !== undefined ? w.blend : 0.65;
    if (b.ended) { const v = b.winner === b.sides[0].name ? 2 : b.winner === b.sides[1].name ? -2 : 0; return views ? [v, v] : v; }
    const PLAN = w && w.plan !== undefined ? w.plan : 1;
    // win conditions: weather, Tailwind, Trick Room turns left; the turns of speed count more for a side that plays offence
    const wxT = PLAN ? PLAN * weatherTerm(b) / 4 : 0, spT = PLAN ? PLAN * speedTerm(b) / 4 : 0, plan = wxT + spT;
    const planIn = W => W.style && W.style.clock ? wxT + spT * W.style.clock : plan;
    const hp = new Map();
    for (const s of b.sides) for (const p of s.pokemon) hp.set(p, alive(p) ? p.hp : 0);
    const material = (s, h, W) => s.pokemon.reduce((t, p) => t + (h.get(p) > 0 ? (W ? W.get(whoKey(p)) || 1 : 1) * (ALIVE + (1 - ALIVE) * h.get(p) / p.maxhp) : 0), 0);
    const diff = W => material(b.sides[0], hp, W) - material(b.sides[1], hp, W);
    const now = views ? views.map(diff) : diff();
    if (!race) return views ? now.map((v, i) => v / 4 + planIn(views[i])) : now / 4 + plan;
    const acts = b.sides[0].active.concat(b.sides[1].active).filter(alive);
    b.__sig = fieldSig(b);
    const plans = new Map();
    for (const a of acts) {
      const foes = a.side.foe.active.filter(alive);
      const opts = [];
      for (const slot of a.moveSlots) {
        const m = b.dex.moves.get(slot.id);
        if (m.category === 'Status' || slot.pp <= 0 || slot.disabled) continue;
        if (m.id === 'fakeout' && a.activeMoveActions > 0) continue;
        const pr = priorityOf(b, a, m);
        // Earthquake, Surf, Discharge... also hit the partner
        const mate = m.target === 'allAdjacent' ? a.side.active.find(q => alive(q) && q !== a) : null;
        const spread = isSpread(m, b, a) && foes.length + (mate ? 1 : 0) > 1;
        const targets = isSpread(m, b, a) ? [mate ? foes.concat([mate]) : foes] : foes.map(f => [f]);
        for (const t of targets) {
          const hits = t.map(f => {
            let d = estimate(b, a, f, m.id, spread) * accuracyOf(b, a, f, m);
            if (priorityBlocked(b, a, f, m)) d = 0;
            if (!spread && d > 0 && redirector(b, a, f, m)) d = 0; // Lightning Rod / Storm Drain on the field
            return { f, d, own: f === mate };
          });
          if (hits.some(x => x.d > 0 && !x.own)) opts.push({ pr, hits, fade: HP_POWER.has(m.id) }); // Dragon Energy, Eruption: weaker once hit
        }
      }
      plans.set(a, opts);
    }
    delete b.__sig;
    const tr = !!b.field.pseudoWeather.trickroom, fade = (a, o) => o.fade ? hp.get(a) / a.hp : 1;
    for (let t = 0; t < race; t++) {
      const order = acts.filter(a => hp.get(a) > 0).map(a => {
        let best = null, bv = 0;
        for (const o of plans.get(a)) {
          let v = 0;
          for (const x of o.hits) {
            const left = hp.get(x.f); if (left <= 0) continue;
            const full = x.d * fade(a, o), d = Math.min(full, left), u = d / x.f.maxhp + (full >= left ? 0.5 : 0);
            v += x.own ? -1.3 * u : u; // hitting the partner counts against
          }
          if (v > bv) { bv = v; best = o; }
        }
        return { a, o: best, spe: speedOf(a) };
      }).filter(x => x.o);
      order.sort((x, y) => (y.o.pr - x.o.pr) || (tr ? x.spe - y.spe : y.spe - x.spe));
      for (const { a, o } of order) {
        if (hp.get(a) <= 0) continue;
        if (a.status === 'slp' || a.status === 'frz') { if (t === 0) continue; }
        const k = (a.status === 'par' ? 0.875 : 1) * (a.volatiles.confusion ? 0.67 : 1) * fade(a, o); // may hit itself instead
        for (const x of o.hits) if (hp.get(x.f) > 0) hp.set(x.f, Math.max(0, hp.get(x.f) - x.d * k));
      }
      // end of turn: sandstorm, burn, poison, Salt Cure, Leech Seed, Leftovers / Black Sludge, Grassy Terrain
      for (const a of acts) {
        const h = hp.get(a);
        if (h > 0) hp.set(a, Math.max(0, Math.min(a.maxhp, h + residualOf(b, a))));
      }
    }
    // boosts last beyond these two turns: worth what they change against the foes left, if their user is still standing
    const SET = w && w.setup !== undefined ? w.setup : SETUP.value;
    const grown = []; // [who, value for side 0]
    if (SET) {
      b.__sig = fieldSig(b);
      for (const a of acts) if (hp.get(a) > 0) { const v = boostWorth(b, a); if (v) grown.push([whoKey(a), (a.side === b.sides[0] ? 1 : -1) * v * hp.get(a) / a.maxhp]); }
      delete b.__sig;
    }
    // a side that plays setup cares more for the boosts of its own finisher
    const grew = W => grown.reduce((t, [k, v]) => t + v * (W && W.style && W.style.key === k ? STYLE.keep : 1), 0);
    const end = (n, l, W) => ((1 - BLEND) * n + BLEND * l + SET * grew(W)) / 4 + (W ? planIn(W) : plan);
    return views ? views.map((W, i) => end(now[i], diff(W), W)) : end(now, diff());
  }

  // HP an active Pokemon gains (+) or loses (-) at the end of a turn, as the engine does it (Champions: Salt Cure 1/16,
  // 1/8 on Water / Steel): sandstorm 1/16 (not Rock / Ground / Steel, Sand Veil / Rush / Force, Overcoat, Safety
  // Goggles), burn 1/16, poison 1/8, bad poison by its stage, Poison Heal, Leech Seed 1/8, Leftovers and Grassy Terrain
  // (grounded) 1/16. Magic Guard takes no indirect damage.
  function residualOf(b, p) {
    const mh = p.baseMaxhp || p.maxhp, mg = p.hasAbility('magicguard');
    let v = 0;
    if (!mg && b.field.effectiveWeather() === 'sandstorm' && !p.hasType(['Rock', 'Ground', 'Steel'])
      && !p.hasAbility(['sandveil', 'sandrush', 'sandforce', 'overcoat']) && p.item !== 'safetygoggles') v -= mh / 16;
    if (p.status === 'psn' || p.status === 'tox') {
      if (p.hasAbility('poisonheal')) v += mh / 8;
      else if (!mg) v -= p.status === 'tox' ? mh * Math.min(15, ((p.statusState && p.statusState.stage) || 0) + 1) / 16 : mh / 8;
    } else if (p.status === 'brn' && !mg) v -= mh / (p.hasAbility('heatproof') ? 32 : 16);
    if (!mg && p.volatiles.saltcure) v -= mh / (p.hasType(['Water', 'Steel']) ? 8 : 16);
    if (!mg && p.volatiles.leechseed) v -= mh / 8;
    if (p.item === 'leftovers') v += mh / 16;
    if (b.field.isTerrain('grassyterrain') && p.isGrounded()) v += mh / 16;
    return Math.trunc(v);
  }

  // Regret matching on the table M (rows: side 0, columns: side 1, values for side 0). Returns the average strategies.
  function solve(M, iters) {
    const R = M.length, C = M[0].length;
    const rr = new Array(R).fill(0), rc = new Array(C).fill(0), sr = new Array(R).fill(0), sc = new Array(C).fill(0);
    const norm = (reg, n) => { let t = 0; const s = reg.map(x => { const v = Math.max(0, x); t += v; return v; }); return t > 0 ? s.map(x => x / t) : new Array(n).fill(1 / n); };
    for (let it = 0; it < iters; it++) {
      const pr = norm(rr, R), pc = norm(rc, C);
      const ur = M.map(row => row.reduce((t, v, j) => t + v * pc[j], 0));
      const uc = new Array(C).fill(0);
      for (let i = 0; i < R; i++) for (let j = 0; j < C; j++) uc[j] -= M[i][j] * pr[i];
      const vr = ur.reduce((t, v, i) => t + v * pr[i], 0), vc = uc.reduce((t, v, j) => t + v * pc[j], 0);
      for (let i = 0; i < R; i++) rr[i] = Math.max(0, rr[i] + ur[i] - vr); // regret matching+
      for (let j = 0; j < C; j++) rc[j] = Math.max(0, rc[j] + uc[j] - vc);
      const w = it + 1;
      for (let i = 0; i < R; i++) sr[i] += pr[i] * w;
      for (let j = 0; j < C; j++) sc[j] += pc[j] * w;
    }
    const tr = sr.reduce((a, b) => a + b, 0), tc = sc.reduce((a, b) => a + b, 0);
    return [sr.map(x => x / tr), sc.map(x => x / tc)];
  }
  function drawFrom(probs, rnd) {
    let r = rnd();
    for (let i = 0; i < probs.length; i++) { r -= probs[i]; if (r <= 0) return i; }
    return probs.length - 1;
  }
  function seedFrom(rnd) { return [1, 2, 3, 4].map(() => Math.floor(rnd() * 0x10000)); }

  const TACTICS = new Set(['taunt', 'encore', 'fakeout', 'followme', 'ragepowder', 'spotlight', 'disable', 'wideguard', 'quickguard']);
  // The foe's speed control ends with this turn and it is the foe that profits from it.
  function foeClockEnds(battle, side) {
    const tw = side.foe.sideConditions.tailwind, tr = battle.field.pseudoWeather.trickroom;
    if (tw && tw.duration === 1 && !side.sideConditions.tailwind) return true;
    if (!tr || tr.duration !== 1) return false;
    const avg = l => { const a = l.filter(alive); return a.reduce((t, p) => t + speedOf(p), 0) / Math.max(1, a.length); };
    return avg(side.active) > avg(side.foe.active);
  }
  // How much better the best Pokemon of the bench would stand against the foes on the field than the one in slot i.
  const SWITCH_NEED = 0.25;
  function switchNeed(battle, side, i) {
    const p = side.active[i], foes = side.foe.active.filter(alive), bench = side.pokemon.filter(q => alive(q) && !q.isActive);
    if (!alive(p) || !bench.length || !foes.length) return -9;
    return Math.max(...bench.map(q => matchup(battle, q, foes) + switchInValue(battle, q, foes) / 40)) - matchup(battle, p, foes);
  }
  function candidatesOf(battle, side, width, ord) {
    // setups come on top of the other candidates (grow, below), never in their place
    const all = scoredPairs(battle, side, true, ord), calm = all.filter(p => !(p.a.gain > SETUP.least) && !(p.b.gain > SETUP.least));
    const pairs = calm.length ? calm : all;
    const out = [], seen = new Set();
    const add = p => { if (p && !seen.has(p.choice) && out.length < width) { seen.add(p.choice); out.push(p.choice); } };
    const top = pairs.slice(0, Math.max(3, width - 4));
    top.slice(0, 2).forEach(add);
    // the team's plan (Tailwind, Trick Room, its weather...) is always tried when the quick scores say it helps
    add(pairs.find(p => [p.a, p.b].some(x => x && PLAN_MOVES.has(x.id) && x.score > 0)));
    top.slice(2).forEach(add);
    // tactical answers, only when their own score says the moment is right (beyond width: they are rare): denying a move
    // (Taunt, Encore, Fake Out), covering the partner (Follow Me), alone or with the partner on Protect; both on Protect
    // when a Tailwind or Trick Room of the foe is about to run out
    const extra = [], tac = x => x && TACTICS.has(x.id) && x.score >= 24;
    const put = p => { if (p && !seen.has(p.choice) && extra.length < 4) { seen.add(p.choice); extra.push(p.choice); } };
    const guard = x => x && PROTECT.has(x.id) && x.score >= 28;
    // each tactical move once with the partner's best action, then once with the partner on Protect if it is in danger
    for (const safe of [false, true]) {
      const done = new Set();
      for (const p of pairs) for (const [x, y] of [[p.a, p.b], [p.b, p.a]]) {
        if (!tac(x) || done.has(x.slot + x.id) || (safe ? !guard(y) : PROTECT.has(y.id))) continue;
        done.add(x.slot + x.id); put(p);
      }
    }
    // a setup that is worth it is always tried, with the partner's best action and with each cover (Fake Out, Follow Me):
    // the table decides whether the turn is free (the quick scores cannot see it)
    const grow = [];
    for (const i of [0, 1]) {
      const of = p => i ? [p.b, p.a] : [p.a, p.b], mine = all.filter(p => of(p)[0].gain > SETUP.least);
      for (const p of [mine.find(p => of(p)[1].kind !== 'switch' && !PROTECT.has(of(p)[1].id)), mine.find(p => of(p)[1].id === 'fakeout' && of(p)[1].score > 0), mine.find(p => REDIRECT_MOVES.has(of(p)[1].id))]) if (p && !grow.includes(p.choice)) grow.push(p.choice);
    }
    if (foeClockEnds(battle, side)) put(pairs.find(p => PROTECT.has(p.a.id) && PROTECT.has(p.b.id) && p.a.score > 5 && p.b.score > 5));
    // one of each kind the opponent must reckon with: Protect in each slot, a switch in each slot. The slot in the worse
    // match-up comes first (Sneasler after Salamence's Intimidate), wherever it stands; the other one's switch is tried
    // too, beyond width, when somebody on the bench would do better
    const need = [0, 1].map(i => switchNeed(battle, side, i)), order = need[1] > need[0] ? [1, 0] : [0, 1];
    const leave = i => pairs.find(p => (i ? p.b : p.a).kind === 'switch');
    for (const i of order) { add(pairs.find(p => PROTECT.has((i ? p.b : p.a).id))); add(leave(i)); }
    pairs.forEach(add);
    // Protect is always tried in both slots, beyond width too: without it every candidate may hold the same attack, and the
    // table cannot answer a foe that is about to Protect (Sneasler's Close Combat into Heatran). Not right after a Protect.
    for (const i of order) {
      const p = side.active[i] && !side.active[i].volatiles.stall && pairs.find(q => PROTECT.has((i ? q.b : q.a).id));
      if (p && !seen.has(p.choice)) { seen.add(p.choice); out.push(p.choice); }
    }
    for (const i of order) { const p = need[i] > SWITCH_NEED && leave(i); if (p && !seen.has(p.choice)) { seen.add(p.choice); out.push(p.choice); } }
    out.push(...extra.concat(grow).filter((c, i, l) => !out.includes(c) && l.indexOf(c) === i));
    grow.forEach(c => seen.add(c));
    // a hit that a foe's Lightning Rod / Storm Drain would pull only while it stays in its base form: the foe's Mega
    // Evolution would open it, so it is tried too (the foe's table then sees what Mega Evolving costs it)
    const open = pairs.find(p => (p.a && p.a.pib) || (p.b && p.b.pib));
    if (open && !seen.has(open.choice)) { seen.add(open.choice); out.push(open.choice); }
    // Mega Evolution is a choice too: the two best candidates are also tried with the other Mega options (no Mega, or
    // the other slot), so the table weighs the base form's ability (Lightning Rod...) against the Mega's stats
    const req = side.activeRequest;
    const can = [0, 1].filter(i => i < req.active.length && req.active[i] && req.active[i].canMegaEvo && !req.active[i].commanding);
    if (can.length) {
      let extra = 0;
      for (const ch of out.slice(0, 2)) {
        const p = all.find(q => q.choice === ch);
        if (!p) continue;
        for (const m of [-1].concat(can)) {
          if (m === p.megaI || extra >= 3) continue;
          if (ord && (m >= 0 && ord.mega[m] === 'no' || ord.mega.includes('must'))) continue; // the note decides
          const v = pairChoice(side, req, p.a, p.b, m);
          if (!seen.has(v)) { seen.add(v); out.push(v); extra++; }
        }
      }
    }
    return out.length ? out : ['default'];
  }

  // ---------- the foe's back: what a player does not know ----------
  // After team preview a player knows the six sets, who has come in and how many are left, not who is still in the back. The
  // AI guesses it as a player does. Two things told the back of real players apart (315 team previews of public replays,
  // README "I back dell'avversario"): a team nearly always brings one Mega Stone, not none and rarely two; and each Pokemon
  // is brought more often when the foe's plans against my team use it (gamePlans from its side, open team sheets only).
  // The Mega, Tailwind and Trick Room seen in the game make some of those plans more likely. The guess is a weak one also
  // for good players (right one time in three), so the search plays the likeliest few, never one alone.
  const HIDE = { max: 3, none: -0.8, two: -1.1, plan: 0.5, temp: 1, mega: 3, speed: 2 };
  const PRIORS = new Map(); // "team A # team B" -> per side, its plans against the other: { sub, mega, speed, s }
  const setIndex = p => p.side.team.indexOf(p.set);
  const wasSeen = p => p.isActive || p.previouslySwitchedIn > 0;
  function foePlans(battle) {
    const sets = battle.sides.map(s => s.team), key = sets.map(x => x.map(setKey).join('/')).join('#');
    let P = PRIORS.get(key);
    if (P) return P;
    const b = new battle.constructor({ formatid: battle.format.id, seed: [1, 2, 3, 4] });
    b.send = () => {};
    b.setPlayer('p1', { name: 'A', team: sets[0] }); b.setPlayer('p2', { name: 'B', team: sets[1] });
    P = b.sides.map(s => gamePlans(b, s).map(p => ({ sub: p.sub, mega: p.mega, speed: p.speed, s: p.s })));
    if (PRIORS.size > 50) PRIORS.clear();
    PRIORS.set(key, P);
    return P;
  }
  // The fours the foe of `side` may have, likeliest first: [{ back: indexes in the foe's team of those not seen yet, w }], w sum 1.
  // null: nothing to guess (all seen, or no choice left).
  function foeBacks(battle, side, uniform) {
    const foe = side.foe, hidden = foe.pokemon.filter(p => !wasSeen(p)).length;
    if (!hidden) return null;
    const seen = foe.pokemon.filter(wasSeen).map(setIndex), rest = foe.team.map((x, i) => i).filter(i => !seen.includes(i));
    if (rest.length <= hidden || seen.includes(-1)) return null;
    const out = combos(rest.length, hidden).map(c => ({ back: c.map(k => rest[k]), w: 1 }));
    if (!uniform) {
      const used = id => foe.pokemon.some(p => wasSeen(p) && p.moveSlots.some(m => m.id === id && m.used));
      const mega = foe.pokemon.find(p => p.species.isMega), mi = mega ? setIndex(mega) : -1;
      const all = foePlans(battle)[battle.sides.indexOf(foe)], fit = all.filter(p => seen.every(i => p.sub.includes(i))), plans = fit.length ? fit : all;
      const top = Math.max(...plans.map(p => p.s)), use = foe.team.map(() => 0);
      let sum = 0;
      for (const p of plans) {
        let w = Math.exp((p.s - top) / HIDE.temp);
        if (mega) w *= p.mega === mi ? HIDE.mega : 1 / HIDE.mega;
        for (const v of ['tailwind', 'trickroom']) if (used(v)) w *= p.speed === v ? HIDE.speed : 1 / HIDE.speed;
        sum += w;
        for (const i of p.sub) use[i] += w;
      }
      const stone = foe.team.map(x => battle.dex.items.get(x.item).megaStone ? 1 : 0);
      for (const o of out) {
        const n = seen.concat(o.back).reduce((t, i) => t + stone[i], 0);
        o.w = Math.exp((n === 0 ? HIDE.none : n > 1 ? HIDE.two : 0) + HIDE.plan * o.back.reduce((t, i) => t + use[i], 0) / sum);
      }
      const tot = out.reduce((t, o) => t + o.w, 0);
      for (const o of out) o.w /= tot;
    } else for (const o of out) o.w = 1 / out.length;
    return out.sort((a, b) => b.w - a.w);
  }
  // One Mega Evolution per side: after it nobody else can, a guessed Pokemon included.
  const canStill = s => !s.pokemon.some(p => p.species.isMega);
  const stoneOf = (battle, q) => { try { return battle.actions.canMegaEvo(q); } catch (e) { return false; } };
  // Runs fn with the guessed Pokemon in the places of the foe's unseen ones (fresh, as they are), then puts the real ones back.
  const GUESSED = new WeakMap(); // side -> Map(index in the team -> Pokemon made for the guess)
  function withBack(battle, side, back, fn) {
    if (!back) return fn();
    const foe = side.foe, real = foe.pokemon.slice();
    let made = GUESSED.get(foe);
    if (!made) GUESSED.set(foe, made = new Map());
    let k = 0;
    try {
      real.forEach((p, i) => {
        if (wasSeen(p)) return;
        const id = back[k++];
        let q = made.get(id);
        if (!q) {
          const prng = battle.prng; // the constructor draws the gender
          battle.prng = new prng.constructor([1, 2, 3, 4]);
          try { q = new p.constructor(foe.team[id], foe); } finally { battle.prng = prng; }
          made.set(id, q);
        }
        q.position = i; q.canMegaEvo = canStill(foe) ? stoneOf(battle, q) : false; foe.pokemon[i] = q;
      });
      return fn();
    } finally { real.forEach((p, i) => { foe.pokemon[i] = p; }); }
  }
  // The scenarios the search plays: the likeliest fours with their weights, or [{ back: null, w: 1 }] when all is known.
  // The four chosen by the user in "Scelta lead" are hidden like the AI's own (user's decision, 27/12/2026).
  function scenarios(battle, side, hide) {
    const l = hide ? foeBacks(battle, side, hide === 'uniform') : null;
    if (!l) return [{ back: null, w: 1 }];
    // the last one makes sure that every Pokemon that may be there is in some scenario
    const top = l.slice(0, HIDE.max - 1), has = i => top.some(x => x.back.includes(i)), missing = [...new Set(l.flatMap(x => x.back))].filter(i => !has(i));
    const last = l.slice(HIDE.max - 1).find(x => missing.every(i => x.back.includes(i))) || l[HIDE.max - 1];
    if (last) top.push(last);
    const sum = top.reduce((t, x) => t + x.w, 0);
    return top.map(x => ({ back: x.back, w: x.w / sum }));
  }
  // One strategy of mine against a foe that knows its own back: Ms[k][i][j] = my value of my i against its j in scenario k.
  function solveHidden(Ms, ws, iters) {
    const R = Ms[0].length, norm = reg => { let t = 0; const s = reg.map(x => { const v = Math.max(0, x); t += v; return v; }); return t > 0 ? s.map(x => x / t) : reg.map(() => 1 / reg.length); };
    const rr = new Array(R).fill(0), sr = new Array(R).fill(0), rc = Ms.map(M => new Array(M[0].length).fill(0)), sc = rc.map(x => x.slice());
    for (let it = 0; it < iters; it++) {
      const pr = norm(rr), ur = new Array(R).fill(0);
      Ms.forEach((M, k) => {
        const pc = norm(rc[k]), uc = pc.map((x, j) => -M.reduce((t, row, i) => t + row[j] * pr[i], 0));
        M.forEach((row, i) => { ur[i] += ws[k] * row.reduce((t, v, j) => t + v * pc[j], 0); });
        const vc = uc.reduce((t, v, j) => t + v * pc[j], 0);
        for (let j = 0; j < pc.length; j++) { rc[k][j] = Math.max(0, rc[k][j] + uc[j] - vc); sc[k][j] += pc[j] * (it + 1); }
      });
      const vr = ur.reduce((t, v, i) => t + v * pr[i], 0);
      for (let i = 0; i < R; i++) { rr[i] = Math.max(0, rr[i] + ur[i] - vr); sr[i] += pr[i] * (it + 1); }
    }
    const share = l => { const t = l.reduce((a, b) => a + b, 0); return l.map(x => x / t); };
    return [share(sr), sc.map(share)];
  }
  // planWeights in the eyes of `side`, averaged over the scenarios.
  function planWeightsIn(battle, side, sc) {
    withBack(battle, side, sc[0].back, () => planOf(battle, side));
    const si = battle.sides.indexOf(side), W = sc.map(x => withBack(battle, side, x.back, () => planWeights(battle)[si])), out = new Map();
    out.style = W[0].style;
    for (const w of W) for (const k of w.keys()) if (!out.has(k)) out.set(k, W.reduce((t, x, i) => t + sc[i].w * (x.has(k) ? x.get(k) : 1), 0));
    return out;
  }
  // The turn as `side` sees it. The foe's back is guessed (scenarios) and so is what it means to Mega Evolve. The scenarios
  // play differently only where an unseen Pokemon comes in: every other cell is played once and scored in each of them.
  function hiddenTable(battle, side, sc, rnd, opts, ord) {
    const si = battle.sides.indexOf(side), sign = si ? -1 : 1, foe = side.foe;
    const w = opts.roles ? Object.assign({}, opts, { views: [orderWeights(ord, planWeightsIn(battle, side, sc))] }) : opts, val = c => { const v = evaluate(c, opts.race, w); return sign * (opts.roles ? v[0] : v); };
    const ask = s => (s.activeRequest && !s.activeRequest.wait && !s.activeRequest.forceSwitch) ? candidatesOf(battle, s, opts.width, s === side ? ord : null) : [null];
    // The foe does not know the note: it prepares for everything I could do, so the table also has the rows without orders and only my
    // own choice keeps to them. With the ordered rows alone it would play as if it had read them.
    const kept = withBack(battle, side, sc[0].back, () => ask(side)), free = ord ? withBack(battle, side, sc[0].back, () => candidatesOf(battle, side, opts.width)) : kept;
    const bound = ord && !(kept.length === free.length && kept.every(c => free.includes(c)));
    const mine = bound ? free.concat(kept.filter(c => !free.includes(c))) : kept, secret = MEGA_PLAN.has(foe), plan = MEGA_PLAN.get(foe);
    let S;
    MEGA_PLAN.delete(foe);
    try { S = sc.map(x => withBack(battle, side, x.back, () => ({ foe: ask(foe), json: snapshotJSON(battle), now: val(battle) }))); } finally { if (secret) MEGA_PLAN.set(foe, plan); }
    const seeds = []; for (let k = 0; k < opts.seeds; k++) seeds.push(seedFrom(rnd));
    const play = (k, m, f) => {
      const tot = sc.map(() => 0); let n = 0, came = false;
      for (const seed of seeds) {
        const c = cloneFrom(battle, S[k].json, seed);
        try {
          playTurn(c, si ? [f, m] : [m, f], rnd);
          for (let d = 1; d < opts.depth && !c.ended && c.requestState === 'move'; d++) playTurn(c, c.sides.map(x => quickMoves(c, x)), rnd);
          const other = c.sides[1 - si], back = sc[k].back ? sc[k].back.map(i => foe.team[i]) : [];
          if (other.pokemon.some(p => p.previouslySwitchedIn > 0 && back.some(x => x.species === p.set.species))) came = true;
          const v = val(c);
          sc.forEach((x, q) => { tot[q] += q === k || came || c.ended ? v : val(withGuess(c, other, x.back.map(i => foe.team[i]))); });
          n++;
        } catch (e) { /* counted below */ }
      }
      return { v: tot.map(x => x / n), n, came };
    };
    const first = mine.map(m => S[0].foe.map(f => play(0, m, f)));
    const Ms = S.map((s, k) => mine.map((m, i) => s.foe.map(f => {
      const j = S[0].foe.indexOf(f), a = j >= 0 && (k === 0 || !first[i][j].came) ? first[i][j] : play(k, m, f);
      return a.n ? a.v[k] : s.now; // a cell the engine could not play is worth what the position is worth now
    })));
    let [mix, foeMix] = solveHidden(bound ? Ms.map(M => M.slice(0, free.length)) : Ms, sc.map(x => x.w), opts.iters);
    if (bound) {
      const v = mine.map((c, i) => kept.includes(c) ? sc.reduce((t, x, k) => t + x.w * foeMix[k].reduce((u, q, j) => u + q * Ms[k][i][j], 0), 0) : -Infinity), top = Math.max(...v);
      const e = v.map(x => Math.exp((x - top) / ORDER_TEMP)), sum = e.reduce((t, x) => t + x, 0);
      mix = e.map(x => x / sum);
    }
    const cands = si ? [S[0].foe, mine] : [mine, S[0].foe], strat = si ? [foeMix[0], mix] : [mix, foeMix[0]];
    return { cands, strat, sc, Ms };
  }
  // On a copy of the battle: other fresh Pokemon in the places of those that never came in.
  function withGuess(c, foe, sets) {
    let k = 0;
    foe.pokemon.forEach((p, i) => {
      if (wasSeen(p)) return;
      const prng = c.prng; c.prng = new prng.constructor([1, 2, 3, 4]);
      try { const q = new p.constructor(sets[k++], foe); q.position = i; if (!canStill(foe)) q.canMegaEvo = false; foe.pokemon[i] = q; } finally { c.prng = prng; }
    });
    return c;
  }

  // Table of the turn for both sides; cached on the battle, so the second side to choose reads the same table.
  function turnTable(battle, rnd, opts) {
    ownCache(battle);
    // the key does not change when the first side sends its choice (inputLog does): the second side reads the
    // table made before any choice of the turn, so it never sees the other side's choice
    // (the options are part of the key: two sides with different settings each make their own table)
    const key = battle.turn + '|' + battle.requestState + '|' + battle.log.length + '|' + [opts.depth, opts.race, opts.width, opts.iters, opts.seeds, opts.alive, opts.blend, opts.plan, opts.roles, opts.setup].join(',');
    const cache = battle.__vgcSearch;
    if (cache && cache.key === key) return cache;
    const width = opts.width;
    const cands = battle.sides.map(s => (s.activeRequest && !s.activeRequest.wait && !s.activeRequest.forceSwitch) ? candidatesOf(battle, s, width) : [null]);
    const json = snapshotJSON(battle);
    const seeds = [];
    for (let k = 0; k < opts.seeds; k++) seeds.push(seedFrom(rnd));
    if (opts.roles) battle.sides.forEach(s => planOf(battle, s));
    const views = opts.roles ? planWeights(battle) : null, w = views ? Object.assign({}, opts, { views }) : opts;
    const cells = cands[0].map(c0 => cands[1].map(c1 => {
      let tot = [0, 0], bad = 0;
      for (const seed of seeds) {
        const c = cloneFrom(battle, json, seed);
        try {
          playTurn(c, [c0, c1], rnd);
          for (let d = 1; d < opts.depth && !c.ended && c.requestState === 'move'; d++) playTurn(c, c.sides.map(s => quickMoves(c, s)), rnd);
          const v = evaluate(c, opts.race, w);
          tot = views ? [tot[0] + v[0], tot[1] + v[1]] : [tot[0] + v, tot[1] + v];
        } catch (e) { bad++; }
      }
      return bad < seeds.length ? tot.map(v => v / (seeds.length - bad)) : null;
    }));
    // a cell the engine could not play is worth what the position is worth now, never a free 0
    if (cells.some(l => l.includes(null))) { const v = evaluate(battle, opts.race, w), now = views ? v : [v, v]; cells.forEach(l => l.forEach((x, j) => { if (x === null) l[j] = now; })); }
    // each side solves the table as it sees it (the two differ only in the plan each one chose for itself)
    const M = cells.map(l => l.map(v => v[0]));
    const strat = views ? [solve(M, opts.iters)[0], solve(cells.map(l => l.map(v => v[1])), opts.iters)[1]] : solve(M, opts.iters);
    const t = { key, cands, M, strat };
    battle.__vgcSearch = t;
    return t;
  }

  function searchMoves(battle, side, rnd, opts) {
    opts = Object.assign({}, SEARCH_DEFAULTS, opts);
    ownCache(battle);
    const sc = scenarios(battle, side, opts.hide), ord = ordersNow(battle, side);
    const known = !ord && (!opts.hide || (!sc[0].back && !side.foe.pokemon.some(p => alive(p) && megaOf(battle, p)))); // the orders are not for the shared table: the foe reads it too
    // the table shared by both sides knows everything: it serves when nothing of the foe is hidden from me, its Mega included
    const t = known ? turnTable(battle, rnd, opts) : hiddenTable(battle, side, sc, rnd, opts, ord);
    const si = battle.sides.indexOf(side);
    const list = t.cands[si];
    if (!list || list[0] === null) return chooseMoves(battle, side, rnd, { mode: 'heuristic', hide: opts.hide });
    return list[drawFrom(t.strat[si], rnd)];
  }

  // Forced switches: each candidate replacement is played on a copy (the other side's switches with the quick
  // choice, entry abilities such as Intimidate included) and the position is scored with evaluate().
  function searchSwitches(battle, side, rnd, opts) {
    opts = Object.assign({}, SEARCH_DEFAULTS, opts);
    const req = side.activeRequest;
    const bench = side.pokemon.filter(p => alive(p) && !p.isActive);
    const slots = req.forceSwitch.map((m, i) => m ? i : -1).filter(i => i >= 0);
    if (!bench.length || !slots.length) return chooseSwitches(battle, side, rnd, { mode: 'heuristic', hide: opts.hide });
    const sc = scenarios(battle, side, opts.hide);
    let combos = [];
    if (slots.length === 1 || bench.length === 1) for (const p of bench) combos.push([p]);
    else for (const p of bench) for (const q of bench) if (p !== q) combos.push([p, q]);
    const ord = ordersNow(battle, side);
    if (ord) combos = orderedSwitches(ord, combos);
    if (combos.length <= 1) return chooseSwitches(battle, side, rnd, { mode: 'heuristic', hide: opts.hide });
    ownCache(battle);
    const si = battle.sides.indexOf(side), sign = si === 0 ? 1 : -1;
    const w = opts.roles ? Object.assign({}, opts, { views: [orderWeights(ord, planWeightsIn(battle, side, sc))] }) : opts;
    const seed = seedFrom(rnd), jsons = sc.map(x => withBack(battle, side, x.back, () => snapshotJSON(battle)));
    const strings = combos.map(cb => { let k = 0; return req.forceSwitch.map(m => m && cb[k] ? 'switch ' + switchIndex(side, cb[k++]) : 'pass').join(', '); });
    const one = (ch, json) => {
      const c = cloneFrom(battle, json, seed);
      try {
        const cs = c.sides[si], other = c.sides[1 - si];
        // after a pivot (Parting Shot, U-turn) the queue still holds the move the foe has chosen: a player does not know it
        c.queue.list = c.queue.list.filter(a => !a.pokemon || a.pokemon.side !== other || a.choice !== 'move');
        safeChoose(c, cs, ch);
        const r = other.activeRequest;
        if (r && !r.wait && r.forceSwitch && !other.isChoiceDone()) safeChoose(c, other, quickSwitches(c, other));
        commit(c);
        settle(c, rnd);
        const v = evaluate(c, opts.race, w);
        return sign * (opts.roles ? v[0] : v);
      } catch (e) { return -9; }
    };
    const vals = strings.map(ch => jsons.reduce((t, json, k) => t + sc[k].w * one(ch, json), 0));
    return strings[softmaxPick(strings.map((s, i) => i), i => vals[i] * 100, 2, rnd)];
  }

  function chooseSwitches(battle, side, rnd, opts) {
    if (opts && opts.mode === 'search') return searchSwitches(battle, side, rnd, opts);
    const hide = opts && opts.hide !== undefined ? opts.hide : 1;
    if (hide) return withBack(battle, side, scenarios(battle, side, hide)[0].back, () => chooseSwitches(battle, side, rnd, Object.assign({}, opts, { hide: 0 })));
    const req = side.activeRequest;
    const foes = side.foe.active.filter(alive);
    const used = new Set(), ord = ordersNow(battle, side);
    const parts = req.forceSwitch.map((must, i) => {
      if (!must) return 'pass';
      let cands = side.pokemon.filter((p, idx) => alive(p) && !p.isActive && idx >= req.active ? true : alive(p) && !p.isActive)
        .filter(p => !used.has(p));
      if (ord && cands.length) cands = orderedSwitches(ord, cands.map(p => [p])).map(c => c[0]);
      if (!cands.length) return 'pass';
      const pick = softmaxPick(cands, p => matchup(battle, p, foes) * 50 + switchInValue(battle, p, foes), 6, rnd);
      used.add(pick);
      return 'switch ' + switchIndex(side, pick);
    });
    return parts.join(', ');
  }

  // The other support jobs, each by the share of these foes it works on (0..1): Parting Shot (not on who is immune or profits), Encore on
  // who also uses status moves, Snarl and screens by the category of the foes' attacks, Wide Guard on spread moves, sleep on who can
  // sleep, Icy Wind and Electroweb on who is then outsped by one of mine.
  const JOBS = { parting: 0.25, encore: 0.15, snarl: 0.2, guard: 0.3, screen: 0.3, sleep: 0.3, slow: 0.3, most: 0.7 };
  function jobsValue(battle, p, foes) {
    const dm = id => battle.dex.moves.get(id), has = id => p.moveSlots.some(s => s.id === id);
    const share = f => foes.filter(f).length / Math.max(1, foes.length);
    const hits = (q, f) => q.moveSlots.some(s => { const m = dm(s.id); return m.category !== 'Status' && f(m); });
    const uses = (q, cat) => q.moveSlots.filter(s => { const m = dm(s.id); return m.category === cat && m.basePower >= 50; }).length;
    const main = q => uses(q, 'Physical') > uses(q, 'Special') ? 'Physical' : uses(q, 'Special') ? 'Special' : '';
    let v = 0;
    if (has('partingshot')) v += JOBS.parting * share(q => { const to = !statusFails(battle, p, q, dm('partingshot')) && partedBoosts(battle, p, q); return !!to && to.atk + to.spa < q.boosts.atk + q.boosts.spa; });
    if (has('encore')) v += JOBS.encore * share(q => !statusFails(battle, p, q, dm('encore')) && q.item !== 'mentalherb' && q.moveSlots.some(s => dm(s.id).category === 'Status' && !PROTECT.has(s.id)));
    if (has('snarl')) v += JOBS.snarl * share(q => main(q) === 'Special' && !q.hasAbility(DROP_BLOCK_AB) && !q.hasAbility(['defiant', 'competitive', 'soundproof']));
    if (has('wideguard')) v += JOBS.guard * share(q => hits(q, m => isSpread(m, battle, q)));
    if (has('reflect') || has('lightscreen')) v += JOBS.screen * share(q => main(q) === 'Physical' ? has('reflect') : main(q) === 'Special' && has('lightscreen'));
    const nap = p.moveSlots.map(s => dm(s.id)).filter(m => m.category === 'Status' && (m.status === 'slp' || m.volatileStatus === 'yawn'))[0];
    if (nap) v += JOBS.sleep * (nap.accuracy === true ? 1 : nap.accuracy / 100) * share(q => !statusBlocked(battle, p, q, nap));
    if (has('icywind') || has('electroweb')) {
      const mine = p.side.pokemon.map(q => q.storedStats.spe), k = 2 / 3;
      v += JOBS.slow * share(q => { const x = q.storedStats.spe * (q.item === 'choicescarf' ? 1.5 : 1); return !q.hasAbility(DROP_BLOCK_AB) && !q.hasAbility(['defiant', 'competitive']) && (has('icywind') || !q.hasType('Ground')) && mine.filter(y => y < x && y > x * k).length >= 2; });
    }
    return v;
  }
  // foes: count the other jobs too (choice of the four, not of the lead: two supports in front are nearly always a mistake).
  function supportValue(battle, p, foes) {
    let v = 0;
    for (const s of p.moveSlots) {
      if (s.id === 'fakeout') v += 0.35;
      if (s.id === 'tailwind' || s.id === 'trickroom') v += 0.35;
      if (REDIRECT_MOVES.has(s.id)) v += 0.3;
      if (s.id === 'helpinghand') v += 0.1;
    }
    // weather setters count through the team's plan (planBonus), not here
    if (['intimidate', 'psychicsurge', 'grassysurge', 'electricsurge', 'mistysurge'].includes(p.ability)) v += 0.25;
    if (p.item === 'focussash') v += 0.1;
    return foes ? Math.max(v, Math.min(JOBS.most, v + jobsValue(battle, p, foes))) : v;
  }

  // Plan of a team at team preview: for each Pokemon what it sets and what it gains, against the 6 foes.
  function previewInfo(battle, p, foes) {
    const has = id => p.moveSlots.some(s => s.id === id);
    const spe = q => q.storedStats.spe * (q.item === 'choicescarf' ? 1.5 : 1);
    const me = spe(p), fs = foes.map(spe);
    const ben = {};
    for (const W of WEATHERS) ben[W] = wxBenefit(battle, p, W);
    return {
      sets: weathersSetBy(battle, p), ben,
      tr: has('trickroom'), tw: has('tailwind'),
      // Trick Room: foes faster than p minus foes slower (-1..1); Tailwind: foes p outspeeds only with it (0..1)
      trGain: fs.reduce((t, f) => t + (f > me ? 1 : f < me ? -1 : 0), 0) / Math.max(1, fs.length),
      twGain: fs.filter(f => f >= me && f < 2 * me).length / Math.max(1, fs.length),
      helper: has('fakeout') || p.moveSlots.some(s => REDIRECT_MOVES.has(s.id)),
      perish: has('perishsong'), trap: TRAP_AB.includes(p.ability), veil: has('auroraveil'),
    };
  }
  // Bonus of a choice of 4 with its lead pair for the team's plans: the best plan fully, the next one at 30%.
  function planBonus(info, sub, lead) {
    const plans = [];
    for (const W of WEATHERS) {
      const setters = sub.filter(i => info[i].sets[W]);
      if (!setters.length) continue;
      let ben = 0;
      for (const i of sub) ben += info[i].ben[W] * (setters.length === 1 && setters[0] === i ? 0.5 : 1);
      if (ben < 0.6) continue;
      let v = 0.5 * Math.min(ben, 2.4);
      const leadSetter = lead.find(i => info[i].sets[W]);
      if (leadSetter !== undefined) {
        const partner = lead.find(i => i !== leadSetter);
        v += (info[leadSetter].sets[W] === 'ab' ? 0.25 : 0.1) + 0.3 * Math.max(0, Math.min(1, info[partner].ben[W]));
      }
      plans.push(v);
    }
    if (sub.some(i => info[i].tr)) {
      const g = sub.reduce((t, i) => t + info[i].trGain, 0);
      if (g > 0.5) {
        let v = 0.35 * Math.min(g, 3);
        const ls = lead.find(i => info[i].tr);
        if (ls !== undefined) v += 0.25 + (lead.some(i => i !== ls && (info[i].helper || info[i].tr)) ? 0.2 : 0);
        plans.push(v);
      }
    }
    if (sub.some(i => info[i].tw)) {
      const g = sub.reduce((t, i) => t + info[i].twGain, 0);
      if (g > 0.3) plans.push(0.3 * Math.min(g, 2.5) + (lead.some(i => info[i].tw) ? 0.2 : 0));
    }
    if (sub.some(i => info[i].sets.snowscape === 'ab') && sub.some(i => info[i].veil)) {
      plans.push(0.6 + (lead.some(i => info[i].sets.snowscape === 'ab') ? 0.25 : 0)); // Aurora Veil in snow
    }
    const trappers = sub.filter(i => info[i].trap);
    if (trappers.length && sub.some(i => info[i].perish)) {
      // perish trap: a trapper plus Perish Song, better with a second user that is not the trapper; lead them together
      const other = i => info[i].perish && !info[i].trap;
      let v = 0.6 + (sub.some(other) ? 0.35 : 0);
      if (lead.some(i => info[i].trap) && lead.some(i => info[i].perish) && lead.length === 2) v += lead.some(other) ? 0.45 : 0.2;
      plans.push(v);
    }
    plans.sort((a, b) => b - a);
    return (plans[0] || 0) + 0.3 * (plans[1] || 0);
  }
  function combos(n, k) {
    const out = [], cur = [];
    const rec = s => { if (cur.length === k) { out.push(cur.slice()); return; } for (let i = s; i < n; i++) { cur.push(i); rec(i + 1); cur.pop(); } };
    rec(0);
    return out;
  }

  // ---------- the game plan: how this team beats that one (README, "Piano partita") ----------
  // A win condition is a Pokemon that beats most of the foes once some conditions hold (Tailwind, Trick Room, my weather, its
  // Mega form); the foes that stop it are obstacles, each to be removed by a team-mate. No game is played: every pair of
  // Pokemon is compared by turns to KO and by who moves first, with the engine's damage. A plan is the four Pokemon in which
  // each one has a task, so an obstacle counts as removed only if who removes it is brought too.
  const STONE = { low: 0.5, high: 2.5, good: -0.2, bad: -0.35 }; // price (times PLAN.stone) of a stone that will not be used, by the mean duel of the base form
  const PLAN = { remove: 0.55, speed: 0.5, selfSet: 0.4, risk: 0.5, second: 0.3, support: 0.5, plans: 3, pairs: 8, veil: 2 / 3, perish: 1.2, stone: 0.4, cover: 0.25, answer: 0.2, both: 0.6 };
  // moves whose power falls with the user's HP: moving second they hit after the foe's blow
  const INTIM_PROOF = new Set(['clearbody', 'whitesmoke', 'fullmetalbody', 'hypercutter', 'innerfocus', 'owntempo', 'oblivious', 'scrappy', 'guarddog', 'defiant', 'competitive', 'mirrorarmor']);
  const HP_POWER = new Set(['dragonenergy', 'eruption', 'waterspout']);
  // Value of a duel for a, -1..1 (a win is worth less when it costs HP: the same Pokemon has more foes to beat): hit = damage of a on b, back = damage of b on a (fractions of HP), first = a moves first
  // Rolls against me: my hits count at their lowest, the foe's at their highest (estimates are the 92% roll).
  function duel(hit, back, first) {
    const turns = (h, k) => { const f = h.f * k; return f <= 0 ? 9 : Math.max(h.sash ? 2 : 1, Math.ceil(1 / f - 1e-9)); };
    const td = turns(back, 1.08), ta = turns(!first && HP_POWER.has(hit.id) ? Object.assign({}, hit, { f: hit.f * Math.max(0.1, 1 - back.f) }) : hit, 0.925);
    if (ta > 4 && td > 4) return 0;
    if (ta < td || (ta === td && first)) return (ta === 1 ? 1 : ta === 2 ? 0.75 : 0.4) * (1 - 0.5 * Math.min(1, back.f * (first ? ta - 1 : ta)));
    return td === 1 ? -1 : td === 2 ? -0.7 : -0.4;
  }
  // Damage and speeds of my six against the foe's six in each weather my team sets by ability, base and Mega forms.
  // The foes count as Megas; so does each of mine in the second table.
  function matchupTables(battle, side) {
    const mine = side.pokemon, foes = side.foe.pokemon, fd = battle.field, w0 = fd.weather;
    const setters = {}; // weather -> [{ i, mega: it takes the Mega form to set it }]
    for (const mega of [false, true]) mine.forEach((p, i) => {
      if (mega && !megaOf(battle, p)) return;
      const W = mega ? abilityWeather(battle, p) : WX_SET_AB[p.ability];
      if (W) (setters[W] = setters[W] || []).push({ i, mega });
    });
    const intim = foes.filter(q => q.ability === 'intimidate');
    const foeW = foes.map(f => withMegas(battle, [f], () => abilityWeather(battle, f)) || '');
    const table = () => {
      const hit = (p, q) => {
        const h = bestHit(battle, p, q), sash = q.item === 'focussash' || q.ability === 'sturdy';
        return { f: Math.min(2, h.dmg / q.maxhp), pr: h.pr, id: h.id, sash };
      };
      // Intimidate on the foe's side weakens my physical attackers, unless their ability or White Herb protects them
      const phys = h => h.id && battle.dex.moves.get(h.id).category === 'Physical';
      const scared = (p, q) => !INTIM_PROOF.has(p.ability) && p.item !== 'whiteherb' && p.item !== 'clearamulet' ? (intim.includes(q) ? 2 / 3 : intim.length ? 0.85 : 1) : 1;
      const mineHit = (p, q) => { const h = hit(p, q); if (phys(h)) h.f *= scared(p, q); return h; };
      return {
        // what the foe's best hit on p would do to a redirector of mine (null: it cannot be redirected)
        // (Follow Me, Rage Powder, or Lightning Rod / Storm Drain for a move of their type, which then does nothing)
        cover: mine.map(rd => {
          const ids = rd.moveSlots.map(s => s.id).filter(id => REDIRECT_MOVES.has(id)), type = REDIRECT[planAbility(battle, rd)];
          return !ids.length && !type ? null : mine.map(p => foes.map(q => {
            const h = bestHit(battle, q, p), m = h.id && battle.dex.moves.get(h.id);
            if (!m || rd === p) return null;
            if (type && SINGLE_TARGET.has(m.target) && !NO_REDIRECT_AB.includes(planAbility(battle, q)) && m.id !== 'snipeshot' && moveType(battle, q, m) === type) return 0;
            return ids.some(id => drawnBy(battle, id, q, m)) ? estimate(battle, q, rd, m.id, false) / rd.maxhp : null;
          }));
        }),
        out: mine.map(p => foes.map(q => mineHit(p, q))), in: mine.map(p => foes.map(q => hit(q, p))),
        spe: mine.map(p => speedPlain(battle, p)), foe: foes.map(q => speedPlain(battle, q)),
        // the same match-ups after one use of its setup move
        grow: mine.map(p => {
          const m = setupOf(battle, p); if (!m) return null;
          const b = setupBoosts(m), to = Object.assign({}, p.boosts), spe = speedPlain(battle, p);
          for (const k in b) to[k] = Math.max(-6, Math.min(6, to[k] + b[k]));
          const r = n => n >= 0 ? (2 + n) / 2 : 2 / (2 - n);
          return withBoosts(p, to, () => ({ out: foes.map(q => mineHit(p, q)), in: foes.map(q => hit(q, p)), spe: spe * r(to.spe) / r(p.isActive ? to.spe - (b.spe || 0) : 0) }));
        }),
      };
    };
    const T = {};
    try {
      for (const W of new Set([''].concat(Object.keys(setters), foeW))) {
        fd.weather = W;
        T[W] = [withNoMega(mine, () => withMegas(battle, foes, table)), withMegas(battle, mine.concat(foes), table)];
      }
    } finally { fd.weather = w0; }
    return { T, setters, foeW };
  }
  // ---------- the style of a four: setup, offence, balance (user, 25/12/2026) ----------
  // The same team plays differently from one match-up to the next, so the style belongs to the plan and its four, not to the team:
  // setup: one Pokemon boosts and wins, the others protect it (Fake Out, redirection, healing, Intimidate, screens);
  // offence: my Tailwind or Trick Room with at least two strong attackers that use it; balance: everything else.
  // turn: price of the turn spent; bare: how much more the foes' blows count when nobody covers that turn; keep, clock: in battle.
  const STYLE = { turn: 0.5, bare: 1.5, covered: 0.5, aid: 0.15, strong: 0.45, keep: 1.5, clock: 1.4 };
  const HEAL_ALLY = new Set(['healpulse', 'lifedew', 'pollenpuff', 'floralhealing', 'junglehealing', 'lunarblessing']);
  const setupOf = (battle, p) => /^choice|^assaultvest/.test(p.item) ? null : p.moveSlots.map(q => battle.dex.moves.get(q.id)).find(isSetup) || null;
  // What p does for a partner that sets up, 0..2. draws: share (0..1) of the foes whose best hit on the partner p draws away
  function aidOf(p, draws) {
    const has = f => p.moveSlots.some(q => f(q.id));
    return Math.min(2, (has(id => id === 'fakeout') ? 1 : 0) + (draws === undefined ? (has(id => REDIRECT_MOVES.has(id)) ? 1 : 0) : Math.min(1, 1.5 * draws)) + (has(id => HEAL_ALLY.has(id)) || p.ability === 'hospitality' ? 0.5 : 0)
      + (p.ability === 'intimidate' ? 0.5 : 0) + (has(id => id === 'reflect' || id === 'lightscreen' || id === 'auroraveil') ? 0.5 : 0));
  }
  // The best plans of a side, best first, one per finisher and speed control (or setup):
  // { p, mega, speed ''|tailwind|trickroom, setter, weather, wxSetter, sub, beats, obstacles: [{ foe, by }], open, second, s }
  // (indexes in the team; mega, veil (who uses Aurora Veil) and the setters are -1 when there is none; perish: a perish trap)
  // Species never brought to stay in their base form when they hold their Mega Stone, by the user's decision (25/12/2026) and against
  // the estimates (README, "La seconda Megapietra"). A Mega that the player's replays ask for stands.
  const MUST_MEGA = new Set(['floette']);
  const mustMega = (battle, p) => MUST_MEGA.has(toId(p.species.baseSpecies)) && !!megaOf(battle, p);
  // only: just the plans where this Pokemon Mega Evolves; like: just those with these conditions, { speed, setter, grow, weather,
  // wxSetter, veil } (-1 or '' = none)
  function gamePlans(battle, side, only, like) {
    const mine = side.pokemon, foes = side.foe.pokemon, n = mine.length, size = Math.min(4, n);
    const { T, setters, foeW } = matchupTables(battle, side);
    const megas = [-1].concat([...mine.keys()].filter(i => megaOf(battle, mine[i])));
    const has = (i, id) => mine[i].moveSlots.some(s => s.id === id);
    const traps = (i, mega) => TRAP_AB.includes(mine[i].ability) || (i === mega && TRAP_AB.includes(planAbility(battle, mine[i]))); // Gengar only as a Mega
    const foeTw = foes.some(q => q.moveSlots.some(s => s.id === 'tailwind'));
    const conds = [];
    for (const speed of ['', 'tailwind', 'trickroom']) for (const setter of speed ? [...mine.keys()].filter(i => has(i, speed)) : [-1]) {
      conds.push({ speed, setter, weather: '', wxSetter: -1, mega: null });
      if (!speed) for (const i of mine.keys()) if (setupOf(battle, mine[i])) conds.push({ speed, setter, weather: '', wxSetter: -1, mega: null, grow: i });
      for (const W of Object.keys(setters)) for (const x of setters[W]) {
        const c = { speed, setter, weather: W, wxSetter: x.i, mega: x.mega ? x.i : null };
        conds.push(c);
        // snow also opens Aurora Veil: my side takes 2/3 of the damage (doubles)
        if (W === 'snowscape' || W === 'snow') for (const v of mine.keys()) if (has(v, 'auroraveil')) conds.push(Object.assign({ veil: v }, c));
      }
    }
    const none = x => x === undefined ? -1 : x;
    const asked = like ? conds.filter(c => c.speed === like.speed && c.setter === like.setter && c.weather === like.weather && c.wxSetter === like.wxSetter
      && none(c.grow) === like.grow && none(c.veil) === like.veil) : conds;
    // A second Mega Stone is a Pokemon without an item that stays in its base form: worth the place only if that form does a job by
    // itself, by its ability on entry (Intimidate, weather) or by how it stands against these foes. Below STONE.bad the place is
    // wasted (README, "La seconda Megapietra"). Lightning Rod is no excuse: what it draws is already in the covers of the plan.
    const stone = mine.map((p, i) => {
      if (!megaOf(battle, p)) return 0;
      if (p.ability === 'intimidate' || WX_SET_AB[p.ability]) return STONE.low;
      const t = T[''][0], q = foes.reduce((x, y, j) => { const a = t.out[i][j], d = t.in[i][j]; return x + duel(a, d, a.pr !== d.pr ? a.pr > d.pr : t.spe[i] > t.foe[j]); }, 0) / Math.max(1, foes.length);
      return STONE.low + (STONE.high - STONE.low) * Math.max(0, Math.min(1, (STONE.good - q) / (STONE.good - STONE.bad)));
    });
    const sup = mine.map(p => supportValue(battle, p, foes)), subs = combos(n, size), best = new Map();
    // with only four left, another Mega already chosen (a replay of the player, the page's question) stands
    const chosen = n > size ? undefined : only !== undefined ? mine[only] : MEGA_PLAN.get(side);
    const must = [...mine.keys()].filter(i => mustMega(battle, mine[i]) && (!chosen || chosen === mine[i]));
    for (const c of asked) for (const mega of c.mega !== null ? [c.mega] : megas) {
      if (only !== undefined && mega !== only) continue;
      // The weather is not mine alone: a foe that sets another one fights in it, and the others may too. My setter keeps the
      // last word only if it sets the weather by ability and again when it Mega Evolves (Tyranitar).
      const holds = c.wxSetter >= 0 && c.wxSetter === mega && WX_SET_AB[mine[mega].ability] === c.weather;
      const others = [...new Set(foeW.filter(W => W && W !== c.weather))];
      const one = (i, j, W, tw) => {
        const t = T[W][i === mega ? 1 : 0], g = i === c.grow ? t.grow[i] : null, a = (g ? g.out : t.out[i])[j], d0 = (g ? g.in : t.in[i])[j], d = c.veil === undefined ? d0 : Object.assign({}, d0, { f: d0.f * PLAN.veil });
        const x = (g ? g.spe : t.spe[i]) * (c.speed === 'tailwind' ? 2 : 1), y = t.foe[j] * (tw ? 2 : 1);
        return duel(a, d, a.pr !== d.pr ? a.pr > d.pr : c.speed === 'trickroom' ? x < y : x > y);
      };
      const val = i => foes.map((q, j) => {
        const inW = W => foeTw ? (one(i, j, W, false) + one(i, j, W, true)) / 2 : one(i, j, W, false); // Tailwind of the foe
        if (!others.length) return inW(c.weather);
        const w = holds ? 0.8 : 0.5;
        if (foeW[j] && foeW[j] !== c.weather) return holds ? 0.8 * inW(c.weather) + 0.2 * inW(foeW[j]) : inW(foeW[j]);
        return w * inW(c.weather) + (1 - w) * others.reduce((t, W) => t + inW(W), 0) / others.length;
      });
      const D = mine.map((p, i) => val(i)), base = T[c.weather || ''];
      const hurts = (i, j) => { const t = T[foeW[j] || c.weather || ''][i === mega ? 1 : 0]; return Math.min(1, t.in[i][j].f * (c.veil === undefined ? 1 : PLAN.veil)); };
      const cover = (r, i, j) => { const t = base[i === mega || r === mega ? 1 : 0], v = t.cover[r] && t.cover[r][i][j]; return v !== null && v !== undefined && v < 0.5; };
      // the setter must live long enough to act: foes that KO it before it moves (Prankster and Focus Sash count)
      let risk = 0;
      if (c.setter >= 0) {
        const t = T[c.weather][c.setter === mega ? 1 : 0], mv = battle.dex.moves.get(c.speed), pr = priorityOf(battle, mine[c.setter], mv);
        risk = foes.filter((q, j) => { const d = t.in[c.setter][j]; return d.f >= 0.95 && (d.pr > pr || (d.pr === pr && t.foe[j] > t.spe[c.setter])); }).length / foes.length;
      }
      // the blows the setup turn costs: how hard the foes hit it, on average, before the boost
      const open = c.grow === undefined ? 0 : foes.reduce((t, q, j) => t + hurts(c.grow, j), 0) / Math.max(1, foes.length);
      for (const sub of subs) {
        if (must.some(i => i !== mega && sub.includes(i))) continue;
        if (c.grow !== undefined && !sub.includes(c.grow)) continue;
        if (c.setter >= 0 && !sub.includes(c.setter)) continue;
        if (c.wxSetter >= 0 && !sub.includes(c.wxSetter)) continue;
        if (mega >= 0 && !sub.includes(mega)) continue;
        if (c.veil !== undefined && !sub.includes(c.veil)) continue;
        const perish = sub.some(i => traps(i, mega)) && sub.some(i => has(i, 'perishsong'));
        // An answer to a foe KOs it at once, or fights it while it threatens nobody: a foe left alive is free to hit my others
        const ans = (i, j) => {
          const v = D[i][j]; if (v <= 0) return 0;
          return v >= 0.9 ? v : v * (1 - Math.max(...sub.filter(k => k !== i).map(k => hurts(k, j))));
        };
        // Two on one: a pair of mine that KOs the foe together in one turn, each moving first or surviving its hit
        const both = j => {
          const W = foeW[j] || c.weather || '', of = i => T[W][i === mega ? 1 : 0];
          const free = i => { const t = of(i), x = t.spe[i] * (c.speed === 'tailwind' ? 2 : 1), y = t.foe[j]; return hurts(i, j) * 1.08 < 1 || (c.speed === 'trickroom' ? x < y : x > y); };
          let best = null;
          for (const i of sub) for (const k of sub) if (i < k && free(i) && free(k)) {
            const s = 0.925 * (of(i).out[i][j].f + of(k).out[k][j].f);
            if (s >= 1 && (!best || s > best.s)) best = { s, by: [i, k] };
          }
          return best && best.by;
        };
        const stones = sub.reduce((t, i) => t + (i !== mega ? stone[i] : 0), 0);
        const parts = sub.map(p => {
          let s = 0; const beats = [], obstacles = [], open = [];
          for (let j = 0; j < foes.length; j++) {
            if (D[p][j] > 0) { beats.push(j); s += D[p][j]; continue; }
            const by = sub.filter(i => i !== p && ans(i, j) > PLAN.answer).sort((x, y) => ans(y, j) - ans(x, j));
            const cv = sub.filter(r => r !== p && cover(r, p, j)); // Follow Me / Rage Powder takes the blow for p
            if (by.length) { obstacles.push({ foe: j, by, cover: cv }); s += PLAN.remove * ans(by[0], j); }
            else if (both(j)) { obstacles.push({ foe: j, by, both: both(j), cover: cv }); s += PLAN.remove * PLAN.both; }
            else { open.push(j); if (cv.length) obstacles.push({ foe: j, by, cover: cv }); s += Math.min(-0.2, D[p][j]); }
            if (cv.length) s += PLAN.cover;
          }
          // foes to remove first: those that take away the weather of the plan
          const urgent = c.weather && c.veil === undefined ? foes.map((q, j) => j).filter(j => foeW[j] && foeW[j] !== c.weather) : [];
          return { p, s, beats, obstacles, open, urgent, late: others.length > 0 && c.wxSetter >= 0 && c.wxSetter !== mega && c.veil === undefined }; // Aurora Veil stays when the snow goes
        });
        const aid = c.grow === undefined ? 0 : Math.min(2.5, sub.reduce((t, i) => t + (i === c.grow ? 0 : aidOf(mine[i], foes.filter((q, j) => cover(i, c.grow, j)).length / Math.max(1, foes.length))), 0));
        // strong attackers of the four: they take a good part of the HP of at least half of the foes
        const strong = sub.filter(i => foes.filter((q, j) => base[i === mega ? 1 : 0].out[i][j].f >= STYLE.strong).length * 2 >= foes.length);
        for (const x of parts) {
          if (c.grow !== undefined && x.p !== c.grow) continue;
          const other = parts.filter(y => y !== x).sort((a, b) => b.s - a.s)[0];
          const cost = c.speed ? PLAN.speed + PLAN.risk * risk + (c.setter === x.p ? PLAN.selfSet : 0) : c.grow !== undefined ? STYLE.turn + open * (aid >= 1 ? STYLE.covered : STYLE.bare) - STYLE.aid * aid : 0;
          const style = c.grow !== undefined ? 'setup' : c.speed && strong.filter(i => i !== c.setter).length >= 2 ? 'offence' : 'balance';
          const s = (x.s + PLAN.second * (other ? other.s : 0)) - cost + PLAN.support * sub.reduce((t, i) => t + (i === x.p ? 0 : sup[i]), 0)
            + (perish ? PLAN.perish : 0) - PLAN.stone * stones - (c.veil !== undefined ? PLAN.speed / 2 : 0);
          const key = x.p + (c.grow !== undefined ? 'grow' : c.speed), old = best.get(key);
          if (!old || s > old.s) best.set(key, Object.assign({}, x, { s, style, grow: c.grow === undefined ? -1 : c.grow, mega, speed: c.speed, setter: c.setter, weather: c.weather, wxSetter: c.wxSetter, veil: c.veil === undefined ? -1 : c.veil, perish, sub, second: other ? other.p : -1 }));
        }
      }
    }
    return [...best.values()].sort((a, b) => b.s - a.s);
  }
  // Lead pairs that start a plan, best first: who sets the condition, who uses it, who removes the first obstacles, who
  // covers them (Fake Out, Follow Me). Two supports together leave the plan without an attacker.
  function planLeads(battle, side, plan) {
    const mine = side.pokemon, foes = side.foe.pokemon;
    const covers = i => mine[i].moveSlots.some(s => s.id === 'fakeout' || REDIRECT_MOVES.has(s.id));
    const fighters = plan.obstacles.filter(o => o.by.length);
    // the only one who can remove an obstacle is kept for later (unless that foe must go at once)
    const kept = i => i !== plan.p && fighters.some(o => o.by.length === 1 && o.by[0] === i && !plan.urgent.includes(o.foe));
    const press = {}; // who hurts most the foes that must go first
    for (const j of plan.urgent) {
      const o = plan.sub.map(i => ({ i, f: bestHit(battle, mine[i], foes[j]).dmg })).sort((x, y) => y.f - x.f)[0];
      if (o) press[o.i] = 1;
    }
    const worth = i => (i === plan.setter ? 1 : 0) + (i === plan.p ? 0.7 : 0) + (i === plan.wxSetter ? (plan.late ? -0.8 : 0.4) : 0) + (i === plan.veil ? 0.4 : 0)
      + (plan.perish && (TRAP_AB.includes(planAbility(battle, mine[i])) || mine[i].moveSlots.some(s => s.id === 'perishsong')) ? 0.5 : 0) + (covers(i) ? 0.3 : 0)
      + (plan.style === 'setup' ? (i === plan.p ? 0.5 : 0.5 * Math.min(1, aidOf(mine[i]))) : 0)
      + (press[i] ? 0.8 : 0) + (kept(i) ? -0.3 : 0.4 * fighters.filter(o => o.by[0] === i).length / Math.max(1, foes.length));
    const hits = i => i === plan.p || press[i] || fighters.some(o => o.by.includes(i));
    return combos(plan.sub.length, 2).map(([x, y]) => [plan.sub[x], plan.sub[y]])
      .map(l => ({ lead: l, s: worth(l[0]) + worth(l[1]) - (l.some(hits) ? 0 : 0.8) })).sort((a, b) => b.s - a.s).map(x => x.lead);
  }

  // The plan of a side with the four it brings, as data for the page ("Piano partita"): no game is played. four: indexes of
  // the team; of the foe its six count, as for the AI. finisher: the species the AI was playing for, if
  // known. mega: with two Mega Stones among the four, the species that Mega Evolved most often in the games: the plan is one that evolves it.
  // Returns { a, b } (b: the best plan of the other three, for when the first finisher has fallen, or null) and jobs (species -> its tasks).
  // a.fin: hits [[move, [foes it beats with it], stat it lowers on the user|'recharge'|'']], fast [foes outsped only thanks to the plan], wx [[species, [speed|move, name]]] who uses the weather.
  // now, soft, foes, psy: see below.
  const JOB_MOVES = ['fakeout', 'followme', 'ragepowder', 'tailwind', 'trickroom', 'helpinghand', 'taunt', 'encore', 'partingshot', 'reflect', 'lightscreen', 'willowisp', 'thunderwave', 'icywind', 'electroweb', 'wideguard'];
  function matchPlan(battle, side, four, finisher, mega) {
    const all = side.pokemon, foe = side.foe;
    side.pokemon = four.map(i => all[i]);
    try {
      let mine = side.pokemon; const foes = foe.pokemon, sp = i => i >= 0 && mine[i] ? mine[i].set.species : null, fo = j => foes[j].set.species;
      const two = mega && mine.filter(p => megaOf(battle, p)).length > 1, same = two ? gamePlans(battle, side, mine.findIndex(p => p.set.species === mega)) : [];
      const plans = same.length ? same : gamePlans(battle, side); if (!plans.length) return null;
      const A = plans.find(p => sp(p.p) === finisher) || plans[0];
      const tell = p => p && {
        p: sp(p.p), style: p.style, grow: p.grow >= 0 ? setupOf(battle, mine[p.grow]).name : '', mega: sp(p.mega), speed: p.speed, setter: sp(p.setter), weather: p.weather, wx: sp(p.wxSetter), veil: sp(p.veil), perish: !!p.perish, beats: p.beats.map(fo),
        obs: p.obstacles.concat(p.open.filter(j => !p.obstacles.some(o => o.foe === j)).map(j => ({ foe: j, by: [], cover: [] })))
          .map(o => ({ foe: fo(o.foe), by: o.by.slice(0, 2).map(sp), both: !o.by.length && o.both ? o.both.map(sp) : null, cover: (o.cover || []).slice(0, 1).map(sp), now: p.urgent.includes(o.foe) })),
      };
      // how the finisher wins: its best move on each foe it beats, the foes it outspeeds only thanks to the plan, what the weather gives
      const { T } = matchupTables(battle, side), m = A.p === A.mega ? 1 : 0, on = T[A.weather || ''][m], off = T[''][m], hits = [];
      for (const j of A.beats) {
        const h = (A.grow >= 0 ? on.grow[A.p].out : on.out[A.p])[j]; if (!h.id) continue;
        const mv = battle.dex.moves.get(h.id), old = hits.find(x => x[0] === mv.name);
        if (old) old[1].push(fo(j)); else hits.push([mv.name, [fo(j)], mv.self && mv.self.boosts && (mv.self.boosts.spa < 0 ? 'Sp. Atk' : mv.self.boosts.atk < 0 ? 'Atk' : '') || (mv.flags.recharge ? 'recharge' : '')]);
      }
      hits.sort((x, y) => y[1].length - x[1].length);
      const quick = (t, j, speed) => { const x = (A.grow >= 0 && t === on ? t.grow[A.p].spe : t.spe[A.p]) * (speed === 'tailwind' ? 2 : 1), y = t.foe[j]; return speed === 'trickroom' ? x < y : x > y; };
      const ability = i => i === A.mega ? planAbility(battle, mine[i]) : mine[i].ability;
      const boost = { sunnyday: 'Fire', raindance: 'Water' }[A.weather];
      const gain = i => {
        if (!A.weather) return null;
        if (WX_SPEED_AB[ability(i)] === A.weather) return ['speed', battle.dex.abilities.get(ability(i)).name];
        const mv = boost && mine[i].moveSlots.map(s => battle.dex.moves.get(s.id)).find(x => x.category !== 'Status' && x.type === boost);
        return mv ? ['move', mv.name] : null;
      };
      const a = tell(A), jobs = {};
      a.fin = { hits, fast: foes.map((q, j) => j).filter(j => quick(on, j, A.speed) && !quick(off, j, '')).map(fo), wx: mine.map((p, i) => [sp(i), gain(i)]).filter(x => x[1]),
        now: A.urgent.map(fo), // foes that take the weather of the plan away
        soft: hits.length > 0 && battle.dex.moves.get(hits[0][0]).category === 'Physical' && !INTIM_PROOF.has(mine[A.p].ability) && !['whiteherb', 'clearamulet'].includes(mine[A.p].item) }; // Intimidate hurts it
      // what the leads do to each other: 1 Fake Out fails on it, 2 it stops priority on its whole side (or on everyone), 4 Intimidate
      const flags = q => (q.getTypes().includes('Ghost') || ['innerfocus', 'shielddust'].includes(q.ability) || q.item === 'covertcloak' ? 1 : 0) + (q.ability === 'psychicsurge' || NO_PRIORITY.has(q.ability) ? 2 : 0) + (q.ability === 'intimidate' ? 4 : 0);
      a.fin.foes = foes.map((q, j) => [fo(j), flags(q)]).filter(x => x[1]); a.fin.psy = mine.filter(p => p.ability === 'psychicsurge').map(p => p.set.species);
      mine.forEach(p => { jobs[p.set.species] = { moves: p.moveSlots.filter(s => JOB_MOVES.includes(s.id)).map(s => s.move), alone: a.obs.filter(o => o.by.length === 1 && o.by[0] === p.set.species).map(o => o.foe) }; });
      // plan B: the first finisher is gone, with the condition it set; the Mega Evolution of the team is the one of plan A
      side.pokemon = mine.filter((p, i) => i !== A.p); mine = side.pokemon;
      const rest = gamePlans(battle, side), B = rest.find(p => p.mega < 0 || A.mega < 0 || sp(p.mega) === a.mega) || null;
      return { a, b: tell(B), jobs };
    } finally { side.pokemon = all; }
  }

  // ---------- lead trials: which lead pair works, from the first turns played on the engine ----------
  // No static vote tells a good lead from a bad one (README, "Lead provati sul motore"): the first two turns do. Once per
  // match-up both teams' lead pairs are played against each other for LEAD.turns turns with the quick AI, each pair
  // LEAD.per times against foe pairs spread evenly, and the position is scored with evaluate(). A pair's value is the
  // mean of its trials, corrected for the strength of the foe pairs it met and leaning on the likely ones, plus LEAD.plan times what the pair adds to the
  // team's plan (Trick Room, weather... pay off after the turns played here). The trials depend only on the two teams
  // (own seeds, never the game's), so the same match-up always gives the same table and it is kept for the next games.
  const LEAD = { turns: 2, per: 8, temp: 0.05, plan: 0.4 };
  const LEAD_PLAN = new WeakMap(); // side -> what the lead just chosen adds to the team's plan (planBonus)
  const GAME_PLAN = new WeakMap(); // side -> the plan (gamePlans) behind the lead just chosen
  const LEADS = new Map(); // "team A # team B" -> { pairs: [[..],[..]], v: [[..],[..]] }
  const setKey = s => [s.species, s.item, s.ability, s.nature, s.level, JSON.stringify([s.evs || {}, s.ivs || {}]), (s.moves || []).join()].join('|');
  function leadTrial(battle, sets, picks, n) {
    const rnd = rngFrom(Math.imul(n + 1, 0x9E3779B1) ^ 0x1EAD);
    const b = new battle.constructor({ formatid: battle.format.id, seed: seedFrom(rnd) });
    b.send = () => {};
    b.setPlayer('p1', { name: 'A', team: sets[0] }); b.setPlayer('p2', { name: 'B', team: sets[1] });
    b.sides.forEach((s, i) => { safeChoose(b, s, picks[i].choice); if (picks[i].mega !== undefined) MEGA_PLAN.set(s, s.pokemon.find(p => p.set === sets[i][picks[i].mega]) || null); });
    // the engine plays the turn by itself when both sides have chosen; the loop then sends in the replacements of a KO
    for (let g = 0; g < 4 * LEAD.turns && !b.ended && (b.turn <= LEAD.turns || b.requestState === 'switch'); g++) {
      const move = b.requestState === 'move';
      b.__sig = fieldSig(b); // the same leads meet again and again: the estimates of the choices are cached (ECACHE)
      const choices = b.sides.map(s => { const r = s.activeRequest; return !r || r.wait || s.isChoiceDone() ? null : move ? chooseMoves(b, s, rnd, { mode: 'heuristic', hide: 0 }) : quickSwitches(b, s); });
      delete b.__sig;
      b.sides.forEach((s, i) => { if (choices[i]) safeChoose(b, s, choices[i]); });
    }
    return Math.max(-1, Math.min(1, evaluate(b, SEARCH_DEFAULTS.race, SEARCH_DEFAULTS)));
  }
  // The leads worth trying: the first ones of the best plans (one per finisher), each with the four Pokemon of its plan.
  function leadCandidates(battle, side) {
    const plans = [], out = [], seen = new Set();
    for (const p of gamePlans(battle, side)) if (plans.length < PLAN.plans && !plans.some(q => q.p === p.p)) plans.push(p);
    const leads = plans.map(p => planLeads(battle, side, p));
    for (let k = 0; k < 6; k++) plans.forEach((plan, i) => {
      const lead = leads[i][k], key = lead && lead.slice().sort().join();
      if (lead && out.length < PLAN.pairs && !seen.has(key)) { seen.add(key); out.push({ lead, sub: plan.sub, plan }); }
    });
    return out;
  }
  function leadTable(battle) {
    const sets = battle.sides.map(s => s.pokemon.map(p => p.set));
    const key = sets.map(x => x.map(setKey).join('/')).join('#');
    let T = LEADS.get(key);
    if (T) return T;
    ownCache(sets); // the caches of estimates do not know the spreads: never shared with another match-up
    const cand = battle.sides.map(s => leadCandidates(battle, s)), pairs = cand.map(x => x.map(c => c.lead));
    const [R, C] = pairs.map(p => p.length), N = LEAD.per * Math.max(R, C);
    // the other two of each pair, as the team preview would pick them
    const keep = battle.sides.map(s => [MEGA_PLAN, LEAD_PLAN].map(m => m.has(s) ? [m, s, m.get(s)] : [m, s]));
    const picks = battle.sides.map((s, i) => pairs[i].map((lead, k) => {
      const choice = chooseTeam(battle, s, rngFrom(k + 1), { lead, must: cand[i][k].sub });
      const m = MEGA_PLAN.has(s) ? MEGA_PLAN.get(s) : undefined;
      return { choice, plan: LEAD_PLAN.get(s) || 0, mega: m === undefined ? undefined : s.pokemon.indexOf(m) };
    }));
    for (const x of keep) for (const [m, s, v] of x) if (v === undefined) m.delete(s); else m.set(s, v); // plans already chosen stay
    const cells = [];
    // every pair of a side equally often, each against many different foe pairs
    const M = Math.max(R, C), m = Math.min(R, C);
    for (let k = 0; k < N; k++) {
      const x = k % M, y = (x + Math.floor(k / M) + (M !== m ? Math.floor(x / m) : 0)) % m;
      const [i, j] = R >= C ? [x, y] : [y, x];
      try { cells.push([i, j, leadTrial(battle, sets, [picks[0][i], picks[1][j]], k)]); } catch (e) { /* a trial the engine cannot play is left out */ }
    }
    ownCache(battle);
    // value = mean + row + column (a few rounds of averaging)
    const row = pairs[0].map(() => 0), col = pairs[1].map(() => 0), mean = cells.reduce((t, c) => t + c[2], 0) / Math.max(1, cells.length);
    const fit = (out, k, other, o) => { const s = out.map(() => 0), n = out.map(() => 0); for (const c of cells) { s[c[k]] += c[2] - mean - other[c[o]]; n[c[k]]++; } out.forEach((x, i) => { out[i] = n[i] ? s[i] / n[i] : 0; }); };
    for (let k = 0; k < 6; k++) { fit(row, 0, col, 1); fit(col, 1, row, 0); }
    const total = l => l.map((x, i) => x.map((v, k) => v + LEAD.plan * picks[i][k].plan)), flat = total([row, col.map(x => -x)]);
    // a lead must hold first of all against the leads the foe is likely to choose: half of the weight of a trial is the chance
    // that the foe picks that pair (the softmax of trialLead), half is the same for all
    const odds = flat.map(v => { const top = Math.max(...v), e = v.map(x => Math.exp((x - top) / LEAD.temp)), t = e.reduce((p, x) => p + x, 0); return e.map(x => 0.5 / v.length + 0.5 * x / t); });
    const lean = (me, k, other, o, sign) => me.map((x, i) => { let t = 0, n = 0; for (const c of cells) if (c[k] === i) { const q = odds[o][c[o]]; t += q * (c[2] - mean - other[c[o]]); n += q; } return sign * (n ? t / n : 0); });
    T = { pairs, cand, v: total([lean(row, 0, col, 1, 1), lean(col, 1, row, 0, -1)]) };
    if (LEADS.size > 50) LEADS.clear();
    LEADS.set(key, T);
    return T;
  }
  // want (optional): only the leads that keep to it (a note that says part of the four); null when none does.
  function trialLead(battle, side, rnd, want) {
    const T = leadTable(battle), si = battle.sides.indexOf(side), v = T.v[si];
    const fits = i => { const c = T.cand[si][i], m = want.mega; return (want.lead || []).every(x => c.lead.includes(x)) && (want.must || []).every(x => c.sub.includes(x)) && !(want.out || []).some(x => c.sub.includes(x)) && !(want.late || []).some(x => c.lead.includes(x)) && (m === undefined || m === null || !c.plan || c.plan.mega === m); };
    const ks = v.map((x, i) => i).filter(i => !want || fits(i));
    if (!ks.length) return null;
    const k = softmaxPick(ks, i => v[i], LEAD.temp, rnd);
    const g = T.cand[si][k].plan;
    if (g) GAME_PLAN.set(side, Object.assign({}, g, { pKey: whoKey(side.pokemon[g.p]) })); // the order of the team changes after the preview
    // the plan also says who Mega Evolves: the match-ups alone sometimes left the only stone of the four unused (Delphox)
    return { lead: T.pairs[si][k], must: T.cand[si][k].sub, mega: g ? g.mega : -1 };
  }

  // The plan asked for (want.plan), read again against these foes with the four just chosen, becomes the plan of the side. When
  // the four cannot play it nothing is set: the plan is then read from the four (planOf), as with a won replay.
  function takePlan(battle, side, sub, mega, plan) {
    const all = side.pokemon, at = i => i < 0 ? -1 : sub.indexOf(i), like = { speed: plan.speed, weather: plan.weather };
    if (at(plan.p) < 0) return;
    for (const k of ['setter', 'grow', 'wxSetter', 'veil']) { like[k] = at(plan[k]); if (plan[k] >= 0 && like[k] < 0) return; }
    side.pokemon = sub.map(i => all[i]);
    try {
      const g = gamePlans(battle, side, at(mega), like).find(x => x.p === at(plan.p));
      if (g) GAME_PLAN.set(side, Object.assign({}, g, { pKey: whoKey(side.pokemon[g.p]) }));
    } finally { side.pokemon = all; }
  }

  // Team preview: "team a, b, c, d" (the first two lead). Two draws with a softmax, like a player: first the 4
  // (match-ups of each Pokemon against the 6 foes, the foes' Mega Stone holders as their Mega; support moves; the
  // team's plan: weather with its users, Trick Room, Tailwind, Aurora Veil in snow, perish trap; with two Mega Stones
  // also which one Mega Evolves), then the lead pair among them (match-ups, support, the plan's lead).
  // Without want the lead pair comes from the lead trials (trialLead) and the match-ups choose the other two.
  // want (optional, a starting plan from the player's won replays): { lead: [i, j], must: [k...], mega: i } with 0-based
  // indexes of my team. The 4 must hold lead and must (the AI fills the free places), the lead pair is lead, the Mega is
  // mega when it holds a Mega Stone. A want that no choice of 4 can meet is ignored. want.plan (optional, from a saved match-up
  // marked by the player): the game plan to play with those 4, { p, speed, setter, grow, weather, wxSetter, veil } as in gamePlans.
  // From a note of the player: lead may hold one Pokemon only, or be missing; out: who stays at home; late: who does not lead.
  function chooseTeam(battle, side, rnd, want) {
    if (LEAD.per && (!want || !want.lead || want.lead.length < 2) && battle.sides.every(s => s.pokemon.length >= 4)) want = trialLead(battle, side, rnd, want) || want;
    const mine = side.pokemon, foes = side.foe.pokemon;
    const size = Math.min(mine.length, side.activeRequest && side.activeRequest.maxChosenTeamSize || 4);
    const rate = () => ({
      score: mine.map(p => {
        let s = 0;
        for (const f of foes) {
          const off = Math.min(1, bestHit(battle, p, f).dmg / f.maxhp);
          const def = Math.min(1, bestHit(battle, f, p).dmg / p.maxhp);
          s += off - 0.8 * def;
        }
        return s / foes.length + supportValue(battle, p, foes) * 0.5 + SHIELD_W * shieldPreview(battle, p, mine.filter(q => q !== p), foes);
      }),
      info: mine.map(p => previewInfo(battle, p, foes)),
    });
    // my Pokemon in their base form (abilities and plans of the base form) and as Megas; the foes always as Megas.
    // Only one Pokemon Mega Evolves, and maybe none: a Mega Stone holder can be brought for its base form's ability
    // (Raichu with Lightning Rod in a rain mirror). For each choice of 4 the best Mega option counts.
    const plain = withNoMega(mine, () => withMegas(battle, foes, rate)), mega = withMegas(battle, mine.concat(foes), rate);
    const holders = mine.map((p, i) => megaOf(battle, p) ? i : -1).filter(i => i >= 0);
    // The match-ups again in the weather my team sets by ability (Drizzle, Drought, Sand Stream, Snow Warning, also a
    // Mega's): the engine's damage then includes it (Water x1.5 in rain, Rock Sp. Def x1.5 in sand, Ice Def x1.5 in
    // snow...). A choice of 4 with that setter uses those match-ups; half of it when the foes can set another weather.
    const wxOf = (i, m) => {
      if (i !== m) return WX_SET_AB[mine[i].ability] || null;
      const mg = megaOf(battle, mine[i]);
      return mg ? WX_SET_AB[toId(mg.abilities[0])] || null : null;
    };
    const foeWx = new Set(foes.map(f => withMegas(battle, [f], () => abilityWeather(battle, f))).concat(foes.map(f => WX_SET_AB[f.ability])).filter(Boolean));
    const inWx = {};
    for (const i of mine.keys()) for (const m of [-1, i]) {
      const W = wxOf(i, m);
      if (!W || inWx[W]) continue;
      const f0 = battle.field, w0 = f0.weather;
      try {
        f0.weather = W;
        inWx[W] = { plain: withNoMega(mine, () => withMegas(battle, foes, rate)).score, mega: withMegas(battle, mine.concat(foes), rate).score };
      } finally { f0.weather = w0; }
    }
    const picks = [];
    const need = want ? [...new Set((want.lead || []).concat(want.must || []))].filter(i => i >= 0 && i < mine.length) : [];
    let subs = combos(mine.length, size);
    if (need.length && need.length <= size) subs = subs.filter(sub => need.every(i => sub.includes(i)));
    if (want && want.out) { const l = subs.filter(sub => !sub.some(i => want.out.includes(i))); if (l.length) subs = l; }
    const wantMega = want && holders.includes(want.mega) ? want.mega : -2;
    const must = holders.filter(i => mustMega(battle, mine[i]));
    if (wantMega >= 0) { // the free places are not for a Pokemon that must Mega Evolve when another one does
      const ok = subs.filter(sub => !must.some(i => i !== wantMega && sub.includes(i) && !need.includes(i)));
      if (ok.length) subs = ok;
    }
    for (const sub of subs) {
      let best = null;
      const own = must.filter(i => sub.includes(i)), ms = own.length ? own : [-1].concat(holders.filter(i => sub.includes(i)));
      for (const m of wantMega >= 0 && sub.includes(wantMega) ? [wantMega] : ms) {
        const W = sub.map(i => wxOf(i, m)).find(Boolean);
        const wk = W ? ([...foeWx].some(x => x !== W) ? 0.5 : 1) : 0;
        const score = mine.map((p, i) => {
          const s0 = (i === m ? mega : plain).score[i];
          return wk ? (1 - wk) * s0 + wk * inWx[W][i === m ? 'mega' : 'plain'][i] : s0;
        });
        const info = mine.map((p, i) => (i === m ? mega : plain).info[i]);
        const plan = planBonus(info, sub, []);
        const o = { sub, m, score, info, plan, s: sub.reduce((t, i) => t + score[i], 0) + plan };
        if (!best || o.s > best.s) best = o;
      }
      picks.push(best);
    }
    const pick = softmaxPick(picks, o => o.s, 0.12, rnd);
    const { sub, score, info } = pick;
    if (holders.some(i => sub.includes(i))) MEGA_PLAN.set(side, pick.m >= 0 ? mine[pick.m] : null); else MEGA_PLAN.delete(side);
    const pairs = [];
    for (let x = 0; x < sub.length; x++) for (let y = x + 1; y < sub.length; y++) {
      const ia = sub[x], ib = sub[y], a = mine[ia], b = mine[ib];
      let s = score[ia] + score[ib] + supportValue(battle, a) + supportValue(battle, b);
      const fo = n => a.moveSlots.some(q => q.id === n) || b.moveSlots.some(q => q.id === n);
      if (fo('fakeout') && (fo('tailwind') || fo('trickroom'))) s += 0.3;
      if (a.ability === 'psychicsurge' || b.ability === 'psychicsurge') if (a.item === 'psychicseed' || b.item === 'psychicseed') s += 0.6;
      if (a.ability === 'grassysurge' || b.ability === 'grassysurge') if (a.item === 'grassyseed' || b.item === 'grassyseed') s += 0.6;
      s += planBonus(info, sub, [ia, ib]) - pick.plan; // what leading adds to the plan
      pairs.push({ lead: [ia, ib], s });
    }
    const wl = want && want.lead && want.lead.length === 2 && want.lead[0] !== want.lead[1] && want.lead.every(i => sub.includes(i)) ? want.lead : null;
    const first = want && want.lead && want.lead.length === 1 ? pairs.filter(o => o.lead.includes(want.lead[0])) : want && want.late ? pairs.filter(o => !want.late.some(i => o.lead.includes(i))) : [];
    const lead = wl ? wl.slice() : softmaxPick(first.length ? first : pairs, o => o.s, 0.15, rnd).lead;
    LEAD_PLAN.set(side, planBonus(info, sub, lead) - pick.plan);
    if (want && want.plan) takePlan(battle, side, sub, pick.m, want.plan);
    return 'team ' + lead.concat(sub.filter(i => !lead.includes(i))).map(i => i + 1).join(', ');
  }

  // ---------- faster event look-up ----------
  // Before every event (damage, speed, end of turn...) the engine asks every ability, item, status and condition in play whether it
  // reacts, building the names it looks for ("onFoeModifyAtk") each time: half of the search's time. Same questions, same order, same
  // answers: the names are built once, and a name that nothing in the data has is not asked at all. The engine's file is not touched;
  // two runs with and without this give the same games, move by move (README, "Tempo di Deep-Sim").
  const NO_SPREAD = new Set(['BeforeTurn', 'Update', 'Weather', 'WeatherChange', 'TerrainChange']);
  function fasterEvents(proto) {
    const names = new Map(), perDex = new WeakMap(), slow = proto.findPokemonEventHandlers;
    const namesOf = e => { let n = names.get(e); if (!n) names.set(e, n = ['on', 'onAlly', 'onAny', 'onFoe', 'onSource'].map(x => x + e)); return n; };
    // which kinds of effect have each callback: 1 ability, 2 item, 4 species, 8 anything (a condition may stand for an ability or item)
    const askedOf = dex => {
      let m = perDex.get(dex); if (m) return m;
      m = new Map(); perDex.set(dex, m);
      const add = (o, bit) => { if (o) for (const k in o) if (k[0] === 'o' && k[1] === 'n') m.set(k, (m.get(k) || 0) | bit | 8); };
      for (const [l, bit] of [[dex.abilities.all(), 1], [dex.items.all(), 2], [dex.species.all(), 4], [dex.moves.all(), 0]]) for (const x of l) { if (bit) add(x, bit); add(x.condition, 0); }
      for (const k in dex.data.Conditions) { add(dex.data.Conditions[k], 0); add(dex.conditions.get(k), 0); }
      m.set('onSwitchIn', 15); // getCallback may answer with onStart
      return m;
    };
    const ofMon = (b, p, name, has) => {
      const r = [], bits = has.get(name); if (!bits) return r;
      const s = p.getStatus(); let cb = b.getCallback(p, s, name);
      if (cb !== undefined) r.push(b.resolvePriority({ effect: s, callback: cb, state: p.statusState, end: p.clearStatus, effectHolder: p }, name));
      for (const id in p.volatiles) {
        const c = b.dex.conditions.getByID(id); cb = b.getCallback(p, c, name);
        if (cb !== undefined) r.push(b.resolvePriority({ effect: c, callback: cb, state: p.volatiles[id], end: p.removeVolatile, effectHolder: p }, name));
      }
      if (bits & 1) { const x = p.getAbility(); cb = b.getCallback(p, x, name); if (cb !== undefined) r.push(b.resolvePriority({ effect: x, callback: cb, state: p.abilityState, end: p.clearAbility, effectHolder: p }, name)); }
      if (bits & 2) { const x = p.getItem(); cb = b.getCallback(p, x, name); if (cb !== undefined) r.push(b.resolvePriority({ effect: x, callback: cb, state: p.itemState, end: p.clearItem, effectHolder: p }, name)); }
      if (bits & 4) { const x = p.baseSpecies; cb = b.getCallback(p, x, name); if (cb !== undefined) r.push(b.resolvePriority({ effect: x, callback: cb, state: p.speciesState, end() {}, effectHolder: p }, name)); }
      const side = p.side, sl = side.slotConditions[p.position];
      for (const id in sl) {
        const c = b.dex.conditions.getByID(id); cb = b.getCallback(p, c, name);
        if (cb !== undefined) r.push(b.resolvePriority({ effect: c, callback: cb, state: sl[id], end: side.removeSlotCondition, endCallArgs: [side, p, c.id], effectHolder: p }, name));
      }
      return r;
    };
    proto.findPokemonEventHandlers = function (p, name, key) { return key ? slow.call(this, p, name, key) : ofMon(this, p, name, askedOf(this.dex)); };
    proto.findEventHandlers = function (target, event, source) {
      let r = [];
      if (Array.isArray(target)) {
        target.forEach((x, i) => { for (const h of this.findEventHandlers(x, event, source)) { h.target = x; h.index = i; r.push(h); } });
        return r;
      }
      const [on, ally, any, foe, src] = namesOf(event), has = askedOf(this.dex), wide = !NO_SPREAD.has(event), hAny = wide && has.has(any), hFoe = wide && has.has(foe), hAlly = wide && has.has(ally);
      const put = l => { for (const h of l) r.push(h); }, isSide = x => !!x && x.slotConditions !== undefined, sideFirst = isSide(target);
      if (target && target.baseSpecies !== undefined && target.volatiles !== undefined && (target.isActive || (source && source.isActive))) {
        r = ofMon(this, target, on, has);
        if (hAlly || hAny) for (const q of target.alliesAndSelf()) { if (hAlly) put(ofMon(this, q, ally, has)); if (hAny) put(ofMon(this, q, any, has)); }
        if (hFoe || hAny) for (const q of target.foes()) { if (hFoe) put(ofMon(this, q, foe, has)); if (hAny) put(ofMon(this, q, any, has)); }
        target = target.side;
      }
      if (source && wide && has.has(src)) put(ofMon(this, source, src, has));
      if (isSide(target)) for (const s of this.sides) {
        const mine = s === target || s === target.allySide;
        if (sideFirst) for (const q of s.active) { if (mine) put(this.findPokemonEventHandlers(q, on)); else if (hFoe) put(this.findPokemonEventHandlers(q, foe)); if (hAny) put(this.findPokemonEventHandlers(q, any)); }
        if (s.n < 2 || !s.allySide) { if (mine) { if (has.has(on)) put(this.findSideEventHandlers(s, on)); } else if (hFoe) put(this.findSideEventHandlers(s, foe)); if (hAny) put(this.findSideEventHandlers(s, any)); }
      }
      if (has.has(on)) put(this.findFieldEventHandlers(this.field, on));
      put(this.findBattleEventHandlers(on));
      return r;
    };
  }
  if (g.PS && g.PS.Battle && !g.PS.Battle.prototype.__vgcFast) { g.PS.Battle.prototype.__vgcFast = true; fasterEvents(g.PS.Battle.prototype); }

  g.VGCAI = { rngFrom, gameSeed, estimate, chooseTeam, chooseMoves, chooseSwitches, matchup, evaluate, solve, planTerm, SEARCH_DEFAULTS, LEAD, leadTable, PLAN, gamePlans, planLeads, matchPlan, GAME_PLAN, HIDE, foeBacks, setOrders, ordersLog };
})(typeof window !== 'undefined' ? window : globalThis);
