/* node --test tools/sim/bench/learn.test.cjs : starting plans from the saved match-ups (want.plan in ai.js, src 'mu' in worker.js) */
'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path'), vm = require('vm');
const lib = require('./lib.cjs');
const SIM = path.join(__dirname, '..');
lib.load(process.env.AI || undefined);
const text = f => fs.readFileSync(path.join(SIM, 'teams', f), 'utf8'), MINE = text('sun-lpz.txt'), OPP = text('lorcy.txt');
const A = VGCSim.toSets(MINE), B = VGCSim.toSets(OPP);
const start = () => { const b = new PS.Battle({ formatid: VGCSim.FORMAT, seed: [1, 2, 3, 4] }); b.setPlayer('p1', { name: 'A', team: A }); b.setPlayer('p2', { name: 'B', team: B }); return b; };
const pickOf = p => ({ p: p.p, speed: p.speed, setter: p.setter, grow: p.grow, weather: p.weather, wxSetter: p.wxSetter, veil: p.veil });

test('the plan asked for is the plan played, also when it is not the best one', () => {
  const b0 = start(), plans = VGCAI.gamePlans(b0, b0.sides[0]);
  let n = 0;
  for (const p of plans) {
    const b = start(), s = b.sides[0], order = s.pokemon.slice(), rest = p.sub.filter(i => i !== p.p);
    const c = VGCAI.chooseTeam(b, s, VGCAI.rngFrom(5), { lead: [p.p, rest[0]], must: rest, mega: p.mega, plan: pickOf(p) });
    assert.equal(c, 'team ' + [p.p, rest[0], ...p.sub.filter(i => i !== p.p && i !== rest[0])].map(i => i + 1).join(', '));
    assert.deepEqual(s.pokemon, order);
    const g = VGCAI.GAME_PLAN.get(s);
    assert.ok(g, 'no plan'); assert.equal(g.pKey, '0' + A[p.p].species); assert.ok(!g.read);
    for (const k of ['speed', 'weather', 'style', 'mega']) assert.equal(k === 'mega' && g[k] >= 0 ? p.sub[g[k]] : g[k], p[k], k);
    n++;
  }
  assert.ok(n > 4);
});
test('a plan these four cannot play is ignored; without a plan nothing changes', () => {
  const run = plan => { const b = start(), s = b.sides[0], c = VGCAI.chooseTeam(b, s, VGCAI.rngFrom(5), { lead: [0, 4], must: [1, 3], mega: 0, plan }); return [c, VGCAI.GAME_PLAN.has(s)]; };
  const plain = run(undefined);
  assert.equal(plain[1], false);
  assert.deepEqual(run({ p: 2, speed: '', setter: -1, grow: -1, weather: '', wxSetter: -1, veil: -1 }), plain); // the finisher stays home
  assert.deepEqual(run({ p: 0, speed: 'tailwind', setter: 5, grow: -1, weather: '', wxSetter: -1, veil: -1 }), plain); // who sets Tailwind stays home
});

/* the worker, in this thread */
function play(job) {
  let out = null;
  const g = vm.createContext({ PS, VGCAI, VGCSim, VGCAdvisor: {}, importScripts() {}, postMessage: m => { if (m.type !== 'progress') out = m; }, console });
  vm.runInContext(fs.readFileSync(process.env.WORKER || path.join(SIM, 'worker.js'), 'utf8'), g);
  (g.onmessage || g.self && g.self.onmessage)({ data: Object.assign({ type: 'job', key: 0, mine: MINE, opp: OPP, seed: 1, names: ['A', 'B'], ai: 'fast' }, job) });
  assert.equal(out.type, 'result', out.error); return JSON.parse(JSON.stringify(out.r));
}
const RP = [{ lead: [0, 4], must: [3, 1], mega: 0, w: 2 }, { lead: [3, 4], must: [0], mega: 0, w: 1 }];
const MU = [{ src: 'mu', lead: [2, 5], must: [0, 4], mega: 0, w: 1, plan: { p: 2, speed: 'tailwind', setter: 5, grow: -1, weather: '', wxSetter: -1, veil: -1 } }];
test('won replays and saved match-ups take turns in 80% of the games', () => {
  const r = play({ n: 100, prefer: RP.concat(MU), share: 0.8 }), g = s => r.rp.plans.filter(p => (p.src || 'rp') === s).reduce((t, p) => t + p.g, 0);
  assert.deepEqual([g('rp'), g('mu'), r.rp.aiG], [40, 40, 20]);
  assert.equal(r.fallbacks, 0); assert.equal(r.crashed, 0);
  assert.deepEqual(play({ n: 100, prefer: RP.concat(MU), share: 0.8 }), r);
});
test('three replays do not push the match-ups out', () => {
  const r = play({ n: 20, prefer: RP.concat(RP[0], MU), share: 0.8 });
  assert.equal(r.rp.plans.length, 4); assert.equal(r.rp.plans[3].g, 8);
});

/* muPrefer of index.html: which saved match-ups become starting plans */
const page = fs.readFileSync(path.join(lib.ROOT, 'index.html'), 'utf8'), from = page.indexOf('  function muNear('), src = page.slice(from, page.indexOf('\n  function simJob(', from));
const baseId = id => id.replace(/mega$/, '');
const ME = ['salamencemega', 'basculegion', 'primarina', 'kingambit', 'sneasler', 'archaludon'], FOE = ['sneasler', 'rillaboom', 'salamencemega', 'heatran', 'raichu', 'primarina'];
const rec = o => Object.assign({ learn: 5, sig: JSON.stringify(ME.map(s => ({ s }))), fixed: null, item: { m: FOE, four: [{ lead: ['salamencemega', 'basculegion'], back: ['primarina', 'sneasler'], mega: [['salamencemega', 8]] }],
  plan: [{ a: { p: 'basculegion', speed: 'tailwind', setter: 'salamencemega', grow: '', weather: '', wx: null, veil: null } }] } }, o);
const pref = (items, me = ME, foe = FOE) => JSON.parse(JSON.stringify(vm.runInNewContext(src + ';muPrefer(me,foe)', { MU: { items }, baseId, me, foe })));
const swap = (l, k, x) => l.map((v, i) => k.includes(i) ? x + i : v);
test('page: a marked match-up gives four, Mega and plan', () => {
  const [p] = pref([rec()]);
  assert.deepEqual([p.src, p.lead, p.must, p.mega, p.plan], ['mu', [0, 1], [2, 4], 0, { p: 1, speed: 'tailwind', setter: 0, grow: -1, weather: '', wxSetter: -1, veil: -1 }]);
});
test('page: only marked, only with 4 of 6 on both sides', () => {
  assert.equal(pref([rec({ learn: 0 }), rec({ learn: undefined })]).length, 0);
  assert.equal(pref([rec()], ME, swap(FOE, [0, 1], 'x')).length, 1);
  assert.equal(pref([rec()], ME, swap(FOE, [0, 1, 2], 'x')).length, 0);
  assert.equal(pref([rec()], swap(ME, [3, 5], 'x')).length, 1);
  assert.equal(pref([rec()], swap(ME, [2, 3, 5], 'x')).length, 0);
  assert.equal(pref([rec()], ME.map(baseId), FOE.map(baseId))[0].mega, 0);
});
test('page: what is missing from my team now', () => {
  assert.equal(pref([rec()], swap(ME, [1], 'x')).length, 0); // a lead
  const [b] = pref([rec()], swap(ME, [2], 'x')); assert.deepEqual([b.must, !!b.plan], [[4], true]); // one in the back
  const r = rec(); r.item.plan[0].a.setter = 'primarina'; assert.equal(pref([r], swap(ME, [2], 'x'))[0].plan, null); // who sets Tailwind
});
test('page: old or broken records, order, doubles', () => {
  const old = rec({ fixed: ['sneasler', 'kingambit', 'primarina', 'basculegion'], item: { m: FOE } }), none = rec({ item: { m: FOE } });
  assert.deepEqual(pref([old, none, rec({ sig: 'x' }), rec({ item: null })]).map(p => [p.lead, p.plan]), [[[4, 3], null]]);
  assert.equal(pref([rec(), rec({ learn: 9 })]).length, 1);
  const v = (lead, learn, m) => { const r = rec({ learn }); r.item.four[0].lead = lead; r.item.m = m || FOE; return r; };
  const l = pref([v(['primarina', 'basculegion'], 9, swap(FOE, [0], 'x')), v(['sneasler', 'basculegion'], 2), v(['kingambit', 'basculegion'], 3), v(['archaludon', 'basculegion'], 1)]);
  assert.deepEqual(l.map(p => p.lead[0]), [3, 4, 5]); // the most alike first, then the last marked; three at most
});

test('a learnt plan leads its share of the games, the AI the others', () => {
  const mv = A[0].moves[0].toLowerCase().replace(/[^a-z0-9]/g, ''), orders = { list: [{ t: 'move', who: [[0, 0]], foe: [], out: [], move: mv, rep: true }], want: { lead: [0, 4], must: [3, 1], out: [], late: [], mega: null } };
  const all = play({ n: 40, orders }), part = play({ n: 40, orders: Object.assign({ share: 0.8 }, orders) }), none = play({ n: 40 });
  assert.equal(all.led, null); assert.equal(all.myPicks.reduce((t, p) => t + (p.lead.join() === [A[0].species, A[4].species].join() ? p.g : 0), 0), 40);
  assert.equal(part.led.g, 32); assert.ok(part.led.w <= part.wins[0]); assert.ok(part.orders[0].g > 0 && part.orders[0].g <= 32);
  assert.ok(part.myPicks.reduce((t, p) => t + (p.lead.join() === [A[0].species, A[4].species].join() ? p.g : 0), 0) >= 32);
  assert.equal(part.fallbacks + all.fallbacks, 0); assert.equal(none.led, null);
});
