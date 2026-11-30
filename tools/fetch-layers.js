// Downloads the Natural Earth sources used by build-layers.js (rivers, lakes)
// and build-geo-layers.js (terrain, roads, regions, cities) into tools/.cache/
// (gitignored). Natural Earth is public domain. Files already downloaded are
// kept; delete tools/.cache/ to refresh them.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const BASE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/';
const FILES = [
  'ne_50m_rivers_lake_centerlines.geojson', 'ne_50m_lakes.geojson',
  'ne_10m_roads.geojson', 'ne_10m_populated_places_simple.geojson',
  'ne_10m_admin_1_states_provinces_lines.geojson', 'ne_10m_admin_1_states_provinces.geojson',
  'ne_10m_geography_regions_elevation_points.geojson',
];
// Shaded relief, 1:50m (10800×5400 GeoTIFF inside a zip).
const RELIEF = { url: 'https://naciscdn.org/naturalearth/50m/raster/SR_50M.zip', entry: 'SR_50M.tif', dest: path.join('sr', 'SR_50M.tif') };
const CACHE = path.join(__dirname, '.cache');

async function get(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
// Minimal zip reader: finds one entry through the central directory.
function unzipEntry(zip, name) {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('not a zip file');
  let p = zip.readUInt32LE(eocd + 16);
  for (let i = 0, n = zip.readUInt16LE(eocd + 10); i < n; i++) {
    const method = zip.readUInt16LE(p + 10), size = zip.readUInt32LE(p + 20), nameLen = zip.readUInt16LE(p + 28);
    const extra = zip.readUInt16LE(p + 30), comment = zip.readUInt16LE(p + 32), local = zip.readUInt32LE(p + 42);
    if (zip.toString('utf8', p + 46, p + 46 + nameLen).split('/').pop() === name) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      if (method === 0) return data;
      if (method === 8) return zlib.inflateRawSync(data);
      throw new Error(`unsupported zip compression ${method}`);
    }
    p += 46 + nameLen + extra + comment;
  }
  throw new Error(`${name} not in zip`);
}

(async () => {
  fs.mkdirSync(CACHE, { recursive: true });
  for (const name of FILES) {
    const dest = path.join(CACHE, name);
    if (fs.existsSync(dest)) { console.log(`${name}: cached`); continue; }
    const body = await get(BASE + name);
    JSON.parse(body.toString('utf8')); // must be valid JSON
    fs.writeFileSync(dest, body);
    console.log(`${name}: ${body.length} bytes`);
  }
  const tif = path.join(CACHE, RELIEF.dest);
  if (fs.existsSync(tif)) console.log(`${RELIEF.entry}: cached`);
  else {
    const data = unzipEntry(await get(RELIEF.url), RELIEF.entry);
    fs.mkdirSync(path.dirname(tif), { recursive: true });
    fs.writeFileSync(tif, data);
    console.log(`${RELIEF.entry}: ${data.length} bytes`);
  }
})().catch((err) => { console.error(err.message); process.exit(1); });
