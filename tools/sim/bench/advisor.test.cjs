/* node --test tools/sim/bench/advisor.test.cjs : the rules of advisor.js with a fake engine (no game is played) */
'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs');
require('vm').runInThisContext(fs.readFileSync(__dirname + '/../advisor.js', 'utf8'));
const A = VGCAdvisor;
const mon = (id, o) => Object.assign({ id, base: id, mega: false, item: 'i' + id, text: id, util: 0, n: 1 }, o);
const pair = (up, down, n) => { const b = [], c = []; for (let i = 0; i < n; i++) { b.push(i < up ? 0 : i < up + down ? 1 : i % 2); c.push(i < up ? 1 : i < up + down ? 0 : i % 2); } return [[b], [c]]; };

test('verdict', () => {
  const v = (u, d) => A.verdict(...pair(u, d, 400), 2.24);
  assert.equal(v(0, 0).kind, 'no');
  const ok = v(90, 34); assert.equal(ok.kind, 'ok'); assert.equal(Math.round(ok.diff), 14); assert.ok(ok.lo > 0);
  assert.equal(v(72, 48).kind, 'maybe'); assert.equal(v(66, 58).kind, 'no');
  const [b, c] = pair(90, 34, 400); c[0][5] = null; assert.equal(A.verdict(b, c, 2.24).n, 399);
  assert.equal(A.rate([[1, 1, 1, 1], [0, 0, null]]), 50);
  assert.deepEqual([5, 3, 1].map(k => A.perOpp(400, k)), [80, 134, 400]);
});
test('legal', () => {
  const T = [mon('a', { mega: true }), mon('b', { mega: true }), mon('c')];
  assert.equal(A.legal(T, 2, mon('m', { mega: true })), false);
  assert.equal(A.legal(T, 0, mon('m', { mega: true })), true);
  assert.equal(A.legal(T, 2, mon('d', { item: 'ia' })), false);
  assert.equal(A.legal(T, 0, mon('d', { item: 'ia' })), true);
  assert.equal(A.legal(T, 2, mon('ax', { base: 'a' })), false);
  assert.equal(A.legal(T, 2, mon('cx', { base: 'c' })), false);
});
test('fall counts on all the games', () => {
  const r = (loss, early) => ({ out: Array(loss).fill(0), fall: { K: { loss, early, by: { R: early } } } });
  assert.equal(A.sumFall([r(5, 2), r(5, 2)]).top, null);
  assert.deepEqual(A.sumFall([r(5, 2), r(5, 3)]).top, { sp: 'K', loss: 10, early: 5, by: ['R'] });
  assert.equal(A.sumFall([r(20, 5)]).top, null);
});
/* fake engine: every Pokemon has a strength, a game is won when the strength of the team beats a number that depends on the seed */
const trait = o => Object.assign({ roles: ['speed', 'guard', 'disrupt'], def: { Ground: 1, Water: 1, Dark: 1 }, gives: [], types: ['Normal'], psy: false, wxSpeed: [] }, o);
function fake(power, built) {
  const log = [], reading = { me: { s: 1, p: 'a' }, he: { s: 1, p: 'z' }, probs: [], foes: ['z'] };
  return { log, est: [], run: async (jobs, done) => jobs.map(j => {
    log.push(j); if (done) done(j);
    if (j.op === 'read') return reading;
    if (j.op === 'swap') return j.pairs.map(() => reading);
    if (j.op === 'duels') return j.opps.map(() => [['z', 'Tackle', 50, 'Tackle', 50, 1]]);
    if (j.op === 'role') return { n: j.n || 84, got: j.opp === 'zz' ? 0 : j.n || 84, sim: !!j.tops, top: j.tops || null };
    if (j.op === 'show') return { win: [j.games.length], lose: [] };
    if (j.op === 'traits') return j.sets.map(t => trait(built && built[t]));
    if (j.op === 'match') return j.sets.map(t => ({ v: j.opps.map(() => [0]), can: j.opps.map(() => [{ d: [], g: 0 }]), num: t, sets: [], gives: [], wants: [] }));
    const p = 0.4 + j.mine.split('\n\n').reduce((t, m) => t + (power[m] || 0), 0);
    return { fallbacks: 0, fall: {}, tops: [{ k: { lead: ['a', 'b'], back: ['c', 'd'], idx: [0, 1, 2, 3], g: j.n, w: 0, fin: {}, mega: {} } }, {}], games: j.keep ? Array.from({ length: j.n }, (_, i) => ({ i: j.from + i })) : [], out: Array.from({ length: j.n }, (_, i) => { const x = Math.sin((j.seed + i) * 12.9898 + j.opp.length) * 43758.5453; return x - Math.floor(x) < p ? 1 : 0; }) };
  }), estimate(r) { this.est.push(r); } };
}
const input = (n, k, o) => Object.assign({ team: ['a', 'b', 'c', 'd', 'e', 'f'].slice(0, n).map(i => mon(i)), locked: [], opps: Array.from({ length: k }, (_, i) => ({ name: 'o' + i, text: 'z'.repeat(i + 1), pick: i ? null : [0, 1, 2, 3] })), pool: ['g', 'h', 'i', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's', 't'].map(i => mon(i)), metaTeams: [['a', 'b', 'g'], ['a', 'c', 'g'], ['a', 'b', 'h'], ['a', 'x', 'h']], games: 250 }, o);

test('finds the strong one, on seeds never used before', async () => {
  for (const k of [1, 2, 5]) {
    const e = fake({ l: 0.3 }), r = await A.search(input(6, k), e), P = e.log.filter(j => j.op === 'play');
    assert.equal(r.tips[0].set.id, 'l'); assert.equal(r.tips[0].kind, 'ok');
    const seeds = ai => new Set(P.filter(j => j.ai === ai).flatMap(j => Array.from({ length: j.n }, (_, i) => j.seed + i)));
    const f = seeds('fast'); assert.ok([...seeds('smart')].every(s => !f.has(s)));
    assert.equal(r.tried.length, 3); assert.ok(P.filter(j => j.ai === 'fast').reduce((t, j) => t + j.n, 0) <= (() => { let n = r.cands.length, g = A.perOpp(200, k) * k + 6 * A.perOpp(A.CFG.without, k) * k; A.CFG.rounds.forEach((q, i) => { if (n <= q.keep && i < A.CFG.rounds.length - 1) return; g += A.perOpp(q.games, k) * k * n; n = Math.min(n, q.keep); }); return g; })());
    assert.equal(P.filter(j => j.ai === 'smart').reduce((t, j) => t + j.n, 0), 1000);
    assert.ok(P.every(j => String(j.oppPick) === (j.opp === 'z' ? '0,1,2,3' : 'undefined')));
    assert.notEqual(r.tried[0].set.base, r.tried[1].set.base);
    assert.equal(e.est.length, 1); assert.equal(e.est[0].tips, undefined);
  }
});
test('nothing better, nothing advised; same input, same result', async () => {
  const a = await A.search(input(6, 5), fake({})), b = await A.search(input(6, 5), fake({}));
  assert.equal(a.tips.length, 0); assert.deepEqual(a, b);
});
test('locked Pokemon never leave', async () => {
  const r = await A.search(input(6, 2, { locked: [0, 1, 2, 3, 4] }), fake({ l: 0.3 }));
  assert.ok(r.cands.length && r.cands.every(c => c.out === 'f'));
});
test('a team to fill is compared with the obvious choice', async () => {
  const e = fake({}), r = await A.search(input(5, 2), e);
  assert.equal(r.mode, 'fill'); assert.equal(r.obvious.id, 'g'); assert.equal(r.tips[0].kind, 'obvious');
  assert.ok(e.log.filter(j => j.ai === 'smart').every(j => j.mine.split('\n\n').length === 6));
  const s = await A.search(input(5, 2), fake({ l: 0.35 })); assert.equal(s.tips[0].set.id, 'l');
});
test('who leaves is decided by the games of the team without each one, not by the plans', async () => {
  // the team wins more without e, d and c (they weigh it down): only those three leave
  const e = fake({ c: -0.1, d: -0.12, e: -0.15 }), r = await A.search(input(6, 2), e);
  assert.deepEqual([...new Set(r.cands.map(c => c.out))].sort(), ['c', 'd', 'e']); assert.equal(r.without.length, 6);
  const l = await A.search(input(6, 2, { locked: [4] }), fake({ c: -0.1, d: -0.12, e: -0.15 })); assert.ok(l.cands.every(c => c.out !== 'e')); assert.equal(l.without.length, 5);
});
test('a card can name what gives a role', () => {
  assert.deepEqual(A.roleBy('guard', ['closecombat', 'wideguard'], ['scrappy'], ''), ['mv', 'wideguard']); assert.deepEqual(A.roleBy('guard', ['fakeout'], ['intimidate'], ''), ['ab', 'intimidate']);
  assert.deepEqual(A.roleBy('speed', ['icywind'], [], ''), ['mv', 'icywind']); assert.equal(A.roleBy('speed', ['protect'], ['levitate'], ''), null);
});
test('messages before starting', () => {
  assert.match(A.check(input(6, 0)), /almeno un matchup/); assert.match(A.check(input(6, 6)), /massimo 5/);
  assert.match(A.check(input(3, 1)), /almeno 4/); assert.match(A.check(input(6, 1, { locked: [0, 1, 2, 3, 4, 5] })), /Sblocca/);
  assert.equal(A.check(input(5, 1, { locked: [0, 1, 2, 3, 4] })), null);
});
test('games of a version against an opponent stay on one worker', () => {
  const jobs = []; for (let r = 0; r < 3; r++) for (const v of ['a', 'b', 'c', 'd']) jobs.push({ op: 'play', mine: v, opp: 'z', n: 1 });
  const own = {}, next = A.queue(jobs, own), by = {}, seen = new Set();
  for (let i = 0; i < 12; i++) { const k = next(i % 2); seen.add(k); (by[jobs[k].mine] = by[jobs[k].mine] || new Set()).add(i % 2); }
  assert.equal(seen.size, 12); assert.equal(next(0), -1); assert.ok(Object.values(by).every(s => s.size === 1));
});
test('two forms of a species are not together; what only moved is no merit and no fault', () => {
  assert.equal(A.legal([mon('basculegion', { num: 902 })], null, mon('basculegionf', { num: 902 })), false);
  const c = (foe, by) => ({ t: 'closer', sev: 1, foe, by }), r = (probs, ans, neu) => ({ probs, ans, stop: {}, neu });
  const b = [r([c('R', ['x'])], { R: [['x', '']], M: [['y', '']] })];
  assert.deepEqual(A.compare(b, [r([c('M', ['y'])], { R: [['x', '']], M: [['y', '']] }, 'n')]), { fixes: [], adds: [] });
  const d = A.compare(b, [r([c('M', [])], { R: [['x', ''], ['n', 'trickroom']], M: [] }, 'n')]);
  assert.equal(d.fixes[0].how, 'trickroom'); assert.equal(d.adds[0].foe, 'M');
});
test('losing the pair that took the closer away is a fault; the obvious choice says how it was found', () => {
  const p = (sev, two) => ({ t: 'closer', sev, foe: 'X', by: [], two }), r = probs => ({ probs, ans: { X: [] }, stop: {}, neu: 'N' });
  assert.equal(A.compare([r([p(1, ['A', 'B'])])], [r([p(3, null)])]).adds.length, 1);
  const x = { team: ['q', 'w', 'e', 'r'].map(b => ({ base: b })), pool: [{ base: 'z', n: 1, item: 'i' }], metaTeams: [['z', 'y'], ['z', 'k']] };
  assert.equal(A.obvious(x).shared, 0);
});
test('synergy is read from the sets, not from how often two species are seen together', () => {
  const T = (id, f, o) => Object.assign(trait(o), { id, f: Object.assign({ mv: [], abs: [], item: '', ground: true, ter: '', sets: [], setup: false, spe: 100, bulk: 1, pow: 1, att: [] }, f) }), ctx = { u: [40, 20], spe: [90, 150, 190], pow: 5, bulk: 5 };
  const hit = (t, o) => Object.assign({ id: t.toLowerCase(), t, all: false, spread: false, pri: 0 }, o), ks = (c, m) => A.bond(c, [m], ctx).links.map(l => l.k).sort();
  const sun = T('sun', { sets: ['sunnyday'] }, { gives: ['sunnyday'] }), rain = T('rain', { sets: ['raindance'] }, { gives: ['raindance'] }), chl = T('chl', {}, { wxSpeed: ['sunnyday'] });
  assert.deepEqual(ks(sun, chl), ['weather']); assert.ok(A.bond(sun, [chl], ctx).s > 0);
  assert.deepEqual(ks(rain, chl), ['wxClash']); assert.deepEqual(ks(rain, sun), ['wxClash']); assert.ok(A.bond(rain, [chl], ctx).s < 0);
  // a move that lives on the terrain is a stronger link than a type it helps; Psychic Terrain stops the priority of its own side
  const psy = T('psy', { ter: 'Psychic' }), exp = T('exp', { mv: ['expandingforce'], att: [hit('Psychic')] }), jet = T('jet', { att: [hit('Water', { id: 'aquajet', pri: 1 })] });
  assert.ok(A.bond(psy, [exp], ctx).s > A.bond(psy, [T('p2', { att: [hit('Psychic')] })], ctx).s); assert.deepEqual(ks(psy, jet), ['prio']);
  assert.deepEqual(ks(psy, T('grs', { ter: 'Grass' })), ['terClash']);
  // Tailwind counts for the foes it lets a team-mate outrun, not for one that is already faster
  const wind = T('wind', { mv: ['tailwind'] }), two = [hit('Normal'), hit('Normal')], v = spe => (A.helps(wind, T('b', { spe, att: two }), ctx).speed || [0])[0];
  assert.equal(v(100).toFixed(2), '0.67'); assert.equal(v(200), 0);
  // types and duels: who covers me, and who shares my weakness
  const fire = T('fire', {}, { def: { Water: 2, Ground: 2 } }), wat = T('wat', {}, { def: { Water: 0.5, Ground: 1 } }), rock = T('rock', {}, { def: { Water: 2, Ground: 1 } });
  assert.deepEqual(A.helps(wat, fire, ctx).types, [0.5, ['Water']]); assert.deepEqual(A.harms(rock, fire, ctx).weak, [0.5, ['Water']]); assert.ok(A.bond(wat, [fire], ctx).s > A.bond(rock, [fire], ctx).s);
  assert.deepEqual(A.helps(Object.assign({}, wat, { win: [true, false] }), Object.assign({}, fire, { win: [false, false] }), ctx).checks, [40 / 60, [0]]);
});
test('a Pokemon that does badly against one opponent stays on the bench: it is not thrown away', () => {
  const m = (...v) => ({ v: v.map(x => [x]), can: v.map(() => [{ d: [], g: 0 }]) }), pool = [mon('two'), mon('flat')];
  const L = A.shortList(pool, [m(0.6, 0.6, -0.9), m(0.15, 0.15, 0.15)], [['z'], ['z'], ['z']], [[], [], []], null, null, [0.1, 0.1, 0.1]);
  assert.equal(pool[L[0].k].id, 'two');
});
test('every finalist has its card: duels, fours counted on the games of that opponent', async () => {
  const e = fake({ l: 0.3 }), r = await A.search(input(6, 3), e);
  r.tried.forEach(t => { assert.equal(t.role.length, 3); assert.equal(t.duels.length, 3); assert.equal(t.old.length, 3); });
  const R = e.log.filter(j => j.op === 'role' && j.tops); assert.equal(R.length, 9); assert.ok(R.every(j => j.tops[0].k.g === 84));
  assert.equal(e.est[0].first.length, 3); assert.ok(e.est[0].first.every(t => t.role.length === 3)); assert.deepEqual(r.base.four[0], { lead: ['a', 'b'], back: ['c', 'd'] });
});
test('the first ones keep how they did; the advice has its flowcharts only where it is brought', async () => {
  const e = Object.assign(fake({ l: 0.3 }), { flows: true }), r = await A.search(input(6, 3), e);
  assert.ok(r.first.length && r.first.every(t => t.sel && t.sel.n >= 40 && t.sel.wr >= 0));
  assert.deepEqual(r.tips[0].flows, [{ win: [84], lose: [] }, null, { win: [84], lose: [] }]);
  assert.ok(e.log.filter(j => j.keep).every(j => j.ai === 'smart' && j.mine.includes('l') || j.mine !== 'a\n\nb\n\nc\n\nd\n\ne\n\nf'));
  assert.equal((await A.search(input(6, 3), fake({ l: 0.3 }))).tips[0].flows, undefined);
});
test('the checked result arrives before the flowcharts: stopping there loses only them', async () => {
  let got = null; const e = Object.assign(fake({ l: 0.3 }), { flows: true, checked: r => { got = r; } }), run = e.run;
  e.run = (jobs, on) => jobs.some(j => j.op === 'show') ? Promise.reject(new Error('stop')) : run(jobs, on);
  await assert.rejects(A.search(input(6, 3), e), /stop/);
  assert.ok(got && got.tips.length && got.tips[0].kind === 'ok' && got.tried.length && got.base);
});
test('a clear gain against one opponent is worth showing, unless the others pay for it', () => {
  const one = (up, down, n) => { const p = pair(up, down, n); return [p[0][0], p[1][0]]; }, v = L => A.verdict(L.map(x => x[0]), L.map(x => x[1]), 2.39);
  const a = v([one(30, 10, 84), one(16, 21, 84), one(16, 24, 84)]); assert.equal(a.kind, 'part'); assert.deepEqual(a.byOpp.map(q => q.up), [true, false, false]);
  assert.equal(v([one(30, 10, 84), one(10, 25, 84), one(10, 25, 84)]).kind, 'no');
  assert.equal(v([one(16, 18, 84), one(18, 16, 84)]).kind, 'no');
});
test('who solves one match-up goes on next to who is a little better everywhere, and both types stay', () => {
  const c = (id, wr, reach, more) => ({ p: { id, set: { base: 's' + id }, more: more && { set: { base: more } } }, wr, reach });
  const L = [c(0, 55, 2), c(1, 54, 1), c(2, 53, 9), c(3, 50, 0, 'x'), c(4, 49, 0, 'y')];
  assert.deepEqual(A.goOn(L, 3, true).map(q => q.p.id), [0, 2, 3]);
  assert.deepEqual(A.goOn(L.slice(0, 3), 3, true).map(q => q.p.id), [0, 2, 1]);
});
const rain = () => { const T = []; for (let i = 0; i < 8; i++) T.push(['l', 'm', 'q', 'r']); for (let i = 0; i < 30; i++) T.push(['g', 'h', 'i', 'n']); return T; };
test('two places: a core of the top teams comes in as a pair, and takes both places', async () => {
  const e = fake({ l: 0.15, m: 0.15 }), r = await A.search(input(6, 2, { locked: [0, 1, 2, 3], metaTeams: rain() }), e), t = r.tips[0];
  assert.ok(t.more); assert.deepEqual([t.set.id, t.more.set.id].sort(), ['l', 'm']); assert.deepEqual([t.out, t.more.out].sort(), ['e', 'f']); assert.ok(t.core.n >= 5);
  assert.ok(e.log.filter(j => j.op === 'play' && j.seed >= A.CFG.seeds.select).every(j => j.mine.split('\n\n').length === 6)); assert.ok(t.more.duels && t.duels);
  assert.ok(r.cands.some(c => !c.more)); assert.ok(r.cands.length <= A.CFG.ones + A.CFG.pairs);
  const o = await A.search(input(6, 2, { locked: [0, 1, 2, 3, 4], metaTeams: rain() }), fake({ l: 0.15, m: 0.15 })); assert.ok(o.cands.every(c => !c.more));
});
test('a team of four is filled with a pair and compared with the two most common ones', async () => {
  const e = fake({ l: 0.2, m: 0.2 }), r = await A.search(input(4, 2, { metaTeams: rain() }), e);
  assert.ok(e.log.filter(j => j.ai === 'smart').every(j => j.mine.split('\n\n').length === 6)); assert.ok(r.cands.every(c => c.more)); assert.deepEqual([r.tips[0].set.id, r.tips[0].more.set.id].sort(), ['l', 'm']);
});
const T = (id, o) => Object.assign({ id }, trait(Object.assign({ roles: [] }, o)));
test('how a team is built: missing roles, shared weaknesses, the ones the plan justifies', () => {
  const w = t => ({ def: Object.assign({ Ground: 1, Water: 1, Dark: 1 }, t) });
  const g = A.build([T('a', w({ Ground: 2 })), T('b', w({ Ground: 2 })), T('c', w({ Ground: 4 })), T('d', w({ Ground: 0 }))]);
  assert.deepEqual(g.weak.map(x => [x.t, x.by.length, x.res]), [['Ground', 3, 1]]); assert.deepEqual(g.missing, ['speed', 'guard', 'disrupt']);
  assert.equal(A.build([T('a', w({ Ground: 2 })), T('b', w({ Ground: 2 })), T('c', w({ Ground: 2 })), T('d', w({ Ground: 0 })), T('e', w({ Ground: 0.5 }))]).weak.length, 0);
  const wet = x => ['a', 'b', 'c'].map((i, k) => T(i, Object.assign(w({ Water: 2 }), { gives: k ? [] : x })));
  assert.equal(A.build(wet([])).weak.length, 1); assert.equal(A.build(wet(['sunnyday'])).weak.length, 0);
  const psy = p => ['a', 'b', 'c'].map(i => T(i, Object.assign(w({ Dark: 2 }), { types: ['Psychic'], psy: p })));
  assert.equal(A.build(psy(false)).weak.length, 1); assert.equal(A.build(psy(true)).weak.length, 0);
  const swim = T('s', { wxSpeed: ['raindance'] }); assert.ok(A.build([swim]).missing.includes('speed')); assert.ok(!A.build([swim, T('p', { gives: ['raindance'] })]).missing.includes('speed'));
});
test('a hole in the meta is told and takes no points away', () => {
  const m = (id, roles, ...win) => T(id, { roles, win }), th = ['K', 'R', 'Z'].map(id => ({ id, u: 20 }));
  const q = A.balance(A.build([m('a', ['speed'], true, true, false), m('b', [], true, true, false), m('c', [], false, true, false)]), A.build([m('b', [], true, true, false), m('c', [], false, true, false), m('n', ['guard'], false, true, true)]), th);
  assert.deepEqual(q.holes.map(h => [h.id, h.was, h.now]), [['K', 2, 1]]); assert.deepEqual(q.better.map(h => h.id), ['Z']); assert.deepEqual([q.plus, q.minus], [['guard'], ['speed']]);
  const rare = A.balance({ roles: {}, weak: [], ans: [['a', 'b']] }, { roles: {}, weak: [], missing: [], ans: [[]] }, [{ id: 'K', u: 12 }]); assert.deepEqual([rare.drops.length, rare.holes.length], [1, 0]);
  assert.equal(A.worthOf(q), 0); assert.equal(A.worthOf(Object.assign({}, q, { holes: [] })), A.worthOf(q)); assert.ok(A.worthOf(Object.assign({}, q, { minus: [] })) > 0);
});
test('the same candidates with and without the meta; its holes are on the cards', async () => {
  const duel = e => { const run = e.run; e.run = async (jobs, on) => { const R = await run(jobs, on); jobs.forEach((j, i) => { if (j.op === 'duels' && j.opps[0].startsWith('K')) R[i] = [[['K', 'Tackle', j.set === 'l' ? 10 : 100, 'Tackle', 50, 1]]]; }); return R; }; return e; };
  const locked = [0, 1, 2, 3, 4], a = await A.search(input(6, 2, { locked }), fake({ l: 0.3 })), b = await A.search(input(6, 2, { locked, threats: [{ id: 'k', u: 20, text: 'K' }] }), duel(fake({ l: 0.3 })));
  assert.deepEqual(a.cands.map(c => c.set.id), b.cands.map(c => c.set.id)); assert.equal(b.tips[0].set.id, 'l'); assert.equal(b.tips[0].kind, 'ok');
  assert.equal(b.build.ans[0].length, 6); assert.deepEqual(b.tips[0].bal.holes, []);
  const lone = duel(fake({ l: 0.3 })), run = lone.run; lone.run = async (jobs, on) => { const R = await run(jobs, on); jobs.forEach((j, i) => { if (j.op === 'duels' && j.opps[0].startsWith('K') && !['a', 'f'].includes(j.set)) R[i] = [[['K', 'Tackle', 10, 'Tackle', 50, 1]]]; }); return R; };
  const h = await A.search(input(6, 2, { locked, threats: [{ id: 'k', u: 20, text: 'K' }] }), lone);
  assert.deepEqual([h.tips[0].bal.holes[0].was, h.tips[0].bal.holes[0].now], [2, 1]); assert.equal(h.tips[0].kind, 'ok');
});
test('a missing role and a shared weakness have their places among the candidates', async () => {
  const none = { roles: [] }, soft = { def: { Ground: 2, Water: 1, Dark: 1 } }, B = {}; 'abcdef'.split('').forEach(i => { B[i] = Object.assign({}, none, soft); }); 'ghimnopqrst'.split('').forEach(i => { B[i] = none; });
  B.s = { roles: ['speed'] }; B.t = { roles: [], def: { Ground: 0, Water: 1, Dark: 1 } };
  const r = await A.search(input(6, 2), fake({}, B)), of = w => r.cands.filter(c => c.way === w).map(c => c.set.id);
  assert.ok(of('role').includes('s')); assert.ok(of('cover').includes('t')); assert.ok(r.cands.length <= A.CFG.cands);
});

test('tweak: same six Pokemon, one set changed', async () => {
  // fake engine: 'forte' wins every game, 'x*' lose, the rest alternates
  const seen = [], win = (m, i) => /forte/.test(m) ? 1 : /xx/.test(m) ? 0 : i % 2, env = () => ({ run: async jobs => jobs.map(j => { seen.push(j); return { out: Array.from({ length: j.n }, (_, i) => win(j.mine, j.seed + i)), fallbacks: 0 }; }), phase: () => {} });
  const team = ['a', 'b', 'c', 'd', 'e', 'f'], opps = [{ name: 'o', text: 'O' }, { name: 'p', text: 'P' }], list = Array.from({ length: 9 }, (_, k) => ({ i: k % 3, text: 'xx' + k, gain: 1 })); list[7].text = 'forte';
  const r = await A.tweak({ team, opps, list, games: 250, seed: 5 }, env());
  assert.equal(r.tried.length, 3); assert.equal(r.tried[0].k, 7); assert.equal(r.tried[0].kind, 'ok'); assert.equal(r.base.n, 250); assert.equal(new Set(r.tried.map(t => list[t.k].i)).size, 3);
  assert.ok(seen.some(j => j.mine === 'a\n\nforte\n\nc\n\nd\n\ne\n\nf')); assert.ok(r.sel.filter(Boolean).length === 9);
  // the check never plays the games of the selection; few changes go straight to it
  const sm = seen.filter(j => j.ai === 'smart').map(j => j.seed), fa = seen.filter(j => j.ai === 'fast').map(j => j.seed); assert.ok(!sm.some(s => fa.includes(s)));
  seen.length = 0; const two = await A.tweak({ team, opps, list: list.slice(0, 2), games: 250 }, env()); assert.equal(two.tried.length, 2); assert.ok(seen.every(j => j.ai === 'smart'));
  assert.deepEqual((await A.tweak({ team, opps, list: [], games: 250 }, env())).tried, []);
  await assert.rejects(A.tweak({ team, opps: [], list, games: 250 }, env()));
});
