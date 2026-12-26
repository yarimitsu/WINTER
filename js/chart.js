// chart.js - the vector chart and project layers from data/chart_data.js (built by
// scripts/build_chart_viewer.R, the same file the chart viewer uses). Styles and
// depth bins match chart_viewer/index.html.
//
// build() returns the layer list for the Layers panel, a charted-depth lookup,
// and the lines and points that can be navigated to.

const CHARTLAYERS = (() => {
  const props = (f) => f.properties || {};
  const WATLEV = { 1: 'partly submerged at HW', 2: 'always dry', 3: 'always under water', 4: 'covers and uncovers', 5: 'awash', 6: 'subject to flooding', 7: 'floating' };
  const CATOBS = { 1: 'snag/stump', 2: 'wellhead', 3: 'diffuser', 4: 'crib', 5: 'fish haven', 6: 'foul area', 7: 'foul ground', 8: 'ice boom', 9: 'ground tackle', 10: 'boom' };

  // Shallowest charted depth bins (m, MLLW): the ENC's own fathom bands
  const DEPTH_BINS = [
    { lt: 0, col: '#d9c7a0', lab: 'dries' },
    { lt: 1.8, col: '#deebf7', lab: '0 - 1.8' },
    { lt: 3.6, col: '#c6dbef', lab: '1.8 - 3.6' },
    { lt: 5.4, col: '#9ecae1', lab: '3.6 - 5.4' },
    { lt: 9.1, col: '#6baed6', lab: '5.4 - 9.1' },
    { lt: 18.2, col: '#4292c6', lab: '9.1 - 18.2' },
    { lt: 36.5, col: '#2171b5', lab: '18.2 - 36.5' },
    { lt: 54.8, col: '#08519c', lab: '36.5 - 54.8' },
    { lt: Infinity, col: '#08306b', lab: '> 54.8' },
  ];
  const depColor = (d) => (d === null || d === undefined) ? '#eeeeee' : DEPTH_BINS.find((b) => d < b.lt).col;

  // The depth areas are drawn solid, or the picture under them would tint the colors:
  // each is its color at 85% over white
  const solid = (hex) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.85 + 255 * 0.15).toString(16).padStart(2, '0')).join('');
  const MODIS = { url: 'data/modis_land.jpg', bounds: [[58.6, -155], [61.7, -149]] };      // made by tools/build_modis.py

  const svg = (inner) => `<svg class="sw" width="28" height="16" viewBox="0 0 24 14">${inner}</svg>`;
  const SW = {
    depth: svg(DEPTH_BINS.slice(1).map((b, i) => `<rect x="${i * 3}" y="2" width="3" height="10" fill="${b.col}"/>`).join('')),
    land: svg('<rect x="1" y="2" width="22" height="10" fill="#e6dcb5" stroke="#8a7a40"/>'),
    modis: svg('<rect x="1" y="2" width="22" height="10" fill="#e9eef2" stroke="#567"/><path d="M2 11 L8 4 L12 9 L16 5 L22 11" fill="none" stroke="#567" stroke-width="1.5"/>'),
    coast: svg('<line x1="1" y1="7" x2="23" y2="7" stroke="#000" stroke-width="1.5"/>'),
    contour: svg('<path d="M1 10 Q8 2 14 8 T23 4" fill="none" stroke="#1d3b5c" stroke-width="1.2"/>'),
    sound: svg('<text x="12" y="11" text-anchor="middle" font-size="10" fill="#234">12.8</text>'),
    rock: svg('<text x="12" y="12" text-anchor="middle" font-size="14" font-weight="bold" fill="#c00">+</text>'),
    obstr: svg('<rect x="2" y="2" width="20" height="10" fill="#c00" fill-opacity=".25" stroke="#c00" stroke-dasharray="4 3"/>'),
    wreck: svg('<text x="12" y="12" text-anchor="middle" font-size="13" font-weight="bold" fill="#c00">&#10006;</text>'),
    cable: svg('<line x1="1" y1="7" x2="23" y2="7" stroke="#a0a" stroke-width="1.5" stroke-dasharray="6 4"/>'),
    aid: svg('<circle cx="12" cy="7" r="4" fill="#a0a" fill-opacity=".8" stroke="#a0a"/>'),
    seabed: svg('<rect x="2" y="2" width="20" height="10" fill="#7a5230" fill-opacity=".15" stroke="#7a5230" stroke-dasharray="2 3"/>'),
    mooring: svg('<text x="12" y="12" text-anchor="middle" font-size="15" fill="#d62">&#10033;</text>'),
    buffer: svg('<circle cx="12" cy="7" r="6" fill="#d62" fill-opacity=".15" stroke="#d62"/>'),
    sumtx: svg('<line x1="1" y1="7" x2="23" y2="7" stroke="#333" stroke-width="1.5" stroke-dasharray="6 4"/>'),
    sumtxb: svg('<line x1="1" y1="7" x2="23" y2="7" stroke="#e6007e" stroke-width="4"/>'),
    birdtx: svg('<line x1="1" y1="7" x2="23" y2="7" stroke="#8b0000" stroke-width="3"/>'),
    cover: svg('<rect x="2" y="2" width="20" height="10" fill="none" stroke="#888" stroke-dasharray="6 4"/>'),
    edna: svg('<circle cx="12" cy="7" r="5" fill="#fc0" stroke="#000"/>'),
    trawl: svg('<circle cx="12" cy="7" r="5" fill="#000" fill-opacity=".7" stroke="#000"/>'),
    plan: svg('<circle cx="12" cy="7" r="5" fill="#8b0000" stroke="#fff"/>'),
    planline: svg('<line x1="1" y1="7" x2="23" y2="7" stroke="#00a6a6" stroke-width="3" stroke-dasharray="8 3"/>'),
    wpt: svg('<path d="M12 13C8 9 6 7 6 5a6 6 0 0 1 12 0c0 2-2 4-6 8Z" fill="#ffd23f" stroke="#0b2a3a" stroke-width="1.2"/>'),
    track: svg('<line x1="1" y1="7" x2="23" y2="7" stroke="#ff5a1f" stroke-width="2.5"/>'),
    events: svg('<circle cx="7" cy="7" r="4" fill="#1f77b4"/><circle cx="17" cy="7" r="4" fill="#2ca02c"/>'),
  };

  // Line geometry as [[lat, lon], ...]; parts of a MultiLineString joined in order
  function lineLatLngs(geom) {
    if (!geom || !geom.coordinates) return [];
    const parts = geom.type === 'LineString' ? [geom.coordinates] : geom.type === 'MultiLineString' ? geom.coordinates : [];
    const out = [];
    for (const part of parts) for (const [x, y] of part) {
      const last = out[out.length - 1];
      if (!last || last[0] !== y || last[1] !== x) out.push([y, x]);
    }
    return out;
  }

  function ringHas(ring, x, y) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function polyHas(geom, x, y) {
    if (!geom || !geom.coordinates) return false;
    const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.type === 'MultiPolygon' ? geom.coordinates : [];
    return polys.some((r) => r && r.length && ringHas(r[0], x, y) && !r.slice(1).some((hole) => ringHas(hole, x, y)));
  }
  function bboxOf(geom) {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    const walk = (c) => {
      if (typeof c[0] === 'number') { b[0] = Math.min(b[0], c[0]); b[1] = Math.min(b[1], c[1]); b[2] = Math.max(b[2], c[0]); b[3] = Math.max(b[3], c[1]); } else c.forEach(walk);
    };
    if (geom && geom.coordinates) walk(geom.coordinates);
    return b;
  }

  const popupTable = (p) => '<table class="ptab">' + Object.entries(p).filter(([, v]) => v !== null && v !== '')
    .map(([k, v]) => `<tr><th>${NAV.esc(k)}</th><td>${NAV.esc(v)}</td></tr>`).join('') + '</table>';

  // opts: {map, renderer, unit, nav: {line(name, latlngs), point(name, lat, lon), mark(name, lat, lon)}}
  function build(C, opts) {
    const { map, renderer, nav } = opts;
    let unit = opts.unit || 'm';
    const items = [];
    const add = (key, label, layer, group, on = true) => { items.push({ key, label, layer, group, on, swatch: SW[key] }); };

    // A popup with buttons that start navigation. Built as DOM so the buttons work.
    function navPopup(title, bodyHtml, buttons) {
      const box = document.createElement('div');
      box.className = 'navpop';
      box.innerHTML = `<b>${NAV.esc(title)}</b>${bodyHtml || ''}`;
      const row = document.createElement('div'); row.className = 'row';
      for (const [text, fn] of buttons) {
        const b = document.createElement('button'); b.textContent = text;
        b.onclick = () => { map.closePopup(); fn(); };
        row.append(b);
      }
      box.append(row);
      return box;
    }
    const pointPopup = (name, extra) => (f, l) => {
      const [x, y] = f.geometry.coordinates;
      l.bindPopup(() => navPopup(name(f), (extra ? extra(f) : '') + `<div class="sub">${NAV.fmtLatLon(y, x)}</div>`,
        [['Go to', () => nav.point(name(f), y, x)], ['Save as waypoint', () => nav.mark(name(f), y, x)]]));
    };
    const linePopup = (name) => (f, l) => {
      const pts = lineLatLngs(f.geometry);
      if (pts.length < 2) return;
      const a = pts[0], b = pts[pts.length - 1];
      const len = (pts.reduce((s, p, i) => i ? s + NAV.distanceM(pts[i - 1][0], pts[i - 1][1], p[0], p[1]) : 0, 0) / 1000).toFixed(1);
      const nA = NAV.endName(a, b), nB = NAV.endName(b, a);
      l.bindPopup(() => navPopup(name(f), `<div class="sub">${len} km. Ends: ${nA} ${NAV.fmtLatLon(a[0], a[1])}, ${nB} ${NAV.fmtLatLon(b[0], b[1])}</div>`, [
        [`Run line ${nA} → ${nB}`, () => nav.line(name(f), pts)],
        [`Run line ${nB} → ${nA}`, () => nav.line(name(f), pts.slice().reverse())],
        [`Go to ${nA} end`, () => nav.point(`${name(f)} ${nA} end`, a[0], a[1])],
        [`Go to ${nB} end`, () => nav.point(`${name(f)} ${nB} end`, b[0], b[1])],
      ]));
    };

    // ---------- chart ----------
    const depare = L.geoJSON(C.depare, { renderer, interactive: false,
      style: (f) => ({ fillColor: solid(depColor(props(f).DRVAL1)), fillOpacity: 1, color: '#6d8aa8', weight: 0.4 }) });
    const land = L.geoJSON(C.lndare, { renderer, interactive: false,
      pointToLayer: (f, ll) => L.circleMarker(ll, { renderer, radius: 3, color: '#8a7a40', fillColor: '#e6dcb5', fillOpacity: 1, interactive: false }),
      style: { fillColor: '#e6dcb5', fillOpacity: 1, color: '#8a7a40', weight: 0.8 } });
    // Satellite picture under everything else, seen where the land would be: while it
    // shows, the land has no fill. If it cannot be loaded the land stays as it was.
    map.createPane('landpicture').style.zIndex = 150;
    const modis = L.imageOverlay(MODIS.url, MODIS.bounds, { pane: 'landpicture', interactive: false });
    let modisLoaded = false;
    const landFill = () => {
      const o = modisLoaded && map.hasLayer(modis) ? 0 : 1;
      land.setStyle((f) => (f.geometry.type === 'Point' ? {} : { fillOpacity: o, opacity: o }));
    };
    modis.on('load', () => { modisLoaded = true; landFill(); }).on('add remove', () => setTimeout(landFill));
    const coast = L.geoJSON(C.coalne, { renderer, interactive: false, style: { color: '#000', weight: 1.2 } });
    const contours = L.geoJSON(C.depcnt, { renderer, interactive: false,
      style: (f) => ({ color: '#1d3b5c', weight: props(f).VALDCO <= 10 ? 1.1 : 0.6, opacity: 0.8 }) });
    const seabed = L.geoJSON(C.sbdare, { renderer,
      pointToLayer: (f, ll) => L.circleMarker(ll, { renderer, radius: 3, color: '#7a5230', weight: 1, fillOpacity: 0.5 }),
      style: { color: '#7a5230', weight: 1, fillOpacity: 0.15, dashArray: '2 3' },
      onEachFeature: (f, l) => l.bindPopup('<b>Seabed (S-57 NATSUR/NATQUA codes)</b>' + popupTable(props(f))) });
    const wrecks = L.geoJSON(C.wrecks, {
      pointToLayer: (f, ll) => L.marker(ll, { icon: L.divIcon({ className: '', html: "<span style='color:#c00;font-weight:bold;font-size:15px'>&#10006;</span>", iconSize: [14, 14] }) }),
      onEachFeature: (f, l) => l.bindPopup('<b>Wreck</b>' + popupTable(props(f))) });
    const cables = L.geoJSON({ type: 'FeatureCollection', features: [...(C.cblsub?.features || []), ...(C.pipsol?.features || [])] },
      { renderer, style: { color: '#a0a', weight: 1.5, dashArray: '6 4' }, onEachFeature: (f, l) => l.bindPopup('<b>Cable / pipeline</b>' + popupTable(props(f))) });
    const aids = L.geoJSON({ type: 'FeatureCollection', features: [...(C.lights?.features || []), ...(C.boylat?.features || [])] },
      { renderer, pointToLayer: (f, ll) => L.circleMarker(ll, { renderer, radius: 5, color: '#a0a', fillOpacity: 0.8 }),
        onEachFeature: (f, l) => l.bindPopup('<b>Aid to navigation</b>' + popupTable(props(f))) });
    // Rocks: canvas circles rather than 4,774 DOM markers, which would be slow on a tablet
    const rocks = L.geoJSON(C.uwtroc, { renderer,
      pointToLayer: (f, ll) => L.circleMarker(ll, { renderer, radius: 2.5, color: '#c00', weight: 1.5, fillColor: '#fff', fillOpacity: 1 }),
      onEachFeature: (f, l) => { const p = props(f); l.bindPopup(`<b>Rock</b><br>${WATLEV[p.WATLEV] || 'water level n/a'}<br>Depth: ${p.VALSOU ?? 'n/a'} m`); } });
    const obstr = L.geoJSON(C.obstrn, { renderer, style: { color: '#c00', weight: 1.5, fillColor: '#c00', fillOpacity: 0.25, dashArray: '4 3' },
      pointToLayer: (f, ll) => L.circleMarker(ll, { renderer, radius: 6, color: '#c00', fillOpacity: 0.4 }),
      onEachFeature: (f, l) => { const p = props(f); l.bindPopup(`<b>Obstruction</b>: ${CATOBS[p.CATOBS] || 'type n/a'}<br>${WATLEV[p.WATLEV] || ''}<br>${NAV.esc(p.OBJNAM || '')} ${p.VALSOU != null ? '(' + p.VALSOU + ' m)' : ''}<br>${NAV.esc(p.INFORM || '')}`); } });
    const coverage = L.geoJSON(C.cover, { renderer, interactive: false, style: { color: '#888', weight: 1, fill: false, dashArray: '6 4' } });

    // Soundings: only those in view, at zoom 12+ (about 21,000 in the file)
    const soundings = L.layerGroup();
    const sndPts = (C.soundg?.features || []).map((f) => [f.geometry.coordinates[1], f.geometry.coordinates[0], props(f).DEPTH]).filter((s) => s[2] !== null && s[2] !== undefined);
    function updateSoundings() {
      soundings.clearLayers();
      if (map.getZoom() < 12 || !map.hasLayer(soundings)) return;
      const b = map.getBounds().pad(0.1);
      for (const [y, x, d] of sndPts) {
        if (!b.contains([y, x])) continue;
        soundings.addLayer(L.marker([y, x], { interactive: false, keyboard: false,
          icon: L.divIcon({ className: 'snd', html: NAV.fmtDepthValue(d, unit), iconSize: [30, 12] }) }));
      }
    }
    map.on('moveend overlayadd overlayremove', updateSoundings);
    soundings.on('add', () => setTimeout(updateSoundings, 0));

    // ---------- project ----------
    const mooringIcon = L.divIcon({ className: '', html: "<span style='font-size:20px;color:#d62;text-shadow:0 0 2px #fff'>&#10033;</span>", iconSize: [20, 20], iconAnchor: [10, 10] });
    const moorings = L.geoJSON(C.moorings, { pointToLayer: (f, ll) => L.marker(ll, { icon: mooringIcon }),
      onEachFeature: pointPopup((f) => props(f).type || 'Mooring', (f) => popupTable(props(f))) });
    const buffer = L.layerGroup((C.moorings?.features || []).map((f) => L.circle([f.geometry.coordinates[1], f.geometry.coordinates[0]],
      { renderer, radius: 250, color: '#d62', weight: 1, fillOpacity: 0.12, interactive: false })));
    const txName = (f) => `Transect ${props(f).Transect}`;
    const birdName = (f) => `Bird transect ${props(f).Transect}`;
    const birdTx = L.geoJSON(C.bird_tx, { renderer, style: { color: '#8b0000', weight: 4 }, onEachFeature: linePopup(birdName) });
    const summerTx = C.summer_tx ? L.geoJSON(C.summer_tx, { renderer, style: { color: '#333', weight: 2, dashArray: '6 4' }, onEachFeature: linePopup(txName) }) : null;
    const summerTxB = C.summer_tx_bbox ? L.geoJSON(C.summer_tx_bbox, { renderer, style: { color: '#e6007e', weight: 5 }, onEachFeature: linePopup(txName) }) : null;
    const ednaPrev = C.edna_prev ? L.geoJSON(C.edna_prev, { renderer,
      pointToLayer: (f, ll) => L.circleMarker(ll, { renderer, radius: 6, color: '#000', fillColor: '#fc0', fillOpacity: 0.9, weight: 1 }),
      onEachFeature: pointPopup((f) => `eDNA ${props(f).station_number}`, (f) => popupTable(props(f))) }) : null;
    const trawl = C.trawl24 ? L.geoJSON(C.trawl24, { renderer,
      pointToLayer: (f, ll) => L.circleMarker(ll, { renderer, radius: 6, color: '#000', fillColor: '#000', fillOpacity: 0.7 }),
      onEachFeature: pointPopup((f) => `Trawl ${props(f).station_number}`, (f) => popupTable(props(f))) }) : null;

    // Order = list order in the Layers panel. Project layers first.
    add('birdtx', 'Marine bird transects', birdTx, 'project');
    if (summerTxB) add('sumtxb', 'Acoustic transects, pilot area', summerTxB, 'project');
    if (summerTx) add('sumtx', 'Acoustic transects, all summer', summerTx, 'project');
    add('mooring', 'Moorings (Tuxedni 26-27)', moorings, 'project');
    add('buffer', 'Mooring 250 m buffer', buffer, 'project');
    if (ednaPrev) add('edna', 'Previous eDNA 2021-23', ednaPrev, 'project', false);
    if (trawl) add('trawl', 'Beam trawl 2024', trawl, 'project', false);
    add('depth', 'Depth areas (shallowest charted depth)', depare, 'chart');
    add('land', 'Land', land, 'chart');
    add('modis', 'Satellite picture on land (NASA MODIS, 11 March 2023)', modis, 'chart');
    add('coast', 'Coastline', coast, 'chart');
    add('contour', 'Depth contours', contours, 'chart');
    add('sound', 'Soundings (zoom in)', soundings, 'chart');
    add('rock', 'Rocks', rocks, 'chart');
    add('obstr', 'Obstructions / foul areas', obstr, 'chart');
    add('wreck', 'Wrecks', wrecks, 'chart');
    add('cable', 'Cables / pipelines', cables, 'chart');
    add('aid', 'Lights / buoys', aids, 'chart');
    add('seabed', 'Seabed type', seabed, 'chart', false);
    add('cover', 'ENC coverage', coverage, 'chart', false);

    // ---------- charted depth at a point ----------
    const dIndex = (C.depare?.features || []).map((f) => ({ b: bboxOf(f.geometry), f }));
    function depthAt(lat, lon) {
      let best = null;
      for (const { b, f } of dIndex) {
        if (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) continue;
        if (!polyHas(f.geometry, lon, lat)) continue;
        const p = props(f);
        if (!best || (p.DRVAL1 ?? 1e9) < (best.DRVAL1 ?? 1e9)) best = p;
      }
      return best;
    }

    // ---------- estimated bottom depth at a point ----------
    // Inverse-distance weighting of the nearest charted soundings and contour
    // lines (each contour counts once, at its nearest vertex), kept inside the
    // depth area's own range. Points are bucketed in a grid so a lookup only
    // reads the cells near the place.
    const GY = 0.005, GX = 0.01;                  // about 550 m x 580 m here
    const grid = new Map();
    const cellKey = (iy, ix) => iy * 100000 + ix;
    const put = (y, x, d, id) => {
      const k = cellKey(Math.floor(y / GY), Math.floor(x / GX));
      let c = grid.get(k); if (!c) grid.set(k, c = []);
      c.push(y, x, d, id);
    };
    for (const [y, x, d] of sndPts) put(y, x, d, -1);
    (C.depcnt?.features || []).forEach((f, i) => {
      const d = props(f).VALDCO;
      if (d === null || d === undefined) return;
      for (const [y, x] of lineLatLngs(f.geometry)) put(y, x, d, i);
    });
    const SEARCH_M = 2000, NEAREST = 6;
    function bottomAt(lat, lon) {
      const area = depthAt(lat, lon);
      const kx = 111320 * Math.cos(lat * Math.PI / 180), ky = 110540;
      const ry = Math.ceil(SEARCH_M / ky / GY), rx = Math.ceil(SEARCH_M / kx / GX);
      const cy = Math.floor(lat / GY), cx = Math.floor(lon / GX);
      const snd = [], line = new Map();
      for (let iy = cy - ry; iy <= cy + ry; iy++) for (let ix = cx - rx; ix <= cx + rx; ix++) {
        const c = grid.get(cellKey(iy, ix)); if (!c) continue;
        for (let j = 0; j < c.length; j += 4) {
          const dy = (c[j] - lat) * ky, dx = (c[j + 1] - lon) * kx, m = Math.hypot(dx, dy);
          if (m > SEARCH_M) continue;
          const id = c[j + 3];
          if (id < 0) snd.push([m, c[j + 2]]);
          else { const o = line.get(id); if (!o || m < o[0]) line.set(id, [m, c[j + 2]]); }
        }
      }
      const near = snd.concat([...line.values()]).sort((a, b) => a[0] - b[0]).slice(0, NEAREST);
      if (!near.length) return area ? { depth: null, area } : null;
      let est;
      if (near[0][0] < 5) est = near[0][1];
      else { let sw = 0, sd = 0; for (const [m, d] of near) { const w = 1 / (m * m); sw += w; sd += w * d; } est = sd / sw; }
      if (area) {
        if (area.DRVAL1 !== null && area.DRVAL1 !== undefined) est = Math.max(est, area.DRVAL1);
        if (area.DRVAL2 !== null && area.DRVAL2 !== undefined && area.DRVAL2 > (area.DRVAL1 ?? -1e9)) est = Math.min(est, area.DRVAL2);
      }
      return { depth: est, area, nearestM: near[0][0] };
    }

    // Names for the log's transect list
    const transects = [...(C.summer_tx_bbox?.features || []), ...(C.summer_tx?.features || [])].map(txName)
      .concat((C.bird_tx?.features || []).map(birdName));

    function setUnit(u) { unit = u; updateSoundings(); }

    return { items, depthAt, bottomAt, setUnit, transects: [...new Set(transects)], updateSoundings };
  }

  return { build, DEPTH_BINS, SW, lineLatLngs };
})();
