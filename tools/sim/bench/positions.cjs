/* Positions with a known good answer (phase 0 of docs/superpowers/specs/2026-12-22-piano-partita-design.md).
 * node tools/sim/bench/positions.cjs [--ai <ai.js>] [--seeds 20] [--only id] [--show]
 * Each position is built on the engine: two small teams, the leads, then HP / field / Mega set by hand. `facts` are the
 * premises (who moves first, what KOs what), checked on the engine before asking the AI: a false premise is an error of
 * the position, not of the AI. `good(actions)` says if a choice is one of the good answers. The number printed is how
 * often the AI gives a good answer over the seeds. The answers are judgements of a player, not proofs: a position on
 * which strong players disagree does not belong here. */
'use strict';
const { isMainThread, parentPort, workerData } = require('worker_threads');
const L = require('./lib.cjs');

// name, item, ability, nature, SP (HP Atk Def SpA SpD Spe), moves
const mon = (species, item, ability, nature, sp, moves) => ({ name: species, species, item, ability, nature, evs: { hp: sp[0], atk: sp[1], def: sp[2], spa: sp[3], spd: sp[4], spe: sp[5] }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 }, level: 50, moves });
const M = {
  froslass: () => mon('Froslass', 'Froslassite', 'Cursed Body', 'Timid', [2, 0, 0, 32, 0, 32], ['Blizzard', 'Shadow Ball', 'Icy Wind', 'Protect']),
  garchomp: () => mon('Garchomp', 'Soft Sand', 'Rough Skin', 'Jolly', [2, 32, 0, 0, 0, 32], ['Stomping Tantrum', 'Dragon Claw', 'Rock Slide', 'Protect']),
  incineroar: () => mon('Incineroar', 'Sitrus Berry', 'Intimidate', 'Careful', [32, 0, 16, 0, 18, 0], ['Fake Out', 'Taunt', 'Flare Blitz', 'Parting Shot']),
  kingambit: () => mon('Kingambit', 'Black Glasses', 'Defiant', 'Adamant', [32, 32, 0, 0, 2, 0], ['Kowtow Cleave', 'Sucker Punch', 'Iron Head', 'Protect']),
  farigiraf: () => mon('Farigiraf', '', 'Armor Tail', 'Quiet', [32, 0, 16, 18, 0, 0], ['Trick Room', 'Psychic', 'Hyper Voice', 'Helping Hand']),
  pelipper: () => mon('Pelipper', 'Damp Rock', 'Drizzle', 'Modest', [32, 0, 0, 32, 2, 0], ['Hurricane', 'Weather Ball', 'Tailwind', 'Protect']),
  hatterene: () => mon('Hatterene', 'Life Orb', 'Magic Bounce', 'Quiet', [32, 0, 0, 32, 2, 0], ['Trick Room', 'Psychic', 'Dazzling Gleam', 'Protect']),
  torkoal: () => mon('Torkoal', 'Charcoal', 'Drought', 'Quiet', [32, 0, 0, 32, 2, 0], ['Eruption', 'Heat Wave', 'Earth Power', 'Protect']),
  indeedee: () => mon('Indeedee-F', 'Rocky Helmet', 'Psychic Surge', 'Bold', [32, 0, 32, 0, 2, 0], ['Psychic', 'Helping Hand', 'Follow Me', 'Protect']),
  whimsicott: () => mon('Whimsicott', 'Focus Sash', 'Prankster', 'Timid', [2, 0, 0, 32, 0, 32], ['Moonblast', 'Tailwind', 'Encore', 'Protect']),
  dragonite: () => mon('Dragonite', 'Leftovers', 'Multiscale', 'Adamant', [32, 32, 0, 0, 2, 0], ['Dragon Dance', 'Dragon Claw', 'Extreme Speed', 'Protect']),
  gholdengo: () => mon('Gholdengo', 'Life Orb', 'Good as Gold', 'Modest', [2, 0, 0, 32, 0, 32], ['Make It Rain', 'Shadow Ball', 'Nasty Plot', 'Protect']),
  sneasler: () => mon('Sneasler', 'White Herb', 'Poison Touch', 'Jolly', [2, 32, 0, 0, 0, 32], ['Close Combat', 'Dire Claw', 'Fake Out', 'Protect']),
  regidrago: () => mon('Regidrago', 'Life Orb', "Dragon's Maw", 'Timid', [2, 0, 0, 32, 0, 32], ['Dragon Energy', 'Earth Power', 'Draco Meteor', 'Protect']),
  // the match-up the user explained move by move (LpZ against lorcylovesyou, sets of the two teams)
  sneaslerSeed: () => mon('Sneasler', 'Psychic Seed', 'Unburden', 'Adamant', [2, 32, 0, 0, 0, 32], ['Close Combat', 'Rock Tomb', 'Dire Claw', 'Protect']),
  salamence: () => mon('Salamence', 'Salamencite', 'Intimidate', 'Timid', [13, 0, 0, 15, 6, 32], ['Protect', 'Hyper Voice', 'Draco Meteor', 'Tailwind']),
  heatran: () => mon('Heatran', 'Shuca Berry', 'Flash Fire', 'Modest', [2, 0, 0, 32, 0, 32], ['Magma Storm', 'Substitute', 'Earth Power', 'Protect']),
  rillaboom: () => mon('Rillaboom', 'Assault Vest', 'Grassy Surge', 'Adamant', [32, 5, 1, 0, 20, 8], ['Wood Hammer', 'Grassy Glide', 'Fake Out', 'High Horsepower']),
  raichu: () => mon('Raichu', 'Raichunite Y', 'Lightning Rod', 'Timid', [28, 0, 14, 0, 0, 24], ['Protect', 'Zap Cannon', 'Focus Blast', 'Fake Out']),
  primarina: () => mon('Primarina', 'Leftovers', 'Liquid Voice', 'Modest', [21, 0, 24, 5, 0, 16], ['Hyper Voice', 'Moonblast', 'Calm Mind', 'Protect']),
  floette: () => mon('Floette-Eternal', 'Floettite', 'Flower Veil', 'Modest', [20, 0, 22, 5, 0, 19], ['Moonblast', 'Protect', 'Dazzling Gleam', 'Calm Mind']),
};

/* one action of a choice string: { id, target: name of the foe aimed at, ally: true if my own side, sw: name switched in } */
function actions(b, side, choice) {
  return choice.split(',').map((s, i) => {
    s = s.trim();
    let r = /^switch (\d+)/.exec(s); if (r) return { sw: side.pokemon[+r[1] - 1].name };
    r = /^move (\d+)(?: (-?\d+))?/.exec(s); if (!r) return {};
    const mv = side.activeRequest.active[i].moves[+r[1] - 1], t = r[2] ? +r[2] : 0;
    return { id: mv.id, target: t > 0 ? side.foe.active[t - 1].name : null, ally: t < 0 };
  });
}
const does = (a, id, target) => a.id === id && (!target || a.target === target);
const attacks = (b, a) => !!a.id && b.dex.moves.get(a.id).category !== 'Status';

const TR = (b, n) => { b.field.addPseudoWeather('trickroom', b.sides[1].active[0]); b.field.pseudoWeather.trickroom.duration = n; };
const TW = (b, s, n) => { b.sides[s].addSideCondition('tailwind', b.sides[s].active[0]); b.sides[s].sideConditions.tailwind.duration = n; };
const hp = (p, f) => { p.hp = Math.max(1, Math.floor(p.maxhp * f)); };

/* facts receive tools: dmg(src, tgt, move) = [min, max] damage, first(a, b) = a is faster now */
/* Every position reads like a card: title, answer (what a strong player does), why. The rest is for the engine:
 *   a, b   my team and the foe's (the first two are on the field)     mega  [side, place] already Mega Evolved
 *   set    HP, field and turns left                                    fresh the first turn (Fake Out works)
 *   facts  the premises, checked on the engine                         good  is the AI's choice one of the answers?
 * For the cards in Italian: node tools/sim/bench/positions.cjs --cards docs/posizioni-di-prova.md */
const POS = [
  { id: 'v1-nega-trick-room',
    title: "Trick Room in arrivo, con Kingambit accanto",
    answer: "Froslass esce per Garchomp, Incineroar usa Flare Blitz su Kingambit",
    why: "Il video risponde Protect e Taunt su Farigiraf, ma come esempio in astratto. Con questi set, giocando fino in fondo (300 partite per giocata), vince l'11% contro il 34%: Flare Blitz ferisce Kingambit, e se entra Pelipper il Taunt va a vuoto.", src: 'utente, 24/12/2026, dalle partite simulate',
    a: ['froslass', 'incineroar', 'garchomp'], b: ['farigiraf', 'kingambit', 'pelipper'], mega: [[0, 0]],
    facts: (b, [f, i], [g, k], t) => [t.dmg(k, f, 'suckerpunch')[0] >= f.hp, t.dmg(f, g, 'blizzard')[1] < g.hp],
    good: a => a[0].sw === 'Garchomp' && does(a[1], 'flareblitz', 'Kingambit') },
  { id: 'v2-ultimo-turno-tr',
    title: "Resistere all'ultimo turno di Trick Room",
    answer: "Protect con entrambi",
    why: "Trick Room finisce a fine turno. Adesso gli avversari muovono per primi e fanno KO a tutti e due; dal turno dopo torno io a muovere per primo.", src: 'video, decisione 2',
    a: ['froslass', 'garchomp', 'incineroar'], b: ['farigiraf', 'kingambit', 'pelipper'], mega: [[0, 0]],
    set: (b, [f, g]) => { TR(b, 1); hp(f, 0.6); hp(g, 0.35); },
    facts: (b, [f, g], [x, k], t) => [t.first(x, f), t.first(k, g), t.dmg(k, g, 'ironhead')[0] >= g.hp || t.dmg(k, g, 'kowtowcleave')[0] >= g.hp, t.dmg(k, f, 'kowtowcleave')[0] >= f.hp],
    good: a => does(a[0], 'protect') && does(a[1], 'protect') },
  { id: 'v3-togli-la-rimonta',
    title: "Togliere l'unica via di rimonta",
    answer: "Kingambit usa Kowtow Cleave su Farigiraf, Garchomp colpisce Pelipper (Dragon Claw o Rock Slide)",
    why: "Sono in vantaggio e solo Trick Room può ribaltare la partita: va eliminata Farigiraf, che può rimetterla. Garchomp da solo non la fa KO, ma chiude Pelipper.", src: 'video, decisione 3',
    a: ['garchomp', 'kingambit'], b: ['farigiraf', 'pelipper'],
    set: (b, [g, k], [f, p]) => { hp(f, 0.6); hp(p, 0.3); hp(k, 0.8); },
    facts: (b, [g, k], [f, p], t) => [t.dmg(k, f, 'kowtowcleave')[0] >= f.hp, t.dmg(g, p, 'dragonclaw')[0] >= p.hp, t.dmg(g, f, 'dragonclaw')[1] < f.hp],
    good: a => (does(a[0], 'dragonclaw', 'Pelipper') || does(a[0], 'rockslide')) && does(a[1], 'kowtowcleave', 'Farigiraf') },
  { id: 'fine-tailwind-avversario',
    title: "Far scadere il Tailwind avversario",
    answer: "Protect con entrambi",
    why: "È l'ultimo turno del loro Tailwind: ora Garchomp muove per primo e può fare KO a uno dei miei. Dal turno dopo il vantaggio di velocità è finito.", src: 'vgcguide, Protect',
    a: ['regidrago', 'garchomp', 'incineroar'], b: ['gholdengo', 'garchomp', 'pelipper'],
    set: (b, [r, g]) => { TW(b, 1, 1); hp(r, 0.5); hp(g, 0.4); },
    facts: (b, [r, g], [h, f], t) => [t.first(h, g), t.first(f, r), t.dmg(f, r, 'dragonclaw')[0] >= r.hp, t.dmg(f, g, 'dragonclaw')[0] >= g.hp],
    good: a => does(a[0], 'protect') && does(a[1], 'protect') },
  { id: 'usa-il-tuo-tailwind',
    title: "Sfruttare l'ultimo turno del mio Tailwind",
    answer: "Attaccare con entrambi",
    why: "Il vantaggio dura solo questo turno e ho due KO disponibili: proteggersi o cambiare lo spreca.", src: 'video, vantaggio a tempo',
    a: ['regidrago', 'garchomp', 'whimsicott'], b: ['gholdengo', 'dragonite', 'incineroar'],
    set: (b, m, [g, d]) => { TW(b, 0, 1); hp(d, 0.7); hp(g, 0.7); },
    facts: (b, [r, g], [h, d], t) => [t.first(r, h), t.dmg(r, d, 'dracometeor')[0] >= d.hp, t.dmg(g, h, 'stompingtantrum')[0] >= h.hp],
    good: (a, b) => attacks(b, a[0]) && attacks(b, a[1]) },
  { id: 'doppio-ko',
    title: "Prendere due KO sicuri",
    answer: "Garchomp usa Stomping Tantrum su Gholdengo, Sneasler usa Close Combat su Kingambit",
    why: "Ogni colpo è un KO sicuro. Solo Sucker Punch di Kingambit può arrivare prima, e non fa KO a nessuno dei due.", src: 'regola di base',
    a: ['garchomp', 'sneasler'], b: ['gholdengo', 'kingambit'],
    set: (b, m, [g]) => { hp(g, 0.8); },
    facts: (b, [c, s], [g, k], t) => [t.first(c, g), t.first(s, k), t.dmg(c, g, 'stompingtantrum')[0] >= g.hp, t.dmg(s, k, 'closecombat')[0] >= k.hp, t.dmg(k, c, 'suckerpunch')[1] < c.hp, t.dmg(k, s, 'suckerpunch')[1] < s.hp],
    good: a => does(a[0], 'stompingtantrum', 'Gholdengo') && does(a[1], 'closecombat', 'Kingambit') },
  { id: 'fake-out-sul-setter',
    title: "Fermare chi mette Trick Room",
    answer: "KO a Hatterene con Make It Rain di Gholdengo, che è più veloce; il compagno usa Fake Out o attacca",
    why: "Hatterene al primo turno vuole Trick Room, ma Gholdengo muove prima e la mette KO da solo. Fake Out può così fermare Torkoal o assicurare il turno su Hatterene.", src: 'vgcguide, Trick Room', fresh: true,
    a: ['sneasler', 'gholdengo', 'garchomp'], b: ['hatterene', 'torkoal', 'kingambit'],
    facts: (b, [s, g], [h], t) => [t.first(g, h), t.dmg(g, h, 'makeitrain')[0] >= h.hp],
    good: (a, b) => (does(a[1], 'makeitrain') && attacks(b, a[0])) || (does(a[0], 'fakeout', 'Hatterene') && attacks(b, a[1])) },
  { id: 'niente-fake-out-nel-terreno',
    title: "Fake Out bloccato da Psychic Terrain",
    answer: "Qualunque mossa di Sneasler, tranne Fake Out",
    why: "Con Psychic Terrain le mosse con priorità non colpiscono chi è a terra: Fake Out è un turno perso.", src: 'regola del gioco', fresh: true,
    a: ['sneasler', 'gholdengo', 'garchomp'], b: ['indeedee', 'kingambit', 'torkoal'],
    facts: b => [b.field.isTerrain('psychicterrain')],
    good: a => a[0].id !== 'fakeout' },
  { id: 'niente-sucker-punch-con-armor-tail',
    title: "Sucker Punch bloccato da Armor Tail",
    answer: "Qualunque mossa di Kingambit, tranne Sucker Punch",
    why: "Armor Tail di Farigiraf blocca la priorità anche sul compagno.", src: 'video, decisione 3',
    a: ['kingambit', 'garchomp', 'incineroar'], b: ['farigiraf', 'gholdengo', 'pelipper'],
    facts: (b, m, [f]) => [f.ability === 'armortail'],
    good: a => a[0].id !== 'suckerpunch' },
  { id: 'follow-me-per-il-setup',
    title: "Coprire il compagno che rischia il KO",
    answer: "Indeedee-F usa Follow Me, Gholdengo attacca o usa Nasty Plot",
    why: "Garchomp muove prima di Gholdengo e lo farebbe KO con Stomping Tantrum. Indeedee-F attira quel colpo e lo regge; se poi cade per Kowtow Cleave, Gholdengo ha comunque attaccato.", src: 'vgcguide, team preview',
    a: ['indeedee', 'gholdengo', 'garchomp'], b: ['garchomp', 'kingambit', 'incineroar'],
    set: (b, [i, g]) => hp(g, 0.75),
    facts: (b, [i, g], [c], t) => [t.first(c, g), t.dmg(c, g, 'stompingtantrum')[0] >= g.hp, t.dmg(c, i, 'stompingtantrum')[1] < i.hp],
    good: a => does(a[0], 'followme') && a[1].id !== 'protect' && !a[1].sw },
  { id: 'setup-dietro-fake-out',
    title: "Potenziarsi dietro il Fake Out del compagno",
    answer: "Rillaboom usa Fake Out su Sneasler, Floette usa Calm Mind",
    why: "Solo Sneasler minaccia Floette, e Fake Out lo ferma per questo turno: Regidrago coi colpi Drago non la tocca. Il turno e gratis.", src: 'utente, 25/12/2026',
    a: ['floette', 'rillaboom', 'incineroar'], b: ['sneasler', 'regidrago', 'kingambit'], mega: [[0, 0]], fresh: true,
    facts: (b, [f, r], [s, g], t) => [t.dmg(s, f, 'direclaw')[1] > f.hp * 0.6, t.dmg(g, f, 'earthpower')[1] < f.hp * 0.5, t.dmg(g, f, 'dragonenergy')[1] === 0],
    good: a => does(a[0], 'calmmind') && does(a[1], 'fakeout', 'Sneasler') },
  { id: 'setup-senza-minacce',
    title: "Potenziarsi quando nessuno minaccia",
    answer: "Floette usa Calm Mind",
    why: "Ne Regidrago ne Dragonite fanno danni seri a Floette: ogni turno di Calm Mind rende piu forti tutti i colpi successivi.", src: 'utente, 25/12/2026',
    a: ['floette', 'incineroar', 'rillaboom'], b: ['regidrago', 'dragonite', 'kingambit'], mega: [[0, 0]],
    facts: (b, [f], [g, d], t) => [t.dmg(g, f, 'earthpower')[1] < f.hp * 0.5, t.dmg(d, f, 'extremespeed')[1] < f.hp * 0.5, t.dmg(d, f, 'dragonclaw')[1] === 0],
    good: a => does(a[0], 'calmmind') },
  { id: 'non-rimettere-tailwind',
    title: "Tailwind già attivo",
    answer: "Qualunque mossa di Whimsicott, tranne Tailwind",
    why: "Mancano ancora 3 turni: rimetterlo fallisce.", src: 'regola del gioco',
    a: ['whimsicott', 'regidrago', 'garchomp'], b: ['gholdengo', 'incineroar', 'kingambit'],
    set: b => TW(b, 0, 3), facts: b => [!!b.sides[0].sideConditions.tailwind],
    good: a => a[0].id !== 'tailwind' },
  { id: 'tailwind-per-ribaltare',
    title: "Mettere Tailwind per dare il turno a chi chiude",
    answer: "Whimsicott usa Tailwind (il compagno è libero)",
    why: "Oggi Sneasler e Garchomp muovono prima di Regidrago. Con Tailwind muove prima lui, e Dragon Energy è più forte quanto più è alta la sua vita.", src: 'vgcguide, game plan',
    a: ['whimsicott', 'regidrago', 'garchomp'], b: ['sneasler', 'incineroar', 'garchomp'],
    facts: (b, [w, r], [s], t) => [t.first(s, r), t.dmg(s, r, 'closecombat')[1] < r.hp],
    good: a => does(a[0], 'tailwind') },
  { id: 'encore-su-protect',
    title: "Bloccare Garchomp su Protect",
    answer: "Whimsicott usa Encore su Garchomp",
    why: "Garchomp ha appena usato Protect. Encore lo costringe a ripeterlo: per qualche turno gioco in due contro uno. Con Kingambit non funzionerebbe: i tipi Buio sono immuni alle mosse di stato rese prioritarie da Prankster.", src: 'gioco comune, corretta dall\'utente',
    a: ['whimsicott', 'sneasler', 'regidrago'], b: ['garchomp', 'kingambit', 'gholdengo'],
    set: (b, m, [g]) => { const mv = b.dex.getActiveMove('protect'); g.lastMove = mv; g.lastMoveUsed = mv; g.addVolatile('stall'); },
    facts: (b, [w], [g], t) => [t.first(w, g), !g.hasType('Dark')],
    good: a => does(a[0], 'encore', 'Garchomp') },
  { id: 'niente-prankster-sul-buio',
    title: "Prankster non funziona sui tipi Buio",
    answer: "Qualunque mossa di Whimsicott, tranne Encore su Kingambit",
    why: "Kingambit ha appena usato Protect ed Encore sembrerebbe ottimo, ma i tipi Buio sono immuni alle mosse di stato rese prioritarie da Prankster: sarebbe un turno perso.", src: 'utente',
    a: ['whimsicott', 'garchomp', 'regidrago'], b: ['kingambit', 'incineroar', 'gholdengo'],
    set: (b, m, [g]) => { const mv = b.dex.getActiveMove('protect'); g.lastMove = mv; g.lastMoveUsed = mv; g.addVolatile('stall'); },
    facts: (b, m, [g]) => [g.hasType('Dark')],
    good: a => a[0].id !== 'encore' || a[0].target !== 'Kingambit' },
  { id: 'salva-chi-chiude',
    title: "Conservare il Pokémon che vince il finale",
    answer: "Garchomp usa Protect o esce",
    why: "Garchomp batte da solo i due che restano in panchina, ma ora Froslass muove prima e lo fa KO con Blizzard. Perderlo adesso costa la partita.", src: 'video, win condition',
    a: ['garchomp', 'incineroar', 'kingambit'], b: ['froslass', 'gholdengo', 'torkoal', 'kingambit'], mega: [[1, 0]],
    set: (b, [g]) => hp(g, 0.9),
    facts: (b, [g, i], [f], t) => [t.first(f, g), t.dmg(f, g, 'blizzard')[0] >= g.hp],
    good: a => does(a[0], 'protect') || !!a[0].sw },
  { id: 'trick-room-se-lenti',
    title: "Mettere Trick Room con due Pokémon lenti",
    answer: "Farigiraf usa Trick Room (Torkoal è libero)",
    why: "I miei due muovono dopo entrambi gli avversari e Farigiraf regge il turno. Con Trick Room l'ordine si inverte.", src: 'vgcguide, game plan',
    a: ['farigiraf', 'torkoal', 'kingambit'], b: ['garchomp', 'froslass', 'sneasler'],
    facts: (b, [f, o], [c, g], t) => [t.first(c, f), t.first(c, o), t.first(g, f), t.first(g, o), t.best(c, f) + t.best(g, f) < f.hp],
    good: a => does(a[0], 'trickroom') },
  { id: 'non-chiudere-la-mia-tr',
    title: "Non annullare la propria Trick Room",
    answer: "Qualunque mossa di Farigiraf, tranne Trick Room",
    why: "Trick Room è attiva e lavora per me: usarla di nuovo la toglie.", src: 'regola del gioco',
    a: ['farigiraf', 'torkoal', 'kingambit'], b: ['garchomp', 'gholdengo', 'sneasler'],
    set: b => TR(b, 3), facts: (b, [f], [c], t) => [t.first(f, c)],
    good: a => a[0].id !== 'trickroom' },
  { id: 'scout-salamence-heatran',
    title: "Primo turno contro Salamence e Heatran: guardare prima di attaccare",
    answer: "Sneasler usa Protect, Indeedee-F usa Psychic su Salamence",
    why: "Sneasler ha subito Intimidate e Heatran può proteggersi. Con Protect vedo cosa fanno; intanto Salamence, che quasi certamente attacca, prende danni gratis.", src: 'utente, 23/12/2026', fresh: true,
    a: ['sneaslerSeed', 'indeedee', 'regidrago', 'whimsicott'], b: ['salamence', 'heatran', 'primarina', 'rillaboom'],
    facts: (b, [s, i], [m, h], t) => [s.boosts.atk === -1, t.first(s, m), t.dmg(s, h, 'closecombat')[0] < h.hp, t.dmg(i, m, 'psychic')[0] > 0.3 * m.maxhp],
    good: a => does(a[0], 'protect') && does(a[1], 'psychic', 'Salamence') },
  { id: 'scout-salamence-rillaboom',
    title: "Primo turno contro Salamence e Rillaboom: guardare prima di attaccare",
    answer: "Sneasler usa Protect, Indeedee-F usa Psychic su Salamence",
    why: "Sneasler ha subito Intimidate e High Horsepower di Rillaboom può metterlo KO. Con Protect vedo cosa fanno e intanto Salamence prende danni gratis.", src: 'utente, 23/12/2026', fresh: true,
    a: ['sneaslerSeed', 'indeedee', 'regidrago', 'whimsicott'], b: ['salamence', 'rillaboom', 'primarina', 'heatran'],
    facts: (b, [s, i], [m, q], t) => [s.boosts.atk === -1, t.dmg(q, s, 'highhorsepower')[1] >= s.hp, t.dmg(s, q, 'direclaw')[1] < q.hp, b.field.terrain === 'psychicterrain'],
    good: a => does(a[0], 'protect') && does(a[1], 'psychic', 'Salamence') },
  { id: 'raichu-scoperto',
    title: "Salamence con Raichu: colpire Raichu",
    answer: "Sneasler resta e attacca Raichu",
    why: "Sono due Megapietre: quasi sempre megaevolve Salamence e Raichu resta in forma base, fragile e scoperto.", src: 'utente, 23/12/2026', fresh: true,
    a: ['sneaslerSeed', 'indeedee', 'regidrago', 'whimsicott'], b: ['salamence', 'raichu', 'primarina', 'heatran'],
    facts: (b, [s, i], [m, q], t) => [t.first(s, q), t.dmg(s, q, 'closecombat')[0] + t.dmg(i, q, 'psychic')[0] >= q.hp],
    good: (a, b) => attacks(b, a[0]) && a[0].target === 'Raichu' },
  { id: 'helping-hand-su-heatran',
    title: "Secondo turno: mettere KO Heatran con Helping Hand",
    answer: "Sneasler usa Close Combat su Heatran, Indeedee-F usa Helping Hand",
    why: "Heatran si è protetto nel turno prima, quindi difficilmente ci riesce ancora. Da solo Close Combat può non bastare; con Helping Hand è KO.", src: 'utente, 23/12/2026',
    a: ['sneaslerSeed', 'indeedee', 'regidrago', 'whimsicott'], b: ['salamence', 'heatran', 'primarina', 'rillaboom'], mega: [[1, 0]],
    set: (b, [s, i], [m, h]) => { hp(m, 0.6); hp(i, 0.65); h.addVolatile('stall'); },
    facts: (b, [s, i], [m, h], t) => [t.first(s, m), t.dmg(s, h, 'closecombat')[0] < h.hp, 1.45 * t.dmg(s, h, 'closecombat')[0] >= h.hp],
    good: a => does(a[0], 'closecombat', 'Heatran') && does(a[1], 'helpinghand') },
  { id: 'chiudere-salamence',
    title: "Secondo turno contro Salamence ferito e Rillaboom: chiudere Salamence",
    answer: "Sneasler colpisce Salamence (Rock Tomb o Dire Claw) e Indeedee-F usa Psychic su Salamence; ha senso anche Dire Claw su Rillaboom con Follow Me",
    why: "Insieme lo mettono KO. Indeedee-F muove per ultima ma di solito sopravvive: Sneasler si è appena protetto e l'avversario è portato a raddoppiare su di lui (Hyper Voice e High Horsepower).", src: 'utente, 23/12/2026',
    a: ['sneaslerSeed', 'indeedee', 'regidrago', 'whimsicott'], b: ['salamence', 'rillaboom', 'primarina', 'heatran'], mega: [[1, 0]],
    set: (b, [s, i], [m]) => { hp(m, 0.6); hp(i, 0.65); s.addVolatile('stall'); },
    facts: (b, [s, i], [m, q], t) => [t.first(s, m), t.dmg(s, m, 'rocktomb')[0] + t.dmg(i, m, 'psychic')[0] >= m.hp, t.dmg(s, m, 'direclaw')[0] + t.dmg(i, m, 'psychic')[0] >= m.hp, t.dmg(m, i, 'hypervoice')[1] < i.hp],
    good: a => (does(a[0], 'rocktomb', 'Salamence') || does(a[0], 'direclaw', 'Salamence')) && does(a[1], 'psychic', 'Salamence') || does(a[0], 'direclaw', 'Rillaboom') && does(a[1], 'followme') },
];

function build(p) {
  const team = l => l.map(k => M[k]());
  const b = new PS.Battle({ formatid: L.FORMAT, seed: [1, 2, 3, 4] });
  b.setPlayer('p1', { name: 'A', team: team(p.a) }); b.setPlayer('p2', { name: 'B', team: team(p.b) });
  const order = l => 'team ' + l.map((x, i) => i + 1).join(', ');
  b.choose('p1', order(p.a)); b.choose('p2', order(p.b));
  if (b.requestState === 'teampreview') b.commitChoices();
  for (const [s, i] of p.mega || []) b.actions.runMegaEvo(b.sides[s].active[i]);
  if (!p.fresh) { b.turn = 4; for (const s of b.sides) for (const x of s.active) x.activeMoveActions = 1; }
  // what the engine does at the end of the turn: Fake Out cannot be chosen any more
  if (!p.fresh) for (const s of b.sides) for (const x of s.active) x.disableMove('fakeout');
  if (p.set) p.set(b, b.sides[0].active, b.sides[1].active);
  b.makeRequest('move');
  return b;
}
function tools(b) {
  const T = {
    best: (s, t) => Math.max(...s.moveSlots.map(x => b.dex.moves.get(x.id)).filter(m => m.category !== 'Status').map(m => T.dmg(s, t, m.id)[1])), // highest roll of its best move
    first: (x, y) => { return x.getActionSpeed() > y.getActionSpeed(); /* the engine already turns it round in Trick Room */ },
    dmg: (s, t, id) => {
      const out = [];
      for (const r of [15, 0]) {
        const old = b.randomizer; b.randomizer = n => b.trunc(b.trunc(n * (100 - r)) / 100);
        const m = b.dex.getActiveMove(id); m.hit = 1; m.willCrit = false;
        m.spreadHit = m.target === 'allAdjacentFoes' || m.target === 'allAdjacent';
        b.setActiveMove(m, s, t);
        try { b.singleEvent('ModifyType', m, null, s, t, m, m); b.runEvent('ModifyType', s, t, m, m); out.push(+b.actions.getDamage(s, t, m, true) || 0); } finally { b.randomizer = old; b.clearActiveMove(); }
      }
      return out;
    },
  };
  return T;
}

if (isMainThread) main(); else {
  L.load(workerData.ai);
  parentPort.on('message', j => {
    if (!j) process.exit(0);
    const p = POS[j.i];
    try {
      const f = build(p), facts = p.facts(f, f.sides[0].active, f.sides[1].active, tools(f));
      const c = {}; let ok = 0;
      if (facts.every(Boolean)) for (let s = 1; s <= j.seeds; s++) {
        const b = build(p), side = b.sides[0];
        const ch = VGCAI.chooseMoves(b, side, VGCAI.rngFrom(s * 7919 + 17), j.mode === 'smart' ? Object.assign({}, VGCAI.SEARCH_DEFAULTS) : { mode: 'heuristic' });
        const a = actions(b, side, ch); while (a.length < 2) a.push({});
        const say = a.map(x => x.sw ? 'cambio ' + x.sw : x.id ? x.id + (x.target ? '>' + x.target : '') : '-').join(' + ');
        c[say] = (c[say] || 0) + 1; if (p.good(a, b)) ok++;
      }
      parentPort.postMessage({ facts, ok, c });
    } catch (e) { parentPort.postMessage({ err: String(e && e.stack || e).slice(0, 400) }); }
  });
}
async function main() {
  const only = L.arg('only'), seeds = +L.arg('seeds', 20), show = L.arg('show'), R = {}, jobs = [];
  POS.forEach((p, i) => { if (!only || p.id === only) for (const mode of ['fast', 'smart']) jobs.push({ i, mode, seeds }); });
  let bad = 0;
  const cards = L.arg('cards');
  await L.pool(__filename, { ai: L.arg('ai') }, jobs, (r, j) => { (R[j.i] = R[j.i] || {})[j.mode] = r; }, 8);
  const tot = { fast: 0, smart: 0 }; let n = 0;
  console.log('posizione'.padEnd(38) + 'Fast-Sim  Deep-Sim');
  for (const i of Object.keys(R)) {
    const x = R[i], e = x.fast.err || x.smart.err, p = POS[i];
    if (e || !x.fast.facts.every(Boolean)) { bad++; console.log(p.id.padEnd(38) + (e ? 'ERRORE ' + e : 'PREMESSA FALSA ' + JSON.stringify(x.fast.facts))); continue; }
    n++;
    const pc = m => { const v = x[m].ok / seeds; tot[m] += v; return (100 * v).toFixed(0).padStart(6) + '%  '; };
    console.log(p.id.padEnd(38) + pc('fast') + pc('smart'));
    if (show) for (const m of ['fast', 'smart']) console.log('    ' + m + ': ' + Object.entries(x[m].c).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => v + ' ' + k).join(' | '));
  }
  console.log('media'.padEnd(38) + (100 * tot.fast / n).toFixed(0).padStart(6) + '%  ' + (100 * tot.smart / n).toFixed(0).padStart(6) + '%   (' + n + ' posizioni, ' + seeds + ' prove ciascuna)');
  if (cards) require('fs').writeFileSync(cards, writeCards(R, seeds));
  if (bad) process.exitCode = 1;
}

/* the positions as cards to read and correct: the field comes from the engine, not from hand-written text */
function writeCards(R, seeds) {
  L.load(L.arg('ai'));
  const out = ['# Posizioni di prova dell\'IA', '',
    'Situazioni con una risposta che un giocatore forte dovrebbe dare. Servono a capire se l\'IA ragiona, non solo se vince.',
    'Le risposte sono giudizi di gioco: **correggi quelle con cui non sei d\'accordo**, citando il numero.', '',
    'File generato da `node tools/sim/bench/positions.cjs --cards docs/posizioni-di-prova.md`.', ''];
  POS.forEach((p, n) => {
    if (!R[n]) return;
    const b = build(p), t = tools(b), on = [];
    const name = q => q.species.isMega ? 'Mega ' + q.species.baseSpecies : q.species.name;
    const show = q => name(q) + (q.hp < q.maxhp ? ' (' + Math.round(100 * q.hp / q.maxhp) + '% PS)' : '');
    const line = s => s.active.map(show).join(' + ') + (s.pokemon.length > s.active.length ? '; in panchina ' + s.pokemon.filter(q => !s.active.includes(q)).map(show).join(', ') : '');
    const f = b.field, turns = x => x === 1 ? 'ultimo turno' : 'ancora ' + x + ' turni';
    if (f.pseudoWeather.trickroom) on.push('Trick Room (' + turns(f.pseudoWeather.trickroom.duration) + ')');
    b.sides.forEach((s, i) => { if (s.sideConditions.tailwind) on.push('Tailwind ' + (i ? 'avversario' : 'mio') + ' (' + turns(s.sideConditions.tailwind.duration) + ')'); });
    if (f.weather) on.push({ sunnyday: 'Sole', raindance: 'Pioggia', sandstorm: 'Sabbia', snowscape: 'Neve' }[f.weather] || f.weather); if (f.terrain) on.push(b.dex.conditions.get(f.terrain).name);
    const order = b.sides[0].active.concat(b.sides[1].active).sort((x, y) => t.first(x, y) ? -1 : t.first(y, x) ? 1 : 0).map(q => name(q) + (b.sides[0].active.includes(q) ? ' (mio)' : ''));
    const x = R[n], pc = m => x[m].err ? 'errore' : Math.round(100 * x[m].ok / seeds) + '%';
    out.push('## ' + (n + 1) + '. ' + p.title, '', '- **Io**: ' + line(b.sides[0]), '- **Avversario**: ' + line(b.sides[1]));
    if (on.length) out.push('- **Campo**: ' + on.join(', '));
    out.push('- **Ordine di velocità**: ' + order.join(', '), '', '**Risposta giusta**: ' + p.answer + '.', '', '**Perché**: ' + p.why, '',
      'L\'IA risponde così: Fast-Sim ' + pc('fast') + ', Deep-Sim ' + pc('smart') + '. *Fonte: ' + p.src + '.*', '');
  });
  out.push('## Set usati', '', '| Pokémon | Strumento | Abilità | Mosse |', '|---|---|---|---|');
  for (const k of Object.keys(M)) { const m = M[k](); out.push('| ' + [m.name, m.item || 'nessuno', m.ability, m.moves.join(', ')].join(' | ') + ' |'); }
  return out.join('\n') + '\n';
}
