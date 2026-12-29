/* VGC Team Planner - turns the note a player writes before a simulation ("Il tuo piano") into orders for the AI.
 * No AI and no network: a small grammar of Italian VGC talk, with the 12 Pokemon and the moves of the match-up as vocabulary.
 * What it does not understand is never guessed: it goes to `rest` and the page shows it. An order whose condition is not understood is
 * not understood either (it must never become unconditional), and so is a sentence with one word left over: every word must be in the order,
 * or harmless (stray()). "Attacca tutti tranne X" read without "tranne" would be the opposite of what the player wrote.
 *
 *   VGCNotes.parse(text, ctx) -> { orders: [order], rest: [{ text, why }] }   why: '' not understood, 'reason' a motive, 'foe' about the
 *                                opponent's plan, or a sentence for the player ("Raichu non ha Trick Room")
 *   VGCNotes.want(orders, ctx) -> { lead, must, out, late, mega } (ids of my team) or null: what the orders say about the four; .warn: text
 *   VGCNotes.say(order, ctx)   -> the order in Italian
 *   VGCNotes.fields(order, ctx) -> [{ k, label, v, opts: [[value, text]] }]   VGCNotes.set(order, k, value) -> the order changed
 *   VGCNotes.job(orders, ctx)  -> { list, want } for worker.js (ids -> indexes)
 *   VGCNotes.adapt(orders, ctx) -> { orders, off: [{ o, why }] }: the orders of a plan written for another match-up, for the teams of ctx
 *   VGCNotes.write(orders, ctx) -> { text, read: [[order as the text is read, order meant]], lost: [order] }: a text for these orders, checked by
 *                                reading it again; the page keeps the differences as corrections
 * ctx: { me: [mon], foe: [mon], moves: { id: [name, category 'Ph'|'Sp'|'St'] }, names: { id: name of every species },
 *        immune(moveId, foe id, my id) -> bool (optional) }     mon: { id, name, moves: [ids], mega: bool }
 * Orders and conditions: the header of "the player's orders" in ai.js, with refs [0 mine | 1 his, id]; here also t 'lead', 'back', 'bring',
 * 'out' (who: my refs), src (the words it comes from) and warn (a sentence for the player).
 */
(function (g) {
  'use strict';
  const norm = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const id = s => norm(String(s)).replace(/[^a-z0-9]/g, '');

  // ---------- words ----------
  const NICK = { zard: 'charizard', ttar: 'tyranitar', chomp: 'garchomp', gambit: 'kingambit', mence: 'salamence', gross: 'metagross', dnite: 'dragonite', drill: 'excadrill', giraf: 'farigiraf',
    lax: 'snorlax', tran: 'heatran', gyara: 'gyarados', deedee: 'indeedee', moong: 'amoonguss', cott: 'whimsicott', hatt: 'hatterene', gren: 'greninja', incin: 'incineroar', peli: 'pelipper', arch: 'archaludon', ghold: 'gholdengo', venu: 'venusaur', kanga: 'kangaskhan' };
  const MOVE_ALIAS = { tw: 'tailwind', ventoincoda: 'tailwind', tr: 'trickroom', distortozona: 'trickroom', trick: 'trickroom', fake: 'fakeout', bruciapelo: 'fakeout', cc: 'closecombat', zuffa: 'closecombat', hh: 'helpinghand', altruismo: 'helpinghand',
    helping: 'helpinghand', parting: 'partingshot', wisp: 'willowisp', wow: 'willowisp', eq: 'earthquake', terremoto: 'earthquake', draco: 'dracometeor', follow: 'followme', sonoqui: 'followme', provocazione: 'taunt', ripeti: 'encore',
    taunta: 'taunt', tauntare: 'taunt', encora: 'encore', encorare: 'encore', protezione: 'protect', protect: 'protect', prote: 'protect', codadirugiada: 'tailwind', polverabbia: 'ragepowder', twave: 'thunderwave', veil: 'auroraveil', veloaurora: 'auroraveil', espy: 'expandingforce' };
  const PROTECTS = ['protect', 'detect', 'spikyshield', 'kingsshield', 'banefulbunker', 'silktrap', 'burningbulwark', 'obstruct'];
  const FX = { pioggia: 'raindance', rain: 'raindance', sole: 'sunnyday', sun: 'sunnyday', sabbia: 'sandstorm', sand: 'sandstorm', tempesta: 'sandstorm', piove: 'raindance', piova: 'raindance', nevica: 'snowscape', neve: 'snowscape', snow: 'snowscape' };
  const TERR = { elettrico: 'electricterrain', electric: 'electricterrain', psichico: 'psychicterrain', psychic: 'psychicterrain', erboso: 'grassyterrain', grassy: 'grassyterrain', nebbioso: 'mistyterrain', misty: 'mistyterrain' };
  const FX_NAME = { raindance: 'la pioggia', sunnyday: 'il sole', sandstorm: 'la sabbia', snowscape: 'la neve', tailwind: 'Tailwind', trickroom: 'Trick Room', auroraveil: 'Aurora Veil', reflect: 'Reflect', lightscreen: 'Light Screen',
    electricterrain: 'Electric Terrain', psychicterrain: 'Psychic Terrain', grassyterrain: 'Grassy Terrain', mistyterrain: 'Misty Terrain' };
  const FX_MOVES = ['tailwind', 'trickroom', 'auroraveil', 'reflect', 'lightscreen'];
  const SETUP = ['coil', 'swordsdance', 'nastyplot', 'calmmind', 'dragondance', 'quiverdance', 'bulkup', 'irondefense', 'amnesia', 'agility', 'shellsmash', 'curse', 'workup', 'growth', 'tailglow', 'geomancy', 'rockpolish', 'bellydrum',
    'clangoroussoul', 'victorydance', 'shiftgear', 'autotomize', 'cosmicpower', 'honeclaws', 'acidarmor', 'tidyup', 'filletaway', 'noretreat', 'takeheart'];
  const NUM = { primo: 1, prima: 1, uno: 1, un: 1, secondo: 2, seconda: 2, due: 2, terzo: 3, tre: 3, quarto: 4, quattro: 4, quinto: 5, cinque: 5 };
  const ORD = { primo: 1, secondo: 2, terzo: 3, quarto: 4, quinto: 5 };   // "al secondo turno"; "un turno" is a length, not turn 1
  const TAG = [
    ['lead', /^(part[io]|parti(re|amo|ti)|parte|partono|leada\w*|leads?|apri(re|amo|ti)?|apro|inizi(a|o|amo|are)|cominci(a|o|amo|are)|start\w*|schier\w+|davanti|apre|aprono)$/],
    ['back', /^(dietro|back|backline|panchina|panca|riserv[ae]|retro|retrovie)$/],
    ['bring', /^(port[ao]|portare|portiamo|portati|bring)$/],
    ['mega', /^(mega|megaevol\w*|megaevo|megar[eò]?\w*|megal[oa]|evolv\w*)$/],
    ['hold', /^(aspett\w*|attend\w*|ritard\w*|trattien\w*|rimand\w*|temporeggi\w*)$/],
    ['protect', /^protegg\w*$/],
    ['attack', /^(attacc\w*|colpi\w*|elimin\w*|focus\w*|focalizz\w*|concentr\w*|uccid\w*|ammazz\w*|abbatt\w*|raddoppi\w*|doppi[ao]|double|target\w*|priorita|picchi\w*|distrugg\w*|butta\w*|giu|bersagli\w*|punta\w*|toccare|tocca)$/],
    ['remove', /^(togli\w*|toglier\w*|leva\w*)$/],
    ['keep', /^(conserv\w*|preserv\w*|salva\w*|risparmi\w*|tieni\w*|tenere|tengo|tenerl[oa]|tienil[oa]|sacrific\w*|perd(ere|erl[oa])|sopravviv\w*)$/],
    ['stay', /^(rest\w+|riman[ei]\w*)$/],
    ['in', /^(entr(?!o$)\w+|mett\w*|dentro|mand[aio]\w*|rimett\w*|rientr\w*|riport\w*|torn(a|i|are|arl[oa]))$/],
    ['swap', /^(switch\w*|cambi\w*|sostitu\w*|swap\w*)$/],
    ['leave', /^(ritir\w*|richiam\w*|esc[ie]|uscire|uscir\w*|esca|fuori|tira\w*)$/],
    ['use', /^(us[aio]|usare|usal[oa]|usando|lanci\w*|clicc\w*|set\w+|spam\w*|fai|fa|fare|faccio|spingi\w*|spinger\w*|gioca\w*|attiva\w*|premi|continu\w*)$/],
    ['neg', /^(non|nn|mai|evit\w*|niente|no|never)$/],
    ['may', /^(puoi|puo|possiamo|poss[ao]|potrai|potra|libero|libera)$/],
    ['rep', /^(sempre|spam\w*|continu\w*|ripetutamente)$/],
    ['no', /^senza$/],
    ['high', /^(sopra|piu)$/],
    ['ko', /^(cad[aeo]\w*|cadr\w*|cadut[oaie]|ko|muo\w+|mort[oaie]|mor(ire|to)|eliminat[oaie]|sconfi\w+|battut[oaie]|pers[oaie]|perd(o|iamo)|abbattut[oaie]|uccis[oaie]|tolt[oaie]|andat[oaie]|giu|down)$/],
    ['end', /^(finisc\w*|finit[oaie]|scad\w*|termin\w*|spari\w*|tolgono|toglie|cambia|cambiano|esaurisc\w*|svanisc\w*)$/],
    ['there', /^(campo|davanti|presente|entra\w*|entri\w*|entrano|field|c|sono|parte|partono|apre|aprono)$/],
    ['has', /^(ha|hanno|porta|portano|portat[oaie]|gioca|giocano|vedi|vedo|mostra|abbia|abbiano)$/],
    ['low', /^(sotto|meno|scende|basso|bassa)$/],
    ['foe', /^(suo|sua|suoi|sue|loro|avversari\w*|nemic\w*|opp|oppo|opponent|dell avversario)$/],
    ['mine', /^(mio|mia|miei|mie|tuo|tua|tuoi|tue|nostr\w+|alleat\w+)$/],
    ['solo', /^(solo|soltanto|only)$/],
    ['late', /^(finale|fine|ultimo|ultima|endgame|lategame|late)$/],
    ['to', /^(su|sul|sullo|sulla|sull|sui|contro|addosso|verso|onto|into|on)$/],
    ['with', /^(con|col|di|del|dello|della|dell|da|dal|with)$/],
    ['and', /^(e|ed|\+|&|and)$/], ['or', /^(o|oppure|od|or|\/)$/],
    ['next', /^(poi|dopodiche|quindi|successivamente|then|ma|pero|mentre|invece)$/],
  ];
  // words that are never a shortened or misspelt name
  const STOP = new Set(('prima dopo quando appena mentre sempre subito turno turni primo secondo terzo campo contro mossa mosse meta vita fino finche finale porta parti dietro davanti dentro fuori sotto sopra senza niente modo cosi perche ' +
    'altrimenti assorbire nemico avversario avversari caduto cade cadono quello questa questo pokemon team danno danni forma base mega puoi deve devi devo tieni metti entra entrare conserva attacca colpisci usare usa ogni volta stesso ' +
    'anche ancora speed control sole sabbia neve pioggia priorita velocita resta uscire cambia togli tolgono switcha switchare proteggi proteggiti elettro acqua fuoco erba spesso occhio sempre tranne spinge spingi mandalo libero veloce').split(' '));

  function tagsOf(w) { const t = {}; for (const [n, r] of TAG) if (r.test(w)) t[n] = 1; return t; }
  function near(a, b, max) { // edit distance (with swaps) not over max
    if (Math.abs(a.length - b.length) > max) return false;
    let p2 = null, p = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const c = [i];
      for (let j = 1; j <= b.length; j++) {
        c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (p2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) c[j] = Math.min(c[j], p2[j - 2] + 1);
      }
      p2 = p; p = c;
    }
    return p[b.length] <= max;
  }

  const ESSERE = /^(mort[oaie]|cadut[oaie]|stat[oaie]|andat[oaie]|finit[oaie]|ko|fuori|giu|ancora|gia|viv[oaie]|eliminat[oaie]|entrat[oaie]|uscit[oaie]|scadut[oaie]|terminat[oaie]|attiv[oaie]|presente)$/;

  // short forms, and "farei", "terrei", "attaccherò" as "fai", "tieni", "attacca"
  const SHORT = { x: 'per', cmq: 'comunque', qnd: 'quando', qndo: 'quando', xke: 'perche', xche: 'perche', perke: 'perche', pk: 'perche', nn: 'non', sn: 'sono', dv: 'deve', tt: 'tutto', pkmn: 'pokemon', solamente: 'solo', unicamente: 'solo', esclusivamente: 'solo', nel_caso: 'se',
    terrei: 'tieni', terrebbe: 'tieni', terro: 'tieni', terremo: 'tieni', farei: 'fai', farebbe: 'fa', faro: 'fai', faremo: 'fai', fara: 'fa', potrebbe: 'puo', potrei: 'posso', dovrebbe: 'deve', dovrei: 'devo', vorrebbe: 'vuole', andrei: 'vai', andrebbe: 'va', starei: 'sta', starebbe: 'sta', resti: 'resta', vada: 'va', faccia: 'fa', debba: 'deve', possa: 'puo' };
  function plain(w) {
    if (Object.prototype.hasOwnProperty.call(SHORT, w)) return SHORT[w];
    const m = /^(\w{2,}?)(h?er|ir)(ei|ebbe|emmo|o|a|emo|anno)([lm][oaie])?$/.exec(w); if (!m || Object.keys(tagsOf(w)).length && !/(ei|ebbe|emmo)$/.test(w)) return w;
    const b = m[1]; for (const v of [b + 'a', b + 'i', b + 'e', b + 'o']) if (VERBS_.some(t => tagsOf(v)[t])) return v;
    return w;
  }
  const SHORTS = /^(di|da|in|su|se|si|no|ne|la|lo|le|li|al|un|ed|od|ma|mi|ti|ci|vi|ha|ho|fa|va|sa|io|tu|ai|gli|dei|del|col|per|con|tra|fra|sul|una|uno|due|tre|piu|poi|che|chi|cui|mai|non|via|giu|gia|ora|qui|qua|sia|suo|sua|mio|mia|tuo|tua|ok|ko|ps|hp|out|the|and|or|to|on|if)$/;
  const VERBS_ = ['lead', 'bring', 'mega', 'attack', 'remove', 'keep', 'stay', 'in', 'swap', 'leave', 'use'];

  // ---------- text -> items ----------
  function words(text) {
    const out = [], re = /[a-z0-9%]+|[,.;:!?\n()+&/]/g;
    // one character in, one character out, so that the positions stay those of the text
    const flat = [...text].map(c => { const x = norm(c); return x.length === c.length ? x : c.length === 1 ? (x[0] || ' ') : ' '.repeat(c.length); }).join('');
    let m; while ((m = re.exec(flat))) out.push({ w: m[0] === 'x' && !out.length ? 'x' : plain(m[0]), s: m.index, e: m.index + m[0].length });
    // "è" is a verb, "e" joins two things; many write "e" or "e'" for both
    out.forEach((x, i) => { const y = out[i + 1] && out[i + 1].w, z = out[i + 2] && out[i + 2].w; if (x.w === 'e' && (/^(è|é|È|É|e['’])$/.test(text.slice(x.s, x.e) + (/['’]/.test(text[x.e] || '') ? "'" : '')) || ESSERE.test(y || '') || y === 'in' && z === 'campo')) x.w = 'è'; });
    return out;
  }
  function vocabulary(ctx) {
    const mons = [], all = ctx.me.map(p => [0, p]).concat(ctx.foe.map(p => [1, p]));
    for (const [k, p] of all) {
      const full = norm(p.name).split(/[^a-z0-9]+/).filter(x => x && x !== 'mega'), base = full[0];
      let v = mons.find(x => x.base === base);
      if (!v) mons.push(v = { base, refs: [null, null] });
      if (!v.refs[k]) v.refs[k] = p.id;
    }
    const known = new Map(), mine = new Map();
    for (const p of ctx.me.concat(ctx.foe)) for (const m of p.moves) if (ctx.moves[m]) mine.set(m, 1);
    for (const m in ctx.moves) known.set(id(ctx.moves[m][0]), m);
    const names = new Map(); for (const k in ctx.names || {}) { const b = norm(ctx.names[k]).split(/[^a-z0-9]+/)[0]; if (b.length > 3) names.set(b, ctx.names[k]); }
    return { mons, known, mine, names, title: m => ctx.moves[m][0] };
  }
  function findMon(w, V) {
    let v = V.mons.find(x => x.base === w);
    if (v || STOP.has(w)) return v || null;
    if (NICK[w] && (v = V.mons.find(x => x.base === NICK[w]))) return v;
    if (w.length >= 4) { const l = V.mons.filter(x => x.base.startsWith(w)); if (l.length === 1) return l[0]; }
    if (V.names.has(w)) return null;
    if (w.length >= 5) { const l = V.mons.filter(x => near(w, x.base, w.length >= 8 ? 2 : 1)); if (l.length === 1) return l[0]; }
    return null;
  }
  function findMove(W, i, V) { // the longest run of words that is a move
    const run = n => { const l = W.slice(i, i + n); return l.length === n && l.every(x => /^[a-z0-9]/.test(x.w)) ? l : null; };
    for (let n = 4; n > 0; n--) {
      const l = run(n), j = l && l.map(x => x.w).join(''), m = j && (MOVE_ALIAS[j] || (n > 1 || !STOP.has(j) ? V.known.get(j) : null));
      if (m) return { m, n };
    }
    const w0 = W[i].w;
    if (/^[a-z]{2,3}$/.test(w0) && !SHORTS.test(w0) && !Object.keys(tagsOf(w0)).length || /^[a-z]{3,}$/.test(w0) && !STOP.has(w0) && !HARMLESS.test(w0) && !Object.keys(tagsOf(w0)).length && !FX[w0] && !(TERR[w0] && /^terr/.test((W[i + 1] || {}).w || ''))) {
      const l = [...V.mine.keys()].filter(k => { const p = norm(V.title(k)).split(/[^a-z0-9]+/); return p.length > 1 && (w0.length < 4 && p.map(x => x[0]).join('') === w0 || w0.length > 2 && p[0] === w0); });
      if (l.length === 1) return { m: l[0], n: 1 };
    }
    for (let n = 2; n > 0; n--) { // misspelt: only real words of the name, never "trick room" plus the "e" before it
      const l = run(n), j = l && l.map(x => x.w).join('');
      if (!j || j.length < 6 || l.some(x => x.w.length < 3 || STOP.has(x.w) || /\d/.test(x.w) || Object.keys(tagsOf(x.w)).length && n > 1)) continue;
      const m = [...V.mine.keys()].find(k => k[0] === j[0] && near(j, k, j.length >= 9 ? 2 : 1));
      if (m) return { m, n };
    }
    return null;
  }
  function items(text, ctx, V) {
    const W = words(text), out = [];
    for (let i = 0; i < W.length;) {
      const x = W[i], put = (o, n) => { out.push(Object.assign(o, { s: x.s, e: W[i + n - 1].e, w: W.slice(i, i + n).map(q => q.w).join(' ') })); i += n; };
      if (x.w === '?') { put({ t: ',', q: 1 }, 1); continue; } // "fari cade? entra kinga"
      if (/^[.;!\n]$/.test(x.w)) { put({ t: '.' }, 1); continue; }
      if (/^[,()]$/.test(x.w)) { put({ t: ',' }, 1); continue; }
      if (x.w === ':') { const p = out.slice(out.map(q => q.t).lastIndexOf('.') + 1); if (p.length > 1 && p[p.length - 1].t === 'turn' && p.some(q => q.t === 'mon' || q.t === 'mv')) put({ t: ',' }, 1); else i++; continue; } // "doppia su X t1: ..."
      const mv = findMove(W, i, V); let mon = findMon(x.w, V);
      if (x.w === 'prima' && !mon) { // "raichu e prima davanti", "protect con prima"
        const v = V.mons.find(q => q.base === 'primarina'), p = out[out.length - 1], pp = out[out.length - 2], a = W[i + 1], b = W[i + 2], is = q => !!q && !!findMon(q.w, V), stop = !a || /^[.,;\n]$/.test(a.w);
        if (v && !(a && /^(di|che|del|degli)$/.test(a.w)) && (p && p.w === 'con' && (stop || a.w === 'e') || p && isW(p, 'and') && pp && pp.t === 'mon' && (stop || /^(davanti|dietro|back|in|lead)$/.test(a.w)) || a && /^[e+&]$/.test(a.w) && is(b) && (!p || isW(p, 'back') || isW(p, 'lead') || p.t === ',' || p.t === '.' || p.w === 'con'))) mon = v;
      }
      if (mon && !(mv && mv.n > 1)) {
        let n = 1; const next = () => W[i + n] && W[i + n].w;
        // the rest of a name of more words: Indeedee-F, Ninetales di Alola, Raichu X
        if (next() === 'o' && /^kommo/.test(x.w)) n++;
        while (next() && /^(f|m|x|y|alola|hisui|galar|paldea|megax|megay)$/.test(next())) n++;
        put({ t: 'mon', mon }, n); continue;
      }
      if (mv) { put({ t: 'mv', id: mv.m }, mv.n); continue; }
      if (V.names.has(x.w) && !STOP.has(x.w)) { put({ t: 'other', name: V.names.get(x.w) }, 1); continue; }
      if (/^(team|squadra)$/.test(x.w) && (out.length && out[out.length - 1].t === 'w' && (out[out.length - 1].tags.mine || out[out.length - 1].tags.foe) || /^avversari/.test((W[i + 1] || {}).w || ''))) { i++; continue; }
      if (x.w === 'che' && /^(voglio|vorrei|vogliamo|bisogna|preferirei)$/.test((W[i - 1] || {}).w || '')) { i++; continue; } // "non voglio che X megaevolva"
      if (x.w === 'come' && /^(lead|riserv|back|coppia)/.test((W[i + 1] || {}).w || '')) { i++; continue; }
      { const q = /^(in|per|di)$/.test(x.w) ? 1 : 0, a = (W[i + q] || {}).w, b = (W[i + q + 1] || {}).w; if (/^quest[oa]$/.test(a || '') && /^(partita|matchup|match|game|sfida)$/.test(b || '')) { i += q + 2; continue; } }
      const T = /^t(\d)$/.exec(x.w) || /^turno(\d)$/.exec(x.w), nx = W[i + 1] && W[i + 1].w, num = w => /^\d$/.test(w || '') ? +w : NUM[w];
      if (T) { put({ t: 'turn', n: +T[1] }, 1); continue; }
      if (/^(turno|turn)$/.test(x.w) && num(nx) && !/^(un|prim[ao]|seconda)$/.test(nx)) { put({ t: 'turn', n: num(nx) }, 2); continue; }
      if ((ORD[x.w] || /^\d$/.test(x.w) && /[°ºo^]/.test(text[x.e] || '')) && /^(turno|turn)$/.test(nx || '')) { put({ t: 'turn', n: num(x.w) }, 2); continue; }
      if (/^(all|inizialmente)$/.test(x.w) && (nx === 'inizio' || x.w !== 'all')) { put({ t: 'turn', n: 1 }, x.w === 'all' ? 2 : 1); continue; }
      if (num(x.w) && nx === 'turni') { put({ t: 'turns', n: num(x.w) }, 2); continue; }
      if (/^(primi|prime)$/.test(x.w) && num(nx) && W[i + 2] && W[i + 2].w === 'turni') { put({ t: 'turns', n: num(nx), first: 1 }, 3); continue; }
      if (x.w === 'ogni' && nx === 'turno') { put({ t: 'w', tags: { rep: 1 } }, 2); continue; }
      if (/^\d+$/.test(x.w) || /^\d+%$/.test(x.w)) { put({ t: 'num', n: parseInt(x.w, 10), pct: /%/.test(x.w) }, 1); continue; }
      if (FX[x.w]) { put({ t: 'fx', id: FX[x.w] }, 1); continue; }
      if (/^(terreno|terrain)$/.test(x.w) && TERR[nx]) { put({ t: 'fx', id: TERR[nx] }, 2); continue; }
      if (TERR[x.w] && /^(terreno|terrain)$/.test(nx || '')) { put({ t: 'fx', id: TERR[x.w] }, 2); continue; }
      put({ t: 'w', tags: tagsOf(x.w) }, 1);
    }
    // whose Pokemon: "il suo raichu", "raichu avversario", "il raichu del nemico"; it holds for the next names of the list too
    let last = null;
    out.forEach((x, i) => {
      if (x.t !== 'mon') { if (x.t !== 'w' || !(x.tags.and || x.tags.or || x.tags.foe || x.tags.mine || /^(il|lo|la|l|i|gli|le|mega|del|dello|dell|della|di)$/.test(x.w))) last = null; return; }
      const b = [out[i - 1], out[i - 2]].find(y => y && y.t === 'w' && (y.tags.foe || y.tags.mine)), gap = out[i - 1] && out[i - 1].t === 'w' && (out[i - 1].tags.foe || out[i - 1].tags.mine || out[i - 1].tags.mega);
      let k = b && gap ? (b.tags.foe ? 1 : 0) : null;
      if (k === null) for (let j = i + 1; j <= i + 2 && out[j] && out[j].t === 'w'; j++) { if (/^(avversari|nemic)/.test(out[j].w) || out[j].tags.mine) { k = out[j].tags.mine ? 0 : 1; break; } if (!/^(del|dello|dell|di|l|il)$/.test(out[j].w)) break; }
      if (k === null && last !== null) k = last;
      x.side = k; last = k;
    });
    return out;
  }

  // ---------- nothing left over ----------
  const DO = '|fai|fa|far|farl[oa]|fare|faccio|facciamo';
  const HARMLESS = new RegExp('^(il|[a-z]il|lo|la|l|i|gli|le|un|uno|una|di|del|dello|della|dell|dei|delle|degli|a|ad|al|allo|alla|ai|agli|alle|in|nel|nello|nella|nei|negli|nelle|con|col|e|ed|mi|ti|ci|si|vi|ne|dev[oi]|deve|devono|dobbiamo|dovrei|voglio|vuoi|vorrei|vogliamo|' +
    'vuole|vogliono|vuol|bisogna|conviene|va|vai|vado|vanno|andare|prov[oa]|provare|cerc[oa]|cercare|subito|immediatamente|ora|adesso|direttamente|pure|anche|proprio|assolutamente|poi|quindi|allora|io|tu|noi|pokemon|the' + DO + ')$');
  // by order: the tags and the other words it can hold
  const FITS = {
    lead: [['lead', 'and', 'mine', 'with', 'rep'], /^(coppia|insieme|campo|davanti|squadra|team|partita)$/], late: [['lead', 'neg', 'and', 'mine', 'with'], /^$/],
    back: [['back', 'and', 'mine', 'with', 'keep', 'stay', 'in', 'rep'], /^(lascia\w*|tenerl[oa]|partita|stare|sta|fuori|dal|campo)$/], bring: [['bring', 'and', 'mine', 'with', 'rep', 'use'], /^(partita|per|posto|squadra)$/],
    out: [['bring', 'neg', 'and', 'mine', 'with'], /^(casa|lascia\w*|escludi|scarta|fuori|posto)$/],
    mega: [['mega', 'may', 'hold', 'neg', 'solo', 'rep', 'with', 'mine', 'and'], /^(per|dal|forma|base|tieni\w*|tenere|tengo|resta|restare|rimane|rimanere|nessuno|appena|possibile)$/],
    move: [['use', 'to', 'with', 'may', 'rep', 'solo', 'protect', 'in', 'neg', 'attack', 'lead', 'and', 'mine', 'foe', 'or'], /^(per|dal|mossa|lui|lei|entrambi)$/], avoid: [['use', 'to', 'with', 'neg', 'protect', 'in', 'may', 'and', 'or', 'mine', 'foe'], /^(per|dal|mossa|lui|lei|nessuno|piu)$/],
    focus: [['attack', 'remove', 'ko', 'to', 'with', 'and', 'foe', 'mine', 'solo', 'rep', 'or'], /^(fuori|tutt[oi]|per|prim[oa]|mezzo|via|campo|insieme|entramb[ie]|lui|lei|mega|forte|danni|prioritari\w*|principale)$/],
    attack: [['attack', 'neg', 'with', 'and', 'mine', 'rep', 'solo', 'may', 'use'], /^(tutt[oi]|insieme|entramb[ie]|forte|lui|lei|per)$/],
    spare: [['attack', 'neg', 'to', 'with', 'and', 'foe', 'mine', 'or', 'use'], /^(moss[ae]|fisic\w*|special\w*|attacchi|dare|lui|lei)$/],
    keep: [['keep', 'late', 'and', 'mine', 'with', 'neg', 'in', 'ko', 'stay', 'rep'], /^(viv[oai]|vita|per|fino|prima|solo|partita|panchina|panca|campo|fuori|dal|sta)$/],
    in: [['in', 'use', 'bring', 'swap', 'with', 'and', 'mine', 'solo', 'leave', 'there', 'may'], /^(posto|per|campo|ingresso|sul|su)$/],
    leave: [['leave', 'remove', 'swap', 'mine', 'and', 'with', 'may'], /^(dal|campo|fuori|via)$/], stay: [['may', 'stay', 'keep', 'neg', 'swap', 'leave', 'remove', 'mine', 'and', 'with', 'rep'], /^(campo|lascia\w*|dal|fuori)$/],
  };
  const COND = {
    turn: [['with'], /^(dal|turno)$/], ko: [['ko', 'and', 'or', 'foe', 'mine', 'neg', 'solo'], /^(stat[oaie]|viv[oai]|vita|ho|hai|abbiamo|entramb[ie]|tutti|piu|uccid(ono|e)|ammazzano|fuori|gia|ancora|lui|lei)$/],
    field: [['there', 'lead', 'has', 'and', 'or', 'foe', 'mine', 'neg', 'in', 'solo', 'stay', 'no'], /^(campo|piu|lui|loro|ha|hanno|esc\w*|uscit[oa]|fuori|dal|gia|ancora|entrambi|tutti)$/], seen: [['has', 'and', 'or', 'foe', 'neg', 'lead', 'there'], /^(lui|loro|nel|team)$/],
    mega: [['mega', 'foe', 'mine', 'neg', 'and', 'or'], /^(ha|hanno|lui|lei|loro|gia|ancora|abbia)$/], hp: [['low', 'high', 'foe', 'mine', 'there', 'neg', 'solo', 'leave'], /^(meta|mezza|half|vita|ps|hp|salute|arriva|resta|ha|vi|dal|sua|suoi)$/],
    used: [['use', 'mine', 'neg', 'has'], /^(aver|avere|ho|hai|ha|abbia|abbiamo|(usat|fatt|mess|lanciat|settat)[oaie]|gia|dopo|lui|lei)$/], safe: [['there', 'neg', 'mine', 'has', 'ko'], /^(minacciat[oaie]|minaccia|pericolo|rischi\w*|sicuro|di|piu)$/],
    lost: [['ko', 'foe', 'mine', 'neg'], /^(pokemon|mon|membri|ho|hai|ha|abbiamo|lui|lei|due|tre|gia)$/],
    fx: [['end', 'remove', 'there', 'foe', 'mine', 'neg', 'no', 'in', 'use', 'solo'], /^(lui|lei|loro|noi|ha|ho|hai|hanno|abbiamo|attiv[oa]|via|perd\w*|gia|ancora|su|dal|terreno|avversari\w*)$/],
  };
  const fits = (x, F) => x.t !== 'w' || HARMLESS.test(x.w) || x.w === 'è' || /^(e|sono|sia|siano|sta|stanno|che)$/.test(x.w) && F.cond || F[0].some(t => x.tags[t]) || F[1].test(x.w);
  // Words that change what a sentence means: with one of these unread, the sentence is not followed. Any other unknown word is left out, and the page says which
  const GRAVE = /^(per|via|sotto|sopra|su|sul|sulla|lasci\w*|finale|fine|serv\w*|accanto|fretta|bisogno|paura|\w{3,}(alo|ala|ilo|ila)|forse|magari|quasi|anzi|entro|tranne|salvo|eccetto|solo|soltanto|prima|dopo|poi|meno|piu|troppo|almeno|massimo|contrario|invece|anziche|piuttosto|altrimenti|senno|oppure|o|ne|quell[oaie]|altr[oaie]|ultim[oaie]|prim[oaie]|second[oa]|terz[oa]|posto|turn[oi]|volt[ae]|ogni|quando|finche|fino|dal|dall|contro|fra|tra|vicino|lontano|come|chi|cui|che|se|senza|nessun\w*|neanche|nemmeno|neppure|null[ao]|inutile|vietato|smett\w*|smetti|ferma\w*|blocc\w*|imped\w*|ignor\w*|rifiut\w*|altern\w*|ritard\w*|rimand\w*|aspett\w*|prefer\w*|esc[ei]|esce|entra|entri|usalo|usala|mossa|mosse|fa|sta|cambi\w*|normale|sole|\w*(at|ut|it|ss|st|rt)[oaie]|\w{4,}(are|ere|ire|arlo|arla|erlo|erla|ando|endo))$/;
  const RANK = /\b(prim[aoi]|poi|priorit\w*|ordine|precedenza|dopo)\b/i; // the targets are in order
  const EASY = /^(insieme|compagno|partner|fronte|gioco|aver|avere|ormai|finalmente|davvero|proprio|purtroppo|nemico)$/; // what a condition can leave out
  const grave = (x, l) => { const i = l.indexOf(x); return GRAVE.test(x.w) || NICK[x.w] || [l[i - 1], l[i + 1]].some(y => isW(y, 'and')) || VERB.some(v => x.tags[v]) || x.tags.neg || x.tags.no || x.tags.ko || x.tags.end || x.tags.or || x.tags.next; };
  const odd = x => 'non so leggere «' + x + '» in questa frase';
  // the first words of a piece that changes what was said before it
  const LEANS = /^(ma|pero|non|nn|mai|solo|soltanto|tranne|salvo|eccetto|entro|anziche|piuttosto|invece|purche|meno|senza|oppure|o|fino|almeno|unless)$/;

  const flat = l => l.flatMap(c => c.k === 'or' ? flat(c.list) : [c]);
  // two conditions of which one is enough
  function either(a, b) {
    const l = c => c.k === 'or' ? c.list : [c];
    if (a.k === 'ko' && b.k === 'ko' && !a.not && !b.not && (!a.all || a.who.length < 2) && (!b.all || b.who.length < 2)) return { k: 'ko', who: a.who.concat(b.who.filter(r => !a.who.some(q => q[0] === r[0] && q[1] === r[1]))) };
    if (a.k === 'field' && b.k === 'field' && !a.not && !b.not && !a.all && !b.all) return { k: 'field', who: a.who.concat(b.who) };
    return { k: 'or', list: l(a).concat(l(b)) };
  }

  // ---------- items -> clauses ----------
  const isW = (x, t) => !!x && x.t === 'w' && !!x.tags[t];
  const VERB = ['lead', 'bring', 'mega', 'hold', 'protect', 'attack', 'remove', 'keep', 'stay', 'in', 'swap', 'leave', 'use', 'may'];
  const isVerb = x => !!x && x.t === 'w' && VERB.some(v => x.tags[v]) && !/^(davanti|fuori|giu|dentro|porta|portano|gioca|entra|entrano|esce)$/.test(x.w);
  // a condition or a motive starts here: { kind, mark, n (words of the marker) }
  function opening(l, i) {
    const w = k => l[i + k] && l[i + k].t === 'w' ? l[i + k].w : '', x = w(0);
    if (!x) return null;
    if (/^(in)$/.test(x) && w(1) === 'modo' || /^(cosi|perche|poiche|siccome|tanto|cosicche)$/.test(x) || /^(dato|visto|in)$/.test(x) && /^(che|quanto)$/.test(w(1))) return { kind: 'reason', n: 1 };
    // what the orders cannot say, or can say only in another way
    if (/^(altrimenti|senno|altrim)$/.test(x) || x === 'se' && w(1) === 'no') return { kind: 'bad', n: x === 'se' ? 2 : 1, alone: 1 };
    if (/^(invece|anziche|piuttosto)$/.test(x) && (/^(di|del|che)$/.test(w(1)) || x === 'anziche')) return { kind: 'bad', n: 1 };
    if (/^(anche|pure)$/.test(x) && /^(se|quando)$/.test(w(1))) return { kind: 'reason', n: 2 };
    if (x === 'a' && w(1) === 'meno' && w(2) === 'che') return { kind: 'cond', mark: 'unless', n: 3 };
    if (/^(tranne|salvo|eccetto)$/.test(x)) return /^(se|quando|che)$/.test(w(1)) ? { kind: 'cond', mark: 'unless', n: 2 } : { kind: 'bad', n: 1 };
    if (x === 'a' && w(1) === 'parte') return /^(se|quando)$/.test(w(2)) ? { kind: 'cond', mark: 'unless', n: 3 } : { kind: 'bad', n: 2 };
    if (/^(sotto|sopra)$/.test(x) && [1, 2].some(k => l[i + k] && l[i + k].t === 'num' && l[i + k].pct && (k === 1 || w(1) === 'il'))) return { kind: 'cond', mark: 'when', n: 0, hp: 1 };
    if (x === 'purche') return { kind: 'cond', mark: 'if', n: 1 };
    if (x === 'a' && /^(patto|condizione)$/.test(w(1)) && w(2) === 'che' || x === 'nel' && w(1) === 'caso') return { kind: 'cond', mark: 'if', n: x === 'nel' ? (w(2) === 'in' && w(3) === 'cui' ? 4 : 2) : 3 };
    if (x === 'in' && w(1) === 'caso') return { kind: 'cond', mark: 'if', n: /^(di|del|d)$/.test(w(2)) ? 3 : 2, bare: 1 };
    if (x === 'basta' && w(1) === 'che') return { kind: 'cond', mark: 'if', n: 2 };
    if (x === 'senza') { const k = /^(il|la|lo|l)$/.test(w(1)) ? 2 : 1, y = l[i + k]; return y && (y.t === 'fx' || y.t === 'mv' && FX_MOVES.includes(y.id)) ? { kind: 'cond', mark: 'when', n: 0, bare: 1 } : { kind: 'bad', n: 1 }; }
    if (x === 'prima' && w(1) === 'di' && l[i + 2] && l[i + 2].t === 'w' && !/^(tutto|il|la|l)$/.test(w(2))) return { kind: 'bad', n: 2 };
    if (/^(finit|scadut|terminat|mort|cadut|eliminat)[oaie]$/.test(x) && l[i + 1] && !(l[i - 1] && l[i - 1].t !== ',')) return { kind: 'cond', mark: 'when', n: 0 };
    if (x === 'che' && /^(si|mi|gli|ti|cosi)$/.test(w(1))) return { kind: 'reason', n: 1 };
    if (x === 'per' && l[i + 1] && (isW(l[i + 1], 'use') || isW(l[i + 1], 'in')) && l[i + 2] && l[i + 2].t === 'mv') return null; // "usa pelipper per mettere tailwind"
    if (x === 'per' && /(are|ere|ire|rmi|rti|rlo|rla|rsi)$/.test(w(1)) && !(l[i + 1].tags.mega)) return { kind: 'reason', n: 1 };
    if (/^(finche|fintanto|finke)$/.test(x)) return { kind: 'cond', mark: 'until', n: 1 };
    if (x === 'fino' || x === 'fin') { if (w(1) === 'a' && w(2) === 'quando') return { kind: 'cond', mark: 'until', n: 3 }; if (w(1) === 'a' && w(2) === 'che') return { kind: 'cond', mark: 'until', n: 3 }; if (w(1) === 'che') return { kind: 'cond', mark: 'until', n: 2 };
      if (/^(al|alla|a)$/.test(w(1)) && !(l[i + 2] && l[i + 2].t === 'w' && l[i + 2].tags.late)) return { kind: 'cond', mark: 'until', n: 2 }; return null; }
    if (x === 'prima' && (w(1) === 'che' || /^(del|di)$/.test(w(1)) && l[i + 2] && l[i + 2].t !== 'w')) return { kind: 'cond', mark: 'until', n: 2 };
    if (/^(quando|appena|se|qualora|quand|when|if)$/.test(x)) return { kind: 'cond', mark: x === 'se' || x === 'if' ? 'if' : 'when', n: 1 };
    if (x === 'non' && w(1) === 'appena') return { kind: 'cond', mark: 'when', n: 2 };
    if (x === 'una' && w(1) === 'volta' && isW(l[i - 1], 'solo')) return { kind: 'bad', n: 2 };
    if (x === 'una' && w(1) === 'volta') return { kind: 'cond', mark: 'when', n: w(2) === 'che' ? 3 : 2 };
    if (x === 'ogni' && w(1) === 'volta') return { kind: 'cond', mark: 'when', n: 3, rep: 1 };
    if (x === 'dopo') return { kind: 'cond', mark: 'after', n: w(1) === 'che' ? 2 : 1 };
    if (x === 'durante' || x === 'sotto' && l[i + 1] && (l[i + 1].t === 'fx' || l[i + 1].t === 'mv')) return { kind: 'cond', mark: 'when', n: 1, bare: 1 };
    if (/^(col|con|in)$/.test(x)) { const k = l[i + 1] && l[i + 1].t === 'w' && /^(il|la|lo|l)$/.test(l[i + 1].w) ? 2 : 1, y = l[i + k]; if (y && y.t === 'fx') return { kind: 'cond', mark: 'when', n: k, bare: 1 }; }
    if (x === 'che' && isW(l[i - 1], 'hold')) return { kind: 'cond', mark: 'when', n: 1 };
    return null;
  }
  // The predicate of a condition is there: a new verb then starts the action ("quando cade X | megaevolvi").
  const SAFE = /^(minacciat[oaie]|pericolo|rischi\w*|sicuro)$/;
  function complete(c) {
    const l = c.l;
    return l.some(x => x.t === 'cnd') || l.some(x => x.t === 'fx' && /^(piov|nevic)/.test(x.w)) || l.some(x => x.t === 'turn' || x.t === 'turns') || l.some(x => x.t === 'fx') && (c.bare || l.length > 1) || l.some(x => x.t === 'mv') ||
      l.some(x => SAFE.test(x.w || '')) || l.some(x => x.t === 'mon' || x.t === 'other') && l.some(x => x.t === 'w' && (x.tags.ko || x.tags.there || x.tags.has || x.tags.low || x.tags.mega || x.tags.foe && (c.bare || c.mark === 'after'))) || l.some(x => isW(x, 'ko')) || l.some(x => isW(x, 'mega')) || l.some(x => isW(x, 'low')) || l.some(x => isW(x, 'high')) && l.some(x => x.t === 'num' || /^(meta|vita)$/.test(x.w)) || l.some(x => x.t === 'mon') && l.some(x => /^viv[oai]$/.test(x.w)) || l.some(x => NUM[x.w]) && l.some(x => /^(miei|suoi)$/.test(x.w));
  }
  function clauses(l) {
    const out = []; let cur = null, join = ',';
    const open = o => { let pre = ''; if (cur && !cur.l.length && cur.kind === 'act') { pre = cur.join; out.pop(); } cur = Object.assign({ kind: 'act', l: [], join, pre }, o); out.push(cur); join = ''; };
    open({});
    const obj = c => c.l.some(x => x.t === 'mon' || x.t === 'mv' || x.t === 'other');
    const skip = (i, f) => { let j = i; while (l[j] && l[j].t === 'w' && f(l[j])) j++; return j; };
    const small = x => /^(il|lo|la|l|i|gli|le|un|uno|una|ci|con|di|mega)$/.test(x.w) || x.tags.foe || x.tags.mine;
    for (let i = 0; i < l.length; i++) {
      const x = l[i];
      if (x.t === ',') { if (x.q) cur.q = 1; join = ','; open({}); continue; }
      // "se invece entra X"; "prima di tutto"; "se possibile": the orders already mean that
      if (x.w === 'invece' && (/^(se|quando)$/.test((l[i - 1] || {}).w) || /^(se|quando)$/.test((l[i + 1] || {}).w))) continue;
      if (x.w === 'appena' && l[i + 1] && (/^(possibile|puoi)$/.test(l[i + 1].w) || /^(puo|posso|riesc[eoi])$/.test(l[i + 1].w) && !(l[i + 2] && l[i + 2].t === 'w' && isVerb(l[i + 2])))) { i++; continue; }
      if (!cur.l.length && cur.kind === 'act') { // "contro questo team...", "il piano è..."
        const t = l.slice(i, i + 5).map(q => q.w).join(' '), m = /^(contro (questo|quel|il suo) (team|matchup)|in questo (matchup|match)|(il|la|l|il mio|la mia) (piano|strategia|idea|gameplan|obiettivo) (è|e)( (di|quello di|quella di))?)(?= |$)/.exec(t);
        if (m) { i += m[0].split(' ').length - 1; continue; }
      }
      if (x.w === 'prima' && cur.kind === 'act' && l[i + 1] && (l[i + 1].t === 'mv' || isVerb(l[i + 1])) && l.slice(i).some(q => q.w === 'poi' || q.w === 'dopo')) continue; // "deve prima setuppare, poi..."
      if (x.w === 'prima' && !cur.l.length && cur.kind === 'act' && l[i + 1] && !/^(di|che|del)$/.test(l[i + 1].w)) continue; // "prima fake out, poi..."
      if (x.w === 'prima' && l[i + 1] && l[i + 1].w === 'di' && l[i + 2] && l[i + 2].w === 'tutto') { i += 2; continue; }
      if (x.w === 'se' && l[i + 1] && /^(possibile|puoi|riesci|riesco|possiamo)$/.test(l[i + 1].w) && (!l[i + 2] || l[i + 2].t === ',')) { i++; continue; }
      if (x.w === 'dopo' && l[i + 1] && (l[i + 1].t === 'mv' || isVerb(l[i + 1]))) { // "e dopo hurricane": then; "esce dopo fake out": not an order we can give
        if (!cur.l.length || isW(l[i - 1], 'and')) { join = 'poi'; open({}); } else open({ kind: 'bad', start: x.s });
        continue;
      }
      if (x.w === 'per' && cur.kind === 'act' && cur.l.some(q => q.t === 'mv') && !cur.l.some(q => isW(q, 'to')) && l[i + 1] && /^(uccider|ammazzar|eliminar|finir|toglier|indebolir|abbatter|colpir|killar|shottar|chiuder|buttar|levar)/.test(l[i + 1].w || '')) {
        const j = skip(i + 2, q => small(q) || /^(giu|fuori|via|subito)$/.test(q.w)); if (l[j] && l[j].t === 'mon' && l[j].mon.refs[1] && l[j].side !== 0) { cur.l.push({ t: 'w', w: 'su', tags: { to: 1 }, s: x.s, e: x.e }); i = j - 1; continue; }
      }
      if (x.w === 'per' && cur.kind === 'act' && cur.l.length && !cur.l.some(q => q.t === 'mv' || isW(q, 'attack') || isW(q, 'remove') || isW(q, 'neg') || isW(q, 'to')) && l[i + 1] && /^(uccider|ammazzar|eliminar|finir|indebolir|abbatter|colpir|attaccar|killar|shottar|buttar)/.test(l[i + 1].w || '')) {
        const j = skip(i + 2, q => small(q) || /^(giu|fuori|via|subito)$/.test(q.w)), my = cur.l.filter(q => q.t === 'mon' && q.mon.refs[0] && q.side !== 1);
        if (l[j] && l[j].t === 'mon' && l[j].mon.refs[1] && l[j].side !== 0 && my.length < 2) { const only = my.length && cur.l.every(q => q.t === 'mon' || q.t === 'w' && !isVerb(q) && !q.tags.in && !q.tags.back && !q.tags.lead), s0 = cur.l[0].s; if (only) cur.l = []; else join = 'e'; open({ start: only ? s0 : l[i + 1].s }); cur.l.push(Object.assign({}, l[i + 1], { w: 'elimina', tags: { attack: 1 }, role: 1 })); if (my.length) cur.l.push({ t: 'w', w: 'con', tags: { with: 1 }, s: x.s, e: l[i + 1].e }, Object.assign({}, my[0], { side: 0, s: x.s, e: l[i + 1].e })); i++; continue; }
      }
      const o = opening(l, i);
      if (o && o.kind === 'reason' && x.w === 'per' && cur.kind === 'act' && cur.l.some(q => /^(usat[oaie]|serv(e|ono)|util[ei]|tenut[oaie])$/.test(q.w || '')) && cur.l.every(q => q.t === 'mon' || q.t === 'w' && !isVerb(q) && !isW(q, 'neg'))) cur.kind = 'reason';
      if (o && !(o.hp && cur.kind === 'cond')) { const solo = cur.l.length && isW(cur.l[cur.l.length - 1], 'solo'); if (solo) cur.solo = 1; if (cur.kind === 'act' && o.mark && cur.l.length === 1 && isW(cur.l[0], 'hold')) cur.l = []; // "aspetta che cada X"
        open(Object.assign({ start: x.s }, o)); if (!o.n) { cur.l.push(x); cur.e = x.e; continue; } i += o.n - 1; cur.e = l[i].e; continue; }
      if (isW(x, 'next')) { const but = /^(ma|pero)$/.test(x.w); join = /^(ma|pero|mentre|invece)$/.test(x.w) ? ',' : 'poi'; open(but ? { but: 1 } : {}); continue; }
      if (isW(x, 'and') && cur.kind !== 'reason') {
        const j = skip(i + 1, small), y = l[j], z = l[skip(j + 1, q => /^(il|lo|la|l|gli|non|nn|deve|si)$/.test(q.w))];
        const list = y && (y.t === 'mon' || y.t === 'other') && !(cur.kind === 'act' && z && (z.t === 'mv' || isVerb(z) && !z.tags.lead || /^(esce|entra)$/.test(z.w)) && cur.l.some(q => q.t === 'mv' || isVerb(q)));
        if (y && y.t === 'mon' && cur.kind === 'cond' && complete(cur)) { // "se cade raichu e pelipper è vivo": two conditions; "raichu e pelipper": a list
          let k = j + 1, two = false; for (; l[k] && l[k].t !== ',' && !isVerb(l[k]) && l[k].t !== 'mv' && !isW(l[k], 'and'); k++) if (l[k].t === 'w' && !(/^(campo|davanti)$/.test(l[k].w) && cur.l.some(q => isW(q, 'has') || isW(q, 'there'))) && (l[k].tags.ko || l[k].tags.there || l[k].tags.has || l[k].tags.low || /^viv/.test(l[k].w))) two = true;
          if (two) { open({ kind: 'cond', mark: cur.mark, bare: cur.bare, start: y.s, join: 'and' }); continue; }
        }
        if (!list && !(cur.kind === 'cond' && !complete(cur)) && y) { if (opening(l, i + 1)) { join = 'e'; continue; } join = 'e'; open({}); continue; }
        cur.l.push(x); continue;
      }
      if (cur.kind === 'cond' && complete(cur) && !(cur.l.length && /^(è|ha|hanno|hai|ho|abbia|sia|sono|(mess|usat|fatt|lanciat|attivat)[oaie])$/.test(cur.l[cur.l.length - 1].w))) {
        let b = i - 1; while (l[b] && l[b].t === 'w' && (small(l[b]) || !Object.keys(l[b].tags).length)) b--; // "o il suo archaludon": still the list
        const listed = x.t === 'mon' && (isW(l[b], 'or') || isW(l[b], 'and'));
        const y = l[skip(i + 1, q => /^(il|lo|la|l|gli|non|nn|deve)$/.test(q.w))], first = l[i - 1] === cur.l[cur.l.length - 1];
        const goes = /^(entra|entrano|esce|escono|dentro|porta)$/.test(x.w) && cur.l.some(q => isW(q, 'ko') || q.t === 'turn' || q.t === 'fx' || isW(q, 'low'));
        const negIn = isW(x, 'neg') && /^(è|c|ce|ci|sia|ha|hanno|sono|hai|ho|abbia)$/.test((l[i + 1] || {}).w || ''); // "se la tr non è attiva"
        if (negIn) { cur.l.push(x); continue; }
        if (goes || isVerb(x) && !(x.tags.mega && !cur.l.some(q => isW(q, 'ko') || q.t === 'turn' || q.t === 'fx')) || isW(x, 'neg') || x.t === 'mv' && first && !cur.l.some(q => q.t === 'mv' && !(FX_MOVES.includes(q.id) && cur.l.length > 1)) || x.t === 'mon' && !listed && cur.l.some(q => q.t === 'mon' || q.t === 'turn' || q.t === 'fx') && y && (y.t === 'mv' || isVerb(y))) {
          if (!(isW(x, 'neg') && cur.mark === 'until' && !cur.l.some(q => isW(q, 'ko')) && !['attack', 'use', 'remove', 'swap'].some(t => isW(l[i + 1], t)))) open({});
        }
      } else if (cur.kind === 'act' && obj(cur)) {
        const own = cur.l.some(isVerb), y = l[skip(i + 1, small)];
        // "dietro peli e archa" after the leads; a second verb with its own object
        if (isW(x, 'back') && y && y.t === 'mon' && cur.l.some(q => q.t === 'mon')) open({ join: 'e' });
        else if (own && isVerb(x) && !isW(x, 'may') && !isW(cur.l[cur.l.length - 1], 'neg') && !(isVerb(cur.l[cur.l.length - 1])) && !(x.tags.stay || x.tags.lead && /^leads?$/.test(x.w))) open({ join: 'e' });
        else if (x.t === 'turn' && cur.l.some(q => q.t === 'mv' || isVerb(q)) && y && (y.t === 'mv' || y.t === 'mon') && !/^(al|nel|il|a)$/.test((l[i - 1] || {}).w)) {
          const nw = l[i + 1], yn = l[l.indexOf(y) + 1];
          if (nw.t === 'w' && /^(di|del|dello|dell|con|da)$/.test(nw.w) || y.t === 'mon' && !(yn && (yn.t === 'mv' || isVerb(yn) || yn.t === 'w' && /^(entra|esce|che)$/.test(yn.w)))) { cur.l.push(x); continue; }
          let k = i + 1; while (l[k] && l[k].t !== ',' && l[k].t !== 'turn') k++; // "tw t1 zard heat wave t1": the turn closes; "tw t1 zard protect": it opens
          if (l[k] && l[k].t === 'turn') { cur.l.push(x); join = ','; open({}); continue; }
          join = ','; open({});
        }
      }
      cur.l.push(x);
    }
    if (cur && !cur.l.length && cur.kind === 'act') out.pop();
    return out;
  }

  // ---------- the many ways to say it -> the one the grammar reads ----------
  // A sentence becomes a line of tokens: a word is itself, @a3 my Pokemon, @b3 his, @c3 in both teams (3 = place in the sentence), @v3 a move,
  // @t3 a turn, @o3 anything else. A rule turns a stretch of it into plain words of the grammar below; "#0"/"#1" after a Pokemon says whose it
  // is, "#n2" after a move how many times. Only what means the same: what comes out is written on the page like any other order.
  const ART_ = '(?:(?:il|lo|la|l|i|gli|le|mega|mio|mia|tuo|suo|sua|miei|suoi|loro|quel|quello|del|dello|dell) )*', OWN_ = '(?: (?:mio|mia|tuo|suo|avversari[oa]|nemic[oa]))?';
  const P_ = ART_ + '@[ac]\\d+' + OWN_, F1 = ART_ + '@[bc]\\d+' + OWN_, F_ = F1 + '(?:(?:(?: ,)?(?: e| ed| o)(?: (?:contro|su|sul|per|di|a|da|anche))*| ,(?: (?:contro|su|per|di|a|anche))*|) ' + F1 + ')*', M_ = '(?:(?:il|lo|la|l|un|suo|sua|mio|le|gli|i) )?@v\\d+';
  const PL_ = P_ + '(?: e ' + P_ + ')*';
  const MARK_ = '(?:(?:non )?appena|quando|se|una volta che|ogni volta che|finche|nel caso|qualora)';
  const HIT_ = '(?:(?:deve|devono|dovra|puo|puoi|voglio|vorrei|vuole|va a|vai a|andare a|cerca di|prova a|si mette a) )*(?:attacc\\w*|colpi\\w*|elimin\\w*|uccid\\w*|ammazz\\w*|abbatt\\w*|picchi\\w*|togli\\w*|shott\\w*|killa\\w*|stend\\w*|punt[ao]\\w*|men[ao]|(?:fai|fa|far|fare|faccio|butta|buttare|buttar|butto|tira|tirare|manda|mando) (?:fuori|giu|ko)|mett\\w* (?:ko|giu)|fini(?:re|sci|sce|sco|amo))(?: (?:giu|via|subito|sempre))*';
  const mons_ = (s, k) => (s.match(/@[abc]\d+/g) || []).map(x => x + '#' + k).join(' e ');
  const SEE_ = '(?:arriva|arrivano|compare|compaiono|appare|appaiono|spunta|spuntano|scende|scendono|viene|vengono|rientra|si presenta|salta fuori|sbuca)';
  const RULES = [
    ['(@c\\d+) (?:loro|avversari[oa]|nemic[oa]|suo|sua)(?= |$)', (m, a) => a + '#1'], ['(?:il |i )?loro (@c\\d+)', (m, a) => a + '#1'],
    ['(@v\\d+) x([234])(?= |$)', (m, v, n) => v + '#n' + n],
    ['tutte le volte (?:che|in cui)', 'ogni volta che'], ['al suo posto', ''], ['(?:in tutti gli|negli|in ogni) altr[io] cas[io]', ''],
    ['(?:quando|appena|se) (?:smette di piovere|finisce di piovere|non piove piu|spiove|smette la pioggia)', 'quando finisce !fx:raindance ,'],
    ['(?:respira|respira ancora|sta in piedi|è in piedi|è ancora in piedi|è ancora vivo|è ancora viva)(?= |$)', 'è vivo'],
    ['(?:è )?(?:a )?meno di met[a] (?:vita|ps|hp|salute)', 'è sotto meta vita'],
    ['fino (?:all|alla|al|allo) (?:endgame|fine|finale|ultimo)', 'per il finale'], ['va (?:preserv|conserv|tenut|risparmi)\\w* (?=per il finale)', 'tienila '],
    ['(?:tutti|tutte) e due', 'tutti'], ['chiunque ci sia(?: davanti)?', ''], ['una (?:volta sola|sola volta)', ''], ['(?:, )?(?:e )?non (?:prima|sprecarl[oa](?: prima)?|sprecarl[oa] subito)(?= ,|$)', ''],
    ['(?:, )?(?:sennò|senno|se no|altrimenti) (?:lo|la) (?:tengo|conservo|lascio)(?: li)?(?= ,|$)', ''], ['(?<=^|, )dopo (?:si pensa a|pensiamo a|penso a|si)(?= )', 'poi'], ['(?:finche|fin quando) (?:puo|posso|puoi|riesc[eoi])(?= ,|$)', ''],
    ['basta set+up(?: ,)?(?: e)?(?: si)? (?=attacc|picchi|spin|men)', ''], ['^prima si (?:fa|usa|mette|clicca) (?=@v)', 'usa '],
    ['mi apro con', 'apro con'], ['(' + P_ + ') (?:piu|\\+) (' + P_ + ')', '$1 e $2'],
    ['(?:voglio|vorrei|metto|metti|mando|manda) subito', 'voglio'], ['subito (?=' + P_ + ' in campo)', 'metti '], ['(?:ogni volta che|quando|appena) (?:è|sono|ce l hai|ce l ho) a tiro', 'sempre'],
    ['(?:e )?(?:intanto )?l altr[oa] (?:colpisce|attacca|picchia|mena|fa danni)(?= ,|$)', ''], ['((?:perdo|muore|cade|perdi) ' + P_ + ') (?:presto|subito|troppo presto)', '$1'],
    ['(' + MARK_ + ')(?: ' + P_ + ')? (?:davanti (?:ha|ho|c è|ci sono|hai)|(?:ha|ho|hai) davanti) (' + F_ + ')', '$1 $2 in campo'], ['con (?:la |il |lo )?(@o\\d+) (?:attiv[oa]|su|in campo)', 'quando $1 è attivo'],
    ['(?<=, )(' + ART_ + '@b\\d+)(?: va| lo lascio| lo tengo)? per ultim[oa](?= ,|$)', 'poi $1'], ['va (?=tolt)', 'va '], ['va tolt[oa](?: di mezzo)?', 'va eliminato'],
    ['non(?: [a-z]+)?? (' + HIT_ + ')(?: mai)? (' + F_ + ') con (' + M_ + ')(?: ,)? (?:solo|usa|soltanto|ma|meglio) (' + M_ + ')', 'non usare $3 su $2 , usa $4 su $2'], ['non(?: [a-z]+)?? (' + HIT_ + ')(?: mai)? (' + F_ + ') con (' + M_ + ')', 'non usare $3 su $2'],
    ['non (?:sprec\\w*|butt\\w*|consum\\w*) (' + M_ + ')(?: via)? (?:li|la|qui|su di lui)', 'non usare $1 su lui'], ['non (?:sprec\\w*|butt\\w*|consum\\w*) (' + M_ + ')(?: via)? (?=su|contro)', 'non usare $1 '],
    ['(' + F1 + ')(?: ,)? (?:se )?(?:lo|la) (?:(?!non )[a-z]+ ){2,4}(' + P_ + ') (?:con|usando|di) (' + M_ + ')', (m, f, p, v) => mons_(p, 0) + ' usa ' + v.match(/@v\d+/)[0] + ' su ' + mons_(f, 1)],
    ['(?:togli|leva|ritira|togliere|tira via|fai uscire)(?: subito)? (' + P_ + ')(?: ,)?(?: e| per| ,)? (?:metti|mettere|manda|mandare|fai entrare|far entrare|metto)(?: dentro)? (' + P_ + ')', (m, p, q) => 'metti ' + mons_(q, 0) + ' al posto di ' + mons_(p, 0)],
    ['(?:entra|arriva|viene) (?:a|alla|verso|nel|sul|in)(?: la)? (?:fine partita|fine|finale|fine game|endgame)(?: della partita)?', 'tienilo per il finale'],
    ['(?:doppi[oa] )?(@v\\d+)(?: ,)? (' + P_ + ') su (' + F1 + ')(?: ,| e)+ (' + P_ + ') su (' + F1 + ')', (m, v, p, f, q, g) => mons_(p, 0) + ' usa ' + v + ' su ' + mons_(f, 1) + ' e ' + mons_(q, 0) + ' usa ' + v + ' su ' + mons_(g, 1)],
    ['(' + P_ + ') (?:parte|partono|comincia|inizia) (?:da )?dietro', 'dietro $1'],
    ['(?:e )?(?:mi |ci )?serve viv[oa](?: (?:contro|per) ' + F_ + ')?(?= ,|$)', ''], ['invece di (?:perderl[oa]|sacrificarl[oa]|farl[oa] morire)', ''], ['gia (?=(?:sotto|a meta|mort[oa]|usat[oa]|in campo))', ''],
    ['(?:io )?(?:gioc\\w*) (?:aggressiv\\w*|d attacco|offensiv\\w*)(?= ,|$)', ''], ['(?:gli|i) altri (?:due|2|@n\\d+) (?:rest\\w*|stanno|riman\\w*) (?:fuori|a casa)', ''], ['(?:, )?(?:altrimenti|sennò|senno|se no)(?: sotto (?:la )?@o\\d+)? (?:ci|mi|vi) [a-z]+(?: (?:via|male|tutti|fuori))?(?= ,|$)', ''],
    ['(?:è|va) (?:a terra|al tappeto|fuori gioco|all altro mondo)', 'è morto'], ['prima fuori (?=' + F_ + ')', 'prima '], ['(?:nel|in|sul) (?:retro|retrovia|retroguardia)', 'dietro'],
    ['va (?:buttat[oa] giu|fatt[oa] fuori|mess[oa] ko|tirat[oa] giu|mandat[oa] ko)', 'va eliminato'], ['(' + MARK_ + ' (?:vedi |vedo |ci sono |c è )?' + F_ + ')(?: insieme)? (?:in|di|come) lead', '$1 in campo'],
    ['(?:doppi[oa]|raddoppi\\w*|focus|focussa\\w*|concentra\\w*)(?: subito)?(?: tutto)? su (' + F_ + ')', 'attacca $1'], ['(protegg\\w* ' + P_ + ') (?:da|dal|dalla|dai) ' + M_, '$1'],
    ['(?:fai|fa|far|fare|faccio) (?:uscire|scappare) (' + P_ + ') con (' + M_ + ')', '$1 usa $2'], ['(?:fallo|falla|farlo|farla|lo faccio|la faccio) (?:uscire|scappare) con (' + M_ + ')', 'usa $1'],
    ['(?:voglio|uso|tengo|scelgo) (' + P_ + ') come (?:la )?(?:win condition|win con|wincon|closer|condizione di vittoria)', (m, p) => 'conserva ' + mons_(p, 0) + ' per il finale'],
    ['(?:tieni|tenere|tengo|lascia|lascio|teniamo) (' + P_ + ')(?: (?:dietro|in panchina|in back))? per (?:il finale|la fine|il lategame|il late)', (m, p) => 'conserva ' + mons_(p, 0) + ' per il finale'],
    ['(' + F1 + ')(?: ,)? lascial[oa] a (' + PL_ + ')', (m, f, p) => 'elimina! ' + mons_(f, 1) + ' con ' + mons_(p, 0)],
    ['(' + F1 + ')(?: ,)? (?:lo|la) (' + HIT_ + ') con (' + M_ + ') (?:di|del|dello) (' + P_ + ')', (m, f, h, v, p) => mons_(p, 0) + ' usa ' + v.match(/@v\d+/)[0] + ' su ' + mons_(f, 1)],
    ['(' + M_ + ' (?:su|sul|contro) ' + F1 + ')(?: ,)? (?:appena|quando|ogni volta che) (?:entra|arriva|scende|compare|rientra)(?: in campo)?(?= ,|$)', '$1'],
    ['(non (?:deve )?us\\w*(?: mai)? ' + M_ + ' (?:su|contro) )(' + F1 + ')(?: ,)? (?:meglio|solo|ma|usa|piuttosto) (' + M_ + ')(?= ,|$)', '$1$2 , usa $3 su $2'],
    // who stays home, who comes along
    ['(?:lasc\\w*|teng\\w*|tien\\w*|terr\\w*|rest\\w*) fuori (' + PL_ + ')', 'non portare $1'],
    ['(' + PL_ + ')(?: ,)? (?:rest\\w*|riman\\w*|stanno|sta|(?:lo|la|li|le) lasci\\w*|(?:lo|la|li|le) teng\\w*) fuori(?: dai (?:quattro|4|@n\\d+))?(?= ?$| ,)', 'non portare $1'],
    ['(' + PL_ + ')(?: ,)? (?:li|lo|la|le) port(?:o|i|iamo|are)(?: (?:entrambi|entrambe|tutti|sempre|comunque|sicuro))*(?= ,|$)', 'porta $1'],
    ['(?:puo|possono)(?: (?:pure|anche|tranquillamente))* (?:essere sacrificat[oaie]|sacrificarsi)', 'sacrificabile'],
    ['(' + P_ + ')(?: ,)? (?:tienil[oa]|lo tengo|la tengo|va tenut[oa]|conserval[oa])(?: (?:buon[oa]|da parte|in caldo|pronto|pronta))? per (' + F1 + ')(?= ,|$)', (m, p, f) => 'conserva ' + mons_(p, 0) + ' finche non entra ' + mons_(f, 1)],
    ['(' + P_ + ') non deve (?:morire|cadere|andare ko) prima di (' + F1 + ')', (m, p, f) => 'conserva ' + mons_(p, 0) + ' finche ' + mons_(f, 1) + ' è vivo'],
    ['(' + P_ + ')(?: ,)? (?:lo|la) (?:uso|usiamo|tengo|porto|sfrutto)(?: (?:solo|soltanto|apposta|principalmente))? (?:per|contro) (' + F_ + ')(?= ,|$)', (m, p, f) => 'elimina! ' + mons_(f, 1) + ' con ' + mons_(p, 0)],
    ['^(' + P_ + ') al posto di', 'metti $1 al posto di'],
    // the Mega, who gets it
    ['(?:mett\\w*|us[aoi]|do|dai|fai|faccio) la mega (?=su|a |ad |al )', 'mega '], ['(?:la )?mega(?: ,)? la (?:fa|prende|usa|merita) (' + P_ + ')', (m, p) => 'megaevolvi ' + mons_(p, 0)],
    ['mega (?:su|a|ad|al) (' + P_ + ')(?: ,)?(?: e| ma)? (?:non|mai|no) (?:su|a|ad|al) (' + P_ + ')', (m, p, q) => 'megaevolvi ' + mons_(p, 0) + ' , non megaevolvere ' + mons_(q, 0)],
    ['(?:il )?(?:ruolo|compito|lavoro) (?:di|del|dello) (' + P_ + ') (?:è|sara)(?: quello di| di)? ' + HIT_ + ' (' + F_ + ')', (m, p, f) => 'elimina! ' + mons_(f, 1) + ' con ' + mons_(p, 0)],
    // against him, beside mine
    ['contro (' + F_ + ') in campo(?: ,)? (?:voglio|metto|serve|servono|vorrei|uso) (' + PL_ + ')', (m, f, p) => 'metti ' + mons_(p, 0) + ' quando ' + mons_(f, 1) + ' in campo'],
    ['^contro (' + F_ + ')(?: in campo)?(?: ,)? (?=' + P_ + ' (?:usa|spamma|fa|megaevolve|si|@v|attacca|resta|esce))', 'quando $1 in campo , '],
    ['(' + MARK_ + ') (?:di fianco|a fianco|accanto|vicino|di lato)(?: (?:c è|ho|hai|ha|ci sono|sta))? (' + P_ + '(?: (?:o|e) ' + P_ + ')*)', (m, k, p) => k + ' ' + p.replace(/#\d/g, '').replace(/@[ac]\d+/g, x => x + '#0') + ' in campo'],
    ['(' + MARK_ + ') (' + F_ + ') (?:sia partit\\w*|è partit\\w*|sono partit\\w*|parte|partono)(?: (?:in|di|da|come) lead)', '$1 $2 in campo'],
    ['((?:a|ad|su|sul|contro) ' + F1 + ')(?: ,)? se (?:è|c è|sta)(?: ancora)? in campo(?= ,|$)', '$1'],
    ['(' + MARK_ + ') (?:rimane|resta|è rimasto) (?:solo|soltanto) (' + F1 + ')(?: ,)? (?:lo|la) [a-z]+(?: via| giu| fuori)? con (' + M_ + ')', '$1 rimane solo $2 , usa $3 su $2'],
    // this move, never that one
    ['(?:non(?: [a-z]+)?(?: mai)?|mai) (' + M_ + ') prima di (?:(?:un|una|il|aver usato|aver fatto) )?(@v\\d+)', 'usa $1 dopo aver usato $2'],
    ['(' + M_ + ')((?: [a-z]+)*? su ' + F_ + ')(?: ,)?(?: e| ma)? (?:mai|non) su (' + F_ + ')', '$1$2 , non usare $1 su $3'],
    ['(' + M_ + ')(?: ,)? appena (?:entrat[oa]|entra|arriva|rientra)(?: in campo)?(?= ,|$)', '$1'],
    ['(?:rallent\\w*|disturb\\w*|rompere le scatole|dare fastidio|dar fastidio|accumul\\w*)(?: (?:con|di))? (?=' + M_ + ')', 'usa '],
    ['(quando|appena|se) (?:il |la )?(?:(?:loro|suo|sua) (@v\\d+)|(@v\\d+) (?:suo|loro|avversari[oa])) (?:finisce|scade|termina)', (m, k, v, w) => k + ' finisce ' + (v || w) + ' suo ,', 'fx'],
    // to click a move
    ['(?:va|vai|vado|andare|vada) (?:di|con|a) (?=' + M_ + ')', 'usa '],
    ['(?:(?:parte|inizia|comincia|va|vai|parti|inizi|cominci|si mette) a )?(?:sparare|spara|spari|sparo|spammare|cliccare|tirare|tira|tiri|tiro|molla|sgancia|piazza|piazzare|butta|sbatte|lanciare) (?=(?:un |una )?' + M_ + ')', 'usa '],
    ['(?:da|dai|do|dare|fa|dà) (?:la|una|un|il)? ?(?:botta|colpo|bella botta|colpetto) (?:di|con) (' + M_ + ') (?:a|ad|su) (?=' + F_ + ')', 'usa $1 su '],
    ['(?:fakea|fakeare|fakeo|fakei|fakeiamo) (?=' + F_ + ')', 'usa !mv:fakeout su '],
    ['dopo (due|tre|@n\\d+) (@v\\d+)', (m, n, v, T) => { const k = n === 'due' ? 2 : n === 'tre' ? 3 : T(n); return k > 1 && k < 5 ? 'dopo aver usato ' + v + '#n' + k : null; }],
    ['^dopo (' + M_ + ')(?: ,)? (?=' + P_ + ')', 'dopo aver usato $1 , ', 'nofx'],
    ['(attacca\\w*)(?: ,)? invece di (?:usare |fare )?' + M_, '$1'],
    ['(?:la|il) (?:second[oa]|terz[oa]|quart[oa]) (?:è|e) (?=' + F_ + ')', 'poi attacca '],
    // words that add nothing
    ['(?:il piu a lungo possibile|piu a lungo possibile|il piu possibile|piu possibile|il prima possibile|prima possibile|piu presto possibile|al piu presto|quanto prima|se possibile|se riesc[oi]|se riusciamo|possibilmente|preferibilmente|in generale|di solito|secondo me|di base|diciamo(?: che)?|praticamente|ovviamente|chiaramente|sicuramente|assolutamente|tranquillamente|semplicemente|magari|raga|bro|ok|okay|a manetta|in sicurezza|a tutti i costi|per bene|un attimo|a quel punto|a questo punto|da li|nel frattempo|in pratica)(?= |$)', ''],
    ['^(?:allora|quindi|poi|e|io|direi|ciao)(?: ,)? (?=\\S)', ''],
    ['(?:direi|penso|credo|pensavo|conviene|bisogna|occorre|meglio|l idea è|il piano è|la strategia è|l obiettivo è|il mio obiettivo è|mi piacerebbe|preferisco|preferirei|cerca|cerco|cercare|cerchiamo|prova|provo|provare|proviamo|ricorda|ricordati|ho intenzione)(?: (?:di|a|che|quello di))(?= )', ''],
    ['(?:voglio|vorrei|vogliamo) che(?= )', 'voglio'],
    ['(?:boh|mah|ragazzi|comunque|beh|cioe|insomma|ecco|vabbe|dai|forza|perfetto|bene|nulla|qui|qua)(?= |$)', ''],
    ['(?:il|la|l)? ?(?:mio |mia )?(?:piano|strategia|idea|gameplan) (?:è|e) (?:semplice|chiaro|chiara|questo|questa|facile)', ''],
    ['(?:,|e)? ?senza (?:pensarci(?: due volte| troppo)?|aspettare(?: niente| nulla| altro)?|esitare|esitazione|esitazioni|paura|problemi|dubbi|pieta|fretta)', ''],
    ['(?:,|e)? ?(?:non ci si ferma(?: piu)?|e basta|si vede|vediamo|poi vediamo|poi si vede|vedere (?:cosa|che) (?:fa|succede)(?: lui)?|vediamo (?:cosa|che) (?:fa|succede)(?: lui)?|(?:non|nn) (?:mi |ci )?serve(?: a (?:niente|nulla))?|pazienza|non importa|fa niente)(?= ,|$)', ''],
    ['(?:,|e)* ?(?:poi )(?:tutto )?(?:il resto|gli altri|tutti gli altri|i restanti)(?= ,|$)', ''],
    ['(?:se|quando) (?:vedo|vedi|vediamo|noto|noti|capisco|capisci) che', 'quando'],
    ['(?:preferisco|preferirei|meglio) (?=' + P_ + '(?:$| ,| e ))', 'porta '],
    ['(?:preferisco|preferirei|conviene|bisogna|occorre|meglio|direi|devo|penso)(?= )', ''],
    ['almeno una volta', ''], ['e (?:finire|chiudere|vincere) (?:la partita|il game)(?= ,|$)', ''], ['si gioca \\w+(?: ,)?', ''], ['(?:, )?altrimenti (?:si aspetta|aspetta|aspetto|no|niente|nulla|resta cosi)(?= ,|$)', ''],
    ['forse (?=(?:conviene|è meglio|meglio))', ''], ['piu (?:avanti|tardi)(?= (?:, )?(?:quando|se|appena|dopo)(?: |$))', ''], ['mi sento(?: piu)? \\w+(?: e)?', ','],
    ['(?:arriva\\w*|arrivare|salire|sali|vai|andare) (?:a|ad)(?: almeno)? (?=(?:due|tre|doppi[oa]|un paio di|@n\\d+) @v)', 'usa '],
    ['almeno (?=(?:due|tre|un paio|@n\\d+) )', ''], ['un paio di(?= @v)', 'due'],
    ['(?:di mezzo|dalle scatole|dalle palle|dai piedi)', ''], ['(?:prima|per prim[oa]) (?:degli altri|di tutti|di tutto|del resto)', 'subito'],
    ['smett\\w* di (?:settare|setuppare|potenziarsi|boostarsi)(?: e)?', ''],
    // the moment: before, after, on the turn when
    ['prima di (?:aver|avere) (?:usato|fatto|messo|preso)', 'finche non ha usato'],
    ['(@v\\d+(?: volte)?)(?: ,)? prima di (?:attaccare|colpire|iniziare ad attaccare|picchiare|spingere|menare) con (@v\\d+)', '$1 , poi usa $2'],
    ['(@v\\d+)(?: ,)? prima di (?:attaccare|colpire|iniziare ad attaccare|picchiare|spingere|menare)', '$1 , poi attacca'],
    ['dopo (?:il|la) (second[oa]|terz[oa]) (@v\\d+)', (m, n, v) => 'dopo aver usato ' + v + (n[0] === 's' ? '#n2' : '#n3')],
    ['(?:nel |al |il )?turno in cui (' + F_ + ') (?:entra|è|arriva)(?: in campo)?', 'quando $1 in campo ,'],
    ['(' + HIT_ + ' )(' + F_ + ')(?: ,)? prima di (?:mandare dentro|mandare in campo|mandare|far entrare|mettere dentro|mettere in campo|mettere|portare dentro) (' + P_ + ')', (m, h, f, p) => 'elimina ' + mons_(f, 1) + ' , metti ' + mons_(p, 0) + ' quando ' + mons_(f, 1) + ' è morto'],
    ['(' + MARK_ + ') (' + F1 + ') (?:va via|se ne va|lascia il campo)(?: o (?:muore|cade|va ko))?', '$1 $2 non è in campo ,'],
    // how many are left
    ['(' + MARK_ + ') (?:(?:lui|l avversario) )?(?:(?:gli )?(?:rest\\w*|riman\\w*|sono rimasti|è rimasto|ha)) (?:solo|soltanto|solo piu) (' + F_ + ')(?: in campo| vivi| vivo)?', (m, k, f) => k + ' !left:' + (f.match(/@[abc]\d+/g) || []).map(x => x.slice(2)).join(':')],
    ['(' + MARK_ + ') (?:(?:a )?(?:lui|l avversario) )?(?:(?:gli )?(?:resta|rimane|è rimasto|ha|manca)) (?:un solo|solo un|solo uno|un ultimo|l ultimo|uno solo|un unico)(?: (?:avversario|pokemon|nemico|suo pokemon|dei suoi))*(?: all avversario| a lui)?', '$1 !lost:3'],
    ['(' + MARK_ + ') (?:(?:lui|l avversario|gli|a lui) )?(?:restano|rimangono|mancano|sono rimasti|ha|ha ancora)(?: (?:solo|in|solo in|soltanto))? (due|tre)(?: (?:pokemon|avversari|nemici|suoi))*(?: all avversario| a lui)?(?= |$)', (m, k, n) => k + ' !lost:' + (n === 'due' ? 2 : 1)],
    // his Tailwind
    ['(?:con|sotto|quando c è|se c è|finche c è|col|quando ha|se ha)(?: (?:il|la|un))? (@v\\d+) (?:avversari[oa]|nemic[oa]|su[oa]|di lui|loro)(?: (?:attiv[oa]|in campo|su))?(?: ,)?', 'quando $1 suo è attivo ,', 'fx'],
    // who starts
    ['(?:come|in|da|di) (?:lead|coppia iniziale|partenza|apertura)(?: (?:metto|metti|ho|uso|porto|voglio|scelgo|prendo|faccio|mando|ci sono|ci metto|userei|metterei))+(?= )', 'lead'],
    ['(?:la|il)? ?(?:mia |mio )?lead (?:è|e|sono|sara|saranno)(?= )', 'lead'],
    ['(?:dietro|in back|in panchina|in panca|nelle retrovie|come back|in riserva|come riserve|come riserva|nel back|da dietro)(?: (?:metto|metti|ho|uso|porto|voglio|tengo|tieni|lascio|lascia|ci sono|ci metto|ci tengo|teniamo|mettiamo|stanno|sta|resta|restano|rimangono))+(?= )', 'dietro'],
    ['(?<=^|, )(?:davanti)(?: (?:metto|metti|ho|uso|porto|voglio|ci sono|ci metto|mettiamo))+(?= )', 'lead'],
    ['(?:i|gli)? ?(?:miei )?(?:quattro|@n\\d+)(?: (?:pokemon|da portare|scelti|che porto))*(?: (?:sono|saranno))(?= )', 'porta'],
    ['lead(?: (?:metto|metti|ho|uso|porto|voglio|scelgo|prendo|faccio|mando|ci sono|ci metto))+(?= )', 'lead'],
    ['(?:io )?(?:metto|metti|ho|porto|voglio|mando|mettiamo|uso) (' + P_ + '(?: e| ,)* ' + P_ + ') (?:davanti|in lead|in campo subito)', 'lead $1'],
    ['(?:gli|i) altri (?:due|2|@n\\d+)?(?: )?(?=(?:dietro|in back|in panchina|sono|stanno))', ''],
    ['^(' + P_ + '(?: e| ,)* ' + P_ + ') (?:davanti|in lead|lead)(?: ,| e)? (' + P_ + '(?: e| ,)* ' + P_ + ') (?:dietro|in back|back|in panchina)', 'lead $1 , dietro $2'],
    ['(?:(?:lo|la|li|le) )?(?:lascio|lascia|lasciamo|lasci|tengo|tieni|resta|rimane|sta|restano)(?: (?:pure|a))* casa', 'a casa'],
    ['(?:rest\\w*|rimane|sta) normale', 'non megaevolve'],
    ['non (?:lo|la) (?:espong\\w*|esporre|rischi\\w*|spreco|sprecare|butto|brucio|bruciare)(?: (?:early|subito|troppo|presto|via|all inizio|nei primi turni))*', 'tienila per il finale'],
    ['supporto con (?=' + P_ + ')', 'porta '],
    // setup
    ['(?:si |mi |lo |la )?(?:potenzi\\w*|boost\\w*|caric\\w*|set+upp?\\w*|(?:fa|fai|fare|faccio) (?:il |un )?set+up)(?: (?:con|di|usando))? (?=' + M_ + ')', 'usa '],
    ['(?:si |mi |lo |la )?(?:potenzi\\w*|boosta\\w*|(?:fa|fai|fare|faccio) (?:il |un )?(?:set+up|boost))', 'setuppa'],
    // Mega
    ['(?:si )?(?:prende|fa|usa|tiene|avra|ha) la mega', 'megaevolve'], ['si (?=megaevolv)', ''],
    ['((?:mega|megaevolv\\w*) ' + P_ + '|' + P_ + ' (?:mega|megaevolv\\w*))(?: ,)? (?:appena|quando) (?:entra|rientra|torna|è|arriva)(?: dentro| in campo)?(?= ,|$)', '$1'],
    ['(?:la )?mega(?:evoluzione)?(?: (?:la|le))?(?: (?:faccio|fai|fa|uso|usa|do|dai|va|tengo|metto|facciamo|usiamo|la))*(?: (?:su|sul|a|al|allo|per|con|di|è|sara|sullo))+ (' + P_ + ')', (m, p) => 'megaevolvi ' + mons_(p, 0)],
    ['(megaevolv\\w*|mega) (' + P_ + ')(?: ,)?(?: e| ma)? (?:non|mai|no) (' + P_ + ')', (m, v, p, q) => 'megaevolvi ' + mons_(p, 0) + ' , non megaevolvere ' + mons_(q, 0)],
    ['(?:gioca|resta|rimane|sta|rimanere|restare|tieni|tengo) (?:in |come )?(?:forma )?base(?= )', 'resta in forma base'],
    ['(' + MARK_ + ') (?:lui|l avversario|il nemico) (?:parte|apre|inizia|comincia|leada|starta) con (' + F_ + ')', '$1 $2 in campo'],
    ['(' + MARK_ + ') (?:partono con|partono|leadano|aprono con|iniziano con|leada|hanno in lead) (' + F_ + ')', '$1 $2 in campo'],
    ['^con (' + F_ + ')(?: insieme)? (?:in campo|davanti)(?: insieme)?(?: ,)?', 'quando $1 in campo ,'],
    ['(?:in faccia|addosso) (?:a|ad|al|allo) (?=' + F_ + ')', 'su '], ['(?:vai|andate|andiamo|vado|va|andare|vanno) su (' + F_ + ')', 'attacca $1'],
    ['(?:appena|quando) (?:si fa vedere|mette il naso fuori|si presenta|lo vedi|lo vedo)(?= ,|$)', 'subito'],
    ['(' + P_ + ') (?:deve|puo|vuole|voglio che)? ?(?:stare|essere|sta) in campo', (m, p) => 'metti ' + mons_(p, 0)],
    ['(?:mai|non)(?: (?:devi|deve|bisogna))? (?:lasciare|lascio|lasciamo|lascia|tenere|tengo) (' + P_ + ') (?:davanti|contro|in campo con|in campo contro|di fronte)(?: (?:a|ad|al))? (' + F_ + ')', (m, p, f) => 'togli ' + mons_(p, 0) + ' quando ' + mons_(f, 1).replace(/ e /g, ' o ') + ' in campo'],
    ['(?:evit\\w*|non)(?: (?:di|voglio|devo|far|fare))* (?:perdere|sacrificare|morire|perdo|rischiare) (' + P_ + ')(?: (?:nei primi turni|subito|presto|all inizio|troppo presto|per niente))?', (m, p) => 'conserva ' + mons_(p, 0)],
    ['(' + P_ + ') (?:arriva|entra|viene) (?:dopo|alla fine|piu avanti|tardi|per ultim[oa]) (?:a|per) (?:ripulire|pulire|chiudere|finire)(?: (?:la partita|il game|tutto))?(?: con ' + M_ + ')?', (m, p) => 'conserva ' + mons_(p, 0) + ' per il finale'],
    ['(?:blocc\\w*|ferm\\w*|colpi\\w*|flinch\\w*|rallent\\w*) (?:qualcuno|uno|uno dei due|un avversario|chi capita|chiunque) con (' + M_ + ')', 'usa $1'],
    ['(' + M_ + ') (?:va|deve essere|viene) (?:usat[oa]|tirat[oa]|mess[oa]|fatt[oa]|lanciat[oa]|settat[oa]|cliccat[oa])', 'usa $1'],
    ['(' + M_ + ') si (?:usa|fa|mette|clicca|lancia)', 'usa $1'],
    // his Pokemon that shows up, his move that I wait for
    ['(' + MARK_ + ')(?: (?:lui|l avversario|mi|ti|gli|ci))* (?:manda|mandano|mette|mettono|butta|tira|fa entrare|fa uscire|schiera|cambia in|switcha in)(?: (?:dentro|in campo|fuori))? (' + F_ + ')(?: (?:dentro|in campo|fuori))?', (m, k, f) => k + ' ' + f.replace(/ (?:con|su|contro|di|a|per) /g, ' ') + ' in campo'],
    ['(' + MARK_ + ')(?: (?:mi|ti|ci|gli))* (?:vedi|vedo|vediamo|si vede|si vedono|ho davanti|hai davanti|ho di fronte|trovi|trovo|incontri|incontro|affronto|affronti)(?: davanti)? (' + F_ + ')(?: (?:in campo|davanti|di fronte))?', (m, k, f) => k + ' ' + f + ' in campo'],
    ['(' + MARK_ + ')(?: (?:mi|ti|ci|gli))* ' + SEE_ + '(?: (?:in campo|fuori|dentro))? (' + F_ + ')', (m, k, f) => k + ' ' + f + ' in campo'],
    ['(' + MARK_ + ') (' + F_ + ')(?: (?:mi|ti|ci|gli))* ' + SEE_ + '(?! (?:a|al|sotto|sopra|ko) )(?: (?:in campo|fuori|dentro))?(?= |$)', (m, k, f) => k + ' ' + f + ' in campo'],
    // who dies, whoever it is
    ['(?:muore|cade|perdo|perdi|va giu|va ko|schiatta|crepa|finisce ko|mi muore|mi cade) (?:qualcuno|uno|qualcun altro|qualche pokemon|un (?:mio |altro )?(?:pokemon|compagno)|uno (?:dei|di) (?:miei|due|loro)|il (?:compagno|partner|primo))(?: (?:pokemon|dei miei|dei due|in campo|dei miei pokemon|mio))*', 'cade uno dei miei'],
    // safe or not
    ['(?:è|sta|si sente|sara) (?:tranquill[oa]|libero|libera|al sicuro|safe|coperto|coperta)|(?:ha|c è|hai|ho) (?:spazio|via libera|campo libero|un turno libero|turno libero)|non ha pressione|non (?:lo|la) minaccia(?:no)?(?: nessuno)?|nessuno (?:lo|la) minaccia', 'non è minacciato'],
    ['(?:è|sta|si trova) (?:in difficolta|a rischio|messo male|messa male|sotto pressione|sotto tiro)|sta per (?:morire|cadere|andare ko|crepare)|puo (?:morire|cadere)|rischia (?:grosso|il ko|la vita|la morte|un ko)|(?:lo|la) minacciano|(?:lo|la) possono (?:uccidere|ammazzare)', 'è minacciato'],
    // in the four, to come in
    ['(?:voglio|vorrei|serve|mi serve|ci vuole)(?: (?:avere|vedere|mettere))? (' + P_ + ') (?:in campo|dentro)', (m, p) => 'metti ' + mons_(p, 0)],
    ['(?:butta|butto|manda|mando|tira|porta|porto|sbatti|chiama|spedisci) dentro (' + P_ + ')', (m, p) => 'metti ' + mons_(p, 0)],
    ['(?:fai|faccio|fa|far|fare|facciamo) (?:il )?(?:cambio|switch) (?:su|in|con|a) (' + P_ + ')', (m, p) => 'metti ' + mons_(p, 0)],
    ['(?:entra|entrare|entri|dentro|cambio|cambia|switch|switcha)(?: (?:su|in|con))? (' + P_ + ') (?:per (?:assorbire|prendere|parare|tankare|reggere)|su|sul|sull|contro) (' + M_ + ')(?: (?:di|del|dello) ' + F1 + ')?', (m, p, v) => 'metti ' + mons_(p, 0) + ' quando ' + v.match(/@v\d+/)[0] + '#h in campo'],
    ['(' + P_ + ') (?:entra|entri|deve entrare|puo entrare|dentro)(?: (?:per (?:assorbire|prendere|parare|tankare|reggere)|su|sul|sull|contro)) (' + M_ + ')(?: (?:di|del|dello) ' + F1 + ')?', (m, p, v) => 'metti ' + mons_(p, 0) + ' quando ' + v.match(/@v\d+/)[0] + '#h in campo'],
    ['(' + P_ + ') (?:entra|entri|deve entrare|puo entrare|dentro|va dentro) (?:contro|su|sul|davanti a) (' + F_ + ')', (m, p, f) => 'metti ' + mons_(p, 0) + ' quando ' + mons_(f, 1).replace(/ e /g, ' o ') + ' in campo'],
    ['(?:entra|entri|metti|fai entrare|faccio entrare|metto|mando|manda) (' + P_ + ')(?: dentro| in campo)? (?:contro|su|sul|davanti a) (' + F_ + ')', (m, p, f) => 'metti ' + mons_(p, 0) + ' quando ' + mons_(f, 1).replace(/ e /g, ' o ') + ' in campo'],
    ['(' + P_ + ')(?: (?:deve|puo|mi|serve|serve per|serve a|per))* (?:assorb\\w*|tank\\w*|par[ao]\\w*|si prende|prende)(?: (?:il|lo|la|l|gli|le|i))? (' + M_ + ')(?: (?:di|del|dello) ' + F1 + ')?', (m, p, v) => 'metti ' + mons_(p, 0) + ' quando ' + v.match(/@v\d+/)[0] + '#h in campo'],
    ['(' + MARK_ + ') (?:sta per |vuole |prova a )?(' + F1 + ') (?:usa|fa|clicca|lancia|carica|prova|usare|fare) ' + M_ + '(?= ?$| ,| ' + P_ + '| fai| metti| entra| faccio| metto| dentro| mando| manda)', '$1 $2 in campo ,', 'entry'],
    ['contro (' + F_ + ')(?: ,)? (?:mando|metto|metti|manda|butto|butta|entra|faccio entrare|fai entrare|dentro)(?: dentro| in campo)? (' + P_ + ')', (m, f, p) => 'metti ' + mons_(p, 0) + ' quando ' + mons_(f, 1).replace(/ e /g, ' o ') + ' in campo'],
    ['(?:(lo|la) )(?:tiro fuori|tolgo|ritiro|levo|faccio uscire|richiamo|tiro via)(?: e| ,| per) (?:metto|mando|entra|butto dentro|faccio entrare|metto dentro|mettere) (' + P_ + ')', (m, l, p) => 'cambialo con ' + mons_(p, 0)],
    ['(?:scappare|andar via|andare via|tornare indietro)', 'uscire'],
    ['(@v\\d+)(?: e)? (?:lascia|lascio|cede|fa) (?:il )?posto a (' + P_ + ')', (m, v, p) => v + ' , entra ' + mons_(p, 0), 'pivot'],
    ['(@v\\d+) (?:su|verso|in|per|dentro) (@a\\d+)', '$1 , entra $2', 'pivot'],
    // out with a move that switches
    ['(' + P_ + ') (?:esce|esco|cambia|switcha|pivota|va via|se ne va|si ritira)(?: (?:con|usando|di|facendo)) (' + M_ + ')', (m, p, v) => mons_(p, 0) + ' usa ' + v],
    ['(@v\\d+)(?: (?:di|con) (' + P_ + '))?(?: ,)?(?: e| per| cosi)? (?:far |fai |fa |faccio |poi )?(?:entrare|entra|portare dentro|mettere dentro|mettere|dentro|metti|porta dentro|porti dentro) (' + P_ + ')', (m, v, p, q) => v + (p ? ' con ' + mons_(p, 0) : '') + ' , entra ' + mons_(q, 0), 'pivot'],
    // a move that is put up again; after Tailwind, with Tailwind up
    ['(quando|appena|se) (?:finisce|scade|termina|cade|se ne va) (?:il |la )?(@v\\d+)(?: ,)? (?:(' + P_ + ') )?(?:(?:lo|la) )?(?:rimett\\w*|rifa\\w*|riusa\\w*|riusal[oa]|rilanci\\w*|ripet\\w*|risett\\w*|rifacci\\w*)(?: (?:con|di) (' + P_ + '))?', (m, k, v, p, q) => 'usa ' + v + (p || q ? ' con ' + mons_(p || q, 0) : '') + ' quando finisce'],
    ['(' + P_ + ') (?:aspetta|attende) (?:il |la |che (?:ci sia|entri|parta) (?:il |la )?)?(@v\\d+)(?: ,)?(?: e poi| e| poi| per| prima di)?', (m, p, v) => 'quando ' + v + ' è attivo , ' + mons_(p, 0) + ' ', 'fx'],
    ['(?:dopo|passato|una volta (?:messo|messa|usato|su)|appena (?:messo|è su|parte|è attivo)|con|sotto)(?: (?:il|la|aver messo|che (?:hai|ho) messo))* (@v\\d+)(?: (?:attivo|attiva|su|in campo|messo))?(?: ,)?(?= (?:' + HIT_ + '|' + P_ + '|@v|entra|metti|metto|fai|faccio|dentro))', (m, v) => 'quando ' + v + ' è attivo ,', 'fx'],
    // to leave alone
    ['(?:lascia(?:mo|re|te)? (?:stare|perdere)|lascial[oa] (?:stare|perdere)|ignor\\w+|dimentic\\w+|sorvola su|non (?:toccare|tocca|considerare|considera|pensare a|perdere tempo (?:con|su|contro|dietro a)|sprecare \\w+ (?:su|contro|con)|spreca \\w+ (?:su|contro)|preoccuparti di|guardare)|(?:evita|evitare|evito) (?:di )?(?:attaccare|colpire|toccare)?) (' + F_ + ')', (m, f) => 'non attaccare ' + mons_(f, 1)],
    ['(' + F_ + ')(?: ,)? (?:lascial[oa]|lasciatel[oa]|lasciamol[oa]|lasciali|(?:lo|la|li) (?:lascio|lascia|lasciamo|lasci|ignoro|ignori|ignoriamo)) ?(?:stare|perdere|li|vivo)?(?= ,|$)', (m, f) => 'non attaccare ' + mons_(f, 1)],
    // who closes the game
    ['(' + PL_ + ')(?: (?:lo|la|me lo|me la))?(?: (?:deve|dovra|puo|serve|serve per|serve a|tengo per|voglio|usiamo per|uso per|tieni per|per|è quello che|è il pokemon che))* (?:chiud\\w*|puli\\w*|finire|finisce|vincere)(?: (?:la partita|il game|il match|la|il lategame|tutto|alla fine|nel finale|lui|lei))+', (m, p) => 'conserva ' + mons_(p, 0) + ' per il finale'],
    ['(' + PL_ + ')(?: (?:deve|devono|dovra))? (?:chiude|chiudono|chiudere)(?= ,|$)', (m, p) => 'conserva ' + mons_(p, 0) + ' per il finale'],
    ['(?:chiud\\w*|puli\\w*|vinc\\w*|finisc\\w*)(?: (?:la partita|il game|il match|tutto))? con (' + P_ + ')', (m, p) => 'conserva ' + mons_(p, 0) + ' per il finale'],
    ['(' + P_ + ') (?:è|e|sara|fa da)(?: (?:la|il|una|un|mia|mio))* (?:late game |lategame |endgame )?(?:win condition|win con|wincon|wincondition|condizione di vittoria|closer|cleaner|sweeper|chiusura)', (m, p) => 'conserva ' + mons_(p, 0) + ' per il finale'],
    ['(?:la|il|una|un)?(?: ?(?:mia|mio))? ?(?:win condition|win con|wincon|wincondition|condizione di vittoria|closer) (?:è|e|sara) (' + P_ + ')', (m, p) => 'conserva ' + mons_(p, 0) + ' per il finale'],
    // the threats a Pokemon takes care of
    ['(' + PL_ + ')(?: (?:mi|ci|si|lo|la|deve|devono|puo|va|dovra|è|sara|usato|usata|tenuto|tenuta|uso|usiamo|porto|tengo|solo|soprattutto|principalmente|apposta|fa))* (?:serv\\w*|bene|benissimo|bene|fatto|utile|ottimo|perfetto|forte|fondamentale|risposta|la risposta|la mia risposta|check|counter|il check|il counter|gestisc\\w*|gestire|occup\\w*|pens\\w*|risolv\\w*|batt\\w*|affront\\w*|conten\\w*|tien\\w* a bada|marc\\w*|minacci\\w*|counter\\w*|checka\\w*|ferm\\w*|blocc\\w*|si mangia|mangia|distrugg\\w*|asfalta)(?: (?:per|contro|a|ad|di|da|del|dello|su|sul|ai|il problema|gestire|battere|eliminare|togliere|fermare|uccidere|affrontare|abbattere|risolvere|bloccare|colpire|attaccare|buttare giu|fare fuori|far fuori))* (' + F_ + ')(?! (?:di|del|dello|a|contro|per|su) ' + ART_ + '@)', (m, p, f) => 'elimina! ' + mons_(f, 1) + ' con ' + mons_(p, 0), 'role'],
    ['(?<=^|, )(' + P_ + ') (?:per|contro) (' + F_ + ')(?= ,|$)', (m, p, f) => 'elimina! ' + mons_(f, 1) + ' con ' + mons_(p, 0)],
    ['(?:uso|usa|usiamo|usare|gioca|gioco|sfrutta|sfrutto|metti|serve|mi serve|ci vuole|porto|abbiamo|ho) (' + P_ + ')(?: (?:per|contro|come|risposta|a|ad|di|gestire|battere|eliminare|togliere|fermare|uccidere|affrontare|abbattere|risolvere|bloccare|colpire|attaccare|buttare giu|fare fuori|far fuori)){1,4} (' + F_ + ')', (m, p, f) => 'elimina! ' + mons_(f, 1) + ' con ' + mons_(p, 0), 'role'],
    ['(?:contro|per|per (?:gestire|battere|eliminare|togliere|fermare|uccidere|affrontare|abbattere|risolvere|bloccare|colpire|buttare giu|fare fuori|far fuori)) (' + F_ + ')(?: ,)?(?: (?:uso|usa|usiamo|gioco|gioca|serve|mi serve|c è|ci pensa|ho|abbiamo|sfrutto|ci vuole|tengo|conto su|punto su|va bene|vai con|vai di|direi|metto|metti))+ (' + P_ + ')(?= ,| e |$)', (m, f, p) => 'elimina! ' + mons_(f, 1) + ' con ' + mons_(p, 0)],
    ['(?:a|ad|al|allo|di|del|dello) (' + F_ + ')(?: ,)? (?:ci pensa|ci pensera|si occupa|se ne occupa|si occupera) (' + P_ + ')', (m, f, p) => 'elimina! ' + mons_(f, 1) + ' con ' + mons_(p, 0)],
    ['(' + F_ + ')(?: ,)? (?:(?:lo|la|li|le|l|me lo|me la) )(?:deve |fa |faccio |voglio |puo )?(?:elimin\\w*|gestisc\\w*|gestire|batt\\w*|togli\\w*|uccid\\w*|ammazz\\w*|attacc\\w*|colpi\\w*|ferm\\w*|prend\\w*|butta giu|fa fuori|affront\\w*|risolv\\w*|blocc\\w*|marc\\w*)(?: (?:con|da|a))? (' + P_ + ')', (m, f, p) => 'elimina! ' + mons_(f, 1) + ' con ' + mons_(p, 0)],
    ['(' + F_ + ') (?:è|sono) (?:compito|roba|affare|un problema) (?:di|per) (' + P_ + ')', (m, f, p) => 'elimina! ' + mons_(f, 1) + ' con ' + mons_(p, 0)],
    ['(elimina ' + F1 + '(?: e ' + F1 + ')* con @a\\d+| elimina ' + F1 + ' con @c\\d+)(?: e| ,) (' + P_ + ') (?:a|di|contro|per|su) (' + F_ + ')', (m, x, p, f) => x.trim() + ' , elimina! ' + mons_(f, 1) + ' con ' + mons_(p, 0)],
    ['(' + F_ + ')(?: ,)? (?:se )?(?:lo|la) (?:[a-z]+) (' + P_ + ') (?:con|usando|di) (' + M_ + ')', (m, f, p, v) => mons_(p, 0) + ' usa ' + v.match(/@v\d+/)[0] + ' su ' + mons_(f, 1)],
    ['(' + F_ + ')(?: ,)? (?:se )?(?:lo|la|li) (?:lascio a|lascia a|lasciamo a|cucca|becca|prende|sistema|sistemano|smazza|gestisce|fa|fa fuori) (' + PL_ + ')(?= ,|$)', (m, f, p) => 'elimina! ' + mons_(f, 1) + ' con ' + mons_(p, 0)],
    // attack him with that move
    ['(' + MARK_ + ') (' + F1 + ')((?: [^,@ ]+)*?)(?: ,)? (?:lo|la) (' + HIT_ + ') con (' + M_ + ')', '$1 $2$3 , usa $5 su $2'],
    ['(?<!non |evita di )(' + P_ + ') ' + HIT_ + ' (' + F_ + ') (?:con|usando|di|con la mossa) (' + M_ + ')', (m, p, f, v) => mons_(p, 0) + ' usa ' + v.match(/@v\d+/)[0] + ' su ' + mons_(f, 1)],
    ['(?<!non |evita di )' + HIT_ + ' (' + F_ + ') (?:con|usando|di) (' + M_ + ')', (m, f, v) => 'usa ' + v.match(/@v\d+/)[0] + ' su ' + mons_(f, 1)],
    ['(?<!non |evita di )' + HIT_ + ' (' + F_ + ') (?:con|usando) (' + P_ + ') (?:con|usando|e) (' + M_ + ')', (m, f, p, v) => mons_(p, 0) + ' usa ' + v.match(/@v\d+/)[0] + ' su ' + mons_(f, 1)],
    ['(?<!non |evita di )' + HIT_ + ' (?:con|usando|di) (?=(?:il |la |l )?@v)', 'usa '],
    // "attack him as soon as he comes in" is what the order does
    ['(' + HIT_ + ' ' + F1 + ')(?: ,)? (?:(?:non )?appena|quando|se|ogni volta che) (?:lo |la )?(?:entra|arriva|compare|vedi|vedo|è in campo|c è|puoi|puo|scende|esce)(?: in campo)?(?= ,|$)', '$1'],
    ['(?:fai|fa|far|fare|faccio|butta|buttare|buttar|butto|tira|tirare|metti|mettere|mando|manda) (?:fuori|giu|ko) (?=' + F_ + ')', 'elimina '],
    ['(?:elimin\\w*|togli\\w*|uccid\\w*|fai fuori|butta giu) (?=(?:prima|subito|per prim[oa]) )', 'elimina '],
    // just attack
    ['(?:(?:(?:si )?(?:inizi\\w*|cominci\\w*)|parti|parte|part\\w*|continu\\w*|(?:si )?torn\\w*|si mette|vai|va|vado|passa|passi|passo|passiamo)(?: (?:ad|a|all|alla|al|di))+ (?:attaccare|attacco|offensiva|colpire|picchiare|menare|fare danni|far danni|spingere|martellare)|(?:fa|fai|fare|faccio|facendo) (?:danni|danno|male)|(?:si )?spinge|spingi|spingo|puli\\w*|ripuli\\w*|(?:si )?mena|(?:si )?picchia|sweepa\\w*|sweep\\w*|mena|picchia|martella\\w*|spara|sparare|attacca\\w*|attacco|attacchi)(?: (?:e basta|forte|a tutto spiano|a raffica|liberamente|duro|pesante))*(?= (?:con tutt[oi]|con (?:' + P_ + ')|con ' + M_ + '|,|e|quando|se|appena|finche|dal|al|@t)|$)', 'attacca'],
    ['attacca con (?=' + M_ + ')', 'usa '],
    ['attacca con (?:tutto|tutti|entrambi|tutti e due)', 'attaccate'],
    // how many times
    ['(?:un |una |il |la )?(doppi[oa]|due|tre|@n\\d+) (@v\\d+)', (m, n, v, T) => { const k = /^doppi|^due/.test(n) ? 2 : n === 'tre' ? 3 : T(n); return k > 1 && k < 5 ? v + '#n' + k : null; }, 'setup'],
    ['(@v\\d+) (?:per )?(due|tre|@n\\d+) volte', (m, v, n, T) => { const k = n === 'due' ? 2 : n === 'tre' ? 3 : T(n); return k > 1 && k < 5 ? v + '#n' + k : null; }],
    ['(@v\\d+) (?:a ripetizione|a raffica|in continuazione|di continuo|a oltranza|tutto il tempo|per tutta la partita)', '$1 sempre'],
  ].map(([r, f, only]) => [new RegExp('(?<=^| )(?:' + r + ')(?: ?$|(?= )|(?<= ))', 'g'), f, only]);
  function retell(S, ctx) {
    const code = (x, i) => x.t === ',' ? ',' : x.t === 'w' ? x.w.replace(/ /g, '_') : '@' + (x.t === 'mon' ? (x.side === 0 || !x.mon.refs[1] ? 'a' : x.side === 1 || !x.mon.refs[0] ? 'b' : 'c') : x.t === 'mv' ? 'v' : x.t === 'turn' ? 't' : x.t === 'num' ? 'n' : 'o') + i;
    for (const [re, f, only] of RULES) for (let from = 0, n = 0; n < 6; n++) {
      const T = S.map(code), line = T.join(' '); re.lastIndex = from;
      const m = re.exec(line); if (!m) break;
      const a = line.slice(0, m.index).split(' ').length - 1, len = m[0].trim() ? m[0].trim().split(' ').length : 0; from = m.index + m[0].length;
      if (!len) continue;
      if (/^@\w+$/.test(m[0]) || /^(no)?fx$/.test(only || '') && FX_MOVES.includes((S[+(/@v(\d+)/.exec(m[0]) || [])[1]] || {}).id) !== (only === 'fx')) continue;
      const mv0 = (S[+(/@v(\d+)/.exec(m[0]) || [])[1]] || {}).id;
      if (only === 'setup' && /^(un |una |il |la )?doppi/.test(m[0]) && !SETUP.includes(mv0) || only === 'pivot' && !['uturn', 'voltswitch', 'flipturn', 'partingshot', 'teleport', 'chillyreception', 'batonpass'].includes(mv0)) continue; // "doppio fake out": the two of them
      if (only === 'entry' && !/(^| )(entr\w*|metti|dentro|in campo)( |$)/.test(line.slice(0, m.index) + ' ' + line.slice(from))) continue; // "when he uses it" can only be read for who comes in
      if (only === 'role' && /(^| )(?:non|se|quando|appena|finche)$/.test(line.slice(0, m.index).trim())) continue; // "se X ferma Y": a condition
      const num = t => { const x = S[+t.slice(2)]; return x && x.t === 'num' ? x.n : 0; };
      const to = typeof f === 'string' ? f.replace(/\$(\d)/g, (_, k) => m[k] || '') : f(...m, num); if (to === null) continue;
      const old = S.slice(a, a + len), s = Math.min(...old.map(x => x.s)), e = Math.max(...old.map(x => x.e)); let fail = false;
      const now = to.trim().split(/ +/).filter(Boolean).map(w => {
        if (w === ',') return { t: ',', w, s, e };
        if (/^!fx:/.test(w)) return { t: 'fx', id: w.slice(4), w: 'pioggia', s, e };
        if (/^!mv:/.test(w)) return { t: 'mv', id: w.slice(4), w, s, e };
        if (/^!left:/.test(w)) { const keep = w.slice(6).split(':').map(k => S[+k].mon.refs[1]), l = ctx.foe.filter(p => !keep.includes(p.id)); if (!l.length) fail = true; return { t: 'cnd', w, s, e, c: { k: 'ko', who: l.map(p => [1, p.id]), all: true, left: keep.map(k => [1, k]) } }; }
        if (/^!lost:/.test(w)) return { t: 'cnd', w, s, e, c: { k: 'lost', side: 1, n: +w.slice(6) } };
        const q = /^@\w(\d+)(?:#(\w+))?$/.exec(w);
        if (!q) { const o = old.find(x => x.t === 'w' && x.w === w); return o ? Object.assign({}, o) : { t: 'w', w: w.replace('!', ''), tags: tagsOf(w.replace('!', '')), s, e, role: /!$/.test(w) ? 1 : undefined }; }
        const x = S[+q[1]];
        if (q[2] === 'h') { const l = ctx.foe.filter(p => p.moves.includes(x.id)), v = l.length === 1 && l[0]; if (!v) { fail = true; return x; } return { t: 'mon', w: v.name, mon: { base: '', refs: [null, v.id] }, side: 1, s: x.s, e: x.e }; }
        if (q[2] && q[2][0] === 'n') return Object.assign({}, x, { n: +q[2].slice(1), s, e });
        if (q[2]) { if (!x.mon.refs[+q[2]]) { fail = true; return x; } return Object.assign({}, x, { side: +q[2] }); }
        return x;
      });
      if (fail) continue;
      S = S.slice(0, a).concat(now, S.slice(a + len)); from = m.index;
    }
    return S;
  }

  // ---------- clauses -> orders ----------
  function parse(text, ctx) {
    const V = vocabulary(ctx), all = items(String(text || ''), ctx, V), orders = [], rest = [];
    const M = [new Map(ctx.me.map(p => [p.id, p])), new Map(ctx.foe.map(p => [p.id, p]))];
    const mem = { me: null, foe: null, mega: null, user: null, any: null };
    const ref = (x, def) => { const k = x.side !== null && x.side !== undefined && x.mon.refs[x.side] ? x.side : x.mon.refs[def] ? def : 1 - def, r = [k, x.mon.refs[k]]; if (k) mem.foe = r; else mem.me = r; mem.any = r; return r; };
    const holders0 = ctx.me.filter(p => p.mega);
    const nm = r => M[r[0]].get(r[1]).name;
    const notIn = x => nm(x.mon.refs[0] ? [0, x.mon.refs[0]] : [1, x.mon.refs[1]]) + (x.mon.refs[0] ? ' non è nel team avversario' : ' non è nel tuo team');
    const cut = (a, b) => text.slice(a, b).replace(/\s+/g, ' ').replace(/^[\s,+&]+|[\s,]+$/g, '').replace(/^(e|poi|ma) /i, '');
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

    // a condition: { c } (or a list) or null when it is not understood; until: it says when to stop
    const actor = a => { const l = a.l.filter(x => x.t === 'mon' && x.mon.refs[0] && x.side !== 1); return l.length === 1 ? [[0, l[0].mon.refs[0]]] : null; };
    // whom the action hits: "aqua jet su zard se e sotto il 20%"
    const aimOf = a => { const l = a.l, m = l.filter((x, i) => { let j = i - 1; while (l[j] && l[j].t === 'w' && (/^(il|lo|la|l)$/.test(l[j].w) || l[j].tags.foe)) j--; return x.t === 'mon' && x.mon.refs[1] && x.side !== 0 && isW(l[j], 'to'); }); if (m.length === 1) return [[1, m[0].mon.refs[1]]]; const f = l.some(x => isW(x, 'attack') || isW(x, 'remove') && !/^(togli|leva)/.test(x.w)) && !l.some(x => x.t === 'mv') && focusOf(a); return f ? [f] : null; };
    function condition(c, act) {
      const r = condition0(c, act); if (!r) return null;
      const F = COND[r.kind], w = c.l.find(x => !fits(x, Object.assign([F[0], F[1]], { cond: 1 }))), n = c.l.filter(x => isW(x, 'neg')).length;
      if (w) { const bad = c.l.filter(x => !fits(x, Object.assign([F[0], F[1]], { cond: 1 }))), g = bad.find(x => !EASY.test(x.w) || grave(x, c.l)); if (g) { c.why = odd(g.w); return null; } act.soft = (act.soft || []).concat(bad.map(x => x.w)); }
      if (n > 1 || c.l.some(x => x.t === 'num') && !['hp', 'lost'].includes(r.kind) || c.l.filter(x => x.t === 'turn' || x.t === 'turns').length > 1 || c.l.some(x => x.t === 'fx') && r.kind !== 'fx') return null;
      if (r.or) return c.mark === 'unless' ? null : r;
      const all = [].concat(r.c); // every Pokemon named is in it
      if (c.l.some(x => x.t === 'mon' && !all.some(o => (o.who || []).some(q => x.mon.refs.includes(q[1])))) && r.kind !== 'fx') return null;
      if (c.mark === 'unless') { // "a meno che (non) ci sia X"
        if (all.length !== 1 || all[0].k === 'turn' || all[0].k === 'lost' || (all[0].who || []).length > 1 || all[0].end) return null;
        if (all[0].not && !/^non$|^nn$/.test((c.l[0] || {}).w)) return null;
        const o = Object.assign({}, all[0]); if (o.not) delete o.not; o.not = true; r.c = o;
      }
      return r;
    }
    function condition0(c, act) {
      const l = c.l, has = t => l.some(x => isW(x, t)), mons = l.filter(x => x.t === 'mon'), neg = has('neg') || has('no'), until = c.mark === 'until';
      if (l.some(x => x.t === 'other')) return null;
      const cnd = l.find(x => x.t === 'cnd');
      if (cnd) return l.every(x => x === cnd || HARMLESS.test(x.w)) ? { c: Object.assign({}, cnd.c, until ? { not: undefined } : null), until, kind: cnd.c.k } : null;
      if (isW(l[0], 'or') || isW(l[l.length - 1], 'or') || has('or') && l.some(x => x.t === 'turns')) return null; // conditions add up: "X o Y" only inside one
      const gone = l.find(x => x.t === 'mon' && x.side !== null && x.side !== undefined && !x.mon.refs[x.side]);
      if (gone) { c.why = notIn(gone); return null; }
      const tn = l.find(x => x.t === 'turn'), ts = l.find(x => x.t === 'turns');
      const many = who => { const o = { who }; if (who.length > 1 && (!has('or') || l.some(x => /^(entramb|tutti)/.test(x.w || '')))) o.all = true; return o; };
      const extra = []; // "al turno 2 se..." inside the same condition
      if (tn || ts) {
        const n = tn ? tn.n : ts.n, k = c.mark === 'after' || ts && !ts.first ? { k: 'turn', n: n + 1, from: true } : until ? { k: 'turn', n: c.n === 2 && c.before ? n : n + 1, from: true } : { k: 'turn', n };
        if (!mons.length && !l.some(x => x.t === 'fx' || x.t === 'mv')) return { c: k, until, kind: 'turn' };
        if (has('or')) { // "se X muore o al turno 4"
          const i = l.findIndex(x => isW(x, 'or')), j = l.indexOf(tn), rest = j > i ? l.slice(0, i) : l.slice(i + 1), t = j > i ? l.slice(i + 1) : l.slice(0, i);
          if (until || !t.every(x => x === tn || /^(al|il|nel|dal)$/.test(x.w)) || rest.some(x => isW(x, 'or'))) return null;
          if (t.some(x => x.w === 'dal')) k.from = true;
          const r = condition(Object.assign({}, c, { l: rest }), act); return r && !Array.isArray(r.c) ? { c: { k: 'or', list: [r.c, k] }, until, kind: r.kind, or: 1 } : null;
        }
        extra.push(k);
      }
      let o = null;
      const fx = l.find(x => x.t === 'fx') || l.find(x => x.t === 'mv' && FX_MOVES.includes(x.id)), foreign = l.some(x => x.t === 'mv' && x !== fx);
      const mvAny = l.find(x => x.t === 'mv');
      if (mvAny && l.some(x => /^(aver|avere|(usat|fatt|mess|lanciat|settat)[oaie])$/.test(x.w || '')) || mvAny && !FX_MOVES.includes(mvAny.id) && !mons.length && c.mark === 'after') { // "dopo aver usato coil"
        const hm = mons.length === 1 && mons[0].mon.refs[1] && (mons[0].side === 1 || !mons[0].mon.refs[0]) ? mons[0].mon.refs[1] : null, them = hm ? hm : !mons.length && act.l.some(x => x.t === 'mon' && x.side !== 0 && !x.mon.refs[0]) && !act.l.some(x => x.t === 'mon' && x.mon.refs[0]) && l.some(x => x.w === 'ha') ? act.l.find(x => x.t === 'mon').mon.refs[1] : null;
        if (them) { // his move, once seen
          if (l.filter(x => x.t === 'mv').length > 1 || !M[1].get(them).moves.includes(mvAny.id)) return null;
          const o = { k: 'used', who: [[1, them]], move: mvAny.id }; if (mvAny.n > 1) o.n = mvAny.n; if (until ? !neg && !c.before : neg) o.not = true; return { c: extra.length ? extra.concat(o) : o, until, kind: 'used' };
        }
        if (l.filter(x => x.t === 'mv').length > 1 || has('foe') || l.some(x => /^(lui|loro|hanno)$/.test(x.w || '')) || mons.some(x => !x.mon.refs[0] || x.side === 1 || x.side !== 0 && x.mon.refs[1])) return null;
        const has1 = r => M[0].get(r[1]).moves.includes(mvAny.id), can = ctx.me.filter(p => p.moves.includes(mvAny.id)).map(p => [0, p.id]);
        const moves = act.l.some(x => x.t === 'mv'); // "X non entra finche non hai usato...": not X
        const who = mons.length ? mons.map(x => ref(x, 0)) : !moves ? (can.length === 1 && (!same(can, actor(act)) || act.l.some(x => isW(x, 'attack')) && l.some(x => x.w === 'ha')) ? can : null) : [actor(act), mem.me ? [mem.me] : null, can.length === 1 ? can : null].find(r => r && r.length === 1 && has1(r[0]));
        if (!who || !who.every(has1)) return null;
        const o = { k: 'used', who, move: mvAny.id }; if (mvAny.n > 1) o.n = mvAny.n; if (until ? !neg && !c.before : neg) o.not = true;
        return { c: extra.length ? extra.concat(o) : o, until, kind: 'used' };
      }
      if (foreign) return null; // what he uses is not a condition we can follow
      const pron = def => mons.length ? mons.map(x => ref(x, def)) : null;
      const mineOf = () => { const r = mons.length ? mons.map(x => ref(x, 0)) : act.l.some(x => isW(x, 'swap')) && act.l.concat(l).some(x => /^(lo|la)$/.test(x.w || '')) && mem.me ? [mem.me] : actor(act) || (mem.me ? [mem.me] : []); return r.length === 1 && !r[0][0] ? r : null; };
      if (l.some(x => SAFE.test(x.w || '')) && !mvAny && !l.some(x => x.t === 'fx')) { // "quando non e minacciato"
        const who = mineOf(); if (!who || has('foe')) return null;
        const p = l.some(x => x.w === 'sicuro'), o = { k: 'safe', who }; if (p === (until ? !neg : neg)) o.not = true;
        return { c: extra.length ? extra.concat(o) : o, until, kind: 'safe' };
      }
      const nP = l.find(x => x.t === 'num' || x.t === 'w' && NUM[x.w] && /^(un|uno|due|tre)$/.test(x.w));
      if (fx) {
        const side = l.some(x => isW(x, 'foe') || /^(lui|loro|hanno|avversari\w*)$/.test(x.w || '')) || mons.length && ref(mons[0], 1)[0] === 1 && FX_MOVES.includes(fx.id) ? 1 : has('mine') || l.some(x => /^(ho|abbiamo|noi)$/.test(x.w || '')) ? 0 : undefined;
        if (c.mark === 'after' && !has('end') && !has('remove') || l.some(x => /^(prov|cerc|tent|vuol|vogl)\w*$/.test(x.w || ''))) return null; // "dopo tailwind": once it is up, or once it is over?
        if (!until && (has('use') || l.some(x => /^mett/.test(x.w || ''))) && fx.t === 'mv' && act.l.some(x => x.t === 'mv' && /^(taunt|encore|suckerpunch|fakeout|disable|imprison)$/.test(x.id))) return null; // what he is about to do
        o = { k: 'fx', id: fx.id }; if (side !== undefined && fx.id !== 'trickroom' && FX_MOVES.includes(fx.id)) o.side = side;
        const end = has('end') || has('remove') || l.some(x => /^(perd\w*|via)$/.test(x.w || ''));
        if (until) { if (end) o.end = true; else if (!neg && !c.before) o.not = true; } else if (end) o.end = true; else if (neg) o.not = true;
        return { c: extra.length ? extra.concat(o) : o, until, kind: 'fx' };
      }
      // "rimetti tailwind quando finisce"
      const again = act.l.filter(x => x.t === 'mv' && FX_MOVES.includes(x.id));
      if (has('end') && !mons.length && again.length === 1 && l.every(x => isW(x, 'end') || HARMLESS.test(x.w))) return { c: { k: 'fx', id: again[0].id, side: again[0].id === 'trickroom' ? undefined : 0, end: true }, until, kind: 'fx' };
      // whose KO: "ho perso raichu" mine, "ho eliminato raichu" his; in a mirror without "mio" or "suo" nobody can tell
      const lose = l.some(x => /^(pers[oaie]|perd(o|iamo|e))$/.test(x.w || '')) && !l.some(x => /^(ha|hanno|lui|loro|perde)$/.test(x.w || '')) || l.some((x, i) => x.w === 'mi' && l[i + 1] && /^(uccid|ammazz|elimin|cad|muo)/.test(l[i + 1].w)), kill = !lose && l.some(x => /^(ho|abbiamo)$/.test(x.w || ''));
      const both = mons.find(x => (x.side === null || x.side === undefined) && x.mon.refs[0] && x.mon.refs[1]);
      const whose = () => { c.why = 'il tuo o il suo ' + (M[0].get(both.mon.refs[0]).name) + '? Scrivi «il mio» o «il suo»'; return null; };
      const half = l.some(x => /^(meta|mezza|half)$/.test(x.w || '')), pct = l.find(x => x.t === 'num');
      if ((has('low') || has('high')) && (half || pct)) { if (both && !act.l.some(x => x.t === 'mon' && x.mon === both.mon && x.side !== 1 || isW(x, 'leave') || isW(x, 'swap') || isW(x, 'remove') && /l[oa]$/.test(x.w))) return whose(); if (has('high')) c.over = 1; o = Object.assign({ k: 'hp', lt: half ? 50 : pct.n }, { who: pron(0) || aimOf(act) || actor(act) || (mem.me ? [mem.me] : []) }); }
      else if (has('ko') && !mons.length && (nP || 0) && l.some(x => /^(pokemon|mon|membri|miei|suoi)$/.test(x.w || ''))) {
        const n = nP.t === 'num' ? nP.n : NUM[nP.w], foe = has('foe') || /^(gli|lui|loro)$/.test((l[0] || {}).w || ''); o = { k: 'lost', side: foe ? 1 : 0, n };
      } else if (lose && mons.length) { if (mons.some(x => !x.mon.refs[0] || x.side === 1)) return null; o = Object.assign({ k: 'ko' }, many(mons.map(x => ref(x, 0)))); }
      else if (kill && mons.length && (has('ko') || has('attack'))) { if (mons.some(x => !x.mon.refs[1] || x.side === 0)) return null; o = Object.assign({ k: 'ko' }, many(mons.map(x => ref(x, 1)))); }
      else if (both && (has('ko') || l.some(x => /^viv[oai]$/.test(x.w || '')) || until && l.some(x => x.w === 'vita'))) return whose();
      else if (has('ko') || l.some(x => /^viv[oai]$/.test(x.w || '')) || until && l.some(x => x.w === 'vita')) o = Object.assign({ k: 'ko' }, many(pron(1) || (c.fallback || mem.any ? [c.fallback || mem.any] : [])));
      else if (has('mega')) { const foe = has('foe') || l.some(x => /^(lui|lei|loro)$/.test(x.w || '')); const who = pron(1); o = { k: 'mega', side: who ? who[0][0] : foe ? 1 : 0, who: who || [] }; if (!who) return { c: neg && !until ? Object.assign(o, { not: true }) : o, until, kind: 'mega' }; }
      else if (mons.length) {
        const seen = has('has') && !l.some(x => /^(campo|davanti)$/.test(x.w || '')); o = Object.assign({ k: seen ? 'seen' : 'field' }, many(pron(1)));
        if (!has('lead') && l.some((x, i) => x.w === 'con' && l[i + 1] && l[i + 1].t === 'mon')) return null; // "in campo con pelipper"
        if (c.mark === 'after' && !has('there') && !has('has') && !has('in')) { if (!act.l.some(x => isW(x, 'attack') || isW(x, 'remove'))) return null; if (both) return whose(); return { c: extra.concat(Object.assign({ k: 'ko' }, many(pron(1)))), until, kind: 'ko' }; } // "attacca X dopo Y"
        if (l.some(x => /^(esc\w*|uscit\w|fuori)$/.test(x.w || ''))) { if (neg) return null; if (both) return whose(); o.not = true; }
        else if (!(has('there') || has('has') || has('foe') || l.length === mons.length || l.some(x => /^(è|c|ce)$/.test(x.w || '')))) return null;
      } else if (has('there') && mem.any) o = { k: 'field', who: [c.fallback || mem.any] };
      if (!o || !o.k || o.who && !o.who.length) return null;
      if (c.over) { if (neg || until) return null; o.not = true; }
      const alive = o.k === 'ko' && l.some(x => /^(viv[oai]|vita)$/.test(x.w || ''));
      if (until) { if (o.k !== 'ko' && !neg && !c.before) o.not = !o.not || undefined; } // "finche c'e X": until he is not there; "finche non cade X": until the KO
      else if (neg !== alive) o.not = true;
      if (!o.not) delete o.not;
      return { c: extra.length ? extra.concat(o) : o, until, kind: o.k };
    }

    const sentences = []; { let s = []; for (const x of all) if (x.t === '.') { if (s.length) sentences.push(s); s = []; } else s.push(x); if (s.length) sentences.push(s); }
    const hist = []; // for every piece read, the orders before it
    let ranked = false;
    let acts = [], S0 = null;
    for (const S of sentences) {
      S0 = { s: S[0].s, e: S[S.length - 1].e };
      ranked = /\b(ordine|priorit\w*|precedenza)\b/i.test(norm(text.slice(S[0].s, S[S.length - 1].e)));
      const C = clauses(retell(S, ctx));
      C.forEach((c, i) => { c.from = Math.min(c.start !== undefined ? c.start : Infinity, ...c.l.map(x => x.s)); if (c.from === Infinity) c.from = 0; c.to = c.l.length ? Math.max(...c.l.map(x => x.e)) : c.e; if (c.mark === 'until' && /^\s*prima/i.test(norm(text.slice(c.from)))) c.before = 1; });
      // which action each condition belongs to
      acts = C.filter(c => c.kind === 'act');
      if (acts.some(a => a.join === 'poi')) for (const a of acts) a.poi = acts.filter(b => b !== a && !b.l.some(x => x.t === 'mon' && x.mon.refs[0] && !x.mon.refs[1])).flatMap(b => b.l.filter(x => x.t === 'mv').map(x => x.id));
      acts.forEach(a => { a.conds = []; });
      C.forEach((c, i) => {
        if (c.kind !== 'cond') return;
        if (c.join === 'and') { const p = C[i - 1]; if (p && p.pair) for (const x of C) if (x.kind === 'act' && x.conds.includes(p)) x.conds.push(c); c.pair = p && p.pair; return; }
        const nx = C.slice(i + 1).find(x => x.kind === 'act'), pv = C.slice(0, i).reverse().find(x => x.kind === 'act'), q = i + 1 + (C.slice(i + 1).findIndex(x => x.join !== 'and') + 1 || C.length + 1) - 1, after = C[q], then = after && after.kind === 'act' && after.join !== 'poi' && after.join !== 'e';
        const fwd = nx && then && (!pv || c.join === ',' || c.join === 'e' || c.join === 'poi' || !after.join && !(C[i - 1] && C[i - 1].solo));
        const to = fwd ? nx : pv || nx; c.pair = to; if (!to) return;
        to.conds.push(c); c.fwd = fwd;
        if (fwd) for (let k = C.indexOf(nx) + 1; C[k] && C[k].kind === 'act' && C[k].join === 'e'; k++) { C[k].conds.push(c); }
      });
      let theirs = false, carry = null, prev = null, head = null, poison = false, skipNext = false, lostBefore = false;
      // what this piece says changes the order before it: that order must not go on without it
      const undo = () => { const h = hist.pop(); prev = null; if (!h) return; orders.splice(0, orders.length, ...JSON.parse(h.was)); if (h.src) rest.push({ text: h.src, why: 'dipende dal pezzo che segue, che non ho capito' }); };
      for (const c of C) {
        if (c.kind === 'bad') { rest.push({ text: cut(c.from, c.to), why: '' }); if (c.alone) { skipNext = 'else'; if (!c.l.length && !C.slice(C.indexOf(c) + 1).some(x => x.l.length)) undo(); } else if (acts.some(a => C.indexOf(a) < C.indexOf(c))) undo(); else skipNext = true; continue; }
        if (c.kind === 'reason') { const m = c.l.filter(x => x.t === 'mon' && x.mon.refs[0] && x.side !== 1); if (m.length === 1 && !/^(cosi|perche)/i.test(norm(cut(c.from, c.to))) && c.l.some(x => /^(usat|serv|util|tenut)/.test(x.w || ''))) mem.me = [0, m[0].mon.refs[0]]; rest.push({ text: cut(c.from, c.to), why: 'reason' }); continue; }
        if (c.kind === 'cond') { if (!c.pair) { undo(); rest.push({ text: cut(c.from, c.to), why: '' }); } continue; }
        const own = c.conds.filter(x => x.pair === c), a = Math.min(c.from, ...own.map(x => x.from)), b = Math.max(c.to, ...own.map(x => x.to)), src = cut(a, b);
        const was = JSON.stringify(orders), n0 = orders.length, first0 = c.l[0] ? c.l[0].w : '';
        const bad = why => { orders.splice(0, orders.length, ...JSON.parse(was)); if ((c.but || LEANS.test(first0) || c.join === 'e' && c.l.some(x => x.t === 'turn')) && !c.l.some(x => x.t === 'mv' || isVerb(x))) undo(); prev = null; if (why === 'foe') { if (src) rest.push({ text: src, why }); return; }
          // "X muore, entra Y", "aspetta un turno e poi...": what follows leaned on this
          if (c.q || first0 === 'in' && c.l[1] && FX_MOVES.includes(c.l[1].id) || c.l.some(x => isW(x, 'ko') || isW(x, 'end')) && !c.l.some(x => x.t === 'mv')) poison = true; lostBefore = true; if (src) rest.push({ text: src, why: why || '' }); };
        // "X entra quando Y ha usato Z": the condition was read with what follows, but it was about X
        const loose = l => { if (l.some(x => x.fwd && !x.join && !x.pre && C.indexOf(x) > 0)) undo(); };
        const leans = lostBefore && c.join === 'poi'; lostBefore = false;
        if (skipNext) { bad(''); if (skipNext !== 'else') skipNext = false; continue; }
        // time words inside the action
        const tn = c.l.find(x => x.t === 'turn'), ts = c.l.find(x => x.t === 'turns'), at = tn ? c.l.indexOf(tn) : -1, pre = at > 0 ? c.l[at - 1].w : '';
        let time = tn ? { k: 'turn', n: tn.n } : null;
        if (tn && /^(dal|from)$/.test(pre)) time.from = true;
        const first = ts && ts.first;
        if (c.join === 'poi') head = null;
        if (c.join !== 'e') carry = head;
        if (time && (at === 0 || at === 1 && /^(al|nel|il|a)$/.test(pre)) && c.join !== 'e') head = time;
        if (time) carry = time; else if (c.only) time = carry = c.only; else if (carry && !c.conds.length) time = carry;
        if (c.l.every(x => x.t === 'turn' || x.t === 'w' && /^(al|il|nel|a|dal)$/.test(x.w)) && tn && !c.conds.length || c.l.length && c.l.every(x => isW(x, 'rep')) && !c.conds.length) { // "al turno 1, ...", "ogni turno, ..."
          const k = C.slice(C.indexOf(c) + 1).find(x => x.kind === 'act'); if (k) { if (tn) { k.join = 'e'; if (k.conds.length) k.only = time; } else for (let q = k, z = C.indexOf(k); q && q.kind === 'act' && (q === k || q.join === 'e'); q = C[++z]) q.rep = 1; continue; } if (tn) { undo(); rest.push({ text: src, why: 'un turno solo per frase' }); continue; } }
        // conditions
        const when = [], until = []; let lost = false, or = false; const ors = c.conds.some(x => isW(x.l[x.l.length - 1], 'or'));
        for (const x of c.conds) { const y = Object.assign({}, x, { fallback: focusOf(c) }), tail = isW(x.l[x.l.length - 1], 'or'); if (tail) y.l = x.l.slice(0, -1);
          let r = condition(y, x.pair || c); if (ors && r && (r.until || Array.isArray(r.c) || !or && !tail)) r = null;
          if (or && r && !when.length) r = null;
          if (or && r) { const a = when.pop(); when.push(either(a, r.c)); or = tail; continue; } or = tail; if (!r || y.before && c.l.some(q => isW(q, 'attack') || isW(q, 'remove') || isW(q, 'ko')) && [].concat(r.c)[0].k === 'field') { lost = lost || y.why || true; continue; } (r.until ? until : when).push(...[].concat(r.c)); }
        // "..., poi" after "finche non": from then on
        if (c.join === 'poi' && prev && prev.until && !when.length) when.push(...[].concat(prev.until));
        const more = { when: (time ? [time] : []).concat(when), until, first: first ? ts.n : 0 };
        // what follows a condition that led nowhere would become unconditional: not read either
        if (lost || (poison || leans) && !c.conds.length) { bad(typeof lost === 'string' ? lost : ''); if (own.some(x => x.fwd)) { poison = true; loose(own); } continue; }
        if (c.l.length === 1 && isW(c.l[0], 'hold') && (C[C.indexOf(c) + 1] || {}).join === 'poi') { bad('fino a quando?'); continue; }
        const his = theirs && c.join === 'e' && !c.l.some(x => x.t === 'mon' && (x.side === 0 || !x.mon.refs[1]) || x.t === 'w' && (x.tags.mine || /^(io|noi|tu)$/.test(x.w)) || isVerb(x) && /i$/.test(x.w));
        const last = prev && prev.last, why0 = his ? 'foe' : action(c, more, prev, src), why = why0 === true ? stray(c, more, orders.length > n0 ? orders.slice(n0) : [last || orders[orders.length - 1]]) : why0;
        theirs = why === 'foe';
        const idle = why === '' && !c.conds.length && !c.l.some(x => x.t !== 'w' || /^(solo|tranne|altrimenti|aspett\w*)$/.test(x.w) || Object.keys(x.tags).some(t => !['with', 'and', 'to', 'foe', 'mine', 'has', 'high', 'there', 'may'].includes(t)));
        if (idle && !/\b(stall\w*|difens\w*|aggress\w*|passiv\w*|prudent\w*|lent[oaie]|velocita|risch\w*|danneg\w*|moss[ae]|turn[oi]|priorit\w*|cambi|setup\w*|ultim[oa])\b/.test(norm(src))) { rest.push({ text: src, why: 'reason' }); continue; }
        if (why !== true) { bad(why); if (own.some(x => x.fwd)) { poison = true; loose(own); } }
        else { hist.push({ was, src });
          if (tn && c.join === 'e' && !c.l.some(x => x.t === 'mon')) { const p = C[C.indexOf(c) - 1], o = orders[n0 - 1]; if (p && p.kind === 'act' && !p.conds.length && o && o.t === 'move' && !o.when && !o.rep && orders[n0] && orders[n0].t === 'move') o.when = time; } for (const o of orders.slice(n0)) { o.src = src; if (c.soft) o.skip = [...new Set(c.soft)]; } prev = { until: until.length ? until : null, last: orders[orders.length - 1] }; }
      }
    }
    function focusOf(c) { const t = c.l.filter(x => x.t === 'mon' && x.mon.refs[1] && !isWithMine(c, x)); return t.length ? [1, t[t.length - 1].mon.refs[1]] : null; }
    // every word, Pokemon, move and number of the piece is in its orders; otherwise the sentence for the player
    function stray(c, more, made) {
      made = made.filter(Boolean); if (!made.length) return '';
      const l = c.l, T = [...new Set(made.map(o => o.t))], negs = l.map((x, i) => isW(x, 'neg') ? i : -1).filter(i => i >= 0), key = l.findIndex(x => x.t === 'mv' || x.t === 'w' && VERB.some(v => x.tags[v]));
      if (negs.length && (key >= 0 && negs[0] > key || negs.slice(1).some(i => !/^(mai|nessuno)$/.test(l[i].w)))) return 'la negazione è a metà frase: scrivi due frasi';
      const refs = made.flatMap(o => [].concat(o.who || [], o.foe || [], o.out || [], ...flat([].concat(o.until || [], o.when || [])).map(q => q.who || []))).map(r => r[1]);
      for (const x of l) {
        if (x.t === 'mon' && !x.mon.refs.some(r => refs.includes(r))) return 'non so che cosa fare di ' + nm(x.mon.refs[0] ? [0, x.mon.refs[0]] : [1, x.mon.refs[1]]);
        if (x.t === 'mv' && !made.some(o => o.move === x.id || PROTECTS.includes(x.id) && PROTECTS.includes(o.move))) return '';
        if (x.t === 'num' || x.t === 'fx') return odd(x.w);
        if (x.t === 'w' && !T.some(t => fits(x, FITS[t]))) { if (grave(x, l) || T.includes('attack')) return odd(x.w); (c.soft = c.soft || []).push(x.w); }
        if (x.w === 'dal' && !(l[l.indexOf(x) + 1] && (l[l.indexOf(x) + 1].t === 'turn' || l[l.indexOf(x) + 1].w === 'campo'))) return odd('dal');
        if (isW(x, 'or') && !(T.length === 1 && (T[0] === 'move' && l.indexOf(x) > l.findIndex(q => isW(q, 'to')) && l.some(q => isW(q, 'to')) || T[0] === 'avoid' && l.some(q => isW(q, 'to'))))) return 'con «o» non so quale scegliere: scrivine uno solo';
      }
      if (l.filter(x => x.t === 'turn' || x.t === 'turns').length > 1) return 'un turno solo per frase';
      if (l.some(x => x.t === 'turns' && !x.first)) return '';
      if (T.some(t => ['lead', 'back', 'bring', 'out', 'late'].includes(t)) && l.some(x => x.t === 'turn' && x.n > 1 || x.t === 'turns')) return '';
      return true;
    }
    function isWithMine(c, x) { const i = c.l.indexOf(x), p = c.l[i - 1], q = c.l[i - 2];
      if (isW(p, 'and') && q && q.t === 'mon' && x.mon.refs[0] && x.side !== 1) return isWithMine(c, q); // "con raichu e basculegion"
      return isW(p, 'with') && x.mon.refs[0] && x.side !== 1 && (!/^d/.test(p.w) || c.l.some(q => q.t === 'mv')); }

    // what comes "then", after the order b with a move
    function later(b) {
      const t = [].concat(b.when || []).find(q => q.k === 'turn');
      if (t) return { k: 'turn', n: t.n + 1, from: true };
      return Object.assign({ k: 'used', who: b.who.slice(0, 1), move: b.move }, b.until && b.until.k === 'used' && b.until.n ? { n: b.until.n } : null);
    }
    function action(c, more, prev, src) {
      const l = c.l, has = t => l.some(x => isW(x, t)), say = w => l.some(x => x.t === 'w' && w.test(x.w));
      if (l.slice(0, 2).some((x, i) => x.t === 'w' && /^(lui|loro|avversari\w*|nemico)$/.test(x.w) && (!i || /^(l|il|lo|gli|se)$/.test(l[0].w))) && !l.some(x => x.t === 'w' && (x.tags.mine || /^(io|noi|tu)$/.test(x.w)))) return 'foe';
      const oth = l.find(x => x.t === 'other');
      if (oth) return oth.name + ' non è in questo matchup';
      const away = l.find(x => x.t === 'mon' && (x.side !== null && x.side !== undefined && !x.mon.refs[x.side] || !x.mon.refs[0] && x.side !== 1 && l[l.indexOf(x) - 1] && l[l.indexOf(x) - 1].w === 'con'));
      if (away) return notIn(away.side === 1 ? away : Object.assign({}, away, { mon: { refs: [null, away.mon.refs[1]] } }));
      const mons = l.filter(x => x.t === 'mon'), W0 = more.when.length || more.until.length;
      if (say(/^vuol|^vogliono$/) && mons.length && (!mons[0].mon.refs[0] || mons[0].side === 1)) return 'foe';
      const su = l.findIndex(x => /^(set+up\w*|boost\w*|potenziarsi)$/.test(x.w || '')); // "prima setuppare"
      if (su >= 0 && !W0 && (has('neg') || has('no') || say(/^niente$/)) && l.every(x => x.t === 'w') && !l.some(x => x.w === 'prima')) { // "niente setup": the moves that raise the stats are left out
        const by = new Map(); ctx.me.forEach(p => p.moves.filter(m => SETUP.includes(m)).forEach(m => by.set(m, (by.get(m) || []).concat([[0, p.id]])))); if (!by.size) return 'nessuno dei tuoi ha una mossa di setup';
        by.forEach((who, move) => orders.push({ t: 'avoid', who, move })); l.splice(su, 1); return true;
      }
      if (su >= 0 && !l.some(x => x.t === 'mv')) {
        const own = mons.filter(x => x.mon.refs[0] && x.side !== 1).map(x => x.mon.refs[0]), can = p => p.moves.filter(m => SETUP.includes(m)), holders = ctx.me.filter(p => can(p).length), p = own.length ? M[0].get(own[0]) : mem.me && can(M[0].get(mem.me[1])).length ? M[0].get(mem.me[1]) : holders.length === 1 ? holders[0] : null;
        if (!p || can(p).length !== 1) return p && !can(p).length ? p.name + ' non ha una mossa di setup' : 'Con quale mossa? Scrivine il nome';
        l[su] = Object.assign({}, l[su], { t: 'mv', id: can(p)[0] }); if (!own.length) mem.me = mem.user = [0, p.id];
      }
      const mvs = l.filter(x => x.t === 'mv');
      const neg = has('neg'), pron = l.some(x => x.t === 'w' && (/^(lo|la|lui|lei|farl[oa]|fall[oa]|mandarl[oa])$/.test(x.w) || VERB.some(v => x.tags[v]) && /(lo|la)$/.test(x.w) && x.w.length > 5));
      if (more.first && !more.until.length) more.until.push({ k: 'turn', n: more.first + 1, from: true }); // "nei primi 2 turni"
      if (more.until.length > 1) return '';
      const W = more.when.length > 1 ? more.when : more.when[0], U = more.until[0];
      const push = o => { if (W) o.when = o.when ? [].concat(W, o.when) : W; if (U) o.until = U; orders.push(o); return true; };
      // talk about the opponent
      if (say(/^(occhio|attent\w*|attenzione)$/)) return neg || has('mega') ? '' : 'foe';
      const subj = l.find(x => x.t === 'w' && /^(lui|loro|avversari\w*|nemico)$/.test(x.w)), si = l.indexOf(subj), vi = l.findIndex(isVerb);
      if (subj && si < (vi < 0 ? 99 : vi) && !(si > 0 && (isW(l[si - 1], 'to') || isW(l[si - 1], 'with') || /^(al|a|il|l)$/.test(l[si - 1].w) && !/^(il|l)$/.test(l[si - 1].w)))) return 'foe';
      if (say(/^(pericol\w*|problem\w*|minacci\w*|fastidi\w*)$/) && mons.length === 1 && mons[0].mon.refs[1] && mons[0].side !== 0 && !mvs.length && !neg && !l.some(x => isVerb(x) || isW(x, 'to'))) { mem.foe = [1, mons[0].mon.refs[1]]; return 'foe'; } // "il pericolo e X, quindi va eliminato"
      if (/^(parte|partono|apre|aprono)$/.test((l[vi] || {}).w) && mons.length && mons.every(x => !x.mon.refs[0])) return 'foe';
      const only = (k, def) => mons.map(x => ref(x, def)).filter(r => r[0] === k);

      // only names after "poi" or a comma: the same order goes on ("priorita zard, poi whimsi")
      if (mons.length && l.every(x => x.t === 'mon' || x.t === 'w' && (/^(il|lo|la|l|i|gli|le|su|con|anche|and)$/.test(x.w) || x.tags.and || x.tags.mine || x.tags.foe)) && prev && prev.last && ['focus', 'lead', 'back', 'bring', 'keep', 'out'].includes(prev.last.t)) {
        const p = prev.last;
        if (p.t === 'focus' && c.join !== 'poi' && !RANK.test(p.src + ' ' + src) && !ranked) { const by = mons.filter(x => isWithMine(c, x)); if (by.length && !p.who.length) p.who = by.map(x => ref(x, 0)); for (const r of mons.filter(x => !by.includes(x)).map(x => ref(x, 1)).filter(r => r[0])) if (!p.foe.some(q => same(q, r))) p.foe.push(r); p.any = true; return true; }
        if (p.t === 'focus') { for (const r of only(1, 1)) push({ t: 'focus', foe: [r], who: c.join === 'poi' ? (p.who || []).slice() : [] }); return true; }
        p.who.push(...only(0, 0)); return true;
      }
      if (mons.length === 1 && !mons[0].mon.refs[0] && !W && !U && acts.length > 1 && /^prima /.test(norm(text.slice(S0.s, S0.e))) && l.every(x => x.t === 'mon' || /^(il|lo|la|l|i|gli|le|prima)$/.test(x.w))) return push({ t: 'focus', foe: only(1, 1), who: [] });
      // Mega Evolution ("attacca mega raichu" is an attack)
      const mg = l.findIndex(x => isW(x, 'mega')), named = mg >= 0 && l[mg].w === 'mega' && l[mg + 1] && l[mg + 1].t === 'mon';
      if (mg >= 0 && !(named && (has('attack') || has('remove') || has('lead') || has('back') || has('keep') || has('in') || mvs.length)) || has('hold') && !mvs.length && !mons.some(x => !x.mon.refs[0]) || say(/^base$/)) {
        let who = only(0, 0);
        const base = mg < 0;
        if (!who.length && !neg && mons.length) return nm(ref(mons[0], 1)) + ' è dell’avversario: scegli la Mega del tuo team';
        if (!who.length && pron && mem.me && M[0].get(mem.me[1]).mega) who = [mem.me];
        const no = who.find(r => !M[0].get(r[1]).mega);
        if (no) return neg ? true && nm(no) + ' non ha la Megapietra: non può comunque megaevolvere' : nm(no) + ' non ha la Megapietra';
        if (neg && has('hold') || more.first && !neg) return '';
        if (!who.length && !neg && holders0.length > 1 && !mem.mega && mem.me && M[0].get(mem.me[1]).mega) who = [mem.me];
        const wait = neg || has('hold') || base, subito = say(/^subito$/);
        const o = { t: 'mega', who };
        if (wait) {
          if (U) { o.how = 'may'; o.when = U; if (W) o.when = [].concat(W, U); orders.push(o); }
          else if (neg && !has('hold') && W && !(W.k === 'turn' && !W.from)) { o.how = 'never'; push(o); }
          else if (W && !neg) { o.how = 'may'; push(o); }
          else if (has('hold') || base && !neg) { orders.push(Object.assign(o, { how: 'may', open: 1, vague: 1 })); }
          else if (neg && (subito || W)) { o.how = 'may'; o.when = { k: 'turn', n: W && W.k === 'turn' ? W.n + 1 : 2, from: true }; o.open = 1; orders.push(o); }
          else { o.how = 'never'; orders.push(o); }
        } else { o.how = has('may') || has('solo') && !l.some((x, i) => isW(x, 'solo') && l[i + 1] && l[i + 1].t === 'mon') || c.solo ? 'may' : 'must'; if (W && W.k === 'turn') { o.when = { k: 'turn', n: W.n, from: true }; orders.push(o); } else push(o); }
        if (who.length) mem.mega = who[0];
        return true;
      }
      // who starts, who waits, who stays at home
      const inField = say(/^campo$/);
      // the four are chosen before anything of his is seen: such a condition cannot be followed, and must not be dropped in silence
      const four4 = more.when.length || more.until.length && !has('back') ? 'Lead, back e chi portare si scelgono prima della partita: qui una condizione non si può seguire' : '';
      if (has('back') && !mvs.length) {
        if (more.when.length) return four4;
        let who = only(0, 0); if (!who.length && pron && mem.me) who = [mem.me];
        if (!who.length) return '';
        if (neg) return '';
        push({ t: 'back', who }); const o = orders[orders.length - 1]; delete o.when; delete o.until;
        const gate = more.until.length ? more.until : null; if (gate) orders.push({ t: 'in', who, when: gate.length > 1 ? gate : gate[0] });
        return true;
      }
      if (has('bring') && !neg && mons.length === 2 && l.findIndex(x => x.w === 'posto') > l.indexOf(mons[0])) { // "porta garchomp al posto di incineroar"
        const who = only(0, 0); if (who.length < 2 || four4) return four4; orders.push({ t: 'bring', who: [who[0]] }, { t: 'out', who: [who[1]] }); return true;
      }
      if (say(/^posto$/) && (has('lead') || has('back') || has('bring'))) return '';
      if (say(/^(casa)$/) || neg && has('bring') || say(/^(escludi|scarta)$/) && !inField) {
        const who = only(0, 0); if (!who.length || four4) return four4; orders.push({ t: 'out', who }); return true;
      }
      if (has('lead') && !mvs.length && !(say(/^davanti$/) && say(/^a$/))) {
        const who = only(0, 0); if (!who.length || four4) return four4; if (neg) { if (who.length > 1 || has('foe')) return ''; orders.push({ t: 'late', who }); return true; } orders.push({ t: 'lead', who }); return true;
      }
      // a move of the match-up
      const guard = has('protect') && !mvs.length ? [{ t: 'mv', id: 'protect' }] : [];
      const use = mvs.concat(mvs.some(x => PROTECTS.includes(x.id)) ? [] : guard);
      if (use.length) {
        const users = [], aims = []; let gone = null, theirs = false;
        mons.forEach(x => {
          const i = l.indexOf(x); let j = i - 1; while (l[j] && l[j].t === 'w' && (/^(il|lo|la|l|i|un|mega)$/.test(l[j].w) || l[j].tags.foe || l[j].tags.mine)) j--;
          const p = l[j], onto = isW(p, 'to') || /^(a|al|allo|alla)$/.test(p && p.w || '') || aims.length && isW(p, 'and') || x.side === 1 || !x.mon.refs[0];
          if ((!x.mon.refs[0] || x.side === 1) && !aims.length && i < l.indexOf(use[0]) && l.slice(i + 1, l.indexOf(use[0]) + 1).some(q => q.t === 'w' && /^(mette|mettono|metter\w*|usa|usano|user\w*|fa|fanno|fara|lancia|lanciano|far\w*)$/.test(q.w))) theirs = true; // "whimsicott mette tailwind"
          if (!x.mon.refs[0] && x.side !== 1 && !aims.length && !isW(p, 'to') && !(p && /^(a|al)$/.test(p.w)) && i < l.indexOf(use[0])) gone = x; // "whimsicott mette tailwind": not one of mine
          if (onto && !(isW(p, 'with') && x.mon.refs[0] && x.side !== 1)) aims.push(ref(x, 1)); else users.push(ref(x, 0));
        });
        if (theirs) return 'foe';
        if (gone) return notIn(gone);
        if (users.some(r => r[0])) return 'foe';
        if (users.length > 1 && aims.length > 1) return 'chi colpisce chi? Scrivi due frasi';
        if (c.but && !aims.length && prev && prev.last && prev.last.t === 'avoid' && prev.last.foe) return 'su chi?';
        if (say(/^doppi[ao]$/) && !aims.length && users.length !== 2) return '';
        if (!aims.length && l.some((x, i) => isW(x, 'to') && l[i + 1] && /^(di|lui|lei)$/.test(l[i + 1].w || '')) && mem.foe) aims.push(mem.foe);
        if (!aims.length && !neg && has('attack') && l.some(x => /^(lo|la)$/.test(x.w || '') || /l[oa]$/.test(x.w || '') && isW(x, 'attack'))) { const t = c.conds.flatMap(q => q.l.filter(x => x.t === 'mon' && x.mon.refs[1] && x.side !== 0)); if (t.length === 1) aims.push([1, t[0].mon.refs[1]]); else if (mem.foe && !t.length) aims.push(mem.foe); }
        const hisOwn = l.findIndex((x, i) => isW(x, 'foe') && /^(suo|sua)$/.test(x.w) && !(l[i + 1] && l[i + 1].t === 'mon') && l[i - 1] && /^(al|sul|a|su)$/.test(l[i - 1].w)); // "fake out al suo"
        if (hisOwn >= 0) { if (users.length !== 1 || !M[1].has(users[0][1])) return ''; aims.push([1, users[0][1]]); }
        for (const m of use) {
          const name = ctx.moves[m.id] ? ctx.moves[m.id][0] : m.id, moveOf = p => p.moves.includes(m.id) ? m.id : PROTECTS.includes(m.id) ? p.moves.find(q => PROTECTS.includes(q)) : null;
          let who = users.slice();
          if (!who.length) {
            const can = ctx.me.filter(moveOf), four = orders.filter(o => o.t === 'lead' || o.t === 'back' || o.t === 'bring').flatMap(o => o.who.map(r => r[1])), here = can.filter(p => four.includes(p.id));
            const lead = orders.filter(o => o.t === 'lead').flatMap(o => o.who.map(r => r[1])), front = can.filter(p => lead.includes(p.id));
            if (!can.length) return 'Nessuno dei tuoi ha ' + name;
            const paired = c.poi && can.filter(p => c.poi.some(m => p.moves.includes(m) && ctx.me.filter(q => q.moves.includes(m)).length === 1)); // "protect t1 poi calm mind"
            const got = can.length === 1 ? can[0] : paired && paired.length === 1 && !mem.user ? paired[0] : mem.user && can.find(p => p.id === mem.user[1]) || (front.length === 1 ? front[0] : here.length === 1 ? here[0] : mem.me && can.find(p => p.id === mem.me[1]));
            // left out: by all who have it; an attack on somebody: the first of them on the field
            const some = four.length >= 4 ? here : can, open = !got && (neg || aims.length && !aims.some(x => !x[0]) && ctx.moves[m.id] && ctx.moves[m.id][1] !== 'St');
            if (!got && !open) return 'Chi usa ' + name + '? Può farlo ' + can.map(p => p.name).join(' o ');
            who = open ? some.map(p => [0, p.id]) : [[0, got.id]]; if (open && who.length > 1) who = [Object.assign(who[0], { all: who.slice() })];
          }
          for (const r of who) {
            const p = M[0].get(r[1]), mid = moveOf(p);
            if (m.n > 1 && neg) return '';
            if (!mid) return p.name + ' non ha ' + name;
            const o = { t: neg ? 'avoid' : 'move', who: r.all || [r], move: mid }, foes = aims.filter(x => x[0]);
            if (foes.length) o.foe = foes; if (r.all) { if (!neg) o.one = true; delete r.all; }
            if (has('rep') || has('solo') && !W || c.rep || c.conds.some(x => x.rep)) o.rep = true;
            if (foes.length && !neg && ctx.immune && foes.every(f => ctx.immune(mid, f[1], r[1]))) o.warn = foes.map(nm).join(' e ') + ' è immune a ' + name;
            if (m.n > 1 && !neg && !U) { o.rep = true; o.until = { k: 'used', who: [r], move: mid, n: m.n }; } // "due calm mind"
            const b = prev && prev.last; // "prima coil, poi hypnosis": the second waits for the first
            if (c.join === 'poi' && !neg && !W && b && b.t === 'move' && same(b.who, [r]) && b.move !== mid && !PROTECTS.includes(b.move) && ctx.moves[b.move][1] === 'St' && ![].concat(b.when || []).some(q => q.k === 'turn')) o.when = later(b);
            push(o); if (!o.one) mem.user = r;
            if (o.until && o.until.k === 'ko' && foes.length === 1 && same(o.until.who, foes)) delete o.until; // on that target: it ends by itself
          }
        }
        // "flip turn con basculegion, dentro pelipper" is read by the next clause
        return true;
      }
      // moving in and out
      const place = l.findIndex((x, i) => x.t === 'w' && x.w === 'posto' && isW(l[i + 1], 'with'));
      const mine = mons.filter(x => x.mon.refs[0] && x.side !== 1), lastMine = () => mem.me;
      const alive = say(/^(viv[oa])$/);
      if (neg && (has('swap') || has('stay')) && mine.length > 1 && !has('and')) return '';
      if (neg && has('ko') && mine.length && !has('attack')) return push({ t: 'keep', who: mine.map(x => ref(x, 0)) }); // "non far morire raichu"
      if ((has('stay') || say(/^sta$/)) && say(/^fuori$/)) { // "resta fuori": it does not come in
        const who = only(0, 0); if (neg || !who.length || mons.length !== who.length) return '';
        if (!W && !U) { orders.push({ t: 'back', who }); return true; } return push({ t: 'keep', who });
      }
      if (has('stay') && !alive || has('keep') && inField || say(/^lascia/) && inField || neg && (has('swap') || has('leave') || has('remove') && mine.length && !mons.some(x => !x.mon.refs[0]))) {
        let who = only(0, 0); if (!who.length && lastMine()) who = [lastMine()]; if (!who.length) return '';
        return push({ t: 'stay', who });
      }
      if (neg && has('in') && (mine.length || pron)) { // "non farlo entrare prima"
        let who = only(0, 0); if (!who.length && lastMine()) who = [lastMine()]; if (!who.length) return '';
        const old = orders.find(o => o.t === 'keep' && o.who.some(r => same(r, who[0]))); if (old) { if (U && !old.until) old.until = U; return true; }
        return push({ t: 'keep', who });
      }
      if (place >= 0 && mine.length) {
        const i = l.findIndex((x, k) => k > place && x.t === 'mon'), out = l[i] ? [ref(l[i], 0)] : mem.me ? [mem.me] : [], who = mine.filter(x => x !== l[i]).map(x => ref(x, 0));
        return who.length && out.length ? push({ t: 'in', who, out }) : '';
      }
      if (has('swap')) {
        if (mine.length >= 2) return push({ t: 'in', who: [ref(mine[1], 0)], out: [ref(mine[0], 0)] });
        const i = mine.length ? l.indexOf(mine[0]) : -1, p = l[i - 1], who = mine.length ? [ref(mine[0], 0)] : pron && mem.me ? [mem.me] : []; if (!who.length) return '';
        const hurt = (pron || c.conds.some(x => x.l.some(q => /^(lo|la)$/.test(q.w || '')))) && W && !Array.isArray(W) && W.who && W.who.length === 1 && !W.who[0][0] && who[0][1] !== W.who[0][1] ? [W.who[0]] : null; // "se X scende sotto..., cambialo con Y"
        return push(p && /^(in|su|con|a|per)$/.test(p.w) ? hurt ? { t: 'in', who, out: hurt } : { t: 'in', who } : { t: 'leave', who });
      }
      const foeOnly = mons.some(x => !x.mon.refs[0] || x.side === 1);
      if ((has('leave') || has('remove') && !foeOnly && !(has('remove') && !mine.length)) && !(say(/^fuori$/) && say(/^(fai|fare|far)$/)) && !has('ko')) {
        const who = mine.length ? mine.map(x => ref(x, 0)) : pron && mem.me ? [mem.me] : []; if (!who.length) return '';
        if (who.length === 2 && say(/^per$/)) return push({ t: 'in', who: [who[1]], out: [who[0]] });
        push({ t: 'leave', who }); if (has('remove') && !inField && mine.some(x => x.mon.refs[1] && x.side !== 0)) orders[orders.length - 1].unsure = 1; return true;
      }
      if (has('in') || say(/^(ingresso)$/)) {
        const who = mine.length ? mine.map(x => ref(x, 0)) : pron && mem.me ? [mem.me] : [];
        if (who.length) { const per = l.findIndex(x => x.w === 'per'), o = { t: 'in', who: [who[0]] }; if (who.length > 1 && per >= 0) o.out = [who[1]]; else if (who.length > 1) o.who = who; return push(o); }
        if (!foeOnly) return '';
      }
      // who must fall first, who must be left alone
      if (has('attack') || has('remove') || say(/^fuori$/) || has('ko') || say(/^(tutto|tutti)$/) && has('to')) {
        const who = [], foe = [];
        mons.forEach(x => { if (isWithMine(c, x)) who.push(ref(x, 0)); else foe.push(ref(x, 1)); });
        const f0 = mons[0], v0 = l.findIndex(x => x.t === 'w' && /^(attacca|attaccano|attaccher\w*|colpisce|colpiscono|picchia|picchiano|mena|menano|uccide|uccidono|elimina|eliminano)$/.test(x.w)); // "salamence e gengar attaccano forte"
        if (f0 && v0 > l.indexOf(f0) && (!f0.mon.refs[0] || f0.side === 1) && !isW(l[l.indexOf(f0) - 1], 'to')) return mons.some(x => x.mon.refs[0] && x.side !== 1) ? '' : 'foe';
        const vb = l.findIndex(x => isW(x, 'attack') || isW(x, 'remove')); // "raichu e basculegion attaccano pelipper"; "raichu va eliminato" is the target
        if (!who.length && vb > 0 && mons.some(x => l.indexOf(x) > vb)) { const b = mons.filter(x => l.indexOf(x) < vb); if (b.every(x => x.mon.refs[0] && x.side !== 1)) { foe.splice(0, b.length); who.push(...b.map(x => [0, x.mon.refs[0]])); } }
        let f = foe.filter(r => r[0]); if (f.some((r, i) => f.findIndex(q => same(q, r)) !== i)) return ''; // "raichu contro raichu"
        const free = say(/^attacc/) && !(l.length > 1 && isW(l[l.length - 1], 'attack') && /at[oaie]$/.test(l[l.length - 1].w));
        if (!f.length && (pron || !mons.length && !free) && mem.foe) f = [mem.foe];
        if (!f.length && !pron && free && mons.every((x, i) => isWithMine(c, x) || l.indexOf(x) < l.findIndex(q => isW(q, 'attack')) || i && mons.every(y => l.indexOf(y) < l.findIndex(q => isW(q, 'attack')))) && mons.every(x => x.mon.refs[0] && x.side !== 1) && !say(/^(doppi[ao]|double|focus\w*|priorita|giu|target\w*)$/)) { // "poi attacca", "non attaccare con X": anybody
          const b = prev && prev.last, all = say(/^(attaccate|attacchiamo|tutt[oi]|entramb[ie])$/), same1 = b && b.t === 'move' && !neg;
          const by = mons.length ? mons.map(x => ref(x, 0)) : all ? [] : same1 ? b.who.slice() : c.join === 'poi' && b && (b.who || []).length ? b.who.slice() : [];
          const o = { t: 'attack', who: by }; if (neg) o.not = true;
          if (c.join === 'poi' && !neg && !W && same1) o.when = later(b);
          return push(o);
        }
        if (!f.length) return '';
        const cat = say(/^fisic/) ? 'Physical' : say(/^special/) ? 'Special' : undefined;
        if (neg) { const o = { t: 'spare', foe: f, who }; if (cat) o.cat = cat; return push(o); }
        // what he takes care of, not a ranking: "per eliminare A, B e C", "attacca A e B"
        if (l.some(x => x.role) || f.length > 1 && !RANK.test(src) && !ranked) return push({ t: 'focus', foe: f, who, any: true });
        for (const r of f) {
          const old = orders.find(o => o.t === 'focus' && same(o.foe[0], r) && same(o.who, who));
          if (old) { if (!W && !U) continue; if (!old.when && W && !([].concat(W)[0].k === 'field' && same([].concat(W)[0].who, [r]))) { /* a second order with its own time */ } else continue; }
          const o = { t: 'focus', foe: [r], who }; push(o);
          if (o.when && !Array.isArray(o.when) && o.when.k === 'field' && !o.when.not && o.when.who.length === 1 && same(o.when.who[0], r)) delete o.when; // "appena entra": it holds only on the field anyway
          if (o.until && o.until.k === 'ko' && same(o.until.who, [r])) delete o.until;
        }
        return true;
      }
      // who must be kept for later
      if (say(/^(sacrific|perd)/) && !neg) return '';
      if (has('keep') || has('late') || say(/^(vivo|viva)$/)) {
        let who = mine.length ? mine.map(x => ref(x, 0)) : pron && mem.me ? [mem.me] : [];
        const i = l.findIndex(x => x.w === 'per'), t = i >= 0 ? l.slice(i).find(x => x.t === 'mon' && (!x.mon.refs[0] || x.side === 1 || mine.length > 1)) : null;
        if (t && mine.includes(t)) who = who.filter(r => r[1] !== t.mon.refs[0]);
        if (!who.length) return '';
        const o = { t: 'keep', who }; if (t) o.until = { k: 'field', who: [ref(t, 1)] };
        else if (W) { o.until = W; orders.push(o); return true; } // "solo alla fine, quando...": kept until then
        return push(o);
      }
      if (has('bring') || has('use') && mine.length && !foeOnly && !say(/^(fa|fai|fare|fara|mette|metti|mettere)$/)) { const who = only(0, 0); if (has('use') && !has('bring') && who.length === 1 && W) return push({ t: 'in', who }); if (!who.length || four4) return four4; orders.push({ t: 'bring', who }); return true; }
      // "ttar solo quando pelipper e morto", "basculegion quando finisce la pioggia"
      if (mine.length && c.conds.length && !foeOnly) return push({ t: 'in', who: mine.map(x => ref(x, 0)) });
      return '';
    }

    // ---------- what belongs together ----------
    // "aspetta a megaevolvere X ... quando cade Y puoi megaevolvere"
    for (let i = 1; i < orders.length; i++) {
      const b = orders[i], a = orders.slice(0, i).reverse().find(o => o.t === b.t);
      if (b.t === 'mega' && a && a.open && !b.open && b.when && (!b.who.length || same(a.who, b.who))) { if (a.who.length) b.who = a.who; b.how = 'may'; b.src = a.src + ' ... ' + b.src; orders.splice(orders.indexOf(a), 1); i--; continue; }
      const p = orders[i - 1];
      if (b.t === 'in' && !b.out && p.t === 'leave' && same(p.when, b.when || p.when)) { b.out = p.who; if (p.when) b.when = p.when; b.src = p.src + ' e ' + b.src; orders.splice(i - 1, 1); i--; }
      else if (b.t === 'in' && !b.out && (!b.when || same(b.when, p.when)) && p.t === 'move' && ['uturn', 'voltswitch', 'flipturn', 'partingshot'].includes(p.move)) { b.out = p.who; if (p.when) b.when = [].concat(p.when).map(x => x.k === 'turn' ? { k: 'turn', n: x.n, from: true } : x)[0]; }
    }
    for (let i = 1; i < orders.length; i++) {
      const b = orders[i], a = b.t === 'mega' && b.when && !b.until && orders.slice(0, i).find(o => o.t === 'mega' && o.how === b.how && o.how !== 'never' && o.when && !o.until && same(o.who, b.who) && !Array.isArray(o.when) && !Array.isArray(b.when));
      if (a) { a.when = either(a.when, b.when); a.src += ' ... ' + b.src; orders.splice(i--, 1); }
    }
    { const br = orders.filter(o => o.t === 'bring'), bk = orders.filter(o => o.t === 'back'); if (br.length === 1 && br[0].who.length === 2 && bk.length === 1 && bk[0].who.length === 2 && !orders.some(o => o.t === 'lead') && !bk[0].who.some(r => br[0].who.some(q => same(q, r)))) br[0].t = 'lead'; }
    const ld = orders.find(o => o.t === 'lead'); // "parti con A e B, poi C e D"
    if (ld && ld.who.length > 2) { const l = ld.who.splice(2), bk = orders.find(o => o.t === 'back'); if (bk) bk.who.push(...l); else orders.splice(orders.indexOf(ld) + 1, 0, { t: 'back', who: l, src: ld.src }); }
    const bare = o => JSON.stringify(Object.assign({}, o, { src: '' })); // said twice
    for (let i = orders.length - 1; i > 0; i--) if (orders.slice(0, i).some(o => bare(o) === bare(orders[i]))) orders.splice(i, 1);
    const holders = ctx.me.filter(p => p.mega), four = orders.filter(o => ['lead', 'back', 'bring'].includes(o.t)).flatMap(o => o.who.map(r => r[1]));
    for (let i = orders.length - 1; i >= 0; i--) {
      const o = orders[i]; delete o.open; if (o.unsure) { delete o.unsure; if (o.t === 'leave') { orders.splice(i, 1); rest.push({ text: o.src, why: 'il tuo o il suo ' + nm(o.who[0]) + '? Scrivi «il mio» o «il suo»' }); continue; } } if (o.vague) { orders.splice(i, 1); rest.push({ text: o.src, why: 'fino a quando? Scrivi la condizione, per esempio «finché non cade il suo Raichu»' }); continue; }
      if (o.t === 'mega' && !o.who.length && o.how !== 'never') {
        const l = holders.filter(p => four.includes(p.id)), one = mem.mega ? M[0].get(mem.mega[1]) : l.length === 1 ? l[0] : holders.length === 1 ? holders[0] : null;
        if (one) o.who = [[0, one.id]]; else { orders.splice(i, 1); rest.push({ text: o.src, why: holders.length ? 'Chi megaevolve? Può farlo ' + holders.map(p => p.name).join(' o ') : 'Nessuno dei tuoi ha una Megapietra' }); }
      }
    }
    // the same lead, back... said twice
    for (const t of ['lead', 'back', 'bring', 'out', 'late']) {
      const l = orders.filter(o => o.t === t);
      l.slice(1).forEach(o => { l[0].who.push(...o.who); l[0].src += ' ... ' + o.src; orders.splice(orders.indexOf(o), 1); });
      if (l[0]) l[0].who = l[0].who.filter((r, i, x) => x.findIndex(q => same(q, r)) === i);
    }
    return { orders, rest };
  }

  // ---------- what the orders say about the four ----------
  function want(orders, ctx) {
    const ids = t => orders.filter(o => o.t === t).flatMap(o => o.who.map(r => r[1])), uniq = l => l.filter((x, i) => l.indexOf(x) === i);
    const said = uniq(ids('lead')), lead = said.slice(0, 2), out = uniq(ids('out')), warn = [];
    let must = uniq(said.slice(2).concat(ids('back'), ids('bring'), ids('late')));
    const mega = orders.filter(o => o.t === 'mega' && o.how !== 'never' && o.who.length === 1), m = uniq(mega.map(o => o.who[0][1])), late = uniq(ids('back').concat(ids('keep'), ids('late'), ids('in'))).filter(x => !lead.includes(x));
    const four = () => uniq(lead.concat(must));
    if (four().length > 4) warn.push('Hai indicato più di 4 Pokémon: valgono i primi 4.');
    must = four().slice(0, 4).filter(x => !lead.includes(x));
    // who has an order of its own is brought while there is room; who moves on turn 1 leads
    const busy = m.concat(orders.filter(o => ['move', 'keep', 'in', 'stay', 'leave'].includes(o.t)).flatMap(o => o.who.concat(o.out || []).map(r => r[1])));
    for (const x of uniq(busy)) if (!four().includes(x)) { if (four().length < 4 && !out.includes(x)) must.push(x); else warn.push((ctx.me.find(p => p.id === x) || {}).name + ' ha un ordine ma non è tra i 4.'); }
    if (lead.length < 2) for (const o of orders) if (o.t === 'move' && [].concat(o.when || []).some(c => c.k === 'turn' && c.n === 1)) for (const r of o.who) if (lead.length < 2 && !lead.includes(r[1]) && !late.includes(r[1]) && must.includes(r[1])) lead.push(r[1]);
    must = must.filter(x => !lead.includes(x));
    if (!lead.length && !must.length && !out.length) return warn.length ? { none: 1, warn } : null;
    return { lead, must, out, late: late.filter(x => must.includes(x)), mega: m.length === 1 && four().includes(m[0]) ? m[0] : null, warn };
  }

  // ---------- orders -> Italian ----------
  const nameIn = (r, ctx) => { const p = (r[0] ? ctx.foe : ctx.me).find(x => x.id === r[1]); return p ? p.name.replace(/-Mega.*$/, '') : r[1]; };
  const mineName = (l, ctx) => l.map(r => nameIn(r, ctx)).join(' e ');
  const ART = r => r[0] ? 'il suo ' : 'il tuo ';
  const list = (c, ctx, pre) => c.who.map(r => pre(r) + nameIn(r, ctx)).join(c.all ? ' e ' : ' o ');
  const del = r => r[0] ? 'del suo ' : 'del tuo ';
  function sayCond(c, ctx, until) {
    if (Array.isArray(c)) return c.map((x, i) => sayCond(x, ctx, until)).join(' e ');
    const no = !!c.not;
    if (c.k === 'or') return c.list.map(x => sayCond(x, ctx, until)).join(' o ');
    if (c.k === 'used') { const m = (ctx.moves[c.move] ? ctx.moves[c.move][0] : c.move) + (c.n > 1 ? ' ' + c.n + ' volte' : ''), w = (c.who[0][0] ? 'il suo ' : '') + mineName(c.who, ctx); return until ? 'finché ' + w + (no ? ' usa ' : ' non ha usato ') + m : no ? 'se ' + w + ' non ha usato ' + m : 'dopo che ' + w + ' ha usato ' + m; }
    if (c.k === 'safe') { const w = mineName(c.who, ctx); return (until ? 'finché ' : 'se ') + w + (no === !!until ? ' non rischia il KO' : ' rischia il KO'); }
    if (c.k === 'turn') return until ? 'fino al turno ' + (c.n - 1) : c.from ? 'dal turno ' + c.n : 'al turno ' + c.n;
    if (c.k === 'ko' && c.left) return (until ? 'finché non resta' : 'quando resta') + (c.left.length > 1 ? 'no solo ' : ' solo ') + c.left.map(r => 'il suo ' + nameIn(r, ctx)).join(' e ');
    if (c.k === 'ko') return until ? (no ? 'finché è KO ' : 'fino al KO ') + list(c, ctx, del) : no ? 'finché ' + (c.who.length > 1 ? 'sono vivi ' : 'è vivo ') + list(c, ctx, ART) : 'dopo il KO ' + list(c, ctx, del);
    if (c.k === 'field') return (until ? (no ? 'finché è in campo ' : 'finché non entra ') : no ? 'se non è in campo ' : 'con ') + list(c, ctx, ART) + (until || no ? '' : ' in campo');
    if (c.k === 'seen') return (until ? 'finché non si vede ' : no ? 'se non si è visto ' : 'se si è visto ') + list(c, ctx, ART);
    if (c.k === 'mega') { const w = c.who && c.who.length ? list(c, ctx, del) : c.side ? 'avversaria' : 'tua'; return (until ? 'fino alla Mega ' : no ? 'prima della Mega ' : 'dopo la Mega ') + w; }
    if (c.k === 'lost') return (until ? 'finché non ' : 'dopo che ') + (c.side ? 'lui ha perso ' : 'hai perso ') + c.n + ' Pokémon';
    if (c.k === 'hp') return (until ? 'finché non va sotto il ' : no ? 'sopra il ' : 'sotto il ') + c.lt + '% dei PS ' + list(c, ctx, del);
    const n = FX_NAME[c.id] + (c.side === 1 ? ' avversario' : c.side === 0 ? ' tuo' : '');
    return until ? (c.end ? 'fino alla fine: ' + n : no ? 'finché c’è ' + n : 'finché non c’è ' + n) : c.end ? 'quando finisce ' + n : no ? 'senza ' + n : 'con ' + n;
  }
  function say(o, ctx) {
    const who = o.one && o.who.length > 1 ? o.who.map(r => nameIn(r, ctx)).join(' o ') : mineName(o.who || [], ctx), foe = (o.foe || []).map(r => 'il suo ' + nameIn(r, ctx)).join(' e '), on = (o.foe || []).length ? ' ' + o.foe.map(r => 'sul suo ' + nameIn(r, ctx)).join(' o ') : '', move = o.move && ctx.moves[o.move] ? ctx.moves[o.move][0] : o.move;
    const t = (o.when ? ', ' + sayCond(o.when, ctx) : '') + (o.until ? ', ' + sayCond(o.until, ctx, true) : ''), many = (o.who || []).length > 1 && !o.one, plus = (o.who || []).map(r => nameIn(r, ctx)).join(' + ');
    switch (o.t) {
      case 'lead': return 'Lead: ' + plus;
      case 'back': return 'Back: ' + plus;
      case 'bring': return 'Porta: ' + plus;
      case 'out': return 'Resta a casa: ' + plus;
      case 'late': return 'Non parte: ' + plus;
      case 'mega': return (o.how === 'never' ? (who || 'Nessuno') + ' non megaevolve' : who + (o.how === 'may' ? (o.when ? ' può megaevolvere solo' : ' può megaevolvere') : ' megaevolve' + (o.when ? '' : ' appena possibile'))) .replace(/^Nessuno non/, 'Nessuno') + t.replace(o.how === 'may' && o.when ? /^,/ : /^$/, '');
      case 'move': if (o.until && o.until.k === 'used' && o.until.move === o.move) return who + ' usa ' + move + ' ' + o.until.n + ' volte' + on + (o.when ? ', ' + sayCond(o.when, ctx) : '');
        return (x => many ? x : x.replace(who + ' ', '\u0001').split(' ' + who + ' ').join(' ').replace('\u0001', who + ' '))(who + (many ? ' usano ' : ' usa ') + move + on + (o.rep ? ', ogni volta che può' : '') + (o.when || o.rep ? '' : (o.foe || []).length && ctx.moves[o.move] && ctx.moves[o.move][1] !== 'St' ? ', quando è in campo' : ', appena può') + t);
      case 'avoid': return who + (many ? ' non usano ' : ' non usa ') + move + on + t;
      case 'focus': if (o.any) { const n = o.foe.map(r => nameIn(r, ctx)), one = n.length < 2; return (who ? who + (many ? ' attaccano ' : ' attacca ') : 'Attacca ') + (one ? 'il suo ' + n[0] : 'i suoi ' + n.slice(0, -1).join(', ') + ' e ' + n[n.length - 1]) + (t || (one ? ', quando è in campo' : ', quando sono in campo')); }
        return 'Colpisci per primo ' + foe + (who ? ' con ' + who : '') + t;
      case 'attack': return (x => many || !who ? x : x.replace(', dopo che ' + who + ' ha', ', dopo che ha'))((who || 'Tutti') + (o.not ? ' non' : '') + (many || !who ? ' attaccano' : ' attacca') + t);
      case 'spare': return 'Non attaccare ' + foe + (o.cat === 'Physical' ? ' con mosse fisiche' : o.cat === 'Special' ? ' con mosse speciali' : '') + (who ? ' con ' + who : '') + t;
      case 'keep': return 'Conserva ' + who + (o.until || o.when ? '' : ' per il finale') + t;
      case 'in': return 'Entra ' + who + ((o.out || []).length ? ' al posto di ' + mineName(o.out, ctx) : '') + (o.when ? '' : (o.out || []).length ? '' : ', al primo cambio utile') + t;
      case 'leave': return 'Esce ' + who + t;
      case 'stay': return who + (many ? ' restano' : ' resta') + ' in campo' + t;
    }
    return '';
  }

  // ---------- corrections with the menus ----------
  function fields(o, ctx) {
    const J = JSON.stringify, out = [], me = ctx.me.map(p => [J([0, p.id]), nameIn([0, p.id], ctx)]), foe = ctx.foe.map(p => [J([1, p.id]), nameIn([1, p.id], ctx)]);
    const one = (k, label, l, r, opt) => out.push({ k, label, v: r && r.length === 1 ? J(r[0]) : r && r.length ? J(r) : '', opts: (opt ? [['', opt]] : []).concat(r && r.length > 1 ? [[J(r), r.map(x => nameIn(x, ctx)).join(o.one && k === 'who' ? ' o ' : ' + ')]] : [], l) });
    if (['lead', 'back', 'bring', 'out', 'late'].includes(o.t)) {
      const n = o.t === 'lead' || o.t === 'back' ? 2 : Math.max(1, o.who.length);
      for (let i = 0; i < n; i++) out.push({ k: 'who' + i, label: 'Pokémon ' + (i + 1), v: o.who[i] ? J(o.who[i]) : '', opts: [['', 'Sceglie l’IA']].concat(me) });
      return out;
    }
    if (o.t === 'mega') { one('who', 'Chi', me.filter((x, i) => ctx.me[i].mega), o.who, o.how === 'never' ? 'Nessuno' : ''); out.push({ k: 'how', label: 'Mega', v: o.how, opts: [['must', 'Megaevolve'], ['may', 'Può megaevolvere'], ['never', 'Non megaevolve']] }); }
    else if (['focus', 'spare'].includes(o.t)) { one('foe', 'Bersaglio', foe, o.foe); one('who', 'Con', me, o.who, 'Tutti'); }
    else one('who', 'Chi', me, o.who, o.t === 'attack' ? 'Tutti' : '');
    if (o.t === 'move' || o.t === 'avoid') {
      const p = ctx.me.find(x => o.who.length && x.id === o.who[0][1]), l = (p ? p.moves : []).filter(m => ctx.moves[m]).map(m => [m, ctx.moves[m][0]]);
      out.push({ k: 'move', label: 'Mossa', v: o.move, opts: l }); one('foe', 'Bersaglio', foe, o.foe, 'Sceglie l’IA');
    }
    if (o.t === 'in') one('out', 'Al posto di', me, o.out, 'Sceglie l’IA');
    const C = [{ k: 'turn', n: 1 }, { k: 'turn', n: 2 }, { k: 'turn', n: 3 }, { k: 'turn', n: 2, from: true }, { k: 'turn', n: 3, from: true }]
      .concat(ctx.foe.map(p => ({ k: 'ko', who: [[1, p.id]] })), ctx.me.map(p => ({ k: 'ko', who: [[0, p.id]] })), ctx.foe.map(p => ({ k: 'field', who: [[1, p.id]] })));
    const pick = (k, label, none, cur, until) => { const l = C.filter(c => !until || c.k !== 'turn' || c.from).map(c => [J(c), sayCond(c, ctx, until)]); if (cur && !l.some(x => x[0] === J(cur))) l.unshift([J(cur), sayCond(cur, ctx, until)]); out.push({ k, label, v: cur ? J(cur) : '', opts: [['', none]].concat(l) }); };
    if (o.t === 'move' && (o.who || []).length === 1) C.unshift({ k: 'safe', who: [o.who[0]] });
    // more conditions: one is enough, or all of them
    if (o.when && (Array.isArray(o.when) ? o.when.length > 1 : o.when.k === 'or' || o.when.k === 'ko' && o.when.who.length > 1)) out.push({ k: 'join', label: 'Condizioni', v: Array.isArray(o.when) || o.when.all ? 'and' : 'or', opts: [['or', 'Ne basta una'], ['and', 'Servono tutte']] });
    pick('when', 'Quando', o.t === 'mega' && o.how !== 'never' || o.t === 'move' ? 'Appena può' : o.t === 'in' ? (o.out || []).length ? 'Appena può' : 'Al primo cambio utile' : o.t === 'leave' ? 'Subito' : 'Sempre', o.when);
    if (!['mega', 'in', 'leave'].includes(o.t)) pick('until', 'Fino a quando', 'Sempre', o.until, true);
    return out;
  }
  function set(o, k, v) {
    o = JSON.parse(JSON.stringify(o)); delete o.warn;
    const at = /^who(\d)$/.exec(k);
    if (at) { const l = o.who.slice(); l[+at[1]] = v ? JSON.parse(v) : null; o.who = l.filter((x, i) => x && l.findIndex(y => y && y[1] === x[1]) === i); }
    else if (k === 'who' || k === 'foe' || k === 'out') { const r = v ? JSON.parse(v) : []; o[k] = r.length && !Array.isArray(r[0]) ? [r] : r; if (k === 'who' && o[k].length < 2) delete o.one; }
    else if (k === 'join') {
      const w = o.when;
      if (w && w.k === 'ko') { if (v === 'and') w.all = true; else delete w.all; }
      else if (w && v === 'and' && w.k === 'or') o.when = w.list; else if (Array.isArray(w) && v === 'or') o.when = { k: 'or', list: w };
    }
    else if (k === 'when' || k === 'until') { if (v) o[k] = JSON.parse(v); else delete o[k]; }
    else o[k] = v;
    return o;
  }

  // The orders as worker.js wants them. A Pokemon or a move that is no longer in the team makes its order fall: see valid().
  function valid(o, ctx) {
    const has = r => (r[0] ? ctx.foe : ctx.me).some(p => p.id === r[1]), cond = c => !c || flat([].concat(c)).every(x => (x.who || []).every(has) && (x.k !== 'used' || x.who.every(r => ctx[r[0] ? 'foe' : 'me'].find(p => p.id === r[1]).moves.includes(x.move))));
    if (!(o.who || []).concat(o.foe || [], o.out || []).every(has) || !cond(o.when) || !cond(o.until)) return false;
    if (['lead', 'back', 'bring', 'out', 'late', 'keep', 'in', 'leave', 'stay', 'move', 'avoid'].includes(o.t) && !(o.who || []).length) return false;
    if (['focus', 'spare'].includes(o.t) && !(o.foe || []).length) return false;
    if (o.t === 'mega' && (o.how !== 'never' && !o.who.length || o.who.some(r => !ctx.me.find(p => p.id === r[1]).mega))) return false;
    return !(o.t === 'move' || o.t === 'avoid') || o.who.every(r => ctx.me.find(p => p.id === r[1]).moves.includes(o.move));
  }
  const BATTLE = ['mega', 'attack', 'move', 'avoid', 'focus', 'spare', 'keep', 'in', 'leave', 'stay'];
  function job(orders, ctx) {
    const ix = r => [r[0], (r[0] ? ctx.foe : ctx.me).findIndex(p => p.id === r[1])], cond = c => !c ? undefined : Array.isArray(c) ? c.map(cond) : Object.assign({}, c, c.who ? { who: c.who.map(ix) } : null, c.list ? { list: c.list.map(cond) } : null);
    const ok = orders.filter(o => valid(o, ctx)), w = want(ok, ctx), at = l => l.map(x => ctx.me.findIndex(p => p.id === x));
    const l = ok.filter(o => BATTLE.includes(o.t)).map(o => { const x = { t: o.t, who: (o.who || []).map(ix), foe: (o.foe || []).map(ix), out: (o.out || []).map(ix), when: cond(o.when), until: cond(o.until) }; for (const k of ['move', 'how', 'rep', 'cat', 'any', 'not', 'one']) if (o[k] !== undefined) x[k] = o[k]; return x; });
    return { list: l, want: w && !w.none ? { lead: at(w.lead), must: at(w.must), out: at(w.out), late: at(w.late), mega: w.mega ? at([w.mega])[0] : null } : null };
  }

  // A plan learnt from a similar match-up. What names a Pokemon that is not in these teams does not hold: an order never becomes unconditional
  // because its condition cannot come true. A list keeps those that are here; "if X is not there" with X missing is true, and falls away.
  function adapt(orders, ctx) {
    const out = [], off = [], mon = r => (r[0] ? ctx.foe : ctx.me).find(p => p.id === r[1]), knows = (r, m) => !!mon(r) && mon(r).moves.includes(m);
    for (const o0 of orders) {
      const o = JSON.parse(JSON.stringify(o0)); let why = '';
      const gone = r => { why = why || (ctx.names && ctx.names[r[1]] || r[1]) + (r[0] ? ' non è nel team avversario' : ' non è nel tuo team'); return false; };
      const keep = l => l.filter(r => mon(r) || gone(r)), able = (l, m) => l.filter(r => knows(r, m) || (why = why || mon(r).name + ' non ha ' + (ctx.moves[m] ? ctx.moves[m][0] : m), false));
      // -> true (holds anyway), false (can never hold) or the condition for these teams
      const cond = (c, until) => {
        if (Array.isArray(c)) { const l = c.map(x => cond(x, until)); if (l.includes(false)) return false; const k = l.filter(x => x !== true); return !k.length ? true : k.length > 1 ? k : k[0]; }
        if (c.k === 'or') { const l = c.list.map(x => cond(x, until)); if (l.includes(true)) return true; const k = l.filter(Boolean); return !k.length ? false : k.length > 1 ? Object.assign({}, c, { list: k }) : k[0]; }
        if (c.left) { if (keep(c.left).length < c.left.length) return false; const l = ctx.foe.filter(p => !c.left.some(r => r[1] === p.id)); return l.length ? Object.assign({}, c, { who: l.map(p => [1, p.id]) }) : false; }
        if (!c.who || !c.who.length) return c;
        let l = keep(c.who); if (c.k === 'used') l = able(l, c.move);
        if (l.length === c.who.length) return c;
        if (l.length && !(c.all && c.k !== 'ko')) return Object.assign({}, c, { who: l });
        return !until && !!c.not && ['field', 'seen', 'mega'].includes(c.k);
      };
      let ok = true;
      for (const k of ['who', 'foe', 'out']) if (o[k] && o[k].length) { o[k] = keep(o[k]); if (k === 'who' && (o.t === 'move' || o.t === 'avoid')) o.who = able(o.who, o.move); if (k === 'who' && o.t === 'mega') o.who = o.who.filter(r => mon(r).mega || (why = why || mon(r).name + ' non ha la Megapietra', false)); if (!o[k].length) ok = false; }
      if (o.one && o.who.length < 2) delete o.one;
      for (const k of ['when', 'until']) if (ok && o[k]) { const c = cond(o[k], k === 'until'); if (c === false) ok = false; else if (c === true) delete o[k]; else o[k] = c; }
      if (ok && valid(o, ctx)) out.push(o); else off.push({ o: o0, why: why || 'non vale con questi team' });
    }
    return { orders: out, off };
  }

  const bare = o => { const x = Object.assign({}, o); for (const k of ['src', 'warn', 'skip']) delete x[k]; return JSON.stringify(Object.keys(x).filter(k => x[k] !== undefined).sort().map(k => [k, x[k]])); };
  function write(orders, ctx) {
    const lines = [], kept = [], lost = [], up = t => t.charAt(0).toUpperCase() + t.slice(1), clean = r => !r.rest.length;
    for (const o of orders) {
      const t = say(o, ctx), plainer = Object.assign({}, o); delete plainer.when; delete plainer.until;
      const main = say(plainer, ctx).replace(/, (?:appena può|quando è in campo|quando sono in campo|al primo cambio utile)$/, ''), when = o.when ? sayCond(o.when, ctx) : '', C = [t, t.replace(/, (?=al turno|dal turno|fino al turno)/, ' '), t.replace(/, quando (è|sono) in campo$/, '')];
      if (when && !o.until) C.push(up(when) + ' ' + main.charAt(0).toLowerCase() + main.slice(1), up(when) + ', ' + main, main + ' ' + when);
      if (o.rep) C.push(...C.map(x => x.replace(/, ogni volta che può/, '').replace(' usa ', ' usa sempre ')));
      if (o.t === 'mega' && o.how === 'never' && !(o.who || []).length) C.push('Non megaevolvere mai');
      C.push(main, main.replace(/, ogni volta che può/, ''));
      const R = C.map(x => ({ x, r: parse(x + '.', ctx) })).filter(q => clean(q.r) && q.r.orders.length === 1 && q.r.orders[0].t === o.t), best = R.find(q => bare(q.r.orders[0]) === bare(o)) || R.find(q => say(q.r.orders[0], ctx) === t) || R[0];
      const all = best && parse(lines.concat(best.x + '.').join('\n'), ctx);
      if (all && clean(all) && all.orders.length === lines.length + 1 && all.orders[lines.length].t === o.t) { lines.push(best.x + '.'); kept.push(o); } else lost.push(o);
    }
    const text = lines.join('\n');
    return { text, read: parse(text, ctx).orders.map((r, i) => [r, kept[i]]), lost };
  }

  g.VGCNotes = { parse, want, say, fields, set, valid, job, adapt, write, same: (a, b) => bare(a) === bare(b), inBattle: o => BATTLE.includes(o.t) };
})(typeof window !== 'undefined' ? window : typeof self !== 'undefined' ? self : globalThis);
