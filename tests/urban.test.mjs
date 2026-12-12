import assert from 'node:assert/strict';
import {
  STATE_UNBURNED, STATE_BURNING, STATE_BURNT, VEG, isFlammable, stepGrid, SPOT_BASE_RATE,
} from '../src/scripts/engine.js';
import { generateUrbanGrid, STREET_PERIOD } from '../src/scripts/urban.js';
import { FUEL, vegetationMix, spreadRateKmH } from '../src/scripts/fireBehavior.js';

function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const mkGrid = (cols, rows, fn) => Array.from({ length: cols * rows }, (_, i) => ({
  veg: fn(Math.floor(i / cols), i % cols), cellState: STATE_UNBURNED, burnTicks: 0, elevation: 0.5,
}));
const hot = { humidity: 20, temperature: 34, windSpeed: 40, windDirection: 'E' };
const realRandom = Math.random;

// --- Catálogo: todo tipo con combustible tiene parámetros de FUEL; los no inflamables, no ---
for (const [name, def] of Object.entries(VEG)) {
  assert.equal(isFlammable(name), def.flammability > 0);
  assert.equal(Boolean(FUEL[name]), def.flammability > 0, `FUEL y VEG no coinciden para ${name}`);
  assert.match(def.color, /^#[0-9a-f]{6}$/i);
}
const colors = Object.values(VEG).map((v) => v.color.toLowerCase());
assert.equal(new Set(colors).size, colors.length, 'cada tipo debe tener un color distinto');

// --- Duración de combustión por tipo ---
{
  const expected = { pastizal: 2, viva: 3, matorral: 3, latifoliado: 4, pino: 5, casa: 6, edificio: 8 };
  for (const [veg, burn] of Object.entries(expected)) {
    const g = mkGrid(5, 5, () => 'calle'); g[12].veg = veg; g[12].cellState = STATE_BURNING;
    let steps = 0;
    while (g[12].cellState === STATE_BURNING && steps < 50) { stepGrid(g, 5, 5, hot); steps++; }
    assert.equal(steps, burn, `${veg} debía arder ${burn} ciclos y ardió ${steps}`);
    assert.equal(g[12].cellState, STATE_BURNT);
  }
}

// --- Calle y agua: no se encienden nunca, ni siquiera con fuego intenso a su lado ---
{
  Math.random = () => 0; // el peor caso: R = 0 enciende cualquier celda con p > 0
  const g = mkGrid(7, 7, () => 'calle'); g[24].veg = 'pastizal'; g[24].cellState = STATE_BURNING;
  g[25].veg = 'agua';
  for (let s = 0; s < 20; s++) stepGrid(g, 7, 7, hot, { radiation: true, spotting: { scaleMeters: 10 } });
  assert.ok(g.every((c, i) => i === 24 || c.cellState === STATE_UNBURNED), 'calle/agua no pueden arder');
  Math.random = realRandom;
}

// --- Una calle de 1 celda frena el fuego normal pero NO la radiación entre fachadas ---
{
  const cols = 21, rows = 12;
  const street = (r, c) => (c === 10 ? 'calle' : 'casa');
  const run = (opts, wideStreet = false) => {
    const g = mkGrid(cols, rows, (r, c) => (wideStreet && c === 11 ? 'calle' : street(r, c)));
    for (let r = 0; r < rows; r++) g[r * cols].cellState = STATE_BURNING;
    for (let s = 0; s < 80; s++) if (!stepGrid(g, cols, rows, hot, opts).stillBurning) break;
    return g.some((c, i) => i % cols > 11 && c.cellState !== STATE_UNBURNED);
  };
  Math.random = seeded(5);
  const noOpts = Array.from({ length: 20 }, () => run(undefined)).filter(Boolean).length;
  const radiation = Array.from({ length: 20 }, () => run({ radiation: true })).filter(Boolean).length;
  const wide = Array.from({ length: 20 }, () => run({ radiation: true }, true)).filter(Boolean).length;
  Math.random = realRandom;
  console.log(`  calle de 1 celda: cruzó el fuego en ${noOpts}/20 corridas sin modo urbano, ${radiation}/20 con radiación; calle de 2 celdas con radiación: ${wide}/20`);
  assert.equal(noOpts, 0, 'sin modo urbano la calle es una barrera total');
  assert.ok(radiation >= 14, `con radiación debe cruzar la mayoría de las veces (${radiation}/20)`);
  assert.equal(wide, 0, 'la radiación no cruza 2 celdas de calle');
}

// --- Pavesas: a favor del viento, a distancia ~ 2 + 3 m·(km/h) / escala, y solo con viento suficiente ---
{
  const size = 81; const c0 = 40; const center = c0 * size + c0;
  // Una sola cuadrícula reutilizada: el anillo de radio 1 es calle, así que SOLO las pavesas pueden encender algo.
  const g = mkGrid(size, size, (r, c) => (Math.abs(r - c0) <= 1 && Math.abs(c - c0) <= 1 ? 'calle' : 'pastizal'));
  g[center].veg = 'casa';
  const trial = (env, opts) => {
    g[center].cellState = STATE_BURNING; g[center].burnTicks = 0;
    stepGrid(g, size, size, env, opts);
    const hits = [];
    for (let i = 0; i < g.length; i++) {
      if (i !== center && g[i].cellState === STATE_BURNING) { hits.push([Math.floor(i / size) - c0, (i % size) - c0]); g[i].cellState = STATE_UNBURNED; g[i].burnTicks = 0; }
    }
    return hits;
  };
  const N = 15000;
  Math.random = seeded(11);
  const east = [];
  for (let t = 0; t < N; t++) east.push(...trial(hot, { spotting: { scaleMeters: 10 } }));
  let calm = 0, noSpot = 0;
  for (let t = 0; t < 3000; t++) calm += trial({ ...hot, windSpeed: 5 }, { spotting: { scaleMeters: 10 } }).length;
  for (let t = 0; t < 3000; t++) noSpot += trial(hot, undefined).length;
  Math.random = realRandom;

  assert.equal(calm, 0, 'con 5 km/h no hay pavesas');
  assert.equal(noSpot, 0, 'sin la opción spotting no hay pavesas');
  // frecuencia: pEmber = 0.015·(40/20)·2 = 6 % por ciclo (menos las que caen fuera de la cuadrícula)
  const rate = east.length / N;
  assert.ok(rate > 0.035 && rate < 0.07, `frecuencia de pavesas ${rate}`);
  // dirección: viento hacia el este => casi todas con columna > 0 y poca dispersión lateral
  const eastward = east.filter(([, dc]) => dc > 0).length / east.length;
  assert.ok(eastward > 0.97, `fracción hacia el este ${eastward}`);
  const dist = east.map(([dr, dc]) => Math.hypot(dr, dc));
  const meanDist = dist.reduce((s, x) => s + x, 0) / dist.length;
  assert.ok(meanDist > 10 && meanDist < 17, `distancia media ${meanDist} celdas (esperado ~14, recortada por el borde)`);
  const lateral = east.map(([dr]) => Math.abs(dr)).reduce((s, x) => s + x, 0) / east.length;
  assert.ok(lateral < 5, `dispersión lateral ${lateral}`);
  console.log(`  pavesas a 40 km/h: ${(rate * 100).toFixed(1)} % por ciclo, ${(eastward * 100).toFixed(0)} % hacia el este, distancia media ${meanDist.toFixed(1)} celdas = ${(meanDist * 10).toFixed(0)} m`);
}

// --- Generador de ciudades ---
{
  const cols = 60, rows = 48;
  const g = generateUrbanGrid(cols, rows, seeded(3));
  assert.equal(g.length, cols * rows);
  assert.ok(g.every((v) => v in VEG && v !== 'empty'));
  const count = (t) => g.filter((v) => v === t).length;
  for (const t of ['casa', 'edificio', 'calle', 'viva']) assert.ok(count(t) > 0, `falta ${t}`);
  const margin = Math.max(2, Math.round(Math.min(cols, rows) * 0.1));
  // anillo exterior: solo vegetación, nada urbano
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if (r < margin || c < margin || r >= rows - margin || c >= cols - margin) {
      assert.ok(!VEG[g[r * cols + c]].urban && g[r * cols + c] !== 'calle', `urbano en el anillo (${r},${c})`);
    }
  }
  // retícula: las calles son filas/columnas completas dentro de la ciudad
  for (let c = margin; c < cols - margin; c++) assert.equal(g[margin * cols + c], 'calle');
  for (let r = margin; r < rows - margin; r++) assert.equal(g[r * cols + margin + STREET_PERIOD], 'calle');
  const urbanShare = g.filter((v) => VEG[v].urban).length / g.length;
  assert.ok(urbanShare > 0.25 && urbanShare < 0.65, `proporción urbana ${urbanShare}`);
  // determinista con la misma semilla; distinta con otra
  assert.deepEqual(generateUrbanGrid(cols, rows, seeded(3)), g);
  assert.notDeepEqual(generateUrbanGrid(cols, rows, seeded(4)), g);
  // cuadrículas pequeñas no fallan
  assert.equal(generateUrbanGrid(6, 6, seeded(1)).length, 36);
}

// --- Mezcla y propagación con los tipos nuevos ---
{
  const env = { temperature: 28, humidity: 45, windSpeed: 15 };
  const only = (veg) => { const g = mkGrid(4, 4, () => veg); return vegetationMix(g); };
  for (const veg of Object.keys(FUEL)) {
    const m = only(veg);
    assert.equal(m[veg], 1);
    assert.ok(Math.abs(Object.values(m).reduce((s, x) => s + x, 0) - 1) < 1e-9);
  }
  // sin combustible (todo calle) no hay NaN
  const none = vegetationMix(mkGrid(4, 4, () => 'calle'));
  assert.ok(Object.values(none).every(Number.isFinite));
  assert.ok(Number.isFinite(spreadRateKmH(env, none)));
  // pasto >> matorral > pino > latifoliado en velocidad con el mismo clima
  const ros = (v) => spreadRateKmH(env, only(v));
  assert.ok(ros('pastizal') > ros('matorral') && ros('matorral') > ros('pino') && ros('pino') > ros('latifoliado'),
    `orden de velocidades: ${['pastizal', 'matorral', 'pino', 'latifoliado'].map((v) => `${v} ${ros(v).toFixed(2)}`).join(' > ')}`);
  console.log('  velocidad de propagación (km/h) con clima por defecto: ' + Object.keys(FUEL).map((v) => `${v} ${ros(v).toFixed(2)}`).join(', '));
}

console.log('OK urban');
