/* VGC Team Planner - «Ritocca i set»: con gli stessi Pokemon, quale mossa, strumento o spread supera una soglia che oggi manca.
 * Funzioni pure sopra vgcDamage.calc: VGCTweaks.find(job, calc), un Pokemon per volta. Usato da spread-worker.js e da test-tweaks.cjs. Metodo: README.md.
 *
 * job = {me:{s, item, ab, nat, sp:[6], mv:[id], bs:[6], mega}, foes:[foe], meta:[foe] (i piu' usati: per dire cosa si perde e non rovinare il set), K (quanti team avversari),
 *        moves:{id:{cat, n}} (tutte quelle da provare e quelle che ha; n = quota 0-1 nei top team), items:[{name, n}] (gia' tolti quelli dei compagni),
 *        sets:[{item, mv:[id], n}] (set visti nei top team), mates:[compagni come foe: chi manda gia' KO un avversario fa valere meno lo stesso KO]}
 * foe = {o (team), s, item, ab, nat, sp, mv:[{id, cat}], intim (nel suo team c'e' Intimidate)}
 * risposta = {now:[stato], list:[{set:{item, nat, sp, mv}, gain, ch:[{k:'mv'|'item'|'sp', out, in, odd}], plus:[evento], minus:[evento], meta:[evento perso]}]}
 * evento = {k:'ko'|'koi' (KO anche dopo Intimidate)|'half' (almeno meta' PS)|'hold' (regge da PS pieni)|'spe', o, i (indice in foes o meta), s, mv, a:[min, max, PS] o [mia, sua Velocita'], b: lo stesso prima}
 *
 * I pesi W servono solo a scegliere cosa provare in partita: non sono tarati e non si mostrano. I piu' usati pesano poco (W.meta): bastano a non
 * rovinare il set contro tutti gli altri per un avversario solo. */
(function (root) {
  var W = { ko: 1, koi: 0.5, half: 0.35, hold: 0.6, spe: 0.3, race: 0.5, mate: 0.5, mv: 0.3, status: 1.2, status0: 0.5, item: 1, oddMv: 0.25, oddItem: 0.5, step: 0.15, sp: 0.004, nat: 0.05, meta: 0.25 }, MIN = 0.25, KEEP = 4;
  var NAT = { Lonely: [1, 2], Brave: [1, 5], Adamant: [1, 3], Naughty: [1, 4], Bold: [2, 1], Relaxed: [2, 5], Impish: [2, 3], Lax: [2, 4], Timid: [5, 1], Hasty: [5, 2], Jolly: [5, 3], Naive: [5, 4],
    Modest: [3, 1], Mild: [3, 2], Quiet: [3, 5], Rash: [3, 4], Calm: [4, 1], Gentle: [4, 2], Sassy: [4, 5], Careful: [4, 3] };
  var WX = { Drought: 'sun', 'Orichalcum Pulse': 'sun', Drizzle: 'rain', 'Sand Stream': 'sand', 'Snow Warning': 'snow' }, TR = { 'Electric Surge': 'electric', 'Hadron Engine': 'electric', 'Grassy Surge': 'grassy', 'Misty Surge': 'misty', 'Psychic Surge': 'psychic' };
  var PROOF = ['Clear Body', 'White Smoke', 'Full Metal Body', 'Hyper Cutter', 'Inner Focus', 'Own Tempo', 'Oblivious', 'Scrappy', 'Guard Dog', 'Defiant', 'Competitive', 'Mirror Armor', 'Contrary'];
  var DEF_ITEM = /Berry$|^(Assault Vest|Eviolite|Air Balloon|Focus Sash|Utility Umbrella|Safety Goggles|Ring Target|Iron Ball|Metal Powder)$/, CHOICE = /^Choice /, MOLD = ['Mold Breaker', 'Teravolt', 'Turboblaze'];
  var LATE = ['hyperbeam', 'gigaimpact', 'blastburn', 'frenzyplant', 'hydrocannon', 'rockwrecker', 'roaroftime', 'prismaticlaser', 'eternabeam', 'meteorassault', 'explosion', 'selfdestruct', 'mistyexplosion', 'finalgambit', 'focuspunch', 'futuresight', 'doomdesire', 'dreameater', 'lastresort', 'fakeout'];
  var CHARGE = { solarbeam: 'sun', solarblade: 'sun', electroshot: 'rain', meteorbeam: 'no', skyattack: 'no', fly: 'no', dig: 'no', dive: 'no', bounce: 'no', phantomforce: 'no', shadowforce: 'no' };
  var STEPS = [1, 2, 3, 4, 6, 8, 11, 14, 18, 22, 27, 32];
  function sum(v) { return v.reduce(function (a, b) { return a + b; }, 0); }
  function obj(v) { return { hp: v[0], atk: v[1], def: v[2], spa: v[3], spd: v[4], spe: v[5] }; }

  function find(job, calc) {
    var me = job.me, F = job.foes, all = F.concat(job.meta || []), memo = {}, S = root.VGCSpread, cat = function (id) { return (job.moves[id] || {}).cat; };
    var slow = (NAT[me.nat] || [])[1] === 5 || me.mv.indexOf('trickroom') > -1, norm = 1 / Math.sqrt(job.K || 1), used = [];
    /* chi mette meteo o terreno sono i due in campo; gli altri si ignorano */
    function field(a, b) { var A = [a, b]; return { weather: A.map(function (x) { return WX[x]; }).filter(Boolean)[0] || 'none', terrain: A.map(function (x) { return TR[x]; }).filter(Boolean)[0] || 'none' }; }
    function raw(X, j) { var x = me.bs[j] + X.sp[j]; if (!j) return x + 75; x += 20; var n = NAT[X.nat] || []; return n[0] === j ? Math.floor(x * 110 / 100) : n[1] === j ? Math.floor(x * 90 / 100) : x; }
    function mine(X) { return { species: me.s, item: X.item, ability: me.ab, nature: X.nat, sp: obj(X.sp) }; }
    function his(f) { return { species: f.s, item: f.item, ability: f.ab || '', nature: f.nat, sp: obj(f.sp) }; }
    /* danno totale di una mossa: minimo, massimo e probabilita' di KO da PS pieni */
    function hits(o, x, item) {
      var hp = o.defender.maxHP, P = S.dist(x.rolls, x.hits), k = Object.keys(P).map(Number), lo = k.length ? Math.min.apply(null, k) : 0, hi = k.length ? Math.max.apply(null, k) : 0;
      var save = x.hits < 2 && (item === 'Focus Sash' || (o.defender.ability === 'Sturdy' && MOLD.indexOf(o.attacker.ability) < 0));
      return { lo: lo, hi: hi, hp: hp, save: save };
    }
    /* le mie mosse su un avversario; dn = Attacco a -1 */
    function out(X, i, L, dn) {
      var f = all[i], key = function (m) { var q = S.stats(m, cat(m)); return ['o', X.item, i, m, dn, q.foul ? 0 : raw(X, { atk: 1, def: 2, spa: 3 }[q.off])].join(); }, miss = L.filter(function (m) { return !memo[key(m)]; });
      if (miss.length) {
        var A = mine(X); if (dn) A.boosts = { atk: -1 };
        var o = calc({ noKo: true, attacker: A, defender: his(f), moves: miss, field: field(me.ab, f.ab) });
        miss.forEach(function (m, n) { memo[key(m)] = hits(o, o.results[n], f.item); });
      }
      return L.map(function (m) { return memo[key(m)]; });
    }
    /* le sue mosse su di me: il danno dipende da Def o SpD, i miei PS si guardano dopo */
    function into(X, i) {
      var f = all[i], it = DEF_ITEM.test(X.item) ? X.item : '', key = function (m) { return ['i', it, i, m.id, raw(X, S.stats(m.id, m.cat).def === 'def' ? 2 : 4)].join() + (m.id === 'foulplay' ? raw(X, 1) : ''); }, miss = f.mv.filter(function (m) { return m.cat !== 'St' && !memo[key(m)]; });
      if (miss.length) {
        var o = calc({ noKo: true, attacker: his(f), defender: mine(X), moves: miss.map(function (m) { return m.id; }), field: field(f.ab, me.ab) });
        miss.forEach(function (m, n) { memo[key(m)] = hits(o, o.results[n], X.item); });
      }
      return f.mv.filter(function (m) { return m.cat !== 'St'; }).map(function (m) { return { mv: m.id, h: memo[key(m)] }; });
    }
    function speed(X, i) {
      var k = 'v' + i, v = raw(X, 5); if (memo[k] == null) memo[k] = (function (f) { var o = calc({ noKo: true, attacker: his(f), defender: his(f), moves: ['Protect'], field: { weather: 'none', terrain: 'none' } }); return Math.floor(o.attacker.rawStats.spe * (f.item === 'Choice Scarf' ? 1.5 : 1)); })(all[i]);
      return [Math.floor(v * (X.item === 'Choice Scarf' ? 1.5 : 1)), memo[k]];
    }
    var ko = function (h) { return !h.save && h.lo >= h.hp; }, half = function (h) { return h.lo * 2 >= h.hp; };
    /* mosse che da sole non fanno una soglia: turno di ricarica o di carica (non col loro meteo), KO di chi le usa, Fake Out */
    var wx = [me.ab].concat((job.mates || []).map(function (m) { return m.ab; })).map(function (a) { return WX[a]; });
    function real(m) { return cat(m) && cat(m) !== 'St' && LATE.indexOf(m) < 0 && !(CHARGE[m] && wx.indexOf(CHARGE[m]) < 0); }
    function dmg(X) { return X.mv.filter(real); }
    function shaken(X, i) { return all[i].intim && PROOF.indexOf(me.ab) < 0 && X.item !== 'White Herb' && X.item !== 'Clear Amulet'; }

    /* cosa succede contro l'avversario i: soglie raggiunte, con la mossa e i numeri */
    function offence(X, i) {
      var L = dmg(X), r = { ko: 0, koi: 0, half: 0 }; if (!L.length) return r;
      var h = out(X, i, L, 0), ph = shaken(X, i), g = ph ? h.map(function (x, n) { return cat(L[n]) === 'Ph' && L[n] !== 'bodypress' && L[n] !== 'foulplay' ? out(X, i, [L[n]], 1)[0] : x; }) : h;
      var rank = function (a) { return a.map(function (x, n) { return n; }).sort(function (p, q) { return ko(a[q]) - ko(a[p]) || (a[q].lo - a[p].lo); })[0]; }, b = rank(h), c = rank(g), num = function (x) { return [x.lo, x.hi, x.hp]; };
      r.mv = L[b]; r.a = num(h[b]); r.ko = ko(h[b]) ? 1 : 0; r.half = r.ko || half(h[b]) ? 1 : 0;
      if (ph) { r.koi = ko(g[c]) ? 1 : 0; r.mi = L[c]; r.ai = num(g[c]); }
      return r;
    }
    function defence(X, i) {
      var hp = raw(X, 0), w = null; into(X, i).forEach(function (q) { var d = q.h.save ? Math.min(q.h.hi, hp - 1) : q.h.hi; if (!w || d > w.d) w = { d: d, mv: q.mv, a: [q.h.lo, q.h.hi, hp] }; });
      return w ? { hold: w.d < hp ? 1 : 0, mv: w.mv, a: w.a } : { hold: 1, mv: '', a: [0, 0, hp] };
    }
    function state(X, i) { return { out: offence(X, i), def: defence(X, i), spe: speed(X, i) }; }
    (job.mates || []).forEach(function (m) {
      var L = m.mv.filter(function (q) { return q.cat !== 'St'; }).map(function (q) { return q.id; }); if (!L.length) return;
      F.forEach(function (f, i) { var o = calc({ noKo: true, attacker: his(m), defender: his(f), moves: L, field: field(m.ab, f.ab) }); if (o.results.some(function (x) { return ko(hits(o, x, f.item)); })) used.push(i); });
    });
    var now = all.map(function (f, i) { return state(me, i); });

    /* dove la Velocita' decide: uno dei due va KO in un colpo, o tutti e due in due colpi */
    var race = now.map(function (s) { return s.out.ko || !s.def.hold || (s.out.half && s.def.a[1] * 2 >= s.def.a[2]); });

    /* valore di un set: tre parti che dipendono da statistiche diverse, cosi' la ricerca delle spread rifa' solo cio' che cambia */
    function part(k, X, keys, fn) { var id = k + X.item + '|' + (k === 'O' ? X.mv.join() : '') + '|' + keys.map(function (j) { return raw(X, j); }).join(); if (memo[id] == null) { var t = 0; all.forEach(function (f, i) { t += fn(i) * (i < F.length ? norm : W.meta); }); memo[id] = t; } return memo[id]; }
    function value(X) {
      var o = part('O', X, X.mv.indexOf('bodypress') > -1 ? [1, 2, 3] : [1, 3], function (i) { var r = offence(X, i); return (r.ko * W.ko + r.koi * W.koi + r.half * W.half) * (used.indexOf(i) > -1 ? W.mate : 1); });
      var d = part('D', X, [0, 1, 2, 4], function (i) { return defence(X, i).hold * W.hold; });
      var v = slow ? 0 : part('V', X, [5], function (i) { var s = speed(X, i); return s[0] > s[1] ? W.spe + (race[i] ? W.race : 0) : 0; });
      return o + d + v + (known[key(X)] ? Math.max(k0, keep(X)) : keep(X)) - W.step * (X.mv.filter(function (m) { return me.mv.indexOf(m) < 0; }).length + (X.item === me.item ? 0 : 1)) - W.sp * X.sp.reduce(function (t, p, j) { return t + Math.max(0, p - me.sp[j]); }, 0) - (X.nat === me.nat ? 0 : W.nat);
    }
    /* cio' che i calcoli non vedono (Protect, Fake Out, supporti, Sitrus): vale quanto lo giocano i top team */
    function keep(X) {
      var t = 0, it = job.items.filter(function (q) { return q.name === X.item; })[0], n = it ? it.n : 0;
      X.mv.forEach(function (m) { var q = job.moves[m] || { n: 0 }; t += q.cat === 'St' || m === 'fakeout' ? W.status0 + W.status * q.n : W.mv * q.n - (q.n || me.mv.indexOf(m) > -1 ? 0 : W.oddMv); });
      return t + W.item * n - (n || X.item === me.item ? 0 : W.oddItem);
    }
    /* chi e' il solo a portare Tailwind, Trick Room, Aurora Veil o redirect non li perde: il piano del team si regge li' */
    var hold = ['tailwind', 'trickroom', 'auroraveil', 'followme', 'ragepowder'].filter(function (m) { return me.mv.indexOf(m) > -1 && !(job.mates || []).some(function (q) { return q.mv.some(function (z) { return z.id === m; }); }); });
    function valid(X) {
      if (hold.some(function (m) { return X.mv.indexOf(m) < 0; }) || (CHOICE.test(X.item) && X.item !== me.item && X.mv.some(function (m) { return CHARGE[m]; }))) return false;
      var st = X.mv.some(function (m) { return cat(m) === 'St' && m !== 'trick' && m !== 'switcheroo'; });
      if (X.item !== me.item && ((CHOICE.test(X.item) && (st || X.mv.indexOf('fakeout') > -1)) || (X.item === 'Assault Vest' && st) || me.mega)) return false;
      if (CHOICE.test(X.item) || X.item === 'Assault Vest') { if (X.mv.some(function (m) { return cat(m) === 'St' && me.mv.indexOf(m) < 0 && m !== 'trick'; })) return false; }
      return new Set(X.mv).size === X.mv.length;
    }

    /* la spread migliore per queste mosse e questo strumento, partendo da quella di oggi: si spostano SP da una o due statistiche a un'altra finche' il valore sale */
    function climb(X) {
      var L = dmg(X), ph = L.some(function (m) { return S.stats(m, cat(m)).off === 'atk' && m !== 'foulplay'; }), sp = L.some(function (m) { return S.stats(m, cat(m)).off === 'spa'; }), names = [me.nat];
      Object.keys(NAT).forEach(function (n) { var q = NAT[n]; if (n === me.nat || (q[0] === 1 && !ph) || (q[0] === 3 && !sp) || (q[1] === 1 && ph) || (q[1] === 3 && sp) || (slow ? q[0] === 5 || q[1] !== 5 : q[1] === 5)) return; if (q[1] !== 1 && q[1] !== 3 && !slow && !(ph && sp)) return; names.push(n); });
      var best = null;
      names.forEach(function (n) {
        var A = { item: X.item, mv: X.mv, nat: n, sp: me.sp.slice() }, v = value(A);
        for (var t = 0; t < 12; t++) {
          var top = null, tv = v + 1e-6;
          for (var j = 0; j < 6; j++) {
            if ((j === 1 && !ph) || (j === 3 && !sp) || (j === 5 && slow)) continue;
            for (var z = 0; z < STEPS.length; z++) {
              var k = STEPS[z]; if (A.sp[j] + k > 32) break;
              var free = Math.min(k, 66 - sum(A.sp)), need = k - free;
              for (var a = 0; a < 6; a++) {
                if (a === j || (slow && a === 5) || (need && !A.sp[a])) continue;
                for (var b = 0; b < 6; b++) {
                  if (b === a || b === j || (slow && b === 5)) continue;
                  var x = Math.min(need, A.sp[a]), y = need - x; if (y > A.sp[b]) continue;
                  var w = A.sp.slice(); w[j] += k; w[a] -= x; w[b] -= y;
                  var c = { item: A.item, mv: A.mv, nat: n, sp: w }, cv = value(c); if (cv > tv) { tv = cv; top = c; }
                  if (!y) break;
                }
                if (!need) break;
              }
            }
          }
          if (!top) break; A = top; v = tv;
        }
        if (!best || v > best.v) best = { X: A, v: v };
      });
      return best;
    }

    /* un set intero che i top team giocano davvero non paga le mosse di supporto che lascia: chi lo gioca ne fa a meno */
    var known = {}, k0 = keep(me); job.sets.forEach(function (q) { if (q.n >= 0.03) known[key(q)] = 1; });
    var v0 = value(me), seen = {}, C = [], byV = function (a, b) { return b.v - a.v; };
    function key(X) { return X.item + '|' + X.mv.slice().sort(); }
    function add(L, X) { if (valid(X) && key(X) !== key(me)) L.push({ X: X, v: value(X) }); }
    /* una mossa al posto di un'altra: la nuova prende il posto di quella che costa meno */
    function swaps(X) {
      var L = [];
      Object.keys(job.moves).forEach(function (m) {
        if (X.mv.indexOf(m) > -1 || cat(m) === 'St') return; var one = [];
        X.mv.forEach(function (o, n) { var mv = X.mv.slice(); mv[n] = m; add(one, { item: X.item, nat: X.nat, sp: X.sp, mv: mv }); });
        if (X.mv.length < 4) add(one, { item: X.item, nat: X.nat, sp: X.sp, mv: X.mv.concat(m) });
        one.sort(byV); if (one[0]) L.push(one[0]);
      });
      return L.sort(byV);
    }
    function take(L, n) { L.sort(byV); for (var i = 0, k = 0; i < L.length && k < n; i++) { var q = key(L[i].X); if (seen[q]) continue; seen[q] = 1; k++; C.push(L[i].X); } }
    C.push(me); take(swaps(me), 4);
    var I = []; if (!me.mega) job.items.forEach(function (q) { if (q.name !== me.item && !(me.ab === 'Unburden' && !q.n)) add(I, { item: q.name, nat: me.nat, sp: me.sp, mv: me.mv }); });
    take(I, 4); I.slice(0, 2).forEach(function (q) { take(swaps(q.X), 1); });
    /* set interi dei top team, se cambiano al massimo 3 mosse: servono a Choice e Assault Vest, che vogliono altre mosse insieme */
    var T = []; job.sets.forEach(function (q) { var d = q.mv.filter(function (m) { return me.mv.indexOf(m) < 0; }).length; if (q.mv.length !== me.mv.length || d > 3 || (me.mega && q.item !== me.item) || !job.items.concat({ name: me.item }).some(function (z) { return z.name === q.item; })) return;
      /* ogni mossa nuova al posto di una che esce, le altre restano dove sono */
      var inn = q.mv.filter(function (m) { return me.mv.indexOf(m) < 0; }); add(T, { item: q.item, nat: me.nat, sp: me.sp, mv: me.mv.map(function (m) { return q.mv.indexOf(m) > -1 ? m : inn.shift(); }) }); });
    take(T, 4);

    /* cosa cambia tra il set di oggi e X, contro gli avversari (da = 0) o i piu' usati */
    function diff(X, from, to, side) {
      var L = [];
      for (var i = from; i < to; i++) {
        var a = now[i], b = state(X, i), f = all[i], ev = function (k, mv, x, y) { L.push({ k: k, o: f.o, i: i - from, s: f.s, mv: mv, a: x, b: y }); }, up = side > 0, N = up ? b : a, O = up ? a : b;
        if (N.out.ko && !O.out.ko) ev('ko', N.out.mv, b.out.a, a.out.a); else if (N.out.koi && !O.out.koi) ev('koi', N.out.mi, b.out.ai || b.out.a, a.out.ai || a.out.a); else if (N.out.half && !O.out.half) ev('half', N.out.mv, b.out.a, a.out.a);
        if (N.def.hold && !O.def.hold) ev('hold', O.def.mv, b.def.a, a.def.a);
        if (!slow && N.spe[0] > N.spe[1] && O.spe[0] <= O.spe[1]) ev('spe', '', b.spe, a.spe);
      }
      return L;
    }
    var L0 = C.map(climb), g0 = Math.max(0, L0[0].v - v0);
    var R = L0.map(function (q) {
      var X = q.X, ch = [], oldM = me.mv.filter(function (m) { return X.mv.indexOf(m) < 0; }), newM = X.mv.filter(function (m) { return me.mv.indexOf(m) < 0; });
      newM.forEach(function (m, n) { ch.push({ k: 'mv', out: oldM[n] || '', in: m, odd: !(job.moves[m] || {}).n }); });
      if (X.item !== me.item) ch.push({ k: 'item', out: me.item, in: X.item, odd: !job.items.some(function (z) { return z.name === X.item && z.n; }) });
      if (X.nat !== me.nat || X.sp.join() !== me.sp.join()) ch.push({ k: 'sp' });
      return { set: { item: X.item, nat: X.nat, sp: X.sp, mv: X.mv }, gain: q.v - v0, ch: ch, X: X };
    }).filter(function (q) { return q.ch.length && q.gain >= MIN + (q.ch[0].k === 'sp' ? 0 : g0); }) /* un'altra mossa o un altro strumento deve rendere piu' dei soli EVs */
      .sort(function (a, b) { return b.gain - a.gain; });
    /* due proposte che danno le stesse cose (Psychic e Psychic Noise): resta la prima. Poi al massimo due con la stessa novita' principale */
    R.forEach(function (q) { q.plus = diff(q.X, 0, F.length, 1); q.minus = diff(q.X, 0, F.length, -1); });
    /* e un'altra mossa o strumento deve dare almeno una cosa che i soli EVs non danno */
    var evs = {}; diff(L0[0].X, 0, F.length, 1).forEach(function (e) { evs[e.k + e.i] = 1; });
    R = R.filter(function (q) { return q.ch[0].k === 'sp' || q.plus.some(function (e) { return !evs[e.k + e.i]; }); });
    var same = {}; R = R.filter(function (q) { var k = q.set.item + '|' + q.ch.filter(function (h) { return h.k === 'mv'; }).map(function (h) { return h.out; }) + '|' + [q.plus, q.minus].map(function (L) { return L.map(function (e) { return e.k + e.i; }).join(); }).join('|'); return !same[k] && (same[k] = 1); });
    var n = {}; R = R.filter(function (q) { var k = q.ch[0].k + (q.ch[0].in || ''); n[k] = (n[k] || 0) + 1; return n[k] < 3; }).filter(function (q, i) { return i < KEEP || q.ch[0].k === 'sp'; });
    R.forEach(function (q) { q.meta = diff(q.X, F.length, all.length, -1); delete q.X; });
    return { ko: now.slice(0, F.length).map(function (s) { return s.out.ko; }), list: R.filter(function (q) { return q.plus.length; }) };
  }
  /* mosse che non si propongono se nessuno le gioca: costano un turno, mandano KO chi le usa, falliscono spesso o dipendono da qualcosa che il calcolo non sa */
  var AWK = ('solarbeam solarblade meteorbeam electroshot skyattack skullbash razorwind freezeshock iceburn geomancy fly dig dive bounce phantomforce shadowforce skydrop hyperbeam gigaimpact blastburn frenzyplant hydrocannon rockwrecker ' +
    'roaroftime prismaticlaser eternabeam meteorassault explosion selfdestruct mistyexplosion finalgambit memento mindblown steelbeam chloroblast focuspunch beakblast shelltrap dreameater belch lastresort futuresight doomdesire synchronoise burnup ' +
    'doubleshock spitup fling naturalgift snore uproar outrage petaldance thrash ragingfury iceball rollout bide counter mirrorcoat metalburst comeuppance endeavor superfang naturesmadness ruination seismictoss nightshade psywave sonicboom dragonrage ' +
    'guillotine horndrill fissure sheercold zapcannon dynamicpunch inferno focusblast stoneedge hydropump thunder blizzard hurricane firestorm megahorn crosschop dragonrush irontail megakick highjumpkick axekick supercellslam gigatonhammer bloodmoon ' +
    'fakeout firstimpression suckerpunch thunderclap upperhand hyperspacefury return frustration trumpcard wringout crushgrip flail reversal eruption waterspout dragonenergy storedpower powertrip punishment payback avalanche revenge assurance ' +
    'gyroball electroball heavyslam heatcrash steelroller poltergeist burningjealousy lashout boltbeak fishiousrend pursuit magnitude present hiddenpower beatup triplekick tripleaxel populationbomb struggle').split(' ');
  /* strumenti che spostano una soglia: gli altri si propongono solo se i top team li danno a quel Pokemon */
  var GEAR = /^(Life Orb|Choice (Band|Specs|Scarf)|Focus Sash|Assault Vest|Expert Belt|Muscle Band|Wise Glasses|Charcoal|Mystic Water|Miracle Seed|Magnet|Never-Melt Ice|Black Belt|Poison Barb|Soft Sand|Sharp Beak|Twisted Spoon|Silver Powder|Hard Stone|Spell Tag|Dragon Fang|Black Glasses|Metal Coat|Silk Scarf|Fairy Feather|(Babiri|Charti|Chilan|Chople|Coba|Colbur|Haban|Kasib|Kebia|Occa|Passho|Payapa|Rindo|Roseli|Shuca|Tanga|Wacan|Yache) Berry)$/;
  /* i lavori di una ricerca, uno per Pokemon. x = {team:[{s, item, ab, nat, sp, mv, bs, mega, learn:[id], seen:[{item, mv}]}], opps:[[foe senza o, cat, intim]], meta:[idem], cat:function(id) (Ph, Sp, St o '')), bp:function(id), items:[nomi legali]} */
  function jobs(x) {
    function mv(L) { return L.filter(function (m) { return x.cat(m); }).map(function (m) { return { id: m, cat: x.cat(m) }; }); }
    function foe(o) { return function (f) { return { o: o, s: f.s, item: f.item, ab: f.ab, nat: f.nat, sp: f.sp, mv: mv(f.mv), intim: this.some(function (q) { return q.ab === 'Intimidate' || q.ab0 === 'Intimidate'; }) }; }; }
    var F = [].concat.apply([], x.opps.map(function (L, o) { return L.map(foe(o), L); })), M = (x.meta || []).map(foe(-1), []);
    return x.team.map(function (t, i) {
      var N = t.seen.length, moves = {}, its = {}, sets = {}, rest = x.team.filter(function (q, j) { return j !== i; });
      function own(m) { return moves[m] || (moves[m] = { cat: x.cat(m), n: 0 }); }
      t.mv.forEach(own);
      t.learn.forEach(function (m) { if (x.cat(m) !== 'St' && x.bp(m) >= 50 && AWK.indexOf(m) < 0) own(m); });
      t.seen.forEach(function (q) { var k = q.item + '|' + q.mv.slice().sort(); q.mv.forEach(function (m) { if (x.cat(m)) own(m).n += 1 / N; }); its[q.item] = (its[q.item] || 0) + 1 / N; (sets[k] = sets[k] || { item: q.item, mv: q.mv, n: 0 }).n += 1 / N; });
      var items = x.items.filter(function (n) { return n === t.item || ((its[n] || GEAR.test(n)) && !rest.some(function (q) { return q.item === n; })); }).map(function (n) { return { name: n, n: its[n] || 0 }; });
      return { me: { s: t.s, item: t.item, ab: t.ab, nat: t.nat, sp: t.sp, mv: t.mv, bs: t.bs, mega: !!t.mega }, foes: F, meta: M, K: x.opps.length, moves: moves, items: items, sets: Object.keys(sets).map(function (k) { return sets[k]; }),
        mates: rest.map(function (q) { return { s: q.s, item: q.item, ab: q.ab, nat: q.nat, sp: q.sp, mv: mv(q.mv) }; }) };
    });
  }
  root.VGCTweaks = { find: find, jobs: jobs, W: W };
})(typeof self !== 'undefined' ? self : globalThis);
