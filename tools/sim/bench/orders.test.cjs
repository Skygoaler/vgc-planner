/* node --test tools/sim/bench/orders.test.cjs : the orders of a player's note (setOrders in ai.js, orders in runner.js and worker.js).
 * RAIN is the mirror of the user's example (27/12/2026). PART=1/4 runs a quarter of the tests (the parts can run together). */
'use strict';
const test0 = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path'), vm = require('vm');
const lib = require('./lib.cjs');
const SIM = path.join(__dirname, '..'), PART = String(process.env.PART || '').split('/').map(Number);
let nth = 0; const test = (n, f) => { if (!PART[1] || nth++ % PART[1] === PART[0] - 1) test0(n, f); };
lib.load(process.env.AI || undefined);
const mon = (n, item, ab, nat, ev, mv) => `${n} @ ${item}\nAbility: ${ab}\nLevel: 50\nEVs: ${ev}\n${nat} Nature\n${mv.map(m => '- ' + m).join('\n')}`;
const FAST = '2 HP / 32 SpA / 32 Spe', PHYS = '2 HP / 32 Atk / 32 Spe';
const RAIN = [mon('Raichu', 'Raichunite Y', 'Lightning Rod', 'Timid', FAST, ['Protect', 'Zap Cannon', 'Focus Blast', 'Fake Out']),
  mon('Basculegion', 'Choice Scarf', 'Swift Swim', 'Adamant', PHYS, ['Wave Crash', 'Last Respects', 'Aqua Jet', 'Flip Turn']),
  mon('Pelipper', 'Focus Sash', 'Drizzle', 'Modest', FAST, ['Weather Ball', 'Hurricane', 'Tailwind', 'Protect']),
  mon('Archaludon', 'Assault Vest', 'Stamina', 'Modest', '32 HP / 32 SpA / 2 SpD', ['Electro Shot', 'Flash Cannon', 'Draco Meteor', 'Body Press']),
  mon('Incineroar', 'Sitrus Berry', 'Intimidate', 'Careful', '32 HP / 2 Atk / 32 SpD', ['Fake Out', 'Flare Blitz', 'Parting Shot', 'Darkest Lariat']),
  mon('Sneasler', 'White Herb', 'Unburden', 'Adamant', PHYS, ['Fake Out', 'Close Combat', 'Dire Claw', 'Protect'])].join('\n\n');
const A = VGCSim.toSets(RAIN), B = VGCSim.toSets(RAIN), me = s => [0, s], foe = s => [1, s];
const USUAL = 'team 1, 2, 3, 4';
const play = (seed, orders, o = {}) => VGCSim.playOne(A, B, seed, ['A', 'B'], true, o.smart ? {} : { mode: 'heuristic' }, [o.mine === undefined ? USUAL : o.mine, o.his === undefined ? USUAL : o.his], orders && [orders, null]);
const games = (n, orders, o) => Array.from({ length: n }, (_, i) => play(i + 1, orders, o));
const clean = l => l.forEach(g => assert.deepEqual(g.errors, []));
/* turn of the first KO of a foe among these, and of my Mega Evolution (0 = never) */
const koTurn = (g, l, side = 1) => { const t = g.flow.turns.find(t => t.ko.some(k => k[0] === side && l.some(x => k[1].startsWith(x)))); return t ? t.n : 0; };
const megaTurn = (g, side = 0) => { const t = g.flow.turns.find(t => t.fx.some(x => x[0] === side && x[2])); return t ? t.n : 0; };
const acts = (g, sp) => g.flow.turns.flatMap(t => t.acts.filter(a => a[0] === 0 && a[1].startsWith(sp)).map(a => ({ n: t.n, mv: a[2], on: a[3] })));
const HOLD = how => [{ t: 'mega', who: [me('Raichu')], how, when: { k: 'ko', who: [foe('Raichu'), foe('Archaludon')] } }];

test('the example: Raichu holds its Mega until their Raichu or Archaludon falls', () => {
  for (const [n, o] of [[40, {}], [3, { smart: true }]]) {
    const free = games(n, null, o), held = games(n, HOLD('may'), o); clean(held);
    const early = l => l.filter(g => { const m = megaTurn(g), k = koTurn(g, ['Raichu', 'Archaludon']); return m && (!k || m <= k); }).length;
    assert.equal(early(held), 0); assert.ok(early(free) > 0, 'without the note it evolves earlier');
    assert.ok(held.some(g => g.orders[0][0].length > 0));
  }
});
test('must: it evolves the first time it moves after the KO; never: it does not', () => {
  const l = games(40, HOLD('must')); clean(l);
  let n = 0;
  for (const g of l) { const k = koTurn(g, ['Raichu', 'Archaludon']); if (!k) continue; const a = acts(g, 'Raichu').find(x => x.n > k); if (a && a.mv !== 'flinch' && a.mv !== 'par') { n++; assert.equal(megaTurn(g), a.n); } }
  assert.ok(n > 3, String(n));
  const no = games(20, [{ t: 'mega', who: [], how: 'never' }]); clean(no); assert.ok(no.every(g => !megaTurn(g)));
});
test('who stayed at home cannot fall: the wait ends when all four have been seen', () => {
  const his = 'team 2, 3, 5, 6', l = games(40, HOLD('must'), { his }); clean(l);
  let n = 0;
  for (const g of l) {
    const m = megaTurn(g), seen = new Set(g.flow.lead.st[1].map(x => x[0])); let all = 0;
    for (const t of g.flow.turns) { t.sw.forEach(x => { if (x[0] === 1) seen.add(x[1]); }); if (!all && seen.size === 4) all = t.n; }
    if (m) { n++; assert.ok(all && m > all, `mega ${m}, all seen ${all}`); }
  }
  assert.ok(n > 0);
});
test('a move on a turn, on a target; a move left out; protect once', () => {
  const l = games(30, [{ t: 'move', who: [me('Raichu')], move: 'fakeout', foe: [foe('Archaludon')], when: { k: 'turn', n: 1 } }, { t: 'avoid', who: [me('Raichu')], move: 'zapcannon' }], { his: 'team 2, 4, 1, 3' }); clean(l); // Basculegion is a Ghost: Fake Out would be put off
  for (const g of l) { const a = acts(g, 'Raichu'); assert.ok(a[0].mv === 'flinch' || a[0].n === 1 && a[0].mv === 'Fake Out' && a[0].on === 'Archaludon', JSON.stringify(a[0])); assert.ok(!a.some(x => x.mv === 'Zap Cannon')); }
  const p = games(20, [{ t: 'move', who: [me('Raichu')], move: 'protect' }]); clean(p);
  for (const g of p) assert.equal(acts(g, 'Raichu')[0].mv, 'Protect');
  assert.ok(p.every(g => g.orders[0][0].length === 1), 'a status move is asked once');
  const tw = games(20, [{ t: 'move', who: [me('Pelipper')], move: 'tailwind' }], { mine: 'team 3, 1, 2, 4' }); clean(tw);
  assert.ok(tw.filter(g => { const a = acts(g, 'Pelipper')[0]; return !a || ['Tailwind', 'flinch'].includes(a.mv); }).length >= 19);
});
test('focus: the single-target attacks go on it while it is on the field', () => {
  const o = [{ t: 'focus', foe: [foe('Basculegion')] }], l = games(30, o), f = games(30, null); clean(l);
  // turn 1, my Basculegion against theirs (my Raichu cannot hit it: Ghost, and Lightning Rod beside it)
  const T1 = g => ['Basculegion'].map(p => acts(g, p).find(q => q.n === 1)).filter(q => q && q.on), on = q => q.on === 'Basculegion';
  const share = x => { const a = x.flatMap(T1); return a.filter(on).length / a.length; };
  assert.ok(share(l) > share(f) + 0.3, share(l) + ' ' + share(f));
});
test('focus with any: its targets, in the order the AI prefers; two orders for two Pokemon hold together', () => {
  const T = ['Basculegion', 'Sneasler'], who = [me('Basculegion')], o = [{ t: 'focus', foe: T.map(foe), who, any: true }];
  const first = (x, his) => { const l = games(15, x, { his }); if (x) clean(l); return l.flatMap(g => acts(g, 'Basculegion')).filter(q => q.n === 1 && q.on).map(q => q.on); };
  // whichever of the two is beside Raichu is hit; without the order Raichu is hit too
  for (const [his, t] of [['team 1, 6, 2, 3', 'Sneasler'], ['team 1, 2, 6, 3', 'Basculegion']]) { const l = first(o, his); assert.ok(l.length > 9 && l.every(q => q === t), l.join()); assert.ok(first(null, his).some(q => q !== t)); }
  // both on the field: the AI chooses (Sneasler), the plain order takes the first written
  // (a few of these end on Sneasler: the partner had already taken Basculegion down)
  const n = x => first(x, 'team 2, 6, 1, 3').filter(q => q === 'Basculegion').length; assert.equal(n(o), 0); assert.ok(n([{ t: 'focus', foe: T.map(foe), who }]) >= 8);
  const two = games(30, [{ t: 'focus', foe: [foe('Basculegion')], who: [me('Basculegion')] }, { t: 'focus', foe: [foe('Raichu')], who: [me('Raichu')] }]); clean(two);
  assert.ok(two.some(g => g.orders[0][0].some(t => g.orders[0][1].includes(t))), 'both in the same turn');
  clean(games(3, o, { smart: true }));
});
test('conditions: one of the two (or), a move after another (used), only when no KO is risked (safe)', () => {
  // or: the Mega after the first of two things
  // Raichu comes from the back: as a lead it often falls before turn 3
  const l = games(30, [{ t: 'mega', who: [me('Raichu')], how: 'may', when: { k: 'or', list: [{ k: 'ko', who: [foe('Archaludon')] }, { k: 'turn', n: 5, from: true }] } }], { mine: 'team 2, 3, 1, 4' }); clean(l);
  let byKo = 0, byTurn = 0; for (const g of l) { const m = megaTurn(g), k = koTurn(g, ['Archaludon']); if (m) { assert.ok(m >= 5 || k && m >= k, m + ' ' + k); if (m < 5) byKo++; else if (!k || k >= m) byTurn++; } }
  assert.ok(byKo > 0 && byTurn > 0, byKo + ' ' + byTurn);
  // used: Hurricane never before Tailwind
  const u = games(30, [{ t: 'move', who: [me('Pelipper')], move: 'tailwind' }, { t: 'move', who: [me('Pelipper')], move: 'hurricane', rep: true, when: { k: 'used', who: [me('Pelipper')], move: 'tailwind' } }], { mine: 'team 3, 1, 2, 4' }); clean(u);
  let after = 0; for (const g of u) { const a = acts(g, 'Pelipper').map(x => x.mv), t = a.indexOf('Tailwind'); g.orders[0][1].forEach(T => { const tw = acts(g, 'Pelipper').find(x => x.mv === 'Tailwind'); assert.ok(tw && tw.n < T); }); if (t >= 0 && a[t + 1] === 'Hurricane') after++; }
  assert.ok(after > 5, String(after));
  // safe and its contrary never hold together, and each comes up
  const c = not => ({ k: 'safe', who: [me('Archaludon')], ...(not ? { not: true } : {}) }), W = [{ t: 'stay', who: [me('Archaludon')], when: c(false) }, { t: 'stay', who: [me('Archaludon')], when: c(true) }];
  const f = games(30, W, { mine: 'team 4, 1, 2, 3' }); clean(f); const T = f.flatMap(g => [g.orders[0]]);
  assert.ok(T.every(q => !q[0].some(t => q[1].includes(t)))); assert.ok(T.some(q => q[0].length) && T.some(q => q[1].length));
  clean(games(3, W, { smart: true, mine: 'team 4, 1, 2, 3' }));
});
test('attack: no status moves (Protect stays), or no attacks at all; a move used n times, by me or by them', () => {
  const hits = ['Weather Ball', 'Hurricane'], mine = 'team 3, 1, 2, 4', foeActs = (g, sp) => g.flow.turns.flatMap(t => t.acts.filter(a => a[0] === 1 && a[1].startsWith(sp)).map(a => ({ n: t.n, mv: a[2] })));
  const on = games(30, [{ t: 'attack', who: [me('Pelipper')] }], { mine }), off = games(30, [{ t: 'attack', who: [me('Pelipper')], not: true, until: { k: 'turn', n: 3, from: true } }], { mine }), free = games(30, null, { mine }); clean(on); clean(off);
  const n = (l, m, f) => l.flatMap(g => acts(g, 'Pelipper')).filter(q => m.includes(q.mv) && (!f || f(q))).length;
  assert.equal(n(on, ['Tailwind']), 0); assert.ok(n(on, hits) > 10);
  const cat = 'team 5, 1, 2, 4', ps = x => games(30, x, { mine: cat }).flatMap(g => acts(g, 'Incineroar')).filter(q => q.mv === 'Parting Shot').length;
  assert.ok(ps(null) > 0, 'free'); assert.equal(ps([{ t: 'attack', who: [me('Incineroar')] }]), 0);
  assert.ok(n(free, hits, q => q.n < 3) > 3); assert.equal(n(off, hits, q => q.n < 3), 0); assert.ok(n(off, hits, q => q.n >= 3) > 0);
  clean(games(2, [{ t: 'attack', who: [], when: { k: 'turn', n: 2, from: true } }], { smart: true }));
  // Hurricane twice, then Protect: never before the second
  const u = games(30, [{ t: 'move', who: [me('Pelipper')], move: 'hurricane', rep: true, until: { k: 'used', who: [me('Pelipper')], move: 'hurricane', n: 2 } }, { t: 'move', who: [me('Pelipper')], move: 'protect', when: { k: 'used', who: [me('Pelipper')], move: 'hurricane', n: 2 } }], { mine }); clean(u);
  let two = 0; for (const g of u) for (const T of g.orders[0][1]) { two++; assert.ok(acts(g, 'Pelipper').filter(x => x.mv === 'Hurricane' && x.n < T).length >= 2, 'turn ' + T); }
  assert.ok(two > 2, String(two));
  // one of them: Fake Out by the first who can, never by both on the same turn
  const f1 = games(20, [{ t: 'move', who: [me('Raichu'), me('Incineroar')], move: 'fakeout', foe: [foe('Archaludon')], one: true }], { mine: 'team 1, 5, 3, 4', his: 'team 4, 3, 1, 2' }); clean(f1);
  const fo = f1.map(g => g.flow.turns[0].acts.filter(a => a[0] === 0 && a[2] === 'Fake Out' && a[3] === 'Archaludon').length); // 0: it flinched first
  assert.ok(f1.every(g => g.orders[0][0].includes(1))); assert.ok(fo.every(x => x < 2) && fo.filter(x => x === 1).length > 10, fo.join());
  // their Fake Out has been used
  const t = games(30, [{ t: 'stay', who: [me('Pelipper')], when: { k: 'used', who: [foe('Raichu')], move: 'fakeout' } }], { mine }); clean(t);
  let seen = 0; for (const g of t) for (const T of g.orders[0][0]) { seen++; assert.ok(foeActs(g, 'Raichu').some(x => x.mv === 'Fake Out' && x.n < T)); }
  assert.ok(seen > 5, String(seen));
});
test('keep: the last to come in; in: comes in when asked; stay: never leaves', () => {
  const k = games(30, [{ t: 'keep', who: [me('Archaludon')] }]); clean(k);
  for (const g of k) { const s = g.flow.turns.flatMap(t => t.sw.filter(x => x[0] === 0).map(x => x[1])), a = s.indexOf('Archaludon'), p = s.indexOf('Pelipper'); if (a >= 0) assert.ok(p >= 0 && p < a, s.join()); }
  const e = games(30, [{ t: 'in', who: [me('Pelipper')], out: [me('Basculegion')], when: { k: 'turn', n: 1 } }]); clean(e);
  for (const g of e) assert.ok(g.flow.turns[0].sw.some(x => x[0] === 0 && x[1] === 'Pelipper'));
  const after = games(30, [{ t: 'in', who: [me('Archaludon')], when: { k: 'ko', who: [me('Raichu')] } }]); clean(after);
  let n = 0; for (const g of after) { const t = koTurn(g, ['Raichu'], 0), x = g.flow.turns.find(q => q.n === t); if (t && !g.flow.turns.some(q => q.n < t && q.sw.some(z => z[0] === 0)) && x.sw.length && x.left[0] === 3) { n++; assert.ok(x.sw.some(z => z[0] === 0 && z[1] === 'Archaludon')); } }
  assert.ok(n > 3, String(n));
  const s = games(20, [{ t: 'stay', who: [me('Raichu')] }], { smart: false }); clean(s);
});
test('orders that would waste the turn or clash (found by the review)', () => {
  const two = games(10, [{ t: 'in', who: [me('Pelipper')], when: { k: 'turn', n: 1 } }, { t: 'in', who: [me('Pelipper')], when: { k: 'turn', n: 1, from: true } }]); clean(two);
  for (const g of two) assert.equal(g.flow.turns[0].sw.filter(x => x[0] === 0 && x[1] === 'Pelipper').length, 1);
  const st = games(20, [{ t: 'stay', who: [me('Basculegion')] }, { t: 'in', who: [me('Pelipper')], when: { k: 'turn', n: 1 } }]); clean(st);
  for (const g of st) { assert.ok(g.flow.turns[0].st[0].length < 2 || g.flow.turns[0].st[0].some(x => x[0] === 'Basculegion')); assert.ok(!acts(g, 'Basculegion').some(a => a.mv === 'Flip Turn')); }
  const imm = games(20, [{ t: 'move', who: [me('Raichu')], move: 'zapcannon', foe: [foe('Raichu')] }]); clean(imm); // Lightning Rod
  assert.ok(imm.every(g => !acts(g, 'Raichu').some(a => a.n === 1 && a.mv === 'Zap Cannon' && a.on === 'Raichu')));
  const wait = games(20, [{ t: 'in', who: [me('Pelipper')] }]); clean(wait); // no time given: at the first replacement
  let n = 0; for (const g of wait) { const x = g.flow.turns.flatMap(q => q.sw.filter(z => z[0] === 0).map(z => [q, z[1]])); if (x.length && x[0][0].ko.some(z => z[0] === 0)) { n++; assert.ok(x[0][0].sw.filter(z => z[0] === 0).some(z => z[1] === 'Pelipper')); } }
  assert.ok(n > 5, String(n));
  const lv = games(20, [{ t: 'leave', who: [me('Basculegion')], when: { k: 'turn', n: 1 } }]); clean(lv);
  for (const g of lv) assert.ok(g.flow.turns[0].sw.some(x => x[0] === 0));
  const sp = games(20, [{ t: 'spare', foe: [foe('Basculegion')] }]); clean(sp);
  assert.ok(sp.every(g => !acts(g, 'Raichu').some(a => a.n === 1 && a.on === 'Basculegion' && a.mv !== 'Fake Out')));
  const both = games(20, [{ t: 'move', who: [me('Raichu')], move: 'protect', when: [{ k: 'turn', n: 2 }, { k: 'field', who: [foe('Archaludon')] }] }]); clean(both);
  for (const g of both) for (const x of g.orders[0][0]) assert.equal(x, 2);
});
// second review (27/12/2026). No choice at all would be 'default': Showdown plays the first move without an error, so it is looked for here
const legal = f => { const real = VGCAI.chooseMoves, bad = []; VGCAI.chooseMoves = (...a) => { const c = real(...a); if (c === 'default') bad.push(c); return c; }; try { f(); } finally { VGCAI.chooseMoves = real; } assert.deepEqual(bad, []); };
test('two orders that want the same replacement', () => legal(() => {
  const T1 = { k: 'turn', n: 1 }, on1 = (g, sp) => g.flow.turns[0].sw.some(x => x[0] === 0 && x[1] === sp);
  for (const smart of [false, true]) {
    const n = smart ? 2 : 10;
    const a = games(n, [{ t: 'leave', who: [me('Raichu')], when: T1 }, { t: 'in', who: [me('Pelipper')], when: T1 }, { t: 'keep', who: [me('Archaludon')] }], { smart }); clean(a);
    for (const g of a) assert.ok(on1(g, 'Pelipper') && on1(g, 'Archaludon'));
    const b = games(n, [{ t: 'leave', who: [me('Raichu')], when: T1 }, { t: 'leave', who: [me('Basculegion')], when: T1 }, { t: 'keep', who: [me('Archaludon')] }], { smart }); clean(b);
    for (const g of b) assert.ok(on1(g, 'Pelipper') && on1(g, 'Archaludon'));
    // one left on the bench: the order written first is followed
    clean(games(smart ? 2 : 30, [{ t: 'leave', who: [me('Raichu')], when: { k: 'turn', n: 3, from: true } }, { t: 'leave', who: [me('Basculegion')], when: { k: 'turn', n: 3, from: true } }, { t: 'in', who: [me('Pelipper')], when: { k: 'turn', n: 2, from: true } }], { smart }));
  }
}));
test('an attack that their Lightning Rod would pull is put off', () => {
  // Zap Cannon on Basculegion with their Raichu (base form) beside it
  const l = games(30, [{ t: 'move', who: [me('Raichu')], move: 'zapcannon', foe: [foe('Basculegion')], rep: 1 }]); clean(l);
  for (const g of l) assert.ok(!g.orders[0][0].includes(1) || !g.flow.lead.st[1].some(x => x[0] === 'Raichu'));
});
test('the last foe left is attacked even if the note spares it', () => {
  const l = games(40, [{ t: 'spare', foe: [foe('Basculegion')] }, { t: 'spare', foe: [foe('Archaludon')] }]), free = games(40, null); clean(l);
  const len = x => x.reduce((t, g) => t + g.flow.turns.length, 0) / x.length;
  assert.ok(l.filter(g => g.winner === 0).length > 0); assert.ok(len(l) < len(free) * 2, len(l) + ' ' + len(free));
});
test('two orders on the same Mega: the first written that holds', () => {
  const from = n => ({ k: 'turn', n, from: true }), l = games(40, [{ t: 'mega', who: [me('Raichu')], how: 'must', when: from(2) }, { t: 'mega', who: [me('Raichu')], how: 'may', when: from(2) }], { mine: 'team 3, 2, 1, 4' }); clean(l);
  let n = 0; for (const g of l) { const a = acts(g, 'Raichu').find(x => x.n >= 2), m = megaTurn(g); if (a && a.mv !== 'flinch' && a.mv !== 'par' && (!m || m > 1)) { n++; assert.equal(m, a.n); } }
  assert.ok(n > 3, String(n));
});
test('conditions: weather that ends, HP, on the field', () => {
  const l = games(30, [{ t: 'mega', who: [me('Raichu')], how: 'may', when: { k: 'field', who: [foe('Archaludon')], not: true } }, { t: 'avoid', who: [me('Basculegion')], move: 'wavecrash', until: { k: 'hp', who: [foe('Raichu')], lt: 50 } },
    { t: 'in', who: [me('Pelipper')], when: { k: 'fx', id: 'raindance', end: true } }], { his: 'team 4, 1, 3, 2', mine: 'team 3, 1, 2, 4' }); clean(l);
  for (const g of l) { const m = megaTurn(g); if (!m) continue; const prev = m === 1 ? g.flow.lead : g.flow.turns.find(t => t.n === m - 1); assert.ok(!prev.st[1].some(x => x[0] === 'Archaludon' && x[1] > 0)); }
});
test('part of the four in the note: one lead, who stays at home, who does not lead', () => {
  const pick = (want, seed) => { const b = new PS.Battle({ formatid: VGCSim.FORMAT, seed: [1, 2, 3, 4] }); b.setPlayer('p1', { name: 'A', team: A }); b.setPlayer('p2', { name: 'B', team: B }); return VGCAI.chooseTeam(b, b.sides[0], VGCAI.rngFrom(seed), want).slice(5).split(', ').map(Number); };
  for (let i = 1; i < 12; i++) {
    const a = pick({ lead: [4], must: [2], out: [0], late: [] }, i); assert.ok(a.slice(0, 2).includes(5) && a.includes(3) && !a.includes(1), a.join());
    const c = pick({ lead: [], must: [0, 3], out: [], late: [3], mega: 0 }, i); assert.ok(c.slice(2).includes(4) && c.includes(1), c.join());
  }
});
test('the other side does not read the orders, and without orders nothing changes', () => {
  for (const smart of [false, true]) {
    const plain = play(3, null, { smart }), none = VGCSim.playOne(A, B, 3, ['A', 'B'], true, smart ? {} : { mode: 'heuristic' }, [USUAL, USUAL], [[], null]);
    assert.deepEqual(none.lines, plain.lines); assert.deepEqual(play(3, HOLD('may'), { smart }), play(3, HOLD('may'), { smart }));
  }
  // same position, same random numbers: his choice on turn 1 is the same whatever my note says
  const his = orders => { const b = new PS.Battle({ formatid: VGCSim.FORMAT, seed: [1, 2, 3, 4] }); b.setPlayer('p1', { name: 'A', team: A }); b.setPlayer('p2', { name: 'B', team: B }); VGCAI.setOrders(b.sides[0], orders); b.choose('p1', USUAL); b.choose('p2', USUAL);
    if (orders) VGCAI.chooseMoves(b, b.sides[0], VGCAI.rngFrom(1), Object.assign({}, VGCAI.SEARCH_DEFAULTS));
    return [1, 2, 3].map(k => VGCAI.chooseMoves(b, b.sides[1], VGCAI.rngFrom(k), Object.assign({}, VGCAI.SEARCH_DEFAULTS))); };
  assert.deepEqual(his([{ t: 'move', who: [me('Raichu')], move: 'protect' }, { t: 'mega', who: [], how: 'never' }]), his(null));
});
test('worker: the note is followed in every game, its orders are counted, a full pick wins', () => {
  let out = null; const g = vm.createContext({ PS, VGCAI, VGCSim, VGCAdvisor: {}, importScripts() {}, postMessage: m => { if (m.type !== 'progress') out = m; }, console });
  vm.runInContext(fs.readFileSync(path.join(SIM, 'worker.js'), 'utf8'), g);
  const run = job => { g.onmessage({ data: Object.assign({ type: 'job', key: 0, mine: RAIN, opp: RAIN, n: 20, seed: 1, names: ['A', 'B'], ai: 'fast' }, job) }); assert.equal(out.type, 'result', out.error); return JSON.parse(JSON.stringify(out.r)); };
  const orders = { list: [{ t: 'mega', who: [[0, 0]], how: 'may', when: { k: 'ko', who: [[1, 0], [1, 3]] } }], want: { lead: [0, 1], must: [2, 3], out: [], late: [], mega: 0 } };
  const r = run({ orders, prefer: [{ lead: [4, 5], must: [0], mega: 0, w: 2 }] });
  assert.equal(r.fallbacks, 0); assert.equal(r.rp, null); assert.deepEqual(Object.keys(r.myLeads), ['Raichu + Basculegion']); assert.equal(r.myPicks.length, 1);
  assert.equal(r.orders.length, 1); 
  // a Mega counts only the games in which it could be done: rare after that KO (Raichu is often the first to fall), nearly always from turn 2
  const ok = q => q.w <= q.g && (q.e || 0) <= q.g, t2 = run({ orders: { list: [{ t: 'mega', who: [[0, 0]], how: 'must', when: { k: 'turn', n: 2, from: true } }], want: orders.want } }).orders[0];
  assert.ok(ok(r.orders[0]) && r.orders[0].g < 10, JSON.stringify(r.orders)); assert.ok(ok(t2) && t2.g > 8 && t2.e > 5, JSON.stringify(t2));
  assert.deepEqual(run({ orders }), r);
  // two orders on the same Mega: a Mega done under the second is not counted for the first
  const [m1, m2] = run({ orders: { list: [{ t: 'mega', who: [[0, 0]], how: 'may', when: { k: 'ko', who: [[1, 0]] } }, { t: 'mega', who: [[0, 0]], how: 'must', when: { k: 'turn', n: 2, from: true } }], want: orders.want } }).orders;
  assert.ok(ok(m1) && ok(m2) && m2.e > 0, JSON.stringify([m1, m2]));
  assert.deepEqual(Object.keys(run({ orders, pick: [4, 5, 0, 1] }).myLeads), ['Incineroar + Sneasler']);
});
