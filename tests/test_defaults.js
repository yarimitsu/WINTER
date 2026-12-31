// Default layers and view, a position outside Cook Inlet, and the GPS lost note, in headless
// Chrome:  node tests/test_defaults.js [SCREENSHOT_DIR]
const { serve, launch, click, text, sleep, SHOTS } = require('./test_browser.js');
const fs = require('fs'), os = require('os'), path = require('path');
let passed = 0, failed = 0;
const ok = (name, cond, got) => { if (cond) passed++; else failed++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : JSON.stringify(got)); };
const shown = "APP.state.items.filter(i => APP.state.map.hasLayer(i.layer)).map(i => i.key).sort().join(' ')";
const center = '(c => [c.lat, c.lng, APP.state.map.getZoom()])(APP.state.map.getCenter())';
const near = (c, lat, lon) => Math.abs(c[0] - lat) < 0.02 && Math.abs(c[1] - lon) < 0.02;
const DEFAULT_ON = 'aid birdtx cable coast contour events land modis mooring plan sumtx sumtxb track wpt';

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
    await b.evaluate("APP.state.rec = { savedAt: Date.now() - 100000 }; checkStale(); true");
    ok('recording with no points saved is still a banner', await b.evaluate("!document.querySelector('#alert').classList.contains('hidden') && /NO track points/.test(document.querySelector('#alert').textContent)"));
    await b.evaluate('APP.state.rec = null; true');
    await b.gps(60.131, -152.61);
    ok('position back: the note goes', await b.waitFor("document.querySelector('#gps-lost').classList.contains('hidden')", 5000));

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
