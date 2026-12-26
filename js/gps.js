// gps.js - position sources. No database and no DOM: produces fixes and status
// messages and hands them to callbacks.
//
// One fix shape: {lat, lon, acc, sog (m/s or null), cog (deg T or null), ts, source, gps_time}
//   ts       - this device's clock when the fix arrived (joins with every log record)
//   gps_time - the receiver's own UTC, where it gives one (serial RMC only)
//
//   'device' - navigator.geolocation. The tablet's own GPS chip. On a Windows
//              laptop it is usually wifi positioning, which fails offline.
//   'serial' - a USB/serial NMEA feed read by the page itself (Web Serial API).
//              Chrome or Edge on a laptop, over https or localhost. A COM port
//              can be held by one program only: if the EK80 has it, this
//              cannot open it (see README, "GPS on the laptop").
//
// Only one source feeds the app at a time: two interleaved position streams make
// a zigzag track that cannot be untangled afterwards.

const GPS = (() => {
  const STALE_MS = 15000;          // no data this long = warn
  const DEAD_MS = 30000;           // serial silent this long = reopen the port
  const RECONNECT_MS = 3000;
  const RMC_PREFERENCE_MS = 5000;  // use GGA only when no RMC has come for this long
  const MAX_SPEED_MS = 25;         // about 49 kn: anything faster between fixes is a GPS jump

  const st = {
    onFix: () => {}, onStatus: () => {},
    source: 'none', watchId: null,
    port: null, reader: null, chosen: null, keep: false, everOpened: false, baud: 4800,
    lastData: 0, lastRmc: 0, lastVtg: null, staleTimer: null, reconnectTimer: null,
    prev: null,
  };
  const status = (msg, bad = false) => st.onStatus(msg, bad);

  // Speed and course from successive fixes, for devices that report neither
  function fillMotion(fix) {
    const p = st.prev;
    st.prev = fix;
    if ((fix.sog !== null && fix.cog !== null) || !p) return fix;
    const dt = (fix.ts - p.ts) / 1000;
    if (dt <= 0 || dt > 10) return fix;
    const d = NAV.distanceM(p.lat, p.lon, fix.lat, fix.lon);
    if (d / dt > MAX_SPEED_MS) return fix;           // a position jump, not boat speed
    if (fix.sog === null) fix.sog = d / dt;
    if (fix.cog === null && d > 5) fix.cog = NAV.bearing(p.lat, p.lon, fix.lat, fix.lon);
    return fix;
  }
  function emit(fix) { st.lastData = Date.now(); st.onFix(fillMotion(fix)); }

  // ---------- device location ----------
  function startDevice() {
    if (st.source === 'serial') return;
    if (!navigator.geolocation) { status('This device has no location service.', true); return; }
    if (st.watchId !== null) navigator.geolocation.clearWatch(st.watchId);
    st.watchId = navigator.geolocation.watchPosition((p) => {
      if (st.source === 'serial') return;
      st.source = 'device';
      const c = p.coords;
      emit({ lat: c.latitude, lon: c.longitude, acc: c.accuracy, ts: Date.now(), source: 'device', gps_time: null,
        sog: Number.isFinite(c.speed) ? c.speed : null,
        cog: Number.isFinite(c.heading) && c.speed > 0.3 ? c.heading : null });
    }, (e) => {
      status(e.code === e.PERMISSION_DENIED ? 'Location is not allowed for this site. See Help.' : `Location error: ${e.message}`, true);
    }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 });
  }
  function stopDevice() {
    if (st.watchId !== null) navigator.geolocation.clearWatch(st.watchId);
    st.watchId = null;
    if (st.source === 'device') st.source = 'none';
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

  function handleLine(line) {
    st.lastData = Date.now();
    const p = NAV.parseNMEA(line);
    if (!p) return;
    const now = Date.now();
    if (p.type === 'VTG') { st.lastVtg = { ...p, at: now }; return; }
    if (p.type === 'RMC') st.lastRmc = now;
    else if (now - st.lastRmc < RMC_PREFERENCE_MS) return;
    const vtg = st.lastVtg && now - st.lastVtg.at < 3000 ? st.lastVtg : null;
    emit({ lat: p.lat, lon: p.lon, acc: p.hdop ? p.hdop * 5 : null, ts: now, source: 'serial', gps_time: p.gps_time,
      sog: p.sog ?? (vtg ? vtg.sog : null), cog: p.cog ?? (vtg ? vtg.cog : null) });
  }

  async function readLoop(port) {
    const dec = new TextDecoderStream();
    const closed = port.readable.pipeTo(dec.writable).catch(() => {});
    const reader = dec.readable.getReader();
    st.reader = reader;
    const feed = lineBuffer(handleLine);
    try {
      for (;;) { const { value, done } = await reader.read(); if (done) break; if (value) feed(value); }
    } finally {
      try { reader.releaseLock(); } catch (_) { /* released */ }
      st.reader = null;
      await closed;
    }
  }

  function watchSilence() {
    clearInterval(st.staleTimer);
    st.staleTimer = setInterval(() => {
      if (st.source !== 'serial') return;
      const age = Date.now() - st.lastData;
      if (age > DEAD_MS) {
        status(`No GPS data for ${Math.round(age / 1000)} s. Reopening the port.`, true);
        st.lastData = Date.now();
        if (st.reader) st.reader.cancel().catch(() => {});
      } else if (age > STALE_MS) status(`No GPS data for ${Math.round(age / 1000)} s. Check the GPS cable.`, true);
    }, 5000);
  }

  async function closePort() {
    if (st.reader) { try { await st.reader.cancel(); } catch (_) { /* gone */ } }
    if (st.port) { try { await st.port.close(); } catch (_) { /* closed */ } }
    st.port = null;
  }

  const sameDevice = (a, b) => {
    if (!a || !b || !a.getInfo || !b.getInfo) return false;
    const x = a.getInfo(), y = b.getInfo();
    return x.usbVendorId != null && x.usbVendorId === y.usbVendorId && x.usbProductId === y.usbProductId;
  };

  const openFailure = (err) => `Could not open the GPS port: ${err && err.message ? err.message : err}. ` +
    'A COM port can be used by only one program at a time. If the EK80 (or another program or tab) has it, ' +
    'see README "GPS on the laptop".';

  // Runs for the rest of the session; reconnects after an unplug or sleep.
  async function session(port) {
    st.keep = true; st.chosen = port;
    let opened = true;
    while (st.keep) {
      try {
        if (!opened) await port.open({ baudRate: st.baud });
        opened = false;
        st.everOpened = true; st.port = port; st.source = 'serial'; st.lastData = Date.now();
        stopDevice();
        watchSilence();
        status(`Serial GPS connected at ${st.baud} baud. Waiting for a fix.`);
        await readLoop(port);
        if (st.keep) status('Serial GPS disconnected. Retrying.', true);
      } catch (err) {
        if (!st.keep) break;
        if (!st.everOpened) { status(openFailure(err), true); break; }
        status(`Serial GPS error: ${err.message}. Retrying.`, true);
      }
      await closePort();
      if (!st.keep) break;
      await new Promise((r) => { st.reconnectTimer = setTimeout(r, RECONNECT_MS); });
      const granted = await navigator.serial.getPorts();
      const match = granted.find((p) => p === st.chosen || sameDevice(p, st.chosen));
      if (match) port = match;
    }
    clearInterval(st.staleTimer);
    await closePort();
    if (st.source === 'serial') st.source = 'none';
  }

  // Must run from a click: the port picker is only allowed after a user gesture.
  async function connectSerial(baud) {
    if (!serialSupported()) { status('This browser cannot read a serial port. Use Chrome or Edge on the laptop.', true); return false; }
    st.baud = baud || st.baud;
    let port;
    try {
      port = await navigator.serial.requestPort();
    } catch (err) {
      status(err && err.name === 'NotFoundError' ? 'No port chosen.' : `Could not choose a port: ${err.message}`, true);
      return false;
    }
    st.everOpened = false;
    try { await port.open({ baudRate: st.baud }); } catch (err) { status(openFailure(err), true); return false; }
    session(port);
    return true;
  }

  async function disconnectSerial() {
    st.keep = false;
    clearTimeout(st.reconnectTimer);
    clearInterval(st.staleTimer);
    await closePort();
    st.source = 'none';
    status('Serial GPS disconnected. Using this device\'s location.');
    startDevice();
  }

  function init({ onFix, onStatus }) { st.onFix = onFix; st.onStatus = onStatus; }

  return { STALE_MS, init, startDevice, stopDevice, serialSupported, connectSerial, disconnectSerial,
    source: () => st.source, watching: () => st.watchId !== null || st.source === 'serial', _handleLine: handleLine };
})();
