// nav.js - pure functions: distance, bearing, line following, formatting, GPX,
// NMEA, track interpolation, CSV. No DOM and no map, so all of it runs in node
// (tests/test_nav.js).

const NAV = (() => {
  const RAD = Math.PI / 180;
  const EARTH_M = 6371008.8;
  const M_PER_NM = 1852;
  const FT_PER_M = 3.28084;
  const KN_PER_MS = 1.943844;

  function distanceM(lat1, lon1, lat2, lon2) {
    const dLat = (lat2 - lat1) * RAD, dLon = (lon2 - lon1) * RAD;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
    return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  // Initial true bearing, 0-360. True, not magnetic: variation in Cook Inlet is
  // about 14-15 degrees east, so every bearing on screen is labelled T.
  function bearing(lat1, lon1, lat2, lon2) {
    const dLon = (lon2 - lon1) * RAD;
    const y = Math.sin(dLon) * Math.cos(lat2 * RAD);
    const x = Math.cos(lat1 * RAD) * Math.sin(lat2 * RAD) - Math.sin(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.cos(dLon);
    return (Math.atan2(y, x) / RAD + 360) % 360;
  }

  // Following a line (a transect or route): where the boat is relative to it.
  // Flat projection centred on the boat; over a 25 km transect at 60 N the
  // error is well under 1%, far smaller than tablet GPS noise.
  // pts: [[lat, lon], ...] in the direction of travel, at least 2.
  function lineNav(lat, lon, pts) {
    const k = Math.cos(lat * RAD);
    const P = pts.map(([a, b]) => [(b - lon) * RAD * EARTH_M * k, (a - lat) * RAD * EARTH_M]);
    const segLen = [];
    for (let i = 0; i < P.length - 1; i++) segLen.push(Math.hypot(P[i + 1][0] - P[i][0], P[i + 1][1] - P[i][1]));
    let best = null;
    for (let i = 0; i < P.length - 1; i++) {
      const [x1, y1] = P[i], [x2, y2] = P[i + 1];
      const dx = x2 - x1, dy = y2 - y1, L2 = dx * dx + dy * dy;
      const t = L2 ? -(x1 * dx + y1 * dy) / L2 : 0;
      const tc = Math.max(0, Math.min(1, t));
      const d = Math.hypot(x1 + tc * dx, y1 + tc * dy);
      // cross > 0: boat is left of the direction of travel (x east, y north)
      const cross = dx * -y1 - dy * -x1;
      if (!best || d < best.d - 0.01) best = { i, t, tc, d, cross };
    }
    const last = P.length - 2;
    let remaining = (1 - best.tc) * segLen[best.i];
    for (let j = best.i + 1; j < segLen.length; j++) remaining += segLen[j];
    const next = pts[best.i + 1], end = pts[pts.length - 1], start = pts[0];
    return {
      offM: best.d,                                   // distance from the line
      side: best.cross > 0 ? 'L' : 'R',               // boat is left/right of the line
      beforeStart: best.i === 0 && best.t < 0,
      pastEnd: best.i === last && best.t > 1,
      remainingM: remaining,                          // along the line to its end
      totalM: segLen.reduce((a, b) => a + b, 0),
      next,
      distNextM: distanceM(lat, lon, next[0], next[1]),
      bearingNext: bearing(lat, lon, next[0], next[1]),
      distStartM: distanceM(lat, lon, start[0], start[1]),
      bearingStart: bearing(lat, lon, start[0], start[1]),
      distEndM: distanceM(lat, lon, end[0], end[1]),
      bearingEnd: bearing(lat, lon, end[0], end[1]),
    };
  }

  // Compass name of one end of a line relative to the other ("NW end")
  function endName(a, b) {
    const brg = bearing(b[0], b[1], a[0], a[1]);
    return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(brg / 45) % 8];
  }

  function fmtDistance(m) {
    if (!Number.isFinite(m)) return '-';
    if (m < 185) return `${Math.round(m)} m`;
    const nm = m / M_PER_NM;
    return `${nm < 10 ? nm.toFixed(2) : nm.toFixed(1)} nm`;
  }

  const fmtBearing = (b) => Number.isFinite(b) ? `${String(Math.round(b) % 360).padStart(3, '0')}°T` : '-';
  const fmtSpeed = (ms) => (ms === null || ms === undefined || !Number.isFinite(ms)) ? '-' : `${(ms * KN_PER_MS).toFixed(1)} kn`;

  // Degrees and decimal minutes, the usual chartplotter format
  function fmtLat(v) { return one(v, 'N', 'S', 2); }
  function fmtLon(v) { return one(v, 'E', 'W', 3); }
  function one(v, pos, neg, w) {
    const a = Math.abs(v);
    let d = Math.floor(a), m = ((a - d) * 60).toFixed(3);
    if (m === '60.000') { d += 1; m = '0.000'; }
    return `${String(d).padStart(w, '0')}°${m.padStart(6, '0')}'${v < 0 ? neg : pos}`;
  }
  const fmtLatLon = (lat, lon) => `${fmtLat(lat)} ${fmtLon(lon)}`;

  // Reads a typed coordinate: "60.1234", "-152.5", "60 12.345", "N60 12.345",
  // "152 36.2 W", "60°12.345'N". A longitude typed with no sign or hemisphere
  // is taken as west: the app covers Alaska only, and the result is shown back.
  function parseCoord(text, isLon) {
    let s = String(text || '').trim().toUpperCase();
    if (!s) return null;
    let sign = 1, hemi = false;
    if (/[SW]/.test(s)) { sign = -1; hemi = true; }
    if (/[NE]/.test(s)) hemi = true;
    if (s.startsWith('-')) { sign = -1; hemi = true; }
    const nums = s.replace(/[NSEW°'"]/g, ' ').replace(/^-/, '').trim().split(/[\s,]+/).filter(Boolean).map(Number);
    if (!nums.length || nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
    const [d, m = 0, sec = 0] = nums;
    if (m >= 60 || sec >= 60 || nums.length > 3) return null;
    let v = d + m / 60 + sec / 3600;
    if (isLon && !hemi) sign = -1;
    v *= sign;
    if (Math.abs(v) > (isLon ? 180 : 90)) return null;
    return v;
  }

  // Charted depths (m, chart datum) in the chosen unit. Rounded toward shallow.
  function fromMeters(m, unit) {
    if (unit === 'fm') return m / 1.8288;
    return unit === 'ft' ? m * FT_PER_M : m;
  }
  function fmtDepthValue(m, unit) {
    const v = fromMeters(m, unit);
    if (v < 0) return `dries ${(-v).toFixed(unit === 'ft' ? 0 : 1)}`;
    return unit === 'ft' ? String(Math.floor(v)) : (Math.floor(v * 10) / 10).toFixed(1);
  }
  function fmtDepthRange(d1, d2, unit) {
    if (d1 === null || d1 === undefined) return '-';
    const a = fmtDepthValue(d1, unit);
    if (d2 === null || d2 === undefined || d2 === d1) return `${a} ${unit}`;
    return `${a} to ${fmtDepthValue(d2, unit)} ${unit}`;
  }

  // ---------- time ----------
  // Field times are Alaska time. Named explicitly rather than taken from the
  // computer: an echosounder laptop is often set to UTC.
  const TZ = 'America/Anchorage';
  let akFmt = null;
  function akParts(ts) {
    if (!akFmt) {
      akFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    }
    const p = {};
    for (const { type, value } of akFmt.formatToParts(new Date(ts))) p[type] = value;
    if (p.hour === '24') p.hour = '00';
    return p;
  }
  function fmtAK(ts) {
    if (ts === null || ts === undefined) return '';
    const p = akParts(ts);
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
  }
  const fmtAKTime = (ts) => fmtAK(ts).slice(11);
  // Alaska calendar dates, 'YYYY-MM-DD'
  const akDate = (ts) => fmtAK(ts).slice(0, 10);
  const addDays = (date, n) => new Date(Date.parse(`${date}T00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  // When a date starts in Alaska: 08:00 UTC in summer, 09:00 in winter (clocks change at 2 am, not midnight)
  function akDayStart(date) {
    const t = Date.parse(`${date}T08:00Z`);
    return fmtAK(t).slice(0, 10) === date ? t : t + 3600000;
  }
  // An Alaska date and time as typed, 'YYYY-MM-DDTHH:MM[:SS]' -> ts, or null
  function akTime(text) {
    const m = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d)(:\d\d)?/.exec(text || '');
    if (!m) return null;
    const want = `${m[1]} ${m[2]}${m[3] || ':00'}`, utc = Date.parse(`${want.replace(' ', 'T')}Z`);
    return [8, 9].map((h) => utc + h * 3600000).find((ts) => fmtAK(ts) === want) ?? null;
  }
  const fmtUTC = (ts) => (ts === null || ts === undefined) ? '' : new Date(ts).toISOString().replace('T', ' ').slice(0, 19);
  function fmtDuration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '-';
    const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return `${h ? h + ':' + String(m).padStart(2, '0') : m}:${String(s % 60).padStart(2, '0')}`;
  }

  // Position at time ts from a time-sorted list of {ts, lat, lon}. Linear between
  // the two points either side, if they are no more than maxGapMs apart; a point
  // within maxGapMs of one end of the list is given that end's position.
  function interpAt(points, ts, maxGapMs = 120000) {
    if (!points.length) return null;
    let lo = 0, hi = points.length - 1;
    if (ts <= points[0].ts) return points[0].ts - ts <= maxGapMs ? { lat: points[0].lat, lon: points[0].lon } : null;
    if (ts >= points[hi].ts) return ts - points[hi].ts <= maxGapMs ? { lat: points[hi].lat, lon: points[hi].lon } : null;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (points[mid].ts <= ts) lo = mid; else hi = mid; }
    const a = points[lo], b = points[hi];
    if (b.ts - a.ts > maxGapMs) {
      // A gap in the track: only accept a near neighbour
      if (ts - a.ts <= maxGapMs / 4) return { lat: a.lat, lon: a.lon };
      if (b.ts - ts <= maxGapMs / 4) return { lat: b.lat, lon: b.lon };
      return null;
    }
    const f = b.ts === a.ts ? 0 : (ts - a.ts) / (b.ts - a.ts);
    return { lat: a.lat + f * (b.lat - a.lat), lon: a.lon + f * (b.lon - a.lon) };
  }

  // ---------- GPX ----------
  const esc = (s) => String(s ?? '').replace(/[<>&"']/g,
    (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

  // waypoints: [{name, lat, lon, notes, created}]; tracks: [{name, segments: [[{lat, lon, ts}]]}]
  function toGPX({ waypoints = [], tracks = [] }, title = 'WINTER') {
    const wpts = waypoints.map((w) =>
      `  <wpt lat="${w.lat.toFixed(7)}" lon="${w.lon.toFixed(7)}">\n` +
      (w.created ? `    <time>${new Date(w.created).toISOString()}</time>\n` : '') +
      `    <name>${esc(w.name)}</name>\n` +
      (w.notes ? `    <desc>${esc(w.notes)}</desc>\n` : '') + '  </wpt>');
    const trks = tracks.map((t) => `  <trk>\n    <name>${esc(t.name)}</name>\n` + t.segments.filter((s) => s.length).map((seg) =>
      '    <trkseg>\n' + seg.map((p) => `      <trkpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}">` +
        (p.ts ? `<time>${new Date(p.ts).toISOString()}</time>` : '') + '</trkpt>').join('\n') + '\n    </trkseg>').join('\n') + '\n  </trk>');
    return '<?xml version="1.0" encoding="UTF-8"?>\n' +
      `<gpx version="1.1" creator="WINTER" xmlns="http://www.topografix.com/GPX/1/1">\n  <metadata><name>${esc(title)}</name></metadata>\n` +
      [...wpts, ...trks].join('\n') + '\n</gpx>\n';
  }

  // Takes a parsed XML document (DOMParser in the browser). Returns waypoints,
  // and tracks and routes as lists of points. Points with no usable position are
  // counted rather than silently dropped.
  function fromGPX(doc) {
    if (doc.getElementsByTagName('parsererror').length) throw new Error('not a valid GPX file');
    let skipped = 0;
    const text = (el, t) => { const e = el.getElementsByTagName(t)[0]; return e ? e.textContent.trim() : ''; };
    const pos = (el) => {
      const a = el.getAttribute('lat'), o = el.getAttribute('lon');
      const lat = Number(a), lon = Number(o);
      if (!a || !o || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) { skipped += 1; return null; }
      const time = Date.parse(text(el, 'time'));
      return { lat, lon, ts: Number.isFinite(time) ? time : null };
    };
    const waypoints = [];
    for (const w of Array.from(doc.getElementsByTagName('wpt'))) {
      const p = pos(w); if (!p) continue;
      waypoints.push({ lat: p.lat, lon: p.lon, name: text(w, 'name') || 'Imported', notes: text(w, 'desc') || text(w, 'cmt'), created: p.ts });
    }
    const lines = [];
    for (const t of Array.from(doc.getElementsByTagName('trk'))) {
      const segs = Array.from(t.getElementsByTagName('trkseg')).map((s) =>
        Array.from(s.getElementsByTagName('trkpt')).map(pos).filter(Boolean)).filter((s) => s.length);
      if (segs.length) lines.push({ kind: 'track', name: text(t, 'name') || 'Track', segments: segs });
    }
    for (const r of Array.from(doc.getElementsByTagName('rte'))) {
      const pts = Array.from(r.getElementsByTagName('rtept')).map(pos).filter(Boolean);
      if (pts.length) lines.push({ kind: 'route', name: text(r, 'name') || 'Route', segments: [pts] });
    }
    return { waypoints, lines, skipped };
  }

  // ---------- NMEA 0183 (USB / serial GPS) ----------
  // A sentence with no checksum is accepted (some receivers omit it); one with a
  // checksum that does not match is dropped.
  function checksumOk(s) {
    const star = s.lastIndexOf('*');
    if (star === -1) return true;
    const stated = s.slice(star + 1, star + 3).toUpperCase();
    if (stated.length < 2) return false;
    let sum = 0;
    for (let i = 1; i < star; i++) sum ^= s.charCodeAt(i);
    return sum.toString(16).toUpperCase().padStart(2, '0') === stated;
  }
  // ddmm.mmmm / dddmm.mmmm: the degree digits are found from the decimal point
  function nmeaToDecimal(raw, hemi) {
    if (!raw || !hemi) return null;
    const dot = raw.indexOf('.');
    const split = (dot === -1 ? raw.length : dot) - 2;
    if (split < 1) return null;
    const deg = Number(raw.slice(0, split)), min = Number(raw.slice(split));
    if (!Number.isFinite(deg) || !Number.isFinite(min) || min >= 60) return null;
    const h = hemi.toUpperCase(), dec = deg + min / 60;
    if (h === 'S' || h === 'W') return -dec;
    return h === 'N' || h === 'E' ? dec : null;
  }
  function rmcTime(t, d) {
    if (!t || !d || t.length < 6 || d.length < 6) return null;
    const n = [t.slice(0, 2), t.slice(2, 4), t.slice(4), d.slice(0, 2), d.slice(2, 4), d.slice(4, 6)].map(Number);
    if (n.some((x) => !Number.isFinite(x))) return null;
    const [hh, mm, ss, dd, mo, yy] = n;
    if (mo < 1 || mo > 12 || dd < 1 || dd > 31 || hh > 23 || mm > 59 || ss >= 61) return null;
    return Date.UTC(2000 + yy, mo - 1, dd, hh, mm, 0) + Math.round(ss * 1000);
  }
  // Talker ID varies (GP, GN, GL...), so only the last 3 letters of the type count.
  // Returns {type, lat, lon, sog (m/s), cog, gps_time, hdop} or null.
  function parseNMEA(line) {
    const s = (line || '').trim();
    if (s.length < 7 || s[0] !== '$' || !checksumOk(s)) return null;
    const star = s.lastIndexOf('*');
    const f = (star === -1 ? s : s.slice(0, star)).split(',');
    const type = f[0].slice(-3).toUpperCase();
    if (type === 'RMC') {
      if (f.length < 10 || (f[2] || '').toUpperCase() !== 'A') return null;   // V = no valid fix
      const lat = nmeaToDecimal(f[3], f[4]), lon = nmeaToDecimal(f[5], f[6]);
      if (lat === null || lon === null) return null;
      const kn = f[7] === '' ? NaN : Number(f[7]), cog = f[8] === '' ? NaN : Number(f[8]);
      return { type, lat, lon, sog: Number.isFinite(kn) ? kn / KN_PER_MS : null, cog: Number.isFinite(cog) ? cog : null,
        gps_time: rmcTime(f[1], f[9]), hdop: null };
    }
    if (type === 'GGA') {
      if (f.length < 9 || !f[6] || Number(f[6]) === 0) return null;          // 0 = no fix
      const lat = nmeaToDecimal(f[2], f[3]), lon = nmeaToDecimal(f[4], f[5]);
      if (lat === null || lon === null) return null;
      const hdop = Number(f[8]);
      return { type, lat, lon, sog: null, cog: null, gps_time: null, hdop: Number.isFinite(hdop) && f[8] !== '' ? hdop : null };
    }
    if (type === 'VTG') {
      const cog = f[1] === '' ? NaN : Number(f[1]), kn = f[5] === '' ? NaN : Number(f[5]);
      return { type, sog: Number.isFinite(kn) ? kn / KN_PER_MS : null, cog: Number.isFinite(cog) ? cog : null };
    }
    return null;
  }

  // ---------- CSV ----------
  const csvCell = (v) => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const toCSV = (rows) => rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

  const CRC = Uint32Array.from({ length: 256 }, (_, i) => { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc32 = (b) => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };

  // A zip file (stored, not compressed) from [[name, text], ...], as a Uint8Array
  function zip(files, ts = Date.now()) {
    const [Y, M, D, h, m, s] = fmtAK(ts).split(/\D/).map(Number);
    const time = (h << 11) | (m << 5) | (s >> 1), day = ((Y - 1980) << 9) | (M << 5) | D;
    const parts = [], central = [];
    let at = 0;
    const record = (sig, fields) => {          // fields: [bytes, value]
      const b = new DataView(new ArrayBuffer(4 + fields.reduce((n, f) => n + f[0], 0)));
      b.setUint32(0, sig, true);
      let o = 4;
      for (const [n, v] of fields) { if (n === 2) b.setUint16(o, v, true); else b.setUint32(o, v, true); o += n; }
      return new Uint8Array(b.buffer);
    };
    for (const [name, text] of files) {
      const n = new TextEncoder().encode(name), d = new TextEncoder().encode(text);
      const common = [[2, 20], [2, 0x800], [2, 0], [2, time], [2, day], [4, crc32(d)], [4, d.length], [4, d.length], [2, n.length], [2, 0]];
      const head = record(0x04034b50, common);
      parts.push(head, n, d);
      central.push(record(0x02014b50, [[2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, at]]), n);
      at += head.length + n.length + d.length;
    }
    const size = central.reduce((t, b) => t + b.length, 0);
    const all = [...parts, ...central, record(0x06054b50, [[2, 0], [2, 0], [2, files.length], [2, files.length], [4, size], [4, at], [2, 0]])];
    const out = new Uint8Array(all.reduce((t, b) => t + b.length, 0));
    let o = 0;
    for (const b of all) { out.set(b, o); o += b.length; }
    return out;
  }

  // The text of one file in a zip made by zip(); null if there is none of that name. A zip that was
  // cut short has lost its list of files, which is at the end: that, or a changed byte, throws.
  function unzip(b, name) {
    const v = new DataView(b.buffer, b.byteOffset, b.length), end = b.length - 22;
    if (end < 0 || v.getUint32(end, true) !== 0x06054b50) throw new Error('not a complete zip file');
    let p = v.getUint32(end + 16, true);
    for (let i = v.getUint16(end + 10, true); i > 0; i--) {
      const n = v.getUint16(p + 28, true);
      if (v.getUint32(p, true) !== 0x02014b50) throw new Error('damaged zip file');
      if (new TextDecoder().decode(b.subarray(p + 46, p + 46 + n)) === name) {
        const at = v.getUint32(p + 42, true), from = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true);
        const d = b.subarray(from, from + v.getUint32(p + 20, true));
        if (v.getUint16(p + 10, true) !== 0 || crc32(d) !== v.getUint32(p + 16, true)) throw new Error('damaged zip file');
        return new TextDecoder().decode(d);
      }
      p += 46 + n + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    }
    return null;
  }

  return {
    RAD, M_PER_NM, FT_PER_M, KN_PER_MS, TZ,
    distanceM, bearing, lineNav, endName, fmtDistance, fmtBearing, fmtSpeed, fmtLat, fmtLon, fmtLatLon, parseCoord,
    fromMeters, fmtDepthValue, fmtDepthRange, fmtAK, fmtAKTime, akDate, addDays, akDayStart, akTime, fmtUTC, fmtDuration, interpAt,
    esc, toGPX, fromGPX, checksumOk, nmeaToDecimal, parseNMEA, toCSV, zip, unzip,
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = { NAV };
