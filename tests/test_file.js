// The app opened straight from its folder (file://) in headless Chrome:  node tests/test_file.js
const { serve, launch, sleep, SHOTS } = require('./test_browser.js');
const fs = require('fs'), os = require('os'), path = require('path');
let failed = 0;
const ok = (name, cond, got) => { if (!cond) failed++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : JSON.stringify(got)); };
(async () => {
  const srv = await serve();
  const b = await launch(srv.address().port, fs.mkdtempSync(path.join(os.tmpdir(), 'winter_file_')));
  try {
    await b.go('file:///' + path.resolve(__dirname, '..', 'index.html').replace(/\\/g, '/'));
    ok('chart loads', await b.waitFor('APP.state.chartLoaded', 60000));
    ok('eDNA sites', await b.waitFor('APP.state.plan.length === 12', 5000));
    await b.evaluate("setBase('bathy'); true");
    ok('bathymetry loads', await b.waitFor('BATHY.ready() && Math.abs(BATHY.depthAt(60.05, -152.40) - 41.49) < 0.3', 10000));
    ok('satellite picture', await b.waitFor("APP.state.items.find(i => i.key === 'land').layer.getLayers().find(l => l.feature.geometry.type !== 'Point').options.fillOpacity === 0", 20000));
    ok('no red banner', await b.evaluate("document.querySelector('#alert').classList.contains('hidden')"), await b.evaluate("document.querySelector('#alert').textContent"));
    await b.evaluate("document.querySelector('#b-options').click(); true"); await sleep(500);
    ok('Options says it is a local copy, and Sync time is off', await b.evaluate("document.querySelector('#o-ready').textContent.startsWith('Local copy') && document.querySelector('#o-clock').disabled && document.querySelector('#o-clock-info').textContent.startsWith('Local copy')"));
    ok('nothing claims there is no internet', !(await b.evaluate("/internet|not saved|not synced/i.test(document.querySelector('#alert:not(.hidden)')?.textContent)")));
    await sleep(800); await b.shot('f1_from_folder.png');
    await b.evaluate("document.querySelector('#tabs button[data-tab=log]').click(); true"); await sleep(1500); await b.shot('f2_log.png');
    ok('Log tab: no notice about the website', !(await b.evaluate("/oceanbight|do not log/i.test(document.body.textContent)")));
    ok('no JavaScript errors', b.errors.length === 0, b.errors);
  } catch (err) { failed++; console.log('FAIL exception', err.message); }
  b.close(); srv.close();
  setTimeout(() => process.exit(failed ? 1 : 0), 500);
})();
