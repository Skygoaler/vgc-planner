/* VGC Team Planner - damage calculation adapter around the NCP engine (ncp/, MIT).
 * Loaded after shim.js and the ncp/ files. Exposes window.vgcDamage:
 *   vgcDamage.run(input)  -> input is one request, an array, or {requests:[...]}
 *   vgcDamage.calc(req)   -> one request
 * Request schema: see tools/damage/README.md. Names may be Showdown ids
 * ("garchompmega", "rockslide", "choiceband") or NCP names ("Mega Garchomp"). */
(function () {
  var NO_MOVE = '(No Move)';
  pokedex = POKEDEX_CHAMPIONS;
  typeChart = TYPE_CHART_SV;
  // The engine looks moves up by name: include non-Champions moves too, so a
  // move missing from NCP's Champions list is computed (with a warning) instead of crashing.
  moves = $.extend({}, MOVES_CHAMPIONS_NATDEX, MOVES_CHAMPIONS);
  items = ITEMS_CHAMPIONS;
  abilities = ABILITIES_CHAMPIONS;
  STATS = STATS_GSC;
  calculateAllMoves = CALCULATE_ALL_MOVES_SV;

  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, ''); }

  // NCP "Mega Charizard X" -> Showdown "charizardmegax"
  function speciesId(name) {
    var m = /^(Mega|Primal) (.+?)( [XYZ])?$/.exec(name);
    return m ? norm(m[2]) + norm(m[1]) + norm(m[3] || '') : norm(name);
  }

  function index(names, idFn) {
    var map = {};
    names.forEach(function (n) {
      var id = (idFn || norm)(n);
      if (!(id in map)) map[id] = n;
      if (!(norm(n) in map)) map[norm(n)] = n;
    });
    return map;
  }

  var SPECIES = index(Object.keys(POKEDEX_CHAMPIONS), speciesId);
  // Default forms: "aegislash" -> "Aegislash-Shield", "lycanroc" -> "Lycanroc-Midday"...
  Object.keys(POKEDEX_CHAMPIONS).forEach(function (n) {
    var i = n.indexOf('-');
    if (i > 0 && !/^Mega |^Primal /.test(n)) {
      var base = norm(n.slice(0, i));
      if (!(base in SPECIES)) SPECIES[base] = n;
    }
  });
  // Showdown ids whose NCP name does not follow the rule above.
  var ALIAS = { castformsunny: 'Castform', castformrainy: 'Castform', castformsnowy: 'Castform', greninjabond: 'Greninja',
    meowsticmmega: 'Mega Meowstic', meowsticfmega: 'Mega Meowstic', tatsugiricurlymega: 'Mega Tatsugiri',
    tatsugiridroopymega: 'Mega Tatsugiri', tatsugiristretchymega: 'Mega Tatsugiri' };
  Object.keys(ALIAS).forEach(function (k) { if (!(k in SPECIES)) SPECIES[k] = ALIAS[k]; });
  var SPECIES_ALL = index(Object.keys(POKEDEX_ZA_NATDEX), speciesId);
  var MOVES = index(Object.keys(MOVES_CHAMPIONS));
  var MOVES_ALL = index(Object.keys(MOVES_CHAMPIONS_NATDEX));
  var ITEMS = index(ITEMS_CHAMPIONS);
  var ITEMS_ALL = index(ITEMS_ZA_NATDEX);
  var ABILITIES = index(ABILITIES_CHAMPIONS);
  var ABILITIES_ALL = index(ABILITIES_CHAMPIONS_NATDEX);
  var NATURE_NAMES = index(Object.keys(NATURES));

  var STAT_KEYS = { hp: 'hp', atk: AT, at: AT, attack: AT, def: DF, df: DF, defense: DF, spa: SA, sa: SA, spatk: SA,
    spd: SD, sd: SD, spdef: SD, spe: SP, sp: SP, speed: SP };
  var STATUS = { '': 'Healthy', healthy: 'Healthy', none: 'Healthy', brn: 'Burned', burn: 'Burned', burned: 'Burned',
    par: 'Paralyzed', paralysis: 'Paralyzed', paralyzed: 'Paralyzed', psn: 'Poisoned', poison: 'Poisoned', poisoned: 'Poisoned',
    tox: 'Badly Poisoned', toxic: 'Badly Poisoned', badlypoisoned: 'Badly Poisoned', slp: 'Asleep', sleep: 'Asleep', asleep: 'Asleep',
    frz: 'Frozen', freeze: 'Frozen', frozen: 'Frozen' };
  var WEATHER = { '': '', none: '', sun: 'Sun', sunnyday: 'Sun', rain: 'Rain', raindance: 'Rain', sand: 'Sand', sandstorm: 'Sand',
    snow: 'Snow', hail: 'Snow', harshsun: 'Harsh Sun', desolateland: 'Harsh Sun', heavyrain: 'Heavy Rain', primordialsea: 'Heavy Rain',
    strongwinds: 'Strong Winds', deltastream: 'Strong Winds' };
  var TERRAIN = { '': '', none: '', electric: 'Electric', electricterrain: 'Electric', grassy: 'Grassy', grassyterrain: 'Grassy',
    misty: 'Misty', mistyterrain: 'Misty', psychic: 'Psychic', psychicterrain: 'Psychic' };
  var WEATHER_AB = { 'Drought': 'Sun', 'Orichalcum Pulse': 'Sun', 'Drizzle': 'Rain', 'Sand Stream': 'Sand', 'Snow Warning': 'Snow',
    'Desolate Land': 'Harsh Sun', 'Primordial Sea': 'Heavy Rain', 'Delta Stream': 'Strong Winds' };
  var TERRAIN_AB = { 'Electric Surge': 'Electric', 'Hadron Engine': 'Electric', 'Grassy Surge': 'Grassy', 'Misty Surge': 'Misty',
    'Psychic Surge': 'Psychic' };
  var RUIN = { 'Sword of Ruin': 'sword-of-ruin', 'Beads of Ruin': 'beads-of-ruin', 'Tablets of Ruin': 'tablets-of-ruin',
    'Vessel of Ruin': 'vessel-of-ruin' };

  function lookup(kind, value, map, mapAll, warnings) {
    if (value == null || value === '') return '';
    var id = norm(value);
    if (map[id]) return map[id];
    if (mapAll && mapAll[id]) {
      warnings.push(kind + ' "' + mapAll[id] + '" non è nei dati Champions di NCP: calcolato lo stesso.');
      return mapAll[id];
    }
    var q = id.slice(0, 4), seen = {}, near = Object.keys(map).filter(function (k) { return k.indexOf(q) !== -1; }).map(function (k) { return map[k]; })
      .filter(function (n) { return seen[n] ? false : (seen[n] = true); }).slice(0, 6);
    throw new Error(kind + ': nome non riconosciuto "' + value + '"' + (near.length ? ' (forse: ' + near.join(', ') + ')' : ''));
  }

  function statSpread(obj) {
    var out = { hp: 0 }; out[AT] = 0; out[DF] = 0; out[SA] = 0; out[SD] = 0; out[SP] = 0;
    Object.keys(obj || {}).forEach(function (k) {
      var key = STAT_KEYS[norm(k)];
      if (!key) throw new Error('Statistica sconosciuta: "' + k + '"');
      out[key] = ~~obj[k];
    });
    return out;
  }

  function moveSpec(m, defaults) {
    if (typeof m === 'string') m = { name: m };
    return {
      name: m.name || m.move,
      crit: m.crit != null ? !!m.crit : !!defaults.crit,
      hits: m.hits,
      bp: m.bp,
      type: m.type,
      category: m.category,
      timesAffected: m.timesAffected,
      double: m.double
    };
  }

  function buildMove(spec, warnings) {
    if (!spec) return $.extend({}, moves[NO_MOVE], { name: NO_MOVE, bp: 0, type: 'Typeless', category: 'Status', hits: 1, isCrit: false, isZ: false });
    var name = lookup('Mossa', spec.name, MOVES, MOVES_ALL, warnings);
    var d = MOVES_CHAMPIONS[name] || MOVES_CHAMPIONS_NATDEX[name];
    var hits = 1;
    if (d.hitRange) hits = d.hitRange.length === 2 ? (spec.hits != null ? ~~spec.hits : d.hitRange[1]) : d.hitRange;
    return $.extend({}, d, {
      name: name,
      bp: spec.bp != null ? ~~spec.bp : ~~d.bp,
      type: spec.type || d.type,
      category: spec.category || d.category,
      isCrit: !!spec.crit,
      isZ: false,
      hits: hits,
      isDouble: d.canDouble && spec.double ? 1 : 0,
      combinePledge: 0,
      timesAffected: d.linearAddBP ? ~~spec.timesAffected : 0,
      usedOppMoveIndex: 0,
      getsStellarBoost: false,
      isPlusMove: false
    });
  }

  function buildMon(spec, moveSpecs, warnings, label) {
    if (!spec || !(spec.species || spec.name)) throw new Error(label + ': manca "species"');
    var name = lookup('Specie', spec.species || spec.name, SPECIES, SPECIES_ALL, warnings);
    var dex = POKEDEX_CHAMPIONS[name] || POKEDEX_ZA_NATDEX[name];
    var sp = statSpread(spec.sp || spec.sps);
    var total = Object.keys(sp).reduce(function (a, k) { return a + sp[k]; }, 0);
    Object.keys(sp).forEach(function (k) { if (sp[k] > 32) warnings.push(label + ': ' + sp[k] + ' SP in ' + k + ' (massimo 32).'); });
    if (total > 66) warnings.push(label + ': ' + total + ' SP in totale (massimo 66).');
    var nature = spec.nature ? lookup('Natura', spec.nature, NATURE_NAMES, null, warnings) : 'Serious';
    var natMods = NATURES[nature];
    var boosts = statSpread(spec.boosts);

    var p = { name: name, type1: dex.t1, type2: dex.t2 || '', tera_type: dex.t1, level: 50 };
    p.maxHP = dex.bs.hp === 1 ? 1 : Math.floor((dex.bs.hp * 2 + 31) * 50 / 100) + 60 + sp.hp;
    p.HPraw = p.maxHP; p.HPSPs = sp.hp; p.HPEVs = 0; p.HPIVs = 31;
    if (spec.curHP != null) p.curHP = Math.max(0, Math.min(p.maxHP, ~~spec.curHP));
    else if (spec.hpPercent != null) p.curHP = Math.ceil(+spec.hpPercent * p.maxHP / 100);
    else p.curHP = p.maxHP;
    p.isDynamax = false; p.gmax_factor = false; p.isTerastalize = false;
    p.rawStats = {}; p.boosts = {}; p.stats = {}; p.sps = {}; p.evs = {}; p.ivs = {};
    STATS.forEach(function (s) {
      var nat = natMods[0] === s ? 1.1 : natMods[1] === s ? 0.9 : 1;
      p.rawStats[s] = Math.floor((Math.floor((dex.bs[s] * 2 + 31) * 50 / 100) + 5 + sp[s]) * nat);
      p.stats[s] = p.rawStats[s];
      p.boosts[s] = Math.max(-6, Math.min(6, boosts[s]));
      p.sps[s] = sp[s]; p.evs[s] = 0; p.ivs[s] = 31;
    });
    p.nature = nature;

    var ab = spec.ability ? lookup('Abilità', spec.ability, ABILITIES, ABILITIES_ALL, warnings) : (dex.ab || '');
    if (/^(Mega|Primal) /.test(name) && dex.ab && ab !== dex.ab) {
      if (spec.ability) warnings.push(label + ': ' + name + ' in battaglia ha ' + dex.ab + ' (non ' + ab + ').');
      ab = dex.ab;
    }
    if (!ab) warnings.push(label + ': nessuna abilità indicata per ' + name + '.');
    p.ability = ab;
    p.abilityOn = !!spec.abilityOn;
    p.supremeOverlord = ~~spec.supremeOverlord;
    p.rivalryGender = '';
    p.highestStat = -1;
    p.item = spec.item ? lookup('Strumento', spec.item, ITEMS, ITEMS_ALL, warnings) : '';
    p.status = STATUS[norm(spec.status)] || (function () { throw new Error('Stato sconosciuto: "' + spec.status + '"'); })();
    p.toxicCounter = p.status === 'Badly Poisoned' ? Math.max(1, ~~spec.toxicCounter) : 0;
    p.moves = [0, 1, 2, 3].map(function (i) { return buildMove(moveSpecs[i], warnings); });
    p.glaiveRushMod = false;
    p.weight = +dex.w || 0;
    p.canEvolve = !!dex.canEvolve;
    p.isTransformed = false;
    p.hasType = setHasTypeFunc;
    return p;
  }

  function sideFlags(s) { s = s || {}; return s; }

  function makeField(f, mons) {
    f = f || {};
    var L = sideFlags(f.attackerSide || f.p1), R = sideFlags(f.defenderSide || f.p2);
    var S = [L, R];
    var weather = f.weather != null ? WEATHER[norm(f.weather)] : undefined;
    if (weather === undefined && f.weather != null) throw new Error('Meteo sconosciuto: "' + f.weather + '"');
    var terrain = f.terrain != null ? TERRAIN[norm(f.terrain)] : undefined;
    if (terrain === undefined && f.terrain != null) throw new Error('Campo sconosciuto: "' + f.terrain + '"');
    var auto = [];
    if (f.weather == null) {
      weather = '';
      mons.forEach(function (m) { if (WEATHER_AB[m.ability]) { weather = WEATHER_AB[m.ability]; auto.push('meteo ' + weather + ' da ' + m.ability); } });
    }
    if (f.terrain == null) {
      terrain = '';
      mons.forEach(function (m) { if (TERRAIN_AB[m.ability]) { terrain = TERRAIN_AB[m.ability]; auto.push('campo ' + terrain + ' da ' + m.ability); } });
    }
    var format = f.format && norm(f.format) === 'singles' ? 'Singles' : 'Doubles';
    var neutralGas = !!f.neutralizingGas;
    function b(side, k) { return !!side[k]; }
    var field = {
      getNeutralGas: function () { return neutralGas; },
      getTailwind: function (i) { return b(S[i], 'tailwind'); },
      getWeather: function () { return weather; },
      getTerrain: function () { return terrain; },
      getSwamp: function (i) { return b(S[i], 'swamp'); },
      clearWeather: function () { weather = ''; },
      clearTerrain: function () { terrain = ''; },
      // Side(i): conditions for attacks that hit side i. Defender-side flags come
      // from S[i], attacker-side ones (Helping Hand, Battery...) from S[1-i].
      getSide: function (i) {
        var d = S[i], a = S[1 - i];
        return new NcpSide(format, terrain, weather, !!f.gravity, b(d, 'stealthRock'), ~~d.spikes, b(d, 'reflect'), b(d, 'lightScreen'),
          b(d, 'foresight'), b(a, 'helpingHand'), !neutralGas && b(d, 'friendGuard'), !neutralGas && b(a, 'battery'), b(d, 'protect'),
          !neutralGas && b(a, 'powerSpot'), !neutralGas && b(a, 'steelySpirit'), neutralGas, b(d, 'gmaxField'),
          !neutralGas && b(d, 'flowerGift'), !neutralGas && b(a, 'flowerGift'), b(d, 'tailwind'), b(d, 'saltCure'), b(d, 'auroraVeil'),
          b(d, 'swamp'), b(d, 'seaFire'), b(a, 'redItem'), b(d, 'blueItem'), b(a, 'charge'), b(d, 'leechSeed'), b(d, 'ingrain'),
          b(d, 'curse'), b(d, 'binding'), b(d, 'aquaRing'), b(d, 'nightmare'), b(a, 'flashFire'), b(d, 'singleTarget'));
      }
    };
    return { field: field, weather: weather, terrain: terrain, format: format, auto: auto };
  }

  // Same field order as Side() in NCP's ap_calc.js.
  function NcpSide(format, terrain, weather, isGravity, isSR, spikes, isReflect, isLightScreen, isForesight, isHelpingHand, isFriendGuard,
    isBattery, isProtect, isPowerSpot, isSteelySpirit, isNeutralizingGas, isGmaxField, isFlowerGiftSpD, isFlowerGiftAtk, isTailwind,
    isSaltCure, isAuroraVeil, isSwamp, isSeaFire, isRedItem, isBlueItem, isCharge, isLeechSeed, isIngrain, isCurse, isBinding,
    isAquaRing, isNightmare, isFlashFireChamps, isSingleTarget) {
    this.format = format; this.terrain = terrain; this.weather = weather; this.isGravity = isGravity; this.isSR = isSR;
    this.spikes = spikes; this.isReflect = isReflect; this.isLightScreen = isLightScreen; this.isForesight = isForesight;
    this.isHelpingHand = isHelpingHand; this.isFriendGuard = isFriendGuard; this.isBattery = isBattery; this.isProtect = isProtect;
    this.isPowerSpot = isPowerSpot; this.isSteelySpirit = isSteelySpirit; this.isNeutralizingGas = isNeutralizingGas;
    this.isGMaxField = isGmaxField; this.isFlowerGiftSpD = isFlowerGiftSpD; this.isFlowerGiftAtk = isFlowerGiftAtk;
    this.isTailwind = isTailwind; this.isSaltCure = isSaltCure; this.isAuroraVeil = isAuroraVeil; this.isSwamp = isSwamp;
    this.isSeaFire = isSeaFire; this.isRedItem = isRedItem; this.isBlueItem = isBlueItem; this.isCharge = isCharge;
    this.isLeechSeed = isLeechSeed; this.isIngrain = isIngrain; this.isCurse = isCurse; this.isBinding = isBinding;
    this.isAquaRing = isAquaRing; this.isNightmare = isNightmare; this.isFlashFireChamps = isFlashFireChamps;
    this.isSingleTarget = isSingleTarget;
  }

  function setFlags(f, mons) {
    f = f || {};
    var flags = {};
    var ruin = [].concat(f.ruin || []);
    mons.forEach(function (m) { if (RUIN[m.ability]) ruin.push(m.ability); });
    ruin.forEach(function (r) {
      var w = /^(sword|beads|tablets|vessel)/.exec(norm(r));
      if (!w) throw new Error('Abilità Ruin sconosciuta: "' + r + '"');
      flags[w[1] + '-of-ruin'] = true;
    });
    var auras = [].concat(f.auras || []);
    mons.forEach(function (m) {
      if (/ Aura$/.test(m.ability)) auras.push(m.ability);
      if (m.ability === 'Aura Break') flags['aura-break'] = true;
    });
    auras.forEach(function (a) { flags[norm(a).replace(/aura$/, '') + '-aura'] = true; });
    if (f.auraBreak) flags['aura-break'] = true;
    NCP_FLAGS = flags;
    return Object.keys(flags);
  }

  function minMax(damage, hits) {
    // From calcMinMaxDamage() in NCP's ap_calc.js (MIT).
    var min = 0, max = 0;
    if (Array.isArray(damage[0])) {
      for (var i = 0; i < hits; i++) {
        var d = damage[Math.min(i, damage.length - 1)];
        min += d[0]; max += d[d.length - 1];
      }
    } else if (hits > 1) { min = damage[0] * hits; max = damage[damage.length - 1] * hits; }
    else { min = damage[0]; max = damage[damage.length - 1]; }
    return [min, max];
  }

  function monInfo(p) {
    var st = { hp: p.maxHP, atk: p.stats[AT], def: p.stats[DF], spa: p.stats[SA], spd: p.stats[SD], spe: p.stats[SP] };
    return { species: p.name, ability: p.ability, item: p.item, nature: p.nature, curHP: p.curHP, maxHP: p.maxHP,
      rawStats: { hp: p.maxHP, atk: p.rawStats[AT], def: p.rawStats[DF], spa: p.rawStats[SA], spd: p.rawStats[SD], spe: p.rawStats[SP] },
      stats: st, boosts: { atk: p.boosts[AT], def: p.boosts[DF], spa: p.boosts[SA], spd: p.boosts[SD], spe: p.boosts[SP] } };
  }

  function formatResult(r, move, defender, side, noKo) {
    var mm = minMax(r.damage, move.hits);
    var minPct = Math.floor(mm[0] * 1000 / defender.maxHP) / 10;
    var maxPct = Math.floor(mm[1] * 1000 / defender.maxHP) / 10;
    var ko;
    if (noKo || move.category === 'Status' || move.name === NO_MOVE) ko = '';
    else ko = getKOChanceText(r.damage, move, defender, side, false, false);
    var dmgText = mm[0] === mm[1] ? mm[0] + ' (' + maxPct + '%)' : mm[0] + '-' + mm[1] + ' (' + minPct + ' - ' + maxPct + '%)';
    return {
      move: move.name, type: move.type, category: move.category, hits: move.hits, crit: !!move.isCrit,
      rolls: r.damage, min: mm[0], max: mm[1], minPct: minPct, maxPct: maxPct,
      ko: ko, description: r.description,
      text: r.description + ': ' + dmgText + (ko ? ' -- ' + ko : '')
    };
  }

  function chunk(list) {
    var out = [];
    for (var i = 0; i < list.length; i += 4) out.push(list.slice(i, i + 4));
    return out.length ? out : [[]];
  }

  function calc(req) {
    var warnings = [];
    if (!req || !req.attacker || !req.defender) throw new Error('Servono "attacker" e "defender".');
    var defaults = { crit: !!req.crit };
    var atkMoves = (req.moves || req.attacker.moves || []).map(function (m) { return moveSpec(m, defaults); });
    var defMoves = (req.defender.moves || []).map(function (m) { return moveSpec(m, defaults); });
    if (!atkMoves.length && !defMoves.length) throw new Error('Nessuna mossa: indica "moves" o attacker.moves.');
    var aChunks = chunk(atkMoves), dChunks = chunk(defMoves);
    var n = Math.max(aChunks.length, dChunks.length);
    var out = { attacker: null, defender: null, field: null, results: [], reverse: [], warnings: warnings };
    for (var c = 0; c < n; c++) {
      var p1 = buildMon(req.attacker, aChunks[c] || [], c ? [] : warnings, 'attacker');
      var p2 = buildMon(req.defender, dChunks[c] || [], c ? [] : warnings, 'defender');
      var fld = makeField(req.field, [p1, p2]);
      var flags = setFlags(req.field, [p1, p2]);
      var res = CALCULATE_ALL_MOVES_SV(p1, p2, fld.field);
      if (!out.attacker) {
        out.attacker = monInfo(p1); out.defender = monInfo(p2);
        out.field = { format: fld.format, weather: fld.weather, terrain: fld.terrain, flags: flags, auto: fld.auto };
        if (fld.auto.length) warnings.push('Applicato da solo: ' + fld.auto.join(', ') + '.');
      }
      for (var i = 0; i < 4; i++) {
        if (aChunks[c] && aChunks[c][i]) out.results.push(formatResult(res[0][i], p1.moves[i], p2, fld.field.getSide(1), req.noKo));
        if (dChunks[c] && dChunks[c][i]) out.reverse.push(formatResult(res[1][i], p2.moves[i], p1, fld.field.getSide(0), req.noKo));
      }
    }
    if (!defMoves.length) delete out.reverse;
    return out;
  }

  function run(input) {
    var list = Array.isArray(input) ? input : input && input.requests ? input.requests : [input];
    var out = list.map(function (r) {
      try { return calc(r); } catch (e) { return { error: String(e && e.message || e) }; }
    });
    return Array.isArray(input) || (input && input.requests) ? out : out[0];
  }

  window.vgcDamage = { run: run, calc: calc, speciesId: speciesId, version: 'ncp-53bf3b2' };
})();
