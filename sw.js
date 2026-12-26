// sw.js - keeps the app and the vector chart on the device for use with no signal.
//
// APP_VERSION and DATA_VERSION are written by tools/release.js from the files'
// contents: run it before every publish, or devices keep the old copy. The
// 41 MB chart is in its own cache, so an app-only change does not download it again.
const APP_VERSION = 'fc3373368a';
const DATA_VERSION = 'd4efd5b87e';
const APP_CACHE = 'winter-app-' + APP_VERSION;
const DATA_CACHE = 'winter-data-' + DATA_VERSION;
const TILE_CACHE = 'winter-noaa-tiles';      // filled from the page (Options) and while viewing; never deleted here
const APP_FILES = ['./', 'index.html', 'style.css', 'manifest.json', 'icon-192.png', 'icon-512.png',
  'js/nav.js', 'js/db.js', 'js/gps.js', 'js/backup.js', 'js/chart.js', 'js/bathy.js', 'js/app.js', 'js/log.js',
  'vendor/leaflet.js', 'vendor/leaflet.css', 'vendor/fonts/Inter.woff2', 'vendor/fonts/SourceSerif4.woff2',
  'vendor/images/layers.png', 'vendor/images/layers-2x.png', 'vendor/images/marker-icon.png', 'vendor/images/marker-shadow.png'];
const DATA_FILES = ['data/chart_data.js', 'data/bathy.bin', 'data/modis_land.jpg', 'data/plan.gpx'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    // 'reload' skips the HTTP cache, which could otherwise mix old and new files
    const app = await caches.open(APP_CACHE);
    await app.addAll(APP_FILES.map((f) => new Request(f, { cache: 'reload' })));
    const data = await caches.open(DATA_CACHE);
    for (const f of DATA_FILES) {
      if (!(await data.match(f))) await data.add(new Request(f, { cache: 'reload' }));
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  const mine = (k) => (k.startsWith('winter-app-') && k !== APP_CACHE) || (k.startsWith('winter-data-') && k !== DATA_CACHE);
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter(mine).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    e.respondWith(caches.match(req, { ignoreSearch: true }).then((r) => r || fetch(req)));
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
