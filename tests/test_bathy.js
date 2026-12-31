// The bathymetry base map in headless Chrome:  node tests/test_bathy.js [SCREENSHOT_DIR]
const { serve, launch, click, text, sleep, SHOTS } = require('./test_browser.js');
const fs = require('fs'), os = require('os'), path = require('path');
let passed = 0, failed = 0;
const ok = (name, cond, got) => { if (cond) passed++; else failed++; console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : JSON.stringify(got)); };
const pick = (label) => `([...document.querySelectorAll('#base-list label')].find(l => l.textContent.startsWith('${label}')).querySelector('input').click(), true)`;
const has = (key) => `APP.state.map.hasLayer(APP.state.items.find(i => i.key === '${key}').layer)`;

(async () => {
  const srv = await serve();
  const b = await launch(srv.address().port, fs.mkdtempSync(path.join(os.tmpdir(), 'winter_bathy_')));
  try {
    await b.gps(60.05, -152.40);
    await b.go(`${b.origin}/index.html`);
    await b.waitFor('APP.state.chartLoaded', 60000);
    const land = "(() => { const i = APP.state.items.find(i => i.key === 'land').layer.getLayers().find(l => l.feature.geometry.type !== 'Point'); return i.options.fillOpacity; })()";
    ok('satellite picture on land: loaded, land fill off', await b.waitFor(`${has('modis')} && ${land} === 0`), await b.evaluate(land));
    await b.evaluate("setLayer(APP.state.items.find(i => i.key === 'modis'), false); true");
    ok('picture off: land fill back', await b.waitFor(`${land} === 1`, 3000));
    await b.evaluate("setLayer(APP.state.items.find(i => i.key === 'modis'), true); true");
    ok('picture on again', await b.waitFor(`${land} === 0`, 3000));
    for (const [n, z] of [['m1_wide', 8], ['m2_mid', 11]]) { await b.evaluate(`APP.state.map.setView([60.08, -152.6], ${z}, { animate: false }); true`); await sleep(1200); await b.shot(`${n}.png`); }
    await b.evaluate(click('#b-gps'));
    await b.waitFor('APP.state.fix');
    await b.evaluate(click('#b-layers'));
    ok('bathymetry is the default base map', (await b.evaluate("document.querySelector('#base-list input:checked').parentElement.textContent")).startsWith('Bathymetry'));
    ok('grid loads', await b.waitFor('BATHY.ready()'));
    await b.waitFor("document.querySelector('#r-where').textContent.startsWith('Grid')", 5000);
    ok('readout is from the grid', (await b.evaluate(text('#r-where'))) === 'Grid depth at boat', await b.evaluate(text('#r-where')));
    // read from CI_bath.tif with terra, bilinear
    const got = await b.evaluate('[[60.12,-152.60],[60.10,-152.55],[60.05,-152.40],[59.9,-152.3]].map(([y, x]) => BATHY.depthAt(y, x))');
    const want = [12.79, 9.16, 41.49, 75.99];
    ok('depths match the source raster within 0.3 m', got.every((d, i) => Math.abs(d - want[i]) < 0.3), got);
    ok('no depth on land or off the grid', await b.evaluate('BATHY.depthAt(60.2, -153.3) === null && BATHY.depthAt(58, -152) === null'));
    ok('vector depth areas off, land on', await b.evaluate(`!${has('depth')} && ${has('land')}`));
    ok('depth key is for the bathymetry', (await b.evaluate(text('#depth-key-title'))).startsWith('Bathymetry'));
    const cmp = await b.evaluate(`(() => { const d = CHART.soundg.features.map(f => { const [x, y] = f.geometry.coordinates, g = BATHY.depthAt(y, x); return g === null || f.properties.DEPTH == null ? null : g - f.properties.DEPTH; }).filter(v => v !== null).sort((a, b) => a - b);
      return { n: d.length, p: [0.05, 0.25, 0.5, 0.75, 0.95].map(q => +d[Math.floor(q * d.length)].toFixed(2)) }; })()`);
    console.log(`     grid minus charted sounding, m (5, 25, 50, 75, 95%): ${cmp.p.join(', ')}; n = ${cmp.n}`);
    ok('grid agrees with the charted soundings (median within 1.5 m)', cmp.n > 500 && Math.abs(cmp.p[2]) < 1.5, cmp);
    const pan = `new Promise(r => { const t = performance.now(), g = Object.values(APP.state.map._layers).find(l => l.createTile && l._map); for (let i = 0; i < 10; i++) g.createTile({ x: 156 + i % 2, y: 594 + i % 2, z: 11 }); r((performance.now() - t) / 10); })`;
    console.log(`     ms per tile: ${(await b.evaluate(pan)).toFixed(1)}`);
    await sleep(500); await b.shot('b1_layers.png');
    await b.evaluate(click('.panel:not(.hidden) .close'));
    for (const [n, z] of [['b2_wide', 9], ['b3_mid', 12], ['b4_close', 15]]) { await b.evaluate(`APP.state.map.setView([60.08, -152.5], ${z}, { animate: false }); true`); await sleep(1200); await b.shot(`${n}.png`); }

    ok('grid saved on the device', await b.waitFor("caches.match('data/bathy.bin', { ignoreSearch: true }).then(r => !!r)", 90000));
    await b.evaluate('navigator.serviceWorker.ready.then(() => true)');
    await b.waitFor('navigator.serviceWorker.controller !== null');
    srv.close(); srv.closeAllConnections();
    await b.go(`${b.origin}/index.html`);
    ok('reopens with no signal, bathymetry still chosen', await b.waitFor('APP.state.chartLoaded && BATHY.ready()', 60000));
    ok('satellite picture with no signal', await b.waitFor(`${land} === 0`, 5000));
    await b.evaluate(click('#b-layers'));
    await b.evaluate(pick('Vector chart'));
    ok('back to the vector chart: depth areas on, charted depth', await b.evaluate(`${has('depth')} && ${has('land')} && document.querySelector('#r-where').textContent.startsWith('Charted')`));
    ok('no JavaScript errors', b.errors.length === 0, b.errors);
  } catch (err) { failed++; console.log('FAIL exception', err.message); }
  b.close(); srv.close();
  console.log(`\n${passed} passed, ${failed} failed. Screenshots in ${SHOTS}`);
  setTimeout(() => process.exit(failed ? 1 : 0), 500);
})();
