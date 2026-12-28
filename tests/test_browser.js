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
    ok('export reminder for old unexported data', await b.waitFor("!document.querySelector('#map-state').classList.contains('hidden') && document.querySelector('#map-state').textContent.includes('Export')", 5000),
      await b.evaluate("[APP.state.exportDue, APP.setting('exported','0'), APP.state.tracks.map(t => [t.imported, t.first && (Date.now() - t.first.ts) / 3600000, t.last && (Date.now()-t.last.ts)/3600000])]"));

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
    const csv = await b.evaluate('LOG.buildCSV().then(r => r.csv)');
    const lines = csv.trim().split('\r\n');
    const head = lines[0].split(',');
    const row = (pred) => lines.slice(1).map((l) => l.split(',')).find(pred);
    ok('CSV has OP, MILESTONE, TAG and TRACK rows', ['OP', 'MILESTONE', 'TAG', 'TRACK'].every((k) => lines.some((l) => l.split(',')[1] === k)), lines.map((l) => l.split(',')[1]));
    const ctd = row((r) => r[1] === 'OP' && r[4] === 'CTD 1');
    ok('CTD row has station, cast depth, position, charted depth', ctd && ctd[5] === 'E06' && ctd[head.indexOf('cast_depth_m')] === '45' && ctd[head.indexOf('lat')].startsWith('60.11') && ctd[head.indexOf('charted_depth_m_mllw')] !== '', ctd);
    ok('CSV is in time order', (() => { const ts = lines.slice(1).map((l) => l.split(',')[head.indexOf('ts_utc')]); return ts.every((t, i) => !i || ts[i - 1] <= t); })());
    console.log('     CSV header:', lines[0]);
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
