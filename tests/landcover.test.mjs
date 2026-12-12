import assert from 'node:assert/strict';
import {
  toMercator, mercatorBBox, worldCoverUrl, esriImageryUrl, WORLDCOVER_CLASSES, nearestWorldCoverClass,
  classifyWorldCoverPixels, modeByCell, meanColorByCell, worldCoverToVeg, mixedForest, refineVegetationState,
  classifyImageryCell, greenIndex, DEFAULT_WORLDCOVER_BASE, DEFAULT_ESRI_BASE,
} from '../src/scripts/landcover.js';
import { VEG } from '../src/scripts/engine.js';

// --- Proyección ---
{
  const o = toMercator(0, 0);
  assert.ok(Math.abs(o.x) < 1e-6 && Math.abs(o.y) < 1e-6);
  assert.ok(Math.abs(toMercator(0, 180).x - 20037508.34) < 1);
  const rad = Math.PI / 180;
  assert.ok(Math.abs(toMercator(14, -87).x - 6378137 * -87 * rad) < 1e-6);
  const b = mercatorBBox(14, -87, 1000);
  assert.ok(Math.abs((b.maxx - b.minx) - (b.maxy - b.miny)) < 1e-6, 'el cuadrado sigue siendo cuadrado');
  assert.ok(Math.abs((b.maxx - b.minx) - 1000 / Math.cos(14 * rad)) < 1e-6, 'Mercator estira 1/cos(lat)');
  const c = toMercator(14, -87);
  assert.ok(Math.abs((b.minx + b.maxx) / 2 - c.x) < 1e-6 && Math.abs((b.miny + b.maxy) / 2 - c.y) < 1e-6);
}

// --- URLs ---
{
  const bbox = mercatorBBox(14, -87, 480);
  const u = new URL(worldCoverUrl({ bbox, width: 144, height: 144 }));
  assert.equal(u.origin + u.pathname, `${DEFAULT_WORLDCOVER_BASE}/wms/v2`);
  const q = Object.fromEntries(u.searchParams);
  assert.equal(q.LAYERS, 'WORLDCOVER_2021_MAP'); assert.equal(q.VERSION, '1.1.1'); assert.equal(q.SRS, 'EPSG:3857');
  assert.equal(q.WIDTH, '144'); assert.equal(q.HEIGHT, '144'); assert.equal(q.FORMAT, 'image/png'); assert.equal(q.REQUEST, 'GetMap');
  const [minx, miny, maxx, maxy] = q.BBOX.split(',').map(Number);
  assert.ok(minx < maxx && miny < maxy && Math.abs(minx - bbox.minx) < 0.01);
  const e = new URL(esriImageryUrl({ bbox, width: 144, height: 144 }));
  assert.equal(e.origin, DEFAULT_ESRI_BASE);
  assert.ok(e.pathname.endsWith('/World_Imagery/MapServer/export'));
  const eq = Object.fromEntries(e.searchParams);
  assert.equal(eq.bboxSR, '3857'); assert.equal(eq.imageSR, '3857'); assert.equal(eq.size, '144,144'); assert.equal(eq.f, 'image');
  // base alternativa (proxy), con barras sobrantes
  assert.ok(worldCoverUrl({ base: 'https://p.dev/terrascope//', bbox, width: 3, height: 3 }).startsWith('https://p.dev/terrascope/wms/v2?'));
}

// --- Clases de WorldCover ---
for (const [id, def] of Object.entries(WORLDCOVER_CLASSES)) {
  assert.equal(nearestWorldCoverClass(...def.rgb), Number(id), `color exacto de ${def.name}`);
  const noisy = def.rgb.map((v, k) => Math.min(255, Math.max(0, v + [8, -9, 7][k])));
  assert.equal(nearestWorldCoverClass(...noisy), Number(id), `color con ruido de ${def.name}`);
}
assert.equal(nearestWorldCoverClass(0, 100, 0, 0), 0, 'transparente = sin dato');
assert.equal(nearestWorldCoverClass(0, 0, 0), 0, 'negro no es ninguna clase');
assert.equal(nearestWorldCoverClass(255, 0, 255), 0);

const PAINT = (cols, rows, fn) => {
  const data = new Uint8ClampedArray(cols * rows * 4);
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const [r, g, b, a = 255] = fn(x, y);
    data.set([r, g, b, a], (y * cols + x) * 4);
  }
  return data;
};

// --- Clasificar y votar por celda ---
{
  // imagen 12×12 = 4×4 celdas de 3×3 píxeles: izquierda arbóreo (10), derecha pastizal (30)
  const img = PAINT(12, 12, (x) => (x < 6 ? WORLDCOVER_CLASSES[10].rgb : WORLDCOVER_CLASSES[30].rgb));
  const { classes, matched } = classifyWorldCoverPixels(img, 12, 12);
  assert.equal(matched, 1);
  const cells = modeByCell(classes, 12, 12, 4, 4);
  assert.deepEqual([...cells.slice(0, 4)], [10, 10, 30, 30]);

  // voto por mayoría: 5 de 9 píxeles son agua (80) y 4 son cultivo (40)
  const mix = PAINT(3, 3, (x, y) => (y * 3 + x < 5 ? WORLDCOVER_CLASSES[80].rgb : WORLDCOVER_CLASSES[40].rgb));
  assert.equal(modeByCell(classifyWorldCoverPixels(mix, 3, 3).classes, 3, 3, 1, 1)[0], 80);

  // sin datos: transparente => 0 y no cuenta como "no reconocido"
  const clear = PAINT(3, 3, () => [0, 0, 0, 0]);
  const cr = classifyWorldCoverPixels(clear, 3, 3);
  assert.equal(cr.matched, 0); assert.equal(modeByCell(cr.classes, 3, 3, 1, 1)[0], 0);

  // un servicio que devuelve otra cosa (p. ej. un error dibujado o un estilo distinto): casi nada se reconoce
  const strange = PAINT(12, 12, (x, y) => [(x * 37) % 256, (y * 53) % 256, (x * y * 11) % 256]);
  assert.ok(classifyWorldCoverPixels(strange, 12, 12).matched < 0.3, 'colores desconocidos => matched bajo');
}

// --- Color medio por celda ---
{
  const img = PAINT(6, 3, (x) => (x < 3 ? [100, 200, 50] : [0, 0, 0, 0]));
  const m = meanColorByCell(img, 6, 3, 2, 1);
  assert.deepEqual(m[0], [100, 200, 50]); assert.equal(m[1], null, 'celda totalmente transparente = null');
  const two = PAINT(2, 1, (x) => (x === 0 ? [0, 0, 0] : [100, 100, 100]));
  assert.deepEqual(meanColorByCell(two, 2, 1, 1, 1)[0], [50, 50, 50]);
}

// --- WorldCover => tipo del simulador ---
{
  const expect = { 10: 'pino', 20: 'matorral', 30: 'pastizal', 40: 'cultivo', 50: 'casa', 60: 'empty', 70: 'empty', 80: 'agua', 90: 'humeda', 95: 'latifoliado', 100: 'empty' };
  for (const [id, veg] of Object.entries(expect)) {
    assert.equal(worldCoverToVeg(Number(id)), veg);
    assert.ok(veg in VEG, `${veg} existe en el catálogo del motor`);
  }
  assert.equal(worldCoverToVeg(0), null); assert.equal(worldCoverToVeg(99), null);
  assert.equal(worldCoverToVeg(10, { forest: 'latifoliado' }), 'latifoliado');
  // bosque mixto: parches de 6×6, determinista, ambos tipos presentes
  const seen = new Set();
  for (let r = 0; r < 60; r++) for (let c = 0; c < 60; c++) {
    const t = worldCoverToVeg(10, { forest: 'mixto', row: r, col: c });
    seen.add(t);
    assert.equal(t, worldCoverToVeg(10, { forest: 'mixto', row: Math.floor(r / 6) * 6, col: Math.floor(c / 6) * 6 }), 'uniforme dentro del parche');
    assert.equal(t, mixedForest(r, c));
  }
  assert.deepEqual([...seen].sort(), ['latifoliado', 'pino']);
}

// --- Estado de la vegetación por color ---
{
  const forest = [40, 80, 40], grass = [120, 150, 70], dryGrass = [190, 170, 110], burnt = [50, 45, 40], gray = [130, 130, 130];
  assert.ok(greenIndex(forest) > 0.2 && greenIndex(grass) > 0.1 && greenIndex(dryGrass) < 0);
  assert.equal(refineVegetationState('pino', forest), 'pino');
  assert.equal(refineVegetationState('pastizal', grass), 'pastizal');
  assert.equal(refineVegetationState('pastizal', dryGrass), 'seca');
  assert.equal(refineVegetationState('pino', burnt), 'muerta');
  assert.equal(refineVegetationState('cultivo', gray), 'cultivo', 'ambiguo: se conserva el tipo');
  for (const v of ['casa', 'edificio', 'agua', 'empty', 'calle', 'humeda', 'seca']) assert.equal(refineVegetationState(v, burnt), v, `${v} no se refina`);
  assert.equal(refineVegetationState('pino', null), 'pino');
}

// --- Respaldo solo por color ---
{
  assert.equal(classifyImageryCell([30, 60, 90]), 'agua');
  assert.equal(classifyImageryCell([35, 70, 35]), 'pino');
  assert.equal(classifyImageryCell([35, 70, 35], { forest: 'latifoliado' }), 'latifoliado');
  assert.equal(classifyImageryCell([90, 120, 60]), 'matorral');
  assert.equal(classifyImageryCell([130, 170, 70]), 'pastizal');
  assert.equal(classifyImageryCell([190, 170, 110]), 'seca');
  assert.equal(classifyImageryCell([40, 38, 36]), 'muerta');
  assert.equal(classifyImageryCell([170, 165, 160]), 'empty');
  assert.equal(classifyImageryCell(null), null);
  for (const rgb of [[30, 60, 90], [35, 70, 35], [90, 120, 60], [130, 170, 70], [190, 170, 110], [40, 38, 36], [170, 165, 160]]) {
    assert.ok(classifyImageryCell(rgb) in VEG, 'siempre devuelve un tipo válido del motor');
  }
}
console.log('OK landcover');
