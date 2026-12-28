/* Prove di spread.js: node tools/damage/test-spread.cjs (solo per sviluppo, la pagina non lo usa) */
const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');
const c = { console }; c.window = c; c.self = c; vm.createContext(c);
fs.readFileSync(path.join(__dirname, 'spread-worker.js'), 'utf8').match(/'[\w/]+\.js'/g).map(s => s.slice(1, -1))
  .forEach(f => vm.runInContext(fs.readFileSync(path.join(__dirname, f), 'utf8'), c, { filename: f }));
const solve = a => JSON.parse(JSON.stringify(c.VGCSpread.solve(a, c.vgcDamage.calc)));
const T = (name, f) => { const t = Date.now(); f(); console.log('ok', name, (Date.now() - t) + ' ms'); };
const foe = (s, item, ab, nat, sp) => ({ s, item, ab, nat, sp });
const ttar = foe('tyranitarmega', 'Tyranitarite', '', 'Jolly', [32, 0, 0, 0, 0, 0]);
const mence = foe('salamencemega', 'Salamencite', '', 'Timid', [2, 0, 0, 32, 0, 32]);
const exca = foe('excadrill', 'Focus Sash', 'Sand Rush', 'Jolly', [2, 32, 0, 0, 0, 32]);
const ask = (rows, o) => Object.assign({ me: { s: 'sneasler', item: 'Psychic Seed', ab: 'Unburden', types: ['Fighting', 'Poison'] }, nat: 'best', cur: 'Adamant', use: { ph: true }, rows }, o);
const A = o => Object.assign({ k: 'atk', foe: ttar, mv: 'closecombat', bm: 0, bf: 0, wx: 'sand', tr: 'psychic', one: true, acc: 0 }, o);
const D = o => Object.assign({ k: 'def', foe: mence, mv: 'hypervoice', bm: 1, bf: 0, wx: 'sand', tr: 'psychic', acc: 0 }, o);
const V = o => Object.assign({ k: 'spe', foe: exca, bm: 0, bf: 0, wx: 'sand', tr: 'psychic' }, o);

T('Sneasler, primo esempio: Jolly con 1 SP', () => {
  const r = solve(ask([A(), D(), V()]));
  assert.deepStrictEqual([r.ok, r.nat, r.sp], [true, 'Jolly', [0, 0, 0, 0, 0, 1]]);
  assert.deepStrictEqual([r.rows[0].min, r.rows[0].max, r.rows[1].min, r.rows[1].max, r.rows[2].me, r.rows[2].foe], [240, 288, 104, 126, 310, 308]);
});
T('secondo esempio: Adamant 4/27/0/0/6/15 = 52 SP, con i risparmi', () => {
  const r = solve(ask([A({ bm: -1 }), D({ one: true }), V()]));
  assert.deepStrictEqual([r.nat, r.sp, r.tot], ['Adamant', [4, 27, 0, 0, 6, 15], 52]);
  assert.deepStrictEqual(r.save.map(s => [s.i, s.risk, s.tot]), [[0, 0.0625, 47], [1, 0.0625, 50], [1, 0.125, 48]]);
});
T('il Seed non aggiunge boost: senza +1 scritto conta +0', () => {
  const r = solve(ask([D({ bm: 0 })], { nat: 'Serious' }));
  assert.strictEqual(r.tot, 21);
});
T('strumenti nascosti: Assault Vest abbassa il costo, Life Orb pure', () => {
  const with_ = (item, row, nat) => solve(ask([row], { me: { s: 'sneasler', item, ab: 'Poison Touch' }, nat })).tot;
  assert(with_('Assault Vest', D({ bm: 0, one: true }), 'Serious') < 66);
  assert(with_('Life Orb', A({ bm: -1 }), 'Adamant') < 27);
});
T('Focus Sash avversaria: impossibile finche\' non e\' consumata', () => {
  const r = solve(ask([A({ foe: exca })])); assert.strictEqual(r.ok, false); assert.strictEqual(r.bad[0].d.hold, 'Focus Sash');
  assert.strictEqual(solve(ask([A({ foe: exca, uf: true })])).ok, true);
});
T('Unburden: senza strumento da consumare non raddoppia', () => {
  const r = solve(ask([V({ tr: '' })])); assert.strictEqual(r.ok, false); assert.strictEqual(r.bad[0].i, 0);
  assert.strictEqual(solve(ask([V({ tr: '' , um: true })])).tot, 1);
  assert.strictEqual(solve(ask([V({ tr: '' })], { me: { s: 'sneasler', item: '', ab: 'Unburden' } })).ok, false);
});
T('sabbia a fine turno costa di piu\'', () => {
  const a = solve(ask([D({ one: true })], { nat: 'Adamant' })).tot, b = solve(ask([D({ one: true, end: 'sand' })], { nat: 'Adamant' })).tot;
  assert.strictEqual(a, 10); assert(b > a);
});
T('troppe richieste: dice quale togliere', () => {
  const r = solve(ask([A({ bm: -1 }), D({ bm: 0, foe: Object.assign({}, mence, { nat: 'Modest' }) }), V()]));
  assert.strictEqual(r.ok, false); assert.strictEqual(r.bad.length, 0); assert(r.drop.length > 0);
});
T('confronto con la ricerca completa (Adamant, HP e SpD, un avversario)', () => {
  for (const bm of [0, 1]) {
    const row = D({ bm, one: bm === 1 }); let best = 99;
    for (let h = 0; h <= 32; h++) for (let d = 0; d <= 32; d++) {
      if (h + d >= best) continue;
      const o = c.vgcDamage.calc({ attacker: { species: 'salamencemega', nature: 'Timid', sp: { spa: 32 } }, defender: { species: 'sneasler', ability: 'Unburden', nature: 'Adamant', sp: { hp: h, spd: d }, boosts: { spd: bm } }, moves: ['Hyper Voice'], field: { weather: 'sand', terrain: 'psychic', defenderSide: { singleTarget: row.one } } });
      if (o.results[0].max < o.defender.maxHP) best = h + d;
    }
    assert.strictEqual(solve(ask([row], { nat: 'Adamant' })).tot, best);
  }
});
T('Foul Play e Body Press usano la statistica giusta', () => {
  assert.deepStrictEqual([c.VGCSpread.stats('bodypress', 'Ph').off, c.VGCSpread.stats('foulplay', 'Ph').foul, c.VGCSpread.stats('psyshock', 'Sp').def], ['def', true, 'def']);
});
T('30 richieste, 10 per tipo', () => {
  const L = []; for (let i = 0; i < 10; i++) L.push(A({ bm: -(i % 2), hp: 100 - i }), D({ one: i % 2 === 0, hp: 100 - (i >> 2) }), V({ foe: Object.assign({}, exca, { sp: [0, 0, 0, 0, 0, 32 - i] }) }));
  const r = solve(ask(L)); assert.strictEqual(r.ok, true); assert.strictEqual(r.rows.length, 30); assert(r.rows.every(x => x.risk === 0));
});


/* --- ritocchi: statistica pari per il +1, PS al valore giusto */
const rules = (me, mates, rows) => JSON.parse(JSON.stringify(c.VGCSpread.rules(me, mates || [], rows || [])));
T('regole: Howl di un compagno, Seed, mosse proprie, boost scritti nella riga', () => {
  const ph = { ph: true }, ups = (...a) => rules(...a).up.map(x => x.j);
  assert.deepStrictEqual(ups({ use: ph, mv: [] }, [{ name: 'Incineroar', mv: ['howl'] }]), [1]);
  assert.deepStrictEqual(ups({ use: { sp: true }, mv: [] }, [{ name: 'X', mv: ['howl', 'dragondance'] }]), []);
  assert.deepStrictEqual(ups({ use: ph, item: 'Psychic Seed', mv: ['dragondance'] }), [1, 4, 5]);
  assert.deepStrictEqual(ups({ use: ph, mv: ['swordsdance'] }), []);
  assert.deepStrictEqual(ups({ use: ph, mv: [] }, [], [{ k: 'def', mv: 'hypervoice', cat: 'Sp', bm: 1 }, { k: 'spe', bm: 2 }]), [4]);
});
T('statistica pari: al massimo pochi SP, richieste ancora soddisfatte', () => {
  const rows = [A({ bm: -1 }), D({ one: true }), V()], tune = Object.assign(rules({ use: { ph: true }, item: 'Psychic Seed', mv: ['noretreat'] }), { set: {} });
  const raw = r => { const sp = {}; ['hp', 'atk', 'def', 'spa', 'spd', 'spe'].forEach((k, i) => { sp[k] = r.sp[i]; }); return c.vgcDamage.calc({ attacker: { species: 'sneasler', nature: r.nat, sp }, defender: { species: 'sneasler' }, moves: ['Protect'] }).attacker.rawStats; };
  let added = 0;
  for (const nat of ['Adamant', 'Jolly', 'Careful', 'best']) {
    const o = nat === 'Careful' ? [rows[1]] : nat === 'Jolly' ? [rows[2]] : rows, r = solve(ask(o, { nat, tune })), b = raw(r), was = solve(ask(o, { nat }));
    assert.strictEqual(r.min, was.tot); assert.strictEqual(r.tot, r.sp.reduce((x, y) => x + y)); assert(r.tot <= r.min + 8 && r.rows.every(x => x.risk === 0));
    r.tune.forEach(t => { const v = b[['hp', 'atk', 'def', 'spa', 'spd', 'spe'][t.j]]; assert.strictEqual(v, t.to); if (t.st !== 'no') assert.strictEqual(v % 2, 0); if (t.st === 'add') added++; });
    const set = {}; tune.up.forEach(u => { set[u.k] = 0; }); assert.deepStrictEqual(solve(ask(o, { nat, tune: Object.assign({}, tune, { set }) })).sp, was.sp);
  }
  assert(added > 0);
});
T('statistica dispari già a 32 SP: resta com\'è e lo dice', () => {
  const me = { s: 'sneasler', item: '', ab: 'Poison Touch' }, r = solve(ask([V({ foe: foe('sneasler', '', 'Poison Touch', 'Jolly', [0, 0, 0, 0, 0, 31]), tr: '', wx: '' })], { me, nat: 'Jolly', tune: { up: [{ k: 'up5', j: 5, by: [] }], hp: [], set: {} } }));
  assert.deepStrictEqual([r.sp, r.tune[0].st, r.tune[0].to], [[0, 0, 0, 0, 0, 32], 'no', 189]);
});
T('PS: Leftovers, Life Orb, Sitrus, Regenerator; i costosi si propongono soltanto', () => {
  const hp = (item, ab, set, h) => { const row = D({ bm: 0, one: true, mv: 'hypervoice', foe: Object.assign({}, mence, { sp: [0, 0, 0, h || 0, 0, 0] }) });
    return solve(ask([row], { me: { s: 'sneasler', item, ab, types: ['Fighting', 'Poison'] }, nat: 'Serious', tune: Object.assign(rules({ use: { ph: true }, item, ab, mv: [] }), { set: set || {} }) })); };
  for (const [item, ab, n, r] of [['Leftovers', 'Poison Touch', 16, 0], ['Life Orb', 'Poison Touch', 10, 9], ['Sitrus Berry', 'Poison Touch', 4, 0], ['', 'Regenerator', 3, 0]]) {
    const k = 'hp:' + (item || ab), a = hp(item, ab), t = a.tune.find(x => x.k === k);
    assert(['ok', 'add', 'offer'].includes(t.st), t.st); assert.strictEqual(t.to % n, r); if (t.st === 'add') assert(t.cost <= 4); if (t.st === 'offer') { assert(t.cost > 4); assert.strictEqual(a.tot, a.min); }
    const b = hp(item, ab, { [k]: 1 }), u = b.tune.find(x => x.k === k); assert(['ok', 'add'].includes(u.st)); assert.strictEqual((75 + 80 + b.sp[0]) % n, r); assert(b.tot <= 66);
  }
});
T('le tabelle dei +1 e dei PS sono quelle della mod champions di Showdown', () => {
  const PS = vm.runInThisContext(fs.readFileSync(path.join(__dirname, '../sim/showdown-sim.js'), 'utf8') + ';PS'), dx = PS.Dex.mod('champions'), X = JSON.parse(JSON.stringify(c.VGCSpread.tables)), KS = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'];
  const one = b => Object.keys(b || {}).filter(k => b[k] === 1 && KS.includes(k)).map(k => KS.indexOf(k)).sort(), text = o => Object.values(o).filter(f => typeof f === 'function').map(String).join(' ');
  const D0 = JSON.parse(fs.readFileSync(path.join(__dirname, '../../data/champions.json'), 'utf8')), self = {}, ally = {};
  /* flatter colpisce l'avversario, orderup e magneticflux dipendono da un compagno preciso */
  for (const m of Object.keys(D0.moves)) {
    const o = dx.moves.get(m); let L = [];
    if (['self', 'allies'].includes(o.target)) L = one(o.boosts);
    L = L.concat(one(o.self && o.self.boosts), one(o.selfBoost && o.selfBoost.boosts)); (o.secondaries || []).forEach(s => { if (s.chance >= 50) L = L.concat(one(s.self && s.self.boosts)); });
    if (L.length) self[m] = L.sort(); if (['adjacentAlly', 'allies'].includes(o.target) && one(o.boosts).length) ally[m] = one(o.boosts);
    else if (!L.length && !['orderup', 'magneticflux'].includes(m)) { const f = /boost\(\{((?:\w+:-?\d+,?)+)\}/.exec(text(o) + text(o.condition || {})); if (f) { const b = {}; f[1].split(',').forEach(x => { const [k, v] = x.split(':'); b[k] = +v; }); if (one(b).length) self[m] = one(b); } }
  }
  assert.deepStrictEqual(X.mv, Object.assign({}, X.mv, self)); assert.deepStrictEqual(Object.keys(X.mv).sort(), Object.keys(self).sort()); assert.deepStrictEqual(X.ally, ally);
  for (const i of Object.keys(X.item)) assert.deepStrictEqual(one(dx.items.get(i).boosts), X.item[i], i);
  for (const a of Object.keys(X.ab)) assert(/boost\(/.test(text(dx.abilities.get(a))), a);
  for (const [t, get] of [[X.hpItem, 'items'], [X.hpAb, 'abilities']]) for (const n of Object.keys(t)) assert(new RegExp('hp\\/' + t[n][0] + '\\b').test(text(dx[get].get(n))), n);
});

/* --- speed tier */
const J = f => JSON.parse(fs.readFileSync(path.join(__dirname, '../../data', f), 'utf8')), meta = J('meta.json'), champ = J('champions.json');
const tierList = (teams, usage) => JSON.parse(JSON.stringify(c.VGCSpread.tiers(teams, usage, { base: i => champ.species[i] && champ.species[i][8] || i, spe: i => champ.species[i] ? champ.species[i][2][5] : 0 })));
const use = {}; meta.usage.forEach(u => { use[u.id] = u.u; });
const drago = { s: 'glimmora', item: '', ab: 'Toxic Debris', types: ['Rock', 'Poison'] };
T('speed tier: natura, SP pubblicati, Scarf e pesi', () => {
  const L = tierList([{ sets: [{ id: 'regidrago', nat: 'Timid', item: '' }] }, { sets: [{ id: 'regidrago', nat: 'Modest', item: 'Choice Scarf', sp: [0, 0, 0, 32, 0, 32] }] }, { sets: [{ id: 'nonesiste', nat: 'Timid' }] }], { regidrago: 20 });
  assert.deepStrictEqual(L.map(x => [x.v, x.w, x.nat, x.it]), [[145, 10, 'Timid', ''], [198, 10, 'Modest', 'Choice Scarf']]);
  const U = tierList([{ sets: [{ id: 'sneasler', nat: 'Adamant', ab: 'Unburden', item: 'Psychic Seed', sp: [0, 0, 0, 0, 0, 32] }] }], { sneasler: 40 });
  assert.deepStrictEqual(U.map(x => [x.v, x.w, x.it]), [[172, 40, ''], [344, 40, 'Psychic Seed']]);
  /* anche il mio Unburden: a parita' di natura supero lo Sneasler prima e dopo il Seed */
  const r = solve(ask([V({ foe: foe('sneasler', '', 'Poison Touch', 'Serious', [0, 0, 0, 0, 0, 31]), wx: '', tr: '' })], { nat: 'Jolly', tiers: U, tune: { up: [], hp: [], set: {} } }));
  assert(r.tune.length); const o = r.tune[0].over; assert.strictEqual(o.length, 1); assert.deepStrictEqual([o[0].v, o[0].v2, o[0].w, o[0].un], [172, 344, 40, ['Psychic Seed']]);
});
T('speed tier: da 139 propone 146 per superare Regidrago Timid (145)', () => {
  const T0 = tierList(meta.teams, use), one = tierList([{ sets: [{ id: 'regidrago', nat: 'Timid' }] }], { regidrago: 17 });
  const go = (tiers, set) => solve(ask([V({ foe: foe('glimmora', '', '', 'Serious', [0, 0, 0, 0, 0, 32]), wx: '', tr: '' })], { me: drago, nat: 'Timid', tiers, tune: { up: [], hp: [], set: set || {} } }));
  const r = go(one), t = r.tune[0]; assert.strictEqual(r.rows[0].me, 139); assert.strictEqual(r.tot, r.min); assert.strictEqual(t.st, 'offer'); assert(t.to >= 146 && t.to <= 147); assert.deepStrictEqual(t.over.map(x => [x.id, x.v]), [['regidrago', 145]]);
  const a = go(one, { tier: t.to }); assert.strictEqual(a.tune[0].st, 'add'); assert.strictEqual(a.tot, r.tot + t.cost); assert.strictEqual(a.rows[0].me, t.to);
  const m = go(T0); assert(m.tune.length > 0 && m.tune.length <= 3); m.tune.forEach((x, i) => { assert(x.over.reduce((s, q) => s + q.w, 0) >= 3); assert(!i || x.to > m.tune[i - 1].to); });
  assert.strictEqual(go(one, { tier: 999 }).tune[0].st, 'no');
  /* natura che abbassa la Velocita' (Trick Room): nessun consiglio */
  assert.deepStrictEqual(solve(ask([V({ foe: foe('torkoal', '', '', 'Quiet', [0, 0, 0, 0, 0, 0]), wx: '', tr: '' })], { me: drago, nat: 'Quiet', tiers: T0, tune: { up: [], hp: [], set: {} } })).tune, []);
});
T('speed tier sotto Tailwind: Kingambit con 2 SP (72 x 2 = 144) supera Basculegion Jolly (143), non con la Scarf', () => {
  const T1 = tierList([{ sets: [{ id: 'basculegion', nat: 'Jolly', sp: [0, 0, 0, 0, 0, 32] }] }, { sets: [{ id: 'basculegion', nat: 'Jolly', item: 'Choice Scarf', sp: [0, 0, 0, 0, 0, 32] }] }], { basculegion: 30 });
  const go = (tw, set, item) => solve(ask([V({ foe: foe('torkoal', '', '', 'Quiet', [0, 0, 0, 0, 0, 0]), wx: '', tr: '' })], { me: { s: 'kingambit', item: item || '', ab: 'Defiant', types: ['Dark', 'Steel'] }, nat: 'Adamant', tiers: T1, tune: { up: [], hp: [], tw, set: set || {} } }));
  const r = go(true); assert.deepStrictEqual(r.tune.map(x => [x.tw, x.st, x.to, x.cost, x.over.map(o => [o.v, o.it])]), [[true, 'offer', 72, 2, [[143, '']]]]);
  assert.deepStrictEqual(go(false).tune, []);
  const a = go(true, { tier: 72, tw: 1 }); assert.deepStrictEqual([a.sp[5], a.tune[0].st, a.tune[0].tw, a.tune[0].over[0].v], [2, 'add', true, 143]);
  /* tolto Tailwind dal team, la Velocita' scelta resta ma torna fra i ritocchi normali */
  const n = go(false, { tier: 72, tw: 1 }); assert.deepStrictEqual([n.sp[5], n.tune[0].st, n.tune[0].tw], [2, 'add', undefined]);
});
T('speed tier in Trick Room: la natura che abbassa la Velocita\' fa agire prima di chi era lento uguale', () => {
  const T2 = tierList([{ sets: [{ id: 'kingambit', nat: 'Adamant', sp: [0, 0, 0, 0, 0, 0] }] }, { sets: [{ id: 'torkoal', nat: 'Quiet', sp: [0, 0, 0, 0, 0, 0] }] }], { kingambit: 30, torkoal: 10 });
  const go = (tr, nat, tiers) => solve(ask([V({ foe: foe('torkoal', '', '', 'Quiet', [0, 0, 0, 0, 0, 0]), wx: '', tr: '' })], { me: { s: 'kingambit', item: '', ab: 'Defiant', types: ['Dark', 'Steel'] }, nat, cur: 'Adamant', use: { ph: true, sp: false }, tiers: tiers || T2, tune: { up: [], hp: [], tier: false, tr, set: {} } }));
  assert.deepStrictEqual(go(false, 'Adamant').tune, []);
  const r = go(true, 'Adamant'); assert.deepStrictEqual(r.tune.map(x => [x.st, x.nat, x.to, x.cost, x.over.map(o => [o.id, o.v])]), [['ok', undefined, 70, 0, [['kingambit', 70], ['torkoal', 36]]], ['offer', 'Brave', 63, 0, [['kingambit', 70]]]]);
  /* applicata: la Velocita' e il totale sono quelli promessi, e non c'e' altro da proporre */
  const b = go(true, 'Brave'); assert.deepStrictEqual([b.tot, b.tune.length, b.tune[0].to, b.tune[0].over.map(o => o.id)], [r.tot, 1, 63, ['torkoal']]);
  const m = go(true, 'Adamant', tierList(meta.teams, use)); assert(m.tune[1].over.every(o => o.v > 63 && o.v <= 70));
});
T('speed tier: Velocita\' massima con la natura, anche con pochi SP pubblicati, e della forma Mega', () => {
  const L = tierList([{ sets: [{ id: 'floettemega', nat: 'Modest', sp: [32, 0, 0, 15, 0, 19] }, { id: 'kingambit', nat: 'Adamant', sp: [32, 32, 2, 0, 0, 0] }, { id: 'torkoal', nat: 'Quiet' }] }, { sets: [{ id: 'floettemega', nat: 'Timid' }] }], { [champ.species.floettemega[8]]: 20, kingambit: 20, torkoal: 5 });
  /* Mega Floette 102, Kingambit 50, Torkoal 20 */
  assert.deepStrictEqual(L.map(x => [x.id, x.nat, x.v, x.lo]), [['torkoal', 'Quiet', 64, 36], ['kingambit', 'Adamant', 102, 70], ['floettemega', 'Modest', 154, 122], ['floettemega', 'Timid', 169, 134]]);
});
T('speed tier in Trick Room: le nature che alzano la Velocita\' non contano', () => {
  const T3 = tierList([{ sets: [{ id: 'kingambit', nat: 'Jolly' }, { id: 'torkoal', nat: 'Timid' }] }, { sets: [{ id: 'kingambit', nat: 'Adamant' }, { id: 'torkoal', nat: 'Quiet' }] }], { kingambit: 30, torkoal: 10 });
  assert.deepStrictEqual(T3.map(x => [x.id, x.d]), [['torkoal', -1], ['torkoal', 1], ['kingambit', 0], ['kingambit', 1]]);
  const r = solve(ask([V({ foe: foe('torkoal', '', '', 'Quiet', [0, 0, 0, 0, 0, 0]), wx: '', tr: '' })], { me: { s: 'glimmora', item: '', ab: '', types: [] }, nat: 'Quiet', tiers: T3, tune: { up: [], hp: [], tr: true, set: {} } }));
  assert.deepStrictEqual(r.tune[0].over.map(o => [o.id, o.d, o.v]), [['kingambit', 0, 70], ['torkoal', -1, 36]]);
});
