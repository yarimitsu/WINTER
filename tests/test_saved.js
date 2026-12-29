// Map files are downloaded once and then opened from the device, in headless Chrome:  node tests/test_saved.js
const { launch, sleep, serve } = require('./test_browser.js');
const { execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
let passed = 0, failed = 0;
const ok = (name, cond, got) => { if (cond) passed++; else failed++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : JSON.stringify(got)); };
const served = (f) => { const b = fs.readFileSync(path.join(ROOT, f)); return /\.(js|gpx)$/.test(f) ? Buffer.from(b.toString('latin1').replace(/\r\n/g, '\n'), 'latin1') : b; };

(async () => {
  const srv = await serve(), port = srv.address().port, normal = srv.listeners('request')[0];
  const over = new Map(); let hits = [], slow = false;
  srv.removeAllListeners('request');
  srv.on('request', async (q, r) => {
    const f = q.url.split('?')[0].slice(1); hits.push(f);
    if (over.has(f) || (f.startsWith('data/') && fs.existsSync(path.join(ROOT, f)))) {
      const b = over.get(f) || served(f);
      r.writeHead(200, { 'Content-Type': f.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' });
      if (slow && b.length > 1e7) for (let i = 0; i < 8; i++) { r.write(b.subarray(i * b.length / 8, (i + 1) * b.length / 8)); await sleep(400); } else r.write(b);
      r.end();
    } else normal(q, r);
  });
  const maps = () => { const h = hits.filter((f) => f.startsWith('data/')); hits = []; return h; };
  const profiles = [0, 1].map(() => fs.mkdtempSync(path.join(os.tmpdir(), 'winter_saved_')));
  const errors = [];
  const session = async (profile, fn) => { const b = await launch(port, profile); try { return await fn(b); } finally { errors.push(...b.errors); const gone = new Promise((r) => b.chrome.on('exit', r)); await b.send('Browser.close').catch(() => {}); await Promise.race([gone, sleep(5000)]); b.close(); } };
  const open = async (b) => { await b.go(`${b.origin}/index.html`); return b.waitFor('APP.state.chartLoaded', 60000); };
  try {
    slow = true;
    await session(profiles[0], async (b) => {
      await b.go(`${b.origin}/index.html`);
      ok('first open: says it is saving, and how far it is', await b.waitFor("/Saving the maps on this device: [1-9]\\d?% of 45 MB/.test(document.querySelector('#loading').textContent)", 30000), await b.evaluate("document.querySelector('#loading').textContent"));
      ok('first open: chart loads', await b.waitFor('APP.state.chartLoaded', 60000));
      const m = maps(); ok('first open: the chart is downloaded once', m.filter((f) => f === 'data/chart_data.js').length === 1 && m.filter((f) => f === 'data/bathy.bin').length === 1, m);
      await b.evaluate("document.querySelector('#tabs button[data-tab=log]').click(); true");
      ok('Log tab asks for the device name the first time', await b.waitFor("!document.querySelector('#m-device').classList.contains('hidden')", 8000));
      await b.evaluate("document.querySelector('#md-name').value = 'Laptop 1'; document.querySelector('#md-save').click(); true"); await sleep(500);
      ok('Options says it is saved', await b.waitFor("document.querySelector('#o-ready').textContent.startsWith('Yes')", 8000));
    });
    slow = false;
    await session(profiles[0], async (b) => {
      ok('reopened: chart loads', await open(b)); await sleep(800);
      let m = maps(); ok('reopened: no map file is downloaded', m.length === 0, m);
      await b.waitFor('LOG._st.ready', 8000); await b.evaluate("document.querySelector('#tabs button[data-tab=log]').click(); true"); await sleep(500);
      ok('reopened: the device name is remembered and not asked again', await b.evaluate("document.querySelector('#l-device').textContent === 'Laptop 1' && document.querySelector('#m-device').classList.contains('hidden')"));
      await b.send('Page.reload', { ignoreCache: true }); await sleep(300);
      ok('forced refresh: chart loads', await b.waitFor('APP.state.chartLoaded', 60000));
      m = maps(); ok('forced refresh: chart not downloaded', !m.includes('data/chart_data.js'), m);
      await sleep(3000); const late = maps();       // a forced refresh may fetch the small ones, on a busy computer after the chart is up
      ok('nor afterwards', !late.includes('data/chart_data.js'), late); console.log('     fetched by the forced refresh:', [...m, ...late].join(' ') || 'nothing');
    });
    // a new version of the app in which only the eDNA sites changed
    const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    over.set('sw.js', Buffer.from(sw.replace(/APP_VERSION = '\w+'/, "APP_VERSION = 'next'").replace(/('data\/plan.gpx': \[')\w+/, '$1changed')));
    await session(profiles[0], async (b) => {
      await open(b);
      ok('new version installs', await b.waitFor("caches.keys().then(k => k.includes('winter-app-next') && k.filter(x => x.startsWith('winter-app-')).length === 1)", 30000));
      const m = maps(); ok('only the changed map file is downloaded', m.join() === 'data/plan.gpx', m);
      ok('one copy of each is kept', (await b.evaluate("caches.open('winter-mapdata').then(c => c.keys()).then(k => k.length)")) === 4);
    });
    over.clear();
    // a device that has the version now on the website: its maps are taken over
    const old = execFileSync('git', ['show', '29a96fa:sw.js'], { cwd: ROOT });
    over.set('sw.js', old);
    await session(profiles[1], async (b) => {
      await b.go(`${b.origin}/manifest.json`);
      await b.evaluate("navigator.serviceWorker.register('sw.js').then(() => true)");
      ok('previous version saved', await b.waitFor("caches.match('data/plan.gpx').then(r => !!r)", 60000)); await sleep(1000);
    });
    over.clear(); maps();
    await session(profiles[1], async (b) => {
      ok('updating from the previous version: chart loads', await open(b));
      ok('maps taken over', await b.waitFor("caches.keys().then(k => !k.some(x => x.startsWith('winter-data-')))", 40000));
      const m = maps(); ok('without downloading them', m.length === 0, m);
      ok('reopens', await open(b)); srv.close(); srv.closeAllConnections();
      ok('and with no signal', await open(b));
    });
    ok('no JavaScript errors', errors.length === 0, errors);
  } catch (err) { failed++; console.log('FAIL exception', err.stack); }
  srv.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  setTimeout(() => process.exit(failed ? 1 : 0), 300);
})();
