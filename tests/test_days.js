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

    // ---------- exports by date ----------
    const one = parse(await b.evaluate("LOG.buildCSV({ from: NAV.akDayStart('2026-02-01'), to: NAV.akDayStart('2026-02-02') }).then(r => r.csv)"));
    ok('one date in the CSV: all of it and nothing else', one.length === 2 * N + 2 && one.every((r) => r.date_alaska === '2026-02-01' && r.ts_alaska.startsWith('2026-02-01')), one.length);
    const every = parse(await b.evaluate('LOG.buildCSV().then(r => r.csv)'));
    ok('all dates: every row has its date', every.length > N * 40 && every.every((r) => r.date_alaska === r.ts_alaska.slice(0, 10)), every.length);
    const down = fs.mkdtempSync(path.join(os.tmpdir(), 'winter_down_'));
    await b.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: down });
    await b.evaluate("[...document.querySelector('#l-days tbody tr:last-child').querySelectorAll('button')].find(x => x.textContent === 'CSV').click(); true");
    for (let i = 0; i < 50 && !fs.readdirSync(down).some((f) => f.endsWith('.csv')); i++) await sleep(200);
    ok('the file is named by its date', /^2026-02-01_winter_log_Tablet_exported_.*\.csv$/.test(fs.readdirSync(down)[0] || ''), fs.readdirSync(down));
    ok('exporting an old date does not count today as saved', (await b.evaluate("APP.setting('csv_exported', '0')")) === '0');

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

    await b.evaluate("document.querySelector('#l-days').scrollIntoView({ block: 'center' }); true"); await sleep(1800); await b.shot('y1_days.png');
    await b.evaluate("document.querySelector('#tabs button[data-tab=nav]').click(); document.querySelector('#b-wpts').click(); document.querySelector('#trk-hidden').scrollIntoView({ block: 'end' }); true"); await sleep(600); await b.shot('y2_tracks.png');
    ok('no JavaScript errors', b.errors.length === 0, b.errors);
  } catch (err) { failed++; console.log('FAIL exception', err.stack); }
  b.close(); srv.close();
  console.log(`\n${passed} passed, ${failed} failed. Screenshots in ${SHOTS}`);
  setTimeout(() => process.exit(failed ? 1 : 0), 500);
})();
