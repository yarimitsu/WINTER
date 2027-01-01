// The phone layout: one thin row, the buttons behind Menu, and the map in between.
// Run: node tests/test_phone.js [screenshot folder]
const fs = require('fs'), os = require('os'), path = require('path');
const { serve, launch, sleep } = require('./test_browser.js');
let pass = 0, fail = 0;
const ok = (n, c, x) => { if (c) pass++; else fail++; console.log(`${c ? 'PASS' : 'FAIL'} ${n} ${c ? '' : JSON.stringify(x)}`); };
const click = (s) => `document.querySelector('${s}').click(); true`;
const shown = (s) => `(() => { const r = document.querySelector('${s}').getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; })()`;
// the row: its height, and anything cut off, off the screen or overlapping
const ROW = `(() => { const R = document.querySelector('#readout'), r = R.getBoundingClientRect(), bad = [];
  const kids = [...R.children].filter(e => e.offsetWidth), boxes = kids.map(e => e.getBoundingClientRect());
  kids.forEach((e, i) => { const b = boxes[i]; if (b.left < -0.5 || b.right > innerWidth + 0.5 || (i && b.left < boxes[i - 1].right - 0.5)) bad.push('place ' + (e.id || e.className)); });
  for (const e of R.querySelectorAll('.cell, .cell *, #tabs button')) { if (!e.offsetWidth) continue; const p = e.closest('.cell, #tabs').getBoundingClientRect(), b = e.getBoundingClientRect();
    if (e.scrollWidth > e.clientWidth + 1 && e.clientWidth || b.right > p.right + 0.5 || b.bottom > r.bottom + 0.5 || b.top < r.top - 0.5) bad.push('cut ' + (e.id || e.className) + ' ' + e.textContent); }
  return { height: r.height, bad, map: document.querySelector('#map').getBoundingClientRect().height / innerHeight, size: APP.state.map.getSize().y - document.querySelector('#map').clientHeight }; })()`;

(async () => {
  const srv = await serve(), port = srv.address().port;
  const size = async (b, w, h) => { await b.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true }); await b.send('Emulation.setTouchEmulationEnabled', { enabled: true }); await sleep(500); };
  const start = async () => launch(port, fs.mkdtempSync(path.join(os.tmpdir(), 'winter_phone_')));
  const SIZES = [[360, 640], [390, 760], [760, 360], [844, 390]];
  const row = async (b, what) => { for (const [w, h] of SIZES) { await size(b, w, h); const r = await b.evaluate(ROW); ok(`${what}, ${w}x${h}: one thin row, nothing cut off`, r.height <= 50 && !r.bad.length && Math.abs(r.size) < 1, r); } };

  const withGps = async () => {
    const b = await start(); await size(b, 390, 760); await b.gps(60.05, -152.4);
    await b.go(`${b.origin}/index.html`); await b.waitFor('APP.state.chartLoaded && LOG._st.ready && APP.state.fix', 60000);
    await b.evaluate("APP.state.cfg.device_label = 'Phone'; true");
    const r = await b.evaluate(ROW);
    ok('the map has at least 90% of the height', r.map >= 0.9, r);
    ok('buttons are hidden, Menu is there', await b.evaluate(`!document.querySelector('#buttons').offsetWidth && ${shown('#b-menu')}`));
    await b.shot('phone_map.png');
    for (const [w, h] of SIZES) {
      await size(b, w, h); await b.evaluate(click('#b-menu'));
      const off = await b.evaluate(`[...document.querySelectorAll('#buttons button')].filter(e => { const r = e.getBoundingClientRect(), m = document.querySelector('#b-menu').getBoundingClientRect(), t = document.querySelector('#readout').getBoundingClientRect(); return !r.width || r.left < 0 || r.right > innerWidth || r.top < t.bottom || r.bottom > m.top || r.height < 44 || e.scrollWidth > e.clientWidth; }).map(e => e.id)`);
      ok(`${w}x${h}: Menu opens all seven buttons, on the screen`, off.length === 0 && await b.evaluate("document.querySelectorAll('#buttons button').length === 7"), off);
      await b.shot(`phone_menu_${w}.png`); await b.evaluate(click('#b-menu'));
      ok(`${w}x${h}: a second tap closes it`, await b.evaluate("!document.querySelector('#buttons').offsetWidth"));
    }
    await size(b, 390, 760); await b.evaluate(click('#b-menu'));
    for (const type of ['touchStart', 'touchEnd']) await b.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchStart' ? [{ x: 120, y: 380 }] : [] });
    ok('a tap on the map closes it', await b.waitFor("!document.querySelector('#buttons').offsetWidth", 3000));
    await sleep(600); ok('and the depth says it is for the tap', await b.evaluate("document.querySelector('#r-where').dataset.short === 'Depth at tap'"));
    await b.evaluate(click('#b-menu')); await b.evaluate(click('#b-layers'));
    ok('choosing one closes it and opens the panel', await b.evaluate(`!document.querySelector('#buttons').offsetWidth && ${shown('#p-layers .close')}`));
    await b.evaluate(click('#p-layers .close'));
    await b.evaluate(click('#b-menu')); await b.evaluate(click('#b-track'));
    ok('recording shows on Menu while it is closed', await b.waitFor("APP.isRecording() && document.querySelector('#b-menu').classList.contains('rec') && getComputedStyle(document.querySelector('#b-menu'), '::before').content !== 'none'", 5000));

    // the widest things each cell can show
    await b.evaluate("window.fill = (d) => { document.querySelector('#r-sog').textContent = '12.8 kn'; document.querySelector('#r-cog').textContent = NAV.fmtBearing(288); document.querySelector('#r-pos').textContent = NAV.fmtLatLon(-59.99999, -152.99999); document.querySelector('#r-depth').textContent = d; }; APP.state.touched = null; APP.state.cross.remove(); showDepth(); showDepth = () => {}; onFix = () => {}; true");
    await b.evaluate("fill('1,234 ft'); true"); await row(b, 'moving boat');
    await size(b, 360, 640); await b.shot('phone_moving_360.png'); await size(b, 760, 360); await b.shot('phone_moving_760.png');
    await b.evaluate("fill('600 to 1,200 ft'); document.querySelector('#r-depth').classList.add('long'); true"); await row(b, 'depth range');
    await size(b, 360, 640); await b.shot('phone_range_360.png');

    await b.evaluate("runLine('NE LowerCookInlet 07', [[60.05, -152.4], [60.05, -152.0]]); true");
    for (const [w, h] of SIZES) { await size(b, w, h); ok(`${w}x${h}: going to a line: the bar and its buttons are on the screen, clear of Menu`, await b.evaluate(`${shown('#goto')} && ${shown('#g-stop')} && ${shown('#g-rev')} && document.querySelector('#goto').getBoundingClientRect().bottom <= document.querySelector('#b-menu').getBoundingClientRect().top`), await b.evaluate("JSON.stringify(document.querySelector('#goto').getBoundingClientRect())")); await b.shot(`phone_goto_${w}.png`);
      const hit = await b.evaluate("(() => { const r = [...document.querySelectorAll('#goto .g-name, #g-info, #goto .g-btns')].map(e => { const t = document.createRange(); t.selectNodeContents(e); const a = t.getBoundingClientRect(), c = e.getBoundingClientRect(); return e.className === 'g-name' ? c : a; }); const out = []; for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) if (r[i].left < r[j].right - 1 && r[j].left < r[i].right - 1 && r[i].top < r[j].bottom - 1 && r[j].top < r[i].bottom - 1) out.push([i, j]); return out; })()");
      ok(`${w}x${h}: nothing in that bar overlaps`, hit.length === 0, hit); }

    for (const [w, h] of [[360, 640], [760, 360]]) {
      await size(b, w, h); await b.evaluate(click('#tabs button[data-tab=log]')); await sleep(300);
      const x = await b.evaluate(ROW);
      ok(`${w}x${h}: Log opens, with a way back`, x.height <= 50 && !x.bad.length && await b.evaluate(`${shown('#tabs button[data-tab=nav]')} && !document.querySelector('#b-menu').offsetWidth && !document.querySelector('#goto').offsetWidth`), x);
      await b.evaluate("say('A message in the log', false, 3000); true");
      ok(`${w}x${h}: messages in the log are on the screen`, await b.evaluate(shown('#alert')));
      await b.shot(`phone_log_${w}.png`);
      await b.evaluate(click('#tabs button[data-tab=nav]')); await sleep(300);
      ok(`${w}x${h}: and back to the map`, await b.evaluate(`${shown('#b-menu')} && ${shown('#tabs button[data-tab=log]')}`));
    }
    return b;
  };

  // a colleague who opens the link: not asked for a position yet, then waiting, then far from Cook Inlet
  const noGps = async () => {
    const b = await start(); await size(b, 360, 640);
    await b.go(`${b.origin}/index.html`); await b.waitFor('APP.state.chartLoaded && LOG._st.ready', 60000);
    await b.evaluate("document.querySelector('#b-gps').classList.remove('hidden'); document.querySelector('#r-pos').textContent = ''; true");
    await row(b, 'not asked for the position yet'); await size(b, 360, 640); await b.shot('phone_nogps_360.png');
    await b.evaluate("document.querySelector('#b-gps').classList.add('hidden'); document.querySelector('#r-pos').textContent = 'Waiting for GPS'; true");
    await row(b, 'waiting for GPS');
    await b.gps(61.2, -149.0); await b.evaluate('startGPS(); true'); await b.waitFor('APP.state.fix', 15000);
    await row(b, 'outside Cook Inlet');
    // location refused: said once, then a small note in the corner; never a box that stays
    await size(b, 360, 640);
    await b.evaluate("APP.state.fix = null; APP.state.msgUntil = 0; true");
    // the real refusal, from the browser
    await b.send('Browser.setPermission', { permission: { name: 'geolocation' }, setting: 'denied', origin: b.origin }); await b.evaluate('GPS.startDevice(); true'); await b.waitFor('APP.state.gpsError', 10000);
    ok('location refused: says to turn on location, with a way to try again', await b.evaluate(`${shown('#alert')} && ${shown('#b-gps')} && /^Turn on location/.test(document.querySelector('#alert').textContent)`), await b.evaluate("[APP.state.gpsError, document.querySelector('#alert').textContent]")); await b.shot('phone_refused_360.png');
    await b.evaluate('APP.state.msgUntil = 0; checkStale(); true');
    ok('then only a small note stays', await b.evaluate("document.querySelector('#alert').classList.contains('hidden') && document.querySelector('#gps-lost').textContent === 'Turn on location' && !document.querySelector('#gps-lost').classList.contains('hidden')"));
    await b.evaluate("APP.state.follow = true; window.startGPS = () => {}; document.querySelector('#b-mark').click(); true");
    ok('Mark with no GPS: a short, plain instruction', await b.evaluate("(a => a.classList.contains('info') && /Press and hold the map/.test(a.textContent))(document.querySelector('#alert'))")); await b.shot('phone_mark_360.png');
    // a tablet keeps every button on the map
    await size(b, 1280, 800);
    ok('tablet: all buttons on the map, no Menu, both tabs', await b.evaluate("!document.querySelector('#b-menu').offsetWidth && [...document.querySelectorAll('#buttons button, #tabs button')].every(e => e.offsetWidth)"));
    await b.evaluate("document.querySelector('#b-mark').click(); true"); await b.shot('tablet_mark.png');
    await b.evaluate("say('NOT saved: example', true, 5000); true"); await b.shot('tablet_failed.png');
    return b;
  };
  for (const b of await Promise.all([withGps(), noGps()])) { ok('no JavaScript errors', b.errors.length === 0, b.errors); b.close(); }
  console.log(`\n${pass} passed, ${fail} failed`);
  srv.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
