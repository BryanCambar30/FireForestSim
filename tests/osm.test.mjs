import assert from 'node:assert/strict';
import {
  overpassQuery, overpassUrl, parseOverpass, polygonAreaM2, classifyBuilding, roadWidthM, halfWidthCells,
  rasterizeOsm, fetchOsmFeatures, OsmError, osmUsable, OVERPASS_ENDPOINTS,
} from '../src/scripts/osm.js';
import { VEG } from '../src/scripts/engine.js';

const LAT0 = 14.0, LON0 = -87.0;
const SIDE = 200, COLS = 20, ROWS = 20, SCALE = 10; // 20×20 celdas de 10 m
const mLat = SIDE / 111320;
const mLon = SIDE / (111320 * Math.cos((LAT0 * Math.PI) / 180));
const bbox = { west: LON0, east: LON0 + mLon, south: LAT0, north: LAT0 + mLat };
// celda (fila, columna) [0..1] -> lat/lon; (0,0) = esquina noroeste
const ll = (r, c) => [bbox.north - (r / ROWS) * mLat, bbox.west + (c / COLS) * mLon];
const rect = (r1, c1, r2, c2) => [ll(r1, c1), ll(r1, c2), ll(r2, c2), ll(r2, c1), ll(r1, c1)];
const feat = (o = {}) => ({ buildings: [], roads: [], waters: [], rivers: [], ...o });
const run = (features, scale = SCALE, cols = COLS, rows = ROWS) => rasterizeOsm({ features, bbox, cols, rows, scaleMeters: scale });

// --- consulta y URL ---
{
  const q = overpassQuery({ west: -87, south: 14, east: -86.9, north: 14.1 });
  assert.ok(q.startsWith('[out:json][timeout:25];') && q.endsWith('out geom;'));
  assert.ok(q.includes('way["building"](14,-87,14.1,-86.9)'), 'orden Overpass: sur, oeste, norte, este');
  assert.ok(q.includes('way["natural"="water"]') && q.includes('way["waterway"~') && q.includes('way["highway"~'));
  const u = overpassUrl('https://x.example/api/interpreter', q);
  assert.ok(u.startsWith('https://x.example/api/interpreter?data=') && !u.includes(' ') && !u.includes('"'));
  assert.equal(decodeURIComponent(u.split('data=')[1]), q);
  assert.equal(OVERPASS_ENDPOINTS.length, 3);
  assert.ok(osmUsable(10, 1200) && osmUsable(1, 80) && !osmUsable(100, 3000) && !osmUsable(10, 5000));
}

// --- lectura ---
{
  const g = (pts) => pts.map(([lat, lon]) => ({ lat, lon }));
  const parsed = parseOverpass({ elements: [
    { type: 'way', tags: { building: 'house' }, geometry: g(rect(2, 2, 4, 4)) },
    { type: 'way', tags: { highway: 'residential' }, geometry: g([ll(10, 0), ll(10, 20)]) },
    { type: 'way', tags: { natural: 'water' }, geometry: g(rect(15, 15, 18, 18)) },
    { type: 'way', tags: { waterway: 'stream' }, geometry: g([ll(0, 10), ll(20, 10)]) },
    { type: 'node', lat: 1, lon: 1, tags: { building: 'yes' } },
    { type: 'way', tags: { building: 'yes' } },
    { type: 'way', tags: { building: 'yes' }, geometry: g([ll(1, 1)]) },
    { type: 'way', tags: { amenity: 'bench' }, geometry: g([ll(1, 1), ll(2, 2)]) },
  ] });
  assert.deepEqual([parsed.buildings.length, parsed.roads.length, parsed.waters.length, parsed.rivers.length], [1, 1, 1, 1]);
  assert.deepEqual(parseOverpass(null), { buildings: [], roads: [], waters: [], rivers: [] });
}

// --- geometría y clasificación ---
{
  const dLat = 100 / 111320, dLon = 100 / (111320 * Math.cos((14 * Math.PI) / 180));
  const sq = [[14, -87], [14, -87 + dLon], [14 + dLat, -87 + dLon], [14 + dLat, -87]];
  assert.ok(Math.abs(polygonAreaM2(sq) - 10000) < 100, `área ${polygonAreaM2(sq)}`);
  assert.equal(polygonAreaM2([[0, 0], [1, 1]]), 0);
  assert.equal(classifyBuilding({ building: 'house' }, 120), 'casa');
  assert.equal(classifyBuilding({ building: 'yes' }, 200), 'casa');
  assert.equal(classifyBuilding({ building: 'apartments' }, 300), 'edificio');
  assert.equal(classifyBuilding({ building: 'yes', 'building:levels': '5' }, 200), 'edificio');
  assert.equal(classifyBuilding({ building: 'yes', 'building:levels': '2' }, 200), 'casa');
  assert.equal(classifyBuilding({ building: 'yes' }, 1600), 'edificio');
  assert.equal(roadWidthM({ highway: 'primary_link' }), 12); assert.equal(roadWidthM({ highway: 'service' }), 3); assert.equal(roadWidthM({ highway: 'raro' }), 6);
  assert.equal(halfWidthCells(6, 10), 0); assert.equal(halfWidthCells(14, 10), 0); assert.equal(halfWidthCells(6, 1), 2); assert.equal(halfWidthCells(3, 1), 1);
}

// --- rasterización ---
{
  // vivienda de 30×40 m = 3×4 celdas = 1200 m² (< 1500) => 12 celdas de casa exactas
  let r = run(feat({ buildings: [{ ring: rect(5, 5, 8, 9), tags: { building: 'house' } }] }));
  assert.equal(r.counts.casa, 12); assert.equal(r.cells.size, 12);
  for (let rr = 5; rr < 8; rr++) for (let cc = 5; cc < 9; cc++) assert.equal(r.cells.get(rr * COLS + cc), 'casa');

  // edificio grande (≥ 1500 m²) => edificio
  r = run(feat({ buildings: [{ ring: rect(2, 2, 8, 8), tags: { building: 'yes' } }] }));
  assert.equal(r.counts.edificio, 36);

  // una casita de 6×6 m (menor que la celda) NO desaparece: pinta al menos la celda del centroide
  const tiny = [ll(10.2, 10.2), ll(10.2, 10.8), ll(10.8, 10.8), ll(10.8, 10.2)];
  r = run(feat({ buildings: [{ ring: tiny, tags: { building: 'house' } }] }));
  assert.equal(r.counts.casa, 1); assert.equal(r.cells.get(10 * COLS + 10), 'casa');

  // calle horizontal = una celda de grosor a 10 m
  r = run(feat({ roads: [{ pts: [ll(10.5, 0), ll(10.5, 20)], tags: { highway: 'residential' } }] }));
  assert.equal(r.counts.calle, 20);
  for (let cc = 0; cc < 20; cc++) assert.equal(r.cells.get(10 * COLS + cc), 'calle');

  // calle diagonal: conectada POR LADOS (4-vecindad) en un solo trozo
  r = run(feat({ roads: [{ pts: [ll(0.5, 0.5), ll(19.5, 19.5)], tags: { highway: 'residential' } }] }));
  const road = new Set(r.cells.keys());
  const start = [...road][0]; const seen = new Set([start]); const stack = [start];
  while (stack.length) {
    const i = stack.pop(); const row = Math.floor(i / COLS), col = i % COLS;
    for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const j = (row + dr) * COLS + col + dc;
      if (row + dr >= 0 && row + dr < ROWS && col + dc >= 0 && col + dc < COLS && road.has(j) && !seen.has(j)) { seen.add(j); stack.push(j); }
    }
  }
  assert.equal(seen.size, road.size, 'una calle diagonal debe ser un solo trozo conectado por lados (si no, el fuego se filtra)');

  // prioridades: lago < río < calle < edificio
  r = run(feat({
    waters: [{ ring: rect(1, 1, 6, 6), tags: {} }],
    rivers: [{ pts: [ll(0.5, 12.5), ll(19.5, 12.5)], tags: { waterway: 'stream' } }],
    roads: [{ pts: [ll(10.5, 0), ll(10.5, 20)], tags: { highway: 'residential' } }],
    buildings: [{ ring: rect(10, 3, 11, 5), tags: { building: 'house' } }],
  }));
  assert.equal(r.cells.get(10 * COLS + 12), 'calle', 'calle sobre río = puente');
  assert.equal(r.cells.get(5 * COLS + 12), 'agua');
  assert.equal(r.cells.get(10 * COLS + 3), 'casa', 'el edificio gana a la calle');
  assert.equal(r.cells.get(10 * COLS + 8), 'calle');
  assert.equal(r.cells.get(3 * COLS + 3), 'agua', 'lago relleno');
  const total = Object.values(r.counts).reduce((s, x) => s + x, 0);
  assert.equal(total, r.cells.size, 'los contadores coinciden con las celdas pintadas');
  for (const v of r.cells.values()) assert.ok(v in VEG);

  // fuera del área: se ignora sin fallar
  r = run(feat({ buildings: [{ ring: [[bbox.north + 1, bbox.west], [bbox.north + 1, bbox.east], [bbox.north + 2, bbox.east]], tags: { building: 'house' } }],
                 roads: [{ pts: [[bbox.south - 1, bbox.west], [bbox.south - 2, bbox.east]], tags: { highway: 'service' } }] }));
  assert.equal(r.cells.size, 0);

  // a 1 m, una calle residencial de 6 m mide 5 celdas de ancho
  const bb1 = { west: LON0, east: LON0 + 100 / (111320 * Math.cos((LAT0 * Math.PI) / 180)), south: LAT0, north: LAT0 + 100 / 111320 };
  const r1 = rasterizeOsm({ features: feat({ roads: [{ pts: [[LAT0 + 50 / 111320, bb1.west], [LAT0 + 50 / 111320, bb1.east]], tags: { highway: 'residential' } }] }), bbox: bb1, cols: 100, rows: 100, scaleMeters: 1 });
  const rowsHit = new Set([...r1.cells.keys()].map((i) => Math.floor(i / 100)));
  assert.equal(rowsHit.size, 5);
}

// --- red con servidores espejo ---
{
  const json = { elements: [{ type: 'way', tags: { building: 'yes' }, geometry: [{ lat: 1, lon: 1 }, { lat: 1, lon: 2 }, { lat: 2, lon: 2 }] }] };
  const calls = [];
  const ok = await fetchOsmFeatures({ bbox, fetchJson: async (u) => { calls.push(u); if (calls.length === 1) throw new Error('HTTP 429'); return json; } });
  assert.equal(ok.buildings.length, 1); assert.equal(calls.length, 2);
  assert.ok(calls[0].startsWith(OVERPASS_ENDPOINTS[0]) && calls[1].startsWith(OVERPASS_ENDPOINTS[1]));
  // "remark" de error (tiempo agotado) = se prueba el siguiente
  let n = 0;
  const viaRemark = await fetchOsmFeatures({ bbox, fetchJson: async () => (++n === 1 ? { elements: [], remark: 'runtime error: Query timed out' } : json) });
  assert.equal(viaRemark.buildings.length, 1); assert.equal(n, 2);
  // todos fallan => error claro con los servidores
  await assert.rejects(fetchOsmFeatures({ bbox, fetchJson: async () => { throw new TypeError('Failed to fetch'); } }),
    (e) => e instanceof OsmError && e.code === 'network' && /overpass-api\.de/.test(e.message) && /kumi/.test(e.message));
}
console.log('OK osm');
