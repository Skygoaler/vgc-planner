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
function fake(power) {
  const log = [], reading = { me: { s: 1, p: 'a' }, he: { s: 1, p: 'z' }, probs: [], foes: ['z'] };
  return { log, est: [], run: async (jobs, done) => jobs.map(j => {
    log.push(j); if (done) done(j);
    if (j.op === 'read') return reading;
    if (j.op === 'swap') return j.pairs.map(() => reading);
    if (j.op === 'duels') return j.opps.map(() => [['z', 'Tackle', 50, 'Tackle', 50, 1]]);
    if (j.op === 'role') return { n: j.n || 84, got: j.opp === 'zz' ? 0 : j.n || 84, sim: !!j.tops, top: j.tops || null };
    if (j.op === 'show') return { win: [j.games.length], lose: [] };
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
    assert.equal(P.filter(j => j.ai === 'fast').reduce((t, j) => t + j.n, 0), 200 + 40 * r.cands.length + 480 + 600);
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
test('synergy needs enough top teams, not one', () => {
  const x = { team: ['a', 'b', 'c'].map(b => ({ base: b })), metaTeams: [['a', 'b', 'rare']].concat(Array.from({ length: 5 }, () => ['a', 'b', 'often']), Array.from({ length: 9 }, () => ['q', 'w'])) };
  const s = A.synergy(x); assert.equal(s.rare, undefined); assert.ok(s.often > 0);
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
  assert.ok(e.log.filter(j => j.op === 'play').every(j => j.mine.split('\n\n').length === 6)); assert.ok(t.more.duels && t.duels);
  assert.ok(r.cands.some(c => !c.more)); assert.ok(r.cands.length <= 22);
  const o = await A.search(input(6, 2, { locked: [0, 1, 2, 3, 4], metaTeams: rain() }), fake({ l: 0.15, m: 0.15 })); assert.ok(o.cands.every(c => !c.more));
});
test('a team of four is filled with a pair and compared with the two most common ones', async () => {
  const e = fake({ l: 0.2, m: 0.2 }), r = await A.search(input(4, 2, { metaTeams: rain() }), e);
  assert.ok(e.log.filter(j => j.ai === 'smart').every(j => j.mine.split('\n\n').length === 6)); assert.ok(r.cands.every(c => c.more)); assert.deepEqual([r.tips[0].set.id, r.tips[0].more.set.id].sort(), ['l', 'm']);
});
