import assert from 'node:assert/strict';
import { STATE_UNBURNED, STATE_BURNING, WIND_VECTORS } from '../src/scripts/engine.js';
import { buildActionPlan, describePlan, evaluatePlan } from '../src/scripts/actionPlan.js';

function makeGrid(cols, rows, veg = 'seca') {
  return Array.from({ length: cols * rows }, () => ({ veg, cellState: STATE_UNBURNED, burnTicks: 0, elevation: 0.5 }));
}
function ignite(grid, cols, cells) {
  for (const [r, c] of cells) grid[r * cols + c].cellState = STATE_BURNING;
}
const baseEnv = { humidity: 25, temperature: 34, windSpeed: 30, windDirection: 'E' };

// --- Sin fuego / extinguido ---
{
  const g = makeGrid(40, 40);
  const p = buildActionPlan({ grid: g, cols: 40, rows: 40, env: baseEnv, scaleMeters: 10, responseMin: 30, forecast: [] });
  assert.equal(p.ok, false); assert.equal(p.reason, 'nofire');
  g[5].cellState = 2; // ceniza
  const p2 = buildActionPlan({ grid: g, cols: 40, rows: 40, env: baseEnv, scaleMeters: 10, responseMin: 30, forecast: [] });
  assert.equal(p2.reason, 'extinct');
  assert.ok(describePlan(p, 10)[0].title && describePlan(p2, 10)[0].title);
}

// --- Geometría: talón detrás, cortafuego delante, para las 8 direcciones ---
const cols = 80, rows = 80;
for (const dir of Object.keys(WIND_VECTORS)) {
  const env = { ...baseEnv, windDirection: dir };
  const g = makeGrid(cols, rows);
  ignite(g, cols, [[40, 40], [40, 41], [41, 40], [41, 41]]);
  const plan = buildActionPlan({ grid: g, cols, rows, env, scaleMeters: 10, responseMin: 20, forecast: [] });
  assert.ok(plan.ok, dir);
  assert.ok(plan.breakCells.length > 0, `${dir}: sin cortafuego`);

  const [wr, wc] = WIND_VECTORS[dir];
  const L = Math.hypot(wr, wc);
  const ur = wr / L, uc = wc / L, pr = -uc, pc = ur;
  const along = (r, c) => r * ur + c * uc;
  const across = (r, c) => r * pr + c * pc;

  // talón detrás de la cabeza (a favor del viento)
  assert.ok(along(plan.anchor.r, plan.anchor.c) <= along(plan.head.r, plan.head.c), `${dir}: talón`);
  // todo el cortafuego está por delante de la cabeza
  const headA = along(plan.head.r, plan.head.c);
  for (const i of plan.breakCells) {
    assert.ok(along(Math.floor(i / cols), i % cols) > headA - 0.8, `${dir}: cortafuego detrás de la cabeza`);
  }

  // HERMETICIDAD: dentro de la franja que cubre la línea, el fuego no puede cruzarla ni en diagonal
  const breakSet = new Set(plan.breakCells);
  const lineA = headA + plan.metrics.lineDistanceMeters / 10;
  const centerT = across(plan.head.r, plan.head.c);
  const half = plan.metrics.lineLengthMeters / 10 / 2 - 1.5;
  const inBand = (r, c) => Math.abs(across(r, c) - centerT) <= half;
  const seen = new Set([plan.head.r * cols + plan.head.c]);
  const stack = [[plan.head.r, plan.head.c]];
  let leaked = false;
  while (stack.length) {
    const [r, c] = stack.pop();
    if (along(r, c) > lineA + 1.2) { leaked = true; break; }
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue;
      const nr = r + dr, nc = c + dc;
      if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
      const ni = nr * cols + nc;
      if (seen.has(ni) || breakSet.has(ni) || !inBand(nr, nc)) continue;
      seen.add(ni); stack.push([nr, nc]);
    }
  }
  assert.equal(leaked, false, `${dir}: el fuego se filtra por el cortafuego`);
}
console.log('OK geometría: talón/cortafuego correctos y herméticos en las 8 direcciones');

// --- Viabilidad: tiempo de respuesta enorme => advertencia, sin romper ---
{
  const g = makeGrid(60, 60);
  ignite(g, 60, [[30, 50]]);
  const plan = buildActionPlan({ grid: g, cols: 60, rows: 60, env: { ...baseEnv, windSpeed: 60 }, scaleMeters: 10, responseMin: 180, forecast: [] });
  assert.equal(plan.metrics.feasible, false);
  assert.ok(describePlan(plan, 10).some((r) => r.tone === 'critical'));
  // cabeza ya en el borde
  const g2 = makeGrid(60, 60); ignite(g2, 60, [[30, 59]]);
  const plan2 = buildActionPlan({ grid: g2, cols: 60, rows: 60, env: baseEnv, scaleMeters: 10, responseMin: 10, forecast: [] });
  assert.equal(plan2.breakCells.length, 0);
  assert.ok(describePlan(plan2, 10).some((r) => /espacio|borde/i.test(r.title + r.text)));
}

// --- Ventana horaria con pronóstico ---
{
  const forecast = Array.from({ length: 24 }, (_, h) => ({
    time: `2026-11-23T${String(h).padStart(2, '0')}:00`,
    temperature: h >= 10 && h <= 18 ? 36 : 21,
    humidity: h >= 10 && h <= 18 ? 22 : 80,
    windSpeed: h >= 10 && h <= 18 ? 30 : 6,
  }));
  const g = makeGrid(60, 60); ignite(g, 60, [[30, 20]]);
  const plan = buildActionPlan({ grid: g, cols: 60, rows: 60, env: baseEnv, scaleMeters: 10, responseMin: 30, forecast });
  const rows_ = describePlan(plan, 10);
  const win = rows_.find((r) => r.title.startsWith('Mejor ventana'));
  assert.ok(win, 'debe haber ventana horaria');
  console.log('  ' + win.title);
  const start = Number(win.title.match(/(\d\d):00/)[1]);
  assert.ok(start < 10 || start >= 19, `ventana en horas frescas: ${start}`);
}

// --- Monte Carlo: el cortafuego debe ganar tiempo ---
{
  const cols2 = 70, rows2 = 70;
  const g = makeGrid(cols2, rows2);
  ignite(g, cols2, [[35, 12], [35, 13]]);
  const env = { ...baseEnv, windSpeed: 40 };
  const plan = buildActionPlan({ grid: g, cols: cols2, rows: rows2, env, scaleMeters: 10, responseMin: 15, forecast: [] });
  const t0 = Date.now();
  let lastProgress = 0;
  const res = await evaluatePlan({
    grid: g, cols: cols2, rows: rows2, env, scaleMeters: 10, plan, runs: 30,
    onProgress: (p) => { lastProgress = p; },
  });
  const f = (x) => (x === null ? 'nunca' : `${Math.round(x)} min`);
  console.log(`  MC (${res.runs} corridas, ${Date.now() - t0} ms): llegada a zona protegida sin plan ${f(res.base.meanMinutes)} (${res.base.reachedPct.toFixed(0)} %) -> con cortafuego ${f(res.plan.meanMinutes)} (${res.plan.reachedPct.toFixed(0)} %), ganado ${f(res.gainMinutes)}`);
  assert.equal(lastProgress, 1);
  assert.ok(res.base.reachedPct > 90, 'sin plan, el fuego debe llegar casi siempre');
  assert.ok(res.gainMinutes !== null && res.gainMinutes > 0, `el cortafuego debe retrasar la llegada: ${res.gainMinutes}`);
  // evaluatePlan no debe mutar la cuadrícula original
  assert.equal(g.filter((c) => c.cellState !== STATE_UNBURNED).length, 2);
  assert.ok(g.every((c) => c.veg === 'seca'));
}

// --- Monte Carlo en combustible húmedo: el fuego muere solo ---
{
  const g = makeGrid(50, 50, 'humeda');
  ignite(g, 50, [[25, 10]]);
  const env = { humidity: 90, temperature: 15, windSpeed: 5, windDirection: 'E' };
  const plan = buildActionPlan({ grid: g, cols: 50, rows: 50, env, scaleMeters: 10, responseMin: 30, forecast: [] });
  const res = await evaluatePlan({ grid: g, cols: 50, rows: 50, env, scaleMeters: 10, plan, runs: 20 });
  assert.ok(res.base.reachedPct < 10, `húmedo: no debería llegar (${res.base.reachedPct} %)`);
  assert.equal(res.gainMinutes, null);
}
// --- Viento variable: el plan advierte de ráfagas y Monte Carlo corre con viento distinto en cada corrida ---
{
  const g = makeGrid(70, 70);
  ignite(g, 70, [[35, 12], [35, 13]]);
  const steady = { ...baseEnv, windSpeed: 25 };
  const gusty = { ...baseEnv, windSpeed: 25, windVariability: 0.8 };
  const p0 = buildActionPlan({ grid: g, cols: 70, rows: 70, env: steady, scaleMeters: 10, responseMin: 30, forecast: [] });
  const p1 = buildActionPlan({ grid: g, cols: 70, rows: 70, env: gusty, scaleMeters: 10, responseMin: 30, forecast: [] });
  assert.equal(p0.metrics.gustSpeed, 25, 'sin variabilidad no hay ráfagas');
  assert.equal(p0.metrics.flameGustM, p0.metrics.flameM);
  assert.ok(p1.metrics.gustSpeed > 25 + 4, `ráfaga ${p1.metrics.gustSpeed}`);
  assert.ok(p1.metrics.flameGustM > p1.metrics.flameM, 'la llama en ráfaga debe ser mayor');
  assert.equal(p1.metrics.flameM, p0.metrics.flameM, 'la llama media no depende de la variabilidad');
  const txt0 = describePlan(p0, 10)[0].text;
  const txt1 = describePlan(p1, 10)[0].text;
  assert.ok(!/ráfagas/.test(txt0));
  assert.match(txt1, /ráfagas de hasta ~\d+ km\/h la llama podría alcanzar [\d.]+ m/);
  console.log('  ' + txt1.slice(txt1.indexOf('Con ráfagas')));

  // Monte Carlo con viento variable: debe completar y mantener el sentido (el cortafuego no empeora)
  const res = await evaluatePlan({ grid: g, cols: 70, rows: 70, env: gusty, scaleMeters: 10, plan: p1, runs: 30 });
  const f = (x) => (x === null ? 'nunca' : `${Math.round(x)} min`);
  console.log(`  MC con ráfagas: sin plan ${f(res.base.meanMinutes)} (${res.base.reachedPct.toFixed(0)} %) -> con cortafuego ${f(res.plan.meanMinutes)} (${res.plan.reachedPct.toFixed(0)} %), ganado ${f(res.gainMinutes)}`);
  assert.ok(res.base.reachedPct > 80);
  assert.ok(res.gainMinutes === null || res.gainMinutes > -1, `el cortafuego no debería empeorar: ${res.gainMinutes}`);
}
console.log('OK actionPlan');
