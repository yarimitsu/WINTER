// Prepare the app for publishing. Run from anywhere:  node tools/release.js
//  1. copies chart_viewer/chart_data.js into data/ if the chart viewer's copy is different
//  2. writes data/plan.gpx (the "eDNA sites" layer) from the newest ../eDNA/edna_candidate_sites_*.csv
//     (the chart viewer's CSV export), or else data/plan_stations.csv (columns: name, lat, lon, note)
//  3. stamps APP_VERSION and DATA_VERSION in sw.js from the files' contents, so
//     installed copies pick up the change (and the 41 MB chart only when it changed)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const p = (...a) => path.join(ROOT, ...a);
const hash = (files) => {
  const h = crypto.createHash('sha1');
  for (const f of files) h.update(f).update(fs.readFileSync(p(f)));
  return h.digest('hex').slice(0, 10);
};

// 1. chart data
const src = path.resolve(ROOT, '..', 'chart_viewer', 'chart_data.js');
if (fs.existsSync(src)) {
  const a = fs.readFileSync(src), b = fs.existsSync(p('data/chart_data.js')) ? fs.readFileSync(p('data/chart_data.js')) : null;
  if (!b || !a.equals(b)) { fs.copyFileSync(src, p('data/chart_data.js')); console.log('Copied new chart_data.js from chart_viewer'); }
  else console.log('chart_data.js unchanged');
} else console.log('NOTE: chart_viewer/chart_data.js not found; keeping data/chart_data.js');

// 2. planned stations
function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
const esc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
// eDNA sites: the chart viewer's newest CSV export in ../eDNA, else data/plan_stations.csv
const ednaDir = path.resolve(ROOT, '..', 'eDNA');
const ednaFiles = fs.existsSync(ednaDir) ? fs.readdirSync(ednaDir).filter((f) => /^edna_candidate_sites_.*\.csv$/i.test(f)).sort() : [];
const csvFile = ednaFiles.length ? path.join(ednaDir, ednaFiles[ednaFiles.length - 1]) : p('data/plan_stations.csv');
if (fs.existsSync(csvFile)) {
  console.log(`Stations from ${csvFile}`);
  const [head, ...rows] = parseCSV(fs.readFileSync(csvFile, 'utf8').replace(/^\uFEFF/, ''));
  const col = (...names) => head.findIndex((h) => names.includes(h.trim().toLowerCase()));
  const iN = col('name', 'site_id'), iA = col('lat', 'lat_wgs84_dd'), iO = col('lon', 'lon_wgs84_dd'), iT = col('note'), iD = col('charted_depth_range_m_mllw');
  if (iN < 0 || iA < 0 || iO < 0) throw new Error(`${csvFile} needs columns name (or site_id), lat, lon (and optionally note)`);
  const bad = [];
  const wpts = rows.map((r, i) => {
    const lat = Number(r[iA]), lon = Number(r[iO]);
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180) || !(r[iN] || '').trim()) { bad.push(i + 2); return ''; }
    if (lon > 0) console.log(`WARNING: row ${i + 2} (${r[iN]}) has a positive (east) longitude`);
    const note = ['eDNA site', iT >= 0 && r[iT] ? r[iT].replace(/\s+/g, ' ').trim() : '', iD >= 0 && r[iD] ? `charted ${r[iD]} m MLLW` : ''].filter(Boolean).join('; ');
    return `  <wpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}">\n    <name>${esc(r[iN].trim())}</name>\n    <desc>${esc(note)}</desc>\n  </wpt>`;
  }).filter(Boolean);
  if (bad.length) throw new Error(`${csvFile}: bad name or position on row(s) ${bad.join(', ')}`);
  fs.writeFileSync(p('data/plan.gpx'), '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="WINTER" xmlns="http://www.topografix.com/GPX/1/1">\n' +
    `  <metadata><name>eDNA sites, from ${path.basename(csvFile)}</name></metadata>\n` + wpts.join('\n') + '\n</gpx>\n');
  console.log(`Wrote data/plan.gpx: ${wpts.length} eDNA sites`);
} else if (!fs.existsSync(p('data/plan.gpx'))) {
  fs.writeFileSync(p('data/plan.gpx'), '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="WINTER" xmlns="http://www.topografix.com/GPX/1/1">\n</gpx>\n');
  console.log('No eDNA site file found: wrote an empty data/plan.gpx');
}

// 3. versions
const sw = fs.readFileSync(p('sw.js'), 'utf8');
const list = (name) => JSON.parse(sw.match(new RegExp(`const ${name} = (\\[[^\\]]*\\]);`))[1].replace(/'/g, '"'));
const appFiles = list('APP_FILES').filter((f) => f !== './');
for (const f of [...appFiles, ...list('DATA_FILES')]) if (!fs.existsSync(p(f))) throw new Error(`sw.js lists ${f}, which does not exist`);
const appV = hash([...appFiles, 'sw.js'].filter((f) => f !== 'sw.js'));
const dataV = hash(list('DATA_FILES'));
const out = sw.replace(/const APP_VERSION = '[^']*';/, `const APP_VERSION = '${appV}';`).replace(/const DATA_VERSION = '[^']*';/, `const DATA_VERSION = '${dataV}';`);
fs.writeFileSync(p('sw.js'), out);
console.log(`sw.js: APP_VERSION ${appV}, DATA_VERSION ${dataV}`);
const mb = fs.statSync(p('data/chart_data.js')).size / 1e6;
console.log(`chart_data.js is ${mb.toFixed(1)} MB${mb > 95 ? ' - TOO BIG for GitHub (100 MB limit)' : ''}`);
