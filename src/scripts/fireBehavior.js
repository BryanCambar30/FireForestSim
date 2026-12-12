// ============================================================================
// FireForestSim — comportamiento del fuego y análisis de tiempo
//
// Convierte los "ciclos" del autómata en tiempo real usando fórmulas empíricas
// publicadas. Son estimaciones EDUCATIVAS (calibradas para bosque, terreno plano
// y frente principal); no sustituyen modelos operativos ni el criterio de las
// brigadas.
//
// Referencias:
//  - McArthur (1967), Forest Fire Danger Meter Mk5:
//        FFDI = 2 · exp(-0.45 + 0.987·ln(D) − 0.0345·H + 0.0338·T + 0.0234·V)
//        ROS (km/h) = 0.0012 · FFDI · w          (w = carga de combustible, t/ha)
//  - Byram (1959), longitud de llama:
//        L (m) = 0.0775 · I^0.46,   I = H·w·R  (kW/m), H = 18 000 kJ/kg
//  - Umbrales de supresión (USDA Forest Service, Fire Characteristics Chart):
//        < 1.2 m línea manual · < 2.4 m equipo pesado · < 3.4 m problemas de control
// ============================================================================

import { STATE_BURNT, VEG } from './engine.js';

// Parámetros por tipo de vegetación del simulador:
//   drought = factor de sequía de McArthur (1–10)
//   load    = carga de combustible (t/ha): determina la intensidad y la longitud de llama
//   speed   = multiplicador de la velocidad de propagación respecto a la fórmula de bosque
//             (opcional, 1 por defecto). La fórmula de bosque escala con la carga w, así que
//             subestima el pasto: allí el fuego es 2–3 veces más rápido que en bosque con el
//             mismo clima, aunque con mucha menos carga. `speed` compensa ese sesgo.
// Son supuestos del modelo educativo; ajústalos aquí si cuentas con datos de campo.
export const FUEL = {
  // Estado del combustible
  seca: { drought: 8, load: 8 },
  muerta: { drought: 9.5, load: 10 },
  viva: { drought: 4, load: 12 },
  humeda: { drought: 2, load: 14 },
  // Tipos de vegetación
  pastizal: { drought: 7, load: 4, speed: 8 }, // ~2–3× la velocidad del bosque, con llama baja
  matorral: { drought: 6.5, load: 15, speed: 1.5 },
  pino: { drought: 6, load: 20, speed: 0.9 },
  latifoliado: { drought: 3, load: 25, speed: 0.5 },
  cultivo: { drought: 5, load: 6, speed: 4 }, // cereal en pie: casi tan rápido como el pasto
  // Zona urbana (propagación entre estructuras: aproximación gruesa)
  casa: { drought: 7, load: 20, speed: 0.8 },
  edificio: { drought: 3, load: 30, speed: 0.3 },
};

const MIN_ROS_KMH = 0.005; // piso: 5 m/h, evita ciclos de duración infinita con clima muy húmedo

// Proporción de cada tipo de vegetación presente (celdas con combustible sin quemar).
export function vegetationMix(grid) {
  const counts = {};
  for (const veg of Object.keys(FUEL)) counts[veg] = 0;
  let total = 0;
  for (let i = 0; i < grid.length; i++) {
    const cell = grid[i];
    if (cell.cellState === STATE_BURNT || !VEG[cell.veg] || VEG[cell.veg].flammability <= 0) continue;
    counts[cell.veg] += 1;
    total += 1;
  }
  const mix = {};
  if (total === 0) {
    for (const veg of Object.keys(FUEL)) mix[veg] = veg === 'viva' ? 1 : 0;
    return mix;
  }
  for (const veg of Object.keys(FUEL)) mix[veg] = counts[veg] / total;
  return mix;
}

// Índice de peligro de incendio forestal (McArthur). env = { temperature, humidity, windSpeed }
export function ffdi(env, drought) {
  const D = Math.min(10, Math.max(1, drought));
  const H = Math.min(100, Math.max(5, env.humidity));
  return 2 * Math.exp(-0.45 + 0.987 * Math.log(D) - 0.0345 * H + 0.0338 * env.temperature + 0.0234 * env.windSpeed);
}

// Velocidad de propagación del frente principal (km/h), ponderada por la mezcla de vegetación.
export function spreadRateKmH(env, mix) {
  let ros = 0;
  for (const veg of Object.keys(FUEL)) {
    const frac = mix[veg] || 0;
    if (frac === 0) continue;
    ros += frac * 0.0012 * ffdi(env, FUEL[veg].drought) * FUEL[veg].load * (FUEL[veg].speed ?? 1);
  }
  return Math.max(MIN_ROS_KMH, ros);
}

// Carga de combustible media (t/ha) según la mezcla.
export function meanFuelLoad(mix) {
  let load = 0;
  for (const veg of Object.keys(FUEL)) load += (mix[veg] || 0) * FUEL[veg].load;
  return load;
}

// Longitud de llama (m) por la fórmula de Byram.
export function flameLengthM(rosKmH, loadTHa) {
  const fuelKgM2 = loadTHa / 10; // t/ha -> kg/m²
  const rosMS = rosKmH / 3.6;
  const intensity = 18000 * fuelKgM2 * rosMS; // kW/m
  return 0.0775 * Math.pow(intensity, 0.46);
}

// Táctica sugerida según la longitud de llama.
export function classifyFlame(lengthM) {
  if (lengthM < 1.2) {
    return { level: 1, label: 'Ataque directo con herramientas manuales', tone: 'ok' };
  }
  if (lengthM < 2.4) {
    return { level: 2, label: 'Ataque directo con maquinaria o cisternas', tone: 'warn' };
  }
  if (lengthM < 3.4) {
    return { level: 3, label: 'Solo ataque indirecto (cortafuegos / quema de ensanche)', tone: 'danger' };
  }
  return { level: 4, label: 'No atacar el frente: priorizar evacuación y protección', tone: 'critical' };
}

// Minutos reales que representa UN ciclo del simulador: el tiempo que tarda el
// frente principal en cruzar una celda de `scaleMeters` metros.
export function tickMinutes(env, mix, scaleMeters) {
  const rosMH = spreadRateKmH(env, mix) * 1000;
  return (scaleMeters / rosMH) * 60;
}

// "3 h 40 min", "45 min", "2 d 5 h"
export function formatDuration(minutes) {
  if (!Number.isFinite(minutes) || minutes < 0) return '--';
  if (minutes < 1) return minutes === 0 ? '0 min' : '< 1 min';
  const total = Math.round(minutes);
  if (total < 60) return `${total} min`;
  if (total < 48 * 60) {
    const h = Math.floor(total / 60);
    const m = total % 60;
    return m === 0 ? `${h} h` : `${h} h ${String(m).padStart(2, '0')} min`;
  }
  const d = Math.floor(total / 1440);
  const h = Math.round((total % 1440) / 60);
  return h === 0 ? `${d} d` : `${d} d ${h} h`;
}

// Perspectiva horaria con el pronóstico real: ROS y llama por hora, y ventanas
// de 3 h con menor / mayor propagación. forecast = [{ time, temperature, humidity, windSpeed }]
export function hourlyOutlook(forecast, mix, hours = 24, windowSize = 3) {
  const slice = (forecast || []).slice(0, hours);
  if (slice.length === 0) return null;

  const load = meanFuelLoad(mix);
  const rows = slice.map((h) => {
    const rosKmH = spreadRateKmH(h, mix);
    return {
      label: String(h.time).slice(11, 16),
      rosKmH,
      flameM: flameLengthM(rosKmH, load),
    };
  });

  let best = null;
  let worst = null;
  if (rows.length >= windowSize) {
    for (let i = 0; i + windowSize <= rows.length; i++) {
      const mean = rows.slice(i, i + windowSize).reduce((s, r) => s + r.rosKmH, 0) / windowSize;
      const win = { start: rows[i].label, end: rows[i + windowSize - 1].label, meanRosKmH: mean };
      if (!best || mean < best.meanRosKmH) best = win;
      if (!worst || mean > worst.meanRosKmH) worst = win;
    }
  }
  return { rows, best, worst };
}
