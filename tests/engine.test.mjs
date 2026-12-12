// Regresión: el nuevo stepGrid debe comportarse EXACTAMENTE igual que el tick() original.
import assert from 'node:assert/strict';
import {
  STATE_UNBURNED, STATE_BURNING, STATE_BURNT, BURN_DURATION, VEG, WIND_VECTORS, NEIGHBOR_OFFSETS, stepGrid,
} from '../src/scripts/engine.js';

// ---- PRNG con semilla (mulberry32) para comparar corridas idénticas ----
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- Copia literal de la lógica ORIGINAL (simulation.js v1.x del repo) ----
function originalTick(state) {
  const humidityFactor = () => 1 - (state.humidity / 100) * 0.85;
  const temperatureFactor = () => {
    const t = Math.min(50, Math.max(-10, state.temperature));
    return 0.4 + ((t + 10) / 60) * 1.2;
  };
  const windFactor = (rowFrom, colFrom, rowTo, colTo) => {
    const [wr, wc] = WIND_VECTORS[state.windDirection];
    const wlen = Math.hypot(wr, wc) || 1;
    const wux = wc / wlen, wuy = wr / wlen;
    const dr = rowTo - rowFrom, dc = colTo - colFrom;
    const dlen = Math.hypot(dr, dc) || 1;
    const dux = dc / dlen, duy = dr / dlen;
    const alignment = wux * dux + wuy * duy;
    const intensity = state.windSpeed / 40;
    return Math.min(4, Math.max(0.12, Math.exp(alignment * intensity)));
  };
  const slopeFactor = (a, b) => {
    const diff = b - a;
    return Math.min(3, Math.max(0.4, diff >= 0 ? 1 + diff * 6 : 1 + diff * 2.5));
  };
  const ignitionProbability = (veg, ef, et, rf, cf, rt, ct) => {
    const base = VEG[veg].flammability;
    if (base <= 0) return 0;
    const p = base * (humidityFactor() * temperatureFactor()) * windFactor(rf, cf, rt, ct) * slopeFactor(ef, et);
    return Math.min(0.95, Math.max(0, p));
  };
  const idx = (r, c) => r * state.gridCols + c;
  const inBounds = (r, c) => r >= 0 && r < state.gridRows && c >= 0 && c < state.gridCols;

  const toIgnite = [], toBurnOut = [];
  for (let row = 0; row < state.gridRows; row++) {
    for (let col = 0; col < state.gridCols; col++) {
      const cell = state.grid[idx(row, col)];
      if (cell.cellState !== STATE_BURNING) continue;
      for (const [dr, dc] of NEIGHBOR_OFFSETS) {
        const nr = row + dr, nc = col + dc;
        if (!inBounds(nr, nc)) continue;
        const ni = idx(nr, nc);
        const neighbor = state.grid[ni];
        if (neighbor.cellState !== STATE_UNBURNED || neighbor.veg === 'empty') continue;
        const p = ignitionProbability(neighbor.veg, cell.elevation, neighbor.elevation, row, col, nr, nc);
        const R = Math.random();
        if (R < p) toIgnite.push(ni);
      }
      cell.burnTicks += 1;
      if (cell.burnTicks >= BURN_DURATION) toBurnOut.push(idx(row, col));
    }
  }
  for (const i of toIgnite) {
    const cell = state.grid[i];
    if (cell.cellState === STATE_UNBURNED) { cell.cellState = STATE_BURNING; cell.burnTicks = 0; }
  }
  for (const i of toBurnOut) state.grid[i].cellState = STATE_BURNT;
  return { stillBurning: state.grid.some((c) => c.cellState === STATE_BURNING) };
}

function makeGrid(cols, rows, rnd) {
  const vegs = ['viva', 'seca', 'muerta', 'humeda'];
  const grid = [];
  for (let i = 0; i < cols * rows; i++) {
    grid.push({ veg: vegs[Math.floor(rnd() * 4)], cellState: STATE_UNBURNED, burnTicks: 0, elevation: rnd() });
  }
  grid[Math.floor(rows / 2) * cols + Math.floor(cols / 2)].cellState = STATE_BURNING;
  return grid;
}

const realRandom = Math.random;
let scenarios = 0;
for (const windDirection of Object.keys(WIND_VECTORS)) {
  for (const [humidity, temperature, windSpeed] of [[45, 28, 15], [15, 40, 60], [90, 5, 0]]) {
    const cols = 40, rows = 33;
    const env = { humidity, temperature, windSpeed, windDirection };
    const gridA = makeGrid(cols, rows, seeded(7));
    const gridB = makeGrid(cols, rows, seeded(7));
    const stateOld = { ...env, gridCols: cols, gridRows: rows, grid: gridA };

    Math.random = seeded(12345);
    const trailOld = [];
    for (let s = 0; s < 60; s++) trailOld.push(originalTick(stateOld).stillBurning);
    Math.random = seeded(12345);
    const trailNew = [];
    for (let s = 0; s < 60; s++) trailNew.push(stepGrid(gridB, cols, rows, env).stillBurning);

    assert.deepEqual(trailNew, trailOld, `stillBurning difiere (${windDirection}, ${humidity}/${temperature}/${windSpeed})`);
    assert.deepEqual(gridB, gridA, `la cuadrícula difiere (${windDirection}, ${humidity}/${temperature}/${windSpeed})`);
    scenarios++;
  }
}
Math.random = realRandom;
console.log(`OK engine: ${scenarios} escenarios (8 direcciones × 3 climas × 60 ciclos) idénticos al tick() original`);
