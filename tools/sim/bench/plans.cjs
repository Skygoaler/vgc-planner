/* The game plans the AI reads in a match-up, in words, without playing any game.
 * node tools/sim/bench/plans.cjs --pairs 0:1,25:0 [--ai <ai.js>] [--n 2] [--out file.md]      indexes of the top teams, from 0 */
'use strict';
/* The plans of the user (a VGC player) for five match-ups, 23/12/2026; reasons in docs/piani-del-giocatore.md.
 * --check: how many of the four and which lead the AI has in common. A reference to understand, not a target to fit. */
const PLAYER = [
  { me: 'LpZ', foe: 'lorcylovesyou', lead: [['Whimsicott', 'Charizard']], back: ['Sneasler', 'Indeedee-F'] },
  { me: 'Hyera', foe: 'LpZ', lead: [['Farigiraf', 'Camerupt'], ['Rillaboom', 'Camerupt']], back: ['Rillaboom', 'Farigiraf', 'Incineroar'] },
  { me: 'Wb_vg', foe: 'Leon000', lead: [['Garchomp', 'Basculegion'], ['Garchomp', 'Grimmsnarl']], back: ['Pelipper', 'Basculegion', 'Grimmsnarl'] },
  { me: 'AKImain', foe: 'LpZ', lead: [['Tyranitar', 'Excadrill']], back: ['Gholdengo', 'Sinistcha'] },
  { me: 'Mlgreen', foe: 'LpZ', lead: [['Ninetales-Alola', 'Heatran']], back: ['Garchomp', 'Rillaboom'] },
];
const L = require('./lib.cjs'); L.load(L.arg('ai'));
const T = L.topTeams(), out = [], SPEED = { tailwind: 'Tailwind', trickroom: 'Trick Room' }, WX = { sunnyday: 'sole', raindance: 'pioggia', sandstorm: 'sabbia', snowscape: 'neve', snow: 'neve' };
if (L.arg('check')) {
  let k4 = 0, kl = 0;
  for (const P of PLAYER) {
    const ix = w => T.findIndex(t => t.who === w), b = new PS.Battle({ formatid: L.FORMAT, seed: [1, 2, 3, 4] });
    b.setPlayer('p1', { name: 'A', team: VGCSim.toSets(T[ix(P.me)].text) }); b.setPlayer('p2', { name: 'B', team: VGCSim.toSets(T[ix(P.foe)].text) });
    const s = b.sides[0], nm = i => s.pokemon[i].species.name, p = VGCAI.gamePlans(b, s)[0], l = VGCAI.planLeads(b, s, p).slice(0, 2).map(x => x.map(nm));
    const four = new Set(P.lead.flat().concat(P.back)), in4 = p.sub.map(nm).filter(n => four.has(n)).length;
    const ok = l.findIndex(x => P.lead.some(y => y.every(n => x.includes(n))));
    const V = VGCAI.leadTable(b), v = V.v[0], pick = V.pairs[0][v.indexOf(Math.max(...v))].map(nm);
    k4 += in4; kl += ok >= 0;
    console.log(P.me + ' - ' + P.foe + ': IA vince ' + nm(p.p) + (p.speed ? ' (' + p.speed + ')' : '') + ', porta ' + p.sub.map(nm).join(', ') + ' [' + in4 + '/4]; lead ' + l.map(x => x.join('+')).join(' o ') + (ok < 0 ? ' [no]' : ok ? ' [secondo]' : ' [si]') + '; dopo le prove ' + pick.join('+'));
  }
  console.log('in comune: ' + k4 + ' su 20 Pokemon, lead ' + kl + ' su 5'); process.exit(0);
}
for (const pr of L.arg('pairs', '0:1').split(',')) {
  const [x, y] = pr.split(':').map(Number), b = new PS.Battle({ formatid: L.FORMAT, seed: [1, 2, 3, 4] });
  b.setPlayer('p1', { name: 'A', team: VGCSim.toSets(T[x].text) }); b.setPlayer('p2', { name: 'B', team: VGCSim.toSets(T[y].text) });
  const side = b.sides[0], mine = side.pokemon, foes = side.foe.pokemon, t0 = Date.now(), plans = VGCAI.gamePlans(b, side), ms = Date.now() - t0;
  const nm = p => p.species.name, set = q => nm(q) + (b.actions.canMegaEvo(q) ? ' (M)' : '');
  out.push('## ' + T[x].who + ' contro ' + T[y].who, '', '- **Io**: ' + mine.map(set).join(', '), '- **Avversario**: ' + foes.map(set).join(', '), '');
  const seen = new Set();
  for (const p of plans) {
    if (seen.size >= +L.arg('n', 2) || seen.has(p.p)) continue; seen.add(p.p);
    const M = i => (i === p.mega ? 'Mega ' : '') + nm(mine[i]), c = [];
    if (p.weather) c.push(p.wxSetter === p.p ? (p.weather === 'sunnyday' ? 'il suo ' : 'la sua ') + WX[p.weather] : WX[p.weather] + ' di ' + M(p.wxSetter));
    if (p.veil >= 0) c.push('Aurora Veil di ' + M(p.veil));
    if (p.perish) c.push('perish trap');
    if (p.speed) c.push(SPEED[p.speed] + ' di ' + M(p.setter));
    out.push('**Piano ' + 'ABC'[seen.size - 1] + ': vince ' + M(p.p) + (c.length ? ' con ' + c.join(' e ') : '') + '**', '',
      '- Batte: ' + (p.beats.map(j => nm(foes[j])).join(', ') || 'nessuno'));
    for (const o of p.obstacles) out.push('- Ostacolo ' + nm(foes[o.foe]) + ': ' + [o.by.length ? 'lo toglie ' + o.by.slice(0, 2).map(M).join(' o ') : o.both ? 'lo tolgono insieme ' + o.both.map(M).join(' e ') : '**nessuno dei quattro lo toglie**', o.cover && o.cover.length ? 'lo copre ' + o.cover.map(M).join(' o ') : ''].filter(Boolean).join(', '));
    for (const j of p.open) if (!p.obstacles.some(o => o.foe === j)) out.push('- Ostacolo ' + nm(foes[j]) + ': **nessuno dei quattro lo toglie**');
    if (p.urgent.length) out.push('- Da togliere subito: ' + p.urgent.map(j => nm(foes[j])).join(', ') + ' (cambia il meteo)');
    out.push('- Porto: ' + p.sub.map(M).join(', '), '- Lead: ' + VGCAI.planLeads(b, side, p).slice(0, 2).map(l => l.map(M).join(' + ')).join(', oppure '), '');
  }
  if (!L.arg('out')) out.push('(' + ms + ' ms)', '');
}
if (L.arg('out')) require('fs').writeFileSync(L.arg('out'), ['# Piani partita da giudicare', '', 'Come l\'IA legge cinque matchup veri, senza giocare partite. Per ognuno: il piano A è quello che seguirei? Chi manca, chi è di troppo?', '', 'File generato da `node tools/sim/bench/plans.cjs`.', ''].concat(out).join('\n')); else console.log(out.join('\n'));
