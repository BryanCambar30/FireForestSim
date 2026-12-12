// ============================================================================
// FireForestSim — núcleo del modelo de propagación (sin DOM)
//
// Autómata Celular + Monte Carlo:
//   Ptotal = Pbase(vegetación) × f(Viento) × f(Humedad, Temperatura) × f(Pendiente)
//   La celda vecina se enciende si R < Ptotal, con R ~ U[0,1).
//
// Este módulo contiene exactamente la misma matemática que antes vivía dentro
// de simulation.js, pero sin depender de la interfaz, de modo que pueda usarse
// también para correr simulaciones "en seco" (plan de acción / Monte Carlo).
// ============================================================================

export const STATE_UNBURNED = 0;
export const STATE_BURNING = 1;
export const STATE_BURNT = 2;

export const BURN_DURATION = 3; // nº de ciclos que una celda permanece ardiendo antes de convertirse en ceniza

// Tipos de vegetación y su inflamabilidad relativa base (0-1) — esto es Pbase.
// 'empty' = suelo desnudo / cortafuego (no inflamable).
//
// Campos opcionales:  burn  = ciclos que arde la celda (por defecto BURN_DURATION)
//                     ember = emisión relativa de pavesas (por defecto 1)
//                     urban = estructura urbana (puede irradiar calor a través de una calle)
// Los valores de los tipos nuevos son SUPUESTOS educativos, ajustables aquí.
export const VEG = {
  empty: { flammability: 0, color: '#d9c6a0' },
  // Estado del combustible (v1)
  seca: { flammability: 0.55, color: '#c99a2e' }, // amarillo/dorado — vegetación seca
  viva: { flammability: 0.22, color: '#2a6b2c' }, // verde — vegetación viva
  muerta: { flammability: 0.6, color: '#6b5b4d' }, // pardo — vegetación muerta
  humeda: { flammability: 0.05, color: '#0c5216' }, // verde oscuro — vegetación húmeda
  // Tipos de vegetación
  pastizal: { flammability: 0.65, color: '#c8cf5a', burn: 2, ember: 0.4 }, // arde rápido y poco tiempo
  matorral: { flammability: 0.45, color: '#8a9a4b', burn: 3 },
  pino: { flammability: 0.4, color: '#1f5a45', burn: 5, ember: 1.5 }, // resinoso: arde más tiempo, lanza pavesas
  latifoliado: { flammability: 0.15, color: '#4c9a52', burn: 4 }, // bosque latifoliado húmedo
  cultivo: { flammability: 0.3, color: '#9bb060', burn: 2 },
  // Zona urbana
  casa: { flammability: 0.35, color: '#b08968', burn: 6, ember: 2, urban: true }, // vivienda de madera/mixta
  edificio: { flammability: 0.12, color: '#7d8590', burn: 8, ember: 1.2, urban: true }, // concreto: difícil de encender, arde mucho
  calle: { flammability: 0, color: '#4b5563' }, // pavimento: no inflamable
  agua: { flammability: 0, color: '#3b82c4' }, // río, lago, canal: no inflamable
};

export function isFlammable(veg) {
  return VEG[veg].flammability > 0;
}

export const COLOR_BURNING_A = '#ff6a2c';
export const COLOR_BURNING_B = '#a43700';
export const COLOR_BURNT = '#3a3532';

// Vectores de dirección del viento (fila, columna). fila+ = hacia el sur, col+ = hacia el este.
// IMPORTANTE: es la dirección HACIA la que sopla el viento (hacia donde empuja el fuego).
export const WIND_VECTORS = {
  N: [-1, 0],
  NE: [-1, 1],
  E: [0, 1],
  SE: [1, 1],
  S: [1, 0],
  SO: [1, -1],
  O: [0, -1],
  NO: [-1, -1],
};

export const NEIGHBOR_OFFSETS = [
  [-1, -1], [-1, 0], [-1, 1],
  [0, -1], [0, 1],
  [1, -1], [1, 0], [1, 1],
];

// --- Modo urbano: radiación entre fachadas y pavesas --------------------------------------
// Parámetros del modelo simplificado (supuestos educativos).
export const RADIATION_ORTHO = 0.3; // factor sobre la prob. normal al cruzar un hueco de 1 celda (recto)
export const RADIATION_DIAG = 0.2; // ídem en diagonal (mayor distancia real)
export const SPOT_MIN_WIND_KMH = 10; // por debajo de esto las pavesas casi no viajan
export const SPOT_BASE_RATE = 0.015; // prob. de que una celda en llamas lance una pavesa por ciclo con 20 km/h
export const SPOT_MEAN_M_PER_KMH = 3; // distancia media de la pavesa = 3 m por km/h de viento (40 km/h ≈ 120 m)
export const SPOT_SPREAD_RAD = (15 * Math.PI) / 180; // dispersión lateral de la pavesa (σ = 15°)
export const SPOT_MAX_CELLS = 60;
export const EMBER_RECEPTIVITY = 2; // una pavesa que cae sobre combustible receptivo enciende más fácil que el calor adyacente

function gaussian() {
  const u = Math.random() || 1e-12; // evita log(0) sin bucles abiertos
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random());
}

// `env` = { humidity, temperature, windSpeed, windDirection[, windAngleDeg] }

// f(Humedad): la humedad relativa reduce la susceptibilidad del combustible.
export function humidityFactor(env) {
  return 1 - (env.humidity / 100) * 0.85;
}

// Complemento de f(Humedad): a mayor temperatura, mayor facilidad de ignición.
export function temperatureFactor(env) {
  const t = Math.min(50, Math.max(-10, env.temperature));
  return 0.4 + ((t + 10) / 60) * 1.2; // -10..50 °C -> 0.4..1.6
}

// Vector unitario [columna, fila] hacia el que sopla el viento. Si `env.windAngleDeg`
// existe (viento variable) se usa ese ángulo continuo (0° = norte, 90° = este, horario);
// si no, el octante discreto `env.windDirection` (comportamiento original).
export function windUnit(env) {
  if (typeof env.windAngleDeg === 'number') {
    const a = (env.windAngleDeg * Math.PI) / 180;
    return [Math.sin(a), -Math.cos(a)];
  }
  const [wr, wc] = WIND_VECTORS[env.windDirection];
  const wlen = Math.hypot(wr, wc) || 1;
  return [wc / wlen, wr / wlen];
}

// f(Viento): crece exponencialmente a favor del viento y decrece en contra.
export function windFactor(env, rowFrom, colFrom, rowTo, colTo) {
  const [wux, wuy] = windUnit(env);

  const dr = rowTo - rowFrom;
  const dc = colTo - colFrom;
  const dlen = Math.hypot(dr, dc) || 1;
  const dux = dc / dlen;
  const duy = dr / dlen;

  const alignment = wux * dux + wuy * duy; // -1 (contra el viento) a 1 (a favor)
  const intensity = env.windSpeed / 40;
  const factor = Math.exp(alignment * intensity);
  return Math.min(4, Math.max(0.12, factor));
}

// f(Pendiente): cuesta arriba acelera; cuesta abajo atenúa.
export function slopeFactor(elevFrom, elevTo) {
  const diff = elevTo - elevFrom;
  const raw = diff >= 0 ? 1 + diff * 6 : 1 + diff * 2.5;
  return Math.min(3, Math.max(0.4, raw));
}

// Ptotal = Pbase × f(Viento) × f(Humedad) × f(Pendiente)
export function ignitionProbability(env, veg, elevFrom, elevTo, rowFrom, colFrom, rowTo, colTo) {
  const base = VEG[veg].flammability;
  if (base <= 0) return 0;
  const pClimate = humidityFactor(env) * temperatureFactor(env);
  const pWind = windFactor(env, rowFrom, colFrom, rowTo, colTo);
  const pSlope = slopeFactor(elevFrom, elevTo);
  return Math.min(0.95, Math.max(0, base * pClimate * pWind * pSlope));
}

// Avanza UN ciclo de la simulación sobre `grid` (modifica el arreglo en sitio).
// Devuelve { stillBurning }. Sin `opts` es idéntico al antiguo tick() de simulation.js.
//
// opts (opcional, modo urbano):
//   radiation: true            → las estructuras en llamas pueden encender estructuras al otro lado de
//                                una calle/río de 1 celda (calor radiante entre fachadas)
//   spotting: { scaleMeters }  → pavesas: brasas que el viento lanza por delante del frente
export function stepGrid(grid, cols, rows, env, opts) {
  const toIgnite = [];
  const toBurnOut = [];

  const pClimate = humidityFactor(env) * temperatureFactor(env);
  const windMult = NEIGHBOR_OFFSETS.map(([dr, dc]) => windFactor(env, 0, 0, dr, dc));
  const spot = opts && opts.spotting && env.windSpeed >= SPOT_MIN_WIND_KMH ? opts.spotting : null;
  const [ux, uy] = spot ? windUnit(env) : [0, 0];

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const i = row * cols + col;
      const cell = grid[i];
      if (cell.cellState !== STATE_BURNING) continue;
      const def = VEG[cell.veg];

      for (let k = 0; k < NEIGHBOR_OFFSETS.length; k++) {
        const nr = row + NEIGHBOR_OFFSETS[k][0];
        const nc = col + NEIGHBOR_OFFSETS[k][1];
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
        const ni = nr * cols + nc;
        const neighbor = grid[ni];
        if (neighbor.cellState !== STATE_UNBURNED) continue;
        const base = VEG[neighbor.veg].flammability;
        if (base <= 0) continue;

        const p = Math.min(0.95, Math.max(0, base * pClimate * windMult[k] * slopeFactor(cell.elevation, neighbor.elevation)));

        // Método de Monte Carlo: R ~ U[0,1); la celda se enciende si R < Ptotal
        const R = Math.random();
        if (R < p) toIgnite.push(ni);
      }

      // Radiación a través de un hueco de 1 celda (calle, río, terreno quemado) entre estructuras
      if (opts && opts.radiation && def.urban) {
        for (let k = 0; k < NEIGHBOR_OFFSETS.length; k++) {
          const dr = NEIGHBOR_OFFSETS[k][0];
          const dc = NEIGHBOR_OFFSETS[k][1];
          const tr = row + 2 * dr;
          const tc = col + 2 * dc;
          if (tr < 0 || tr >= rows || tc < 0 || tc >= cols) continue;
          const mid = grid[(row + dr) * cols + (col + dc)];
          const gap = mid.cellState === STATE_BURNT || VEG[mid.veg].flammability <= 0;
          if (!gap) continue; // si el hueco arde o es combustible, la propagación normal ya lo cubre
          const ti = tr * cols + tc;
          const target = grid[ti];
          if (target.cellState !== STATE_UNBURNED) continue;
          const tbase = VEG[target.veg].flammability;
          if (tbase <= 0) continue;
          const factor = dr !== 0 && dc !== 0 ? RADIATION_DIAG : RADIATION_ORTHO;
          const p = Math.min(0.95, tbase * pClimate * windMult[k] * slopeFactor(cell.elevation, target.elevation)) * factor;
          if (Math.random() < p) toIgnite.push(ti);
        }
      }

      // Pavesas: una brasa viaja a favor del viento y puede encender una celda lejana
      if (spot) {
        const pEmber = Math.min(0.4, SPOT_BASE_RATE * (env.windSpeed / 20) * (def.ember ?? 1));
        if (Math.random() < pEmber) {
          const delta = gaussian() * SPOT_SPREAD_RAD;
          const cd = Math.cos(delta);
          const sd = Math.sin(delta);
          const dx = ux * cd - uy * sd; // componente columna
          const dy = ux * sd + uy * cd; // componente fila
          const meanCells = Math.max(1, (SPOT_MEAN_M_PER_KMH * env.windSpeed) / spot.scaleMeters);
          const dist = Math.min(SPOT_MAX_CELLS, 2 + -Math.log(1 - Math.random()) * meanCells);
          const tr = row + Math.round(dy * dist);
          const tc = col + Math.round(dx * dist);
          if (tr >= 0 && tr < rows && tc >= 0 && tc < cols) {
            const ti = tr * cols + tc;
            const target = grid[ti];
            const tbase = VEG[target.veg].flammability;
            if (target.cellState === STATE_UNBURNED && tbase > 0) {
              if (Math.random() < Math.min(0.9, tbase * pClimate * EMBER_RECEPTIVITY)) toIgnite.push(ti);
            }
          }
        }
      }

      cell.burnTicks += 1;
      if (cell.burnTicks >= (def.burn ?? BURN_DURATION)) toBurnOut.push(i);
    }
  }

  for (const i of toIgnite) {
    const cell = grid[i];
    if (cell.cellState === STATE_UNBURNED) {
      cell.cellState = STATE_BURNING;
      cell.burnTicks = 0;
    }
  }
  for (const i of toBurnOut) grid[i].cellState = STATE_BURNT;

  let stillBurning = false;
  for (let i = 0; i < grid.length; i++) {
    if (grid[i].cellState === STATE_BURNING) {
      stillBurning = true;
      break;
    }
  }
  return { stillBurning };
}
