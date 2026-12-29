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
      fields: [['bottom_depth_m', 'Bottom depth (m)', 'number']],
      milestones: ['Bottle fired'] },
    TRAWL: { name: 'Benthic trawl', prefix: 'Trawl', station: 'Station',
      fields: [['scope_m', 'Scope (m)', 'number'], ['speed_kt', 'Speed (kt)', 'number'], ['rpm', 'RPM', 'number'], ['bottom_depth_m', 'Bottom depth (m)', 'number']],
      milestones: ['On bottom', 'Haul back', 'Off bottom'] },
    TRANSECT: { name: 'Acoustic transect', prefix: 'Transect', station: 'Transect', list: 'dl-transects',
      fields: [['ek80_file', 'EK80 file', 'text']],
      milestones: [] },
  };
  // Typed on eDNA casts before there was a samples table; shown only where one was filled in
  const OLD_FIELDS = [['sample_ids', 'Sample IDs', 'text'], ['niskin_depths_m', 'Niskin depths (m)', 'text'], ['volume_l', 'Volume filtered (L)', 'number']];
  const fieldsOf = (op) => [...OP_TYPES[op.type].fields, ...OLD_FIELDS.filter(([k]) => op.fields[k])];
  const FIELD_KEYS = [...new Set([...Object.values(OP_TYPES).flatMap((t) => t.fields), ...OLD_FIELDS].map((f) => f[0]))];
  // Water samples belong to a CTD or eDNA cast. [default type, default replicates]
  const SAMPLED = { CTD: ['nutrients', 1], EDNA: ['eDNA', 3] };
  const SAMPLE_TYPES = ['eDNA', 'nutrients', 'other'];
  const DEFAULT_TAGS = ['Beluga', 'Other mammal', 'Birds', 'Ice', 'Weather', 'EK80', 'Gear issue', 'Skiff'];
  const MAX_ACC_M = 500;      // rougher positions are not stamped on entries

  const st = { cfg: null, ops: [], events: [], samples: [], tags: [], refs: [], editing: null, ready: false };
  const deviceLabel = () => st.cfg.device_label || st.cfg.device_id;
  // A name for a cast that no other has: what it is and when it started (Alaska), C20270210-1432.
  // It goes in the CTD header and on the sample labels, so it never changes once made.
  const LETTER = { CTD: 'C', EDNA: 'E', TRAWL: 'T', TRANSECT: 'A' };
  const codeAt = (type, ts) => `${LETTER[type] || 'X'}${NAV.fmtAK(ts).slice(0, 16).replace(/[-:]/g, '').replace(' ', '-')}`;
  const codeOf = (o) => o.code || codeAt(o.type, o.start_ts);
  function newCode(type, ts) {
    const base = codeAt(type, ts), taken = new Set(st.ops.map(codeOf));
    let code = base;
    for (let i = 0; taken.has(code); i++) code = base + 'bcdefghijk'[i];
    return code;
  }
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
    st.samples = await DB.getAll('samples');         // the deleted too: a number already on a tube is not given again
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
    const op = { id: newId(), device_id: st.cfg.device_id, logger: deviceLabel(), type, code: newCode(type, ts), label: nextLabel(type),
      station: guessStation(type, p), start_ts: ts, end_ts: null, lat: p.lat, lon: p.lon, pos_source: p.pos_source,
      gps_feed: p.gps_feed, acc: p.acc, gps_time: p.gps_time, sog: p.sog, cog: p.cog, end_lat: null, end_lon: null, end_pos_source: '', fields: {}, notes: '' };
    st.ops.push(op);              // before the write, so a double tap gets the next number
    try { await DB.put('ops', op); } catch (err) { st.ops = st.ops.filter((o) => o !== op); APP.say(`NOT logged: ${err.message}`, true, 8000); return; }
    renderOps(); renderTable(); drawMap();
    const other = type === 'TRANSECT' && st.ops.find((o) => o !== op && o.type === type && !o.end_ts);
    APP.say(`${op.label} started ${NAV.fmtAKTime(ts)}${p.lat === null ? ' (no GPS position)' : ''}.${other ? ` ${other.label} is still running: end it if it is over.` : ''}`, !!other, other ? 8000 : undefined);
  }

  async function endOp(op) {
    const p = posNow();
    op.end_ts = Date.now(); op.end_lat = p.lat; op.end_lon = p.lon; op.end_pos_source = p.pos_source; op.end_device_id = st.cfg.device_id;
    op.end_gps_feed = p.gps_feed;
    try { await DB.put('ops', op); } catch (err) { APP.say(`NOT saved: ${err.message}`, true, 8000); op.end_ts = null; return; }
    renderOps(); renderTable(); drawMap();
    APP.say(`${op.label} ended ${NAV.fmtAKTime(op.end_ts)} (${NAV.fmtDuration(op.end_ts - op.start_ts)}).`);
  }

  const saveSoon = (() => {
    const timers = new Map();          // record -> [timer, store]
    const save = (rec) => { const [t, store] = timers.get(rec); clearTimeout(t); timers.delete(rec); return DB.put(store, rec).then(renderTable).catch((e) => APP.say(`NOT saved: ${e.message}`, true)); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') for (const rec of [...timers.keys()]) save(rec); });
    const soon = (store, rec) => { soon.drop(rec); timers.set(rec, [setTimeout(() => save(rec), 400), store]); };
    soon.drop = (rec) => { if (timers.has(rec)) clearTimeout(timers.get(rec)[0]); timers.delete(rec); };
    return soon;
  })();
  const saveOpSoon = (op) => saveSoon('ops', op);

  // The fields of an operation as inputs, saved as they are typed
  function fieldInputs(op, station) {
    const t = OP_TYPES[op.type], box = document.createElement('div'); box.className = 'fields';
    const input = (label, value, type, onInput, list) => {
      const l = document.createElement('label'); l.textContent = label;
      const i = document.createElement('input'); i.type = 'text';
      if (type === 'number') i.inputMode = 'decimal';
      if (list) i.setAttribute('list', list);
      i.value = value ?? ''; i.autocomplete = 'off';
      const check = () => i.classList.toggle('bad', type === 'number' && !!i.value.trim() && !/^\d*\.?\d+$/.test(i.value.trim()));
      i.oninput = () => { onInput(i.value); check(); };
      check();
      l.append(i); box.append(l);
    };
    if (station) input(t.station, op.station, 'text', (v) => { op.station = v.trim(); saveOpSoon(op); }, t.list || 'dl-stations');
    for (const [k, label, type] of fieldsOf(op)) input(label, op.fields[k], type, (v) => { op.fields[k] = v.trim(); saveOpSoon(op); });
    return box;
  }

  // ---------- samples ----------
  // One record per bottle or filter: its label, what it is for, depth, replicate, volume
  const samplesOf = (op) => st.samples.filter((s) => s.op_id === op.id && !s.deleted).sort((a, b) => a.n - b.n);
  const SAMPLE_COLS = [['sample_id', 'Sample ID', 'text'], ['sample_type', 'Type', 'type'], ['depth_m', 'Depth (m)', 'number'], ['replicate', 'Rep', 'number'], ['volume_l', 'Vol (L)', 'number'], ['notes', 'Notes', 'text']];
  const badNumber = (k, v) => {
    const text = String(v ?? '').trim();
    if (!text || !['depth_m', 'replicate', 'volume_l'].includes(k)) return false;
    return k === 'replicate' ? !/^[1-9]\d*$/.test(text) : !/^(\d+\.?\d*|\.\d+)$/.test(text);
  };
  const sameLabel = (s) => st.samples.some((x) => x !== s && !x.deleted && x.sample_id && x.sample_id.toLowerCase() === s.sample_id.toLowerCase());
  async function addSamples(op, type, depths, reps) {
    let n = Math.max(0, ...st.samples.filter((s) => s.op_id === op.id).map((s) => s.n));
    const recs = depths.flatMap((d) => Array.from({ length: reps }, (_, i) => ({ id: newId(), device_id: st.cfg.device_id, op_id: op.id, ts: op.start_ts, n: ++n,
      sample_id: `${codeOf(op)}-${String(n).padStart(2, '0')}`, sample_type: type, depth_m: d, replicate: String(i + 1), volume_l: '', notes: '', modified: Date.now() })));
    try { await DB.putMany('samples', recs); } catch (err) { APP.say(`Samples NOT saved: ${err.message}`, true, 8000); return; }
    st.samples.push(...recs);
  }
  function samplesBox(op) {
    const box = document.createElement('div'); box.className = 'samples';
    const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
    const typeSelect = (value) => { const s = el('select'); s.append(...[...new Set([...SAMPLE_TYPES, value])].map((t) => new Option(t, t))); s.value = value; return s; };
    const [type0, reps0] = SAMPLED[op.type];
    const type = typeSelect(type0), depths = el('input', { type: 'text', placeholder: '2, 10, 45', autocomplete: 'off' }), reps = el('input', { type: 'text', inputMode: 'numeric', value: String(reps0) });
    type.onchange = () => { reps.value = type.value === 'eDNA' ? '3' : '1'; };
    const add = el('button', { textContent: 'Add samples' });
    add.onclick = async () => {
      const ds = depths.value.split(/[,;\s]+/).filter(Boolean), k = Number(reps.value);
      if (ds.some((d) => badNumber('depth_m', d))) { APP.say('Depths are numbers in meters with commas between them, such as 2, 10, 45.', true, 6000); return; }
      if (!Number.isInteger(k) || k < 1 || k > 20) { APP.say('Replicates: a number from 1 to 20.', true); return; }
      add.disabled = true;
      await addSamples(op, type.value, ds.length ? ds : [''], k);
      add.disabled = false; depths.value = '';
      draw(); renderTable();
    };
    const table = el('div', { className: 'tablewrap' }), title = el('div', { className: 'lab' });
    const draw = () => {
      const list = samplesOf(op);
      title.textContent = list.length ? `Samples: ${list.length} (saved as you type)` : 'Samples: none yet. One row is made for every depth and replicate.';
      if (!list.length) { table.replaceChildren(); return; }
      const body = el('tbody');
      for (const s of list) {
        const tr = el('tr');
        for (const [k, , kind] of SAMPLE_COLS) {
          const i = kind === 'type' ? typeSelect(s[k]) : el('input', { type: 'text', value: s[k] ?? '', autocomplete: 'off' });
          if (kind === 'number') i.inputMode = 'decimal';
          i.className = `s-${k}`;
          const check = () => { if (k === 'sample_id') i.classList.toggle('bad', !i.value.trim() || sameLabel(s)); else i.classList.toggle('bad', badNumber(k, s[k])); };
          i.oninput = () => {
            if (k === 'sample_id' && !i.value.trim()) { check(); return; }          // never saved blank: the last ID stays
            s[k] = i.value.trim(); check(); saveSoon('samples', s);
          };
          if (k === 'sample_id') i.onchange = () => { if (!i.value.trim()) { i.value = s.sample_id || ''; check(); APP.say(`A sample needs an ID.${s.sample_id ? ' The last one was put back.' : ''}`, true, 6000); } };
          check();
          tr.append(el('td', {}, i));
        }
        const del = el('button', { textContent: '\u00d7', title: 'Delete this sample' });
        del.onclick = async () => {
          if (!del.dataset.armed) { del.dataset.armed = '1'; del.textContent = 'Sure?'; setTimeout(() => { delete del.dataset.armed; del.textContent = '\u00d7'; }, 4000); return; }
          s.deleted = Date.now();            // first, so that a save still waiting cannot bring it back
          try { await DB.put('samples', s); } catch (err) { delete s.deleted; APP.say(`NOT deleted: ${err.message}`, true, 8000); return; }
          draw(); renderTable();
        };
        tr.append(el('td', {}, del));
        body.append(tr);
      }
      table.replaceChildren(el('table', {}, el('thead', {}, el('tr', {}, ...SAMPLE_COLS.map((c) => el('th', { textContent: c[1] })), el('th'))), body));
    };
    draw();
    box.append(title, table, el('div', { className: 'lp-row s-add' }, el('label', {}, 'Type', type), el('label', {}, 'Depths (m)', depths), el('label', {}, 'Replicates', reps), add));
    return box;
  }

  const fromOther = (op) => (op.device_id === st.cfg.device_id ? '' : `${NAV.esc(op.logger)}: `);        // merged from another device
  const opened = new Set();            // casts whose samples were opened
  function renderOps() {
    const running = st.ops.filter((o) => !o.end_ts).sort((a, b) => a.start_ts - b.start_ts);
    $('#l-ops').replaceChildren(...running.map((op) => {
      const t = OP_TYPES[op.type];
      const card = document.createElement('div'); card.className = 'opcard';
      card.innerHTML = `<div class="oc-head"><b>${NAV.esc(op.label)}</b><span class="muted">${fromOther(op)}${NAV.esc(t.name)}, started ${NAV.fmtAKTime(op.start_ts)}</span><span class="oc-timer" data-start="${op.start_ts}"></span></div>`;
      if (op.type === 'CTD') {
        const code = document.createElement('div'); code.className = 'oc-code';
        code.innerHTML = `In the CTD header, type this as the Station: <b>${codeOf(op)}</b>`;
        card.append(code);
      }
      card.append(fieldInputs(op, true));
      // Out of the way until there are samples
      if (SAMPLED[op.type]) {
        const more = document.createElement('button'); more.textContent = '+ Samples';
        more.onclick = () => { opened.add(op.id); more.replaceWith(samplesBox(op)); };
        card.append(samplesOf(op).length || opened.has(op.id) ? samplesBox(op) : more);
      }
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
      out.push({ ts: o.start_ts, what: `${o.label} start`, op: true, station: o.station, lat: o.lat, lon: o.lon, notes: [samplesOf(o).length ? `${samplesOf(o).length} samples` : '', o.notes].filter(Boolean).join('; '), ref: { kind: 'op', rec: o, end: false } });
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
    $('#me-title').textContent = isOp ? `${r.label} ${ref.end ? 'end' : 'start'}, ${codeOf(r)}` : (r.op_label ? `${r.op_label}: ${r.label}` : r.label);
    $('#me-time').textContent = `${NAV.fmtAK(ts)} Alaska (${NAV.fmtUTC(ts)} UTC)`;
    $('#me-ts').value = $('#me-ts').dataset.orig = NAV.fmtAK(ts).replace(' ', 'T');
    $('#me-station').value = r.station || '';
    $('#me-station').setAttribute('list', isOp && r.type === 'TRANSECT' ? 'dl-transects' : 'dl-stations');
    $('#me-notes').value = r.notes || '';
    st.before = { station: r.station, notes: r.notes, ...(isOp ? { fields: { ...r.fields } } : {}) };
    $('#me-op').replaceChildren(...(isOp ? [fieldInputs(r, false), ...(SAMPLED[r.type] ? [samplesBox(r)] : [])] : []));
    $('#m-entry .modal-box').classList.toggle('wide', isOp && !!SAMPLED[r.type]);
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
    if (rec.station === st.before.station && rec.notes === st.before.notes && JSON.stringify(rec.fields) === JSON.stringify(st.before.fields)) { renderOps(); renderTable(); return; }
    Object.assign(rec, st.before);
    try { await DB.put(kind === 'op' ? 'ops' : 'events', rec); } catch (err) { APP.say(`NOT saved: ${err.message}`, true, 8000); }
    renderOps(); renderTable();
  }

  // A tap that came late, or a forgotten End: the time is corrected, the time of the tap is kept,
  // and the position becomes the one the track had at the new time
  async function changeTime(ref, typed) {
    const r = ref.rec, isOp = ref.kind === 'op';
    let ts = NAV.akTime(typed);
    const no = (why) => { APP.say(`${why} Nothing was changed.`, true, 8000); return false; };
    if (ts === null) return no('That is not a complete date and time.');
    if (ts > Date.now() + 60000) return no('That time is in the future.');
    // the box shows whole seconds
    if (isOp && ref.end && ts < r.start_ts && r.start_ts - ts < 1000) ts = r.start_ts;
    if (isOp && ref.end && ts < r.start_ts) return no('The end would be before the start.');
    if (isOp && !ref.end && r.end_ts && ts > r.end_ts) return no('The start would be after the end.');
    const device = isOp && ref.end ? endDevice(r) : r.device_id, was = isOp ? (ref.end ? r.end_ts : r.start_ts) : r.ts;
    const src = isOp && ref.end ? r.end_pos_source : r.pos_source;
    const { clocks, fill } = await positionSources({ from: ts, to: ts });
    const [lat, lon, from, feed] = fill(device, clocks.trueTime(device, ts), null, null, '', '');
    // With no track then, the position of the tap still does for a small correction
    const move = src !== 'manual' && (lat !== null || Math.abs(ts - was) > 120000);
    if (isOp && ref.end) {
      r.end_ts_tapped ??= was; r.end_ts = ts;
      if (move) { r.end_lat = lat; r.end_lon = lon; r.end_pos_source = from; r.end_gps_feed = feed; }
    } else {
      r.ts_tapped ??= was;
      if (isOp) { r.code = codeOf(r); r.start_ts = ts; } else r.ts = ts;
      r.gps_time = null;                       // it belongs to the tap, and is used to check the clock
      if (move) { r.lat = lat; r.lon = lon; r.pos_source = from; r.gps_feed = feed; r.acc = null; r.sog = null; r.cog = null; }
    }
    return true;
  }

  async function saveEntry() {
    clearTimeout(draftTimer);
    const ref = st.editing, isOp = ref.kind === 'op';
    const r = { ...ref.rec };                // a copy: the entry itself changes only once everything is right and saved
    if ($('#me-ts').value !== $('#me-ts').dataset.orig && !(await changeTime({ ...ref, rec: r }, $('#me-ts').value))) return;
    r.station = $('#me-station').value.trim();
    r.notes = $('#me-notes').value.trim();
    const a = $('#me-lat'), o = $('#me-lon');
    if (a.value !== a.dataset.orig || o.value !== o.dataset.orig) {
      const lat = a.value.trim() ? NAV.parseCoord(a.value, false) : null, lon = o.value.trim() ? NAV.parseCoord(o.value, true) : null;
      if ((a.value.trim() || o.value.trim()) && (lat === null || lon === null)) { showParsed(); APP.say('NOT saved: the position is not understood.', true, 8000); return; }
      const src = lat === null ? '' : 'manual';
      if (isOp && ref.end) { r.end_lat = lat; r.end_lon = lon; r.end_pos_source = src; r.end_gps_feed = ''; } else { r.lat = lat; r.lon = lon; r.pos_source = src; r.gps_feed = ''; }
    }
    saveSoon.drop(ref.rec);                  // what was just typed is in the copy too
    try { await DB.put(isOp ? 'ops' : 'events', r); } catch (err) { if (isOp) saveOpSoon(ref.rec); APP.say(`NOT saved: ${err.message}`, true, 8000); return; }
    Object.assign(ref.rec, r);
    $('#m-entry').classList.add('hidden');
    renderOps(); renderTable(); drawMap();
    APP.say(`Saved ${$('#me-title').textContent}.`);
  }

  async function deleteEntry() {
    const b = $('#me-delete');
    if (!b.dataset.armed) { b.dataset.armed = '1'; { const k = st.editing.kind === 'op' ? samplesOf(st.editing.rec).length : 0; b.textContent = k ? `Tap again to delete, with its ${k} samples` : 'Tap again to delete'; } setTimeout(() => { delete b.dataset.armed; }, 4000); return; }
    delete b.dataset.armed;
    clearTimeout(draftTimer);
    const ref = st.editing, isOp = ref.kind === 'op';
    try { if (isOp) for (const s of samplesOf(ref.rec)) { s.deleted = Date.now(); await DB.put('samples', s); } await DB.markDeleted(isOp ? 'ops' : 'events', ref.rec); } catch (err) { APP.say(`NOT deleted: ${err.message}`, true, 8000); return; }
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

  // The transect an entry belongs to: the one it was logged under, else the one running then. Where
  // two overlapped (one not ended, or logged on two devices) it is left open rather than guessed.
  function transectFor(transects, ts, parent) {
    const own = transects.find((x) => x.o.id === parent);
    if (own) return own.o;
    const at = transects.filter((x) => ts >= x.from && ts <= x.to);
    return at.length === 1 ? at[0].o : null;
  }
  const ends = (out) => (out.length ? { first: NAV.akDate(out[0][0]), last: NAV.akDate(out[out.length - 1][0]) } : {});

  async function buildCSV(range = ALL) {
    const { pts, devs, clocks, fill } = await positionSources(range);
    const wanted = (ts) => ts >= range.from && ts < range.to;       // by the time as recorded, as in the log and the backups
    const loggerOf = (e) => (devs.get(e.device_id) || {}).label || e.logger;      // its name now, if it was named after the entry
    const transects = st.ops.filter((o) => o.type === 'TRANSECT')
      .map((o) => ({ o, from: clocks.trueTime(o.device_id, o.start_ts), to: o.end_ts ? clocks.trueTime(endDevice(o), o.end_ts) : Infinity }));
    const inTransect = (ts, parent) => {
      const o = transectFor(transects, ts, parent);
      return o ? `${o.label}${o.station ? ' (' + o.station + ')' : ''}` : '';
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
      if (!wanted(o.start_ts)) continue;
      const [lat, lon, src, feed] = fill(o.device_id, t, o.lat, o.lon, o.pos_source, o.gps_feed);
      const [elat, elon, esrc, efeed] = o.end_ts ? fill(endDevice(o), clocks.trueTime(endDevice(o), o.end_ts), o.end_lat, o.end_lon, o.end_pos_source, o.end_gps_feed) : [null, null, '', ''];
      Object.assign(r, { record_type: 'OP', logger: loggerOf(o), entry: OP_TYPES[o.type] ? OP_TYPES[o.type].name : o.type, op_label: o.label, station: o.station,
        transect: o.type === 'TRANSECT' ? '' : inTransect(t), ts_utc: NAV.fmtUTC(o.start_ts), ts_alaska: NAV.fmtAK(o.start_ts),
        end_ts_utc: NAV.fmtUTC(o.end_ts), end_ts_alaska: NAV.fmtAK(o.end_ts), duration_min: o.end_ts ? ((clocks.trueTime(endDevice(o), o.end_ts) - t) / 60000).toFixed(1) : '',
        lat: f6(lat), lon: f6(lon), end_lat: f6(elat), end_lon: f6(elon), pos_source: src, end_pos_source: esrc, charted_depth_m_mllw: depth(lat, lon),
        notes: o.notes, gps_time_utc: o.gps_time ? NAV.fmtUTC(o.gps_time) : '', sog_kn: kn(o.sog), cog_t: cog(o.cog), gps_feed: feed, end_gps_feed: efeed, ...who(o.device_id, o.start_ts), op_id: o.id, id: o.id });
      for (const k of FIELD_KEYS) r[k] = o.fields[k] ?? '';
      const taken = samplesOf(o);
      if (taken.length) { r.sample_ids = [r.sample_ids, ...taken.map((s) => s.sample_id)].filter(Boolean).join('; '); r.niskin_depths_m = [...new Set([r.niskin_depths_m, ...taken.map((s) => s.depth_m)])].filter(Boolean).join('; '); }
      out.push([t, r]);
    }
    for (const e of st.events) {
      const r = blank();
      const t = clocks.trueTime(e.device_id, e.ts);
      if (!wanted(e.ts)) continue;
      const [lat, lon, src, feed] = fill(e.device_id, t, e.lat, e.lon, e.pos_source, e.gps_feed);
      Object.assign(r, { record_type: e.kind, logger: loggerOf(e), entry: e.label, op_label: e.op_label, station: e.station, transect: inTransect(t, e.op_id),
        ts_utc: NAV.fmtUTC(e.ts), ts_alaska: NAV.fmtAK(e.ts), lat: f6(lat), lon: f6(lon), pos_source: src, charted_depth_m_mllw: depth(lat, lon),
        notes: e.notes, gps_time_utc: e.gps_time ? NAV.fmtUTC(e.gps_time) : '', sog_kn: kn(e.sog), cog_t: cog(e.cog), gps_feed: feed, ...who(e.device_id, e.ts), op_id: e.op_id || '', id: e.id });
      out.push([t, r]);
    }
    // Waypoints saved on the map. Their ids start with the device that made them.
    for (const w of await DB.getLive('waypoints')) {
      const r = blank(), device = w.id.split('_')[0], t = clocks.trueTime(device, w.created);
      if (!wanted(w.created)) continue;
      Object.assign(r, { record_type: 'WAYPOINT', logger: BACKUP.nameOf(devs.get(device), device), entry: w.name, transect: inTransect(t),
        ts_utc: NAV.fmtUTC(w.created), ts_alaska: NAV.fmtAK(w.created), lat: f6(w.lat), lon: f6(w.lon), pos_source: 'waypoint', charted_depth_m_mllw: depth(w.lat, w.lon),
        notes: w.notes, ...who(device, w.created), id: w.id });
      out.push([t, r]);
    }
    for (const p of pts) {
      const t = clocks.trueTime(p.device_id, p.ts);
      if (!wanted(p.ts)) continue;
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

  // ---------- related tables ----------
  // The same data as the wide CSV, as tables joined by ids. What was typed into the fields of a cast
  // or trawl is long: one row per value, so a new kind of measurement is new rows, not a new column.
  const EVENT_TYPE = { CTD: 'ctd', EDNA: 'edna', TRAWL: 'benthic_trawl', TRANSECT: 'acoustic_transect', MILESTONE: 'milestone', TAG: 'tag', NOTE: 'note' };
  // field: [variable, unit, a list with commas becomes one row each]
  const VARIABLE = { cast_depth_m: ['cast_depth', 'm'], bottom_depth_m: ['bottom_depth', 'm'], sample_ids: ['sample_id', '', true], niskin_depths_m: ['niskin_depth', 'm', true],
    volume_l: ['volume_filtered', 'L'], scope_m: ['scope', 'm'], speed_kt: ['tow_speed', 'kn'], rpm: ['rpm', 'rev/min'], ek80_file: ['ek80_file', ''] };
  const TABLES = {
    devices: [['device_id', 'Key. One tablet or laptop (one browser on it)'], ['device_name', 'Name given in the Log tab']],
    events: [['event_id', 'Key'],
      ['event_code', 'Short unique name of a cast, trawl or transect: letter (C CTD, E eDNA, T trawl, A acoustic), date and time of its start in Alaska. Typed as the Station in the CTD header'],
      ['event_type', `One of: ${Object.values(EVENT_TYPE).join(', ')}, waypoint`],
      ['label', 'Number of the cast, trawl or transect (CTD 1); name of the tag, milestone or waypoint. Each device numbers its own'],
      ['parent_event_id', 'events.event_id of the cast, trawl or transect that a milestone or note belongs to'],
      ['transect_event_id', 'events.event_id of the acoustic transect it was logged under, or the one running at the time. Blank: none, or more than one was running'],
      ['device_id', 'devices.device_id: where it was logged'],
      ['date_alaska', 'Alaska date of time_alaska. An export of one date takes the entries of that date in the log, so within a clock error of midnight this can be the day beside it'], ['time_alaska', 'Start, or the moment of the tap, in Alaska time'], ['time_utc', 'The same in UTC, corrected for the error of the device clock'],
      ['end_time_utc', 'End of a cast, trawl or transect, UTC, corrected. Blank: a single moment, or not ended'],
      ['station', 'Station or transect name'],
      ['latitude', 'Decimal degrees, WGS84, at time_utc'], ['longitude', 'Decimal degrees, WGS84, at time_utc'], ['position_source', 'gps-device, gps-serial (puck), manual, waypoint; or interpolated from a track: track-interp, track-interp from (device), imported-track-interp'],
      ['end_latitude', 'Position at end_time_utc'], ['end_longitude', 'Position at end_time_utc'], ['end_position_source', 'As position_source'],
      ['notes', 'As typed'], ['time_tapped_utc', 'Where time_utc was corrected by hand: the time of the tap, UTC. Blank: not changed'], ['end_time_tapped_utc', 'The same for end_time_utc'], ['clock_error_s', 'Seconds the device clock was fast (+) or slow (-) at time_utc. Blank: never checked. Times are corrected only when it is over 1 s']],
    measurements: [['event_id', 'events.event_id. Key together with variable and seq'], ['variable', 'What was measured: see the variable rows below'], ['seq', 'Place in the list, where several values were typed with commas between them. A number is missing where nothing was typed'],
      ['value', 'As typed'], ['unit', 'Unit of value'], ['source', 'entered (typed in the log) or chart (looked up on the NOAA ENC at the position)']],
    samples: [['sample_id', 'Key. As written on the label. Lab results are joined by it'], ['event_id', 'events.event_id of the cast it was taken on'], ['sample_type', 'eDNA, nutrients, other'], ['depth_m', 'Depth it was taken at, meters, as typed (the target depth unless corrected)'],
      ['replicate', '1, 2, 3... at the same depth of the same cast'], ['volume_l', 'Volume filtered, liters'], ['notes', 'As typed']],
    tracks: [['track_id', 'Key. One recording by one device on one date'], ['device_id', 'devices.device_id'], ['start_time_utc', 'First point here'], ['end_time_utc', 'Last point here'], ['n_points', 'Points in track_points']],
    track_points: [['point_id', 'Key'], ['track_id', 'tracks.track_id'], ['time_utc', 'UTC, corrected for the error of the device clock'], ['latitude', 'Decimal degrees, WGS84'], ['longitude', 'Decimal degrees, WGS84'],
      ['speed_kn', 'Speed over ground, knots'], ['course_true', 'Course over ground, degrees true'], ['accuracy_m', 'As reported by the device'], ['gps', 'Which kind of GPS']],
  };
  async function buildTables(range = ALL) {
    const { pts, devs, clocks, fill } = await positionSources(range);
    const wanted = (ts) => ts >= range.from && ts < range.to;       // by the time as recorded, as in the log and the backups
    const T = { devices: [], events: [], measurements: [], samples: [], tracks: [], track_points: [] }, used = new Set();
    const err = (device, ts) => { const e = clocks.errorAt(device, ts); return e === null ? '' : (e / 1000).toFixed(1); };
    const started = (o) => clocks.trueTime(o.device_id, o.start_ts), ended = (o) => (o.end_ts ? clocks.trueTime(endDevice(o), o.end_ts) : null);
    const transects = st.ops.filter((o) => o.type === 'TRANSECT').map((o) => ({ o, from: started(o), to: ended(o) ?? Infinity }));
    const during = (t, parent) => transectFor(transects, t, parent);
    // An operation begun on another date is taken along when something here belongs to it: no id leads nowhere
    const ops = new Set(st.ops.filter((o) => wanted(o.start_ts))), events = st.events.filter((e) => wanted(e.ts));
    const waypoints = (await DB.getLive('waypoints')).map((w) => ({ w, device: w.id.split('_')[0] })).filter((x) => wanted(x.w.created));
    const byId = new Map(st.ops.map((o) => [o.id, o]));
    for (const e of events) if (byId.has(e.op_id)) ops.add(byId.get(e.op_id));
    for (const [t, parent] of [...[...ops].map((o) => [started(o)]), ...events.map((e) => [clocks.trueTime(e.device_id, e.ts), e.op_id]), ...waypoints.map((x) => [clocks.trueTime(x.device, x.w.created)])]) if (during(t, parent)) ops.add(during(t, parent));

    const rows = [];
    let open = 0;                            // entries that two transects could claim
    const event = (id, type, label, device, ts, r) => {
      const t = clocks.trueTime(device, ts), on = type === 'acoustic_transect' ? null : during(t, r.parent_event_id);
      if (type !== 'acoustic_transect' && !on && transects.filter((x) => t >= x.from && t <= x.to).length > 1) open++;
      used.add(device);
      rows.push([t, { event_id: id, event_type: type, label, transect_event_id: on ? on.id : '', device_id: device, date_alaska: NAV.akDate(t), time_alaska: NAV.fmtAK(t), time_utc: NAV.fmtUTC(t), clock_error_s: err(device, ts), ...r }]);
      if (r.latitude === '') return;
      const d = APP.depthAt(Number(r.latitude), Number(r.longitude));
      for (const [v, x] of d ? [['charted_depth_min', d.DRVAL1], ['charted_depth_max', d.DRVAL2]] : []) if (x !== null && x !== undefined) T.measurements.push({ event_id: id, variable: v, seq: 1, value: x, unit: 'm', source: 'chart' });
    };
    for (const o of ops) {
      const t = started(o), end = ended(o);
      const [lat, lon, src] = fill(o.device_id, t, o.lat, o.lon, o.pos_source, o.gps_feed);
      const [elat, elon, esrc] = end === null ? [null, null, ''] : fill(endDevice(o), end, o.end_lat, o.end_lon, o.end_pos_source, o.end_gps_feed);
      event(o.id, EVENT_TYPE[o.type] || o.type.toLowerCase(), o.label, o.device_id, o.start_ts, { event_code: codeOf(o), end_time_utc: NAV.fmtUTC(end), time_tapped_utc: o.ts_tapped ? NAV.fmtUTC(clocks.trueTime(o.device_id, o.ts_tapped)) : '', end_time_tapped_utc: o.end_ts_tapped ? NAV.fmtUTC(clocks.trueTime(endDevice(o), o.end_ts_tapped)) : '', station: o.station, latitude: f6(lat), longitude: f6(lon), position_source: src,
        end_latitude: f6(elat), end_longitude: f6(elon), end_position_source: esrc, notes: o.notes });
      for (const [k, typed] of Object.entries(o.fields)) {
        const [variable, unit, list] = VARIABLE[k] || [k, ''], text = String(typed ?? '').trim();
        (list ? text.split(/[,;]/).map((x) => x.trim()) : [text]).forEach((value, i) => value && T.measurements.push({ event_id: o.id, variable, seq: i + 1, value, unit, source: 'entered' }));
      }
    }
    for (const e of events) {
      const [lat, lon, src] = fill(e.device_id, clocks.trueTime(e.device_id, e.ts), e.lat, e.lon, e.pos_source, e.gps_feed);
      event(e.id, EVENT_TYPE[e.kind] || e.kind.toLowerCase(), e.label, e.device_id, e.ts, { parent_event_id: byId.has(e.op_id) ? e.op_id : '', time_tapped_utc: e.ts_tapped ? NAV.fmtUTC(clocks.trueTime(e.device_id, e.ts_tapped)) : '', station: e.station, latitude: f6(lat), longitude: f6(lon), position_source: src, notes: e.notes });
    }
    for (const { w, device } of waypoints) event(w.id, 'waypoint', w.name, device, w.created, { latitude: f6(w.lat), longitude: f6(w.lon), position_source: 'waypoint', notes: w.notes });
    rows.sort((a, b) => a[0] - b[0]);
    T.events = rows.map(([, r]) => r);
    const order = new Map(T.events.map((r, i) => [r.event_id, i]));
    T.samples = [...ops].flatMap((o) => samplesOf(o).map((s) => ({ ...s, event_id: o.id }))).sort((a, b) => order.get(a.event_id) - order.get(b.event_id));
    T.measurements.sort((a, b) => order.get(a.event_id) - order.get(b.event_id));

    const tracks = new Map();
    for (const p of pts.filter((x) => wanted(x.ts)).map((x) => [clocks.trueTime(x.device_id, x.ts), x]).sort((a, b) => a[0] - b[0])) {
      const [t, x] = p;
      if (!tracks.has(x.track_id)) { used.add(x.device_id); tracks.set(x.track_id, { track_id: x.track_id, device_id: x.device_id, start_time_utc: NAV.fmtUTC(t), n_points: 0 }); }
      const k = tracks.get(x.track_id);
      k.n_points++; k.end_time_utc = NAV.fmtUTC(t);
      T.track_points.push({ point_id: x.id, track_id: x.track_id, time_utc: NAV.fmtUTC(t), latitude: f6(x.lat), longitude: f6(x.lon), speed_kn: Number.isFinite(x.sog) ? (x.sog * NAV.KN_PER_MS).toFixed(1) : '',
        course_true: Number.isFinite(x.cog) ? Math.round(x.cog) : '', accuracy_m: metres(x.acc), gps: x.feed || (x.source === 'serial' ? GPS.PUCK : GPS.DEVICE) });
    }
    T.tracks = [...tracks.values()];
    T.devices = [...used].map((id) => ({ device_id: id, device_name: BACKUP.nameOf(devs.get(id), id) }));

    const files = Object.entries(TABLES).map(([name, cols]) => [`${name}.csv`, NAV.toCSV([cols.map((c) => c[0]), ...T[name].map((r) => cols.map((c) => r[c[0]] ?? ''))])]);
    const labels = new Map([...OLD_FIELDS, ...Object.values(OP_TYPES).flatMap((x) => x.fields)].map((f) => [f[0], f[1]]));
    files.push(['data_dictionary.csv', NAV.toCSV([['table', 'name', 'kind', 'unit', 'description'],
      ...Object.entries(TABLES).flatMap(([t, cols]) => cols.map(([c, d]) => [t, c, 'column', '', d])),
      ...Object.entries(VARIABLE).map(([k, [v, unit]]) => ['measurements', v, 'variable', unit, `${labels.get(k) || v}, as typed`]),
      ['measurements', 'charted_depth_min', 'variable', 'm', 'Shallow limit of the charted depth area at the position, MLLW'], ['measurements', 'charted_depth_max', 'variable', 'm', 'Deep limit of the charted depth area at the position, MLLW']])]);
    const dates = [...T.events.map((r) => r.date_alaska), ...[T.track_points[0], T.track_points[T.track_points.length - 1]].filter(Boolean).map((p) => NAV.akDate(Date.parse(`${p.time_utc.replace(' ', 'T')}Z`)))].sort();
    const check = [], codeFor = new Map([...ops].map((o) => [o.id, codeOf(o)]));
    const twice = (list) => { const seen = new Set(); return [...new Set(list.filter((x) => seen.size === seen.add(x.toLowerCase()).size))]; };
    const some = (list) => list.slice(0, 4).join(', ') + (list.length > 4 ? ` and ${list.length - 4} more` : '');
    const same = twice(T.samples.map((x) => String(x.sample_id || '').trim()).filter(Boolean)), blank = [...new Set(T.samples.filter((x) => !String(x.sample_id || '').trim()).map((x) => codeFor.get(x.event_id)))];
    const wrong = T.samples.filter((x) => ['depth_m', 'replicate', 'volume_l'].some((k) => badNumber(k, x[k]))).map((x) => x.sample_id);
    const codes = twice([...codeFor.values()]);
    if (blank.length) check.push(`samples with no ID on ${some(blank)}`);
    if (same.length) check.push(`sample IDs used twice: ${some(same)}`);
    if (wrong.length) check.push(`depth, replicate or volume is not a number: ${some(wrong)}`);
    if (codes.length) check.push(`two devices logged a cast with the same code (the same cast twice?): ${some(codes)}`);
    if (open) check.push(`${open} entries were made while two transects were running, so they are linked to neither (was one not ended?)`);
    return { files, check, n: T.events.length + T.track_points.length, events: T.events.length, points: T.track_points.length, first: dates[0], last: dates[dates.length - 1] };
  }

  const oneDate = (date) => ({ from: NAV.akDayStart(date), to: NAV.akDayStart(NAV.addDays(date, 1)) });
  async function exportTables(date = null) {
    const at = Date.now(), { files, check, n, events, points, first, last } = await buildTables(date ? oneDate(date) : APP.range());
    if (!n) { APP.say('Nothing logged in the dates shown.', true); return; }
    const name = APP.exportName('tables', date || first, date || last, 'zip');
    APP.download(name, NAV.zip(files), 'application/zip');
    exported(at, date);
    if (check.length) APP.say(`Exported ${name}, but check: ${check.join('; ')}. Tap the entry in the log to correct it, then export again.`, true, 20000);
    else APP.say(`Exported ${events} events and ${points} track points to ${name}.`, false, 6000);
  }
  function exported(at, date) {
    if (!date && APP.coversNew(APP.state.oldestLog)) APP.saveSetting('csv_exported', String(at));
    APP.showExportState();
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
      if (rawTs < range.from || rawTs >= range.to) return;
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

  async function exportCSV() {
    const at = Date.now();
    const { csv, n, first, last } = await buildCSV(APP.range());
    if (!n) { APP.say('Nothing logged in the dates shown.', true); return null; }
    const name = APP.exportName('log', first, last, 'csv');
    APP.download(name, csv, 'text/csv');
    exported(at);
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
      box.append(button('Export', () => exportTables(d.date)));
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
    $('#mc-counts').textContent = `${st.ops.length} operations, ${st.events.length} entries, ${st.samples.filter((s) => !s.deleted).length} samples, ${st.refs.length} imported positions.`;
    $('#mc-input').value = ''; $('#mc-confirm').disabled = true; $('#mc-result').textContent = '';
    $('#m-clear').classList.remove('hidden');
  }
  async function doClear() {
    $('#mc-confirm').disabled = true;
    BACKUP.newSeries();            // the automatic backup file so far is kept, not replaced by an empty log
    for (const s of ['ops', 'events', 'samples', 'ref_points']) await DB.clear(s);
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
      else if (f && age < GPS.STALE_MS) line = `This device's location is too rough to use (±${Math.round(f.acc)} m). Entries are timed only.`;
      else if (f) line = `GPS LOST ${Math.round(age / 1000)} s ago. Entries are timed only until it returns.`;
      else line = 'Position: none. Entries are still timed.';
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
      await DB.put('meta', { id: 'puck', port: GPS.serial() }).catch((err) => console.error(err));       // reopened by itself after a restart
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
    $('#l-tables').onclick = () => exportTables();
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

  return { shown, addNote, withName, OP_TYPES, buildCSV, buildFeedCSV, buildTables, _st: st };
})();
