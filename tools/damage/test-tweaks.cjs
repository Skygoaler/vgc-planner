/* Prove di tweaks.js («Ritocca i set»): node tools/damage/test-tweaks.cjs [--mostra N]. Solo per sviluppo */
const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert'), root = path.join(__dirname, '../..');
const c = { console }; c.window = c; c.self = c; vm.createContext(c);
fs.readFileSync(path.join(__dirname, 'spread-worker.js'), 'utf8').match(/'[\w/]+\.js'/g).map(s => s.slice(1, -1)).forEach(f => vm.runInContext(fs.readFileSync(path.join(__dirname, f), 'utf8'), c, { filename: f }));
const D = JSON.parse(fs.readFileSync(root + '/data/champions.json', 'utf8')), META = JSON.parse(fs.readFileSync(root + '/data/meta.json', 'utf8'));
const cat = m => (D.moves[m] || [])[2] || '', bp = m => (D.moves[m] || [])[3] || 0, items = Object.values(D.items);
const set = (s, item, ab, nat, sp, mv) => ({ s, item, ab: D.species[s][8] ? D.species[s][3][0] : ab, nat, sp, mv: mv.split(' ') });
const mine = t => { const a = D.species[t.s]; return Object.assign({ bs: a[2], mega: !!a[8], learn: D.learn[a[5]] || [], seen: META.teams.flatMap(q => q.sets).filter(q => q.id === t.s && (q.mv || []).length).map(q => ({ item: q.item, mv: q.mv })) }, t); };
const J = (team, opps, meta) => c.VGCTweaks.jobs({ team: team.map(mine), opps, meta: meta || [], cat, bp, items });
const find = j => JSON.parse(JSON.stringify(c.VGCTweaks.find(j, c.vgcDamage.calc)));
const T = (name, f) => { const t = Date.now(); f(); console.log('ok', name, (Date.now() - t) + ' ms'); };
const has = (r, f) => r.list.find(f), inn = (q, x) => q.ch.some(h => h.in === x), ev = (L, k, s) => L.find(e => e.k === k && e.s === s);

const floette = set('floettemega', 'Floettite', '', 'Modest', [32, 0, 0, 32, 0, 2], 'moonblast dazzlinggleam calmmind protect');
const gambit = set('kingambit', 'Life Orb', 'Defiant', 'Adamant', [32, 32, 0, 0, 2, 0], 'kowtowcleave suckerpunch swordsdance protect');
const basc = set('basculegion', 'Focus Sash', 'Adaptability', 'Adamant', [2, 32, 0, 0, 0, 32], 'wavecrash lastrespects aquajet protect');
const ttar = set('tyranitarmega', 'Tyranitarite', '', 'Jolly', [32, 0, 0, 0, 0, 0], 'rockslide knockoff dragondance protect');
const incin = set('incineroar', 'Sitrus Berry', 'Intimidate', 'Careful', [32, 0, 14, 0, 20, 0], 'fakeout flareblitz partingshot protect');

if (process.argv[2] === '--mostra') {
  const teams = META.teams.filter(t => t.sets.length === 6 && t.sets.every(s => s.sp && s.sp.length === 6 && s.nat)), k = +process.argv[3] || 0, S = q => set(q.id, q.item, q.ab, q.nat, q.sp, q.mv.join(' '));
  const top = META.usage.slice(0, 8).map(u => teams.flatMap(t => t.sets).find(s => s.id === u.id || (D.species[s.id][8] === u.id))).filter(Boolean).map(S), js = J(teams[k].sets.map(S), [teams[k + 1].sets.map(S), teams[k + 2].sets.map(S)], top); let tot = 0;
  js.forEach(j => { const t = Date.now(), r = find(j); tot += Date.now() - t; console.log('\n' + j.me.s, j.me.item, j.me.nat, j.me.sp.join('/'), j.me.mv.join(' '), Date.now() - t + ' ms');
    r.list.forEach(q => console.log('  ' + q.gain.toFixed(2), q.ch.map(h => h.k === 'sp' ? q.set.nat + ' ' + q.set.sp.join('/') : h.out + ' > ' + h.in + (h.odd ? ' (insolito)' : '')).join(', '), '\n     +', q.plus.map(e => e.k + ' ' + e.s + ' ' + e.mv).join(', '), '\n     -', q.minus.map(e => e.k + ' ' + e.s + ' ' + e.mv).join(', '), '\n     meta -', q.meta.map(e => e.k + ' ' + e.s).join(', '))); });
  console.log('\n' + tot + ' ms'); process.exit(0);
}

T('Kingambit senza mossa Acciaio contro Mega Floette: propone Iron Head', () => {
  const r = find(J([gambit], [[floette]])[0]), q = has(r, q => inn(q, 'ironhead')); assert(q);
  assert.deepStrictEqual(ev(q.plus, 'ko', 'floettemega').a, [226, 268, 181]); assert(q.set.mv.includes('protect'));
});
T('Basculegion Focus Sash piu\' lento di Mega Floette: propone Choice Scarf e dice che perde la Sash', () => {
  const fl = Object.assign({}, floette, { nat: 'Timid', sp: [2, 0, 0, 32, 0, 32] }), r = find(J([basc], [[fl]])[0]), q = has(r, q => q.set.item === 'Choice Scarf'); assert(q);
  const e = ev(q.plus, 'spe', 'floettemega'); assert(e.a[0] > e.a[1] && e.b[0] <= e.b[1]); assert(!q.set.mv.some(m => cat(m) === 'St'));
});
T('Sneasler: gli EVs giusti per il KO su Mega Tyranitar anche dopo Intimidate', () => {
  const me = set('sneasler', 'Focus Sash', 'Poison Touch', 'Jolly', [32, 0, 0, 0, 2, 32], 'closecombat direclaw fakeout protect');
  const fast = Object.assign({}, ttar, { sp: [2, 32, 0, 0, 0, 32] }), r = find(J([me], [[fast, incin]])[0]), q = has(r, q => ev(q.plus, 'koi', 'tyranitarmega')); assert(q);
  const e = ev(q.plus, 'koi', 'tyranitarmega'); assert(e.a[0] >= e.a[2] && e.b[0] < e.b[2]);
});
T('regole: strumenti dei compagni, Megapietra, Choice e Assault Vest senza mosse di stato, 66 EVs', () => {
  const scarf = set('garchomp', 'Choice Scarf', 'Rough Skin', 'Jolly', [2, 32, 0, 0, 0, 32], 'earthquake dragonclaw rockslide poisonjab'), mega = set('salamencemega', 'Salamencite', '', 'Timid', [1, 0, 0, 21, 12, 32], 'tailwind hypervoice dracometeor protect');
  const js = J([basc, scarf, mega], [[floette, ttar, incin]]);
  js.forEach((j, i) => find(j).list.forEach(q => {
    assert(q.set.sp.reduce((a, b) => a + b, 0) <= 66 && Math.max(...q.set.sp) <= 32 && Math.min(...q.set.sp) >= 0); assert.strictEqual(new Set(q.set.mv).size, 4);
    if (i !== 1) assert.notStrictEqual(q.set.item, 'Choice Scarf'); if (i === 2) assert.strictEqual(q.set.item, 'Salamencite');
    if (/^Choice|^Assault/.test(q.set.item)) assert(!q.set.mv.some(m => cat(m) === 'St'));
    q.set.mv.forEach(m => assert(j.moves[m])); assert(q.plus.length);
  }));
});
T('Trick Room: a chi e\' lento non si propone Velocita\'', () => {
  const me = set('torkoal', 'Charcoal', 'Drought', 'Quiet', [32, 0, 0, 32, 2, 0], 'eruption heatwave earthpower protect');
  find(J([me], [[ttar, incin, floette]])[0]).list.forEach(q => { assert(!q.plus.concat(q.minus).some(e => e.k === 'spe')); assert.strictEqual(q.set.sp[5], 0); });
});
T('l\'unico Tailwind del team non si toglie', () => {
  const mega = set('salamencemega', 'Salamencite', '', 'Timid', [1, 0, 0, 21, 12, 32], 'tailwind hypervoice dracometeor protect');
  find(J([mega, gambit], [[ttar, incin, floette]])[0]).list.forEach(q => assert(q.set.mv.includes('tailwind')));
});
T('stesso Pokemon in due team avversari, e nessun avversario che si possa migliorare', () => {
  const r = find(J([gambit], [[floette], [floette]])[0]), q = has(r, q => inn(q, 'ironhead')); assert.deepStrictEqual(q.plus.filter(e => e.k === 'ko').map(e => e.o), [0, 1]);
  assert.deepStrictEqual(find(J([gambit], [[]])[0]).list, []);
});
T('i Pokemon piu\' usati: solo cio\' che si perde', () => {
  find(J([basc], [[floette]], [incin, ttar])[0]).list.forEach(q => q.meta.forEach(e => { assert.strictEqual(e.o, -1); assert(['incineroar', 'tyranitarmega'].includes(e.s)); }));
});
