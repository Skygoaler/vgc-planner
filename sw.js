/* Service worker del VGC Team Planner: la pagina funziona anche offline.
   - pagina e dati (index.html, data/*.json, manifest): prima la rete, poi la copia salvata;
   - immagini (pkm/, items.png, icons/) e font: prima la copia salvata, poi la rete.
   Cambia VERSION quando cambia la lista PRECACHE o la strategia. */
var VERSION = 'v8';
var CACHE = 'vgc-planner-' + VERSION;
var PRECACHE = ['./', 'index.html', 'manifest.webmanifest', 'data/champions.json', 'data/meta.json', 'data/sets.json', 'items.png', 'tools/sim/worker.js', 'tools/sim/showdown-sim.js', 'tools/sim/ai.js', 'tools/sim/runner.js', 'tools/sim/advisor.js', 'tools/sim/notes.js', 'tools/damage/spread.js', 'tools/damage/tweaks.js', 'tools/damage/spread-worker.js', 'tools/damage/shim.js', 'tools/damage/adapter.js', 'tools/damage/ncp/type_data.js', 'tools/damage/ncp/nature_data.js', 'tools/damage/ncp/stat_data.js', 'tools/damage/ncp/pokedex.js', 'tools/damage/ncp/move_data.js', 'tools/damage/ncp/ability_data.js', 'tools/damage/ncp/item_data.js', 'tools/damage/ncp/damage_MASTER.js', 'tools/damage/ncp/damage_SV.js', 'tools/damage/ncp/ko_chance.js', 'icons/icon-192.png'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(PRECACHE); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf('vgc-planner-') === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function networkFirst(req) {
  return fetch(req, { cache: 'no-cache' }).then(function (r) {
    if (r && r.ok) { var copy = r.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); }
    return r;
  }).catch(function () {
    return caches.match(req, { ignoreSearch: true }).then(function (m) { return m || caches.match('index.html'); });
  });
}

function cacheFirst(req) {
  return caches.match(req).then(function (m) {
    return m || fetch(req).then(function (r) {
      if (r && (r.ok || r.type === 'opaque')) { var copy = r.clone(); caches.open(CACHE).then(function (c) { c.put(req, copy); }); }
      return r;
    });
  });
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  var fonts = url.host === 'fonts.googleapis.com' || url.host === 'fonts.gstatic.com';
  if (url.origin !== self.location.origin && !fonts) return;
  if (fonts || /\/(pkm|icons)\/[^/]+\.png$|\/items\.png$/.test(url.pathname)) { e.respondWith(cacheFirst(req)); return; }
  e.respondWith(networkFirst(req));
});
