// Three devices on one boat, in headless Chrome:  node tests/test_devices.js
// A tablet with its own GPS, a laptop with none, and a laptop with a USB GPS puck and a clock
// 90 s fast. The two GPSs disagree. The two devices with GPS are killed
// (as in a crash) while recording and reopened. Then the website is switched off: backups,
// merging and exports are done with no connection, with real files through the real buttons.
const { serve, launch, click, text, sleep, SHOTS } = require('./test_browser.js');
const { NAV } = require('../js/nav.js');
const fs = require('fs'), os = require('os'), path = require('path');
let passed = 0, failed = 0;
const ok = (name, cond, got) => { if (cond) passed++; else failed++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : JSON.stringify(got)); };
const FAST = 90000;
// Stands in for navigator.serial: a puck sending one RMC sentence a second
const FAKE_SERIAL = `{
  const nmea = (off) => { const t = new Date(Date.now() - ${FAST}), p2 = (n) => String(n).padStart(2, '0'), m = (0.0508 + off + (t / 1000 % 600) * 0.00003) * 60;      // 6 kn north, 28 m west of the tablet
    const s = 'GPRMC,' + p2(t.getUTCHours()) + p2(t.getUTCMinutes()) + p2(t.getUTCSeconds()) + '.' + String(t.getUTCMilliseconds()).padStart(3, '0') + ',A,60' + m.toFixed(5).padStart(8, '0') + ',N,15224.03000,W,6.5,000.0,'
      + p2(t.getUTCDate()) + p2(t.getUTCMonth() + 1) + p2(t.getUTCFullYear() % 100) + ',,';
    return '$' + s + '*' + [...s].reduce((x, c) => x ^ c.charCodeAt(0), 0).toString(16).toUpperCase().padStart(2, '0') + '\\r\\n'; };
  class Port { constructor(pid, off) { this.pid = pid; this.off = off; }
    getInfo() { return { usbVendorId: 5, usbProductId: this.pid }; }
    async open() { if (this.timer) throw new Error('already open'); const e = new TextEncoder();
      this.readable = new ReadableStream({ start: (c) => { this.timer = setInterval(() => { if (true) c.enqueue(e.encode(nmea(this.off))); }, 1000); }, cancel: () => { clearInterval(this.timer); this.timer = null; } }); }
    async close() { clearInterval(this.timer); this.timer = null; } }
  const ports = [new Port(1, 0)];
  Object.defineProperty(navigator, 'serial', { value: { requestPort: async () => ports[0], getPorts: async () => ports } });
}`;
const ready = 'APP.state.cfg && LOG._st.ready';

(async () => {
  const srv = await serve(), port = srv.address().port;
  const dirs = [0, 1, 2].map(() => fs.mkdtempSync(path.join(os.tmpdir(), 'winter_dev_')));
  let [tab, lap, fast] = await Promise.all(dirs.map((d, i) => launch(port, d, i > 0)));
  const all = () => [tab, lap, fast];
  const shift = (b) => b.send('Page.addScriptToEvaluateOnNewDocument', { source: `{ const D = Date, now = D.now.bind(D);
    window.Date = class extends D { constructor(...a) { super(...(a.length ? a : [now() + ${FAST}])); } static now() { return now() + ${FAST}; } }; }` })
    .then(() => b.send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_SERIAL }));
  const open = async (b) => { await b.go(`${b.origin}/index.html`); return b.waitFor(ready, 60000); };
  const name = (b, n) => b.evaluate(`(async () => { APP.state.cfg.device_label = '${n}'; await DB.put('meta', APP.state.cfg); await BACKUP.updateOwn(); })().then(() => true)`);
  const tag = (b, t, note) => b.evaluate(`(async () => { [...document.querySelectorAll('#l-tags button')].find(x => x.textContent === '${t}').click(); })().then(() => true)`)
    .then(() => b.waitFor("!document.querySelector('#m-entry').classList.contains('hidden')"))
    .then(() => b.evaluate(`document.querySelector('#me-notes').value = '${note}'; document.querySelector('#me-save').click(); true`)).then(() => sleep(300));
  const n = (b, store) => b.evaluate(`DB.getAll('${store}').then(r => r.length)`);
  const backup = (b) => b.evaluate('BACKUP.build().then(d => JSON.stringify(d))');
  const merge = (b, ...texts) => b.evaluate(`BACKUP.merge(${JSON.stringify(texts)}.map((t, i) => new File([t], i + '.json')))`);
  // The rows of events.csv and track_points.csv, each with the name of its device
  const tables = async (b) => { const f = Object.fromEntries(await b.evaluate('LOG.buildTables().then(r => r.files)'));
    const T = Object.fromEntries(['devices', 'events', 'tracks', 'track_points'].map((t) => { const l = f[`${t}.csv`].trim().split('\r\n').map((x) => x.split(',')); return [t, l.slice(1).map((r) => Object.fromEntries(l[0].map((h, i) => [h.replace(/^\ufeff/, ''), r[i]])))]; }));
    const names = new Map(T.devices.map((d) => [d.device_id, d.device_name])), of = new Map(T.tracks.map((t) => [t.track_id, t.device_id]));
    return { events: T.events.map((r) => ({ ...r, device: names.get(r.device_id) })), points: T.track_points.map((r) => ({ ...r, device: names.get(of.get(r.track_id)) })) }; };
  try {
    await shift(fast);
    await tab.gps(60.05, -152.40); await fast.gps(60.3, -152.0, 60); await lap.gps(60.3, -152.0, 60);      // Windows' own guess: far off
    ok('three devices open', (await Promise.all(all().map(open))).every(Boolean));
    await Promise.all([name(tab, 'Tablet'), name(lap, 'Laptop 1'), name(fast, 'Laptop 2')]);
    ok('clock checked against the website', await tab.waitFor("BACKUP.devices().then(d => [...d.values()][0].clock.length > 0)", 75000));
    await fast.waitFor("BACKUP.devices().then(d => [...d.values()][0].clock.length > 0)", 75000);
    const off = await fast.evaluate("BACKUP.devices().then(d => [...d.values()][0].clock[0].off)");
    ok('fast clock measured to 0.7 s', Math.abs(off - FAST) < 700, off);
    await fast.evaluate(click('#o-clock'));
    ok('Sync time in Options says so', await fast.waitFor("/clock is (89|90)\\.\\d s fast/.test(document.querySelector('#o-clock-info').textContent) && document.querySelector('#alert').textContent === 'Time synced.'", 15000), await fast.evaluate(text('#o-clock-info')));

    await fast.evaluate(click('#l-gps'));
    ok('puck connected and in use', await fast.waitFor("APP.state.fix && APP.state.fix.source === 'serial'", 25000), await fast.evaluate('APP.state.fix'));
    await lap.evaluate("startGPS(); true");
    ok('laptop without a puck: its own location is shown but marked', await lap.waitFor("document.querySelector('#r-src').textContent.includes('not recorded')", 25000));
    await lap.evaluate('startTrack().then(() => true)');
    ok('and no track is started', !(await lap.evaluate('APP.isRecording()')));

    // ---------- tracks on two devices, entries on all three ----------
    await Promise.all([tab, fast].map((b) => b.evaluate('startTrack().then(() => true)')));
    for (let i = 0; i < 4; i++) { await tab.gps(60.05 + i * 0.0004, -152.40); await sleep(5400); }
    await tag(tab, 'Beluga', 'from tablet');
    // the captain, from the map: a note and a waypoint
    await tab.evaluate("document.querySelector('#tabs button[data-tab=nav]').click(); document.querySelector('#b-note').click(); true");
    await tab.waitFor("!document.querySelector('#m-entry').classList.contains('hidden')");
    await tab.evaluate("document.querySelector('#me-notes').value = 'captain note'; document.querySelector('#me-save').click(); document.querySelector('#b-mark').click(); document.querySelector('#e-name').value = 'Good anchorage'; document.querySelector('#e-save').click(); true");
    ok('tablet: note with a position, and a waypoint', await tab.waitFor("LOG._st.events.some(e => e.notes === 'captain note' && e.lat !== null) && APP.state.waypoints.length === 1", 8000));
    await tag(lap, 'Ice', 'from laptop 1');
    await lap.evaluate("(async () => { await DB.put('samples', { id: 'smp1', device_id: APP.state.cfg.device_id, op_id: 'none', ts: Date.now(), n: 1, sample_id: 'S1' }); })().then(() => true)");
    await tag(fast, 'Birds', 'from laptop 2');
    await lap.evaluate("document.querySelector('#l-start .op-CTD').click(); document.querySelector('#l-start .op-CTD').click(); true");   // a double tap
    ok('double tap: two numbered casts, not two of the same', await lap.waitFor("LOG._st.ops.map(o => o.label).sort().join() === 'CTD 1,CTD 2'"), await lap.evaluate('LOG._st.ops.map(o => o.label)'));
    ok('laptop without GPS: entry timed, no position', await lap.evaluate("LOG._st.events[0].lat === null"));

    // a note half typed when the power goes
    await fast.evaluate("[...document.querySelectorAll('#l-tags button')].find(x => x.textContent === 'Weather').click(); true");
    await fast.waitFor("!document.querySelector('#m-entry').classList.contains('hidden')");
    await fast.evaluate("(() => { const i = document.querySelector('#me-notes'); i.value = 'wind NE 25 and'; i.dispatchEvent(new Event('input')); return true; })()");
    await sleep(700);

    // ---------- crash ----------
    const before = await Promise.all([tab, fast].map(async (b) => [await n(b, 'track_points'), await n(b, 'events')]));
    for (const b of [tab, fast]) { const gone = new Promise((r) => b.chrome.on('exit', r)); b.chrome.kill('SIGKILL'); await gone; }
    await sleep(1500);
    [tab, fast] = await Promise.all([launch(port, dirs[0]), launch(port, dirs[2], true)]);
    await shift(fast);
    await tab.gps(60.0516, -152.40);
    ok('both reopen after being killed', (await Promise.all([open(tab), open(fast)])).every(Boolean));
    const after = await Promise.all([tab, fast].map(async (b) => [await n(b, 'track_points'), await n(b, 'events')]));
    ok('every track point and entry survived', before.every((x, i) => x[0] >= 3 && after[i][0] >= x[0] && after[i][1] === x[1]), { before, after });
    ok('both still recording the same track', (await Promise.all([tab, fast].map((b) => b.evaluate("APP.isRecording() && DB.getAll('tracks').then(t => t.length === 1 && !t[0].end_ts)")))).every(Boolean));
    ok('the half-typed note survived', await fast.evaluate("LOG._st.events.some(e => e.label === 'Weather' && e.notes === 'wind NE 25 and')"), await fast.evaluate('LOG._st.events'));

    ok('after the crash the puck reconnects by itself', await fast.waitFor("APP.state.fix && APP.state.fix.source === 'serial'", 25000));
    const lats = await fast.evaluate("DB.getAll('track_points').then(ps => ps.map(p => [p.feed, p.lon]))");
    ok('only puck positions in the laptop track', lats.length >= 3 && lats.every(([f, y]) => f === 'GPS puck' && Math.abs(y + 152.4005) < 1e-5), lats);

    // ---------- no connection from here on ----------
    ok('app saved on every device', (await Promise.all(all().map((b) => b.waitFor("navigator.serviceWorker.ready.then(() => caches.match('js/log.js')).then(r => !!r)", 60000)))).every(Boolean));
    srv.close(); srv.closeAllConnections();
    await lap.evaluate(click('#o-clock'));
    ok('Sync time with no internet says it failed, and keeps the last one', await lap.waitFor("document.querySelector('#alert').textContent.startsWith('Time NOT synced') && document.querySelector('#o-clock-info').textContent.startsWith('Synced')", 15000));
    ok('the website is off', await lap.evaluate("fetch('index.html?x', { method: 'HEAD' }).then(() => false, () => true)"));

    // ---------- merge ----------
    const old = await backup(tab);
    await tab.evaluate("(async () => { const e = LOG._st.events.find(e => e.label === 'Beluga'); e.notes = 'edited later'; await DB.put('events', e); })().then(() => true)");
    await merge(tab, old);
    ok('an older backup does not undo a later edit', await tab.evaluate("DB.getAll('events').then(e => e.find(x => x.label === 'Beluga').notes === 'edited later')"));
    // Stop recording, tap Backup on both, carry the files over, pick both in Merge backups
    await Promise.all([tab, fast].map((b) => b.evaluate('stopTrack().then(() => true)')));
    const stick = fs.mkdtempSync(path.join(os.tmpdir(), 'winter_stick_'));
    for (const b of [tab, fast]) { await b.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: stick }); await b.evaluate(click(b === tab ? '#b-backup' : '#l-backup')); }
    // Chrome holds the name with an empty file while it writes
    const whole1 = (f) => { try { JSON.parse(NAV.unzip(fs.readFileSync(f), 'winter_backup.json')); return true; } catch (_) { return false; } };
    const files = () => fs.readdirSync(stick).filter((f) => f.endsWith('.zip')).map((f) => path.join(stick, f)).filter(whole1);
    for (let i = 0; i < 50 && files().length < 2; i++) await sleep(200);
    ok('offline: backup files written', files().length === 2, files());
    const doc = await lap.send('DOM.getDocument'), input = await lap.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#l-json-file' });
    const cut = await lap.evaluate(`(async () => { const n = (await DB.getAll('events')).length, d = Uint8Array.from(atob('${fs.readFileSync(files()[0]).toString('base64')}'), (c) => c.charCodeAt(0));
      const err = await BACKUP.merge([new File([d], 'good.zip'), new File([d.slice(0, d.length / 2)], 'cut.zip')]).then(() => '', (e) => e.message);
      const other = await BACKUP.merge([new File([NAV.zip([['events.csv', 'x']])], 'other.zip')]).then(() => '', (e) => e.message);
      return [err, (await DB.getAll('events')).length - n, other]; })()`);
    ok('a damaged file is named, and nothing is half merged', cut[0].startsWith('cut.zip is damaged') && cut[1] === 0, cut);
    ok('another zip is refused', cut[2] === 'other.zip is not a WINTER backup file', cut);
    await lap.evaluate('window.beforeMerge = true');
    await lap.send('DOM.setFileInputFiles', { nodeId: input.nodeId, files: files() });
    ok('offline: merged, and the app reopens by itself', await lap.waitFor(`!window.beforeMerge && ${ready}`, 30000), await lap.evaluate("document.querySelector('#alert').textContent"));
    const [bt, bf] = [await backup(tab), await backup(fast)];
    const m2 = await merge(lap, bt, bf);
    ok('merging again adds nothing', m2.added === 0 && m2.updated === 0, m2);
    const { events: rows, points } = await tables(lap);
    const count = (l) => points.filter((r) => r.device === l).length;
    const total = await Promise.all([tab, fast].map((b) => b.evaluate("DB.getAll('track_points').then(p => p.length)")));
    ok('track points keep their own device', count('Tablet') === total[0] && count('Laptop 2') === total[1] && count('Laptop 1') === 0, [count('Tablet'), count('Laptop 2'), total]);
    ok('entries from all three', ['from laptop 1', 'edited later', 'from laptop 2'].every((x) => rows.some((r) => r.notes === x)));
    const feedsIn = [...new Set(points.map((r) => `${r.device}: ${r.gps}`))].sort();
    ok('merged track points carry their GPS feed', feedsIn.join() === 'Laptop 2: GPS puck,Tablet: built-in GPS', feedsIn);
    ok('captain\'s note and waypoint are in the merged tables', rows.some((r) => r.device === 'Tablet' && r.event_type === 'note' && r.notes === 'captain note') && rows.some((r) => r.device === 'Tablet' && r.event_type === 'waypoint' && r.label === 'Good anchorage' && r.latitude.startsWith('60.0')));
    const ice = rows.find((r) => r.label === 'Ice'), birds = rows.find((r) => r.label === 'Birds'), bel = rows.find((r) => r.label === 'Beluga');
    ok('entry without GPS gets another device\'s track position', /^track-interp from (Tablet|Laptop 2)$/.test(ice.position_source) && Number(ice.latitude) > 60.049 && Number(ice.latitude) < 60.071, ice);
    const sec = (r) => Date.parse(r.time_utc.replace(' ', 'T') + 'Z') / 1000, kept = await lap.evaluate("DB.getAll('events').then(e => e.find(x => x.label === 'Birds'))");
    ok('fast clock kept as recorded, corrected in the tables', Math.abs(Number(birds.clock_error_s) - 90) < 2 && Math.abs(kept.ts / 1000 - sec(birds) - 90) < 3, [birds, kept.ts]);
    ok('entries line up in true order', sec(birds) - sec(bel) < 15 && rows.every((r, i) => !i || rows[i - 1].time_utc <= r.time_utc), [bel.time_utc, birds.time_utc]);
    ok('an entry keeps the GPS it was made with', kept.gps_feed === 'GPS puck' && birds.position_source === 'gps-serial', [kept.gps_feed, birds.position_source]);
    ok('laptop 1 did not start recording someone else\'s track', !(await lap.evaluate('APP.isRecording()')));

    // deleted here, then the other device's backup again
    await lap.evaluate("(async () => { const e = LOG._st.events.find(e => e.label === 'Birds'); await DB.markDeleted('events', e); })().then(() => true)");
    await merge(lap, bf);
    ok('a deleted entry does not come back', await lap.evaluate("DB.getLive('events').then(e => !e.some(x => x.label === 'Birds'))"));

    // Every device merges everyone's files: each then holds a complete, identical copy
    const every = await Promise.all(all().map(backup));
    await Promise.all(all().map((b) => merge(b, ...every)));
    const whole = await Promise.all(all().map((b) => b.evaluate(`(async () => { const out = {};
      for (const s of ['ops', 'events', 'tracks', 'track_points', 'waypoints', 'samples']) out[s] = (await DB.getAll(s)).map(r => [r.id, r.modified || 0, r.deleted || 0].join()).sort();
      return JSON.stringify(out); })()`)));
    ok('merged on all three: identical, complete copies', whole[0] === whole[1] && whole[1] === whole[2] && JSON.parse(whole[0]).events.length === 5 && JSON.parse(whole[0]).samples.length === 1, whole.map((w) => w.length));

    // ---------- automatic backup (a private folder stands in for the chosen one) ----------
    const read = `(async () => { const d = await navigator.storage.getDirectory(), out = []; for await (const [k, h] of d.entries()) if (k.endsWith('.json')) out.push([k, JSON.parse(await (await h.getFile()).text()).stores.events.length]); return out; })()`;
    const zipIn = "(async () => { const d = await navigator.storage.getDirectory(), out = []; for await (const [k, h] of d.entries()) if (k.endsWith('.zip')) out.push([k, NAV.unzip(new Uint8Array(await (await h.getFile()).arrayBuffer()), 'winter_backup.json').length]); return out; })()";
    const quiet = "document.querySelector('#l-nocopy').classList.contains('hidden')", said = (b, re) => b.waitFor(`${re}.test(document.querySelector('#alert').textContent)`, 15000);
    ok('no folder chosen: nothing at the top, Backup says Downloads', await lap.evaluate(`${quiet} && document.querySelector('#l-merge-folder').classList.contains('hidden') && document.querySelector('#l-backup-info').textContent.startsWith("Backup saves to this device's Downloads")`), await lap.evaluate(text('#l-backup-info')));
    const downs = fs.mkdtempSync(path.join(os.tmpdir(), 'winter_down_')), inDowns = () => fs.readdirSync(downs).filter((f) => f.endsWith('.zip')).length;
    await lap.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downs });
    await lap.evaluate(click('#l-backup'));
    ok('Log Backup with no folder goes to Downloads', await said(lap, '/^Backup saved to Downloads: winter_backup_/'), await lap.evaluate(text('#alert')));
    await lap.evaluate('navigator.storage.getDirectory().then(d => BACKUP._use(d)).then(() => true)');
    const f1 = await lap.evaluate(read);
    ok('folder chosen: Backup names it, and Merge is there', await lap.evaluate(`${quiet} && !document.querySelector('#l-merge-folder').classList.contains('hidden') && document.querySelector('#l-backup-info').textContent.startsWith('Backup saves to the shared folder')`), await lap.evaluate(text('#l-backup-info')));
    await sleep(500); const before1 = inDowns();
    for (let i = 0; i < 2; i++) { await lap.evaluate("document.querySelector('#alert').textContent = ''; true"); await lap.evaluate(click('#l-backup')); await said(lap, '/^Backup saved to the folder/'); }
    const z1 = await lap.evaluate(zipIn);
    ok('Log Backup goes to the folder, one zip per device', z1.length === 1 && /^winter_everything_Laptop-1_\w+\.zip$/.test(z1[0][0]) && z1[0][1] > 1000 && inDowns() === before1, [z1, before1, inDowns()]);
    await lap.evaluate("document.querySelector('#alert').textContent = ''; true"); await lap.evaluate(click('#b-backup'));
    ok('Backup below the map still goes to Downloads', await said(lap, '/^Backup saved to Downloads: winter_backup_/'), await lap.evaluate(text('#alert')));
    // the folder is gone (moved, or OneDrive signed out)
    await lap.evaluate("window.realGet = FileSystemDirectoryHandle.prototype.getFileHandle; FileSystemDirectoryHandle.prototype.getFileHandle = async () => { throw new DOMException('folder not found', 'NotFoundError'); }; document.querySelector('#alert').textContent = ''; true");
    await lap.evaluate(click('#l-backup'));
    ok('folder cannot be used: saved to Downloads instead, and says so', await said(lap, '/could not be used: folder not found. Backup saved to Downloads instead: winter_backup_/'), await lap.evaluate(text('#alert')));
    await lap.evaluate("FileSystemDirectoryHandle.prototype.getFileHandle = window.realGet; true");
    await lap.evaluate('BACKUP.write().then(() => true)');
    await tag(lap, 'EK80', 'after the folder was chosen');
    ok('a new entry reaches the backup folder by itself', await lap.waitFor(`${read}.then(f => f[0][1] === ${f1[0][1] + 1})`, 30000), [f1, await lap.evaluate(read)]);
    ok('one file per day', (await lap.evaluate(read)).length === 1 && /^\d{4}-\d\d-\d\d_winter_Laptop-1_\w+\.json$/.test(f1[0][0]), f1);
    await lap.evaluate('BACKUP.write().then(() => true)');          // any save already under way
    const wrote = await lap.evaluate("BACKUP.newSeries(); (async () => { const birds = (await DB.getAll('events')).find(e => e.label === 'Birds'); await DB.put('events', { ...birds, deleted: undefined, modified: birds.modified - 1 }); return [await BACKUP.write(), await BACKUP.write(), BACKUP.state(), APP.setting('backup_series'), await BACKUP.days(), BACKUP.marks('folder')]; })()");
    // the hard case: the entry deleted above, put back with the same modified time
    ok('after clearing the log a new file is started', (await lap.evaluate(read)).length === 2, [await lap.evaluate(read), wrote]);

    // ---------- shared folder: each device drops its file, one tap merges (OneDrive does the copying) ----------
    const names = `(async () => { const d = await navigator.storage.getDirectory(), out = {}; for await (const [k, h] of d.entries()) if (!k.endsWith('.zip')) out[k] = await (await h.getFile()).text(); return out; })()`;
    const put = (b, f, t) => b.evaluate(`(async () => { const d = await navigator.storage.getDirectory(), w = await (await d.getFileHandle(${JSON.stringify(f)}, { create: true })).createWritable(); await w.write(${JSON.stringify(t)}); await w.close(); })().then(() => true)`);
    await fast.evaluate('navigator.storage.getDirectory().then(d => BACKUP._use(d)).then(() => true)');
    await tag(fast, 'Skiff', 'new on laptop 2');
    await fast.evaluate('BACKUP.write().then(() => true)');
    const shared = Object.entries(await fast.evaluate(names)), mine = JSON.parse(shared[0][1]);
    ok('shared file: only its own track points, all entries', shared.length === 1 && mine.stores.track_points.length >= 3 && mine.stores.track_points.every((p) => p.device_id === mine.device_id) && mine.stores.events.length === 6, [shared.map((x) => x[0]), mine.stores.events.length]);
    console.log(`     bytes per track point: ${Math.round(JSON.stringify(mine.stores.track_points).length / mine.stores.track_points.length)}`);
    await put(lap, shared[0][0], shared[0][1]);
    await put(lap, 'winter_Tablet_arriving_2026-01-01.txt', '{"app":"WIN');
    await put(lap, 'winter_everything_Laptop-2_x.zip', 'not read by the merge');
    const g1 = await lap.evaluate('BACKUP.mergeFolder()'), g2 = await lap.evaluate('BACKUP.mergeFolder()');
    ok('one tap merges the folder; a file still arriving is named, not fatal', g1.added === 1 && g1.from.length === 1 && g1.skipped.length === 1, g1);
    ok('files already merged are not read again', g2.from.length === 0 && g2.skipped.length === 1, g2);
    // ---------- a browser's data are lost: everything comes back from the folder ----------
    const had = await fast.evaluate(`(async () => { await BACKUP.write(); await BACKUP.write(); const o = {}; for (const s of ['ops', 'events', 'tracks', 'waypoints']) o[s] = (await DB.getAll(s)).map(r => r.id).sort(); o.points = (await DB.getAll('track_points')).filter(p => p.device_id === APP.state.cfg.device_id).map(p => p.id).sort(); o.id = APP.state.cfg.device_id; return JSON.stringify(o); })()`);
    await fast.evaluate("(async () => { for (const s of DB.STORES) await DB.clear(s); localStorage.clear(); })().then(() => true)");
    // the website is off, so this opens from the saved copy
    await fast.go('about:blank'); await open(fast);
    ok('after losing the data the app starts empty, as a new device', await fast.evaluate(`LOG._st.events.length === 0 && APP.state.cfg.device_id !== '${JSON.parse(had).id}'`));
    await name(fast, 'Laptop 2');
    await fast.evaluate('navigator.storage.getDirectory().then(d => BACKUP._use(d)).then(() => BACKUP.mergeFolder()).then(() => true)');
    const back = JSON.parse(await fast.evaluate("(async () => { const o = {}; for (const s of ['ops', 'events', 'tracks', 'waypoints', 'track_points']) o[s] = (await DB.getAll(s)).map(r => r.id); return JSON.stringify(o); })()")), want = JSON.parse(had);
    ok('merging the folder brings back every entry, track, waypoint and own track point', ['ops', 'events', 'tracks', 'waypoints'].every((s) => want[s].every((x) => back[s].includes(x))) && want.points.length > 3 && want.points.every((x) => back.track_points.includes(x)), [want, back].map((o) => Object.entries(o).map(([k, v]) => [k, v.length])));

    // ---------- installing, and the warning when there are no files ----------
    ok('no such warning on the tablet', await tab.evaluate("document.querySelector('#l-nocopy').classList.contains('hidden')"));
    ok('Install button appears when the browser offers it, and installs', await lap.evaluate(`(async () => { const hid = document.querySelector('#o-install').classList.contains('hidden'); let asked = 0;
      const e = new Event('beforeinstallprompt', { cancelable: true }); e.prompt = async () => { asked++; }; e.userChoice = Promise.resolve({ outcome: 'accepted' }); window.dispatchEvent(e);
      const b = document.querySelector('#o-install'), shown = !b.classList.contains('hidden'); b.click(); await new Promise(r => setTimeout(r, 100)); window.dispatchEvent(new Event('appinstalled'));
      return shown && asked === 1 && b.classList.contains('hidden') && document.querySelector('#o-install-info').textContent.startsWith('Installed.'); })()`));

    // ---------- faults ----------
    await lap.evaluate('DB._close(); true');
    const was = await n(lap, 'events');
    await tag(lap, 'Gear issue', 'after the database connection dropped');
    ok('entries still save after the database connection drops', (await n(lap, 'events')) === was + 1);
    await lap.evaluate("(() => { const f = document.createElement('iframe'); f.src = 'index.html'; f.id = 'second'; document.body.append(f); return true; })()");
    ok('a second window is told to wait', await lap.waitFor("(d => d && d.querySelector('#m-other') && !d.querySelector('#m-other').classList.contains('hidden'))(document.querySelector('#second').contentDocument)", 15000));
    await lap.evaluate("document.querySelector('#second').remove(); document.querySelector('#tabs button[data-tab=log]').click(); true");
    await sleep(800);
    console.log('     Devices table:', await lap.evaluate("[...document.querySelectorAll('#l-devices tbody tr')].map(r => [...r.children].map(c => c.textContent).join(' | '))"));
    await lap.evaluate("document.querySelector('#l-more').open = true; document.querySelector('#l-devices').scrollIntoView({ block: 'center' }); true");
    await sleep(400); await lap.shot('d1_devices.png');
    await fast.evaluate("document.querySelector('#tabs button[data-tab=log]').click(); true"); await sleep(1500); await fast.shot('d2_feeds.png');
    await fast.evaluate("document.querySelector('#tabs button[data-tab=nav]').click(); document.querySelector('#b-options').click(); document.querySelector('#o-clock').scrollIntoView({ block: 'center' }); true"); await sleep(500); await fast.shot('d3_time.png');
    ok('no JavaScript errors', all().every((b) => !b.errors.length), all().map((b) => b.errors));
  } catch (err) { failed++; console.log('FAIL exception', err.stack); }
  for (const b of all()) b.close();
  srv.close();
  console.log(`\n${passed} passed, ${failed} failed. Screenshots in ${SHOTS}`);
  setTimeout(() => process.exit(failed ? 1 : 0), 500);
})();
