// gps.js - this device's GPS. No database and no DOM: produces fixes and status
// messages and hands them to callbacks.
//
// One fix shape: {lat, lon, acc, sog (m/s or null), cog (deg T or null), ts, source, feed, gps_time}
//   ts       - this device's clock when the fix arrived (joins with every log record)
//   gps_time - the receiver's own UTC, where it gives one (serial RMC only)
//   source   - 'device': navigator.geolocation, the tablet's own GPS chip.
//              'serial': a USB GPS puck read by the page itself (Web Serial API), in Chrome or
//              Edge on a laptop. A COM port can be held by one program only (see README).
//              'laptop-location': Windows' own guess from wifi or the internet address. Shown
//              on the map, but never recorded: it can be far off, and entries do better with
//              no position, which they get from another device's GPS when merged.
//   feed     - the name of the source in the backup's tables
//
// A device has one GPS or none. While a puck is connected nothing else is used.

const GPS = (() => {
  const STALE_MS = 15000;          // no data this long = warn
  const DEAD_MS = 30000;           // serial silent this long = reopen the port
  const RECONNECT_MS = 3000;
  const RMC_PREFERENCE_MS = 5000;  // use GGA only when no RMC has come for this long
  const MAX_SPEED_MS = 25;         // about 49 kn: anything faster between fixes is a GPS jump
  const DEVICE = 'built-in GPS', PUCK = 'GPS puck';
  const LAPTOP = typeof navigator !== 'undefined' && /Windows NT/.test(navigator.userAgent);

  const cb = { onFix: () => {}, onStatus: () => {} };
  let watchId = null;
  let puck = null;                 // the serial session, if one is connected
  let last = null;
  const status = (msg, bad = false) => cb.onStatus(msg, bad);

  // Speed and course from successive fixes, for receivers that report neither
  function fillMotion(fix) {
    const p = last && last.source === fix.source ? last : null;
    if ((fix.sog !== null && fix.cog !== null) || !p) return fix;
    const dt = (fix.ts - p.ts) / 1000;
    if (dt <= 0 || dt > 10) return fix;
    const d = NAV.distanceM(p.lat, p.lon, fix.lat, fix.lon);
    if (d / dt > MAX_SPEED_MS) return fix;           // a position jump, not boat speed
    if (fix.sog === null) fix.sog = d / dt;
    if (fix.cog === null && d > 5) fix.cog = NAV.bearing(p.lat, p.lon, fix.lat, fix.lon);
    return fix;
  }
  function emit(fix) { last = fillMotion(fix); cb.onFix(last); }

  // ---------- device location ----------
  function startDevice() {
    if (!navigator.geolocation) { if (!puck) status('This device has no location service.', true); return; }
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = navigator.geolocation.watchPosition((p) => {
      if (puck) return;
      const c = p.coords;
      emit({ feed: DEVICE, lat: c.latitude, lon: c.longitude, acc: c.accuracy, ts: Date.now(), source: LAPTOP ? 'laptop-location' : 'device', gps_time: null, fix_time: p.timestamp || null,
        sog: Number.isFinite(c.speed) ? c.speed : null,
        cog: Number.isFinite(c.heading) && c.speed > 0.3 ? c.heading : null });
    }, (e) => {
      if (puck) return;
      status(e.code === e.PERMISSION_DENIED ? 'Turn on location on this device, and for this site in the browser.'
        : e.code === e.TIMEOUT ? 'No GPS position yet. Still trying.' : 'No GPS position. Check that location is turned on.', true);
    }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 });
  }

  // ---------- serial NMEA ----------
  const serialSupported = () => typeof navigator !== 'undefined' && 'serial' in navigator;

  function lineBuffer(onLine) {
    let buf = '';
    return (chunk) => {
      buf += chunk;
      if (buf.length > 4096) buf = buf.slice(-1024);     // no newlines: wrong baud rate or not NMEA
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) { const l = buf.slice(0, nl); buf = buf.slice(nl + 1); if (l.trim()) onLine(l); }
    };
  }

  function handleLine(s, line) {
    s.lastData = Date.now();
    const p = NAV.parseNMEA(line);
    if (!p) return;
    const now = Date.now();
    if (p.type === 'VTG') { s.lastVtg = { ...p, at: now }; return; }
    if (p.type === 'RMC') s.lastRmc = now;
    else if (now - s.lastRmc < RMC_PREFERENCE_MS) return;
    const vtg = s.lastVtg && now - s.lastVtg.at < 3000 ? s.lastVtg : null;
    emit({ feed: PUCK, lat: p.lat, lon: p.lon, acc: p.hdop ? p.hdop * 5 : null, ts: now, source: 'serial', gps_time: p.gps_time,
      sog: p.sog ?? (vtg ? vtg.sog : null), cog: p.cog ?? (vtg ? vtg.cog : null) });
  }

  async function readLoop(s) {
    const dec = new TextDecoderStream();
    const closed = s.port.readable.pipeTo(dec.writable).catch(() => {});
    const reader = dec.readable.getReader();
    s.reader = reader;
    const feed = lineBuffer((l) => handleLine(s, l));
    try {
      for (;;) { const { value, done } = await reader.read(); if (done) break; if (value) feed(value); }
    } finally {
      try { reader.releaseLock(); } catch (_) { /* released */ }
      s.reader = null;
      await closed;
    }
  }

  function watchSilence(s) {
    clearInterval(s.staleTimer);
    s.staleTimer = setInterval(() => {
      const age = Date.now() - s.lastData;
      if (age > DEAD_MS) {
        status(`${PUCK}: no GPS data for ${Math.round(age / 1000)} s. Reopening the port.`, true);
        s.lastData = Date.now();
        if (s.reader) s.reader.cancel().catch(() => {});
      } else if (age > STALE_MS) status(`${PUCK}: no GPS data for ${Math.round(age / 1000)} s. Check the GPS cable.`, true);
    }, 5000);
  }

  async function closePort(s) {
    if (s.reader) { try { await s.reader.cancel(); } catch (_) { /* gone */ } }
    try { await s.port.close(); } catch (_) { /* closed */ }
  }

  const info = (port) => { const i = port.getInfo ? port.getInfo() : {}; return `${i.usbVendorId ?? ''}:${i.usbProductId ?? ''}`; };
  const openFailure = (err) => `Could not open the ${PUCK}: ${err && err.message ? err.message : err}. ` +
    'A COM port can be used by only one program at a time. If the EK80 (or another program or tab) has it, ' +
    'see README "GPS on the laptop".';

  // Runs for the rest of the session; reconnects after an unplug or sleep. The port is already open.
  async function run(s) {
    let opened = true;
    while (s.keep) {
      try {
        if (!opened) await s.port.open({ baudRate: s.baud });
        opened = false;
        s.lastData = Date.now();
        watchSilence(s);
        status(`${PUCK} connected at ${s.baud} baud. Waiting for a fix.`);
        await readLoop(s);
        if (s.keep) status(`${PUCK} disconnected. Retrying.`, true);
      } catch (err) {
        if (s.keep) status(`${PUCK}: ${err.message}. Retrying.`, true);
      }
      clearInterval(s.staleTimer);
      await closePort(s);
      if (!s.keep) break;
      await new Promise((r) => { setTimeout(r, RECONNECT_MS); });
      // Plugged back in, it may be a new port object
      const granted = await navigator.serial.getPorts();
      s.port = granted.find((p) => p === s.port) || granted.find((p) => info(p) === s.info) || s.port;
    }
  }

  async function start(port, baud) {
    const s = { baud, port, info: info(port), keep: true, reader: null, lastData: 0, lastRmc: 0, lastVtg: null, staleTimer: null };
    try { await port.open({ baudRate: baud }); } catch (err) { status(openFailure(err), true); return false; }
    puck = s;
    run(s);
    return true;
  }

  // Must run from a click: the port picker is only allowed after a user gesture.
  async function connectSerial(baud) {
    if (puck) return true;
    if (!serialSupported()) { status('This browser cannot read a GPS puck. Use Chrome or Edge on the laptop.', true); return false; }
    let port;
    try {
      port = await navigator.serial.requestPort();
    } catch (err) {
      status(err && err.name === 'NotFoundError' ? 'No port chosen.' : `Could not choose a port: ${err.message}`, true);
      return false;
    }
    return start(port, baud);
  }

  // After a restart: the puck that was connected (from serial()), if Chrome still allows its port
  async function reopen(was) {
    if (!was || puck || !serialSupported()) return;
    const port = (await navigator.serial.getPorts()).find((p) => info(p) === was.info);
    if (!port || !(await start(port, was.baud))) status(`Connect the ${PUCK} again (Log tab).`, true);
  }

  async function disconnectSerial() {
    const s = puck;
    if (!s) return;
    s.keep = false; puck = null; last = null;
    clearInterval(s.staleTimer);
    await closePort(s);
    status(`${PUCK} disconnected.`);
    startDevice();
  }

  function init(callbacks) { Object.assign(cb, callbacks); }

  return { STALE_MS, DEVICE, LAPTOP, init, startDevice, serialSupported, connectSerial, disconnectSerial, reopen,
    serial: () => puck && { baud: puck.baud, info: puck.info }, watching: () => watchId !== null || !!puck,
    records: (f) => f.source !== 'laptop-location' };
})();
