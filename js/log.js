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
  const MAX_ACC_M = 500;      // a laptop's wifi "position" can be kilometres out: not stamped on entries

  const st = { cfg: null, ops: [], events: [], tags: [], refs: [], editing: null, ready: false };
  const deviceLabel = () => st.cfg.device_label || st.cfg.device_id;
  const newId = () => `${st.cfg.device_id}_${DB.uuid()}`;

  function posNow() {
    const f = APP.fixNow();
    if (!f || (f.acc && f.acc > MAX_ACC_M)) return { lat: null, lon: null, pos_source: '', gps_time: null, sog: null, cog: null };
    return { lat: f.lat, lon: f.lon, pos_source: f.source === 'serial' ? 'gps-serial' : 'gps-device', gps_time: f.gps_time, sog: f.sog, cog: f.cog };
  }

  // ---------- loading ----------
  async function reload() {
    st.ops = await DB.getAll('ops');
    st.events = await DB.getAll('events');
    st.refs = (await DB.getAll('ref_points')).sort((a, b) => a.ts - b.ts);
    renderOps(); renderTable(); drawMap(); showRefInfo();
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

  async function nextLabel(type) {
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
    const ts = Date.now(), p = posNow();
    const op = { id: newId(), device_id: st.cfg.device_id, logger: deviceLabel(), type, label: await nextLabel(type),
      station: guessStation(type, p), start_ts: ts, end_ts: null, lat: p.lat, lon: p.lon, pos_source: p.pos_source,
      gps_time: p.gps_time, sog: p.sog, cog: p.cog, end_lat: null, end_lon: null, end_pos_source: '', fields: {}, notes: '' };
    try { await DB.put('ops', op); } catch (err) { APP.say(`NOT logged: ${err.message}`, true, 8000); return; }
    st.ops.push(op);
    renderOps(); renderTable(); drawMap();
    APP.say(`${op.label} started ${NAV.fmtAKTime(ts)}${p.lat === null ? ' (no GPS position)' : ''}.`);
  }

  async function endOp(op) {
    const p = posNow();
    op.end_ts = Date.now(); op.end_lat = p.lat; op.end_lon = p.lon; op.end_pos_source = p.pos_source;
    try { await DB.put('ops', op); } catch (err) { APP.say(`NOT saved: ${err.message}`, true, 8000); op.end_ts = null; return; }
    renderOps(); renderTable(); drawMap();
    APP.say(`${op.label} ended ${NAV.fmtAKTime(op.end_ts)} (${NAV.fmtDuration(op.end_ts - op.start_ts)}).`);
  }

  const saveOpSoon = (() => {
    const timers = new Map();
    return (op) => { clearTimeout(timers.get(op.id)); timers.set(op.id, setTimeout(() => DB.put('ops', op).then(renderTable).catch((e) => APP.say(`NOT saved: ${e.message}`, true)), 400)); };
  })();

  function renderOps() {
    const running = st.ops.filter((o) => !o.end_ts).sort((a, b) => a.start_ts - b.start_ts);
    $('#l-ops').replaceChildren(...running.map((op) => {
      const t = OP_TYPES[op.type];
      const card = document.createElement('div'); card.className = 'opcard';
      card.innerHTML = `<div class="oc-head"><b>${NAV.esc(op.label)}</b><span class="muted">${NAV.esc(t.name)}, started ${NAV.fmtAKTime(op.start_ts)}</span><span class="oc-timer" data-start="${op.start_ts}"></span></div>`;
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
    const p = posNow();
    const e = { id: newId(), device_id: st.cfg.device_id, logger: deviceLabel(), ts: Date.now(), kind, label,
      op_id: op ? op.id : null, op_label: op ? op.label : '', station: op ? op.station : '', notes: '',
      lat: p.lat, lon: p.lon, pos_source: p.pos_source, gps_time: p.gps_time, sog: p.sog, cog: p.cog };
    if (!op && p.lat !== null) { const n = APP.nearestStation(p.lat, p.lon, 500); if (n) e.station = n.name; }
    try { await DB.put('events', e); } catch (err) { APP.say(`NOT logged: ${err.message}`, true, 8000); return null; }
    st.events.push(e);
    renderTable(); drawMap();
    if (kind !== 'NOTE') APP.say(`${op ? op.label + ': ' : ''}${label} logged ${NAV.fmtAKTime(e.ts)}.`);
    return e;
  }

  function renderTags() {
    const note = document.createElement('button'); note.textContent = '+ Note'; note.className = 'primary';
    note.onclick = async () => { const e = await addEvent('NOTE', 'Note'); if (e) openEntry({ kind: 'event', rec: e }); };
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
    return out.sort((a, b) => b.ts - a.ts);
  }

  function renderTable() {
    const tb = $('#l-table tbody');
    const all = rows();
    tb.replaceChildren(...all.slice(0, 300).map((r) => {
      const tr = document.createElement('tr');
      const td = (text, cls) => { const c = document.createElement('td'); c.textContent = text; if (cls) c.className = cls; tr.append(c); };
      td(NAV.fmtAKTime(r.ts));
      td(r.what, r.op ? 't-op' : '');
      td(r.station || '');
      td(r.lat !== null && r.lat !== undefined ? `${r.lat.toFixed(4)}, ${r.lon.toFixed(4)}` : 'none', r.lat === null || r.lat === undefined ? 'nopos' : '');
      td(r.notes || '');
      tr.onclick = () => openEntry(r.ref);
      return tr;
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

  async function saveEntry() {
    const ref = st.editing, r = ref.rec, isOp = ref.kind === 'op';
    r.station = $('#me-station').value.trim();
    r.notes = $('#me-notes').value.trim();
    const a = $('#me-lat'), o = $('#me-lon');
    if (a.value !== a.dataset.orig || o.value !== o.dataset.orig) {
      const lat = a.value.trim() ? NAV.parseCoord(a.value, false) : null, lon = o.value.trim() ? NAV.parseCoord(o.value, true) : null;
      if ((a.value.trim() || o.value.trim()) && (lat === null || lon === null)) { showParsed(); return; }
      const src = lat === null ? '' : 'manual';
      if (isOp && ref.end) { r.end_lat = lat; r.end_lon = lon; r.end_pos_source = src; } else { r.lat = lat; r.lon = lon; r.pos_source = src; }
    }
    try { await DB.put(isOp ? 'ops' : 'events', r); } catch (err) { APP.say(`NOT saved: ${err.message}`, true, 8000); return; }
    $('#m-entry').classList.add('hidden');
    renderOps(); renderTable(); drawMap();
  }

  async function deleteEntry() {
    const b = $('#me-delete');
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Tap again to delete'; setTimeout(() => { delete b.dataset.armed; }, 4000); return; }
    delete b.dataset.armed;
    const ref = st.editing, isOp = ref.kind === 'op';
    await DB.del(isOp ? 'ops' : 'events', ref.rec.id);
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
      if (o.lat !== null) dot(o.lat, o.lon, COLORS[o.type], `${o.label} start ${NAV.fmtAKTime(o.start_ts)} ${o.station || ''}`);
      if (o.end_ts && o.end_lat !== null) dot(o.end_lat, o.end_lon, COLORS[o.type], `${o.label} end ${NAV.fmtAKTime(o.end_ts)}`);
    }
    for (const e of st.events) {
      if (e.lat === null) continue;
      const op = e.op_id ? st.ops.find((o) => o.id === e.op_id) : null;
      dot(e.lat, e.lon, op ? COLORS[op.type] : COLORS[e.kind] || '#666', `${e.op_label ? e.op_label + ': ' : ''}${e.label} ${NAV.fmtAKTime(e.ts)} ${e.notes || ''}`);
    }
  }

  // ---------- positions from a track ----------
  async function positionSources() {
    const tracks = await DB.getAll('tracks');
    const own = new Set(tracks.filter((t) => !t.imported).map((t) => t.id));
    const pts = (await DB.getAll('track_points')).filter((p) => own.has(p.track_id));
    return { own: pts.sort((a, b) => a.ts - b.ts), refs: st.refs };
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
  async function buildCSV() {
    const { own, refs } = await positionSources();
    const tracks = await DB.getAll('tracks');
    const ownIds = new Set(tracks.filter((t) => !t.imported).map((t) => t.id));
    const fill = (ts, lat, lon, src) => {
      if (lat !== null && lat !== undefined) return [lat, lon, src];
      const a = NAV.interpAt(own, ts);
      if (a) return [a.lat, a.lon, 'track-interp'];
      const b = NAV.interpAt(refs, ts);
      if (b) return [b.lat, b.lon, 'imported-track-interp'];
      return [null, null, ''];
    };
    const transects = st.ops.filter((o) => o.type === 'TRANSECT');
    const inTransect = (ts) => {
      const t = transects.find((o) => ts >= o.start_ts && (o.end_ts === null || ts <= o.end_ts));
      return t ? `${t.label}${t.station ? ' (' + t.station + ')' : ''}` : '';
    };
    const depth = (lat, lon) => { if (lat === null) return ''; const d = APP.depthAt(lat, lon); return d ? `${d.DRVAL1 ?? ''} to ${d.DRVAL2 ?? ''}` : ''; };
    const f6 = (v) => (v === null || v === undefined ? '' : v.toFixed(6));
    const kn = (v) => (v === null || v === undefined ? '' : (v * NAV.KN_PER_MS).toFixed(1));
    const cog = (v) => (v === null || v === undefined ? '' : Math.round(v));
    const head = ['record_type', 'logger', 'entry', 'op_label', 'station', 'transect', 'ts_utc', 'ts_alaska', 'end_ts_utc', 'end_ts_alaska',
      'duration_min', 'lat', 'lon', 'end_lat', 'end_lon', 'pos_source', 'end_pos_source', 'charted_depth_m_mllw', ...FIELD_KEYS, 'notes',
      'gps_time_utc', 'sog_kn', 'cog_t', 'id'];
    const out = [];
    const blank = () => Object.fromEntries(head.map((h) => [h, '']));
    for (const o of st.ops) {
      const r = blank();
      const [lat, lon, src] = fill(o.start_ts, o.lat, o.lon, o.pos_source);
      const [elat, elon, esrc] = o.end_ts ? fill(o.end_ts, o.end_lat, o.end_lon, o.end_pos_source) : [null, null, ''];
      Object.assign(r, { record_type: 'OP', logger: o.logger, entry: OP_TYPES[o.type] ? OP_TYPES[o.type].name : o.type, op_label: o.label, station: o.station,
        transect: o.type === 'TRANSECT' ? '' : inTransect(o.start_ts), ts_utc: NAV.fmtUTC(o.start_ts), ts_alaska: NAV.fmtAK(o.start_ts),
        end_ts_utc: NAV.fmtUTC(o.end_ts), end_ts_alaska: NAV.fmtAK(o.end_ts), duration_min: o.end_ts ? ((o.end_ts - o.start_ts) / 60000).toFixed(1) : '',
        lat: f6(lat), lon: f6(lon), end_lat: f6(elat), end_lon: f6(elon), pos_source: src, end_pos_source: esrc, charted_depth_m_mllw: depth(lat, lon),
        notes: o.notes, gps_time_utc: o.gps_time ? NAV.fmtUTC(o.gps_time) : '', sog_kn: kn(o.sog), cog_t: cog(o.cog), id: o.id });
      for (const k of FIELD_KEYS) r[k] = o.fields[k] ?? '';
      out.push([o.start_ts, r]);
    }
    for (const e of st.events) {
      const r = blank();
      const [lat, lon, src] = fill(e.ts, e.lat, e.lon, e.pos_source);
      Object.assign(r, { record_type: e.kind, logger: e.logger, entry: e.label, op_label: e.op_label, station: e.station, transect: inTransect(e.ts),
        ts_utc: NAV.fmtUTC(e.ts), ts_alaska: NAV.fmtAK(e.ts), lat: f6(lat), lon: f6(lon), pos_source: src, charted_depth_m_mllw: depth(lat, lon),
        notes: e.notes, gps_time_utc: e.gps_time ? NAV.fmtUTC(e.gps_time) : '', sog_kn: kn(e.sog), cog_t: cog(e.cog), id: e.id });
      out.push([e.ts, r]);
    }
    const pts = (await DB.getAll('track_points')).filter((p) => ownIds.has(p.track_id));
    for (const p of pts) {
      const r = blank();
      Object.assign(r, { record_type: 'TRACK', logger: deviceLabel(), transect: inTransect(p.ts), ts_utc: NAV.fmtUTC(p.ts), ts_alaska: NAV.fmtAK(p.ts),
        lat: f6(p.lat), lon: f6(p.lon), pos_source: p.source === 'serial' ? 'gps-serial' : 'gps-device', gps_time_utc: p.gps_time ? NAV.fmtUTC(p.gps_time) : '',
        sog_kn: kn(p.sog), cog_t: cog(p.cog), id: p.id });
      out.push([p.ts, r]);
    }
    out.sort((a, b) => a[0] - b[0]);
    return { csv: NAV.toCSV([head, ...out.map(([, r]) => head.map((h) => r[h]))]), n: out.length };
  }

  async function exportCSV() {
    const { csv, n } = await buildCSV();
    const name = `winter_log_${deviceLabel().replace(/\W+/g, '-')}_${APP.stamp()}.csv`;
    APP.download(name, csv, 'text/csv');
    APP.say(`Exported ${n} rows to ${name}.`, false, 6000);
    return name;
  }

  async function exportJSON() {
    const data = { app: 'WINTER', kind: 'backup', exported_utc: new Date().toISOString(), logger: deviceLabel(), stores: {} };
    for (const s of ['ops', 'events', 'ref_points', 'tracks', 'track_points', 'waypoints', 'tags']) data.stores[s] = await DB.getAll(s);
    APP.download(`winter_backup_${deviceLabel().replace(/\W+/g, '-')}_${APP.stamp()}.json`, JSON.stringify(data), 'application/json');
    APP.say('Backup saved to Downloads.');
  }

  async function importJSON(file) {
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (data.app !== 'WINTER' || !data.stores) throw new Error('not a WINTER backup file');
      let n = 0;
      for (const [s, recs] of Object.entries(data.stores)) {
        if (!DB.STORES.includes(s) || s === 'meta' || !Array.isArray(recs)) continue;
        if (s === 'tags') { const have = new Set(st.tags.map((t) => t.label)); await DB.putMany(s, recs.filter((t) => !have.has(t.label))); continue; }
        await DB.putMany(s, recs); n += recs.length;
      }
      APP.say(`Merged ${n} records. Reloading.`);
      setTimeout(() => location.reload(), 1200);
    } catch (err) { APP.say(`Merge failed: ${err.message}`, true, 8000); }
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
    const src = GPS.source();
    $('#l-gps').textContent = src === 'serial' ? 'Disconnect serial GPS' : 'Connect serial GPS';
    $('#l-gps').classList.toggle('live', src === 'serial' && age < GPS.STALE_MS);
    if (!st.lastStatus || now - st.lastStatus.at > 20000 || age < GPS.STALE_MS) {
      let line;
      if (f && age < GPS.STALE_MS && !(f.acc > MAX_ACC_M)) line = `Position: ${NAV.fmtLatLon(f.lat, f.lon)} from ${f.source === 'serial' ? 'serial GPS' : 'this device'}${f.acc ? ` (±${Math.round(f.acc)} m)` : ''}.`;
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

  function askName() {
    $('#md-name').value = st.cfg.device_label || '';
    $('#m-device').classList.remove('hidden');
    setTimeout(() => $('#md-name').focus(), 50);
  }

  function wire() {
    $('#l-gps').onclick = async () => {
      if (GPS.source() === 'serial') await GPS.disconnectSerial();
      else await GPS.connectSerial(Number($('#l-baud').value));
      tick();
    };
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
      st.cfg.device_label = v; await DB.put('meta', st.cfg);
      $('#l-device').textContent = v;
      $('#m-device').classList.add('hidden');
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
    $('#me-cancel').onclick = () => $('#m-entry').classList.add('hidden');
    $('#me-delete').onclick = deleteEntry;
    $('#me-lat').oninput = showParsed; $('#me-lon').oninput = showParsed;
    $('#l-csv').onclick = exportCSV;
    $('#l-json').onclick = exportJSON;
    $('#l-json-in').onclick = () => $('#l-json-file').click();
    $('#l-json-file').onchange = (e) => { importJSON(e.target.files[0]); e.target.value = ''; };
    $('#l-ref-in').onclick = () => $('#l-ref-file').click();
    $('#l-ref-file').onchange = (e) => { importRef(e.target.files[0]); e.target.value = ''; };
    $('#l-ref-clear').onclick = async () => { await DB.clear('ref_points'); st.refs = []; showRefInfo(); };
    $('#l-clear').onclick = openClear;
    $('#mc-input').oninput = () => { $('#mc-confirm').disabled = $('#mc-input').value.trim().toUpperCase() !== 'CLEAR'; };
    $('#mc-export').onclick = async () => {
      try { $('#mc-result').textContent = `Saved ${await exportCSV()}.`; } catch (err) { $('#mc-result').textContent = `Export FAILED: ${err.message}. Do not clear.`; }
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
    setInterval(tick, 1000);
    tick();
    st.ready = true;
    if (document.body.classList.contains('logmode')) shown();
  }

  function shown() {
    if (!st.ready) return;
    if (!st.cfg.device_label) askName();
  }

  APP.ready.then(init).catch((err) => console.error(err));

  return { shown, OP_TYPES, buildCSV, _st: st };
})();
