// sw.js - keeps the app and the vector chart on the device for use with no signal.
//
// APP_VERSION and DATA_FILES are written by tools/release.js from the files' contents: run
// it before every publish, or devices keep the old copy. Each map file is kept under its own
// version, so a device downloads one again only when that file itself has changed.
const APP_VERSION = 'd71f06ad62';
const APP_CACHE = 'winter-app-' + APP_VERSION;
const DATA_CACHE = 'winter-mapdata';
const TILE_CACHE = 'winter-noaa-tiles';      // filled from the page (Options) and while viewing; never deleted here
const APP_FILES = ['./', 'index.html', 'style.css', 'manifest.json', 'icon-192.png', 'icon-512.png',
  'js/nav.js', 'js/db.js', 'js/gps.js', 'js/backup.js', 'js/chart.js', 'js/bathy.js', 'js/app.js', 'js/log.js',
  'vendor/leaflet.js', 'vendor/leaflet.css', 'vendor/fonts/Inter.woff2', 'vendor/fonts/SourceSerif4.woff2',
  'vendor/images/layers.png', 'vendor/images/layers-2x.png', 'vendor/images/marker-icon.png', 'vendor/images/marker-shadow.png'];
// file: [version, bytes]
const DATA_FILES = {
  'data/chart_data.js': ['8db629272a', 40998932],
  'data/bathy.bin': ['fa2032cece', 2638737],
  'data/modis_land.jpg': ['a7c49ca3d8', 912861],
  'data/plan.gpx': ['abef446900', 2097],
};
const dataKey = (f) => `${f}?v=${DATA_FILES[f][0]}`;

// A copy saved by an earlier version of the app is kept if it is the same file
async function adopt(cache, f) {
  for (const k of (await caches.keys()).filter((x) => x.startsWith('winter-data-'))) {
    const r = await (await caches.open(k)).match(f);
    if (!r) continue;
    const sum = await crypto.subtle.digest('SHA-1', await r.clone().arrayBuffer());
    const v = [...new Uint8Array(sum)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 10);
    if (v === DATA_FILES[f][0]) { await cache.put(dataKey(f), r); return true; }
  }
  return false;
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    // 'reload' skips the HTTP cache, which could otherwise mix old and new files
    const app = await caches.open(APP_CACHE);
    await app.addAll(APP_FILES.map((f) => new Request(f, { cache: 'reload' })));
    const data = await caches.open(DATA_CACHE), todo = [];
    for (const f of Object.keys(DATA_FILES)) if (!(await data.match(dataKey(f))) && !(await adopt(data, f))) todo.push(f);
    const total = todo.reduce((n, f) => n + DATA_FILES[f][1], 0);
    let done = 0, told = 0;
    const tell = async () => { for (const c of await self.clients.matchAll({ includeUncontrolled: true })) c.postMessage({ download: done, total }); };
    for (const f of todo) {
      const r = await fetch(f, { cache: 'reload' });
      if (!r.ok) throw new Error(`${f}: ${r.status}`);
      const count = new TransformStream({ transform(chunk, out) { done += chunk.length; if (Date.now() - told > 300) { told = Date.now(); tell(); } out.enqueue(chunk); } });
      await data.put(dataKey(f), new Response(r.body.pipeThrough(count), { headers: { 'Content-Type': r.headers.get('content-type') || '' } }));
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if ((k.startsWith('winter-app-') && k !== APP_CACHE) || k.startsWith('winter-data-')) await caches.delete(k);
    const data = await caches.open(DATA_CACHE), now = new Set(Object.keys(DATA_FILES).map((f) => new URL(dataKey(f), self.registration.scope).href));
    for (const q of await data.keys()) if (!now.has(q.url)) await data.delete(q);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    const f = url.href.slice(self.registration.scope.length).split('?')[0];
    e.respondWith((DATA_FILES[f] ? caches.open(DATA_CACHE).then((c) => c.match(dataKey(f))) : caches.open(APP_CACHE).then((c) => c.match(req, { ignoreSearch: true })))
      .then((r) => r || fetch(req)));
    return;
  }
  // NOAA chart tiles: saved copy first; tiles viewed online are kept too
  if (url.hostname === 'gis.charttools.noaa.gov') {
    e.respondWith((async () => {
      const c = await caches.open(TILE_CACHE);
      const hit = await c.match(req.url);
      if (hit) return hit;
      const r = await fetch(req.url, { mode: 'cors' });
      if (r.ok && (r.headers.get('content-type') || '').startsWith('image')) c.put(req.url, r.clone());
      return r;
    })());
  }
});
