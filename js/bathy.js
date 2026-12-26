// bathy.js - the 50 m bathymetry grid (data/bathy.bin, made by tools/build_bathy.R):
// a shaded base map drawn on the device, and the depth at a place. The grid is read
// the first time it is needed. Depths are meters, positive down.

const BATHY = (() => {
  const HALF = 20037508.342789244, NONE = -32768;
  // Depth (m) and color. The chart's depth colors, blended, then purple below its deepest class.
  const STOPS = [[0, '#deebf7'], [1.8, '#c6dbef'], [3.6, '#9ecae1'], [5.4, '#6baed6'], [9.1, '#4292c6'], [18.2, '#2171b5'],
    [36.5, '#08519c'], [54.8, '#08306b'], [100, '#4a2a86'], [170, '#1d0f3d']];
  const DRIES = '#d9c7a0';
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

  const MAXDM = STOPS[STOPS.length - 1][0] * 10;
  const ramp = new Uint8Array((MAXDM + 1) * 3);        // one color per decimeter
  for (let d = 0, k = 0; d <= MAXDM; d++) {
    while (k < STOPS.length - 2 && d / 10 > STOPS[k + 1][0]) k++;
    const [a, ca] = STOPS[k], [b, cb] = STOPS[k + 1], t = (d / 10 - a) / (b - a), A = rgb(ca), B = rgb(cb);
    for (let i = 0; i < 3; i++) ramp[d * 3 + i] = A[i] + (B[i] - A[i]) * t;
  }
  const dryRGB = rgb(DRIES);

  let levels = null, loading = null;       // levels[0] is the grid; each next one has cells twice the size

  async function read() {
    const buf = await readData('data/bathy.bin'), h = new DataView(buf);
    if (h.getUint32(0) !== 0x42544831) throw new Error('data/bathy.bin is not a bathymetry grid');
    const nc = h.getInt32(4, true), nr = h.getInt32(8, true), n = nc * nr;
    const raw = new Uint8Array(await new Response(new Blob([buf.slice(40)]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
    if (raw.length !== 2 * n) throw new Error('data/bathy.bin is incomplete');
    const z = new Int16Array(n);
    for (let y = 0, i = 0; y < nr; y++) for (let x = 0, v = 0; x < nc; x++, i++) { v = (v + (raw[i] << 8) + raw[n + i]) & 0xffff; z[i] = v; }
    const out = [{ nc, nr, z, x0: h.getFloat64(16, true), y0: h.getFloat64(24, true), res: h.getFloat64(32, true) }];
    while (out.length < 5) out.push(halve(out[out.length - 1]));
    return out;
  }
  function halve(g) {
    const nc = g.nc >> 1, nr = g.nr >> 1, z = new Int16Array(nc * nr);
    for (let y = 0; y < nr; y++) for (let x = 0; x < nc; x++) {
      const i = 2 * y * g.nc + 2 * x;
      let s = 0, k = 0;
      for (const j of [i, i + 1, i + g.nc, i + g.nc + 1]) if (g.z[j] !== NONE) { s += g.z[j]; k++; }
      z[y * nc + x] = k ? Math.round(s / k) : NONE;
    }
    return { nc, nr, z, x0: g.x0, y0: g.y0, res: g.res * 2 };
  }
  // A failed read can be tried again
  function load() { return loading || (loading = read().then((l) => { levels = l; }, (err) => { loading = null; throw err; })); }

  // Depth in decimeters at a Web Mercator place, or NaN. Bilinear between cell centers; beside
  // a cell with no data, the cell the place is in.
  function sample(g, mx, my) {
    const fx = (mx - g.x0) / g.res, fy = (g.y0 - my) / g.res;
    if (!(fx >= 0 && fy >= 0 && fx < g.nc && fy < g.nr)) return NaN;
    const own = g.z[Math.floor(fy) * g.nc + Math.floor(fx)];
    if (own === NONE) return NaN;
    const x = Math.floor(fx - 0.5), y = Math.floor(fy - 0.5);
    if (x < 0 || y < 0 || x + 1 >= g.nc || y + 1 >= g.nr) return own;
    const i = y * g.nc + x, a = g.z[i], b = g.z[i + 1], c = g.z[i + g.nc], d = g.z[i + g.nc + 1];
    if (a === NONE || b === NONE || c === NONE || d === NONE) return own;
    const u = fx - 0.5 - x, v = fy - 0.5 - y;
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
  }
  function depthAt(lat, lon) {
    if (!levels) return null;
    const d = sample(levels[0], lon / 180 * HALF, Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI * HALF);
    return Number.isNaN(d) ? null : d / 10;
  }

  const N = 256, RELIEF = 12;              // slopes are exaggerated for shading: the seabed is gentle
  function draw(canvas, { x, y, z }) {
    const px = 2 * HALF / (N * 2 ** z), left = -HALF + x * N * px, top = HALF - y * N * px;
    const g = levels[Math.max(0, Math.min(levels.length - 1, Math.round(Math.log2(px / levels[0].res))))];
    const W = N + 2, d = new Float32Array(W * W);     // one extra pixel all round, for the slopes
    let any = false;
    for (let r = 0, i = 0; r < W; r++) for (let c = 0; c < W; c++, i++) { d[i] = sample(g, left + (c - 0.5) * px, top - (r - 0.5) * px); if (d[i] === d[i]) any = true; }
    if (!any) return;
    const ground = px / Math.cosh((top - N / 2 * px) / HALF * Math.PI);      // meters on the ground per pixel
    const k = RELIEF / (20 * ground);                 // decimeters over two pixels -> slope
    const ctx = canvas.getContext('2d'), img = ctx.createImageData(N, N), o = img.data;
    for (let r = 0, p = 0; r < N; r++) for (let c = 0; c < N; c++, p += 4) {
      const i = (r + 1) * W + c + 1, v = d[i];
      if (v !== v) continue;
      // light from the northwest, 45 degrees up; flat = 1. Depth is positive down.
      const e = (d[i + 1] - d[i - 1]) * k, s = (d[i + W] - d[i - W]) * k;
      let f = (1 - e - s) / Math.sqrt(1 + e * e + s * s);
      f = f !== f ? 1 : f < 0.45 ? 0.45 : f > 1.35 ? 1.35 : f;
      const dm = Math.min(MAXDM, Math.round(v)) * 3;
      for (let j = 0; j < 3; j++) { const q = v < 0 ? dryRGB[j] : ramp[dm + j]; o[p + j] = f <= 1 ? q * f : q + (255 - q) * (f - 1); }
      o[p + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }

  // onReady() after the grid is read, onError(err) if it cannot be
  function layer({ onReady, onError }) {
    const Grid = L.GridLayer.extend({
      createTile(coords) {
        const c = document.createElement('canvas'); c.width = c.height = N;
        if (levels) draw(c, coords);
        return c;
      },
      onAdd(map) {
        L.GridLayer.prototype.onAdd.call(this, map);
        if (!levels) load().then(() => { if (this._map) this.redraw(); onReady(); }, onError);
      },
    });
    return new Grid({ minZoom: 6, maxZoom: 17, keepBuffer: 3 });
  }

  const key = () => `<div><i style="background:${DRIES}"></i>dries</div>` +
    STOPS.map(([d, col], i) => `<div><i style="background:${col}"></i>${d}${i === STOPS.length - 1 ? ' and deeper' : ''}</div>`).join('');

  return { layer, load, depthAt, key, ready: () => !!levels };
})();
