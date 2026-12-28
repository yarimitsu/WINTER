// log.js - the science log (Log tab): timed operations (CTD, eDNA, benthic trawl,
// acoustic transect), milestones within them, quick tags and free notes. Adapted
// from survey_logger, without focal follows.
//
// Every entry is timed at the tap. Its position is the GPS fix at that moment if
// one is current; otherwise it is left blank and filled at export by time from
// this device's track or an imported track (pos_source says which).

const LOG = (() => {
  const $ = (s) => document.querySelector(s);

  // Operation types. fields: [key, label, input type]. milestones: one-tap timed events.
  const OP_TYPES = {
    CTD: { name: 'CTD cast', prefix: 'CTD', station: 'Station',
      fields: [['cast_depth_m', 'Cast depth (m)', 'number'], ['bottom_depth_m', 'Bottom depth (m)', 'number']],
      milestones: ['At bottom'] },
    EDNA: { name: 'eDNA', prefix: 'eDNA', station: 'Station',
      fields: [['sample_ids', 'Sample IDs', 'text'], ['niskin_depths_m', 'Niskin depths (m)', 'text'], ['volume_l', 'Volume filtered (L)', 'number'], ['bottom_depth_m', 'Bottom depth (m)', 'number']],
      milestones: ['Bottle fired'] },
    TRAWL: { name: 'Benthic trawl', prefix: 'Trawl', station: 'Station',
      fields: [['scope_m', 'Scope (m)', 'number'], ['speed_kt', 'Speed (kt)', 'number'], ['rpm', 'RPM', 'number'], ['bottom_depth_m', 'Bottom depth (m)', 'number']],
      milestones: ['On bottom', 'Haul back', 'Off bottom'] },
    TRANSECT: { name: 'Acoustic transect', prefix: 'Transect', station: 'Transect', list: 'dl-transects',
      fields: [['ek80_file', 'EK80 file', 'text']],
      milestones: [] },
  };
  const FIELD_KEYS = [...new Set(Object.values(OP_TYPES).flatMap((t) => t.fields.map((f) => f[0])))];
  const DEFAULT_TAGS = ['Beluga', 'Other mammal', 'Birds', 'Ice', 'Weather', 'EK80', 'Gear issue', 'Skiff'];
  const MAX_ACC_M = 500;      // rougher positions are not stamped on entries

  const st = { cfg: null, ops: [], events: [], tags: [], refs: [], editing: null, ready: false };
  const deviceLabel = () => st.cfg.device_label || st.cfg.device_id;
  const newId = () => `${st.cfg.device_id}_${DB.uuid()}`;

  // Clocks and positions: only the part of the tracks around the dates wanted is read
  const ALL = { from: 0, to: Infinity }, AROUND_MS = 86400000;

  function posNow() {
    const f = APP.fixNow();
    if (!f || !GPS.records(f) || (f.acc && f.acc > MAX_ACC_M)) return { lat: null, lon: null, pos_source: '', gps_feed: '', acc: null, gps_time: null, sog: null, cog: null };
    return { lat: f.lat, lon: f.lon, pos_source: f.source === 'serial' ? 'gps-serial' : 'gps-device', gps_feed: f.feed, acc: f.acc, gps_time: f.gps_time, sog: f.sog, cog: f.cog };
  }

  // ---------- loading ----------
  async function reload() {
    st.ops = await DB.getLive('ops');
    st.events = await DB.getLive('events');
    st.refs = (await DB.getAll('ref_points')).sort((a, b) => a.ts - b.ts);
    renderOps(); renderTable(); drawMap(); showRefInfo(); renderDevices(); renderDays();
  }

  async function loadTags() {
    st.tags = (await DB.getAll('tags')).sort((a, b) => a.order - b.order);
    if (!st.tags.length) {
      st.tags = DEFAULT_TAGS.map((label, i) => ({ id: `tag_${i}_${DB.uuid().slice(0, 6)}`, label, order: i }));
      await DB.putMany('tags', st.tags);
    }
    renderTags();
  }

  // ---------- start buttons and running operations ----------
  function renderStart() {
    $('#l-start').replaceChildren(...Object.entries(OP_TYPES).map(([k, t]) => {
      const b = document.createElement('button'); b.className = `op-${k}`; b.textContent = t.name;
      b.onclick = () => startOp(k);
      return b;
    }));
  }

  function nextLabel(type) {
    const pre = OP_TYPES[type].prefix;
    let max = 0;
    for (const o of st.ops) {
      if (o.type !== type || o.device_id !== st.cfg.device_id) continue;
      const n = parseInt(String(o.label).slice(pre.length), 10);
      if (n > max) max = n;
    }
    return `${pre} ${max + 1}`;
  }

  // A station name to start with: the line being run, the place being steered to,
  // or the nearest planned station / waypoint within 1 km
  function guessStation(type, p) {
    const t = APP.state.target;
    if (type === 'TRANSECT') return t && t.kind === 'line' ? t.name : '';
    if (t && t.kind === 'point' && p.lat !== null && NAV.distanceM(p.lat, p.lon, t.lat, t.lon) < 1000) return t.name;
    const n = p.lat !== null ? APP.nearestStation(p.lat, p.lon) : null;
    return n ? n.name : '';
  }

  async function startOp(type) {
    APP.showNow();
    const ts = Date.now(), p = posNow();
    const op = { id: newId(), device_id: st.cfg.device_id, logger: deviceLabel(), type, label: nextLabel(type),
      station: guessStation(type, p), start_ts: ts, end_ts: null, lat: p.lat, lon: p.lon, pos_source: p.pos_source,
      gps_feed: p.gps_feed, acc: p.acc, gps_time: p.gps_time, sog: p.sog, cog: p.cog, end_lat: null, end_lon: null, end_pos_source: '', fields: {}, notes: '' };
    st.ops.push(op);              // before the write, so a double tap gets the next number
    try { await DB.put('ops', op); } catch (err) { st.ops = st.ops.filter((o) => o !== op); APP.say(`NOT logged: ${err.message}`, true, 8000); return; }
    renderOps(); renderTable(); drawMap();
    APP.say(`${op.label} started ${NAV.fmtAKTime(ts)}${p.lat === null ? ' (no GPS position)' : ''}.`);
  }

  async function endOp(op) {
    const p = posNow();
    op.end_ts = Date.now(); op.end_lat = p.lat; op.end_lon = p.lon; op.end_pos_source = p.pos_source; op.end_device_id = st.cfg.device_id;
    op.end_gps_feed = p.gps_feed;
    try { await DB.put('ops', op); } catch (err) { APP.say(`NOT saved: ${err.message}`, true, 8000); op.end_ts = null; return; }
    renderOps(); renderTable(); drawMap();
    APP.say(`${op.label} ended ${NAV.fmtAKTime(op.end_ts)} (${NAV.fmtDuration(op.end_ts - op.start_ts)}).`);
  }

  const saveOpSoon = (() => {
    const timers = new Map();          // op -> timer
    const save = (op) => { clearTimeout(timers.get(op)); timers.delete(op); return DB.put('ops', op).then(renderTable).catch((e) => APP.say(`NOT saved: ${e.message}`, true)); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') for (const op of [...timers.keys()]) save(op); });
    return (op) => { clearTimeout(timers.get(op)); timers.set(op, setTimeout(() => save(op), 400)); };
  })();

  const fromOther = (op) => (op.device_id === st.cfg.device_id ? '' : `${NAV.esc(op.logger)}: `);        // merged from another device
  function renderOps() {
    const running = st.ops.filter((o) => !o.end_ts).sort((a, b) => a.start_ts - b.start_ts);
    $('#l-ops').replaceChildren(...running.map((op) => {
      const t = OP_TYPES[op.type];
      const card = document.createElement('div'); card.className = 'opcard';
      card.innerHTML = `<div class="oc-head"><b>${NAV.esc(op.label)}</b><span class="muted">${fromOther(op)}${NAV.esc(t.name)}, started ${NAV.fmtAKTime(op.start_ts)}</span><span class="oc-timer" data-start="${op.start_ts}"></span></div>`;
      const fields = document.createElement('div'); fields.className = 'fields';
      const input = (label, value, type, onInput, list) => {
        const l = document.createElement('label'); l.textContent = label;
        const i = document.createElement('input'); i.type = type === 'number' ? 'text' : 'text';
        if (type === 'number') i.inputMode = 'decimal';
        if (list) i.setAttribute('list', list);
        i.value = value ?? ''; i.autocomplete = 'off';
        i.oninput = () => onInput(i.value);
        l.append(i); fields.append(l);
      };
      input(t.station, op.station, 'text', (v) => { op.station = v.trim(); saveOpSoon(op); }, t.list || 'dl-stations');
      for (const [k, label, type] of t.fields) input(label, op.fields[k], type, (v) => { op.fields[k] = v.trim(); saveOpSoon(op); });
      card.append(fields);
      const row = document.createElement('div'); row.className = 'lp-row';
      for (const m of t.milestones) {
        const b = document.createElement('button'); b.textContent = m;
        b.onclick = async () => { b.classList.remove('flash'); void b.offsetWidth; b.classList.add('flash'); await addEvent('MILESTONE', m, op); };
        row.append(b);
      }
      const note = document.createElement('button'); note.textContent = '+ Note';
      note.onclick = async () => { const e = await addEvent('NOTE', 'Note', op); if (e) openEntry({ kind: 'event', rec: e }); };
      const end = document.createElement('button'); end.className = 'primary'; end.textContent = `End ${t.prefix}`;
      end.onclick = () => endOp(op);
      row.append(note, end);
      card.append(row);
      return card;
    }));
    tick();
  }

  // ---------- notes and tags ----------
  async function addEvent(kind, label, op = null) {
    APP.showNow();
    const p = posNow();
    const e = { id: newId(), device_id: st.cfg.device_id, logger: deviceLabel(), ts: Date.now(), kind, label,
      op_id: op ? op.id : null, op_label: op ? op.label : '', station: op ? op.station : '', notes: '',
      lat: p.lat, lon: p.lon, pos_source: p.pos_source, gps_feed: p.gps_feed, acc: p.acc, gps_time: p.gps_time, sog: p.sog, cog: p.cog };
    if (!op && p.lat !== null) { const n = APP.nearestStation(p.lat, p.lon, 500); if (n) e.station = n.name; }
    try { await DB.put('events', e); } catch (err) { APP.say(`NOT logged: ${err.message}`, true, 8000); return null; }
    st.events.push(e);
    renderTable(); drawMap();
    if (kind !== 'NOTE') APP.say(`${op ? op.label + ': ' : ''}${label} logged ${NAV.fmtAKTime(e.ts)}.`);
    return e;
  }

  // Also the Note button on the map
  async function addNote() {
    if (!st.ready) { APP.say('Still opening. Try again in a moment.', true); return; }
    const e = await addEvent('NOTE', 'Note');
    if (e) openEntry({ kind: 'event', rec: e });
  }

  function renderTags() {
    const note = document.createElement('button'); note.textContent = '+ Note'; note.className = 'primary';
    note.onclick = addNote;
    $('#l-tags').replaceChildren(note, ...st.tags.map((t) => {
      const b = document.createElement('button'); b.textContent = t.label;
      b.onclick = async () => { const e = await addEvent('TAG', t.label); if (e) openEntry({ kind: 'event', rec: e }); };
      return b;
    }));
  }

  function renderTagEditor() {
    $('#mt-list').replaceChildren(...st.tags.map((t) => {
      const row = document.createElement('div'); row.className = 'item';
      const s = document.createElement('span'); s.textContent = t.label;
      const del = document.createElement('button'); del.textContent = 'Remove'; del.className = 'danger';
      del.onclick = async () => { await DB.del('tags', t.id); st.tags = st.tags.filter((x) => x !== t); renderTagEditor(); renderTags(); };
      row.append(s, del);
      return row;
    }));
  }

  // ---------- the log table ----------
  function rows() {
    const out = [];
    for (const o of st.ops) {
      out.push({ ts: o.start_ts, what: `${o.label} start`, op: true, station: o.station, lat: o.lat, lon: o.lon, notes: o.notes, ref: { kind: 'op', rec: o, end: false } });
      if (o.end_ts) out.push({ ts: o.end_ts, what: `${o.label} end (${NAV.fmtDuration(o.end_ts - o.start_ts)})`, op: true, station: o.station, lat: o.end_lat, lon: o.end_lon, notes: '', ref: { kind: 'op', rec: o, end: true } });
    }
    for (const e of st.events) {
      out.push({ ts: e.ts, what: e.op_label ? `${e.op_label}: ${e.label}` : e.label, station: e.station, lat: e.lat, lon: e.lon, notes: e.notes, ref: { kind: 'event', rec: e } });
    }
    return out.filter((r) => APP.inView(r.ts)).sort((a, b) => b.ts - a.ts);
  }

  function renderTable() {
    const tb = $('#l-table tbody');
    const all = rows();
    let date = '';
    tb.replaceChildren(...all.slice(0, 300).flatMap((r) => {
      const heads = [];
      if (NAV.akDate(r.ts) !== date) {
        date = NAV.akDate(r.ts);
        const h = document.createElement('tr'); h.className = 't-date'; h.innerHTML = `<td colspan="5">${date}</td>`; heads.push(h);
      }
      const tr = document.createElement('tr');
      const td = (text, cls) => { const c = document.createElement('td'); c.textContent = text; if (cls) c.className = cls; tr.append(c); };
      td(NAV.fmtAKTime(r.ts));
      td(r.what, r.op ? 't-op' : '');
      td(r.station || '');
      td(r.lat !== null && r.lat !== undefined ? `${r.lat.toFixed(4)}, ${r.lon.toFixed(4)}` : 'none', r.lat === null || r.lat === undefined ? 'nopos' : '');
      td(r.notes || '');
      tr.onclick = () => openEntry(r.ref);
      return [...heads, tr];
    }));
    if (all.length > 300) {
      const tr = document.createElement('tr'); tr.innerHTML = `<td colspan="5" class="muted">${all.length - 300} older entries are in the CSV export.</td>`; tb.append(tr);
    }
  }

  // ---------- edit an entry ----------
  function openEntry(ref) {
    st.editing = ref;
    const r = ref.rec, isOp = ref.kind === 'op';
    const ts = isOp ? (ref.end ? r.end_ts : r.start_ts) : r.ts;
    const lat = isOp && ref.end ? r.end_lat : r.lat, lon = isOp && ref.end ? r.end_lon : r.lon;
    $('#me-title').textContent = isOp ? `${r.label} ${ref.end ? 'end' : 'start'}` : (r.op_label ? `${r.op_label}: ${r.label}` : r.label);
    $('#me-time').textContent = `${NAV.fmtAK(ts)} Alaska (${NAV.fmtUTC(ts)} UTC)`;
    $('#me-station').value = r.station || '';
    $('#me-station').setAttribute('list', isOp && r.type === 'TRANSECT' ? 'dl-transects' : 'dl-stations');
    $('#me-notes').value = r.notes || '';
    st.before = { station: r.station, notes: r.notes };
    $('#me-lat').value = lat !== null && lat !== undefined ? NAV.fmtLat(lat) : '';
    $('#me-lon').value = lon !== null && lon !== undefined ? NAV.fmtLon(lon) : '';
    $('#me-lat').dataset.orig = $('#me-lat').value; $('#me-lon').dataset.orig = $('#me-lon').value;
    showParsed();
    $('#me-delete').textContent = isOp ? `Delete ${r.label}` : 'Delete';
    $('#m-entry').classList.remove('hidden');
    if (!isOp && r.kind !== 'MILESTONE') setTimeout(() => $('#me-notes').focus(), 50);
  }
  function showParsed() {
    const a = $('#me-lat').value.trim(), o = $('#me-lon').value.trim();
    if (!a && !o) { $('#me-pos').textContent = 'No position. One will be added at export if a track covers this time.'; return; }
    const lat = NAV.parseCoord(a, false), lon = NAV.parseCoord(o, true);
    $('#me-pos').textContent = lat === null || lon === null ? 'Position not understood. Examples: 60 07.25 and 152 36.20 W, or 60.1208 and -152.6033.' : `Reads as ${NAV.fmtLatLon(lat, lon)}`;
  }

  // What is typed is saved as it is typed, so a crash before Save loses nothing. Cancel puts it back.
  let draftTimer = null;
  function draft() {
    clearTimeout(draftTimer);
    const ref = st.editing;
    draftTimer = setTimeout(() => {
      ref.rec.station = $('#me-station').value.trim(); ref.rec.notes = $('#me-notes').value.trim();
      DB.put(ref.kind === 'op' ? 'ops' : 'events', ref.rec).catch((err) => APP.say(`NOT saved: ${err.message}`, true, 8000));
    }, 400);
  }
  async function cancelEntry() {
    clearTimeout(draftTimer);
    $('#m-entry').classList.add('hidden');
    const { rec, kind } = st.editing;
    if (rec.station === st.before.station && rec.notes === st.before.notes) return;
    Object.assign(rec, st.before);
    try { await DB.put(kind === 'op' ? 'ops' : 'events', rec); } catch (err) { APP.say(`NOT saved: ${err.message}`, true, 8000); }
    renderOps(); renderTable();
  }

  async function saveEntry() {
    clearTimeout(draftTimer);
    const ref = st.editing, r = ref.rec, isOp = ref.kind === 'op';
    r.station = $('#me-station').value.trim();
    r.notes = $('#me-notes').value.trim();
    const a = $('#me-lat'), o = $('#me-lon');
    if (a.value !== a.dataset.orig || o.value !== o.dataset.orig) {
      const lat = a.value.trim() ? NAV.parseCoord(a.value, false) : null, lon = o.value.trim() ? NAV.parseCoord(o.value, true) : null;
      if ((a.value.trim() || o.value.trim()) && (lat === null || lon === null)) { showParsed(); return; }
      const src = lat === null ? '' : 'manual';
      if (isOp && ref.end) { r.end_lat = lat; r.end_lon = lon; r.end_pos_source = src; r.end_gps_feed = ''; } else { r.lat = lat; r.lon = lon; r.pos_source = src; r.gps_feed = ''; }
    }
    try { await DB.put(isOp ? 'ops' : 'events', r); } catch (err) { APP.say(`NOT saved: ${err.message}`, true, 8000); return; }
    $('#m-entry').classList.add('hidden');
    renderOps(); renderTable(); drawMap();
  }

  async function deleteEntry() {
    const b = $('#me-delete');
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Tap again to delete'; setTimeout(() => { delete b.dataset.armed; }, 4000); return; }
    delete b.dataset.armed;
    clearTimeout(draftTimer);
    const ref = st.editing, isOp = ref.kind === 'op';
    try { await DB.markDeleted(isOp ? 'ops' : 'events', ref.rec); } catch (err) { APP.say(`NOT deleted: ${err.message}`, true, 8000); return; }
    if (isOp) st.ops = st.ops.filter((x) => x !== ref.rec); else st.events = st.events.filter((x) => x !== ref.rec);
    $('#m-entry').classList.add('hidden');
    renderOps(); renderTable(); drawMap();
  }

  // ---------- map ----------
  const COLORS = { CTD: '#1f77b4', EDNA: '#2ca02c', TRAWL: '#8c564b', TRANSECT: '#d62790', NOTE: '#666', TAG: '#ff7f0e' };
  function drawMap() {
    const layer = APP.state.eventLayer;
    layer.clearLayers();
    const dot = (lat, lon, col, text) => L.circleMarker([lat, lon], { radius: 6, color: '#fff', weight: 1.5, fillColor: col, fillOpacity: 1 })
      .bindTooltip(NAV.esc(text)).addTo(layer);
    for (const o of st.ops) {
      if (o.end_ts && !APP.inView(o.start_ts)) continue;
      if (o.lat !== null) dot(o.lat, o.lon, COLORS[o.type], `${o.label} start ${NAV.fmtAKTime(o.start_ts)} ${o.station || ''}`);
      if (o.end_ts && o.end_lat !== null) dot(o.end_lat, o.end_lon, COLORS[o.type], `${o.label} end ${NAV.fmtAKTime(o.end_ts)}`);
    }
    for (const e of st.events) {
      if (e.lat === null || !APP.inView(e.ts)) continue;
      const op = e.op_id ? st.ops.find((o) => o.id === e.op_id) : null;
      dot(e.lat, e.lon, op ? COLORS[op.type] : COLORS[e.kind] || '#666', `${e.op_label ? e.op_label + ': ' : ''}${e.label} ${NAV.fmtAKTime(e.ts)} ${e.notes || ''}`);
    }
  }

  // ---------- positions from a track ----------
  // Every device's GPS is kept apart, and put on true time by its device's clock
  // checks. An entry with no position gets one from its own device's track, else from another
  // device's (all are on the same boat), else from an imported GPX. Among other devices
  // the one with most points comes first: a fixed order, so that a run of entries
  // does not hop between GPSs that disagree.
  async function positionSources({ from, to } = ALL) {
    const tracks = new Map((await DB.getLive('tracks')).filter((t) => !t.imported).map((t) => [t.id, t]));
    const pts = (await DB.pointsBetween(Math.max(0, from - AROUND_MS), to + AROUND_MS)).filter((p) => tracks.has(p.track_id));
    const devs = await BACKUP.devices();
    const clocks = BACKUP.clockTable(devs, [...pts, ...st.events, ...st.ops.map((o) => ({ device_id: o.device_id, ts: o.start_ts, gps_time: o.gps_time }))]);
    const byFeed = new Map();
    for (const p of pts) {
      const feed = p.feed || (p.source === 'serial' ? 'GPS puck' : GPS.DEVICE), k = `${p.device_id}|${feed}`;
      if (!byFeed.has(k)) byFeed.set(k, { device: p.device_id, name: BACKUP.nameOf(devs.get(p.device_id), p.device_id), feed, pts: [] });
      byFeed.get(k).pts.push({ ts: clocks.trueTime(p.device_id, p.ts), lat: p.lat, lon: p.lon });
    }
    const feeds = [...byFeed.values()].sort((a, b) => b.pts.length - a.pts.length);
    for (const f of feeds) f.pts.sort((a, b) => a.ts - b.ts);
    // [lat, lon, pos_source, gps_feed]; ts is true time
    function fill(device, ts, lat, lon, src, feed) {
      if (lat !== null && lat !== undefined) return [lat, lon, src, feed || ''];
      for (const f of [...feeds.filter((x) => x.device === device), ...feeds.filter((x) => x.device !== device)]) {
        const p = NAV.interpAt(f.pts, ts);
        if (p) return [p.lat, p.lon, f.device === device ? 'track-interp' : `track-interp from ${f.name}`, f.feed];
      }
      const r = NAV.interpAt(st.refs, ts);
      return r ? [r.lat, r.lon, 'imported-track-interp', ''] : [null, null, '', ''];
    }
    return { pts, devs, clocks, feeds, fill };
  }

  async function importRef(file) {
    if (!file) return;
    try {
      const doc = new DOMParser().parseFromString(await file.text(), 'application/xml');
      const { lines } = NAV.fromGPX(doc);
      const pts = lines.flatMap((l) => l.segments.flat()).filter((p) => p.ts);
      if (!pts.length) { APP.say('That file has no timed track points.', true, 6000); return; }
      const recs = pts.map((p) => ({ id: `ref_${p.ts}_${p.lat.toFixed(5)}`, ts: p.ts, lat: p.lat, lon: p.lon, file: file.name }));
      await DB.putMany('ref_points', recs);
      st.refs = (await DB.getAll('ref_points')).sort((a, b) => a.ts - b.ts);
      showRefInfo();
      APP.say(`Added ${recs.length} timed positions from ${file.name}.`, false, 6000);
    } catch (err) { APP.say(`Import failed: ${err.message}`, true, 8000); }
  }
  function showRefInfo() {
    const r = st.refs;
    $('#l-ref-info').textContent = r.length ? `${r.length} imported positions, ${NAV.fmtAK(r[0].ts).slice(0, 16)} to ${NAV.fmtAK(r[r.length - 1].ts).slice(0, 16)} (Alaska), from ${[...new Set(r.map((p) => p.file))].join(', ')}.` : 'No track imported.';
  }

  // ---------- export ----------
  const endDevice = (o) => o.end_device_id || o.device_id;
  const f6 = (v) => (v === null || v === undefined ? '' : v.toFixed(6));
  const metres = (v) => (v === null || v === undefined ? '' : v.toFixed(1));

  const ends = (out) => (out.length ? { first: NAV.akDate(out[0][0]), last: NAV.akDate(out[out.length - 1][0]) } : {});

  async function buildCSV(range = ALL) {
    const { pts, devs, clocks, fill } = await positionSources(range);
    const wanted = (t) => t >= range.from && t < range.to;
    const loggerOf = (e) => (devs.get(e.device_id) || {}).label || e.logger;      // its name now, if it was named after the entry
    const transects = st.ops.filter((o) => o.type === 'TRANSECT')
      .map((o) => ({ o, from: clocks.trueTime(o.device_id, o.start_ts), to: o.end_ts ? clocks.trueTime(endDevice(o), o.end_ts) : Infinity }));
    const inTransect = (ts) => {
      const t = transects.find((x) => ts >= x.from && ts <= x.to);
      return t ? `${t.o.label}${t.o.station ? ' (' + t.o.station + ')' : ''}` : '';
    };
    const who = (device, ts) => {
      const e = clocks.errorAt(device, ts);
      return { device_id: device, clock_error_s: e === null ? '' : (e / 1000).toFixed(1), ts_utc_corrected: NAV.fmtUTC(clocks.trueTime(device, ts)) };
    };
    const depth = (lat, lon) => { if (lat === null) return ''; const d = APP.depthAt(lat, lon); return d ? `${d.DRVAL1 ?? ''} to ${d.DRVAL2 ?? ''}` : ''; };
    const kn = (v) => (v === null || v === undefined ? '' : (v * NAV.KN_PER_MS).toFixed(1));
    const cog = (v) => (v === null || v === undefined ? '' : Math.round(v));
    const head = ['date_alaska', 'record_type', 'logger', 'entry', 'op_label', 'station', 'transect', 'ts_utc', 'ts_alaska', 'end_ts_utc', 'end_ts_alaska',
      'duration_min', 'lat', 'lon', 'end_lat', 'end_lon', 'pos_source', 'end_pos_source', 'charted_depth_m_mllw', ...FIELD_KEYS, 'notes',
      'gps_time_utc', 'sog_kn', 'cog_t', 'gps_feed', 'end_gps_feed', 'accuracy_m', 'device_id', 'op_id', 'clock_error_s', 'ts_utc_corrected', 'id'];
    const out = [];
    const blank = () => Object.fromEntries(head.map((h) => [h, '']));
    for (const o of st.ops) {
      const r = blank();
      const t = clocks.trueTime(o.device_id, o.start_ts);
      if (!wanted(t)) continue;
      const [lat, lon, src, feed] = fill(o.device_id, t, o.lat, o.lon, o.pos_source, o.gps_feed);
      const [elat, elon, esrc, efeed] = o.end_ts ? fill(endDevice(o), clocks.trueTime(endDevice(o), o.end_ts), o.end_lat, o.end_lon, o.end_pos_source, o.end_gps_feed) : [null, null, '', ''];
      Object.assign(r, { record_type: 'OP', logger: loggerOf(o), entry: OP_TYPES[o.type] ? OP_TYPES[o.type].name : o.type, op_label: o.label, station: o.station,
        transect: o.type === 'TRANSECT' ? '' : inTransect(t), ts_utc: NAV.fmtUTC(o.start_ts), ts_alaska: NAV.fmtAK(o.start_ts),
        end_ts_utc: NAV.fmtUTC(o.end_ts), end_ts_alaska: NAV.fmtAK(o.end_ts), duration_min: o.end_ts ? ((clocks.trueTime(endDevice(o), o.end_ts) - t) / 60000).toFixed(1) : '',
        lat: f6(lat), lon: f6(lon), end_lat: f6(elat), end_lon: f6(elon), pos_source: src, end_pos_source: esrc, charted_depth_m_mllw: depth(lat, lon),
        notes: o.notes, gps_time_utc: o.gps_time ? NAV.fmtUTC(o.gps_time) : '', sog_kn: kn(o.sog), cog_t: cog(o.cog), gps_feed: feed, end_gps_feed: efeed, ...who(o.device_id, o.start_ts), op_id: o.id, id: o.id });
      for (const k of FIELD_KEYS) r[k] = o.fields[k] ?? '';
      out.push([t, r]);
    }
    for (const e of st.events) {
      const r = blank();
      const t = clocks.trueTime(e.device_id, e.ts);
      if (!wanted(t)) continue;
      const [lat, lon, src, feed] = fill(e.device_id, t, e.lat, e.lon, e.pos_source, e.gps_feed);
      Object.assign(r, { record_type: e.kind, logger: loggerOf(e), entry: e.label, op_label: e.op_label, station: e.station, transect: inTransect(t),
        ts_utc: NAV.fmtUTC(e.ts), ts_alaska: NAV.fmtAK(e.ts), lat: f6(lat), lon: f6(lon), pos_source: src, charted_depth_m_mllw: depth(lat, lon),
        notes: e.notes, gps_time_utc: e.gps_time ? NAV.fmtUTC(e.gps_time) : '', sog_kn: kn(e.sog), cog_t: cog(e.cog), gps_feed: feed, ...who(e.device_id, e.ts), op_id: e.op_id || '', id: e.id });
      out.push([t, r]);
    }
    // Waypoints saved on the map. Their ids start with the device that made them.
    for (const w of await DB.getLive('waypoints')) {
      const r = blank(), device = w.id.split('_')[0], t = clocks.trueTime(device, w.created);
      if (!wanted(t)) continue;
      Object.assign(r, { record_type: 'WAYPOINT', logger: BACKUP.nameOf(devs.get(device), device), entry: w.name, transect: inTransect(t),
        ts_utc: NAV.fmtUTC(w.created), ts_alaska: NAV.fmtAK(w.created), lat: f6(w.lat), lon: f6(w.lon), pos_source: 'waypoint', charted_depth_m_mllw: depth(w.lat, w.lon),
        notes: w.notes, ...who(device, w.created), id: w.id });
      out.push([t, r]);
    }
    for (const p of pts) {
      const t = clocks.trueTime(p.device_id, p.ts);
      if (!wanted(t)) continue;
      const r = blank();
      Object.assign(r, { record_type: 'TRACK', logger: BACKUP.nameOf(devs.get(p.device_id), p.device_id), transect: inTransect(t), ts_utc: NAV.fmtUTC(p.ts), ts_alaska: NAV.fmtAK(p.ts),
        lat: f6(p.lat), lon: f6(p.lon), pos_source: p.source === 'serial' ? 'gps-serial' : 'gps-device', gps_time_utc: p.gps_time ? NAV.fmtUTC(p.gps_time) : '',
        sog_kn: kn(p.sog), cog_t: cog(p.cog), gps_feed: p.feed || '', accuracy_m: metres(p.acc), ...who(p.device_id, p.ts), id: p.id });
      out.push([t, r]);
    }
    out.sort((a, b) => a[0] - b[0]);
    for (const [t, r] of out) r.date_alaska = NAV.akDate(t);
    return { csv: NAV.toCSV([head, ...out.map(([, r]) => head.map((h) => r[h]))]), n: out.length, ...ends(out) };
  }

  // Every entry against every device's GPS: one row for each that had a position then. From the
  // entry itself for the device it was made on ('at-tap'), from the tracks for the others.
  async function buildFeedCSV(range = ALL) {
    const { devs, clocks, feeds, fill } = await positionSources(range);
    const files = new Map();
    for (const p of st.refs) { if (!files.has(p.file)) files.set(p.file, []); files.get(p.file).push(p); }
    const all = [...feeds, ...[...files].map(([file, pts]) => ({ device: null, name: 'imported GPX', feed: file, pts }))];
    const head = ['date_alaska', 'record_type', 'logger', 'entry', 'op_label', 'moment', 'ts_utc_corrected', 'gps_device', 'gps_feed', 'lat', 'lon', 'accuracy_m', 'how', 'm_from_entry_position', 'entry_id'];
    const out = [];
    const add = (base, device, rawTs, lat0, lon0, src0, feed0, acc0) => {
      const t = clocks.trueTime(device, rawTs);
      if (t < range.from || t >= range.to) return;
      const [lat, lon] = fill(device, t, lat0, lon0);
      const push = (name, feed, p, acc, how) => out.push([t, [NAV.akDate(t), ...base, NAV.fmtUTC(t), name, feed, f6(p.lat), f6(p.lon), metres(acc), how,
        lat === null ? '' : NAV.distanceM(lat, lon, p.lat, p.lon).toFixed(1)]]);
      const own = /^gps-/.test(src0 || '');
      if (own) push(BACKUP.nameOf(devs.get(device), device), feed0 || '', { lat: lat0, lon: lon0 }, acc0, 'at-tap');
      for (const f of all) {
        if (own && f.device === device) continue;
        const p = NAV.interpAt(f.pts, t);
        if (p) push(f.name, f.feed, p, null, 'track-interp');
      }
    };
    const rowsFrom = (id, fn) => { const n = out.length; fn(); for (const r of out.slice(n)) r[1].push(id); };
    for (const o of st.ops) {
      rowsFrom(o.id, () => {
        const base = (m) => ['OP', o.logger, OP_TYPES[o.type] ? OP_TYPES[o.type].name : o.type, o.label, m];
        add(base('start'), o.device_id, o.start_ts, o.lat, o.lon, o.pos_source, o.gps_feed, o.acc);
        if (o.end_ts) add(base('end'), endDevice(o), o.end_ts, o.end_lat, o.end_lon, o.end_pos_source, o.end_gps_feed);
      });
    }
    for (const e of st.events) rowsFrom(e.id, () => add([e.kind, e.logger, e.label, e.op_label, 'entry'], e.device_id, e.ts, e.lat, e.lon, e.pos_source, e.gps_feed, e.acc));
    out.sort((a, b) => a[0] - b[0]);
    return { csv: NAV.toCSV([head, ...out.map(([, r]) => r)]), n: out.length, ...ends(out) };
  }
  // The dates chosen under Show; or one date, from its row
  async function exportFeedCSV() {
    const { csv, n, first, last } = await buildFeedCSV(APP.range());
    if (!n) { APP.say('No positions in the dates shown.', true); return; }
    const name = APP.exportName('positions_by_gps', first, last, 'csv');
    APP.download(name, csv, 'text/csv');
    APP.say(`Exported ${n} positions to ${name}.`, false, 6000);
  }

  async function exportCSV(date = null) {
    const at = Date.now();
    const { csv, n, first, last } = await buildCSV(date ? { from: NAV.akDayStart(date), to: NAV.akDayStart(NAV.addDays(date, 1)) } : APP.range());
    if (!n) { APP.say('Nothing logged in the dates shown.', true); return null; }
    const name = APP.exportName('log', first, last, 'csv');
    APP.download(name, csv, 'text/csv');
    if (!date && APP.coversNew(APP.state.oldestLog)) APP.saveSetting('csv_exported', String(at));
    APP.showExportState();
    APP.say(`Exported ${n} rows to ${name}.`, false, 6000);
    return name;
  }

  async function mergeFiles(files) {
    if (!files.length) return;
    try {
      const n = await BACKUP.merge([...files]);
      APP.say(`Merged ${n.from.join(', ')}: ${n.added} new records, ${n.updated} newer edits. Reloading.`);
      setTimeout(() => location.reload(), 2000);
    } catch (err) { APP.say(`Merge failed: ${err.message}. Nothing already here was lost; it is safe to try again.`, true, 10000); }
  }

  async function mergeFolder() {
    try {
      const n = await BACKUP.mergeFolder();
      if (!n) return;
      const bad = n.skipped.length ? ` NOT read (damaged, or still arriving; try again later): ${n.skipped.join(', ')}.` : '';
      if (!n.from.length) { APP.say(bad || 'Nothing new from the other devices in the shared folder.', !!bad, 8000); return; }
      APP.say(`Merged ${n.from.length} file${n.from.length === 1 ? '' : 's'}: ${n.added} new records, ${n.updated} newer edits.${bad} Reloading.`, !!bad, 6000);
      setTimeout(() => location.reload(), bad ? 6000 : 2000);
    } catch (err) { APP.say(`The shared folder could not be read: ${err.message}`, true, 10000); }
  }

  // ---------- devices and backup state ----------
  async function renderDevices() {
    const devs = await BACKUP.devices(), rows = new Map(), timed = [...st.events];
    const row = (id) => { if (!rows.has(id)) rows.set(id, { entries: 0, points: 0, last: 0 }); return rows.get(id); };
    row(st.cfg.device_id);
    for (const e of [...st.ops, ...st.events]) { const r = row(e.device_id); r.entries++; r.last = Math.max(r.last, e.ts || e.start_ts); }
    for (const id of await DB.pointDevices()) {
      const r = row(id), last = await DB.lastPointAt(id);
      r.points = await DB.countPoints(id); r.last = Math.max(r.last, last);
      timed.push(...await DB.pointsBetween(last - 3600000, Infinity, [id]));
    }
    const clocks = BACKUP.clockTable(devs, timed);
    $('#l-devices tbody').replaceChildren(...[...rows].map(([id, r]) => {
      const own = id === st.cfg.device_id, e = clocks.errorAt(id, own ? Date.now() : r.last);
      const off = e !== null && Math.abs(e) > BACKUP.CLOCK_OK_MS;
      const tr = document.createElement('tr');
      const at = clocks.checkedAt(id, own ? Date.now() : r.last), days = at === null ? 0 : Math.floor(Math.abs((own ? Date.now() : r.last) - at) / 86400000);
      const cells = [`${BACKUP.nameOf(devs.get(id), id)}${own ? ' (this one)' : ''}`, r.entries, r.points, r.last ? NAV.fmtAK(r.last).slice(5, 16) : '-',
        e === null ? 'not checked' : off ? `${Math.round(Math.abs(e) / 1000)} s ${e > 0 ? 'fast' : 'slow'}` : days ? `OK ${days} d before` : 'OK'];
      cells.forEach((c, i) => { const td = document.createElement('td'); td.textContent = c; if (i === 4 && (e === null || off)) td.className = 'nopos'; tr.append(td); });
      return tr;
    }));
  }
  // One row per date with anything in it, newest first
  let daysTimer = null;
  const renderDaysSoon = () => { if (!daysTimer) daysTimer = setTimeout(() => { daysTimer = null; renderDays(); }, 1500); };
  async function renderDays() {
    const tablet = BACKUP.canSend() && !GPS.LAPTOP, folder = BACKUP.state().dir !== null;
    const list = (await BACKUP.days()).filter((d) => d.entries || d.points).reverse();
    const done = BACKUP.marks(folder ? 'folder' : 'sent');
    APP.setDates(list.map((d) => d.date));
    $('#l-days tbody').replaceChildren(...list.map((d) => {
      const tr = document.createElement('tr');
      const td = (c, cls) => { const x = document.createElement('td'); x.append(c); if (cls) x.className = cls; tr.append(x); };
      const button = (t, fn) => { const b = document.createElement('button'); b.textContent = t; b.onclick = fn; return b; };
      td(d.date); td(String(d.entries)); td(String(d.points));
      if (folder || tablet) { const ok = done[d.date] === d.mark; td(ok ? (folder ? 'saved' : 'sent') : done[d.date] ? 'changed' : 'not yet', ok ? '' : 'nopos'); } else td('-');
      const box = document.createElement('div'); box.className = 'day-btns';
      box.append(button('CSV', () => exportCSV(d.date)));
      if (tablet) box.append(button('Send', () => withName(() => BACKUP.send(d.date))));
      td(box);
      return tr;
    }));
  }
  function showBackup() {
    const { dir, dirState, error } = BACKUP.state(), last = Number(APP.setting('backed_up', '0'));
    const when = last ? `Last backup ${NAV.fmtAK(last).slice(5, 16)}.` : 'No backup yet.';
    const b = $('#l-folder');
    b.classList.toggle('hidden', !BACKUP.supported());
    b.classList.toggle('primary', dirState !== 'on');
    b.textContent = dirState === 'ask' ? 'Resume automatic backup' : dir ? 'Change shared folder' : 'Choose shared folder';
    $('#l-merge-folder').classList.toggle('hidden', !dir);
    const text = dirState === 'on' ? `Backing up by itself to "${dir}". ${when}`
      : dirState === 'ask' ? `Automatic backup is PAUSED until you tap Resume (Chrome asks again after a restart). ${when}`
      : dirState === 'failed' ? `Automatic backup FAILED: ${error}. Trying again. ${when}`
      : BACKUP.supported() ? `Automatic backup is off. ${when}` : when;
    $('#l-backup-info').textContent = text;
    $('#l-backup-info').classList.toggle('nopos', dirState !== 'on');
    // A laptop can keep ordinary files by itself: say so at the top until it does
    const need = GPS.LAPTOP && location.protocol !== 'file:' && dirState !== 'on';
    $('#l-nocopy').classList.toggle('hidden', !need);
    $('#l-nocopy-go').classList.toggle('hidden', !BACKUP.supported());
    $('#l-nocopy-text').textContent = !BACKUP.supported() ? 'Use Chrome or Edge on a laptop. This browser cannot save files to the shared folder by itself, so entries are saved in the browser only. To move what is already here: Back up now, then Merge backups in Chrome or Edge.'
      : dirState === 'failed' ? `Files are NOT being saved to "${dir}": ${error}. Entries are saved in the browser only.`
      : dirState === 'ask' ? `Saving files to "${dir}" is paused. Until you resume, new entries are saved in the browser only.`
      : 'Entries are saved in the browser only. Choose a folder, and a file for each date is saved there too, by itself.';
    $('#l-nocopy-go').textContent = b.textContent;
  }

  // ---------- clear ----------
  async function openClear() {
    if (st.ops.some((o) => !o.end_ts)) { APP.say('End the running operations first.', true); return; }
    $('#mc-counts').textContent = `${st.ops.length} operations, ${st.events.length} entries, ${st.refs.length} imported positions.`;
    $('#mc-input').value = ''; $('#mc-confirm').disabled = true; $('#mc-result').textContent = '';
    $('#m-clear').classList.remove('hidden');
  }
  async function doClear() {
    $('#mc-confirm').disabled = true;
    BACKUP.newSeries();            // the automatic backup file so far is kept, not replaced by an empty log
    for (const s of ['ops', 'events', 'ref_points']) await DB.clear(s);
    $('#m-clear').classList.add('hidden');
    await reload();
    APP.say('Log cleared.');
  }

  // ---------- status line, clock and timers ----------
  function tick() {
    const now = Date.now();
    $('#l-clock').textContent = NAV.fmtAKTime(now);
    $('#l-utc').textContent = `${NAV.fmtUTC(now).slice(11)} UTC`;
    for (const el of document.querySelectorAll('.oc-timer')) el.textContent = NAV.fmtDuration(now - Number(el.dataset.start));
    const f = APP.state.fix, age = f ? now - f.ts : Infinity;
    const puck = !!GPS.serial();
    $('#l-gps').textContent = puck ? 'Disconnect GPS puck' : 'Connect GPS puck';
    $('#l-gps').classList.toggle('live', puck && age < GPS.STALE_MS);
    if (!st.lastStatus || now - st.lastStatus.at > 20000 || age < GPS.STALE_MS) {
      let line;
      if (GPS.LAPTOP && !puck) line = 'No GPS on this laptop. Entries are timed, and get positions from another device when merged.';
      else if (f && age < GPS.STALE_MS && !(f.acc > MAX_ACC_M)) line = `Position: ${NAV.fmtLatLon(f.lat, f.lon)} from ${f.source === 'serial' ? 'the GPS puck' : 'this device'}${f.acc ? ` (±${Math.round(f.acc)} m)` : ''}.`;
      else if (f && age < GPS.STALE_MS) line = `This device's location is too rough to use (±${Math.round(f.acc)} m). Entries are timed only; see "Positions" below.`;
      else if (f) line = `GPS LOST ${Math.round(age / 1000)} s ago. Entries are timed only until it returns.`;
      else line = 'Position: none. Entries are still timed; see "Positions" below.';
      $('#l-gpsline').textContent = line;
    }
  }

  // ---------- setup ----------
  function updateLists() {
    $('#dl-stations').replaceChildren(...[...new Set(APP.stationNames())].map((n) => { const o = document.createElement('option'); o.value = n; return o; }));
    $('#dl-transects').replaceChildren(...APP.transectNames().map((n) => { const o = document.createElement('option'); o.value = n; return o; }));
  }

  let afterName = null;
  function withName(fn) { if (st.cfg.device_label) fn(); else { afterName = fn; askName(); } }
  function askName() {
    $('#md-name').value = st.cfg.device_label || '';
    $('#m-device').classList.remove('hidden');
    setTimeout(() => $('#md-name').focus(), 50);
  }

  function wire() {
    $('#l-gps').onclick = async () => {
      if (GPS.serial()) await GPS.disconnectSerial(); else await GPS.connectSerial(Number($('#l-baud').value));
      APP.saveSetting('puck', JSON.stringify(GPS.serial()));       // reopened by itself after a restart
      tick();
    };
    $('#l-gps').classList.toggle('hidden', !GPS.LAPTOP); $('#l-baud').classList.toggle('hidden', !GPS.LAPTOP);      // the tablet has its own GPS
    $('#l-baud').value = APP.setting('baud', '4800');
    $('#l-baud').onchange = () => APP.saveSetting('baud', $('#l-baud').value);
    $('#l-track').onclick = () => (APP.isRecording() ? APP.stopTrack() : APP.startTrack());
    APP.onTrack((on) => $('#l-track').setAttribute('aria-pressed', on));
    $('#l-track').setAttribute('aria-pressed', APP.isRecording());
    APP.onGpsStatus((msg, bad) => { $('#l-gpsline').textContent = msg; st.lastStatus = { at: Date.now(), bad }; });
    APP.onListsChanged(updateLists);
    $('#l-rename').onclick = askName;
    $('#md-save').onclick = async () => {
      const v = $('#md-name').value.trim();
      if (!v) return;
      st.cfg.device_label = v; await DB.put('meta', st.cfg); await BACKUP.updateOwn(); renderDevices();
      $('#l-device').textContent = v;
      $('#m-device').classList.add('hidden');
      if (afterName) { const fn = afterName; afterName = null; fn(); }
    };
    $('#l-tags-edit').onclick = () => { renderTagEditor(); $('#m-tags').classList.remove('hidden'); };
    $('#mt-add').onclick = async () => {
      const v = $('#mt-new').value.trim();
      if (!v || st.tags.some((t) => t.label === v)) return;
      const t = { id: `tag_${DB.uuid()}`, label: v, order: st.tags.length ? Math.max(...st.tags.map((x) => x.order)) + 1 : 0 };
      await DB.put('tags', t); st.tags.push(t); $('#mt-new').value = '';
      renderTagEditor(); renderTags();
    };
    $('#mt-done').onclick = () => $('#m-tags').classList.add('hidden');
    $('#me-save').onclick = saveEntry;
    $('#me-cancel').onclick = cancelEntry;
    $('#me-notes').oninput = draft; $('#me-station').oninput = draft;
    $('#me-delete').onclick = deleteEntry;
    $('#me-lat').oninput = showParsed; $('#me-lon').oninput = showParsed;
    $('#l-csv').onclick = () => exportCSV();
    $('#l-feedcsv').onclick = exportFeedCSV;
    $('#l-json').onclick = BACKUP.download;
    $('#l-merge-folder').onclick = mergeFolder;
    $('#l-send').classList.toggle('hidden', !BACKUP.canSend() || GPS.LAPTOP);
    $('#l-send').onclick = () => withName(() => BACKUP.send());
    $('#l-folder').onclick = () => BACKUP.chooseFolder();
    $('#l-nocopy-go').onclick = () => BACKUP.chooseFolder();
    BACKUP.onChange(() => { showBackup(); renderDevices(); renderDaysSoon(); });
    DB.onChange((store) => { if (store !== 'track_points' && store !== 'meta' && store !== 'tags') renderDaysSoon(); });
    APP.onView(() => { renderTable(); drawMap(); });
    $('#l-local').classList.toggle('hidden', location.protocol !== 'file:');
    $('#l-json-in').onclick = () => $('#l-json-file').click();
    $('#l-json-file').onchange = (e) => { mergeFiles(e.target.files).finally(() => { e.target.value = ''; }); };
    $('#l-ref-in').onclick = () => $('#l-ref-file').click();
    $('#l-ref-file').onchange = (e) => { importRef(e.target.files[0]); e.target.value = ''; };
    $('#l-ref-clear').onclick = async () => { await DB.clear('ref_points'); st.refs = []; showRefInfo(); };
    $('#l-clear').onclick = openClear;
    $('#mc-input').oninput = () => { $('#mc-confirm').disabled = $('#mc-input').value.trim().toUpperCase() !== 'CLEAR'; };
    $('#mc-export').onclick = async () => {
      try { $('#mc-result').textContent = `Saved ${await BACKUP.download()}.`; } catch (err) { $('#mc-result').textContent = `Export FAILED: ${err.message}. Do not clear.`; }
    };
    $('#mc-cancel').onclick = () => $('#m-clear').classList.add('hidden');
    $('#mc-confirm').onclick = doClear;
  }

  async function init() {
    st.cfg = APP.state.cfg;
    if (!st.cfg) return;           // database failed to open; app.js has said so
    wire();
    renderStart();
    $('#l-device').textContent = deviceLabel();
    await loadTags();
    await reload();
    updateLists();
    showBackup();
    setInterval(tick, 1000);
    setInterval(() => { renderDevices(); renderDays(); }, 5 * 60000);
    tick();
    st.ready = true;
    if (document.body.classList.contains('logmode')) shown();
  }

  function shown() {
    if (!st.ready) return;
    if (!st.cfg.device_label) askName();
  }

  APP.ready.then(init).catch((err) => console.error(err));

  return { shown, addNote, withName, OP_TYPES, buildCSV, buildFeedCSV, _st: st };
})();
