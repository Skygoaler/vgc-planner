/* node --test tools/sim/bench/notes.test.cjs : the translator of the player's notes (tools/sim/notes.js).
 * CASES: note, my team, his team, what the page must write (orders, then "! text" not understood, "- text" motive or about the opponent).
 * The first is the user's example (27/12/2026); the next 25 were written by the supervisor before the translator was finished. */
'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.join(__dirname, '..', '..', '..');
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'tools/sim/notes.js'), 'utf8'));
const D = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/champions.json'), 'utf8')), moves = {}, names = {};
for (const k in D.moves) moves[k] = [D.moves[k][0], D.moves[k][2]];
for (const k in D.species) names[k] = D.species[k][0];
const S={raichu:['fakeout','zapcannon','protect','focusblast'],basculegion:['wavecrash','lastrespects','aquajet','flipturn'],pelipper:['tailwind','hurricane','protect','wideguard'],archaludon:['electroshot','flashcannon','dracometeor','protect'],
incineroar:['fakeout','partingshot','flareblitz','darkestlariat'],garchomp:['highhorsepower','rockslide','dragonclaw','protect'],charizard:['heatwave','protect','solarbeam','weatherball'],sneasler:['fakeout','closecombat','direclaw','protect'],
whimsicott:['tailwind','encore','moonblast','protect'],farigiraf:['trickroom','helpinghand','psychic','protect'],tyranitar:['rockslide','knockoff','protect','lowkick'],excadrill:['highhorsepower','ironhead','protect','rockslide'],kingambit:['suckerpunch','kowtowcleave','protect','ironhead']};
const STONE = ['raichu', 'garchomp', 'charizard', 'tyranitar'], mon = id => ({ id, name: names[id], moves: S[id], mega: STONE.includes(id) });
const ctx = (a, b) => ({ me: a.split(' ').map(mon), foe: b.split(' ').map(mon), moves, names, immune: (m, f) => m === 'fakeout' && f === 'basculegion' });
const lines = (t, c) => { const r = VGCNotes.parse(t, c); return r.orders.map(o => VGCNotes.say(o, c)).concat(r.rest.map(x => (['reason', 'foe'].includes(x.why) ? '- ' : '! ') + x.text)); }, read = (t, a, b) => lines(t, ctx(a, b));
const T1 = "raichu basculegion pelipper archaludon incineroar garchomp";
const T2 = "basculegion pelipper raichu sneasler whimsicott archaludon";
const T3 = "charizard whimsicott sneasler incineroar farigiraf garchomp";
const T4 = "tyranitar excadrill incineroar farigiraf sneasler basculegion";
const T5 = "kingambit sneasler raichu charizard incineroar whimsicott";
const T6 = "tyranitar pelipper raichu sneasler whimsicott archaludon";
const T7 = "tyranitar excadrill raichu sneasler whimsicott archaludon";
const CASES = [
  ["Parti con raichu e basculegion, con dietro pelipper e archaludon, aspetta a megaevolvere raichu in modo da assorbire le mosse elettro del nemico, quando è caduto o ril suo raichu o il suo archaludon puoi megaevolvere", T1, T2,
    ["Lead: Raichu + Basculegion","Back: Pelipper + Archaludon","Raichu può megaevolvere solo dopo il KO del suo Raichu o del suo Archaludon","- in modo da assorbire le mosse elettro del nemico"]],
  ["parto raichu + basculegion dietro peli e archa, raichu nn megaevolve finche nn cade il suo archa", T1, T2,
    ["Lead: Raichu + Basculegion","Back: Pelipper + Archaludon","Raichu può megaevolvere solo dopo il KO del suo Archaludon"]],
  ["Lead whimsi e zard, t1 tailwind e zard protect. megaevolvi subito", T3, T2,
    ["Lead: Whimsicott + Charizard","Whimsicott usa Tailwind, al turno 1","Charizard usa Protect, al turno 1","Charizard megaevolve appena possibile"]],
  ["devo togliere subito pelipper, doppia su di lui appena entra. ttar dietro, lo metto solo quando pelipper è morto", T4, T2,
    ["Colpisci per primo il suo Pelipper","Back: Tyranitar","Entra Tyranitar, dopo il KO del suo Pelipper"]],
  ["farigiraf incineroar lead, fake out su whimsicott e trick room, poi ttar al posto di farigiraf", T4, T2,
    ["Lead: Farigiraf + Incineroar","Incineroar usa Fake Out sul suo Whimsicott, quando è in campo","Farigiraf usa Trick Room, appena può","Entra Tyranitar al posto di Farigiraf"]],
  ["Preserva sneasler per kingambit, nn farlo entrare prima", T3, T5,
    ["Conserva Sneasler, finché non entra il suo Kingambit"]],
  ["Non usare electro shot finchè c'è raichu in campo, prima buttalo giù con garchomp", T1, T2,
    ["Archaludon non usa Electro Shot, finché è in campo il suo Raichu","Colpisci per primo il suo Raichu con Garchomp"]],
  ["se zard mette il sole leva basculegion e metti pelipper", T1, T5,
    ["Entra Pelipper al posto di Basculegion, con il sole"]],
  ["porta sempre incineroar, lascia a casa excadrill", T4, T2,
    ["Porta: Incineroar","Resta a casa: Excadrill"]],
  ["icineroar fakeout su sneasler il primo turno poi parting shot e entra chomp", T1, T2,
    ["Incineroar usa Fake Out sul suo Sneasler, al turno 1","Incineroar usa Parting Shot, appena può","Entra Garchomp al posto di Incineroar"]],
  ["niente mega per garchomp, la mega la fa charizard", T3, T2,
    ["Garchomp non megaevolve","Charizard megaevolve appena possibile"]],
  ["tieni in campo archaludon, nn switcharlo mai", T1, T2,
    ["Archaludon resta in campo"]],
  ["Quando finisce il suo tailwind spingi con basculegion last respects", T1, T2,
    ["Basculegion usa Last Respects, quando finisce Tailwind avversario"]],
  ["whimsi encore su archaludon se usa protect", T3, T2,
    ["! whimsi encore su archaludon se usa protect"]],
  ["T1 protect con raichu e flip turn con basculegion, dentro pelipper", T1, T2,
    ["Raichu usa Protect, al turno 1","Basculegion usa Flip Turn, al turno 1","Entra Pelipper al posto di Basculegion, dal turno 1"]],
  ["occhio al fake out di incineroar, lui parte spesso whimsicott + charizard", T1, T5,
    ["- occhio al fake out di incineroar","- lui parte spesso whimsicott + charizard"]],
  ["lead ttar exca, mega ttar solo se mi tolgono la sabbia", T4, T2,
    ["Lead: Tyranitar + Excadrill","Tyranitar può megaevolvere solo quando finisce la sabbia"]],
  ["priorita: zard, poi whimsi", T1, T5,
    ["Colpisci per primo il suo Charizard","Colpisci per primo il suo Whimsicott"]],
  ["Se raichu scende sotto metà vita tiralo fuori e metti incineroar", T1, T2,
    ["Entra Incineroar al posto di Raichu, sotto il 50% dei PS del tuo Raichu"]],
  ["excadrill resta in panca finche il suo ttar nn muore, poi high horsepower", T4, T6,
    ["Back: Excadrill","Entra Excadrill, dopo il KO del suo Tyranitar","Excadrill usa High Horsepower, dopo il KO del suo Tyranitar"]],
  ["nn toccare archaludon con mosse fisiche che si alza la difesa, giu prima pelipper", T3, T2,
    ["Non attaccare il suo Archaludon con mosse fisiche","Colpisci per primo il suo Pelipper","- che si alza la difesa"]],
  ["Parti wimsicott sneasler, t1 tw + close combat su incineroar, t2 protect sneasler se c'è raichu", T3, T5,
    ["Lead: Whimsicott + Sneasler","Whimsicott usa Tailwind, al turno 1","Sneasler usa Close Combat sul suo Incineroar, al turno 1","Sneasler usa Protect, al turno 2 e con il suo Raichu in campo"]],
  ["ogni turno col sole helping hand di farigiraf e heat wave di zard", T3, T2,
    ["Farigiraf usa Helping Hand, ogni volta che può, con il sole","Charizard usa Heat Wave, ogni volta che può, con il sole"]],
  ["fake out di raichu su basculegion al t1", T1, T2,
    ["Raichu usa Fake Out sul suo Basculegion, al turno 1"]],
  ["Basculegion solo alla fine, quando ho perso 2 pokemon", T1, T2,
    ["Conserva Basculegion, finché non hai perso 2 Pokémon"]],
  ["apri con chomp e peli, rock slide su zard finchè nn muore. pelipper wide guard quando fa heat wave", T1, T5,
    ["Lead: Garchomp + Pelipper","Garchomp usa Rock Slide sul suo Charizard, quando è in campo","! pelipper wide guard quando fa heat wave"]],
  ["gioca con calma", T1, T2,
    ["! gioca con calma"]],
  ["se lui porta raichu parti con garchomp e incineroar", T1, T2,
    ["! se lui porta raichu parti con garchomp e incineroar"]],
  ["usa trick room con pelipper", T1, T2,
    ["! usa trick room con pelipper"]],
  ["usa fake out", T1, T2,
    ["! usa fake out"]],
  ["uccidi prima raichu e poi pelipper", T1, T2,
    ["Colpisci per primo il suo Raichu","Colpisci per primo il suo Pelipper"]],
  ["raichu e basculegion attaccano archaludon", T1, T2,
    ["Colpisci per primo il suo Archaludon con Raichu e Basculegion"]],
  ["il suo archaludon va eliminato per primo", T1, T2,
    ["Colpisci per primo il suo Archaludon"]],
  ["sacrifica pelipper", T1, T2,
    ["! sacrifica pelipper"]],
  ["non perdere basculegion", T1, T2,
    ["Conserva Basculegion per il finale"]],
  ["non megaevolvere raichu finché c’è pelipper in campo", T1, T2,
    ["Raichu può megaevolvere solo se non è in campo il suo Pelipper"]],
  ["megaevolvi raichu al turno 2", T1, T2,
    ["Raichu megaevolve, dal turno 2"]],
  ["non megaevolvere mai", T1, T2,
    ["Nessuno megaevolve"]],
  ["tieni raichu in forma base finché il loro archaludon non è morto", T1, T2,
    ["Raichu può megaevolvere solo dopo il KO del suo Archaludon"]],
  ["usa pelipper per mettere tailwind", T1, T2,
    ["Porta: Pelipper","Pelipper usa Tailwind, appena può"]],
  ["quando finisce la pioggia fai rientrare pelipper", T1, T2,
    ["Entra Pelipper, quando finisce la pioggia"]],
  ["se lui parte con raichu e pelipper usa fake out su pelipper con incineroar", T1, T2,
    ["Incineroar usa Fake Out sul suo Pelipper, con il suo Raichu e il suo Pelipper in campo"]],
  ["proteggi raichu al primo turno", T1, T2,
    ["Raichu usa Protect, al turno 1"]],
  ["nei primi 2 turni non usare electro shot", T1, T2,
    ["Archaludon non usa Electro Shot, fino al turno 2"]],
  ["dopo 2 turni cambia basculegion con pelipper", T1, T2,
    ["Entra Pelipper al posto di Basculegion, dal turno 3"]],
  ["non attaccare archaludon con basculegion", T1, T2,
    ["Non attaccare il suo Archaludon con Basculegion"]],
  ["spamma wave crash con basculegion", T1, T2,
    ["Basculegion usa Wave Crash, ogni volta che può"]],
  ["Lead raichu e basculegion. Back pelipper e archaludon. Turno 1: raichu fake out su archaludon, basculegion wave crash su raichu. Turno 2: raichu protect e basculegion esce per pelipper", T1, T2,
    ["Lead: Raichu + Basculegion","Back: Pelipper + Archaludon","Raichu usa Fake Out sul suo Archaludon, al turno 1","Basculegion usa Wave Crash sul suo Raichu, al turno 1","Raichu usa Protect, al turno 2","Entra Pelipper al posto di Basculegion, al turno 2"]],
  ["attento a rillaboom", T1, T2,
    ["! attento a rillaboom"]],
  ["elimina amoonguss", T1, T2,
    ["! elimina amoonguss"]],
  ["quando raichu è morto entra archaludon", T1, T2,
    ["! quando raichu è morto entra archaludon"]],
  ["quando lui ha megaevoluto usa parting shot con incineroar", T1, T2,
    ["Incineroar usa Parting Shot, dopo la Mega avversaria"]],
  ["se sneasler usa fake out proteggiti", T1, T2,
    ["! se sneasler usa fake out proteggiti"]],
  ["non portare garchomp", T1, T2,
    ["Resta a casa: Garchomp"]],
  ["basculegion è la mia win condition", T1, T2,
    ["Conserva Basculegion per il finale"]],
  ["all’inizio usa tailwind con pelipper e dopo hurricane su sneasler", T1, T2,
    ["Pelipper usa Tailwind, al turno 1","Pelipper usa Hurricane sul suo Sneasler, quando è in campo"]],
  ["parti con pelipper e raichu, poi basculegion e archaludon", T1, T2,
    ["Lead: Pelipper + Raichu","Back: Basculegion + Archaludon"]],
  ["Raichu + Basculegion in lead, Pelipper + Archaludon in back", T1, T2,
    ["Lead: Raichu + Basculegion","Back: Pelipper + Archaludon"]],
  ["usa solo wave crash con basculegion", T1, T2,
    ["Basculegion usa Wave Crash, ogni volta che può"]],
  ["se cade raichu e pelipper è ancora vivo, usa tailwind", T1, T2,
    ["! se cade raichu e pelipper è ancora vivo, usa tailwind"]],
  ["lead farigiraf + ttar, trick room t1, se whimsicott usa taunt pazienza", T4, T2,
    ["Lead: Farigiraf + Tyranitar","! trick room t1, se whimsicott usa taunt"]],
  ["Parto con charizard e whimsicott, se vedo pelipper non megaevolvo subito ma aspetto che esca", T3, T2,
    ["Lead: Charizard + Whimsicott","! se vedo pelipper non megaevolvo subito ma aspetto che esca"]],
  ["mega zard quando ttar non è in campo", T3, T7,
    ["Charizard megaevolve, se non è in campo il suo Tyranitar"]],
];
for (const [t, a, b, want] of CASES) test(t.slice(0, 70), () => assert.deepEqual(read(t, a, b), want));

// notes-cases.json: the notes of the second review (exceptions, negations, mirrors, words nobody taught it), same check in one test
test('notes-cases.json: the same readings as when they were checked by hand', () => {
  const J = JSON.parse(fs.readFileSync(path.join(__dirname, 'notes-cases.json'), 'utf8'));
  for (const [t, a, b, want] of J.notes) assert.deepEqual(read(t, J.teams[a], J.teams[b]), want, t);
  // second list: other teams with their own sets (move ids; M = Mega Stone)
  const mk = id => { const [m, M] = J.sets[id].split(':'); return { id, name: names[id], moves: m.split(','), mega: !!M }; };
  for (const [t, a, b, want] of J.more) { const c = { me: J.sides[a].split(' ').map(mk), foe: J.sides[b].split(' ').map(mk), moves, names, immune: () => false }; assert.deepEqual(lines(t, c), want, t); }
});
// sentences written the way a player speaks (27/12/2026), most of them by somebody who had not seen this code
test('notes-cases.json, natural: a sentence as it is spoken', () => {
  const J = JSON.parse(fs.readFileSync(path.join(__dirname, 'notes-cases.json'), 'utf8')).natural, mk = ([id, q]) => ({ id, name: names[id], moves: q.split(':')[0].split(','), mega: /:M/.test(q) });
  const c = { me: J.me.map(mk), foe: J.foe.map(mk), moves, names, immune: () => false };
  for (const [t, want] of J.notes) assert.deepEqual(VGCNotes.parse(t, c).orders.map(o => VGCNotes.say(o, c)).concat(VGCNotes.parse(t, c).rest.map(x => '- ' + x.text)), want, t);
});
test('a word it does not know: the page is told which; one that can change the meaning stops the order', () => {
  for (const w of ['mercoledi', 'tranne', 'forse', 'lontano', 'entro', 'quasi', 'alternando']) for (const t of ['megaevolvi raichu ' + w, 'colpisci sneasler ' + w, 'pelipper usa tailwind ' + w, 'lead raichu e pelipper ' + w])
  { const o = VGCNotes.parse(t, ctx(CASES[0][1], CASES[0][2])).orders; if (w === 'mercoledi') assert.ok(o.length && o.every(x => x.skip.join() === w), t); else assert.deepEqual(o, [], t); }
});

const EX = CASES[0], C0 = ctx(EX[1], EX[2]);
test('the example gives the four, the Mega and the order for worker.js', () => {
  const r = VGCNotes.parse(EX[0], C0), w = VGCNotes.want(r.orders, C0);
  assert.deepEqual([w.lead, w.must, w.mega, w.warn], [['raichu', 'basculegion'], ['pelipper', 'archaludon'], 'raichu', []]);
  assert.deepEqual(JSON.parse(JSON.stringify(VGCNotes.job(r.orders, C0))), { want: { lead: [0, 1], must: [2, 3], out: [], late: [2, 3], mega: 0 },
    list: [{ t: 'mega', how: 'may', who: [[0, 0]], foe: [], out: [], when: { k: 'ko', who: [[1, 2], [1, 5]] } }] });
});
test('the menus: every value shown is among the options, a change gives a valid order', () => {
  for (const [t, a, b] of CASES) {
    const c = ctx(a, b);
    for (const o of VGCNotes.parse(t, c).orders) {
      assert.ok(VGCNotes.valid(o, c), VGCNotes.say(o, c));
      for (const f of VGCNotes.fields(o, c)) {
        assert.ok(f.opts.some(x => x[0] === f.v), t + ' / ' + f.k + ' ' + f.v);
        for (const [v] of f.opts) { const n = VGCNotes.set(o, f.k, v); assert.equal(typeof VGCNotes.say(n, c), 'string'); assert.ok(!/undefined|null/.test(VGCNotes.say(n, c)), VGCNotes.say(n, c)); if (VGCNotes.valid(n, c)) VGCNotes.job([n], c); }
      }
    }
  }
});
test('a Pokemon or a move that left the team makes its order fall', () => {
  const o = VGCNotes.parse('usa tailwind con pelipper al turno 1', C0).orders[0], c = ctx(EX[1].replace('pelipper', 'charizard'), EX[2]);
  assert.ok(VGCNotes.valid(o, C0)); assert.ok(!VGCNotes.valid(o, c)); assert.equal(VGCNotes.job([o], c).list.length, 0);
});
test('any text: no exception, positions inside the text, an empty note gives nothing', () => {
  assert.deepEqual(VGCNotes.parse('', C0), { orders: [], rest: [] }); assert.equal(VGCNotes.want([], C0), null);
  const W = CASES.flatMap(x => x[0].split(' ')).concat(['…', '😀', 'İ', 'è', ',', '.', '(', '\n', '"', '<b>']); let s = 7;
  const rnd = n => (s = (s * 48271) % 2147483647) % n;
  for (let i = 0; i < 4000; i++) { const t = Array.from({ length: 1 + rnd(18) }, () => W[rnd(W.length)]).join(' '), r = VGCNotes.parse(t, C0); for (const o of r.orders) { VGCNotes.say(o, C0); assert.ok(VGCNotes.valid(o, C0), t + ' => ' + JSON.stringify(o)); } for (const x of r.rest) assert.equal(typeof x.text, 'string'); }
});
/* 27/12/2026, the user: "condizioni di and e or per la Mega", "prima setuppare, poi usare hypnosis" */
test('and / or between conditions, a move after another, "non minacciato"', () => {
  const M = { id: 'milotic', name: 'Milotic', moves: ['coil', 'hypnosis', 'scald', 'protect'], mega: false };
  const X = ctx('raichu incineroar garchomp charizard farigiraf', T2), C = Object.assign({}, X, { me: [M].concat(X.me) }), rd = t => lines(t, C), order = t => VGCNotes.parse(t, C).orders[0];
  assert.deepEqual(rd('Portare milotic e raichu, back incineroar garchomp\nraichu mio megaevolve dopo la morte di Archaludon\nil mio raichu megaevolve dopo la morte del suo raichu.\n\nMilotic vuole settuppare coil quando non é minacciato e fare Hypnosis dopo aver usato Coil'),
    ['Lead: Milotic + Raichu', 'Back: Incineroar + Garchomp', 'Raichu megaevolve, dopo il KO del suo Archaludon o del suo Raichu', 'Milotic usa Coil, se non rischia il KO', 'Milotic usa Hypnosis, dopo che ha usato Coil']);
  for (const [t, l] of [
    ['Milotic deve prima setuppare, poi usare hypnosis', ['Milotic usa Coil, appena può', 'Milotic usa Hypnosis, dopo che ha usato Coil']],
    ['il mio raichu megaevolve se muore archaludon o al turno 4', ['Raichu megaevolve, dopo il KO del suo Archaludon o al turno 4']],
    ['il mio raichu megaevolve solo se sono morti archaludon e sneasler', ['Raichu può megaevolvere solo dopo il KO del suo Archaludon e del suo Sneasler']],
    ['milotic protect quando è minacciato', ['Milotic usa Protect, se rischia il KO']]]) assert.deepEqual(rd(t), l);
  // the menu «Condizioni»: one is enough <-> all of them, there and back
  for (const t of ['il mio raichu megaevolve quando cade archaludon o quando cade sneasler', 'megaevolvi il mio raichu quando cade archaludon o quando finisce la pioggia']) {
    const o = order(t), f = VGCNotes.fields(o, C).find(x => x.k === 'join'); assert.equal(f.v, 'or');
    const a = VGCNotes.set(o, 'join', 'and'); assert.match(VGCNotes.say(a, C), / e /); assert.ok(VGCNotes.valid(a, C)); assert.equal(VGCNotes.say(VGCNotes.set(a, 'join', 'or'), C), VGCNotes.say(o, C)); VGCNotes.job([o, a], C);
  }
  // Coil that left the team makes the order that waits for it fall
  const h = VGCNotes.parse('milotic coil poi hypnosis', C).orders[1]; assert.ok(VGCNotes.valid(h, C)); assert.ok(!VGCNotes.valid(h, Object.assign({}, C, { me: [Object.assign({}, M, { moves: ['hypnosis'] })].concat(C.me.slice(1)) })));
});
/* 29/12/2026, the user: "metti trick room se c'è Regieleki" must not hold against a team without Regieleki */
test('a plan learnt from a similar match-up: rules on who is not there fall, they never become unconditional', () => {
  S.regieleki = ['thunderbolt', 'protect', 'voltswitch', 'electroweb'];
  const T2R = 'basculegion pelipper raichu sneasler whimsicott regieleki', from = ctx(T3, T2R);
  const go = (t, a, b) => { const c = ctx(a, b), r = VGCNotes.parse(t, from); assert.deepEqual(r.rest, [], t); const A = VGCNotes.adapt(r.orders, c); A.orders.forEach(o => assert.ok(VGCNotes.valid(o, c))); return [A.orders.map(o => VGCNotes.say(o, c)), A.off.map(x => x.why)]; };
  const no = 'Regieleki non è nel team avversario';
  for (const t of ['farigiraf usa trick room se c\'è regieleki', 'farigiraf usa trick room quando cade regieleki', 'farigiraf usa trick room finché è vivo regieleki', 'attacca regieleki', 'conserva garchomp fino al ko di regieleki']) {
    assert.deepEqual(go(t, T3, T2), [[], [no]], t);
    const same = go(t, T3, T2R); assert.equal(same[0].length, 1, t); assert.deepEqual(same[1], []);
  }
  assert.deepEqual(go('lead whimsicott e farigiraf. farigiraf usa trick room se c\'è regieleki', T3, T2), [['Lead: Whimsicott + Farigiraf'], [no]]);
  assert.deepEqual(go('charizard megaevolve quando cade il suo regieleki o il suo sneasler', T3, T2)[0], ['Charizard megaevolve, dopo il KO del suo Sneasler']);
  assert.deepEqual(go('farigiraf usa trick room se non c\'è regieleki', T3, T2)[0], ['Farigiraf usa Trick Room, appena può']);
  assert.deepEqual(go('farigiraf usa trick room al turno 1', 'charizard whimsicott sneasler incineroar tyranitar garchomp', T2), [[], ['Farigiraf non è nel tuo team']]);
  // every case of the list, on every other pair of teams: only valid orders come out
  for (const x of CASES) for (const [a, b] of [[T1, T2], [T3, T4], [T5, T6], [T3, T1]]) { const c = ctx(a, b), A = VGCNotes.adapt(VGCNotes.parse(x[0], ctx(x[1], x[2])).orders, c); A.orders.forEach(o => { assert.ok(VGCNotes.valid(o, c)); assert.ok(VGCNotes.say(o, c)); }); VGCNotes.job(A.orders, c); }
});
test('a plan written again reads back as the same orders', () => {
  let n = 0, fix = 0;
  for (const [t, a, b] of CASES) { const c = ctx(a, b), L = VGCNotes.parse(t, c).orders, W = VGCNotes.write(L, c); assert.deepEqual(W.lost, [], t); assert.equal(W.read.length, L.length); W.read.forEach(([r, o]) => { n++; if (!VGCNotes.same(r, o)) fix++; }); }
  assert.ok(fix <= n * 0.05, fix + ' corrections on ' + n);
});
