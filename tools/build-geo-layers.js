// Builds the background map layers Terrain / Mountains, Roads, Regions and
// Cities from Natural Earth (public domain). Rivers and lakes are built by
// build-layers.js and are not touched here (their feature ids are referenced
// by the backend; these layers are background only and carry no ids).
//
//   npm run fetch-layers       # downloads the sources into tools/.cache/
//   npm run build-geo-layers   # writes ../layers/{terrain,roads,regions,cities}.json (+ terrain/ tiles)
//   npm run build-app          # stamps the new content hashes into ../index.html
//
// File format (an object; rivers/lakes are arrays of {i,d,b}):
//   lines:  [{t, d}]           one merged SVG path per zoom threshold t
//   points: [[x, y, t, c, n]]  map coordinates, threshold, class, name
//   labels: [[x, y, t, n]]     label-only points (region names)
//   raster: {levels: [{w, h, cols, rows, path, tiles: {"c_r": hash}}]}
//   more:   [{from, path}]     a file with the same keys holding the tiers
//                              t >= from, loaded when the player zooms in that far
// t is Natural Earth's own min_zoom / min_label, in web-map zoom units; the
// client converts its view to the same unit (docs/SYSTEM_ARCHITECTURE.md,
// "Map layers"). Projection as everywhere: x = (lon+180)*1000/360, y = (90-lat)*1000/360.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const CACHE = path.join(__dirname, '.cache');
const OUT = path.join(__dirname, '..', 'layers');
const S = 1000 / 360;
const R1 = (v) => Math.round(v * 10) / 10;
const X = (lon) => (lon + 180) * S;
const Y = (lat) => (90 - lat) * S;

function load(file) {
  const p = path.join(CACHE, file);
  if (!fs.existsSync(p)) { console.error(`Missing ${p}. Run \`npm run fetch-layers\` first.`); process.exit(1); }
  return JSON.parse(fs.readFileSync(p, 'utf8')).features;
}

// ---- lines ----------------------------------------------------------------
// Douglas-Peucker in map units, then 0.1-unit rounding (≈ 2 px at the
// largest zoom on a phone) and relative path commands to keep files small.
function dp(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1e-9;
    let max = -1, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + bx * ay - by * ax) / len;
      if (d > max) { max = d; idx = i; }
    }
    if (max > tol) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
function linePath(geometry, tol) {
  if (!geometry) return '';
  const lines = geometry.type === 'LineString' ? [geometry.coordinates] : geometry.type === 'MultiLineString' ? geometry.coordinates : [];
  let d = '';
  for (const line of lines) {
    const pts = dp(line.map(([lon, lat]) => [X(lon), Y(lat)]), tol).map(([x, y]) => [Math.round(x * 10), Math.round(y * 10)]);
    const uniq = pts.filter((p, i) => !i || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);
    if (uniq.length < 2) continue;
    d += `M${uniq[0][0] / 10} ${uniq[0][1] / 10}l` + uniq.slice(1).map((p, i) => `${(p[0] - uniq[i][0]) / 10} ${(p[1] - uniq[i][1]) / 10}`).join(' ');
  }
  return d.replace(/(^|[ lM-])0\./g, '$1.');
}
// Groups features by integer threshold; one merged path per group.
function mergeLines(features, threshold, tol) {
  const groups = new Map();
  for (const f of features) {
    const t = Math.floor(threshold(f.properties));
    const d = linePath(f.geometry, tol);
    if (d) groups.set(t, (groups.get(t) || '') + d);
  }
  return [...groups.entries()].sort((a, b) => a[0] - b[0]).map(([t, d]) => ({ t, d }));
}

// ---- raster (shaded relief) -----------------------------------------------
// SR_50M.tif: 10800×5400, 8-bit gray, uncompressed, one row per strip,
// covering -180..180 / 90..-90 (same projection as the map). 206 is flat
// (ocean and plains): darker is shadow, lighter is sunlit slope.
function readTiff(file) {
  const b = fs.readFileSync(file);
  if (b.toString('latin1', 0, 2) !== 'II') throw new Error('expected a little-endian TIFF');
  const ifd = b.readUInt32LE(4), n = b.readUInt16LE(ifd), tags = {};
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12, type = b.readUInt16LE(e + 2), cnt = b.readUInt32LE(e + 4);
    tags[b.readUInt16LE(e)] = { cnt, val: type === 3 && cnt === 1 ? b.readUInt16LE(e + 8) : b.readUInt32LE(e + 8) };
  }
  const W = tags[256].val, H = tags[257].val;
  if (tags[258].val !== 8 || tags[259].val !== 1 || tags[277].val !== 1 || tags[278].val !== 1) throw new Error('unsupported TIFF layout');
  const px = Buffer.alloc(W * H);
  for (let y = 0; y < H; y++) b.copy(px, y * W, b.readUInt32LE(tags[273].val + y * 4), b.readUInt32LE(tags[273].val + y * 4) + W);
  return { W, H, px };
}
function downsample({ W, H, px }, f) {
  const w = W / f, h = H / f, out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) s += px[(y * f + j) * W + x * f + i];
    out[y * w + x] = s / (f * f);
  }
  return { w, h, v: out };
}
// Palette PNG: index 0 transparent, 1..SH black with rising alpha (shadow),
// then HL white levels (light). Works on light and dark themes alike.
const FLAT = 206, SH = 64, HL = 24, SHADOW_RANGE = 110, LIGHT_RANGE = 40;
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (buf) => { let c = -1; for (const x of buf) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
const PLTE = Buffer.alloc((1 + SH + HL) * 3), TRNS = Buffer.alloc(1 + SH + HL);
for (let i = 1; i <= SH; i++) TRNS[i] = Math.round((i / SH) * 255);
for (let i = 1; i <= HL; i++) { PLTE.fill(255, (SH + i) * 3, (SH + i) * 3 + 3); TRNS[SH + i] = Math.round((i / HL) * 200); }
function png(img, x0, y0, w, h) {
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w + 1)] = 0;
    for (let x = 0; x < w; x++) {
      // No dithering: browsers magnify tiles smoothly, and a dither pattern
      // would show up as a grid when zoomed in.
      const v = img.v[(y0 + y) * img.w + x0 + x];
      let idx = 0;
      if (v < FLAT - 1) idx = Math.max(0, Math.min(SH, Math.round(((FLAT - v) / SHADOW_RANGE) * SH)));
      else if (v > FLAT + 1) { const l = Math.max(0, Math.min(HL, Math.round(((v - FLAT) / LIGHT_RANGE) * HL))); idx = l ? SH + l : 0; }
      raw[y * (w + 1) + 1 + x] = idx;
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 3;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('PLTE', PLTE), chunk('tRNS', TRNS),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
const hash = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 10);
function buildRaster() {
  const tif = path.join(CACHE, 'sr', 'SR_50M.tif');
  if (!fs.existsSync(tif)) { console.error(`Missing ${tif}. Run \`npm run fetch-layers\` first.`); process.exit(1); }
  const src = readTiff(tif);
  const dir = path.join(OUT, 'terrain');
  fs.rmSync(dir, { recursive: true, force: true });
  // Level 0: one overview image (1.35 px per map unit). Level 1: 8×4 tiles
  // (5.4 px per map unit), loaded only for the visible part of the map.
  const levels = [{ f: 8, cols: 1, rows: 1 }, { f: 2, cols: 8, rows: 4 }].map(({ f, cols, rows }, z) => {
    const img = downsample(src, f), tw = img.w / cols, th = img.h / rows, rel = `terrain/${z}/`, tiles = {};
    fs.mkdirSync(path.join(OUT, rel), { recursive: true });
    let bytes = 0;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const buf = png(img, c * tw, r * th, tw, th);
      fs.writeFileSync(path.join(OUT, rel, `${c}_${r}.png`), buf); tiles[`${c}_${r}`] = hash(buf); bytes += buf.length;
    }
    console.log(`  terrain level ${z}: ${img.w}×${img.h}, ${cols * rows} tile(s), ${bytes} bytes`);
    return { w: img.w, h: img.h, cols, rows, path: rel, tiles };
  });
  return { levels };
}

// ---- layers -----------------------------------------------------------------
const name = (p) => String(p.name_en || p.name || '').trim();
const pt = (lon, lat) => [R1(X(lon)), R1(Y(lat))];
const layers = {
  roads() {
    // Highways and main roads only; NE's "Unknown"/"Track"/ferries are left out.
    // Thresholds > 6 are beyond the map's largest zoom on most screens.
    const keep = new Set(['Major Highway', 'Secondary Highway', 'Beltway', 'Bypass', 'Road']);
    const fs_ = load('ne_10m_roads.geojson').filter((f) => f.properties.featurecla === 'Road' && keep.has(f.properties.type) && f.properties.min_zoom <= 6);
    return { lines: mergeLines(fs_, (p) => p.min_zoom, 0.08) };
  },
  regions() {
    // First-level administrative boundaries (states, provinces, regions) and their names.
    const lines = load('ne_10m_admin_1_states_provinces_lines.geojson').filter((f) => f.properties.MIN_ZOOM <= 7);
    const labels = load('ne_10m_admin_1_states_provinces.geojson')
      .filter((f) => f.properties.min_label <= 8 && name(f.properties) && f.properties.latitude != null)
      .map((f) => [...pt(f.properties.longitude, f.properties.latitude), f.properties.min_label, name(f.properties)])
      .sort((a, b) => a[2] - b[2] || a[3].localeCompare(b[3]));
    return { lines: mergeLines(lines, (p) => p.MIN_ZOOM, 0.08), labels };
  },
  cities() {
    // c: 2 national capital, 1 first-level capital, 0 other. Stations and
    // historic places are left out.
    const cls = (p) => (p.adm0cap ? 2 : /^Admin-1/.test(p.featurecla) ? 1 : 0);
    const points = load('ne_10m_populated_places_simple.geojson')
      .filter((f) => /capital|Populated place/i.test(f.properties.featurecla) && f.properties.min_zoom <= 8 && name(f.properties))
      .map((f) => [...pt(f.properties.longitude, f.properties.latitude), f.properties.min_zoom, cls(f.properties), name(f.properties)])
      .sort((a, b) => a[2] - b[2] || b[3] - a[3] || a[4].localeCompare(b[4]));
    return { points };
  },
  terrain() {
    // Shaded relief plus mountain peaks (names only, no elevations: not verified here).
    const points = load('ne_10m_geography_regions_elevation_points.geojson')
      .filter((f) => f.properties.featurecla === 'mountain' && name(f.properties))
      .map((f) => [...pt(f.geometry.coordinates[0], f.geometry.coordinates[1]), f.properties.min_zoom, 0, name(f.properties)])
      .sort((a, b) => a[2] - b[2] || a[4].localeCompare(b[4]));
    return { raster: buildRaster(), points };
  },
};

// Detail split (low bandwidth): features with t >= DETAIL_FROM go into
// <id>-detail.json, which the client loads only when the player first zooms in
// that far. The main file names it in `more: [{from, path}]`. Terrain stays in
// one file (its points are small; its raster is tiled already).
const DETAIL_FROM = 5;
function split(data) {
  const base = { ...data }, detail = {};
  if (data.lines) { base.lines = data.lines.filter((l) => l.t < DETAIL_FROM); detail.lines = data.lines.filter((l) => l.t >= DETAIL_FROM); }
  if (data.points) { base.points = data.points.filter((p) => p[2] < DETAIL_FROM); detail.points = data.points.filter((p) => p[2] >= DETAIL_FROM); }
  if (data.labels) { base.labels = data.labels.filter((p) => p[2] < DETAIL_FROM); detail.labels = data.labels.filter((p) => p[2] >= DETAIL_FROM); }
  return { base, detail };
}
const only = process.argv.slice(2);
const n = (data, k) => (data[k] && data[k].length ? `${data[k].length} ${k}` : null);
for (const [id, build] of Object.entries(layers)) {
  if (only.length && !only.includes(id)) continue;
  const data = build();
  const dest = path.join(OUT, `${id}.json`), detailDest = path.join(OUT, `${id}-detail.json`);
  fs.rmSync(detailDest, { force: true });
  if (id === 'terrain') {
    fs.writeFileSync(dest, JSON.stringify(data));
  } else {
    const { base, detail } = split(data);
    base.more = [{ from: DETAIL_FROM, path: `${id}-detail.json` }];
    fs.writeFileSync(dest, JSON.stringify(base));
    fs.writeFileSync(detailDest, JSON.stringify(detail));
    console.log(`${id}-detail: ${['lines', 'points', 'labels'].map((k) => n(detail, k)).filter(Boolean).join(', ')}; ${fs.statSync(detailDest).size} bytes`);
  }
  const main = JSON.parse(fs.readFileSync(dest, 'utf8'));
  console.log(`${id}: ${['lines', 'points', 'labels'].map((k) => n(main, k)).filter(Boolean).join(', ')}; ${fs.statSync(dest).size} bytes`);
}
