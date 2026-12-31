// Default layers and view, a position outside Cook Inlet, and the GPS lost note, in headless
// Chrome:  node tests/test_defaults.js [SCREENSHOT_DIR]
const { serve, launch, click, text, sleep, SHOTS } = require('./test_browser.js');
const fs = require('fs'), os = require('os'), path = require('path');
let passed = 0, failed = 0;
const ok = (name, cond, got) => { if (cond) passed++; else failed++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : JSON.stringify(got)); };
const shown = "APP.state.items.filter(i => APP.state.map.hasLayer(i.layer)).map(i => i.key).sort().join(' ')";
const center = '(c => [c.lat, c.lng, APP.state.map.getZoom()])(APP.state.map.getCenter())';
const near = (c, lat, lon) => Math.abs(c[0] - lat) < 0.02 && Math.abs(c[1] - lon) < 0.02;
const DEFAULT_ON = 'birdtx cable coast contour events land modis mooring plan sumtx sumtxb track wpt';

(async () => {
  const srv = await serve();
  const b = await launch(srv.address().port, fs.mkdtempSync(path.join(os.tmpdir(), 'winter_defaults_')));
  const open = async () => { await b.evaluate('window.old = true'); await b.go(`${b.origin}/index.html`); return b.waitFor('!window.old && APP.state.chartLoaded && BATHY.ready()', 60000); };
  try {
    // a device used with the earlier version: its own choices of layers, and a view far away
    await b.gps(47.6, -122.3);               // Seattle
    await b.go(`${b.origin}/manifest.json`); await sleep(500);
    await b.evaluate(`localStorage.setItem('winter_layers', '{"edna":true,"trawl":true,"rock":true,"depth":true}'); localStorage.setItem('winter_base', 'vector');
      localStorage.setItem('winter_view', '[47.6,-122.3,12]'); true`);
    ok('opens', await open());
    ok('earlier choices give way to the new defaults', (await b.evaluate(shown)) === DEFAULT_ON, await b.evaluate(shown));
    const labels = await b.evaluate("[...document.querySelectorAll('#layer-list label')].map(l => l.textContent)");
    ok('removed layers are not listed', !labels.some((l) => /buffer|wreck|obstruction|coverage|planned lines/i.test(l)), labels);
    ok('pilot transects renamed', labels.includes('WINTER (pilot) acoustic transects'), labels);
    ok('pilot transects thin and black', await b.evaluate("(o => o.color === '#000' && o.weight === 2)(APP.state.items.find(i => i.key === 'sumtxb').layer.getLayers()[0].options)"));
    let c = await b.evaluate(center);
    ok('a saved view outside Cook Inlet is not used', near(c, 60.05, -152.4), c);
    await b.evaluate(click('#b-gps')); await b.waitFor('APP.state.fix'); await sleep(500);
    c = await b.evaluate(center);
    ok('a position outside Cook Inlet does not move the map', near(c, 60.05, -152.4) && c[2] === 9, c);
    ok('the readout says it is outside', /outside Cook Inlet/.test(await b.evaluate(text('#r-src'))), await b.evaluate(text('#r-src')));
    await b.shot('d1_outside.png');
    await b.gps(60.12, -152.60); await b.waitFor('APP.state.fix.lat > 60'); await sleep(500);
    c = await b.evaluate(center);
    ok('on arrival the map goes to the boat', near(c, 60.12, -152.6) && c[2] === 12, c);
    await b.gps(60.13, -152.61); await b.waitFor('APP.state.fix.lat > 60.125'); await sleep(300);
    c = await b.evaluate(center); ok('and follows it', near(c, 60.13, -152.61), c);

    const small = "(e => !e.classList.contains('hidden') && /^GPS lost, \\d+ s$/.test(e.textContent))(document.querySelector('#gps-lost'))";
    ok('no GPS lost note while there is a position', !(await b.evaluate(small)));
    ok('GPS lost: small note', await b.waitFor(small, 25000), await b.evaluate(text('#gps-lost')));
    ok('GPS lost: no banner', await b.evaluate("document.querySelector('#alert').classList.contains('hidden')"));
    await b.shot('d2_lost.png');
    await b.evaluate("document.querySelector('#tabs button[data-tab=log]').click(); true"); await sleep(1500); await b.shot('d3_lost_log.png');
    await b.evaluate("document.querySelector('#tabs button[data-tab=nav]').click(); true");
    ok("a laptop's rough location is never GPS lost", await b.evaluate("(() => { const f = APP.state.fix, s = f.source; f.source = 'laptop-location'; checkStale(); const h = document.querySelector('#gps-lost').classList.contains('hidden'); f.source = s; checkStale(); return h && !document.querySelector('#gps-lost').classList.contains('hidden'); })()"));
    await b.evaluate("APP.state.rec = { savedAt: Date.now() - 100000 }; checkStale(); true");
    ok('recording with no points saved is still a banner', await b.evaluate("!document.querySelector('#alert').classList.contains('hidden') && /NO track points/.test(document.querySelector('#alert').textContent)"));
    await b.evaluate('APP.state.rec = null; true');
    await b.gps(60.131, -152.61);
    ok('position back: the note goes', await b.waitFor("document.querySelector('#gps-lost').classList.contains('hidden')", 5000));

    // Backup below the map: one touch, on a device nobody has named
    const down = fs.mkdtempSync(path.join(os.tmpdir(), 'winter_down_')), zips = () => fs.readdirSync(down).filter((f) => f.endsWith('.zip'));
    await b.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: down });
    ok('Backup is below the map, Help is gone', await b.evaluate("document.querySelector('#b-backup').offsetParent !== null || document.querySelector('#b-backup').getClientRects().length === 1") && !(await b.evaluate("/help/i.test(document.querySelector('#buttons').textContent)")));
    await b.evaluate("document.querySelector('#m-device').classList.add('hidden'); true");      // left open by the Log tab above
    await b.evaluate(click('#b-backup')); await b.evaluate(click('#b-backup'));
    ok('one touch saves the zip and says so', await b.waitFor("/^Backup saved to Downloads: winter_backup_/.test(document.querySelector('#alert').textContent)", 10000), await b.evaluate(text('#alert')));
    await b.shot('d4_backup.png'); await sleep(1000);
    ok('one file, nothing asked', zips().length === 1 && await b.evaluate("[...document.querySelectorAll('.modal')].every(m => m.classList.contains('hidden'))"), zips());
    for (const [w, h] of [[1280, 800], [1024, 700], [800, 1200], [400, 800]]) {
      await b.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }); await sleep(400);
      const out = await b.evaluate("[...document.querySelectorAll('#buttons button')].filter(x => { const r = x.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth || r.bottom > innerHeight; }).map(x => x.textContent)");
      ok(`all buttons on the screen at ${w} px`, out.length === 0, out);
      await b.shot(`d5_${w}.png`);
    }
    await b.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

    // an entry made in the first second of a minute: saving a note must not count as changing its time
    const kept = await b.evaluate(`(async () => { const ts = Date.parse('2026-12-30T12:34:00.400Z'), e = { id: 'onthe', device_id: APP.state.cfg.device_id, logger: '', ts, kind: 'NOTE', label: 'Note', op_id: null, op_label: '', station: '', notes: '', lat: 60, lon: -152, pos_source: 'gps-device', gps_feed: 'built-in GPS', acc: 5, gps_time: ts };
      await DB.put('events', e); LOG._st.events.push(e); await setView('all'); await new Promise(r => setTimeout(r, 300));
      [...document.querySelectorAll('#l-table tbody tr')].find(r => r.textContent.includes('Note')).click(); document.querySelector('#me-notes').value = 'typed'; document.querySelector('#me-save').click(); await new Promise(r => setTimeout(r, 500));
      const g = await DB.get('events', 'onthe'); LOG._st.events = LOG._st.events.filter(x => x.id !== 'onthe'); await setView('recent'); return [g.notes, g.ts === ts, 'ts_tapped' in g, g.gps_time === ts, g.pos_source]; })()`);
    ok('an entry made on the minute keeps its time and GPS position when a note is saved', JSON.stringify(kept) === JSON.stringify(['typed', true, false, true, 'gps-device']), kept);

    // choices made from now on are kept
    await b.evaluate("setLayer(APP.state.items.find(i => i.key === 'rock'), true); setBase('vector'); true"); await sleep(500);
    await b.evaluate("window.old = true"); await b.go(`${b.origin}/index.html`); await b.waitFor('!window.old && APP.state.chartLoaded', 60000);
    ok('later choices are kept', (await b.evaluate(shown)) === `${DEFAULT_ON} rock depth`.split(' ').sort().join(' '), await b.evaluate(shown));
    ok('no JavaScript errors', b.errors.length === 0, b.errors);
  } catch (err) { failed++; console.log('FAIL exception', err.message); }
  b.close(); srv.close();
  console.log(`\n${passed} passed, ${failed} failed. Screenshots in ${SHOTS}`);
  setTimeout(() => process.exit(failed ? 1 : 0), 500);
})();
