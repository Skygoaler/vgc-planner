/* VGC Team Planner - ottimizzatore di spread: il minor numero di SP che soddisfa tutte le richieste.
 * Funzioni pure sopra vgcDamage.calc (adapter.js): VGCSpread.solve(ask, calc). Usato da spread-worker.js e da test-spread.cjs.
 *
 * ask = {me:{s, item, ab}, nat:'best' | natura, cur: natura attuale, use:{ph, sp} (usa mosse fisiche / speciali), rows:[riga]}
 * riga = {k:'atk'|'def'|'spe', foe:{s, item, ab, nat, sp:[6]}, mv, bm, bf (boost miei e suoi), wx, tr (meteo e campo, '' = nessuno),
 *         one (bersaglio singolo), hp (PS % di chi subisce), acc (rischio accettato: 0, 1 o 2 sedicesimi), end ('sand'|'brn'|'psn': danno a fine turno),
 *         hh, ref, ls, fg, crit, burn (Helping Hand, Reflect, Light Screen, Friend Guard, brutto colpo, attaccante scottato),
 *         um, uf (strumento mio / suo gia' consumato), tm, tf (Tailwind), pm, pf (paralisi)}
 *   bm e bf valgono per la statistica che la mossa usa davvero (vedi stats). «spe»: bm e bf sono boost di Velocita'.
 * risposta = {ok:true, nat, sp:[6], tot, rows:[dettaglio], alts:[altre nature], save:[risparmi accettando un rischio]}
 *         + min (SP prima dei ritocchi) e tune, se ask.tune c'e'
 *         o {ok:false, tot (se supera 66), nat, sp, bad:[{i, risk, d}] righe impossibili da sole, drop:[{i, tot}] righe che, tolte, sbloccano}
 *
 * Ritocchi (regole dell'utente, 28/12/2026): ask.tune = rules(...) + set:{chiave: 0 tolto | 1 voluto}. Dopo la ricerca, con gli SP liberi:
 *   - statistica che il team puo' mandare a +1: valore finale pari, perche' x1,5 si arrotonda per difetto;
 *   - PS al valore giusto per gli effetti a frazione di PS del set: da soli se costano al massimo HP_AUTO SP, altrimenti si propongono.
 *   - speed tier (ask.tiers = tiers(...)): fino a TIER_N gradini di Velocita' che superano i Pokemon piu' usati al minor costo; solo proposti.
 *     tune.tw = nel team c'e' Tailwind: stessi gradini anche con la mia Velocita' doppia (tw:true), contro avversari senza Tailwind.
 *     set.tier = Velocita' scelta dal giocatore (set.tw: scelta fra quelle sotto Tailwind). In r.tune: {k:'tier', st, to, cost, over:[tier superati, dal piu' usato]}
 *   - tune.tr = nel team c'e' Trick Room: li' agisce prima il piu' lento. Con 0 SP si scende solo cambiando natura, quindi (vedi trick):
 *     {k:'trick', tr:true, st:'ok', to, over:[chi resta lento quanto me o di piu']} e, se conviene, {k:'trick', tr:true, st:'offer', nat, to, cost (anche negativo), over:[chi supero in piu']}
 *   Non rompono mai una richiesta e non superano 66 SP. r.tune = [{k, j | n,r, by, st:'ok' gia' a posto|'add'|'offer'|'off'|'no', to, cost}]
 *
 * I boost li scrive il giocatore: quelli che il motore aggiunge da solo (Seed, Download...) si tolgono, vedi run(). */
(function (root) {
  var K = ['hp', 'atk', 'def', 'spa', 'spd', 'spe'], MAX = 32, TOT = 66, ROLL = 1 / 16, EPS = 1e-9;
  var NAT = { Serious: [-1, -1], Lonely: [1, 2], Brave: [1, 5], Adamant: [1, 3], Naughty: [1, 4], Bold: [2, 1], Relaxed: [2, 5], Impish: [2, 3],
    Lax: [2, 4], Timid: [5, 1], Hasty: [5, 2], Jolly: [5, 3], Naive: [5, 4], Modest: [3, 1], Mild: [3, 2], Quiet: [3, 5], Rash: [3, 4],
    Calm: [4, 1], Gentle: [4, 2], Sassy: [4, 5], Careful: [4, 3] };
  var NEUTRAL = ['Hardy', 'Docile', 'Bashful', 'Quirky'];
  var HIT_DEF = ['psyshock', 'psystrike', 'secretsword'], MOLD = ['Mold Breaker', 'Teravolt', 'Turboblaze'];
  var DRY = ['Rock', 'Ground', 'Steel'], DRY_AB = ['Sand Veil', 'Sand Rush', 'Sand Force', 'Overcoat', 'Magic Guard'];

  /* --- ritocchi: chi da' un +1 (indici di K) e quali effetti contano i PS. Presi dalla mod champions di Showdown: test-spread.cjs li confronta.
     Fuori: +2 e oltre (nessun arrotondamento), probabilita' sotto il 50%, effetti che dipendono dall'avversario (Mirror Herb, Opportunist) */
  var UP_MV = { aquastep: [5], aurawheel: [5], bulkup: [1, 2], calmmind: [3, 4], charge: [4], chargebeam: [3], clangoroussoul: [1, 2, 3, 4, 5], coil: [1, 2],
    cosmicpower: [2, 4], curse: [1, 2], dragondance: [1, 5], electroshot: [3], fierydance: [3], flamecharge: [5], growth: [1, 3], howl: [1], meteorbeam: [3],
    noretreat: [1, 2, 3, 4, 5], psyshieldbash: [2], quiverdance: [3, 4, 5], rapidspin: [5], scaleshot: [5], shiftgear: [1], stockpile: [2, 4], tidyup: [1, 5],
    torchsong: [3], trailblaze: [5] };
  var UP_ALLY = { aromaticmist: [4], coaching: [1, 2], howl: [1] };
  var UP_AB = { 'Lightning Rod': [3], Rattled: [5], Justified: [1], Steadfast: [5], Moxie: [1], Download: [1, 3], 'Sap Sipper': [1], 'Speed Boost': [5], 'Motor Drive': [5],
    'Battle Bond': [1, 3, 5], Stamina: [2], Berserk: [3], 'Thermal Exchange': [1], 'Storm Drain': [3], 'Special Order': [3], 'Guard Dog': [1] };
  var UP_IT = { 'Adrenaline Orb': [5], 'Electric Seed': [2], 'Grassy Seed': [2], 'Misty Seed': [4], 'Psychic Seed': [4] };
  /* [n, r]: PS/n. r 0 = cura o soglia, conviene un multiplo di n; r -1 = danno o costo, conviene un multiplo meno 1.
     Frazioni da https://foohyfooh.github.io/pokemon/HP-Activation-Calculator, controllate su Showdown */
  var HP_IT = { Leftovers: [16, 0], 'Sitrus Berry': [4, 0], 'Life Orb': [10, -1] };
  var HP_AB = { Regenerator: [3, 0], 'Poison Heal': [8, 0], 'Rain Dish': [16, 0], 'Ice Body': [16, 0], 'Dry Skin': [8, 0], 'Water Absorb': [4, 0], 'Volt Absorb': [4, 0],
    'Earth Eater': [4, 0], 'Cheek Pouch': [3, 0], 'Emergency Exit': [2, 0], Berserk: [2, 0], 'Solar Power': [8, -1] };
  var HP_AUTO = 4;

  /* regole che valgono per un Pokemon: me = {item, ab, mv, types, use}, mates = [{name, ab, mv}], rows = le sue richieste */
  function rules(me, mates, rows) {
    var up = {}, hp = [], use = me.use || {}, mv = me.mv || [];
    function add(L, t, id, mate) {
      (L || []).forEach(function (j) { if ((j === 1 && !use.ph) || (j === 3 && !use.sp)) return; (up[j] = up[j] || []).push({ t: t, id: id, mate: mate || '' }); });
    }
    add(UP_IT[me.item], 'item', me.item); add(UP_AB[me.ab], 'ab', me.ab);
    mv.forEach(function (m) { add(UP_MV[m], 'mv', m); });
    mates.forEach(function (x) { (x.mv || []).forEach(function (m) { add(UP_ALLY[m], 'mv', m, x.name); }); });
    rows.forEach(function (r) {
      if (!(r.bm > 0 && r.bm % 2)) return;
      var q = r.k === 'spe' ? { off: 'spe' } : stats(r.mv, r.cat), j = r.k === 'atk' && q.foul ? -1 : K.indexOf(r.k === 'def' ? q.def : q.off);
      if (j > 0 && !(up[j] || []).some(function (b) { return b.t === 'row'; })) add([j], 'row', '');
    });
    function put(f, t, id, mate) { if (f) hp.push({ k: 'hp:' + id, n: f[0], r: f[1], by: { t: t, id: id, mate: mate || '' } }); }
    put(HP_IT[me.item], 'item', me.item);
    if (me.ab !== 'Cheek Pouch' || / Berry$/.test(me.item || '')) put(HP_AB[me.ab], 'ab', me.ab);
    if (mv.indexOf('substitute') > -1 && me.item !== 'Sitrus Berry') put([4, -1], 'mv', 'substitute');
    var safe = me.ab === 'Magic Guard', dry = safe || DRY_AB.indexOf(me.ab) > -1 || me.item === 'Safety Goggles' || (me.types || []).some(function (t) { return DRY.indexOf(t) > -1; });
    var sand = mates.concat([{ name: '', ab: me.ab, mv: mv }]).filter(function (x) { return x.ab === 'Sand Stream' || (x.mv || []).indexOf('sandstorm') > -1; })[0];
    function end(e) { return rows.some(function (r) { return r.k === 'def' && r.end === e; }); }
    if (!dry && (sand || end('sand'))) put([16, -1], 'end', 'sand', sand ? sand.name : '');
    if (!safe && end('brn')) put([16, -1], 'end', 'brn');
    if (!safe && me.ab !== 'Poison Heal' && end('psn')) put([8, -1], 'end', 'psn');
    if (safe) hp = hp.filter(function (x) { return x.by.id !== 'Life Orb'; });
    return { up: Object.keys(up).map(function (j) { return { k: 'up' + j, j: +j, by: up[j] }; }), hp: hp };
  }

  /* --- speed tier dai team del meta. teams = meta.json teams, usage = {forma base: % dei team}, h = {base(id) forma base, spe(id) Velocita' base di quella forma, Mega compresa}
     Regola dell'utente (28/12/2026): di ogni set conta la Velocita' massima con la sua natura, cioe' 32 SP, anche se ne ha pubblicati meno: chi la supera e' al sicuro da tutti.
     In Trick Room vale l'inverso, lo = la minima con quella natura (0 SP), e contano solo nature neutre o che abbassano la Velocita'. Ogni set pesa quanto il suo Pokemon e' usato.
     Risposta: [{id, v, lo, w (% dei team), nat, d (1 alza la Velocita', -1 l'abbassa, 0 neutra), it}]; it = strumento gia' contato in v e lo: Choice Scarf, o quello che, consumato, attiva Unburden (Seed, White Herb).
     Chi ha Unburden ha due tier: prima e dopo averlo consumato. Nature con lo stesso effetto sulla Velocita' stanno insieme, col nome della piu' usata */
  var BURN_IT = / Seed$|^White Herb$/;
  function tiers(teams, usage, h) {
    var tot = {}, out = {}, all = [];
    teams.forEach(function (t) { (t.sets || []).forEach(function (s) {
      var b = h.base(s.id), n = NAT[s.nat] || NAT.Serious; if (!usage[b] || !(h.spe(s.id) > 0)) return;
      all.push({ id: s.id, b: b, d: n[0] === 5 ? 110 : n[1] === 5 ? 90 : 100, nat: s.nat, it: s.item === 'Choice Scarf' ? s.item : '', ub: s.ab === 'Unburden' && BURN_IT.test(s.item || '') ? s.item : '' });
      tot[b] = (tot[b] || 0) + 1;
    }); });
    all.forEach(function (x) {
      function at(p) { var v = Math.floor((h.spe(x.id) + 20 + p) * x.d / 100); return x.it ? Math.floor(v * 1.5) : v; }
      var w = usage[x.b] / tot[x.b];
      [[1, x.it]].concat(x.ub ? [[2, x.ub]] : []).forEach(function (q) {
        var k = x.id + ':' + x.d + ':' + q[1], o = out[k] = out[k] || { id: x.id, v: at(MAX) * q[0], lo: at(0) * q[0], w: 0, nats: {}, d: x.d > 100 ? 1 : x.d < 100 ? -1 : 0, it: q[1] };
        o.w += w; if (x.nat) o.nats[x.nat] = (o.nats[x.nat] || 0) + w;
      });
    });
    return Object.keys(out).map(function (k) { var o = out[k]; return { id: o.id, v: o.v, lo: o.lo, w: o.w, d: o.d, it: o.it, nat: Object.keys(o.nats).sort(function (a, b) { return o.nats[b] - o.nats[a]; })[0] || '' }; })
      .sort(function (a, b) { return a.v - b.v || b.w - a.w; });
  }
  var TIER_N = 3, TIER_MIN = 3, TIER_SP = 16; /* gradini proposti; peso minimo di un gradino, in % dei team; SP al massimo in piu' */

  /* statistiche usate dalla mossa: off = quella dell'attacco (foul: e' del bersaglio), def = quella della difesa */
  function stats(mv, cat) {
    return { off: mv === 'bodypress' ? 'def' : mv === 'foulplay' || cat === 'Ph' ? 'atk' : 'spa', foul: mv === 'foulplay',
      def: cat === 'Ph' || HIT_DEF.indexOf(mv) > -1 ? 'def' : 'spd' };
  }
  function spObj(v) { var o = {}; K.forEach(function (k, i) { o[k] = v[i]; }); return o; }
  function sum(v) { return v.reduce(function (a, b) { return a + b; }, 0); }

  /* danno totale -> probabilita': 16 roll a colpo, indipendenti fra i colpi */
  function dist(rolls, hits) {
    var list = Array.isArray(rolls) ? rolls : [rolls], per = Array.isArray(list[0]), out = { 0: 1 };
    for (var h = 0; h < Math.max(1, hits || 1); h++) {
      var r = per ? list[Math.min(h, list.length - 1)] : list, nx = {};
      Object.keys(out).forEach(function (d) { r.forEach(function (x) { var t = +d + x; nx[t] = (nx[t] || 0) + out[d] / r.length; }); });
      out = nx;
    }
    return out;
  }

  /* un calcolo con i boost scritti dal giocatore e nessun altro: se il motore ne ha aggiunti, si rifa' togliendoli prima */
  function run(calc, req) {
    var out = calc(req), again = false;
    [['attacker', out.attacker], ['defender', out.defender]].forEach(function (x) {
      var want = req[x[0]].boosts || {}, fix = Object.assign({}, want);
      Object.keys(x[1].boosts).forEach(function (k) { var d = x[1].boosts[k] - (want[k] || 0); if (d) { fix[k] = (want[k] || 0) - d; again = true; } });
      x.push(fix);
      if (again) req = Object.assign({}, req, (function () { var o = {}; o[x[0]] = Object.assign({}, req[x[0]], { boosts: fix }); return o; })());
    });
    return again ? calc(req) : out;
  }

  function solver(ask, calc) {
    var memo = {}, base = null, cats = {}, rel = [];
    function mon(m, used, extra) { return Object.assign({ species: m.s, item: used ? '' : m.item || '', ability: m.ab || '', nature: m.nat, sp: spObj(m.sp) }, extra); }
    function meOf(v, nat) { return { s: ask.me.s, item: ask.me.item, ab: ask.me.ab, nat: nat, sp: v }; }
    function field(r, a, d) { return { weather: r.wx || 'none', terrain: r.tr || 'none', attackerSide: a, defenderSide: d }; }

    function speed(r, v, nat) {
      /* senza strumento fin dall'inizio Unburden non e' attivo: uno strumento neutro lo dice al motore */
      function hold(m, used) { return used || m.item ? m : Object.assign({}, m, { item: 'Leftovers' }); }
      var o = run(calc, { noKo: true, moves: ['Protect'], field: field(r, { tailwind: !!r.tm }, { tailwind: !!r.tf }),
        attacker: mon(hold(meOf(v, nat), r.um), r.um, { boosts: { spe: r.bm || 0 }, status: r.pm ? 'par' : '' }),
        defender: mon(hold(r.foe, r.uf), r.uf, { boosts: { spe: r.bf || 0 }, status: r.pf ? 'par' : '' }) });
      return { risk: o.attacker.stats.spe > o.defender.stats.spe ? 0 : 1, me: o.attacker.stats.spe, foe: o.defender.stats.spe };
    }
    function hit(r, i, v, nat) {
      var atk = r.k === 'atk', st = stats(r.mv, cats[i] || 'Ph'), ab = {}, db = {}, a = atk ? r.bm : r.bf, d = atk ? r.bf : r.bm;
      (st.foul ? db : ab)[st.off] = a || 0; db[st.def] = d || 0;
      var A = mon(atk ? meOf(v, nat) : r.foe, atk ? r.um : r.uf, { boosts: ab, status: r.burn ? 'brn' : '' });
      var T = mon(atk ? r.foe : meOf(v, nat), atk ? r.uf : r.um, { boosts: db, hpPercent: r.hp || 100 });
      var o = run(calc, { noKo: true, attacker: A, defender: T, moves: [{ name: r.mv, crit: !!r.crit }],
        field: field(r, { helpingHand: !!r.hh }, { reflect: !!r.ref, lightScreen: !!r.ls, friendGuard: !!r.fg, singleTarget: !!r.one }) });
      var x = o.results[0], cat = x.category === 'Physical' ? 'Ph' : x.category === 'Special' ? 'Sp' : 'St';
      if (cats[i] !== cat) { cats[i] = cat; if (cat !== 'Ph') return hit(r, i, v, nat); }
      var cur = o.defender.curHP, max = o.defender.maxHP, full = cur === max;
      /* Focus Sash e Sturdy: da PS pieni un colpo singolo lascia 1 PS */
      var hold = full && x.hits < 2 && (T.item === 'Focus Sash' ? 'Focus Sash' : o.defender.ability === 'Sturdy' && MOLD.indexOf(o.attacker.ability) < 0 ? 'Sturdy' : '');
      var end = atk || !r.end ? 0 : Math.max(1, Math.floor(max / (r.end === 'psn' ? 8 : 16)));
      if (end && o.defender.ability === 'Magic Guard') end = 0;
      if (end && r.end === 'sand' && (DRY_AB.indexOf(o.defender.ability) > -1 || o.defender.item === 'Safety Goggles' || (ask.me.types || []).some(function (t) { return DRY.indexOf(t) > -1; }))) end = 0;
      var P = dist(x.rolls, x.hits), ko = 0, sash = false;
      Object.keys(P).forEach(function (k) { var dmg = +k; if (hold && dmg >= cur) { dmg = cur - 1; sash = true; } if (dmg + end >= cur) ko += P[k]; });
      return { risk: atk ? 1 - ko : ko, min: x.min, max: x.max, cur: cur, hp: max, end: end, type: x.type, hits: x.hits, hold: sash ? hold : '' };
    }
    function raw(v, nat) {
      var n = NAT[nat] || NAT.Serious;
      return v.map(function (p, j) { var x = base[j] + p; return n[0] === j ? Math.floor(x * 110 / 100) : n[1] === j ? Math.floor(x * 90 / 100) : x; });
    }
    /* lo stesso calcolo dipende solo dai valori finali delle statistiche che contano per la riga */
    function look(i, v, nat) {
      var w = raw(v, nat), key = i + ':' + rel[i].map(function (j) { return w[j]; }).join();
      return memo[key] || (memo[key] = one(i, v, nat));
    }
    function one(i, v, nat) { var r = ask.rows[i]; return r.k === 'spe' ? speed(r, v, nat) : hit(r, i, v, nat); }

    (function start() {
      var z = run(calc, { noKo: true, attacker: mon(meOf([0, 0, 0, 0, 0, 0], 'Serious')), defender: mon(meOf([0, 0, 0, 0, 0, 0], 'Serious')), moves: ['Protect'] });
      base = K.map(function (k) { return z.attacker.rawStats[k]; });
      ask.rows.forEach(function (r, i) {
        if (r.k === 'spe') { rel[i] = [5]; return; }
        rel[i] = K.map(function (k, j) { return j; }).filter(function (j) {
          return [0, 16].some(function (b) {
            var lo = [b, b, b, b, b, b], hi = lo.slice(); lo[j] = 0; hi[j] = MAX;
            return JSON.stringify(one(i, lo, 'Serious')) !== JSON.stringify(one(i, hi, 'Serious'));
          });
        });
      });
    })();

    function ok(i, v, nat, acc) { return look(i, v, nat).risk <= acc[i] * ROLL + EPS; }
    /* alza una statistica (non gli HP) quanto basta alla riga i; false = non basta nemmeno al massimo */
    function raise(i, v, nat, acc) {
      var best = null, down = null, now = look(i, v, nat).risk;
      rel[i].forEach(function (j) {
        if (!j || v[j] >= MAX) return;
        var w = v.slice(); w[j] = MAX;
        if (!ok(i, w, nat, acc)) { var q = look(i, w, nat).risk; if (q < now - EPS && (!down || q < down.q)) down = { j: j, q: q }; return; }
        var lo = v[j], hi = MAX;
        while (hi - lo > 1) { var m = (lo + hi) >> 1; w[j] = m; if (ok(i, w, nat, acc)) hi = m; else lo = m; }
        if (!best || hi - v[j] < best.c) best = { j: j, x: hi, c: hi - v[j] };
      });
      if (best) v[best.j] = best.x; else if (down) v[down.j] = MAX; else return false;
      return true;
    }
    function forNature(idx, nat, acc) {
      var best = null, hpToo = idx.some(function (i) { return rel[i].indexOf(0) > -1; });
      for (var h = 0; h <= (hpToo ? MAX : 0); h++) {
        if (best && h > best.tot) break;
        var v = [h, 0, 0, 0, 0, 0], fine = true, moved = true;
        for (var t = 0; moved && fine && t < 20; t++) {
          moved = false;
          for (var n = 0; n < idx.length && fine; n++) if (!ok(idx[n], v, nat, acc)) { moved = true; fine = raise(idx[n], v, nat, acc); }
        }
        if (!fine || moved) continue;
        var s = sum(v); if (!best || s <= best.tot) best = { nat: nat, sp: v, tot: s };
      }
      return best;
    }
    /* natura da preferire a parita' di SP: non abbassa cio' che il Pokemon usa, poi quella che ha gia' */
    function cost(nat) {
      var n = NAT[nat] || NAT.Serious, u = ask.use || {};
      return n[1] < 0 ? 0.5 : n[1] === 1 ? (u.ph ? 2 : 0) : n[1] === 3 ? (u.sp ? 2 : 0) : 1;
    }
    function like(nat) { var n = NAT[nat] || NAT.Serious, u = ask.use || {}; return nat === ask.cur ? 0 : n[0] === 5 ? 1 : (n[0] === 1 && u.ph) || (n[0] === 3 && u.sp) ? 2 : 3; }
    function byBest(a, b) { return a.tot - b.tot || cost(a.nat) - cost(b.nat) || like(a.nat) - like(b.nat); }
    function names() {
      if (ask.nat && ask.nat !== 'best') return [ask.nat];
      return Object.keys(NAT).map(function (n) { return n === 'Serious' && NEUTRAL.indexOf(ask.cur) > -1 ? ask.cur : n; });
    }
    function all(idx, acc, nats) { return (nats || names()).map(function (n) { return forNature(idx, n, acc); }).filter(Boolean).sort(byBest); }
    return { all: all, look: look, names: names, cost: cost, raw: raw };
  }

  function solve(ask, calc) {
    var S = solver(ask, calc), idx = ask.rows.map(function (r, i) { return i; }), acc = ask.rows.map(function (r) { return r.acc || 0; });
    var L = S.all(idx, acc), b = L[0];
    function fits(v, nat) { return sum(v) <= TOT && idx.every(function (i) { return S.look(i, v, nat).risk <= acc[i] * ROLL + EPS; }); }
    /* ritocchi con gli SP liberi: prima le statistiche pari, poi gli HP (quelli chiesti dal giocatore davanti agli altri) */
    function tune(x, slow) {
      var t = ask.tune, set = t && t.set || {}, v = x.sp.slice(), L = [];
      if (!t || x.tot > TOT) return { nat: x.nat, sp: v, tot: x.tot, min: x.tot, L: L };
      function spd(p) { var w = v.slice(); w[5] = p; return S.raw(w, x.nat)[5]; }
      /* la mia Velocita' in campo; tw = sotto Tailwind. Come in Showdown i moltiplicatori si uniscono prima di arrotondare */
      function mine(n, tw) { return Math.floor(n * (ask.me.item === 'Choice Scarf' ? 1.5 : 1) * (tw ? 2 : 1)); }
      /* tier superati passando da una Velocita' all'altra (a pari Velocita' non si supera), una voce per Pokemon con natura e strumento */
      function over(a, b, tw) {
        var m = {}, st = [[mine(a, tw), mine(b, tw), false]], ub = tw ? 4 : 2;
        /* col mio Unburden attivo la Velocita' raddoppia: conta anche chi supero li' */
        if (ask.me.ab === 'Unburden' && BURN_IT.test(ask.me.item || '')) st.push([a * ub, b * ub, true]);
        st.forEach(function (z) { (ask.tiers || []).forEach(function (q) {
          if (q.v < z[0] || q.v >= z[1]) return;
          /* gli strumenti di Unburden stanno in una voce sola (un); nel confronto fra due Unburden e' lo stesso sorpasso di prima: si annota (v2) senza contarlo due volte */
          var un = BURN_IT.test(q.it), k = q.id + q.nat + (un ? 'un' : q.it), twin = un && z[2] && m[q.id + q.nat + false];
          var o = twin || (m[k + z[2]] = m[k + z[2]] || { id: q.id, nat: q.nat, d: q.d, it: un ? '' : q.it, un: {}, ub: z[2], v: 0, w: 0 });
          if (un) o.un[q.it] = (o.un[q.it] || 0) + q.w;
          if (twin) { o.v2 = Math.max(o.v2 || 0, q.v); return; }
          o.w += q.w; o.v = Math.max(o.v, q.v);
        }); });
        Object.keys(m).forEach(function (k) { var u = m[k].un; m[k].un = Object.keys(u).sort(function (x, y) { return u[y] - u[x]; }); });
        return Object.keys(m).map(function (k) { return m[k]; }).sort(function (p, q) { return q.w - p.w; });
      }
      var from = spd(v[5]), want = null;
      if (set.tier > from && !slow) {
        want = { k: 'tier', st: 'no', to: set.tier, cost: 0, over: [] };
        for (var g = v[5]; g <= MAX; g++) if (spd(g) >= set.tier) { var wg = v.slice(); wg[5] = g; if (fits(wg, x.nat)) { want.st = 'add'; want.cost = g - v[5]; v = wg; } break; }
      }
      t.up.forEach(function (q) {
        var o = { k: q.k, j: q.j, by: q.by, st: 'no', to: S.raw(v, x.nat)[q.j], cost: 0 }; L.push(o);
        for (var p = v[q.j]; p <= MAX; p++) {
          var w = v.slice(), n; w[q.j] = p; n = S.raw(w, x.nat)[q.j];
          if (n % 2 || !fits(w, x.nat)) continue;
          o.cost = p - v[q.j]; o.st = !o.cost ? 'ok' : set[q.k] === 0 ? 'off' : 'add';
          if (o.st === 'add') v = w;
          if (o.st !== 'off') o.to = n;
          return;
        }
      });
      function good(h, q) { return h % q.n === (q.r + q.n) % q.n; }
      var zero = S.raw([0, 0, 0, 0, 0, 0], x.nat)[0], took = [], H = [];
      function reach(list) {
        for (var p = v[0]; p <= MAX; p++) { var w = v.slice(); w[0] = p; if (list.every(function (q) { return good(zero + p, q); }) && fits(w, x.nat)) return w; }
        return null;
      }
      t.hp.slice().sort(function (a, b) { return (set[b.k] === 1) - (set[a.k] === 1); }).forEach(function (q) {
        var o = { k: q.k, n: q.n, r: q.r, by: q.by, st: 'no', to: zero + v[0], cost: 0 }, w = reach(took.concat([q])), one; H.push(o);
        if (w) o.cost = w[0] - v[0];
        if (w && (!o.cost || (set[q.k] !== 0 && (set[q.k] === 1 || o.cost <= HP_AUTO)))) { o.st = o.cost ? 'add' : 'ok'; v = w; took.push(q); return; }
        one = w || reach([q]);
        if (one) { o.st = set[q.k] === 0 ? 'off' : 'offer'; o.to = zero + one[0]; o.cost = one[0] - v[0]; }
      });
      /* un effetto accettato dopo puo' aver alzato ancora gli HP */
      H.forEach(function (o) { if (o.st === 'ok' || o.st === 'add') o.to = zero + v[0]; });
      t.hp.forEach(function (q) { L.push(H.filter(function (o) { return o.k === q.k; })[0]); });
      var wtw = !!(t.tw && set.tw);
      if (want) { if (want.st === 'add') { want.to = spd(v[5]); want.over = over(from, want.to, wtw); } if (wtw) want.tw = true; L.push(want); }
      /* gradini: ogni volta quello che supera piu' uso per SP speso. Con la Velocita' da tenere pari si guardano solo i valori pari */
      if (ask.tiers && t.tier !== false && (NAT[x.nat] || NAT.Serious)[1] !== 5) (t.tw ? [false, true] : [false]).forEach(function (tw) {
        var even = t.up.some(function (q) { return q.j === 5 && set[q.k] !== 0; }), at = v[5];
        for (var k = 0; k < TIER_N; k++) {
          var top = null;
          for (var p = at + 1; p <= Math.min(MAX, v[5] + TIER_SP); p++) {
            var w = v.slice(); w[5] = p; if ((even && spd(p) % 2) || !fits(w, x.nat)) continue;
            var ov = over(spd(at), spd(p), tw), gain = ov.reduce(function (s, q) { return s + q.w; }, 0), rate = gain / (p - at);
            if (gain >= TIER_MIN && (!top || rate > top.rate + EPS)) top = { rate: rate, p: p, over: ov };
          }
          if (!top) break;
          var of = { k: 'tier', st: 'offer', to: spd(top.p), cost: top.p - v[5], over: top.over, more: k > 0 }; if (tw) of.tw = true;
          L.push(of); at = top.p;
        }
      });
      return { nat: x.nat, sp: v, tot: sum(v), min: x.tot, L: L };
    }
    /* Trick Room: chi resta piu' lento di me, e quanto si guadagna con una natura che abbassa la Velocita'. z = spread gia' ritoccata */
    function trick(z) {
      if (!ask.tune || !ask.tune.tr || !ask.tiers) return [];
      function mine(v, nat) { var n = S.raw(v, nat)[5]; return ask.me.item === 'Choice Scarf' ? Math.floor(n * 1.5) : n; }
      /* tier con from <= Velocita' minima < hi. Unburden attivo non conta: in Trick Room e' uno svantaggio */
      function list(from, hi) {
        return ask.tiers.filter(function (q) { return q.d < 1 && q.lo >= from && q.lo < hi && !BURN_IT.test(q.it); })
          .map(function (q) { return { id: q.id, nat: q.nat, d: q.d, it: q.it, un: [], ub: false, v: q.lo, w: q.w }; }).sort(function (p, q) { return q.w - p.w; });
      }
      var now = mine(z.sp, z.nat), out = [{ k: 'trick', tr: true, st: 'ok', to: S.raw(z.sp, z.nat)[5], cost: 0, over: list(0, now + 1) }];
      if ((NAT[z.nat] || NAT.Serious)[1] === 5) return out;
      var n = S.all(idx, acc, Object.keys(NAT).filter(function (q) { return NAT[q][1] === 5; }))[0]; if (!n || n.tot > TOT) return out;
      n = tune(n, true);
      var low = mine(n.sp, n.nat), ov = list(low + 1, now + 1);
      if (low < now && ov.reduce(function (s, q) { return s + q.w; }, 0) >= TIER_MIN) out.push({ k: 'trick', tr: true, st: 'offer', nat: n.nat, to: S.raw(n.sp, n.nat)[5], cost: n.tot - z.tot, over: ov });
      return out;
    }
    function info(x) { return idx.map(function (i) { return S.look(i, x.sp, x.nat); }); }
    if (!b || b.tot > TOT) {
      var bad = [], drop = [];
      idx.forEach(function (i) {
        if (!S.all([i], acc)[0]) {
          var top = null; S.names().forEach(function (n) { var d = S.look(i, [32, 32, 32, 32, 32, 32], n); if (!top || d.risk < top.risk || (d.risk === top.risk && (ask.rows[i].k === 'spe' ? d.me > top.me : ask.rows[i].k === 'atk' ? d.max > top.max : d.max / d.hp < top.max / top.hp))) top = d; });
          bad.push({ i: i, d: top });
        }
      });
      if (!bad.length && idx.length > 1) idx.forEach(function (i) { var x = S.all(idx.filter(function (j) { return j !== i; }), acc)[0]; if (x && x.tot <= TOT) drop.push({ i: i, tot: x.tot }); });
      return { ok: false, nat: b ? b.nat : null, sp: b ? b.sp : null, tot: b ? b.tot : null, bad: bad, drop: drop };
    }
    var z = tune(b), out = { ok: true, nat: b.nat, sp: z.sp, tot: z.tot, min: b.tot, tune: z.L.concat(trick(z)), rows: info(z), alts: [], save: [] }, plus = {};
    plus[(NAT[b.nat] || NAT.Serious)[0]] = 1;
    L.forEach(function (x) { var p = (NAT[x.nat] || NAT.Serious)[0]; if (plus[p] || x.tot > TOT || S.cost(x.nat) >= 2 || out.alts.length >= 2) return; plus[p] = 1; x = tune(x); out.alts.push({ nat: x.nat, sp: x.sp, tot: x.tot }); });
    /* quanto si risparmia accettando 1 o 2 roll sfavorevoli su una riga, con la stessa natura */
    idx.forEach(function (i) {
      if (ask.rows[i].k === 'spe') return;
      var last = b.tot;
      for (var n = acc[i] + 1; n <= 2; n++) {
        var q = acc.slice(); q[i] = n;
        var x = S.all(idx, q, [b.nat])[0];
        if (x && x.tot < last) { last = x.tot; out.save.push({ i: i, nat: x.nat, sp: x.sp, tot: x.tot, less: b.tot - x.tot, risk: S.look(i, x.sp, x.nat).risk }); }
      }
    });
    return out;
  }
  root.VGCSpread = { solve: solve, rules: rules, tiers: tiers, tables: { mv: UP_MV, ally: UP_ALLY, ab: UP_AB, item: UP_IT, hpItem: HP_IT, hpAb: HP_AB }, stats: stats, dist: dist };
})(typeof self !== 'undefined' ? self : globalThis);
