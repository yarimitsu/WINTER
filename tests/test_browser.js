// End-to-end check in headless Chrome over the DevTools protocol.
//   node tests/test_browser.js [SCREENSHOT_DIR]
// Serves the app on a made-up host name (so the service worker runs, as on the
// website), drives the tablet flow with a simulated GPS, then stops the server
// and reopens the app to prove it works with no signal. Then the Log tab.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const ROOT = path.resolve(__dirname, '..');
const SHOTS = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'winter_shots'));
fs.mkdirSync(SHOTS, { recursive: true });
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const HOST = 'winter.test';

let passed = 0, failed = 0;
function ok(name, cond, got) {
  if (cond) passed++; else failed++;
  console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : JSON.stringify(got));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.gpx': 'application/gpx+xml', '.woff2': 'font/woff2' };
function serve() {
  const srv = http.createServer((req, res) => {
    let f = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (f.endsWith('/')) f += 'index.html';
    const file = path.join(ROOT, f);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
}

async function launch(port, profile, laptop = false) {
  const origin = `http://${HOST}:${port}`;
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--window-size=1280,800',
    '--no-first-run', `--host-resolver-rules=MAP ${HOST} 127.0.0.1`, `--unsafely-treat-insecure-origin-as-secure=${origin}`, 'about:blank']);
  const dport = await new Promise((resolve, reject) => {
    let log = '';
    chrome.stderr.on('data', (d) => { log += d; const m = log.match(/127\.0\.0\.1:(\d+)\//); if (m) resolve(m[1]); });
    setTimeout(() => reject(new Error(`Chrome did not start: ${log}`)), 20000).unref();
  });
  const targets = await (await fetch(`http://127.0.0.1:${dport}/json`)).json();
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0;
  const waiting = new Map(), errors = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); if (m.error) w.reject(new Error(m.error.message)); else w.resolve(m.result); }
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value || a.description).join(' '));
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; waiting.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const waitFor = async (expr, ms = 30000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { try { if (await evaluate(expr)) return true; } catch (_) { /* page loading */ } await sleep(200); }
    return false;
  };
  const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS, name), Buffer.from(r.data, 'base64')); };
  await send('Runtime.enable'); await send('Page.enable');
  if (!laptop) await send('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36' });     // the Samsung tablet
  await send('Browser.grantPermissions', { origin, permissions: ['geolocation'] });
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  const gps = (lat, lon, accuracy = 8) => send('Emulation.setGeolocationOverride', { latitude: lat, longitude: lon, accuracy });
  const go = (url) => send('Page.navigate', { url });
  return { chrome, send, evaluate, waitFor, shot, gps, go, errors, origin, close: () => { ws.close(); chrome.kill(); } };
}

const click = (sel) => `(document.querySelector(${JSON.stringify(sel)}).click(), true)`;
const text = (sel) => `document.querySelector(${JSON.stringify(sel)}).textContent`;

module.exports = { serve, launch, click, text, sleep, SHOTS };      // for the other browser tests

if (require.main === module) (async () => {
  const srv = await serve();
  const port = srv.address().port;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'winter_chrome_'));
  const b = await launch(port, profile);
  try {
    // ---------- tablet: navigate ----------
    await b.gps(60.12, -152.60);          // Tuxedni Channel
    await b.go(`${b.origin}/index.html`);
    const t0 = Date.now();
    ok('chart loads', await b.waitFor("document.querySelector('#loading').classList.contains('hidden') && APP.state.chartLoaded", 60000));
    console.log(`     chart ready in ${((Date.now() - t0) / 1000).toFixed(1)} s; reading + drawing: ${await b.evaluate('APP.state.loadTimes.join(" + ")')} s`);
    ok('planned stations loaded', await b.waitFor('APP.state.plan.length === 12'), await b.evaluate('APP.state.plan.length'));
    ok('layer list has chart and project layers', (await b.evaluate("document.querySelectorAll('#layer-list input').length")) >= 20, await b.evaluate("document.querySelectorAll('#layer-list input').length"));
    await b.evaluate(click('#b-gps'));
    ok('GPS fix shown', await b.waitFor("document.querySelector('#r-pos').textContent.includes('N')"), await b.evaluate(text('#r-pos')));
    ok('charted depth at boat', /ft/.test(await b.evaluate(text('#r-depth'))), await b.evaluate(text('#r-depth')));
    ok('depth readout is one estimated depth, not a range', /^\d+ ft$/.test(await b.evaluate(text('#r-depth'))), await b.evaluate(text('#r-depth')));
    console.log('     bottom depth samples (m): ' + await b.evaluate(`[[60.12,-152.60],[60.10,-152.55],[60.05,-152.40],[59.9,-152.3]].map(([y,x]) => {
      const r = APP.state.chart.bottomAt(y, x); return r && r.depth !== null ? r.depth.toFixed(1) + ' (area ' + r.area?.DRVAL1 + '-' + r.area?.DRVAL2 + ', nearest ' + Math.round(r.nearestM) + ' m)' : 'none'; }).join('; ')`));
    console.log('     ms per lookup: ' + await b.evaluate('(() => { const t = performance.now(); for (let i = 0; i < 200; i++) APP.state.chart.bottomAt(60 + i / 1000, -152.5); return ((performance.now() - t) / 200).toFixed(2); })()'));
    ok('map follows the boat', await b.evaluate('APP.state.follow === true'));

    // mark a waypoint at the boat
    await b.gps(60.12001, -152.60);          // the simulated GPS speaks only when it moves; on a busy computer the last fix may be stale
    await b.waitFor('Date.now() - APP.state.fix.ts < 3000');
    await b.evaluate(click('#b-mark'));
    ok('waypoint editor opens', await b.waitFor("!document.querySelector('#p-edit').classList.contains('hidden')"));
    await b.evaluate("document.querySelector('#e-name').value = 'CTD-A'; true");
    await b.evaluate(click('#e-save'));
    ok('waypoint saved', await b.waitFor("APP.state.waypoints.some(w => w.name === 'CTD-A')"));

    // record a track while the boat moves north
    await b.evaluate(click('#b-track'));
    ok('track recording', await b.waitFor('APP.isRecording()'));
    ok('track button light blue and says Recording', await b.waitFor("(e => e.textContent === 'Recording' && getComputedStyle(e).backgroundColor === 'rgb(135, 206, 235)')(document.querySelector('#b-track'))", 3000));
    await b.shot('0_recording.png');
    for (let i = 1; i <= 5; i++) { await b.gps(60.12 + i * 0.0005, -152.60); await sleep(5600); }   // about 19 kn
    await b.evaluate(click('#b-track'));
    await b.waitFor('!APP.isRecording()');
    const nPts = await b.evaluate("DB.getAll('track_points').then(p => p.length)");
    ok('track points saved', nPts >= 4, nPts);
    ok('speed shown while moving', /kn/.test(await b.evaluate(text('#r-sog'))), await b.evaluate(text('#r-sog')));

    // go to a planned station
    await b.evaluate("(() => { const w = APP.state.plan.find(p => p.name === 'E06'); goTo({kind:'point', name: w.name, lat: w.lat, lon: w.lon}); return true; })()");
    ok('go-to shows distance and bearing', /nm|m .*\u00b0T/.test(await b.evaluate(text('#g-info'))), await b.evaluate(text('#g-info')));

    // run a pilot-area transect from the chart layer
    await b.evaluate(`(() => { const it = APP.state.items.find(i => i.key === 'sumtxb'); const l = it.layer.getLayers()[0];
      const pts = CHARTLAYERS.lineLatLngs(l.feature.geometry); runLine('Transect ' + l.feature.properties.Transect, pts); return true; })()`);
    const g = await b.evaluate(text('#g-info'));
    ok('run line shows line guidance', /To start|of line|on line/.test(g), g);
    ok('reverse button shown for a line', !(await b.evaluate("document.querySelector('#g-rev').classList.contains('hidden')")));
    // put the boat on the line, a little to one side
    const mid = await b.evaluate("(() => { const p = APP.state.target.pts; const i = Math.floor(p.length/2); return [(p[i-1][0]+p[i][0])/2, (p[i-1][1]+p[i][1])/2]; })()");
    await b.gps(mid[0] + 0.0004, mid[1]);
    await sleep(1500);
    const g2 = await b.evaluate(text('#g-info'));
    ok('on the line: off-line distance and steer bearing', /(left|right) of line|on line/.test(g2) && /Steer/.test(g2), g2);
    await b.evaluate("APP.state.map.setZoom(12); true");
    await sleep(1500);
    await b.shot('1_navigate.png');

    // touch the map: depth where touched
    await b.evaluate("(() => { APP.state.map.fire('click', {latlng: L.latLng(60.05, -152.55)}); return true; })()");
    ok('depth where touched', (await b.evaluate(text('#r-where'))).includes('touched'));

    // layers panel and NOAA base
    await b.evaluate(click('#b-layers'));
    await sleep(300);
    await b.shot('2_layers.png');
    await b.evaluate(click('.panel:not(.hidden) .close'));

    // ---------- the service worker saves the app; then no signal ----------
    ok('service worker installed', await b.waitFor('navigator.serviceWorker.controller !== null || navigator.serviceWorker.ready.then(() => true)', 60000));
    ok('vector chart saved on device', await b.waitFor("caches.match('data/chart_data.js', { ignoreSearch: true }).then(r => !!r)", 90000));
    await b.evaluate(click('#b-options'));
    await sleep(1500);
    ok('options says ready for no signal', (await b.evaluate(text('#o-ready'))).startsWith('Yes'), await b.evaluate(text('#o-ready')));
    await b.shot('3_options.png');
    srv.close(); srv.closeAllConnections && srv.closeAllConnections();
    await sleep(500);
    await b.go(`${b.origin}/index.html`);
    ok('reopens with no signal: chart loads', await b.waitFor("APP.state.chartLoaded === true", 60000));
    ok('waypoint still there offline', await b.waitFor("APP.state.waypoints.some(w => w.name === 'CTD-A')"));
    ok('track still there offline', await b.waitFor('APP.state.tracks.length === 1'));
    ok('eDNA sites offline', await b.waitFor('APP.state.plan.length === 12'));

    // ---------- crash while recording ----------
    await b.evaluate(click('#b-track'));
    await b.waitFor('APP.isRecording()');
    const recId = await b.evaluate('APP.state.rec.track.id');
    for (let i = 1; i <= 3; i++) { await b.gps(60.14 + i * 0.0005, -152.58); await sleep(5600); }
    const before = await b.evaluate(`DB.pointsOf('${recId}').then(p => p.length)`);
    await b.go(`${b.origin}/index.html`);           // the page is torn down mid-recording, as in a crash
    ok('after a crash: still recording the same track', await b.waitFor(`APP.isRecording() && APP.state.rec.track.id === '${recId}'`), await b.evaluate('APP.state.rec && APP.state.rec.track.id'));
    ok('after a crash: every saved point is there', (await b.evaluate(`DB.pointsOf('${recId}').then(p => p.length)`)) === before && before >= 2, before);
    await b.gps(60.146, -152.58); await sleep(5600);
    ok('after a crash: GPS restarted and recording continues', (await b.evaluate(`DB.pointsOf('${recId}').then(p => p.length)`)) > before);
    // left recording overnight: points 9 h old -> a new track on reopen
    await b.evaluate(`DB.pointsOf('${recId}').then(ps => DB.putMany('track_points', ps.map(p => ({...p, ts: p.ts - 9 * 3600000})))).then(() => true)`);
    const nTracks = await b.evaluate('APP.state.tracks.length');
    await b.go(`${b.origin}/index.html`);
    ok('next day: old track closed, new one started', await b.waitFor(`APP.isRecording() && APP.state.rec.track.id !== '${recId}' && APP.state.tracks.length === ${nTracks + 1}`),
      await b.evaluate('[APP.state.tracks.length, APP.state.rec && APP.state.rec.track.id]'));
    ok('old track has an end time', await b.evaluate(`DB.get('tracks', '${recId}').then(t => t.end_ts > 0)`));
    await b.evaluate(click('#b-track'));
    await b.waitFor('!APP.isRecording()');
    ok('Waypoints says there is no backup yet', (await b.evaluate(text('#s-last'))) === 'No backup yet.', await b.evaluate(text('#s-last')));

    // ---------- laptop: the Log tab (still offline) ----------
    await b.evaluate(click('#tabs button[data-tab=log]'));
    ok('logger name asked the first time', await b.waitFor("!document.querySelector('#m-device').classList.contains('hidden')"));
    await b.evaluate("document.querySelector('#md-name').value = 'Lab laptop'; document.querySelector('#md-save').click(); true");
    ok('logger named', await b.waitFor("document.querySelector('#l-device').textContent === 'Lab laptop'"));
    await b.gps(60.116555, -152.603582);       // at station E06
    await sleep(1500);
    await b.evaluate("document.querySelector('#l-start .op-CTD').click(); true");
    ok('CTD started with nearest station filled in', await b.waitFor("LOG._st.ops.some(o => o.label === 'CTD 1' && o.station === 'E06')"), await b.evaluate('LOG._st.ops'));
    await b.waitFor("[...document.querySelectorAll('.opcard button')].some(b => b.textContent === 'At bottom')");
    await b.evaluate("[...document.querySelectorAll('.opcard button')].find(b => b.textContent === 'At bottom').click(); true");
    ok('milestone logged', await b.waitFor("LOG._st.events.some(e => e.label === 'At bottom' && e.op_label === 'CTD 1')"));
    await b.evaluate("(() => { const i = document.querySelectorAll('.opcard input')[1]; i.value = '45'; i.dispatchEvent(new Event('input')); return true; })()");
    await sleep(800);
    await b.evaluate("document.querySelector('#l-start .op-TRAWL').click(); true");
    await b.waitFor("LOG._st.ops.some(o => o.label === 'Trawl 1')");
    await b.shot('4_log.png');
    await b.evaluate("[...document.querySelectorAll('.opcard button')].find(b => b.textContent === 'End CTD').click(); true");
    ok('CTD ended', await b.waitFor("LOG._st.ops.find(o => o.label === 'CTD 1').end_ts > 0"));
    // a tag with GPS lost: position left blank, filled at export from the track
    await b.evaluate("APP.state.fix.ts -= 60000; true");
    await b.evaluate("[...document.querySelectorAll('#l-tags button')].find(b => b.textContent === 'Beluga').click(); true");
    ok('tag opens the note box', await b.waitFor("!document.querySelector('#m-entry').classList.contains('hidden')"));
    await b.evaluate("document.querySelector('#me-notes').value = '3 adults, heading N'; document.querySelector('#me-save').click(); true");
    ok('tag note saved', await b.waitFor("LOG._st.events.some(e => e.label === 'Beluga' && e.notes === '3 adults, heading N' && e.lat === null)"));
    // ---------- samples, added to a cast that has ended, by tapping its row in the log ----------
    await b.waitFor("document.querySelector('#m-entry').classList.contains('hidden')", 5000);
    await b.evaluate("[...document.querySelectorAll('#l-table tbody tr')].find(r => r.textContent.includes('CTD 1 start')).click(); true");
    const code = await b.evaluate("LOG._st.ops.find(o => o.label === 'CTD 1').code");
    ok('the cast has a code from its start time, shown in its title', /^C\d{8}-\d{4}$/.test(code) && (await b.evaluate(text('#me-title'))).includes(code), code);
    await b.evaluate("(() => { const a = document.querySelector('#me-op .s-add'), [d, r] = a.querySelectorAll('input'); d.value = '2, 10, 45'; r.value = '2'; a.querySelector('button').click(); return true; })()");
    ok('three depths by two replicates: six samples', await b.waitFor("document.querySelectorAll('#me-op .samples tbody tr').length === 6 && DB.getLive('samples').then(s => s.length === 6)", 8000));
    const type = (row, col, v) => b.evaluate(`(() => { const i = document.querySelectorAll('#me-op .samples tbody tr')[${row}].querySelector('.s-${col}'); i.value = '${v}'; i.dispatchEvent(new Event('input')); return i.classList.contains('bad'); })()`);
    ok('a label used twice is marked', await type(1, 'sample_id', `${code}-01`));
    ok('and cleared when corrected', !(await type(1, 'sample_id', 'TUBE-7')) && !(await type(1, 'volume_l', '0.5')));
    ok('an ID cannot be left empty', (await type(2, 'sample_id', '')) && await b.evaluate(`(async () => { const i = document.querySelectorAll('#me-op .samples tbody tr')[2].querySelector('.s-sample_id'); i.dispatchEvent(new Event('change')); return i.value === '${code}-03' && !i.classList.contains('bad') && LOG._st.samples.every(s => s.sample_id); })()`));
    ok('a depth with a unit, or a replicate of 1.5, is marked', (await type(2, 'depth_m', '5m')) && (await type(2, 'replicate', '1.5')) && !(await type(2, 'depth_m', '10')) && !(await type(2, 'replicate', '1')));
    const field = (label, v) => b.evaluate(`(() => { const i = [...document.querySelectorAll('#me-op .fields label')].find(l => l.textContent.startsWith('${label}')).querySelector('input'), was = i.value; if (${v !== undefined}) { i.value = '${v}'; i.dispatchEvent(new Event('input')); } return was; })()`);
    ok('fields of an ended cast can be corrected', (await field('Cast depth', '44')) === '45' && (await field('Cast depth', '45')) === '44');
    await sleep(700); await b.evaluate("document.querySelector('#me-op').scrollIntoView(); true"); await b.shot('6_samples.png');
    // delete the last one: its number is not used again
    await b.evaluate("(() => { const d = () => [...document.querySelectorAll('#me-op .samples tbody button')].pop(); d().click(); d().click(); return true; })()");
    await b.waitFor("document.querySelectorAll('#me-op .samples tbody tr').length === 5", 5000);
    await b.evaluate("(() => { const a = document.querySelector('#me-op .s-add'), [d, r] = a.querySelectorAll('input'), t = a.querySelector('select'); t.value = 'eDNA'; d.value = ''; r.value = '1'; a.querySelector('button').click(); return true; })()");
    ok('a deleted number is not given again', await b.waitFor(`DB.getLive('samples').then(s => s.length === 6 && s.some(x => x.sample_id === '${code}-07' && x.sample_type === 'eDNA') && !s.some(x => x.sample_id === '${code}-06'))`, 6000));
    await b.evaluate(click('#me-save')); await sleep(500);
    ok('the log shows the number of samples', /6 samples/.test(await b.evaluate(text('#l-table tbody'))));
    // ---------- a late tap: the time is corrected ----------
    const edit = async (what, sec) => { await b.waitFor("document.querySelector('#m-entry').classList.contains('hidden')", 5000);
      await b.evaluate(`[...document.querySelectorAll('#l-table tbody tr')].find(r => r.textContent.includes('${what}')).click(); true`);
      await b.evaluate(`(() => { const i = document.querySelector('#me-ts'); i.value = NAV.fmtAK(NAV.akTime(i.value) + ${sec} * 1000).replace(' ', 'T'); document.querySelector('#me-save').click(); return true; })()`); await sleep(700); };
    const cast1 = () => b.evaluate("(({ code, start_ts, end_ts, ts_tapped, lat, gps_time }) => ({ code, start_ts, end_ts, ts_tapped, lat, gps_time }))(LOG._st.ops.find(o => o.label === 'CTD 1'))");
    const c0 = await cast1();
    await edit('CTD 1 start', 86400);
    ok('a time in the future is refused', JSON.stringify(await cast1()) === JSON.stringify(c0) && /future/.test(await b.evaluate(text('#alert'))), await b.evaluate(text('#alert')));
    await b.evaluate(click('#me-cancel'));
    await edit('CTD 1 start', -30);
    const c1 = await cast1();
    ok('start corrected by 30 s: code and tap time kept', Math.floor(c0.start_ts / 1000) - c1.start_ts / 1000 === 30 && c1.code === c0.code && c1.ts_tapped === c0.start_ts && c1.lat !== null, [c0, c1]);
    // a correction that is refused and cancelled leaves nothing behind
    const all = () => b.evaluate("(async () => { const o = LOG._st.ops.find(o => o.label === 'CTD 1'), t = await LOG.buildTables(); return JSON.stringify([o, await DB.get('ops', o.id), t.files.map(f => String(f[1])), [...document.querySelectorAll('#l-table tbody tr')].find(r => r.textContent.includes('CTD 1 start')).textContent]); })()");
    const all0 = await all();
    await b.evaluate("(() => { [...document.querySelectorAll('#l-table tbody tr')].find(r => r.textContent.includes('CTD 1 start')).click(); const t = document.querySelector('#me-ts'); t.value = NAV.fmtAK(NAV.akTime(t.value) - 60000).replace(' ', 'T'); document.querySelector('#me-lat').value = 'abc'; document.querySelector('#me-save').click(); return true; })()"); await sleep(700);
    ok('a position that is not understood is refused, and says so', /NOT saved/.test(await b.evaluate(text('#alert'))) && !(await b.evaluate("document.querySelector('#m-entry').classList.contains('hidden')")));
    await b.evaluate(click('#me-cancel')); await sleep(500);
    ok('after Cancel the export, the database and the log are as before', (await all()) === all0);
    await edit('CTD 1 end', -7200);
    ok('an end before the start is refused', (await cast1()).end_ts === c0.end_ts && /before the start/.test(await b.evaluate(text('#alert'))));
    await b.evaluate(click('#me-cancel'));
    await edit('Beluga', -5 * 86400);
    ok('moved to a time with no track: no wrong position is kept', await b.evaluate("(e => e.lat === null && e.ts_tapped > e.ts)(LOG._st.events.find(e => e.label === 'Beluga'))"));
    await b.evaluate("(async () => { const e = LOG._st.events.find(e => e.label === 'Beluga'); e.ts = e.ts_tapped; delete e.ts_tapped; await DB.put('events', e); })().then(() => true)");
    await b.evaluate("document.querySelector('#logpanel').scrollTop = 0; document.querySelector('#l-start .op-EDNA').click(); true"); await sleep(600); await b.shot('7_log_simple.png');
    ok('samples stay out of the way until asked for', await b.evaluate("(() => { const c = document.querySelector('#l-ops'), b = [...c.querySelectorAll('button')].find(x => x.textContent === '+ Samples'); if (!b || c.querySelector('.samples')) return false; b.click(); return !!c.querySelector('.samples'); })()"));
    // ---------- related tables, through a real zip file ----------
    await b.evaluate("(async () => { const o = LOG._st.ops.find(o => o.label === 'CTD 1'); o.fields.sample_ids = 'E06-1, E06-2; \"odd, one\"'; o.notes = 'two lines,\\nand a \"quote\"'; await DB.put('ops', o); })().then(() => true)");
    const down = fs.mkdtempSync(path.join(os.tmpdir(), 'winter_tables_'));
    await b.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: down });
    await b.evaluate(click('#l-backup'));
    const zips = () => fs.readdirSync(down).filter((f) => f.endsWith('.zip') && fs.statSync(path.join(down, f)).size);
    for (let i = 0; i < 50 && !zips().length; i++) await sleep(200);
    const py = `import zipfile,csv,io,json,sys
z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None
print(json.dumps({n[:-4]:list(csv.DictReader(io.StringIO(z.read(n).decode('utf-8'),newline=''))) for n in z.namelist() if n.endswith('.csv')}|{'names':z.namelist(),'gpx':z.read('waypoints_tracks.gpx').decode('utf-8'),'full':json.loads(z.read('winter_backup.json'))}))`;
    const T = JSON.parse(require('child_process').execFileSync('python', ['-c', py, path.join(down, zips()[0])], { maxBuffer: 1e9 }).toString());
    const inZip = { names: T.names, gpx: T.gpx, full: T.full }; for (const k of Object.keys(inZip)) delete T[k];
    ok('one Backup button: tables, GPX and the complete copy in one zip', inZip.names.join() === 'devices.csv,events.csv,measurements.csv,samples.csv,tracks.csv,track_points.csv,data_dictionary.csv,waypoints_tracks.gpx,winter_backup.json' && /^winter_backup_.*\.zip$/.test(zips()[0]), [inZip.names, zips()]);
    const inDb = await b.evaluate("(async () => [(await DB.getAll('track_points')).length, (await DB.getAll('events')).length, (await DB.getLive('waypoints')).map(w => w.name)])()");
    ok('the complete copy and the GPX hold everything', inZip.full.app === 'WINTER' && inZip.full.stores.track_points.length === inDb[0] && inZip.full.stores.events.length === inDb[1] && inDb[2].length > 0 && inDb[2].every((n) => inZip.gpx.includes(`<name>${n}</name>`)) && inZip.gpx.includes('<trkpt'), inDb);
    ok('and the time of the backup is shown', (await b.evaluate(text('#s-last'))).startsWith('Last backup'));
    const cast = T.events.find((r) => r.label === 'CTD 1'), of = (v) => T.measurements.filter((r) => r.event_id === cast.event_id && r.variable === v).map((r) => r.value);
    ok('tables: the zip opens, with seven tables', Object.keys(T).join() === 'devices,events,measurements,samples,tracks,track_points,data_dictionary', Object.keys(T));
    ok('measurements are long, lists split', of('cast_depth').join() === '45' && of('sample_id').length === 4 && of('charted_depth_min').length === 1, T.measurements);
    ok('notes with commas, quotes and line breaks survive', cast.notes === 'two lines,\nand a "quote"', cast);
    const ids = (t, k) => new Set(T[t].map((r) => r[k])), leads = (t, k, to, kk) => T[t].every((r) => !r[k] || ids(to, kk).has(r[k]));
    ok('every id leads to a row, and keys are unique', leads('events', 'parent_event_id', 'events', 'event_id') && leads('events', 'transect_event_id', 'events', 'event_id') && leads('events', 'device_id', 'devices', 'device_id') && leads('measurements', 'event_id', 'events', 'event_id')
      && leads('tracks', 'device_id', 'devices', 'device_id') && leads('track_points', 'track_id', 'tracks', 'track_id') && [['events', 'event_id'], ['tracks', 'track_id'], ['track_points', 'point_id'], ['devices', 'device_id']].every(([t, k]) => ids(t, k).size === T[t].length)
      && T.events.some((r) => r.event_type === 'milestone' && r.parent_event_id === cast.event_id));
    ok('every column and variable is in the dictionary', ['devices', 'events', 'measurements', 'tracks', 'track_points'].every((t) => Object.keys(T[t][0] || {}).every((c) => T.data_dictionary.some((d) => d.table === t && d.name === c))) && T.measurements.every((m) => T.data_dictionary.some((d) => d.kind === 'variable' && d.name === m.variable)));
    console.log(T.events.slice(0, 5).map((r) => `     ${r.event_type} | ${r.label} | ${r.station} | ${r.time_utc} | ${r.latitude} | ${r.position_source}`).join('\n'));
    ok('samples lead to their cast', T.samples.length === 6 && T.samples.every((r) => r.event_id === cast.event_id) && T.samples.some((r) => r.sample_id === 'TUBE-7' && r.depth_m === '2' && r.replicate === '2' && r.volume_l === '0.5') && cast.event_code === code, T.samples);
    // ---------- links that could be wrong ----------
    const links = await b.evaluate(`(async () => { const st = LOG._st, keep = [st.ops, st.events, st.samples], c = st.ops.find(o => o.label === 'CTD 1'), t0 = c.start_ts - 9e6;
      const tr = (id, a, z) => ({ ...c, id, type: 'TRANSECT', label: id, code: id, fields: {}, start_ts: t0 + a * 1000, end_ts: t0 + z * 1000 }), ev = (id, s, op) => ({ ...keep[1][0], id, kind: 'NOTE', label: id, ts: t0 + s * 1000, op_id: op });
      const A = tr('A', 0, 100), B = tr('B', 50, 150), out = [];
      for (const pair of [[A, B], [B, A]]) { st.ops = [...pair, { ...c, fields: { ...c.fields, niskin_depths_m: '10,,30' } }, { ...c, id: 'twin' }]; st.events = [ev('under B', 70, 'B'), ev('either', 70, null), ev('only A', 20, null)];
        st.samples = [{ id: 's1', op_id: c.id, sample_id: '', depth_m: '5m', replicate: '1' }];
        const r = await LOG.buildTables(), rows = r.files.find(f => f[0] === 'events.csv')[1].split('\\r\\n').map(l => l.split(',')), h = rows[0].map(x => x.replace(/^\\ufeff/, ''));
        out.push({ on: ['under B', 'either', 'only A'].map(id => rows.find(x => x[0] === id)[h.indexOf('transect_event_id')]).join('|'), check: r.check.join('; '), seq: r.files.find(f => f[0] === 'measurements.csv')[1].split('\\r\\n').filter(l => /,(10|30),m,entered/.test(l)).map(l => l.split(',').slice(2, 4).join('=')).join() }); }
      [st.ops, st.events, st.samples] = keep; return out; })()`);
    ok('two transects at once: the one it was logged under, or none, in either order', links.every((x) => x.on === 'B||A' && /1 entries were made while two/.test(x.check)), links);
    ok('the backup names a missing ID, a depth that is not a number and a code used twice', links.every((x) => x.check.includes(`no ID on ${code}`) && /not a number/.test(x.check) && new RegExp(`same code.*${code}`).test(x.check)), links);
    ok('10,,30 keeps places 1 and 3', links.every((x) => x.seq === '1=10,3=30'), links);
    // ---------- the database: log + CTD file + nutrients ----------
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'winter_db_')), run = (...a) => require('child_process').spawnSync('python', a, { encoding: 'utf8' });
    for (const d of ['log', 'ctd', 'nutrients']) fs.mkdirSync(path.join(dbDir, d));
    fs.copyFileSync(path.join(down, zips()[0]), path.join(dbDir, 'log', zips()[0]));
    const [day, hm] = [cast.time_alaska.slice(0, 10), cast.time_alaska.slice(11)], started = `${Number(day.slice(8))} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][day.slice(5, 7) - 1]} ${day.slice(0, 4)}`;
    const cnv = (station, time, interval, bins = 45) => ['* Sea-Bird SBE19plus  Data File:', '* Temperature SN = 7156', `* cast   1 ${started} ${time} samples 1 to 1368, avg = 1, stop = mag switch`, `** Station: ${station}`,
      '# name 0 = prdM: Pressure, Strain Gauge [db]', '# name 1 = tv290C: Temperature [ITS-90, deg C]', '# name 2 = sal00: Salinity, Practical [PSU]', '# name 3 = depSM: Depth [salt water, m], lat = 60.21', '# name 4 = flag:  0.000e+00',
      `# interval = ${interval}`, '# bad_flag = -9.990e-29', '*END*', ...Array.from({ length: bins }, (_, i) => [(i + 1).toFixed(3), i === 3 ? '-9.990e-29' : (5 - i / 100).toFixed(4), (30 + i / 100).toFixed(4), (i + 1).toFixed(3), '0.0000e+00'].map((x) => x.padStart(11)).join(''))].join('\r\n');
    fs.writeFileSync(path.join(dbDir, 'ctd', 'a.cnv'), cnv(code.toLowerCase(), hm, 'decibars: 1'));
    fs.writeFileSync(path.join(dbDir, 'ctd', 'raw.cnv'), cnv(code, hm, 'seconds: 0.25'));
    fs.writeFileSync(path.join(dbDir, 'ctd', 'other.cnv'), cnv('C19990101-0000', '01:02:03', 'decibars: 1'));
    fs.writeFileSync(path.join(dbDir, 'nutrients', 'lab.csv'), `\ufeffsample_id,Depth,PO4,SiOH4,NO3\r\ntube-7,2,0.53,5.46,<0.05\r\n${code}-03,10,1.17,14.48,\r\nNOPE,1,1,1,1\r\n`);
    fs.writeFileSync(path.join(dbDir, 'nutrients', 'long.csv'), 'sample_id,analyte,value\r\nTUBE-7,NH4,NaN\r\nTUBE-7,Urea,inf\r\nTUBE-7,,3\r\n');
    fs.writeFileSync(path.join(dbDir, 'ctd', 'C20190101-0000.cnv'), cnv(code, hm, 'decibars: 1'));
    const built = run('tools/build_database.py', dbDir);
    const q = (sql) => JSON.parse(run('-c', 'import sqlite3,sys,json; print(json.dumps(sqlite3.connect(sys.argv[1]).execute(sys.argv[2]).fetchall()))', path.join(dbDir, 'winter.sqlite'), sql).stdout || 'null');
    ok('database built', built.status === 0, built.stderr);
    ok('one row per depth bin, linked to the cast', JSON.stringify(q('SELECT event_code, COUNT(*), MAX(depth_m), SUM(temperature_c IS NULL) FROM ctd_profiles GROUP BY event_code')) === JSON.stringify([[code, 45, 45, 1]]), built.stdout);
    ok('nutrients linked through the sample to the cast', JSON.stringify(q("SELECT event_code, depth_m, analyte, value, qualifier FROM nutrients_by_station WHERE sample_id = 'TUBE-7' ORDER BY analyte")) === JSON.stringify([[code, 2, 'NO3', null, '<0.05'], [code, 2, 'PO4', 0.53, null], [code, 2, 'SiOH4', 5.46, null]]) && q('SELECT COUNT(*) FROM nutrients')[0][0] === 5, q('SELECT * FROM nutrients_by_station'));
    ok('what does not match is named, not loaded', ['raw.cnv: not loaded, it is not depth-binned', 'other.cnv: not loaded, no CTD cast in the log has the code', '"NOPE" is not in the log'].every((x) => built.stdout.includes(x)), built.stdout);
    ok('NaN, infinity and an unnamed analyte are named, not loaded', ['long.csv row 2: NH4 "NaN"', 'long.csv row 3: Urea "inf"', 'long.csv row 4: no analyte'].every((x) => built.stdout.includes(x)), built.stdout);
    ok('a CTD file with two different codes is held', built.stdout.includes(`C20190101-0000.cnv: not loaded, its header says ${code} and its name says C20190101-0000`), built.stdout);
    ok('every column is in the dictionary', q("SELECT m.name, p.name FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type = 'table' AND m.name != 'data_dictionary' AND NOT EXISTS (SELECT 1 FROM data_dictionary d WHERE d.\"table\" = m.name AND d.name = p.name)").length === 0);
    fs.writeFileSync(path.join(dbDir, 'ctd', 'a.cnv'), cnv('E06', `${hm.slice(0, 6)}59`, 'decibars: 1'));
    const again = run('tools/build_database.py', dbDir);
    // the same export with faults typed into samples.csv
    const fault = (from, to) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'winter_db_')); fs.mkdirSync(path.join(d, 'log'));
      const p = run('-c', "import sys,zipfile\na=zipfile.ZipFile(sys.argv[1]); b=zipfile.ZipFile(sys.argv[2],'w')\nfor n in a.namelist():\n  t=a.read(n).decode('utf-8')\n  if n=='samples.csv':\n    assert sys.argv[3] in t; t=t.replace(sys.argv[3],sys.argv[4],1)\n  b.writestr(n,t)\nb.close()", path.join(down, zips()[0]), path.join(d, 'log', 'x.zip'), from, to);
      if (p.status) throw new Error(p.stderr);
      return run('tools/build_database.py', d); };
    const noId = fault('TUBE-7,', ','), odd = fault(`${code}-03,${cast.event_id},nutrients,10,1,`, `${code}-03,${cast.event_id},nutrients,5m,1.5,-2`);
    ok('no sample ID: stops, naming the cast and the row', noId.status === 1 && noId.stderr.includes(`no sample ID: ${code}, depth 2, replicate 2 (samples.csv row 3)`) && !/Traceback/.test(noId.stderr), noId.stderr);
    ok('impossible depth, replicate and volume: left blank and listed', odd.status === 0 && ['depth_m "5m"', 'replicate "1.5"', 'volume_l "-2"'].every((x) => odd.stdout.includes(x)), [odd.stdout, odd.stderr]);
    ok('with no code: matched by time, and says so', again.stdout.includes('a.cnv: matched by time only') && q('SELECT matched_by FROM ctd_files')[0][0] === 'time', again.stdout);
    await b.evaluate("(async () => { const o = LOG._st.ops.find(o => o.label === 'CTD 1'); o.fields.sample_ids = ''; o.notes = ''; await DB.put('ops', o); })().then(() => true)");
    ok('tables have casts, milestones, tags and track points', ['ctd', 'milestone', 'tag'].every((k) => T.events.some((r) => r.event_type === k)) && T.track_points.length > 0, T.events.map((r) => r.event_type));
    ok('CTD row has station and position', cast.station === 'E06' && cast.latitude.startsWith('60.1'), cast);
    ok('events and track points are in time order', [T.events, T.track_points].every((t) => t.every((r, i) => !i || t[i - 1].time_utc <= r.time_utc)));
    await b.evaluate(click('#tabs button[data-tab=nav]'));
    await sleep(500);
    await b.evaluate("APP.state.map.setView([60.116, -152.6], 13); true");
    await sleep(1500);
    await b.shot('5_events_on_map.png');
    ok('no JavaScript errors', b.errors.length === 0, b.errors);
  } catch (err) {
    failed++;
    console.log('FAIL exception', err.message);
  } finally {
    b.close();
    srv.close();
    console.log(`\n${passed} passed, ${failed} failed. Screenshots in ${SHOTS}`);
    setTimeout(() => process.exit(failed ? 1 : 0), 500);
  }
})();
