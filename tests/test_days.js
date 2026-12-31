// Several surveys on one device, everything kept by Alaska date, in headless Chrome:  node tests/test_days.js
// The device starts with a database from the first version of the app holding an earlier survey.
const { serve, launch, click, text, sleep, SHOTS } = require('./test_browser.js');
const { NAV } = require('../js/nav.js');
const fs = require('fs'), os = require('os'), path = require('path');
let passed = 0, failed = 0;
const ok = (name, cond, got) => { if (cond) passed++; else failed++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : JSON.stringify(got)); };
ok('a date starts at midnight Alaska, winter and summer', ['2027-02-10', '2027-03-14', '2027-03-15', '2027-07-01', '2027-11-07', '2027-11-08'].every((d) => NAV.fmtAK(NAV.akDayStart(d)) === `${d} 00:00:00`));
const parse = (csv) => { const l = csv.trim().split('\r\n').map((x) => x.split(',')); return l.slice(1).map((r) => Object.fromEntries(l[0].map((h, i) => [h, r[i]]))); };
const N = 3000;             // track points a day in the earlier survey, 20 days, two devices
const files = `(async () => { const d = await navigator.storage.getDirectory(), out = {}; for await (const [k, h] of d.entries()) if (k.includes('winter_')) out[k] = await (await h.getFile()).text(); return out; })()`;

(async () => {
  const srv = await serve();
  const b = await launch(srv.address().port, fs.mkdtempSync(path.join(os.tmpdir(), 'winter_days_')));
  try {
    await b.gps(60.05, -152.40);
    // ---------- an earlier survey, stored by version 1 ----------
    await b.go(`${b.origin}/manifest.json`);
    await b.evaluate(`new Promise((done, bad) => { const r = indexedDB.open('winter', 1);
      r.onupgradeneeded = () => { for (const s of ['meta', 'waypoints', 'tracks', 'track_points', 'events', 'ops', 'ref_points', 'tags']) { const o = r.result.createObjectStore(s, { keyPath: 'id' }); if (s === 'track_points') o.createIndex('track_id', 'track_id'); } };
      r.onerror = () => bad(r.error);
      r.onsuccess = () => { const db = r.result, t = db.transaction(['meta', 'tracks', 'track_points', 'events', 'ops'], 'readwrite'), DAY = 86400000, t0 = Date.parse('2026-02-01T18:00Z');
        t.objectStore('meta').put({ id: 'config', device_id: 'dev1', device_label: 'Tablet' });
        for (const dev of ['dev1', 'dev2']) for (let d = 0; d < 20; d++) { const s = t0 + d * DAY, id = dev + '_t' + d;
          t.objectStore('tracks').put({ id, device_id: dev, name: 'Track ' + d, start_ts: s, end_ts: s + ${N} * 5000, modified: s });
          for (let i = 0; i < ${N}; i++) t.objectStore('track_points').put({ id: id + '_' + i, track_id: id, device_id: dev, ts: s + i * 5000, lat: 60 + i * 1e-5, lon: -152.4, sog: 3, cog: 0, acc: 5, source: 'device', feed: 'built-in GPS', gps_time: null, fix_time: null }); }
        t.objectStore('events').put({ id: 'dev1_e1', device_id: 'dev1', logger: 'Tablet', ts: t0 + 60000, kind: 'TAG', label: 'Beluga', op_id: null, op_label: '', station: '', notes: 'survey one', lat: 60, lon: -152.4, pos_source: 'gps-device', gps_feed: 'built-in GPS', acc: 5, gps_time: null, sog: 3, cog: 0, modified: t0 });
        // 23:30 on 1 Feb in Alaska is 2 Feb in UTC
        t.objectStore('events').put({ id: 'dev1_e2', device_id: 'dev1', logger: 'Tablet', ts: Date.parse('2026-02-02T08:30Z'), kind: 'NOTE', label: 'Note', op_id: null, op_label: '', station: '', notes: 'late evening', lat: null, lon: null, pos_source: '', gps_feed: '', acc: null, gps_time: null, sog: null, cog: null, modified: t0 });
        t.oncomplete = () => { db.close(); done(true); }; t.onabort = () => bad(t.error); }; })`);
    await b.go(`${b.origin}/index.html`);
    ok('opens with the older database', await b.waitFor('APP.state.cfg && LOG._st.ready && APP.state.chartLoaded', 60000));
    ok('nothing lost in the upgrade', (await b.evaluate("DB.getAll('track_points').then(p => p.length)")) === N * 40 && (await b.evaluate('LOG._st.events.length')) === 2);

    // ---------- today ----------
    const today = await b.evaluate('NAV.akDate(Date.now())');
    ok('the earlier survey is not on the map or in the log', await b.evaluate("APP.state.tracks.length === 0 && document.querySelectorAll('#l-table tbody tr').length === 0 && document.querySelector('#trk-hidden').textContent.startsWith('40 tracks from other dates')"));
    await b.evaluate(click('#tabs button[data-tab=log]'));
    ok('the Days table lists it', await b.waitFor("document.querySelectorAll('#l-days tbody tr').length === 20", 10000), await b.evaluate(text('#l-days')));
    const oldest = await b.evaluate("[...document.querySelector('#l-days tbody tr:last-child').children].slice(0, 3).map(c => c.textContent)");
    ok('late evening counts to the Alaska date', oldest.join() === `2026-02-01,2,${2 * N}`, oldest);
    const ms = await b.evaluate('(async () => { const t = performance.now(); await BACKUP.days(); return Math.round(performance.now() - t); })()');
    ok(`${N * 40} track points: days listed in ${ms} ms`, ms < 1500, ms);

    await b.evaluate('setView("2026-02-01").then(() => true)');
    ok('choosing a date shows that date', await b.evaluate("APP.state.tracks.length === 2 && document.querySelector('.show-days').value === '2026-02-01' && document.querySelectorAll('#l-table tbody tr').length === 3"), await b.evaluate(text('#l-table tbody')));
    await b.evaluate("[...document.querySelectorAll('#l-tags button')].find(x => x.textContent === 'Ice').click(); true");
    ok('a new entry brings back the present', await b.waitFor("APP.state.view === 'recent' && /Ice/.test(document.querySelector('#l-table tbody').textContent) && !/Beluga/.test(document.querySelector('#l-table tbody').textContent)", 8000));
    await b.evaluate(click('#me-save'));
    await b.evaluate('startTrack().then(() => true)');
    for (let i = 0; i < 2; i++) { await b.gps(60.05 + i * 0.0004, -152.40); await sleep(5400); }

    // ---------- the tables, by date ----------
    const tables = async (r) => { const f = Object.fromEntries(await b.evaluate(`LOG.buildTables(${r}).then(r => r.files.filter(f => ['events.csv', 'track_points.csv'].includes(f[0])))`)); return [parse(f['events.csv']), parse(f['track_points.csv'])]; };
    const [e1, p1] = await tables("{ from: NAV.akDayStart('2026-02-01'), to: NAV.akDayStart('2026-02-02') }");
    ok('one date in the tables: all of it and nothing else', e1.length === 2 && p1.length === 2 * N && e1.every((r) => r.date_alaska === '2026-02-01' && r.time_alaska.startsWith('2026-02-01')), [e1.length, p1.length]);
    const [e2, p2] = await tables('');
    ok('all dates: every entry has its date', p2.length > N * 40 && e2.length === 3 && e2.every((r) => r.date_alaska === r.time_alaska.slice(0, 10)), [e2.length, p2.length]);
    const down = fs.mkdtempSync(path.join(os.tmpdir(), 'winter_down_'));
    await b.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: down });
    const t0 = Date.now(); await b.evaluate(click('#l-backup'));
    for (let i = 0; i < 100 && !fs.readdirSync(down).some((f) => f.endsWith('.zip') && fs.statSync(path.join(down, f)).size); i++) await sleep(200);
    const zipName = fs.readdirSync(down)[0] || ''; await sleep(500);
    const zipBytes = zipName ? fs.readFileSync(path.join(down, zipName)) : Buffer.alloc(0), full = JSON.parse(NAV.unzip(zipBytes, 'winter_backup.json'));
    console.log(`     backup of ${full.stores.track_points.length} track points: ${(zipBytes.length / 1e6).toFixed(0)} MB, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    ok('a backup has every date, also those not shown', /^winter_backup_Tablet_.*\.zip$/.test(zipName) && (await b.evaluate('APP.state.view')) === 'recent' && full.stores.track_points.length > N * 40 && full.stores.events.length === 3 && (NAV.unzip(zipBytes, 'waypoints_tracks.gpx').match(/<trkpt/g) || []).length > N * 40, zipName);
    ok('no per-date export buttons', !(await b.evaluate("[...document.querySelectorAll('#l-days button')].some(x => x.textContent === 'Export')")));

    // ---------- shared folder: a file per date ----------
    await b.evaluate('navigator.storage.getDirectory().then(d => BACKUP._use(d)).then(() => true)');
    const f1 = await b.evaluate(files), names = Object.keys(f1).sort();
    ok('one file per date, named by date', names.length === 21 && names[0] === '2026-02-01_winter_Tablet_dev1.json' && names[20].startsWith(today), names);
    const d1 = JSON.parse(f1[names[0]]);
    ok('and holds that date only', d1.stores.events.length === 2 && d1.stores.track_points.length === N && d1.stores.track_points.every((p) => p.device_id === 'dev1') && d1.stores.tracks.length === 2, Object.entries(d1.stores).map(([k, v]) => [k, v.length]));
    ok('today\'s file has no old entries', JSON.parse(f1[names[20]]).stores.events.map((e) => e.label).join() === 'Ice');
    await sleep(1800); await b.evaluate("(async () => { const e = LOG._st.events.find(e => e.id === 'dev1_e1'); e.notes = 'corrected'; await DB.put('events', e); })().then(() => true)");
    ok('correcting an old entry rewrites that date alone (and today, still recording)', (await b.evaluate('BACKUP.write()')).filter((d) => d !== today).join() === '2026-02-01');
    ok('nothing changed: nothing written', (await b.evaluate('stopTrack().then(() => BACKUP.write()).then(() => BACKUP.write())')).length === 0);
    ok('all dates marked saved', await b.waitFor("[...document.querySelectorAll('#l-days tbody tr')].every(r => r.children[3].textContent === 'saved')", 6000), await b.evaluate(text('#l-days')));

    // ---------- a cast corrected across midnight takes its samples along ----------
    await b.evaluate(`(async () => { const op = { id: 'dev1_mid', device_id: 'dev1', logger: 'Tablet', type: 'CTD', n: 9, label: 'CTD 9', code: 'C20260302-0001', station: '', notes: '', fields: {}, start_ts: NAV.akTime('2026-03-02T00:01:00'), end_ts: NAV.akTime('2026-03-02T00:20:00'), lat: null, lon: null, pos_source: '', end_lat: null, end_lon: null };
      const s = { id: 'dev1_mids', device_id: 'dev1', op_id: op.id, ts: op.start_ts, sample_id: 'C20260302-0001-01', sample_type: 'nutrients', depth_m: '2', replicate: '1', volume_l: '', notes: '' };
      await DB.put('ops', op); await DB.put('samples', s); LOG._st.ops.push(op); LOG._st.samples.push(s); await setView('2026-03-02'); })().then(() => true)`);
    await b.evaluate('BACKUP.write().then(() => true)');
    const held = async () => { const f = await b.evaluate(files); return Object.fromEntries(['2026-03-01', '2026-03-02'].map((d) => { const s = f[`${d}_winter_Tablet_dev1.json`]; return [d, s ? ['ops', 'samples'].map((k) => JSON.parse(s).stores[k].length).join() : 'no file']; })); };
    const h0 = await held();
    ok('before: cast and sample in the file of 2 March', h0['2026-03-01'] === 'no file' && h0['2026-03-02'] === '1,1', h0);
    await b.evaluate("(() => { [...document.querySelectorAll('#l-table tbody tr')].find(r => r.textContent.includes('CTD 9 start')).click(); document.querySelector('#me-ts').value = '2026-03-01T23:59:00'; document.querySelector('#me-save').click(); return true; })()");
    ok('start moved to 23:59 the day before', await b.waitFor("document.querySelector('#m-entry').classList.contains('hidden') && LOG._st.ops.find(o => o.id === 'dev1_mid').start_ts === NAV.akTime('2026-03-01T23:59:00')", 6000));
    await b.evaluate('BACKUP.write().then(() => true)');
    const h1 = await held();
    ok('after: both in the file of 1 March, neither left in that of 2 March', h1['2026-03-01'] === '1,1' && h1['2026-03-02'] === '0,0', h1);
    const restored = await b.evaluate(`(async () => { const d = await navigator.storage.getDirectory(), get = async (x) => (await d.getFileHandle(x + '_winter_Tablet_dev1.json')).getFile(), out = [];
      const keep = [await DB.getAll('ops'), await DB.getAll('samples')];
      for (const set of [['2026-03-01'], ['2026-03-02'], ['2026-03-02', '2026-03-01']]) { await DB.clear('ops'); await DB.clear('samples'); await BACKUP.merge(await Promise.all(set.map(get)));
        const o = await DB.getAll('ops'), s = await DB.getAll('samples'); out.push([o.length, s.length, s.every(x => o.some(y => y.id === x.op_id && NAV.akDate(y.start_ts) === '2026-03-01'))].join()); }
      await DB.clear('ops'); await DB.clear('samples'); await DB.putMany('ops', keep[0]); await DB.putMany('samples', keep[1]); return out; })()`);
    ok('restored from either file, or both: a sample always has its cast', restored.join(' ') === '1,1,true 0,0,true 1,1,true', restored);
    await b.evaluate("(async () => { for (const s of ['ops', 'samples']) await DB.del(s, s === 'ops' ? 'dev1_mid' : 'dev1_mids'); LOG._st.ops = LOG._st.ops.filter(o => o.id !== 'dev1_mid'); LOG._st.samples = LOG._st.samples.filter(o => o.id !== 'dev1_mids'); await setView('recent'); await BACKUP.write(); })().then(() => true)");

    // ---------- tablet: what has not been sent ----------
    const sent = await b.evaluate(`(async () => { const got = []; Object.defineProperty(navigator, 'share', { value: async ({ files }) => { got.push(files.map(f => f.name)); }, configurable: true });
      for (let i = 0; i < 4; i++) await BACKUP.send(); await BACKUP.send('2026-02-05'); return got; })()`);
    ok('sent in tens, each date once; one date again on request', sent.map((s) => s.length).join() === '10,10,1,1' && new Set(sent.slice(0, 3).flat()).size === 21 && sent[3][0] === '2026-02-05_winter_Tablet_dev1.txt', sent.map((s) => s.length));
    // refused: stays unsent
    const kept = await b.evaluate(`(async () => { const e = LOG._st.events[0]; await DB.put('events', e); Object.defineProperty(navigator, 'share', { value: async () => { throw new DOMException('x', 'AbortError'); } , configurable: true });
      await BACKUP.send(); const m = BACKUP.marks('sent'); return (await BACKUP.days()).filter(d => d.mark !== m[d.date]).length; })()`);
    ok('a cancelled share is still to be sent', kept === 1, kept);

    // ---------- midnight while recording ----------
    await b.evaluate('startTrack().then(() => true)');
    await b.gps(60.06, -152.40); await b.waitFor('APP.state.rec.last', 8000);
    const old = await b.evaluate("(async () => { const r = APP.state.rec, D = 86400000; r.track.start_ts -= D; r.last.ts -= 60000; await DB.put('tracks', r.track); return [r.track.id, r.last.ts]; })()");
    await sleep(5200); await b.gps(60.061, -152.40);
    ok('at midnight the recording goes on in a new track', await b.waitFor(`APP.isRecording() && APP.state.rec.track.id !== '${old[0]}' && APP.state.rec.last`, 10000));
    const tr = await b.evaluate(`DB.getAll('tracks').then(t => t.filter(x => x.id === '${old[0]}' || !x.end_ts))`);
    ok('the old one is closed at its last point', tr.length === 2 && tr.find((t) => t.id === old[0]).end_ts === old[1] && tr.find((t) => t.id !== old[0]).end_ts === null, tr);
    ok('the first point after midnight is in the new track', (await b.evaluate('DB.pointsOf(APP.state.rec.track.id).then(p => p.length)')) >= 1);

    await b.evaluate("document.querySelector('#l-more').open = true; document.querySelector('#l-days').scrollIntoView({ block: 'center' }); true"); await sleep(1800); await b.shot('y1_days.png');
    await b.evaluate("document.querySelector('#tabs button[data-tab=nav]').click(); document.querySelector('#b-wpts').click(); document.querySelector('#trk-hidden').scrollIntoView({ block: 'end' }); true"); await sleep(600); await b.shot('y2_tracks.png');
    ok('no JavaScript errors', b.errors.length === 0, b.errors);
  } catch (err) { failed++; console.log('FAIL exception', err.stack); }
  b.close(); srv.close();
  console.log(`\n${passed} passed, ${failed} failed. Screenshots in ${SHOTS}`);
  setTimeout(() => process.exit(failed ? 1 : 0), 500);
})();
