// node tests/test_nav.js - checks the pure functions in js/nav.js
const { NAV } = require('../js/nav.js');

let passed = 0, failed = 0;
function ok(name, cond, got) {
  if (cond) passed++; else failed++;
  console.log(cond ? 'PASS' : 'FAIL', name, cond ? '' : JSON.stringify(got));
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// distance and bearing
ok('1 minute of latitude is ~1 nm', near(NAV.distanceM(60, -152, 60 + 1 / 60, -152), 1853, 3), NAV.distanceM(60, -152, 60 + 1 / 60, -152));
ok('bearing due north', near(NAV.bearing(60, -152, 61, -152), 0, 0.01));
ok('bearing due east ~90', near(NAV.bearing(60, -152, 60, -151.9), 90, 0.1), NAV.bearing(60, -152, 60, -151.9));
ok('bearing west ~270', near(NAV.bearing(60, -152, 60, -152.1), 270, 0.1));
ok('fmtBearing pads', NAV.fmtBearing(5.4) === '005°T', NAV.fmtBearing(5.4));
ok('fmtBearing 359.6 -> 000', NAV.fmtBearing(359.6) === '000°T', NAV.fmtBearing(359.6));
ok('fmtDistance metres', NAV.fmtDistance(120) === '120 m');
ok('fmtDistance nm', NAV.fmtDistance(1852 * 2.345) === '2.35 nm', NAV.fmtDistance(1852 * 2.345));
ok('fmtLatLon', NAV.fmtLatLon(60.123456, -152.6) === "60°07.407'N 152°36.000'W", NAV.fmtLatLon(60.123456, -152.6));

ok('akTime reads Alaska time, winter and summer', ['2027-02-10 14:32:05', '2027-07-01 00:00:00'].every((t) => NAV.fmtAK(NAV.akTime(t.replace(' ', 'T'))) === t) && NAV.akTime('2027-02-10T14:32') === Date.parse('2027-02-10T23:32Z') && NAV.akTime('') === null);
// line following: a line due north from (60,-152) to (60.1,-152)
const line = [[60, -152], [60.1, -152]];
let n = NAV.lineNav(60.05, -151.999, line);               // a little east of the line, going north = right
ok('XTE right of a north line', n.side === 'R' && near(n.offM, 55.6, 1), n);
ok('remaining is half the line', near(n.remainingM, n.totalM / 2, 5), [n.remainingM, n.totalM]);
n = NAV.lineNav(60.05, -152.001, line);
ok('XTE left of a north line', n.side === 'L', n);
n = NAV.lineNav(60.05, -151.999, line.slice().reverse()); // same place, line run south: now left
ok('reversed line flips side', n.side === 'L', n);
n = NAV.lineNav(59.98, -152, line);
ok('before start', n.beforeStart && near(n.distStartM, 2224, 10), n);
n = NAV.lineNav(60.12, -152, line);
ok('past end', n.pastEnd, n);
// dog-leg: north then east; boat near the corner on the second leg
const leg = [[60, -152], [60.1, -152], [60.1, -151.8]];
n = NAV.lineNav(60.0995, -151.9, leg);
ok('second leg chosen, boat right of an east leg (south of it)', n.side === 'R' && near(n.offM, 55.6, 2) && near(n.bearingNext, 90, 1), n);
ok('end names', NAV.endName([60, -152], [60.1, -152]) === 'S' && NAV.endName([60.1, -151.8], [60, -152]) === 'NE');

// coordinates typed by hand
ok('parse decimal', NAV.parseCoord('60.1234', false) === 60.1234);
ok('parse DDM', near(NAV.parseCoord('60 07.25', false), 60.120833, 1e-6));
ok('parse lon without hemisphere is west', near(NAV.parseCoord('152 36.20', true), -152.603333, 1e-6));
ok('parse lon with W', near(NAV.parseCoord("152°36.20'W", true), -152.603333, 1e-6));
ok('parse negative decimal lon', NAV.parseCoord('-152.5', true) === -152.5);
ok('parse N prefix', near(NAV.parseCoord('N60 07.25', false), 60.120833, 1e-6));
ok('parse DMS', near(NAV.parseCoord('60 07 15', false), 60.120833, 1e-6));
ok('reject minutes >= 60', NAV.parseCoord('60 61.0', false) === null);
ok('reject junk', NAV.parseCoord('abc', false) === null);

// depth formatting: rounded toward shallow
ok('depth range ft', NAV.fmtDepthRange(9.1, 18.2, 'ft') === '29 to 59 ft', NAV.fmtDepthRange(9.1, 18.2, 'ft'));
ok('depth range m', NAV.fmtDepthRange(1.8, 3.6, 'm') === '1.8 to 3.6 m');
ok('depth dries', NAV.fmtDepthRange(-2.1, 0, 'm').startsWith('dries 2.1'), NAV.fmtDepthRange(-2.1, 0, 'm'));
ok('fathoms', NAV.fmtDepthValue(18.288, 'fm') === '10.0', NAV.fmtDepthValue(18.288, 'fm'));

// time: Nov 2026 is AKST, UTC-9
const t = Date.UTC(2026, 10, 5, 23, 4, 5);
ok('Alaska time', NAV.fmtAK(t) === '2026-11-05 14:04:05', NAV.fmtAK(t));
ok('UTC time', NAV.fmtUTC(t) === '2026-11-05 23:04:05', NAV.fmtUTC(t));
ok('duration', NAV.fmtDuration(3723000) === '1:02:03' && NAV.fmtDuration(65000) === '1:05', [NAV.fmtDuration(3723000), NAV.fmtDuration(65000)]);

// interpolation by time
const tr = [{ ts: 0, lat: 60, lon: -152 }, { ts: 10000, lat: 60.01, lon: -152.02 }, { ts: 500000, lat: 61, lon: -153 }];
let p = NAV.interpAt(tr, 5000);
ok('interp halfway', near(p.lat, 60.005, 1e-9) && near(p.lon, -152.01, 1e-9), p);
ok('interp across a long gap is refused', NAV.interpAt(tr, 250000) === null);
p = NAV.interpAt(tr, 20000);
ok('near the start of a gap takes the nearest point', p && p.lat === 60.01, p);
ok('before the track, within limit', NAV.interpAt(tr, -60000).lat === 60);
ok('far after the track', NAV.interpAt(tr, 500000 + 200000) === null);

// NMEA
const rmc = '$GPRMC,230405.00,A,6007.2500,N,15236.2000,W,8.5,284.3,051126,,,A*';
const withSum = (s) => { let c = 0; for (let i = 1; i < s.length - 1; i++) c ^= s.charCodeAt(i); return s + c.toString(16).toUpperCase().padStart(2, '0'); };
let f = NAV.parseNMEA(withSum(rmc));
ok('RMC position', f && near(f.lat, 60.120833, 1e-6) && near(f.lon, -152.603333, 1e-6), f);
ok('RMC speed and course', f && near(f.sog * NAV.KN_PER_MS, 8.5, 1e-6) && f.cog === 284.3, f);
ok('RMC time', f && f.gps_time === t, f && f.gps_time);
ok('bad checksum dropped', NAV.parseNMEA(rmc + '00') === null);
ok('RMC V dropped', NAV.parseNMEA(withSum(rmc.replace(',A,6007', ',V,6007'))) === null);
f = NAV.parseNMEA(withSum('$GNGGA,230405.00,6007.2500,N,15236.2000,W,1,09,0.9,12.0,M,10.0,M,,*'));
ok('GGA with GN talker and HDOP', f && f.type === 'GGA' && f.hdop === 0.9 && f.lon < 0, f);
ok('GGA no fix dropped', NAV.parseNMEA(withSum('$GPGGA,230405.00,6007.2500,N,15236.2000,W,0,00,,,M,,M,,*')) === null);

// GPX round trip needs a DOM parser; check the writer only
const gpx = NAV.toGPX({ waypoints: [{ name: 'A & B', lat: 60.1, lon: -152.5, notes: 'x<y', created: t }],
  tracks: [{ name: 'T1', segments: [[{ lat: 60, lon: -152, ts: t }, { lat: 60.01, lon: -152.01, ts: t + 5000 }]] }] });
ok('GPX escapes names', gpx.includes('<name>A &amp; B</name>') && gpx.includes('<desc>x&lt;y</desc>'));
ok('GPX has track points with time', (gpx.match(/<trkpt /g) || []).length === 2 && gpx.includes('2026-11-05T23:04:05.000Z'));

// CSV
ok('CSV quoting', NAV.toCSV([['a', 'b,c', 'd"e', null]]) === 'a,"b,c","d""e",\r\n', NAV.toCSV([['a', 'b,c', 'd"e', null]]));
{
  const z = NAV.zip([['a.csv', 'x,y\r\n'], ['winter_backup.json', '{"n":"Bird\u00f6ya"}']]), fails = (b) => { try { NAV.unzip(b, 'winter_backup.json'); return false; } catch (_) { return true; } };
  ok('unzip reads back what zip wrote', NAV.unzip(z, 'winter_backup.json') === '{"n":"Bird\u00f6ya"}' && NAV.unzip(z, 'a.csv') === 'x,y\r\n' && NAV.unzip(z, 'none') === null);
  ok('a zip cut short, or with a changed byte in the data, is refused', fails(z.slice(0, z.length - 1)) && fails(z.slice(0, z.length / 2)) && fails(z.slice(0, 2)) && (() => { const at = Buffer.from(z).indexOf('Bird'), c = z.slice(); c[at] ^= 1; return fails(c); })());
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
