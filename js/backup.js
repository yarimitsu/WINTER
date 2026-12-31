// backup.js - what joins several devices: who each device is, how far its clock is off,
// backup files (the Backup button, or by themselves into a folder), and merging them.

const BACKUP = (() => {
  const DATA = ['ops', 'events', 'ref_points', 'tracks', 'track_points', 'waypoints', 'tags', 'samples'];
  const CLOCK_EVERY_MS = 30 * 60000, CLOCK_RETRY_MS = 60000;
  const CLOCK_OK_MS = 1000;                 // smaller than this is within the error of a GPS puck's time
  const COMPLETE = 'winter_backup.json';    // in a backup zip: everything, for merging
  const SEND_MAX = 10;                      // files Android takes in one share
  const SOON_MS = 20000, TRACK_MS = 5 * 60000;     // a new entry is in the folder within 20 s, track points within 5 min

  let cfg = null, dir = null, dirState = 'off';    // off | ask | on | failed
  let error = '', timer = null, due = Infinity, writing = null;
  const listeners = [];
  const tell = () => { for (const fn of listeners) fn(); };
  const supported = () => 'showDirectoryPicker' in window;

  // ---------- devices ----------
  // One row per device in the meta store: {id: 'device_<id>', device_id, label, clock: [{at, off, how}]}
  const nameOf = (d, id) => (d && d.label) || id;
  async function devices() {
    return new Map((await DB.getAll('meta')).filter((m) => m.id.startsWith('device_')).map((d) => [d.device_id, d]));
  }
  async function updateOwn(change) {
    const id = `device_${cfg.device_id}`;
    const d = (await DB.get('meta', id)) || { id, device_id: cfg.device_id, label: '', clock: [] };
    d.label = cfg.device_label;
    if (change) change(d);
    await DB.put('meta', d);
  }

  // ---------- clocks ----------
  // off = this device's clock minus true time, in ms. From the website's own clock when
  // there is internet; a GPS puck gives it all the time (see clockTable). A web page cannot
  // set the device's clock, so times are kept as recorded and corrected when exported.
  //
  // The website gives whole seconds, so each answer only says the error lies in a range of a
  // second or so. Several answers at different moments narrow it to a few tenths.
  async function measureClock() {
    let lo = -Infinity, hi = Infinity, good = 0;
    for (let i = 0; i < 9 && !(good >= 4 && hi - lo < 400); i++) {
      if (i) await new Promise((r) => { setTimeout(r, 230); });
      const t0 = Date.now(), p0 = performance.now();
      const r = await fetch(`index.html?clock=${t0}-${i}`, { method: 'HEAD', cache: 'no-store' });
      const t1 = t0 + performance.now() - p0, server = Date.parse(r.headers.get('date'));
      if (!r.ok || !Number.isFinite(server) || Number(r.headers.get('age')) > 0 || t1 - t0 > 4000) continue;
      const a = t0 - server - 1000, b = t1 - server;
      if (Math.max(lo, a) > Math.min(hi, b)) { lo = a; hi = b; good = 1; continue; }      // the clock was changed meanwhile: start again
      lo = Math.max(lo, a); hi = Math.min(hi, b); good++;
    }
    return good >= 2 ? Math.round((lo + hi) / 2) : null;
  }
  // Runs by itself while online, and from Sync time in Options. Resolves to the error in ms, or null.
  let clockTimer = null, checking = null;
  function checkClock() {
    if (checking) return checking;
    clearTimeout(clockTimer);
    checking = (async () => {
      if (location.protocol === 'file:' || !navigator.onLine) return null;
      const off = await measureClock();
      if (off !== null) await updateOwn((d) => { d.clock = [...d.clock, { at: Date.now(), off, how: 'internet' }].slice(-10000); });      // enough for several surveys
      return off;
    })().catch(() => null).then((off) => {
      checking = null;
      clockTimer = setTimeout(checkClock, off === null ? CLOCK_RETRY_MS : CLOCK_EVERY_MS);
      tell();
      return off;
    });
    return checking;
  }

  // Map device id -> function(ts) giving the nearest clock check as [when, error in ms]
  function clockTable(devs, timed) {
    const raw = new Map();
    const add = (id, ts, off) => { if (!raw.has(id)) raw.set(id, []); raw.get(id).push([ts, off]); };
    for (const d of devs.values()) for (const c of d.clock || []) add(d.device_id, c.at, c.off);
    // Serial GPS time against the device's: the median of each 10 minutes
    const bins = new Map();
    for (const p of timed) {
      if (!p.gps_time) continue;
      const k = `${p.device_id}|${Math.floor(p.ts / 600000)}`;
      if (!bins.has(k)) bins.set(k, []);
      bins.get(k).push([p.ts, p.ts - p.gps_time]);
    }
    for (const [k, v] of bins) { v.sort((a, b) => a[1] - b[1]); const m = v[v.length >> 1]; add(k.split('|')[0], m[0], m[1]); }
    const out = new Map();
    for (const [id, list] of raw) {
      list.sort((a, b) => a[0] - b[0]);
      out.set(id, (ts) => {
        let lo = 0, hi = list.length - 1;
        while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (list[mid][0] <= ts) lo = mid; else hi = mid; }
        return Math.abs(list[lo][0] - ts) <= Math.abs(list[hi][0] - ts) ? list[lo] : list[hi];
      });
    }
    return {
      errorAt: (id, ts) => (out.has(id) ? out.get(id)(ts)[1] : null),       // null: never checked
      checkedAt: (id, ts) => (out.has(id) ? out.get(id)(ts)[0] : null),
      trueTime: (id, ts) => { const e = out.has(id) ? out.get(id)(ts)[1] : 0; return Math.abs(e) > CLOCK_OK_MS ? ts - e : ts; },
    };
  }

  // ---------- days ----------
  // Everything belongs to one Alaska date: an operation to the date it started, the rest to the
  // date it was made. What has changed in a date since it was last saved is told by its mark.
  const WHEN = { ops: (r) => r.start_ts, events: (r) => r.ts, waypoints: (r) => r.created, tracks: (r) => (r.imported ? null : r.start_ts), ref_points: (r) => r.ts, samples: (r, ops) => (ops.get(r.op_id) || { start_ts: r.ts }).start_ts };
  // A sample goes with its cast, also when the time of the cast is corrected to another date
  const opsById = async () => new Map((await DB.getAll('ops')).map((o) => [o.id, o]));
  const counted = new Map();                // `device|date` -> points; only for dates that are over
  async function days() {
    const out = new Map(), closed = NAV.addDays(NAV.akDate(Date.now()), -1);
    const day = (date) => { if (!out.has(date)) out.set(date, { date, entries: 0, points: 0, own: 0, hash: 0 }); return out.get(date); };
    const removed = [], ops = await opsById();
    for (const [s, when] of Object.entries(WHEN)) {
      let lastTs = null, lastDate = null;
      for (const r of await DB.getAll(s)) {
        const ts = when(r, ops);
        if (!Number.isFinite(ts)) continue;
        if (ts !== lastTs) { lastTs = ts; lastDate = NAV.akDate(ts); }
        const d = day(lastDate);
        d.hash = (Math.imul(d.hash, 31) + ((r.modified || 1) % 2147483647) + (r.deleted ? 1000003 : 0)) | 0;
        if (!r.deleted && !['tracks', 'ref_points', 'samples'].includes(s)) d.entries++;
        if (r.deleted && s === 'tracks') removed.push([d, r.id]);
      }
    }
    for (const dev of await DB.pointDevices()) {
      for (let p = await DB.firstPoint(dev); p;) {
        const date = NAV.akDate(p.ts), next = NAV.akDayStart(NAV.addDays(date, 1)), key = `${dev}|${date}`;
        const n = counted.get(key) ?? await DB.countPoints(dev, NAV.akDayStart(date), next);
        if (date < closed) counted.set(key, n);
        const d = day(date);
        d.points += n;
        if (dev === cfg.device_id) d.own = n;
        p = await DB.firstPoint(dev, next);
      }
    }
    for (const [d, id] of removed) d.points = Math.max(0, d.points - (await DB.pointsOf(id)).length);
    for (const d of out.values()) d.mark = `${cfg.device_label}|${d.hash}|${d.own}`;
    return [...out.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  }
  // Which dates are saved, as {date: mark}: 'folder' (laptops) or 'sent' (tablet)
  const marks = (kind) => { try { return JSON.parse(APP.setting(`days_${kind}`, '{}')); } catch (_) { return {}; } };
  const cleared = (kind) => { try { return JSON.parse(APP.setting(`days_cleared_${kind}`, '[]')); } catch (_) { return []; } };
  function setMark(kind, date, mark) {
    APP.saveSetting(`days_${kind}`, JSON.stringify({ ...marks(kind), [date]: mark }));
    if (cleared(kind).includes(date)) APP.saveSetting(`days_cleared_${kind}`, JSON.stringify(cleared(kind).filter((d) => d !== date)));
  }
  // The dates to save again. Also one left with nothing, its only entry corrected to another date:
  // its file would go on holding the entry with the old time. Not those emptied by Clear log.
  async function unsaved(kind) {
    const done = marks(kind), list = await days(), here = new Set(list.map((d) => d.date)), gone = cleared(kind);
    const emptied = Object.keys(done).filter((date) => !here.has(date) && done[date] !== 'empty' && !gone.includes(date));
    return [...list.filter((d) => d.mark !== done[d.date]), ...emptied.map((date) => ({ date, mark: 'empty' }))];
  }

  // ---------- backup files ----------
  // Everything on this device; or one date, for the shared folder: all the entries of that date
  // (small; edits of other devices' entries travel this way), and the track points recorded here.
  async function build(date = null) {
    const data = { app: 'WINTER', kind: 'backup', version: 2, exported_utc: new Date().toISOString(), device_id: cfg.device_id,
      logger: cfg.device_label || cfg.device_id, devices: [...(await devices()).values()], stores: {} };
    if (!date) {
      for (const s of DATA) data.stores[s] = await DB.getAll(s);
      return data;
    }
    data.date = date;
    const from = NAV.akDayStart(date), to = NAV.akDayStart(NAV.addDays(date, 1)), on = (ts) => ts >= from && ts < to;
    data.stores.tags = await DB.getAll('tags');
    data.stores.track_points = await DB.pointsBetween(from, to, [cfg.device_id]);
    const ops = await opsById(), used = new Set(data.stores.track_points.map((p) => p.track_id));
    for (const [s, when] of Object.entries(WHEN)) data.stores[s] = (await DB.getAll(s)).filter((r) => on(when(r, ops)) || (s === 'tracks' && used.has(r.id)));
    // the clock checks of that date, and the one before and after it
    data.devices = data.devices.map((d) => {
      const c = d.clock || [], a = c.findIndex((x) => x.at >= from), b = c.findIndex((x) => x.at >= to);
      return { ...d, clock: c.slice(Math.max(0, (a < 0 ? c.length : a) - 1), b < 0 ? c.length : b + 1) };
    });
    return data;
  }
  const fileName = (date, ext) => `${date}_winter_${safe(cfg.device_label || 'device')}_${cfg.device_id}${APP.setting('backup_series', '')}.${ext}`;
  const safe = (s) => String(s).replace(/\W+/g, '-');
  const saved = (at) => { APP.saveSetting('backed_up', String(at)); APP.showLastBackup(); tell(); };

  // The Backup button: one zip with everything on this device, whatever dates are shown. The tables
  // (CSV) are for analysis, the GPX for other programs, and the complete copy for merging. That one
  // matters most, so a fault in making the others is reported but does not stop it.
  async function makeZip() {
    const at = Date.now(), data = await build(), files = [], wrong = [];
    try { const t = await LOG.buildTables(); files.push(...t.files); wrong.push(...t.check); } catch (err) { console.error(err); wrong.push(`the tables could not be made (${err.message})`); }
    try { files.push(['waypoints_tracks.gpx', await APP.buildGPX()]); } catch (err) { console.error(err); wrong.push(`the GPX could not be made (${err.message})`); }
    files.push([COMPLETE, JSON.stringify(data)]);
    return { at, bytes: NAV.zip(files), logger: data.logger, wrong };
  }
  function report(where, wrong) {
    if (wrong.length) APP.say(`${where}. To check: ${wrong.join('; ')}. Tap an entry in the log to correct it, then tap Backup again.`, true, 20000);
    else APP.say(where, false, 8000);
  }
  const notReady = () => { if (LOG._st.ready) return false; APP.say('Still opening. Try again in a moment.', true); return true; };

  // To Downloads: the Backup button below the map, and any device with no shared folder
  async function download(problem = '') {
    if (notReady()) return null;
    APP.say('Making the backup\u2026', false, 60000);
    try {
      const z = await makeZip(), name = `winter_backup_${safe(z.logger)}_${APP.stamp()}.zip`;
      APP.download(name, z.bytes, 'application/zip');
      saved(z.at);
      if (problem) APP.say(`${problem} Backup saved to Downloads instead: ${name}`, true, 20000);
      else report(`Backup saved to Downloads: ${name}`, z.wrong);
      return name;
    } catch (err) { APP.say(`Backup FAILED: ${err.message}. Everything is still saved on this device.`, true, 20000); throw err; }
  }

  // The Backup button of the Log tab: into the shared folder where one was chosen on this device, else
  // to Downloads. The zip there is replaced each time, one per device. Merging does not read it (its name
  // is not one mergeFolder takes): the files per date, brought up to date first, hold the same.
  async function save() {
    if (!dir) return download();
    if (notReady()) return null;
    try {
      if ((await permission(true)) !== 'granted') throw new Error('the browser was not allowed to use it');     // first, while the tap still counts
      dirState = 'on';
      APP.say('Making the backup\u2026', false, 60000);
      if (writing) await writing;
      if (!(await write())) throw new Error(error || 'it could not be written');
      const z = await makeZip(), name = `winter_everything_${safe(z.logger)}_${cfg.device_id}${APP.setting('backup_series', '')}.zip`;
      await put(name, z.bytes, z.bytes.length);
      saved(z.at);
      report(`Backup saved to the folder "${dir.name}": ${name}`, z.wrong);
      return name;
    } catch (err) {
      console.warn(err);
      return download(`The folder "${dir.name}" could not be used: ${err.message}.`);
    }
  }

  // Tablet: hand files to another app (OneDrive, Drive, email), one per date. Android passes on
  // only some kinds of file, .txt among them. Without a date: every date with something new
  // since it was last sent, so a day with no internet goes with the next.
  const canSend = () => !!navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.txt', { type: 'text/plain' })] });
  async function send(date = null) {
    const at = Date.now();
    const todo = date ? (await days()).filter((d) => d.date === date) : await unsaved('sent');
    if (!todo.length) { APP.say('Everything has been sent already. To send a date again, tap Send beside it in the Log tab.', false, 8000); return; }
    const batch = todo.slice(0, SEND_MAX), files = [];
    for (const d of batch) files.push(new File([JSON.stringify(await build(d.date))], fileName(d.date, 'txt'), { type: 'text/plain' }));
    try { await navigator.share({ files, title: batch.length === 1 ? files[0].name : `WINTER, ${batch.length} days` }); } catch (err) {
      if (err.name !== 'AbortError') APP.say(`Could not send: ${err.message}. Use Backup instead.`, true, 8000);
      return;
    }
    for (const d of batch) setMark('sent', d.date, d.mark);
    const left = todo.length - batch.length;
    if (!date && !left) saved(at); else tell();
    const size = files.reduce((n, f) => n + f.size, 0) / 1e6;
    APP.say(`Sent ${batch.map((d) => d.date).join(', ')} (${size.toFixed(1)} MB). Check that ${batch.length === 1 ? 'it' : 'they'} arrived in the shared folder.${left ? ` ${left} more days to send: tap Send again.` : ''}`, false, 8000);
  }

  // Into the folder: one file per device per date. A date's file is written again only when
  // something of that date has changed, so finished days and earlier surveys are left alone. The
  // browser writes to a temporary file and swaps it in on close(), so a crash cannot leave half a file.
  async function put(name, what, size) {
    const file = await dir.getFileHandle(name, { create: true });
    const w = await file.createWritable();
    await w.write(what);
    await w.close();
    if ((await file.getFile()).size < size) throw new Error('the file is incomplete');
  }
  function write() {
    if (writing) return writing;
    writing = (async () => {
      const at = Date.now(), todo = await unsaved('folder');
      for (const d of todo) {
        const text = JSON.stringify(await build(d.date));
        await put(fileName(d.date, 'json'), text, text.length);
        setMark('folder', d.date, d.mark);
      }
      dirState = 'on'; error = '';
      saved(at);
      return todo.map((d) => d.date);
    })().catch(async (err) => {
      error = err.message;
      dirState = (await permission(false)) === 'granted' ? 'failed' : 'ask';
      APP.say(`Automatic backup FAILED: ${err.message}. Entries are still saved on this device.`, true, 8000);
      schedule(TRACK_MS);
      tell();
      return null;
    }).finally(() => { writing = null; });
    return writing;
  }
  function schedule(ms) {
    if (!dir || dirState === 'ask') return;
    const t = Date.now() + ms;
    if (timer && due <= t) return;
    clearTimeout(timer);
    due = t;
    timer = setTimeout(() => { timer = null; write(); }, ms);
  }
  const permission = (ask) => (dir && dir.queryPermission ? (ask ? dir.requestPermission({ mode: 'readwrite' }) : dir.queryPermission({ mode: 'readwrite' })) : Promise.resolve('granted'));

  async function use(handle) {
    dir = handle; dirState = 'on';
    APP.saveSetting('days_folder', '{}');          // a new folder gets everything
    await DB.put('meta', { id: 'backup_dir', handle });
    return write();
  }
  // From a tap: choose the folder, or give permission again after a restart
  async function chooseFolder(again) {
    try {
      if (dir && dirState === 'ask' && !again) {
        if ((await permission(true)) !== 'granted') return;
        dirState = 'on';
        await write();
      } else await use(await window.showDirectoryPicker({ id: 'winter-backup', mode: 'readwrite' }));
      if (dirState === 'on') APP.say(`This device now saves to the folder "${dir.name}".`, false, 6000);
    } catch (err) { if (err.name !== 'AbortError') APP.say(`That folder cannot be used: ${err.message}`, true, 8000); }
    tell();
  }

  // ---------- merging ----------
  // The other devices' files in the shared folder, leaving out those merged before and not
  // changed since. One that is damaged or still arriving is skipped and named, for next time.
  async function mergeFolder() {
    if (dirState === 'ask' && (await permission(true)) !== 'granted') return null;
    let seen = {};
    try { seen = JSON.parse(APP.setting('merged_files', '{}')); } catch (_) { /* none */ }
    const total = { added: 0, updated: 0, from: [], skipped: [] };
    for await (const [name, h] of dir.entries()) {
      if (h.kind !== 'file' || !/^(\d{4}-\d\d-\d\d_)?winter_.*\.(json|txt)$|^winter_backup_.*\.zip$/.test(name) || name.includes(`_${cfg.device_id}`)) continue;
      try {
        const file = await h.getFile(), mark = `${file.size}|${file.lastModified}`;
        if (seen[name] === mark) continue;
        const n = await merge([file]);
        total.added += n.added; total.updated += n.updated; total.from.push(name);
        seen[name] = mark;
      } catch (_) { total.skipped.push(name); }
    }
    APP.saveSetting('merged_files', JSON.stringify(seen));
    if (dirState !== 'on') { dirState = 'on'; schedule(0); }
    return total;
  }

  // A backup is a zip with the complete copy in it; the files of the shared folder are that copy itself
  async function textOf(file) {
    const b = new Uint8Array(await file.arrayBuffer());
    return b[0] === 0x50 && b[1] === 0x4B ? NAV.unzip(b, COMPLETE) : new TextDecoder().decode(b);
  }
  async function merge(files) {
    const total = { added: 0, updated: 0, from: [] };
    // Read every file before changing anything: one cut short (a USB stick pulled out early) stops the whole merge
    const read = [];
    for (const file of files) {
      let data;
      try { data = JSON.parse(await textOf(file)); } catch (_) { throw new Error(`${file.name} is damaged or incomplete (${file.size} bytes). Copy it again`); }
      if (!data || data.app !== 'WINTER' || !data.stores) throw new Error(`${file.name} is not a WINTER backup file`);
      read.push([file, data]);
    }
    for (const [file, data] of read) {
      const have = await devices();
      // Backups made before devices were listed: names are on the entries
      const theirs = data.devices || [...new Map([...(data.stores.ops || []), ...(data.stores.events || [])]
        .map((r) => [r.device_id, { id: `device_${r.device_id}`, device_id: r.device_id, label: r.logger, clock: [] }])).values()];
      for (const d of theirs) {
        const old = have.get(d.device_id);
        const clock = [...new Map([...((old && old.clock) || []), ...(d.clock || [])].map((c) => [c.at, c])).values()].sort((a, b) => a.at - b.at);
        const label = d.device_id === cfg.device_id ? cfg.device_label : (data.device_id === d.device_id && d.label) || (old && old.label) || d.label;
        await DB.put('meta', { id: d.id, device_id: d.device_id, label, clock });
      }
      for (const s of DATA) {
        let recs = data.stores[s];
        if (!Array.isArray(recs)) continue;
        if (s === 'tags') { const labels = new Set((await DB.getAll('tags')).map((t) => t.label)); recs = recs.filter((t) => !labels.has(t.label)); }
        const n = await DB.merge(s, recs);
        if (s !== 'tags') { total.added += n.added; total.updated += n.updated; }
      }
      total.from.push(data.logger || file.name);
    }
    counted.clear();
    return total;
  }

  // ---------- setup ----------
  async function init(config) {
    cfg = config;
    await updateOwn();
    const row = await DB.get('meta', 'backup_dir');
    if (row) {
      dir = row.handle;
      dirState = (await permission(false).catch(() => 'prompt')) === 'granted' ? 'on' : 'ask';
      schedule(SOON_MS);
    }
    DB.onChange((store) => { if (store === 'track_points') schedule(TRACK_MS); else if (store !== 'meta' && store !== 'tags') schedule(SOON_MS); });
    checkClock();
    window.addEventListener('online', checkClock);
    tell();
  }
  // Before the log is cleared: keep the file so far and start another
  function newSeries() {
    for (const kind of ['folder', 'sent']) APP.saveSetting(`days_cleared_${kind}`, JSON.stringify(Object.keys(marks(kind))));
    APP.saveSetting('backup_series', `_${NAV.fmtAK(Date.now()).slice(11, 19).replace(/:/g, '')}`);
  }

  return { CLOCK_OK_MS, init, devices, nameOf, updateOwn, checkClock, clockTable, days, marks, build, download, save, canSend, send, chooseFolder, merge, mergeFolder, supported, newSeries, write,
    state: () => ({ dir: dir && dir.name, dirState, error }), onChange: (fn) => listeners.push(fn), _use: use };
})();
