/* Web Worker di «Ottimizza spread»: motore dei danni e ricerca fuori dalla pagina. Messaggio {id, ask} (o {id, tweak}: «Ritocca i set», tweaks.js) -> {id, r} o {id, error}. */
self.window = self;
importScripts('shim.js', 'ncp/type_data.js', 'ncp/nature_data.js', 'ncp/stat_data.js', 'ncp/pokedex.js', 'ncp/move_data.js', 'ncp/ability_data.js',
  'ncp/item_data.js', 'ncp/damage_MASTER.js', 'ncp/damage_SV.js', 'ncp/ko_chance.js', 'adapter.js', 'spread.js', 'tweaks.js');
self.onmessage = function (e) {
  try { self.postMessage({ id: e.data.id, r: e.data.tweak ? VGCTweaks.find(e.data.tweak, vgcDamage.calc) : VGCSpread.solve(e.data.ask, vgcDamage.calc) }); }
  catch (err) { self.postMessage({ id: e.data.id, error: String(err && err.message || err) }); }
};
