// app.js - WINTER navigation: boat position on the survey chart, waypoints,
// tracks, go-to and run-line, layers, and saving the map for use with no signal.
// Positions, waypoints and tracks never leave the device except by export.

const $ = (s) => document.querySelector(s);
const STALE_MS = 15000;          // no new fix for this long = GPS lost
const TOUCH_MS = 10000;          // a touched place keeps the depth readout this long
const MIN_COURSE_MS = 0.6;       // m/s (about 1.2 kn); below this GPS course is noise
const TRACK_MIN_MS = 5000;       // track point spacing: at least 5 s ...
const TRACK_MIN_M = 10;          // ... and 10 m apart, or 60 s apart when stopped
const TRACK_GAP_MS = 120000;     // points further apart than this are not joined by a line
const NEW_TRACK_AFTER_MS = 6 * 3600000;   // a recording resumed after this long becomes a new track
const EXPORT_NAG_MS = 8 * 3600000;        // unexported data older than this: remind

// NOAA Chart Display Service (public domain). Tiles are requested by bounding box so
// the saved copy and the live map use exactly the same addresses.
const NOAA_URL = 'https://gis.charttools.noaa.gov/arcgis/rest/services/MCS/NOAAChartDisplay/MapServer/exts/MaritimeChartService/WMSServer' +
  '?service=WMS&version=1.3.0&request=GetMap&layers=0,1,2,3,4,5,6,7&styles=&crs=EPSG:3857&format=image/png&transparent=false&width=256&height=256&bbox=';
const NOAA_CACHE = 'winter-noaa-tiles';
// Homer and Kachemak Bay to Tuxedni and Chinitna bays
const SURVEY_AREA = { s: 59.45, w: -153.35, n: 60.45, e: -151.2 };
const NOAA_ZOOMS = [8, 9, 10, 11, 12, 13];
const NOAA_ZOOMS_TUXEDNI = { z: 14, s: 59.95, w: -152.95, n: 60.3, e: -152.4 };   // extra detail in the priority area

const state = {
  map: null, cfg: null, chart: null, items: [], unit: 'ft',
  fix: null, course: null, follow: true, stale: false, gpsError: '', msgUntil: 0,
  waypoints: [], plan: [], tracks: [], rec: null, target: null, editing: null,
  mouse: null, touched: null, appSaved: false, chartLoaded: false,
  fixListeners: [], statusListeners: [], chartListeners: [], trackListeners: [],
};

function setting(k, def) { try { const v = localStorage.getItem('winter_' + k); return v === null ? def : v; } catch (_) { return def; } }
function saveSetting(k, v) { try { localStorage.setItem('winter_' + k, v); } catch (_) { /* storage blocked */ } }
const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;
const fixNow = () => (state.fix && Date.now() - state.fix.ts <= STALE_MS ? state.fix : null);

// ---------- messages ----------
function showAlert(msg, isError, inFront) {
  const a = $('#alert');
  a.textContent = msg;
  a.classList.toggle('info', !isError);
  a.classList.toggle('front', inFront);
  a.classList.remove('hidden');
}
function say(msg, isError = false, ms = 4000) { state.msgUntil = Date.now() + ms; showAlert(msg, isError, true); }

// ---------- icons ----------
function svgIcon(className, w, h, anchor, viewBox, shapes) {
  return L.divIcon({ className, iconSize: [w, h], iconAnchor: anchor, html: `<svg width="${w}" height="${h}" viewBox="${viewBox}">${shapes}</svg>` });
}
const boatIcon = svgIcon('boat', 44, 44, [22, 22], '-22 -22 44 44', '<path d="M0-19 12 16 0 9-12 16Z" fill="#d4145a" stroke="#fff" stroke-width="3" stroke-linejoin="round"/>');
const dotIcon = svgIcon('boat', 30, 30, [15, 15], '-15 -15 30 30', '<path d="M0-10A10 10 0 1 1-.01-10Z" fill="#d4145a" stroke="#fff" stroke-width="3"/>');
const wptIcon = svgIcon('', 28, 36, [14, 35], '0 0 28 36',
  '<path d="M14 35C6 23 2 18 2 13a12 12 0 0 1 24 0c0 5-4 10-12 22Z" fill="#ffd23f" stroke="#0b2a3a" stroke-width="2.5"/><circle cx="14" cy="13" r="4" fill="#0b2a3a"/>');
const planIcon = svgIcon('', 22, 22, [11, 11], '0 0 22 22', '<circle cx="11" cy="11" r="8" fill="#8b0000" stroke="#fff" stroke-width="2"/>');
const crossIcon = svgIcon('', 40, 40, [20, 20], '-20 -20 40 40',
  '<path d="M-18 0H-5M5 0H18M0-18V-5M0 5V18" stroke="#fff" stroke-width="6"/><path d="M-17 0H-6M6 0H17M0-17V-6M0 6V17" stroke="#0d2c40" stroke-width="3"/>');

// ---------- map ----------
function noaaTileUrl(z, x, y) {
  const R = 20037508.342789244, s = 2 * R / 2 ** z;
  const minx = -R + x * s, maxy = R - y * s;
  return NOAA_URL + [minx, maxy - s, minx + s, maxy].map((v) => v.toFixed(2)).join(',');
}
const NoaaLayer = L.TileLayer.extend({ getTileUrl: (c) => noaaTileUrl(c.z, c.x, c.y) });

const BASES = {
  vector: { label: 'Vector chart (stored on this device)', layer: null },
  bathy: { label: 'Bathymetry, 50 m grid (stored on this device)', layer: null },
  noaa: { label: 'NOAA chart (soundings in feet)', layer: null },
  imagery: { label: 'Satellite imagery (internet only)', layer: null },
};
// Canvas draw order, bottom to top. Re-applied after every toggle, because a layer
// switched back on would otherwise be painted over everything else.
const DRAW_ORDER = ['depth', 'land', 'cover', 'contour', 'coast', 'seabed', 'cable', 'obstr', 'aid', 'rock', 'buffer',
  'sumtx', 'sumtxb', 'birdtx', 'edna', 'trawl', 'planline', 'track', 'events'];

function initMap() {
  const renderer = L.canvas({ padding: 0.3, tolerance: 10 });     // generous tap tolerance for lines on a touch screen
  const m = L.map('map', { zoomControl: false, attributionControl: false, tapHold: true, minZoom: 6, maxZoom: 17, renderer });
  state.map = m; state.renderer = renderer;
  L.control.zoom({ position: 'topleft' }).addTo(m);
  L.control.scale({ position: 'bottomright', metric: true, imperial: false }).addTo(m);
  BASES.vector.layer = L.layerGroup();
  BASES.bathy.layer = BATHY.layer({ onReady: showDepth, onError: (err) => { console.error(err); say(location.protocol === 'file:' ? 'The bathymetry could not be read from this folder. Run: node tools/release.js'
    : navigator.onLine ? 'The bathymetry could not be loaded. Choose it again in Layers to retry.' : 'The bathymetry is not saved on this device yet. Connect to the internet and choose it again.', true, 8000); } });
  BASES.noaa.layer = new NoaaLayer('', { minZoom: 6, maxZoom: 17, maxNativeZoom: 14, crossOrigin: 'anonymous', keepBuffer: 3 });
  BASES.imagery.layer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 17 });
  let v;
  try { v = JSON.parse(setting('view', 'null')); } catch (_) { v = null; }
  if (v) m.setView([v[0], v[1]], v[2]); else m.setView([60.05, -152.4], 9);
  m.on('moveend', () => { const c = m.getCenter(); saveSetting('view', JSON.stringify([c.lat, c.lng, m.getZoom()])); });
  m.on('dragstart', () => setFollow(false));
  m.on('contextmenu', (e) => { if ($('#p-edit').classList.contains('hidden')) editWaypoint({ lat: e.latlng.lat, lon: e.latlng.lng }); });
  m.on('click', (e) => touchAt(e.latlng));
  state.accuracy = L.circle([0, 0], { radius: 1, color: '#d4145a', weight: 1.5, fillOpacity: 0.08, interactive: false });
  state.boat = L.marker([0, 0], { icon: dotIcon, interactive: false, keyboard: false, zIndexOffset: 1000 });
  state.toLine = L.polyline([], { color: '#d4145a', weight: 3, dashArray: '8 8', interactive: false }).addTo(m);
  state.runLine = L.polyline([], { color: '#00e5ff', weight: 7, opacity: 0.7, interactive: false });
  state.wptLayer = L.layerGroup();
  state.planLayer = L.layerGroup();
  state.planLineLayer = L.layerGroup();
  state.trackLayer = L.layerGroup();
  state.eventLayer = L.layerGroup();
  state.cross = L.marker([0, 0], { icon: crossIcon, interactive: false, keyboard: false });
  watchMouse(m);
}

// ---------- layers ----------
let layerPrefs = {};
try { layerPrefs = JSON.parse(setting('layers', '{}')) || {}; } catch (_) { layerPrefs = {}; }

function addItem(key, label, layer, group, on = true) { state.items.push({ key, label, layer, group, on, swatch: CHARTLAYERS.SW[key] }); }

function setLayer(item, on, save = true) {
  if (on && !state.map.hasLayer(item.layer)) item.layer.addTo(state.map);
  if (!on && state.map.hasLayer(item.layer)) state.map.removeLayer(item.layer);
  if (save) { layerPrefs[item.key] = on; saveSetting('layers', JSON.stringify(layerPrefs)); }
  restack();
}
function restack() {
  for (const key of DRAW_ORDER) {
    const it = state.items.find((i) => i.key === key);
    if (it && state.map.hasLayer(it.layer) && it.layer.bringToFront) it.layer.bringToFront();
  }
  if (state.map.hasLayer(state.runLine)) state.runLine.bringToFront();
  state.toLine.bringToFront();
}
function setBase(key, save = true) {
  if (!BASES[key]) key = 'vector';
  for (const b of Object.values(BASES)) if (state.map.hasLayer(b.layer)) state.map.removeLayer(b.layer);
  BASES[key].layer.addTo(state.map);
  // The vector depth areas and land are opaque: hide them over a picture base map.
  // The bathymetry has no land of its own, so it keeps the chart's.
  for (const k of ['depth', 'land']) {
    const it = state.items.find((i) => i.key === k);
    if (it && save) setLayer(it, key === 'vector' || (key === 'bathy' && k === 'land'), true);
  }
  if (save) saveSetting('base', key);
  renderLayersPanel();
  showDepth();
}

function renderLayersPanel() {
  const base = Object.keys(BASES).find((k) => state.map.hasLayer(BASES[k].layer)) || 'vector';
  $('#base-list').replaceChildren(...Object.entries(BASES).map(([k, b]) => {
    const l = document.createElement('label'); l.className = 'check';
    const i = document.createElement('input'); i.type = 'radio'; i.name = 'base'; i.checked = k === base;
    i.onchange = () => setBase(k);
    l.append(i, b.label);
    return l;
  }));
  const groups = { mine: 'Survey and mine', project: 'Project', chart: 'NOAA chart (vector)' };
  const out = [];
  for (const [g, title] of Object.entries(groups)) {
    const its = state.items.filter((i) => i.group === g);
    if (!its.length) continue;
    const h = document.createElement('div'); h.className = 'grouphead'; h.textContent = title; out.push(h);
    for (const it of its) {
      const l = document.createElement('label'); l.className = 'check';
      const i = document.createElement('input'); i.type = 'checkbox'; i.checked = state.map.hasLayer(it.layer);
      i.onchange = () => setLayer(it, i.checked);
      const sw = document.createElement('span'); sw.innerHTML = it.swatch || '';
      l.append(i, sw, it.label);
      out.push(l);
    }
  }
  $('#layer-list').replaceChildren(...out);
  $('#depth-key-title').textContent = base === 'bathy' ? 'Bathymetry depth (m)' : 'Shallowest charted depth (m, MLLW)';
  $('#depth-key').innerHTML = base === 'bathy' ? BATHY.key()
    : CHARTLAYERS.DEPTH_BINS.map((b) => `<div><i style="background:${b.col}"></i>${b.lab}</div>`).join('');
}

function addAndRestore(item) {
  const on = item.key in layerPrefs ? layerPrefs[item.key] : item.on;
  if (on) item.layer.addTo(state.map);
}

// ---------- chart data ----------
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.onload = resolve; s.onerror = () => reject(new Error(`${src} could not be loaded`));
    document.head.append(s);
  });
}

// A data file as an ArrayBuffer. Chrome does not let a page opened from a folder (file://)
// read other files, so there they come from data/local_files.js, a script made by tools/release.js.
let localFiles = null;
async function readData(name) {
  if (location.protocol === 'file:') {
    localFiles = localFiles || loadScript('data/local_files.js').catch((err) => { localFiles = null; throw err; });
    await localFiles;
    return Uint8Array.from(atob(window.LOCAL_FILES[name]), (c) => c.charCodeAt(0)).buffer;
  }
  const r = await fetch(name);
  if (!r.ok) throw new Error(`${name}: ${r.status}`);
  return r.arrayBuffer();
}

async function loadChart() {
  const t0 = performance.now();
  try {
    await loadScript('data/chart_data.js');
  } catch (err) {
    $('#loading').textContent = 'The chart could not be loaded. Connect to the internet and reopen the app.';
    return;
  }
  const nav = {
    line: (name, pts) => runLine(name, pts),
    point: (name, lat, lon) => goTo({ kind: 'point', name, lat, lon }),
    mark: (name, lat, lon) => editWaypoint({ lat, lon, name }),
  };
  const t1 = performance.now();
  // eslint-disable-next-line no-undef
  state.chart = CHARTLAYERS.build(CHART, { map: state.map, renderer: state.renderer, unit: state.unit, nav });
  const mine = state.items.slice();          // survey/mine layers were added first
  state.items = [...mine, ...state.chart.items];
  for (const it of state.chart.items) addAndRestore(it);
  setBase(setting('base', 'vector'), false);
  restack();
  renderLayersPanel();
  state.chartLoaded = true;
  state.loadTimes = [t1 - t0, performance.now() - t1].map((ms) => (ms / 1000).toFixed(1));
  $('#loading').classList.add('hidden');
  state.chart.updateSoundings();
  showDepth();
  for (const fn of state.chartListeners) fn();
}

// Planned stations and lines: data/plan.gpx, published with the app
async function loadPlan() {
  try {
    const gpx = new TextDecoder().decode(await readData('data/plan.gpx'));
    const doc = new DOMParser().parseFromString(gpx, 'application/xml');
    const { waypoints, lines } = NAV.fromGPX(doc);
    state.plan = waypoints;
    for (const w of waypoints) {
      const mk = L.marker([w.lat, w.lon], { icon: planIcon }).addTo(state.planLayer);
      mk.bindTooltip(NAV.esc(w.name), { permanent: true, direction: 'right', offset: [10, 0], className: 'plabel' });
      mk.bindPopup(() => pointPopup(w.name, w.notes, w.lat, w.lon));
    }
    for (const ln of lines) {
      const pts = ln.segments.flat().map((p) => [p.lat, p.lon]);
      if (pts.length < 2) continue;
      L.polyline(pts, { color: '#00a6a6', weight: 4, dashArray: '10 4' }).addTo(state.planLineLayer)
        .bindPopup(() => linePopup(ln.name, pts));
    }
    renderWaypoints();
    for (const fn of state.chartListeners) fn();
  } catch (err) {
    console.error(err);
  }
}

function popupBox(title, html, buttons) {
  const box = document.createElement('div'); box.className = 'navpop';
  box.innerHTML = `<b>${NAV.esc(title)}</b>${html || ''}`;
  const row = document.createElement('div'); row.className = 'row';
  for (const [text, fn] of buttons) {
    const b = document.createElement('button'); b.textContent = text;
    b.onclick = () => { state.map.closePopup(); fn(); };
    row.append(b);
  }
  box.append(row);
  return box;
}
const pointPopup = (name, notes, lat, lon) => popupBox(name, `<div class="sub">${notes ? NAV.esc(notes) + '<br>' : ''}${NAV.fmtLatLon(lat, lon)}</div>`,
  [['Go to', () => goTo({ kind: 'point', name, lat, lon })]]);
function linePopup(name, pts) {
  const a = pts[0], b = pts[pts.length - 1], nA = NAV.endName(a, b), nB = NAV.endName(b, a);
  return popupBox(name, '', [[`Run line ${nA} → ${nB}`, () => runLine(name, pts)], [`Run line ${nB} → ${nA}`, () => runLine(name, pts.slice().reverse())]]);
}

// ---------- GPS ----------
function setFollow(on) {
  state.follow = on;
  if (on && !GPS.watching()) startGPS();
  if (on && state.fix) state.map.setView([state.fix.lat, state.fix.lon], Math.max(state.map.getZoom(), 12));
}

function startGPS() {
  $('#r-pos').textContent = 'Waiting for GPS';
  $('#b-gps').classList.add('hidden');
  GPS.startDevice();
}

// The installed app starts GPS by itself; a browser tab waits to be asked
async function startGPSIfAllowed() {
  let allowed = matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches;
  if (!allowed && navigator.permissions) {
    allowed = await navigator.permissions.query({ name: 'geolocation' }).then((p) => p.state === 'granted', () => false);
  }
  if (allowed) startGPS();
}

function onFix(f) {
  const first = !state.fix;
  state.fix = f;
  state.gpsError = '';
  if (f.sog !== null && f.sog >= MIN_COURSE_MS && f.cog !== null) state.course = f.cog;
  else if (f.sog !== null && f.sog < MIN_COURSE_MS / 2) state.course = null;
  const ll = [f.lat, f.lon];
  if (first) { state.boat.addTo(state.map); }
  if (f.acc) { state.accuracy.setLatLng(ll).setRadius(f.acc); if (!state.map.hasLayer(state.accuracy)) state.accuracy.addTo(state.map); } else state.accuracy.remove();
  state.boat.setLatLng(ll);
  state.boat.setIcon(state.course === null ? dotIcon : boatIcon);
  const svg = state.boat.getElement() && state.boat.getElement().querySelector('svg');
  if (svg && state.course !== null) svg.style.transform = `rotate(${state.course}deg)`;
  if (state.follow && first) setFollow(true);
  else if (state.follow) state.map.panTo(ll, { animate: false });
  $('#b-gps').classList.add('hidden');
  $('#r-sog').textContent = NAV.fmtSpeed(f.sog);
  $('#r-cog').textContent = state.course !== null ? NAV.fmtBearing(state.course) : '-';
  $('#r-pos').textContent = NAV.fmtLatLon(f.lat, f.lon);
  $('#r-acc').textContent = f.acc ? `±${Math.round(f.acc)} m` : '';
  $('#r-src').textContent = f.source === 'serial' ? '(serial GPS)' : '';
  checkStale();
  updateGoto();
  recordFix(f);
  showDepth();
  for (const fn of state.fixListeners) fn(f);
}

function onGpsStatus(msg, bad) {
  if (bad && /not allowed|no location/i.test(msg)) state.gpsError = msg;
  else if (bad && !state.fix) say(msg, true, 6000);
  for (const fn of state.statusListeners) fn(msg, bad);
  checkStale();
}

// A position that stopped updating looks the same as a boat that stopped moving,
// so a lost signal is announced.
function checkStale() {
  const age = state.fix ? Date.now() - state.fix.ts : Infinity;
  state.stale = age > STALE_MS;
  document.body.classList.toggle('stale', state.stale && !!state.fix);
  if (Date.now() < state.msgUntil) return;
  if (state.gpsError) showAlert(state.gpsError, true, false);
  else if (state.fix && state.stale) showAlert(`GPS LOST. Position is ${Math.round(age / 1000)} seconds old.`, true, false);
  else $('#alert').classList.add('hidden');
}

// ---------- depth readout ----------
// From the bathymetry grid while that is the base map (and has a depth there), otherwise the chart
function showDepth() {
  let place = fixNow() || state.fix, where = 'at boat';
  if (state.mouse) { const { lat, lng } = state.map.containerPointToLatLng(state.mouse); place = { lat, lon: lng }; where = 'at cursor'; }
  else if (state.touched) { place = state.touched; where = 'where touched'; }
  const grid = place && state.map.hasLayer(BASES.bathy.layer) ? BATHY.depthAt(place.lat, place.lon) : null;
  $('#r-where').textContent = `${grid === null ? 'Charted' : 'Grid'} depth ${where}`;
  $('#r-depth-cell').classList.toggle('of-boat', !state.mouse && !state.touched);
  if (grid !== null) { $('#r-depth').textContent = `${NAV.fmtDepthValue(grid, state.unit)} ${state.unit}`; return; }
  if (!place || !state.chart) { $('#r-depth').textContent = '-'; return; }
  const b = state.chart.bottomAt(place.lat, place.lon);
  if (!b) { $('#r-depth').textContent = 'no chart data'; return; }
  $('#r-depth').textContent = b.depth !== null ? `${NAV.fmtDepthValue(b.depth, state.unit)} ${state.unit}`
    : NAV.fmtDepthRange(b.area.DRVAL1, b.area.DRVAL2, state.unit);
}
let touchTimer = null;
function touchAt(ll) {
  state.touched = { lat: ll.lat, lon: ll.lng };
  state.cross.setLatLng(ll).addTo(state.map);
  clearTimeout(touchTimer);
  touchTimer = setTimeout(() => { state.touched = null; state.cross.remove(); showDepth(); }, TOUCH_MS);
  showDepth();
}
function watchMouse(m) {
  const box = m.getContainer();
  let waiting = false;
  const update = () => { if (waiting) return; waiting = true; requestAnimationFrame(() => { waiting = false; showDepth(); }); };
  box.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    const r = box.getBoundingClientRect();
    state.mouse = e.target.closest('.leaflet-control') ? null : L.point(e.clientX - r.left, e.clientY - r.top);
    update();
  });
  box.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') { state.mouse = null; update(); } });
}

// ---------- go to / run line ----------
function goTo(t) {
  state.target = t;
  saveSetting('target', JSON.stringify(t));
  panel(null);
  updateGoto();
}
function runLine(name, pts) { goTo({ kind: 'line', name, pts }); }
function stopGoto() { state.target = null; saveSetting('target', 'null'); updateGoto(); }

function updateGoto() {
  const t = state.target, f = state.fix;
  $('#goto').classList.toggle('hidden', !t);
  $('#g-rev').classList.toggle('hidden', !t || t.kind !== 'line');
  if (!t) { state.toLine.setLatLngs([]); state.runLine.remove(); return; }
  $('#g-name').textContent = t.name;
  const info = $('#g-info');
  const eta = (m) => (f && f.sog > 0.5 ? ` <small>${NAV.fmtDuration(m / f.sog * 1000)} at ${NAV.fmtSpeed(f.sog)}</small>` : '');
  if (t.kind === 'point') {
    $('#g-kind').textContent = 'Going to';
    state.runLine.remove();
    state.toLine.setLatLngs(f ? [[f.lat, f.lon], [t.lat, t.lon]] : []);
    if (!f) { info.textContent = 'Waiting for GPS'; return; }
    const d = NAV.distanceM(f.lat, f.lon, t.lat, t.lon);
    info.innerHTML = `${NAV.fmtDistance(d)} &nbsp;${NAV.fmtBearing(NAV.bearing(f.lat, f.lon, t.lat, t.lon))}${eta(d)}`;
    return;
  }
  $('#g-kind').textContent = 'Running line';
  state.runLine.setLatLngs(t.pts);
  if (!state.map.hasLayer(state.runLine)) { state.runLine.addTo(state.map); restack(); }
  if (!f) { info.textContent = 'Waiting for GPS'; state.toLine.setLatLngs([]); return; }
  const n = NAV.lineNav(f.lat, f.lon, t.pts);
  if (n.beforeStart && n.distStartM > 150) {
    state.toLine.setLatLngs([[f.lat, f.lon], t.pts[0]]);
    info.innerHTML = `To start: ${NAV.fmtDistance(n.distStartM)} &nbsp;${NAV.fmtBearing(n.bearingStart)}${eta(n.distStartM)}<br><small>then ${NAV.fmtDistance(n.totalM)} along the line</small>`;
    return;
  }
  if (n.pastEnd && n.distEndM < 300) {
    state.toLine.setLatLngs([]);
    info.innerHTML = 'End of line';
    return;
  }
  state.toLine.setLatLngs([[f.lat, f.lon], n.next]);
  const off = n.offM < 5 ? 'on line' : `${NAV.fmtDistance(n.offM)} ${n.side === 'L' ? 'left' : 'right'} of line`;
  info.innerHTML = `<span class="xte${n.offM > 100 ? ' far' : ''}">${off}</span> &nbsp;Steer ${NAV.fmtBearing(n.bearingNext)}<br>` +
    `<small>${NAV.fmtDistance(n.remainingM)} to end of line${eta(n.remainingM)}</small>`;
}

// ---------- waypoints ----------
async function refreshWaypoints() {
  state.waypoints = await DB.getAll('waypoints');
  state.wptLayer.clearLayers();
  for (const w of state.waypoints) {
    L.marker([w.lat, w.lon], { icon: wptIcon }).on('click', () => editWaypoint(w))
      .bindTooltip(NAV.esc(w.name), { permanent: true, direction: 'right', offset: [12, -20], className: 'wlabel' })
      .addTo(state.wptLayer);
  }
  renderWaypoints();
  for (const fn of state.chartListeners) fn();
}

function renderWaypoints() {
  const f = state.fix;
  const all = [...state.waypoints.map((w) => ({ w, plan: false })), ...state.plan.map((w) => ({ w, plan: true }))];
  for (const r of all) r.d = f ? NAV.distanceM(f.lat, f.lon, r.w.lat, r.w.lon) : null;
  all.sort((a, b) => (f ? a.d - b.d : a.w.name.localeCompare(b.w.name, undefined, { numeric: true })));
  const box = $('#wpt-list');
  box.textContent = all.length ? '' : 'No waypoints yet.';
  for (const { w, plan, d } of all) {
    const open = document.createElement('button'); open.className = 'open';
    const name = document.createElement('span'); name.textContent = w.name;
    if (plan) { const b = document.createElement('span'); b.className = 'badge'; b.textContent = 'plan'; name.append(b); }
    const sub = document.createElement('span'); sub.className = 'lab';
    sub.textContent = f ? `${NAV.fmtDistance(d)}  ${NAV.fmtBearing(NAV.bearing(f.lat, f.lon, w.lat, w.lon))}` : NAV.fmtLatLon(w.lat, w.lon);
    open.append(name, sub);
    open.onclick = () => { setFollow(false); state.map.setView([w.lat, w.lon], Math.max(state.map.getZoom(), 13)); if (!plan) editWaypoint(w); else panel(null); };
    const go = document.createElement('button'); go.textContent = 'Go to';
    go.onclick = () => goTo({ kind: 'point', name: w.name, lat: w.lat, lon: w.lon });
    const row = document.createElement('div'); row.className = 'item'; row.append(open, go);
    box.append(row);
  }
}

function panel(id) {
  for (const p of document.querySelectorAll('.panel')) p.classList.toggle('hidden', p.id !== id);
}

function editWaypoint(w) {
  state.editing = w;
  $('#e-title').textContent = w.id ? 'Waypoint' : 'New waypoint';
  $('#e-name').value = w.name || '';
  $('#e-name').placeholder = `WP${state.waypoints.length + 1}`;
  $('#e-notes').value = w.notes || '';
  $('#e-delete').classList.toggle('hidden', !w.id);
  $('#e-delete').textContent = 'Delete';
  $('#e-goto').classList.toggle('hidden', !w.id);
  const d = state.chart ? state.chart.depthAt(w.lat, w.lon) : null;
  $('#e-where').textContent = NAV.fmtLatLon(w.lat, w.lon) + (d ? `, charted ${NAV.fmtDepthRange(d.DRVAL1, d.DRVAL2, state.unit)}` : '');
  panel('p-edit');
}

async function saveWaypoint() {
  const w = state.editing;
  const rec = { id: w.id || `${state.cfg.device_id}_${DB.uuid()}`, lat: w.lat, lon: w.lon, created: w.created || Date.now(),
    name: $('#e-name').value.trim() || $('#e-name').placeholder, notes: $('#e-notes').value.trim() };
  try { await DB.put('waypoints', rec); } catch (err) { say(`Waypoint NOT saved: ${err.message}`, true, 8000); return; }
  panel(null);
  await refreshWaypoints();
  say(`Saved ${rec.name}.`);
}

async function deleteWaypoint() {
  const b = $('#e-delete');
  if (b.textContent === 'Delete') { b.textContent = 'Tap again to delete'; return; }
  try { await DB.del('waypoints', state.editing.id); } catch (err) { say(`NOT deleted: ${err.message}`, true, 8000); return; }
  panel(null);
  await refreshWaypoints();
}

// ---------- tracks ----------
function trackSegments(points) {
  const segs = [];
  let cur = null, last = null;
  for (const p of points) {
    if (!cur || p.ts - last.ts > TRACK_GAP_MS) { cur = []; segs.push(cur); }
    cur.push(p); last = p;
  }
  return segs;
}

async function refreshTracks() {
  state.tracks = (await DB.getAll('tracks')).sort((a, b) => b.start_ts - a.start_ts);
  state.trackLayer.clearLayers();
  state.trackLines = {};
  for (const t of state.tracks) {
    const pts = (await DB.pointsOf(t.id)).sort((a, b) => a.ts - b.ts);
    t.n = pts.length;
    t.km = pts.reduce((s, p, i) => i ? s + NAV.distanceM(pts[i - 1].lat, pts[i - 1].lon, p.lat, p.lon) : 0, 0) / 1000;
    t.last = pts[pts.length - 1] || null;
    t.first = pts[0] || null;
    const lines = trackSegments(pts).map((seg) => L.polyline(seg.map((p) => [p.lat, p.lon]),
      { color: t.imported ? '#9b59b6' : '#ff5a1f', weight: 3, opacity: 0.9, interactive: false }).addTo(state.trackLayer));
    state.trackLines[t.id] = lines;
    t.pts = pts.map((p) => [p.lat, p.lon]);
  }
  renderTracks();
  restack();
  showExportState();
}

function renderTracks() {
  const box = $('#trk-list');
  box.textContent = state.tracks.length ? '' : 'No tracks yet. Tap Track to record one.';
  for (const t of state.tracks) {
    const open = document.createElement('button'); open.className = 'open';
    const recNow = state.rec && state.rec.track.id === t.id;
    open.textContent = t.name + (recNow ? ' (recording)' : '');
    const sub = document.createElement('span'); sub.className = 'lab';
    sub.textContent = `${t.km.toFixed(1)} km, ${count(t.n, 'point')}`;
    open.append(sub);
    open.onclick = () => { const ls = state.trackLines[t.id]; if (ls && ls.length) { setFollow(false); state.map.fitBounds(L.featureGroup(ls).getBounds().pad(0.1)); panel(null); } };
    const run = document.createElement('button'); run.textContent = 'Run';
    run.title = 'Follow this track as a line';
    run.onclick = () => { if (t.pts.length > 1) runLine(t.name, t.pts.length > 400 ? t.pts.filter((p, i) => i % Math.ceil(t.pts.length / 400) === 0 || i === t.pts.length - 1) : t.pts); };
    const del = document.createElement('button'); del.textContent = 'Delete'; del.className = 'danger';
    del.onclick = async () => {
      if (del.textContent === 'Delete') { del.textContent = 'Sure?'; return; }
      if (recNow) await stopTrack();
      await DB.delPointsOf(t.id); await DB.del('tracks', t.id);
      await refreshTracks();
    };
    const row = document.createElement('div'); row.className = 'item'; row.append(open, run, del);
    box.append(row);
  }
}

async function startTrack() {
  const now = Date.now();
  const t = { id: `${state.cfg.device_id}_${DB.uuid()}`, device_id: state.cfg.device_id, name: `Track ${NAV.fmtAK(now).slice(0, 16)}`, start_ts: now, end_ts: null };
  await DB.put('tracks', t);
  state.rec = { track: t, last: null, line: null };
  saveSetting('rec', t.id);
  showTrackButtons();
  if (!GPS.watching()) startGPS();
  await refreshTracks();
  say('Recording track.');
}
async function stopTrack() {
  if (!state.rec) return;
  state.rec.track.end_ts = Date.now();
  await DB.put('tracks', state.rec.track);
  state.rec = null;
  saveSetting('rec', '');
  await refreshTracks();
  showTrackButtons();
  say('Track stopped.');
}
function showTrackButtons() {
  $('#b-track').setAttribute('aria-pressed', !!state.rec);
  $('#b-track').textContent = state.rec ? 'Recording' : 'Track';
  for (const fn of state.trackListeners) fn(!!state.rec);
}

async function recordFix(f) {
  const r = state.rec;
  if (!r || (f.acc && f.acc > 100)) return;
  const last = r.last;
  if (last) {
    const dt = f.ts - last.ts, d = NAV.distanceM(last.lat, last.lon, f.lat, f.lon);
    if (dt < TRACK_MIN_MS || (d < TRACK_MIN_M && dt < 60000)) return;
  }
  const p = { id: `${state.cfg.device_id}_${DB.uuid()}`, track_id: r.track.id, device_id: state.cfg.device_id, ts: f.ts, lat: f.lat, lon: f.lon,
    sog: f.sog, cog: f.cog, acc: f.acc, source: f.source, gps_time: f.gps_time };
  r.last = p;
  try { await DB.put('track_points', p); } catch (err) { say(`Track point NOT saved: ${err.message}`, true, 6000); return; }
  if (!r.line || (last && p.ts - last.ts > TRACK_GAP_MS)) {
    r.line = L.polyline([], { color: '#ff5a1f', weight: 3, opacity: 0.9, interactive: false }).addTo(state.trackLayer);
  }
  r.line.addLatLng([p.lat, p.lon]);
}

async function resumeTrack() {
  const id = setting('rec', '');
  if (!id) return;
  const t = await DB.get('tracks', id);
  if (!t || t.end_ts) { saveSetting('rec', ''); return; }
  const pts = (await DB.pointsOf(id)).sort((a, b) => a.ts - b.ts);
  const last = pts[pts.length - 1] || null;
  if (last && Date.now() - last.ts > NEW_TRACK_AFTER_MS) {
    // Left recording overnight (or the app was closed for hours): close that
    // track where it stopped and start today's as a new one
    t.end_ts = last.ts;
    await DB.put('tracks', t);
    await startTrack();
    return;
  }
  state.rec = { track: t, last, line: null };
  showTrackButtons();
  startGPS();                   // keep recording after a crash or restart without a tap
}

// ---------- GPX files ----------
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
const stamp = () => NAV.fmtAK(Date.now()).slice(0, 16).replace(/[: ]/g, (c) => (c === ' ' ? '_' : ''));

async function exportGPX() {
  const tracks = [];
  for (const t of state.tracks) {
    const pts = (await DB.pointsOf(t.id)).sort((a, b) => a.ts - b.ts);
    if (pts.length) tracks.push({ name: t.name, segments: trackSegments(pts) });
  }
  if (!state.waypoints.length && !tracks.length) { say('Nothing to export yet.'); return; }
  download(`winter_${(state.cfg.device_label || 'tablet').replace(/\W+/g, '-')}_${stamp()}.gpx`, NAV.toGPX({ waypoints: state.waypoints, tracks }, 'WINTER waypoints and tracks'), 'application/gpx+xml');
  saveSetting('exported', String(Date.now()));
  showExportState();
  say(`Exported ${count(state.waypoints.length, 'waypoint')} and ${count(tracks.length, 'track')} to Downloads.`, false, 6000);
}

async function importGPX(file) {
  if (!file) return;
  try {
    const doc = new DOMParser().parseFromString(await file.text(), 'application/xml');
    const { waypoints, lines, skipped } = NAV.fromGPX(doc);
    const same = (a, b) => a.name === b.name && NAV.distanceM(a.lat, a.lon, b.lat, b.lon) < 5;
    const fresh = waypoints.filter((n) => !state.waypoints.some((s) => same(s, n)));
    await DB.putMany('waypoints', fresh.map((w) => ({ ...w, id: `${state.cfg.device_id}_${DB.uuid()}`, created: w.created || Date.now() })));
    let nTracks = 0;
    for (const ln of lines) {
      if (state.tracks.some((t) => t.name === ln.name && t.imported)) continue;     // importing the same file twice adds nothing
      const t = { id: `${state.cfg.device_id}_${DB.uuid()}`, device_id: state.cfg.device_id, name: ln.name, imported: true, start_ts: Date.now(), end_ts: Date.now() };
      let ts = 0;
      // A route has no times: give its points increasing times so they stay in order
      const pts = ln.segments.flat().map((p) => ({ id: `${t.id}_${ts}`, track_id: t.id, ts: p.ts || ++ts, lat: p.lat, lon: p.lon }));
      await DB.put('tracks', t);
      await DB.putMany('track_points', pts);
      nTracks++;
    }
    await refreshWaypoints();
    await refreshTracks();
    const notes = [`Imported ${count(fresh.length, 'waypoint')}`];
    if (nTracks) notes.push(count(nTracks, 'track or route'));
    if (waypoints.length > fresh.length) notes.push(`${waypoints.length - fresh.length} already saved`);
    if (skipped) notes.push(`${skipped} skipped, no position`);
    say(`${notes.join('; ')}.`, false, 6000);
  } catch (err) {
    say(`Import failed: ${err.message}`, true, 8000);
  }
}

// Data stay only on the device until exported, so say when that was, and
// nag (the red button under the readout) once there is old unexported data
async function showExportState() {
  const last = Number(setting('exported', '0'));
  let oldest = Infinity;
  for (const w of state.waypoints) if (w.created > last) oldest = Math.min(oldest, w.created);
  for (const t of state.tracks) if (!t.imported && t.last && t.last.ts > last) oldest = Math.min(oldest, Math.max(t.first.ts, last));
  state.exportDue = oldest < Infinity && Date.now() - oldest > EXPORT_NAG_MS;
  $('#s-last').textContent = last ? `Last exported ${NAV.fmtAK(last).slice(0, 16)} (Alaska).` : 'Not exported yet.';
  showReady();
}

// ---------- saving for no signal ----------
function tileRange(z, a) {
  const n = 2 ** z, R = Math.PI / 180;
  const tx = (lon) => Math.floor((lon + 180) / 360 * n);
  const ty = (lat) => Math.floor((1 - Math.asinh(Math.tan(lat * R)) / Math.PI) / 2 * n);
  return { x0: tx(a.w), x1: tx(a.e), y0: ty(a.n), y1: ty(a.s) };
}
function noaaTileList() {
  const urls = [];
  const addArea = (z, a) => { const r = tileRange(z, a); for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) urls.push(noaaTileUrl(z, x, y)); };
  for (const z of NOAA_ZOOMS) addArea(z, SURVEY_AREA);
  addArea(NOAA_ZOOMS_TUXEDNI.z, NOAA_ZOOMS_TUXEDNI);
  return urls;
}

let savingNoaa = false;
async function saveNoaa() {
  if (savingNoaa || !('caches' in window)) return;
  savingNoaa = true;
  const urls = noaaTileList();
  const cache = await caches.open(NOAA_CACHE);
  let done = 0, failed = 0;
  $('#o-progress').classList.remove('hidden');
  $('#o-save-noaa').disabled = true;
  const show = () => { $('#o-progress div').style.width = `${done / urls.length * 100}%`; $('#o-noaa-info').textContent = `Saving: ${done} of ${urls.length} tiles${failed ? `, ${failed} failed` : ''}. Keep the app open.`; };
  let next = 0;
  async function worker() {
    while (next < urls.length) {
      const url = urls[next++];
      try {
        if (!(await cache.match(url))) {
          const r = await fetch(url, { mode: 'cors' });
          if (!r.ok || !(r.headers.get('content-type') || '').startsWith('image')) throw new Error(r.status);
          await cache.put(url, r);
        }
      } catch (_) { failed++; }
      done++;
      if (done % 10 === 0 || done === urls.length) show();
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  savingNoaa = false;
  $('#o-save-noaa').disabled = false;
  $('#o-progress').classList.add('hidden');
  say(failed ? `NOAA chart saved except ${failed} tiles. Tap Save again to retry them.` : 'NOAA chart saved for the survey area.', !!failed, 8000);
  showReady();
}

async function showReady() {
  let text;
  const local = location.protocol === 'file:' || ['localhost', '127.0.0.1'].includes(location.hostname);
  const chartSaved = 'caches' in window && !!(await caches.match('data/chart_data.js', { ignoreSearch: true }).catch(() => null));
  if (location.protocol === 'file:') text = 'No. This page was opened from a file. Use the website.';
  else if (local) text = 'Not on localhost (offline saving is switched off for testing). Use the website.';
  else if (!state.appSaved || !chartSaved) text = 'Not yet. The app and vector chart are still being saved. Stay on the internet for a minute, then reopen this panel.';
  else text = 'Yes. The app and the vector chart are saved on this device.';
  let noaa = '';
  if ('caches' in window) {
    const c = await caches.open(NOAA_CACHE); const n = (await c.keys()).length; const total = noaaTileList().length;
    noaa = n >= total ? `NOAA chart: saved for the survey area (${n} tiles).` : `NOAA chart: ${n} of ${total} tiles saved (Homer to Chinitna, more detail around Tuxedni).`;
    $('#o-save-noaa').textContent = n >= total ? 'Check NOAA chart again' : n ? 'Finish saving NOAA chart' : 'Save NOAA chart for the survey area';
  }
  $('#o-ready').textContent = text;
  if (state.loadTimes) $('#o-version').textContent = `Chart opened in ${state.loadTimes[0]} s (reading) + ${state.loadTimes[1]} s (drawing).`;
  if (!savingNoaa) $('#o-noaa-info').textContent = noaa + ' About 20 KB per tile.';
  const bad = !local && (!state.appSaved || !chartSaved);
  $('#map-state').textContent = bad ? 'Not saved for use with no signal' : 'Export waypoints and tracks';
  $('#map-state').dataset.go = bad ? 'p-options' : 'p-wpts';
  $('#map-state').classList.toggle('hidden', !bad && !state.exportDue);
  $('#map-state').classList.toggle('bad', bad || state.exportDue);
  if (navigator.storage && navigator.storage.estimate) {
    const e = await navigator.storage.estimate();
    const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
    $('#o-storage').textContent = `Using ${Math.round(e.usage / 1e6)} MB of ${Math.round(e.quota / 1e6)} MB. ` +
      (persisted ? 'Storage is marked persistent.' : 'Storage is not marked persistent: export often.');
  }
}

async function saveApp() {
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return showReady();
  if (local) {     // stale cached files during development cost more than they save
    (await navigator.serviceWorker.getRegistrations()).forEach((r) => r.unregister());
    return showReady();
  }
  try {
    // controllerchange also fires on the very first install (clients.claim());
    // only a page that was already run by an older copy needs reopening
    const hadCopy = !!navigator.serviceWorker.controller;
    await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    state.appSaved = true;
    if (hadCopy) navigator.serviceWorker.addEventListener('controllerchange', () => say('A new version of the app is saved. Close and reopen the app to use it.', false, 8000));
  } catch (err) { console.error(err); }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  showReady();
}

async function keepAwake() {
  if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
  try { await navigator.wakeLock.request('screen'); } catch (_) { /* refused on low battery */ }
}

// ---------- tabs ----------
function setTab(tab) {
  document.body.classList.toggle('logmode', tab === 'log');
  $('#logpanel').classList.toggle('hidden', tab !== 'log');
  for (const b of document.querySelectorAll('#tabs button')) b.setAttribute('aria-pressed', b.dataset.tab === tab);
  saveSetting('tab', tab);
  panel(null);
  setTimeout(() => state.map.invalidateSize(), 50);
  if (tab === 'log' && typeof LOG !== 'undefined') LOG.shown();
}

// ---------- startup ----------
function setUnit(u) {
  state.unit = u;
  saveSetting('unit', u);
  for (const b of document.querySelectorAll('#o-units button')) b.setAttribute('aria-pressed', b.dataset.u === u);
  if (state.chart) state.chart.setUnit(u);
  showDepth();
}

function wire() {
  $('#b-gps').onclick = () => setFollow(true);
  $('#b-mark').onclick = () => {
    const f = fixNow();
    if (!GPS.watching()) startGPS();
    if (!f) { say('No current GPS position. Press and hold the map to mark a place instead.', true, 6000); return; }
    editWaypoint({ lat: f.lat, lon: f.lon });        // the position at the tap, not at Save
  };
  $('#b-track').onclick = () => (state.rec ? stopTrack() : startTrack());
  $('#b-wpts').onclick = () => { renderWaypoints(); renderTracks(); panel('p-wpts'); };
  $('#b-layers').onclick = () => { renderLayersPanel(); panel('p-layers'); };
  $('#b-options').onclick = () => { showReady(); panel('p-options'); };
  $('#b-help').onclick = () => panel('p-help');
  $('#map-state').onclick = () => { const p = $('#map-state').dataset.go || 'p-options'; if (p === 'p-wpts') { renderWaypoints(); renderTracks(); } else showReady(); panel(p); };
  for (const b of document.querySelectorAll('.panel .close')) b.onclick = () => panel(null);
  $('#e-save').onclick = saveWaypoint;
  $('#e-delete').onclick = deleteWaypoint;
  $('#e-goto').onclick = () => { const w = state.editing; goTo({ kind: 'point', name: w.name, lat: w.lat, lon: w.lon }); };
  $('#g-stop').onclick = stopGoto;
  $('#g-rev').onclick = () => { const t = state.target; if (t && t.kind === 'line') runLine(t.name, t.pts.slice().reverse()); };
  $('#s-export').onclick = exportGPX;
  $('#s-import').onclick = () => $('#s-file').click();
  $('#s-file').onchange = (e) => { importGPX(e.target.files[0]); e.target.value = ''; };
  $('#o-save-noaa').onclick = saveNoaa;
  for (const b of document.querySelectorAll('#o-units button')) b.onclick = () => setUnit(b.dataset.u);
  for (const b of document.querySelectorAll('#tabs button')) b.onclick = () => setTab(b.dataset.tab);
  new ResizeObserver(() => document.documentElement.style.setProperty('--readout', `${$('#readout').offsetHeight}px`)).observe($('#readout'));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    keepAwake();
    if (GPS.source() === 'device') GPS.startDevice();       // Android can drop the watch while the screen is off
    checkStale();
  });
  document.addEventListener('pointerdown', keepAwake, { once: true });
}

async function init() {
  wire();                       // first, so a later failure cannot leave dead buttons
  initMap();
  setUnit(setting('unit', 'ft'));
  // Survey and mine layers first in the panel; the chart's own come after it loads
  addItem('plan', 'eDNA sites (plan)', state.planLayer, 'mine');
  addItem('planline', 'Planned lines', state.planLineLayer, 'mine');
  addItem('wpt', 'My waypoints', state.wptLayer, 'mine');
  addItem('track', 'Tracks', state.trackLayer, 'mine');
  addItem('events', 'Log entries', state.eventLayer, 'mine');
  for (const it of state.items) addAndRestore(it);
  BASES.vector.layer.addTo(state.map);
  GPS.init({ onFix, onStatus: onGpsStatus });
  setInterval(checkStale, 1000);
  setInterval(showExportState, 600000);
  startGPSIfAllowed();
  keepAwake();
  try {
    await DB.open();
    state.cfg = await DB.config();
    await refreshWaypoints();
    await resumeTrack();
    await refreshTracks();
    showExportState();
  } catch (err) {
    say(`Saved data could not be opened: ${err.message}`, true, 10000);
  }
  readyResolve();
  try { const t = JSON.parse(setting('target', 'null')); if (t) { state.target = t; updateGoto(); } } catch (_) { /* none */ }
  setTab(setting('tab', 'nav'));
  saveApp();
  loadPlan();
  setTimeout(loadChart, 50);    // let the page paint "Loading chart" first
}

// Used by log.js
let readyResolve;
const APP = {
  ready: new Promise((r) => { readyResolve = r; }),
  state, say, fixNow, setting, saveSetting, download, stamp, startTrack, stopTrack, trackSegments,
  onFix: (fn) => state.fixListeners.push(fn),
  onGpsStatus: (fn) => state.statusListeners.push(fn),
  onListsChanged: (fn) => state.chartListeners.push(fn),
  onTrack: (fn) => state.trackListeners.push(fn),
  isRecording: () => !!state.rec,
  stationNames: () => [...state.plan.map((w) => w.name), ...state.waypoints.map((w) => w.name)],
  transectNames: () => (state.chart ? state.chart.transects : []),
  nearestStation(lat, lon, maxM = 1000) {
    let best = null;
    for (const w of [...state.plan, ...state.waypoints]) {
      const d = NAV.distanceM(lat, lon, w.lat, w.lon);
      if (d <= maxM && (!best || d < best.d)) best = { name: w.name, d };
    }
    return best;
  },
  depthAt: (lat, lon) => (state.chart ? state.chart.depthAt(lat, lon) : null),
};

init();
