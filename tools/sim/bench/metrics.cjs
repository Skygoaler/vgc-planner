/* Behaviour metrics for ab.cjs: what each AI chooses (at choice time) and what the moves did (from the log). */
'use strict';
const FOCUS = new Set(['icywind', 'electroweb', 'rocktomb', 'bulldoze', 'snarl', 'uturn', 'voltswitch', 'fakeout', 'nuzzle', 'scaryface', 'flipturn', 'partingshot']);
const alive = p => p && !p.fainted && p.hp > 0;
function isPhys(b, p) {
  let ph = 0, sp = 0;
  for (const s of p.moveSlots) { const m = b.dex.moves.get(s.id); if (m.category === 'Physical' && m.basePower >= 50) ph++; if (m.category === 'Special' && m.basePower >= 50) sp++; }
  return ph > sp || (ph === sp && p.storedStats.atk > p.storedStats.spa);
}
function inc(m, k, v) { m[k] = (m[k] || 0) + (v || 1); }
const PROT = new Set(['protect', 'detect', 'spikyshield', 'kingsshield', 'banefulbunker', 'obstruct', 'silktrap', 'burningbulwark']);
const WXA = { drizzle: 'raindance', drought: 'sunnyday', sandstream: 'sandstorm', snowwarning: 'snowscape' };
// end-of-turn damage (sand, poison, bad poison, burn), simplified
function resid(b, p) {
  const mh = p.maxhp; if (p.hasAbility('magicguard')) return 0;
  let d = 0;
  if (b.field.effectiveWeather() === 'sandstorm' && !p.hasType(['Rock', 'Ground', 'Steel']) && !p.hasAbility(['sandveil', 'sandrush', 'sandforce', 'overcoat']) && p.item !== 'safetygoggles') d += mh / 16;
  if (p.status === 'psn' && !p.hasAbility('poisonheal')) d += mh / 8;
  if (p.status === 'tox' && !p.hasAbility('poisonheal')) d += mh * (((p.statusState && p.statusState.stage) || 0) + 1) / 16;
  if (p.status === 'brn') d += mh / 16;
  return Math.floor(d);
}
// Plan of the game: slots that attack during my own Tailwind / Trick Room (plan:tw, plan:tr, against plan:*Slots), and
// at the first move choice my best attacker of the 4 (best mean match-up against the foe's 4, set apart for atEnd).
const { isSupport } = require('./lib.cjs');
const BEST = new WeakMap(); // battle -> [best attacker of side 1, of side 2]; not on the battle, which the search copies
function planAtChoice(b, side, parts, m) {
  const tr = b.field.pseudoWeather.trickroom;
  const mine = { tw: !!side.sideConditions.tailwind, tr: !!(tr && tr.source && tr.source.side === side) };
  parts.forEach((pt, i) => {
    if (!alive(side.active[i])) return;
    const r = /^move (\d+)/.exec(pt), mv = r && side.activeRequest.active[i].moves[+r[1] - 1];
    const atk = !!mv && b.dex.moves.get(mv.id).category !== 'Status';
    for (const k of ['tw', 'tr']) if (mine[k]) { inc(m, 'plan:' + k + 'Slots'); if (atk) inc(m, 'plan:' + k + 'Attack'); }
  });
  if (!exports.AI) return;
  if (!BEST.has(b)) BEST.set(b, [null, null]);
  const best = BEST.get(b);
  if (!best[side.n]) best[side.n] = side.pokemon.slice().sort((p, q) => exports.AI.matchup(b, q, side.foe.pokemon) - exports.AI.matchup(b, p, side.foe.pokemon))[0];
}
// Parting Shot: how hard the target hits my two on the field (its best hit, share of HP) and whether its ability turns the drops
// against me; does the user leave a KO. Encore: on which kind of move (Protect, another status move, an attack that does less / more
// than 30% to my best target).
const topHit = (b, f, p) => Math.max(0, ...f.moveSlots.map(q => b.dex.moves.get(q.id)).filter(x => x.category !== 'Status' && (x.id !== 'fakeout' || !f.activeMoveActions))
  .map(x => exports.AI.estimate(b, f, p, x.id, x.target === 'allAdjacentFoes' || x.target === 'allAdjacent')));
function supportUse(b, side, me, t, id, m) {
  if (!alive(t) || !exports.AI) return;
  const mine = side.active.filter(alive), hit = p => topHit(b, t, p) / p.hp;
  if (id === 'partingshot') {
    if (['defiant', 'competitive', 'contrary'].includes(t.ability)) inc(m, 'ps:gift');
    if (side.pokemon.some(p => alive(p) && !p.isActive)) inc(m, 'ps:bench');
    const h = Math.max(...mine.map(hit));
    inc(m, 'ps:' + (h >= 0.5 ? 'strong' : h >= 0.25 ? 'medium' : 'weak'));
    if (side.foe.active.filter(alive).some(f => topHit(b, f, me) >= me.hp)) inc(m, 'ps:danger');
    return;
  }
  const lm = t.lastMove && b.dex.moves.get(t.lastMove.id);
  if (!lm) return inc(m, 'enc:none');
  if (lm.category === 'Status') return inc(m, PROT.has(lm.id) ? 'enc:protect' : 'enc:status');
  const x = Math.max(...mine.map(p => exports.AI.estimate(b, t, p, lm.id, false) / p.hp));
  inc(m, 'enc:' + (x < 0.3 ? 'weak' : 'strong'));
}
exports.atChoice = function (b, side, choice, m) {
  const parts = choice.split(',').map(s => s.trim());
  planAtChoice(b, side, parts, m);
  parts.forEach((pt, i) => {
    const r = /^move (\d+)(?: (-?\d+))?/.exec(pt);
    if (!r) { if (pt.startsWith('switch')) inc(m, 'c:switch'); return; }
    const me = side.active[i]; if (!alive(me)) return;
    const req = side.activeRequest && side.activeRequest.active[i]; if (!req) return;
    const mv = req.moves[+r[1] - 1]; if (!mv) return;
    const d = b.dex.moves.get(mv.id);
    const foes = side.foe.active.filter(alive);
    if (d.category === 'Status' || FOCUS.has(d.id)) inc(m, 'c:' + d.id);
    // attacks with a secondary effect other than a stat drop on the target (status, flinch, confusion), by probability
    if (d.category !== 'Status' && d.id !== 'fakeout') { const x = (d.secondaries || []).filter(e => e.status || e.volatileStatus || ['direclaw', 'triattack'].includes(d.id)); inc(m, 'sec:' + (x.length ? (x[0].chance >= 100 ? 'sure' : x[0].chance >= 20 ? '20-99' : '10') : 'none')); }
    // attacks whose type an ability changes (Pixilate, Aerilate, Refrigerate, Dragonize, Liquid Voice), Weather Ball
    if (d.category !== 'Status' && ((d.type === 'Normal' && ['pixilate', 'aerilate', 'refrigerate', 'galvanize', 'dragonize'].includes(me.ability)) || (d.flags.sound && me.ability === 'liquidvoice'))) inc(m, 'ate:' + d.id);
    if (d.id === 'weatherball') inc(m, 'wb:' + (b.field.weather || 'none'));
    if (d.id === 'expandingforce') inc(m, 'xf:' + (b.field.isTerrain('psychicterrain') ? 'terrain' : 'none'));
    if (d.id === 'willowisp' && r[2] && +r[2] > 0) { const t = side.foe.active[+r[2] - 1]; if (alive(t)) inc(m, 'wow:' + (isPhys(b, t) ? 'phys' : 'spec')); }
    if (d.id === 'thunderwave' && r[2] && +r[2] > 0) { const t = side.foe.active[+r[2] - 1]; if (alive(t)) { const sl = t.getStat('spe', false, false) > me.getStat('spe', false, false) || side.foe.active.some(alive); inc(m, 'twave:' + (t.getStat('spe', false, false) >= Math.min(...side.active.filter(alive).map(p => p.getStat('spe', false, false))) ? 'faster' : 'slower')); } }
    if (['icywind','electroweb','rocktomb','bulldoze'].includes(d.id) && !b.field.pseudoWeather.trickroom) { const sp = p => p.getStat('spe', false, false); const mine = side.active.filter(alive); const tg = (d.target === 'allAdjacentFoes' || d.target === 'allAdjacent') ? foes : (r[2] && +r[2] > 0 ? [side.foe.active[+r[2] - 1]].filter(alive) : []); const n = tg.reduce((t, f) => t + mine.filter(p => sp(f) > sp(p) && sp(f) * 2 / 3 < sp(p)).length, 0); inc(m, 'spd:' + (n ? 'turns' : 'none')); }
    if (d.id === 'haze') inc(m, 'haze:' + (foes.some(f => Object.values(f.boosts).some(v => v > 0)) ? 'foeBoost' : 'none'));
    if (d.id === 'wideguard') inc(m, 'wg:' + (foes.some(f => f.moveSlots.some(s => { const x = b.dex.moves.get(s.id); return x.category !== 'Status' && s.pp > 0 && (x.target === 'allAdjacentFoes' || x.target === 'allAdjacent'); })) ? 'foeSpread' : 'noSpread'));
    if ((d.id === 'partingshot' || d.id === 'encore') && r[2] && +r[2] > 0) supportUse(b, side, me, side.foe.active[+r[2] - 1], d.id, m);
    if (d.id === 'quickguard') inc(m, 'qg:' + (foes.some(f => f.moveSlots.some(s => { const x = b.dex.moves.get(s.id); return x.category !== 'Status' && s.pp > 0 && x.priority > 0 && (x.id !== 'fakeout' || f.activeMoveActions === 0); })) ? 'foePrio' : 'noPrio'));
  });
  // weather setters by ability switched in while their weather is not up
  parts.forEach(pt => {
    const r = /^switch (\d+)/.exec(pt); if (!r) return;
    const p = side.pokemon[+r[1] - 1]; if (!p) return;
    const W = WXA[p.ability];
    if (W) inc(m, 'wxin:' + (b.field.weather === W ? 'same' : 'new'));
  });
  // opportunities: Wide Guard available while a foe on the field has a spread attack
  side.active.forEach((me, i) => {
    if (!alive(me)) return;
    const req = side.activeRequest && side.activeRequest.active[i]; if (!req) return;
    const has = id => req.moves.some(x => x.id === id && !x.disabled);
    const foes = side.foe.active.filter(alive);
    // Protect (any protecting move) while a foe dies at the end of the turn, while I die anyway, against a foe Tailwind
    const pm = req.moves.find(x => PROT.has(x.id) && !x.disabled);
    if (pm && !me.volatiles.stall) {
      const r = /^move (\d+)/.exec(parts[i] || '');
      const chose = r && PROT.has((req.moves[+r[1] - 1] || {}).id);
      const tag = k => { inc(m, 'opp:' + k); if (chose) inc(m, 'prot:' + k); };
      tag('all');
      if (foes.some(f => resid(b, f) >= f.hp)) tag('foeDies');
      if (resid(b, me) >= me.hp) tag('selfDies');
      if (side.foe.sideConditions.tailwind) tag('foeTW');
      if (foes.some(f => resid(b, f) > 0)) tag('foeResid');
    }
    if (has('wideguard') && foes.some(f => f.moveSlots.some(s => { const x = b.dex.moves.get(s.id); return x.category !== 'Status' && s.pp > 0 && x.basePower >= 60 && (x.target === 'allAdjacentFoes' || x.target === 'allAdjacent'); }))) inc(m, 'opp:wg');
    if (has('quickguard') && foes.some(f => f.moveSlots.some(s => { const x = b.dex.moves.get(s.id); return x.category !== 'Status' && s.pp > 0 && x.priority > 0 && (x.id !== 'fakeout' || f.activeMoveActions === 0); }))) inc(m, 'opp:qg');
    if (has('quickguard')) inc(m, 'has:qg');
    if (has('partingshot')) inc(m, side.pokemon.some(p => alive(p) && !p.isActive) ? 'opp:psBench' : 'opp:psNoBench');
    if (has('encore') && foes.some(f => f.lastMove)) inc(m, 'opp:encore');
    if (has('haze') && foes.some(f => Object.values(f.boosts).some(v => v > 0))) inc(m, 'opp:haze');
    if (has('trick')) inc(m, 'has:trick:' + me.item);
  });
};
const WASTE = /^\|(-fail|-immune|-miss|-notarget)\||\|-activate\|[^|]*\|(move: )?(Protect|Detect|Wide Guard|Quick Guard|Spiky Shield|King's Shield|Baneful Bunker|Silk Trap|Burning Bulwark|Misty Terrain|Electric Terrain|Safety Goggles)|\|-immune\|/;
exports.atEnd = function (b, labels, M) {
  const log = b.log;
  for (let i = 0; i < log.length; i++) {
    const p = log[i].split('|');
    if (p[1] !== 'move') continue;
    const sn = +p[2][1] - 1;
    const id = b.dex.moves.get(p[3]).id;
    const d = b.dex.moves.get(id);
    if (d.category !== 'Status') { // damaging move into an immunity (type or ability, Levitate on a fresh Mega...)
      for (let j = i + 1; j < log.length && log[j].startsWith('|-'); j++) if (log[j].startsWith('|-immune|')) { const one = !['allAdjacentFoes', 'allAdjacent'].includes(d.target); inc(M[labels[sn]], one ? 'imm:single' : 'imm:spread'); if (one && process.env.DBG === 'imm') console.log(log[i], log[j]); break; }
    }
    if (!(d.category === 'Status' || FOCUS.has(id))) continue;
    const m = M[labels[sn]];
    inc(m, 'u:' + id);
    let wasted = log[i].includes('[still]') || log[i].includes('[notarget]') || log[i].includes('[miss]');
    let blocked = 0;
    for (let j = i + 1; j < log.length; j++) {
      const l = log[j];
      if (/^\|(move|turn|upkeep|switch|cant|$)/.test(l) && !l.startsWith('|-')) break;
      if (d.category === 'Status' && WASTE.test(l)) wasted = true;
      if ((id === 'wideguard' || id === 'quickguard') && l.startsWith('|-activate|') && /Wide Guard|Quick Guard/.test(l)) blocked++;
    }
    if (id === 'partingshot') { // did the user leave?
      let k = i + 1; while (k < log.length && !/^\|(move|turn|upkeep|cant|switch)\|/.test(log[k])) k++;
      inc(m, /^\|switch\|/.test(log[k] || '') && log[k].includes('Parting Shot') ? 'ps:left' : 'ps:stayed');
    }
    if (wasted) { inc(m, 'w:' + id); if (process.env.DBG === id) console.log(log.slice(0, i + 2).filter(l => /Tailwind|\|turn\||Salamence/.test(l)).slice(-14).join('\n') + '\n---'); }
  }
  for (const l of log) {
    const r = /^\|-activate\|p(\d)[ab]: [^|]*\|move: (Wide Guard|Quick Guard)/.exec(l);
    if (r) inc(M[labels[+r[1] - 1]], 'blk:' + r[2]);
  }
  // weather setters by ability: in the team (wxteam), brought (wxbr), in the lead (wxlead)
  const WXA = ['drizzle', 'drought', 'sandstream', 'snowwarning'];
  b.sides.forEach((s, sn) => {
    const m = M[labels[sn]];
    const seen = new Set(), lead = new Set();
    let turn = 0;
    for (const l of log) {
      if (l.startsWith('|turn|')) turn++;
      const r = /^\|(switch|drag)\|p(\d)[ab]: ([^|]*)\|/.exec(l);
      if (r && +r[2] - 1 === sn) { seen.add(r[3]); if (!turn) lead.add(r[3]); }
    }
    for (const p of s.pokemon) {
      const ab = (p.set.ability || '').toLowerCase().replace(/[^a-z]/g, '');
      if (!WXA.includes(ab)) continue;
      inc(m, 'wxteam:' + ab);
      if (seen.has(p.name)) inc(m, 'wxbr:' + ab);
      if (lead.has(p.name)) inc(m, 'wxlead:' + ab);
    }
  });
  // two supports in the lead (of the games where the 4 hold two), my best attacker alive at the end
  b.sides.forEach((s, sn) => {
    const m = M[labels[sn]], sup = s.pokemon.filter(p => isSupport(p.set.moves)).map(p => p.name);
    const lead = [];
    for (const l of log) { if (l.startsWith('|turn|')) break; const r = /^\|switch\|p(\d)[ab]: ([^|]*)\|/.exec(l); if (r && +r[1] - 1 === sn && !lead.includes(r[2])) lead.push(r[2]); }
    if (sup.length >= 2) { inc(m, 'lead:brings2sup'); if (lead.length === 2 && lead.every(n => sup.includes(n))) inc(m, 'lead:both sup'); }
    const best = BEST.has(b) && BEST.get(b)[sn];
    if (best) { inc(m, 'best:games'); if (alive(best)) inc(m, 'best:alive'); }
  });
  if (exports.debug) exports.debug(b);
};
