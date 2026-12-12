import assert from 'node:assert/strict';
import { copyZoneFromMap, summaryText, ZoneCopyError } from '../src/scripts/zoneCopy.js';
import { loadRgba, fetchJson } from '../src/scripts/browserLoaders.js';
import { WORLDCOVER_CLASSES, SUBSAMPLE } from '../src/scripts/landcover.js';
import { bboxAround } from '../src/scripts/geo.js';
import { VEG } from '../src/scripts/engine.js';

// ====== Escenario: bosque pegado a una ciudad (24×24 celdas de 10 m = 240 m) ======
const COLS = 24, ROWS = 24, SCALE = 10, LAT = 14.07, LON = -87.19;
const K = SUBSAMPLE, W = COLS * K, H = ROWS * K;
const bb = bboxAround(LAT, LON, COLS * SCALE);

// Cobertura "verdadera" por celda (lo que dibujaría WorldCover)
const truth = (r, c) => {
  if (r >= 20 && c < 4) return 80;          // lago
  if (c < 10) return 10;                    // bosque
  if (c < 14) return 30;                    // franja de pastizal
  return r < 16 ? 50 : 20;                  // ciudad al este, matorral al sur-este
};
// Cómo "se ve" desde el satélite
const look = (r, c) => {
  if (r >= 2 && r < 8 && c >= 2 && c < 8) return [190, 170, 110];   // parche seco dentro del bosque
  if (r >= 12 && r < 15 && c >= 4 && c < 7) return [50, 45, 40];    // parche quemado
  const t = truth(r, c);
  if (t === 10) return [40, 80, 40];
  if (t === 30) return [130, 170, 70];
  if (t === 50) return [150, 150, 150];
  if (t === 20) return [100, 125, 70];
  return [30, 60, 100];
};
const makeImage = (colorOf) => {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const [r, g, b] = colorOf(Math.floor(y / K), Math.floor(x / K));
    data.set([r, g, b, 255], (y * W + x) * 4);
  }
  return { data, width: W, height: H };
};
const wcImage = () => makeImage((r, c) => WORLDCOVER_CLASSES[truth(r, c)].rgb);
const esriImage = () => makeImage(look);

// OSM: una calle en la fila 8 (de la columna 14 a la 23; el extremo en el centro de la celda 14, no en un borde), un edificio alto y una vivienda
const ll = (r, c) => ({ lat: bb.north - (r / ROWS) * (bb.north - bb.south), lon: bb.west + (c / COLS) * (bb.east - bb.west) });
const rect = (r1, c1, r2, c2) => [ll(r1, c1), ll(r1, c2), ll(r2, c2), ll(r2, c1), ll(r1, c1)];
const OSM_JSON = { elements: [
  { type: 'way', tags: { highway: 'residential' }, geometry: [ll(8.5, 14.5), ll(8.5, 24)] },
  { type: 'way', tags: { building: 'apartments', 'building:levels': '6' }, geometry: rect(3, 16, 5, 18) },
  { type: 'way', tags: { building: 'house' }, geometry: rect(11, 20, 12, 21) },
] };

const makeDeps = ({ wc = wcImage, esri = esriImage, osm = OSM_JSON } = {}) => {
  const log = [];
  return {
    log,
    loadRgba: async (url) => {
      log.push(url.includes('terrascope') ? 'wc' : url.includes('arcgisonline') ? 'esri' : 'otro');
      const f = url.includes('terrascope') ? wc : esri;
      if (f instanceof Error) throw f;
      return f();
    },
    fetchJson: async () => { log.push('osm'); if (osm instanceof Error) throw osm; return osm; },
  };
};
const run = (opts = {}, deps = makeDeps(), scale = SCALE) =>
  copyZoneFromMap({ lat: LAT, lon: LON, cols: COLS, rows: ROWS, scaleMeters: scale, options: opts, deps });
const at = (res, r, c) => res.veg[r * COLS + c];

// --- Caso completo: bosque + ciudad ---
{
  const deps = makeDeps();
  const res = await run({}, deps);
  assert.deepEqual(res.used, { landcover: true, imagery: true, osm: true });
  assert.deepEqual(res.problems, []);
  assert.equal(res.covered, 1);
  assert.equal(at(res, 15, 2), 'pino', 'bosque = pino por defecto');
  assert.equal(at(res, 4, 4), 'seca', 'parche seco dentro del bosque (por color)');
  assert.equal(at(res, 13, 5), 'muerta', 'parche quemado');
  assert.equal(at(res, 10, 11), 'pastizal');
  assert.equal(at(res, 22, 20), 'matorral');
  assert.equal(at(res, 22, 1), 'agua', 'lago');
  assert.equal(at(res, 12, 16), 'casa', 'zona construida sin edificio mapeado = viviendas');
  assert.equal(at(res, 8, 18), 'calle', 'calle de OpenStreetMap');
  assert.equal(at(res, 8, 13), 'pastizal', 'la calle solo existe donde OSM la mapeó (col ≥ 14)');
  assert.equal(at(res, 3, 16), 'edificio', 'edificio de 6 pisos');
  assert.equal(at(res, 11, 20), 'casa');
  for (const v of res.veg) assert.ok(v in VEG, `tipo válido: ${v}`);
  assert.deepEqual([...new Set(deps.log)].sort(), ['esri', 'osm', 'wc']);
  console.log('  composición copiada: ' + summaryText(res));
  assert.match(summaryText(res), /% bosque de pino/);
  assert.match(summaryText(res), /% calles|% viviendas/);
}

// --- Opciones ---
{
  const r1 = await run({ forest: 'latifoliado' });
  assert.equal(at(r1, 15, 2), 'latifoliado');
  const r2 = await run({ forest: 'mixto' });
  assert.ok(new Set(r2.veg.filter((v) => v === 'pino' || v === 'latifoliado')).size === 2, 'el bosque mixto mezcla ambos tipos');

  const deps = makeDeps();
  const r3 = await run({ detectDry: false }, deps);
  assert.equal(at(r3, 4, 4), 'pino', 'sin detección de sequedad el parche sigue siendo bosque');
  assert.ok(!deps.log.includes('esri'), 'sin detectDry no se descarga la imagen');
  assert.ok(!r3.used.imagery);

  const deps4 = makeDeps();
  const r4 = await run({ useOsm: false }, deps4);
  assert.ok(!deps4.log.includes('osm') && !r4.used.osm && at(r4, 8, 18) === 'casa');

  // OSM no aplica con celdas grandes: se avisa y no se consulta
  const deps5 = makeDeps();
  const r5 = await copyZoneFromMap({ lat: LAT, lon: LON, cols: COLS, rows: ROWS, scaleMeters: 100, options: {}, deps: deps5 });
  assert.ok(!deps5.log.includes('osm'));
  assert.ok(r5.problems.some((p) => /OpenStreetMap no se usa/.test(p)));
}

// --- Degradación: cada fuente puede fallar ---
{
  // Sin WorldCover: se clasifica por color de la imagen (y se avisa)
  const r = await run({}, makeDeps({ wc: new ZoneCopyError('network', 'sin conexión (CORS)') }));
  assert.equal(r.used.landcover, false); assert.equal(r.used.imagery, true);
  assert.ok(r.problems.some((p) => /WorldCover/.test(p) && /CORS/.test(p)));
  assert.ok(r.problems.some((p) => /solo por el color/.test(p)));
  assert.equal(at(r, 15, 2), 'pino'); assert.equal(at(r, 4, 4), 'seca'); assert.equal(at(r, 10, 11), 'pastizal');
  assert.equal(at(r, 8, 18), 'calle', 'OSM sigue funcionando');

  // WorldCover devuelve colores irreconocibles => se descarta
  const strange = () => makeImage((r, c) => [(r * 37) % 256, (c * 53) % 256, (r * c * 11) % 256]);
  const r2 = await run({}, makeDeps({ wc: strange }));
  assert.equal(r2.used.landcover, false); assert.ok(r2.problems.some((p) => /no reconozco/.test(p)));

  // Sin imagen: sigue WorldCover, sin sequedad
  const r3 = await run({}, makeDeps({ esri: new ZoneCopyError('http', 'el servicio respondió con el error 500.') }));
  assert.ok(r3.used.landcover && !r3.used.imagery && r3.problems.some((p) => /imagen satelital/.test(p)));
  assert.equal(at(r3, 4, 4), 'pino');

  // Sin OSM: la ciudad queda como viviendas
  const r4 = await run({}, makeDeps({ osm: new Error('timeout') }));
  assert.ok(!r4.used.osm && r4.problems.some((p) => /OpenStreetMap/.test(p) && /sin calles/.test(p)));
  assert.equal(at(r4, 8, 18), 'casa'); assert.equal(at(r4, 3, 16), 'casa');

  // OSM sin datos en la zona: se informa
  const r5 = await run({}, makeDeps({ osm: { elements: [] } }));
  assert.ok(r5.used.osm && r5.problems.some((p) => /no tiene edificios/.test(p)));

  // Imagen del tamaño equivocado = error del servicio, no datos corruptos
  const wrongSize = () => ({ data: new Uint8ClampedArray(4 * 4 * 4), width: 4, height: 4 });
  const r6 = await run({}, makeDeps({ wc: wrongSize }));
  assert.ok(r6.problems.some((p) => /4×4/.test(p)) && !r6.used.landcover);

  // Solo OSM funciona: solo se pintan sus celdas; el resto queda null (no se modifica)
  const only = await run({}, makeDeps({ wc: new Error('x'), esri: new Error('y') }));
  assert.ok(!only.used.landcover && !only.used.imagery && only.used.osm);
  assert.ok(only.covered > 0 && only.covered < 0.2);
  assert.ok(only.veg.some((v) => v === null));
  assert.ok(only.problems.some((p) => /solo se copiaron las construcciones/.test(p)));

  // Nada funciona: error claro
  await assert.rejects(run({}, makeDeps({ wc: new Error('a'), esri: new Error('b'), osm: new Error('c') })),
    (e) => e instanceof ZoneCopyError && e.code === 'nodata' && /No se pudo copiar nada/.test(e.message));

  // WorldCover sin cobertura en ciertas celdas (transparente) => se completan por color y se avisa
  const holey = () => makeImage((r, c) => (c < 3 ? [0, 0, 0] : WORLDCOVER_CLASSES[truth(r, c)].rgb));
  const holeyData = holey();
  for (let y = 0; y < H; y++) for (let x = 0; x < K * 3; x++) holeyData.data[(y * W + x) * 4 + 3] = 0;
  const r7 = await run({}, makeDeps({ wc: () => holeyData }));
  assert.ok(r7.used.landcover && r7.problems.some((p) => /sin dato en WorldCover/.test(p)));
  assert.equal(r7.covered, 1);
}

// ====== Cargadores del navegador con globales simulados ======
{
  const saved = { fetch: globalThis.fetch, cib: globalThis.createImageBitmap, doc: globalThis.document };
  const mkBlob = (type, text = '') => ({ type, text: async () => text });
  const setup = ({ res, bitmapErr = false, imageDataErr = false }) => {
    globalThis.fetch = async () => { if (res instanceof Error) throw res; return res; };
    globalThis.createImageBitmap = async () => { if (bitmapErr) throw new Error('decode'); return { width: 2, height: 1, close() {} }; };
    globalThis.document = { createElement: () => ({
      getContext: () => ({ drawImage() {}, getImageData: (x, y, w, h) => { if (imageDataErr) throw new DOMException('tainted', 'SecurityError'); return { data: new Uint8ClampedArray(w * h * 4).fill(7), width: w, height: h }; } }),
    }) };
  };
  const code = async (p) => { try { await p; return 'ok'; } catch (e) { return e.code || e.message; } };

  setup({ res: { ok: true, status: 200, blob: async () => mkBlob('image/png') } });
  const img = await loadRgba('https://x/img');
  assert.equal(img.width, 2); assert.equal(img.height, 1); assert.equal(img.data.length, 8); assert.equal(img.data[0], 7);

  setup({ res: new TypeError('Failed to fetch') });
  await assert.rejects(loadRgba('https://x'), (e) => e.code === 'network' && /CORS/.test(e.message));
  setup({ res: Object.assign(new Error('abort'), { name: 'AbortError' }) });
  await assert.rejects(loadRgba('https://x', { timeoutMs: 5000 }), (e) => e.code === 'network' && /5 s/.test(e.message));
  setup({ res: { ok: false, status: 503, blob: async () => mkBlob('text/html') } });
  assert.equal(await code(loadRgba('https://x')), 'http');
  setup({ res: { ok: true, status: 200, blob: async () => mkBlob('text/xml', '<ServiceException>Layer not found</ServiceException>') } });
  await assert.rejects(loadRgba('https://x'), (e) => e.code === 'service' && /Layer not found/.test(e.message));
  setup({ res: { ok: true, status: 200, blob: async () => mkBlob('image/png') }, bitmapErr: true });
  assert.equal(await code(loadRgba('https://x')), 'service');
  setup({ res: { ok: true, status: 200, blob: async () => mkBlob('image/png') }, imageDataErr: true });
  assert.equal(await code(loadRgba('https://x')), 'network', 'canvas contaminado (sin CORS) = mensaje de CORS');

  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ elements: [1] }) });
  assert.deepEqual(await fetchJson('https://x'), { elements: [1] });
  globalThis.fetch = async () => ({ ok: false, status: 429, json: async () => ({}) });
  await assert.rejects(fetchJson('https://x'), /HTTP 429/);
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad'); } });
  await assert.rejects(fetchJson('https://x'), /no es JSON/);
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(fetchJson('https://x'), /CORS/);

  globalThis.fetch = saved.fetch; globalThis.createImageBitmap = saved.cib; globalThis.document = saved.doc;
}
console.log('OK zoneCopy');
