// ============================================================================
// FireForestSim — plan de acción para brigadas
//
// Genera una propuesta EDUCATIVA basada en principios generales de combate de
// incendios forestales y la valida con simulaciones Monte Carlo:
//
//   1. Táctica según la longitud de llama (Byram + umbrales del USDA-FS).
//   2. Punto de anclaje en el TALÓN (lado contrario al viento) y avance por los
//      FLANCOS hacia la cabeza, nunca atacando de frente un fuego intenso.
//   3. Cortafuego perpendicular al viento, por delante de la cabeza, a una
//      distancia que la brigada alcance a construir antes de que llegue el frente.
//   4. Mejor ventana horaria según el pronóstico real (si fue cargado).
//
// IMPORTANTE: no sustituye el criterio ni los protocolos de bomberos / autoridad
// forestal; debe validarse con ellos antes de usarse como guía operativa.
// ============================================================================

import {
  STATE_UNBURNED, STATE_BURNING, STATE_BURNT, WIND_VECTORS, VEG, stepGrid,
} from './engine.js';
import { WindProcess, COMPASS_ANGLE, windSigmas, TYPICAL_Z, MAX_WIND_KMH } from './wind.js';
import {
  vegetationMix, spreadRateKmH, meanFuelLoad, flameLengthM, classifyFlame, tickMinutes, hourlyOutlook,
  formatDuration,
} from './fireBehavior.js';

// Rasteriza un punto continuo (r, c) a celdas. Si cae entre celdas, marca las 4
// vecinas: así una línea diagonal queda conectada por lados y el fuego (que se
// propaga en vecindad de Moore, incluida la diagonal) no puede "filtrarse".
function cellsAroundPoint(r, c, cols, rows, out) {
  const rs = Math.abs(r - Math.round(r)) < 1e-6 ? [Math.round(r)] : [Math.floor(r), Math.ceil(r)];
  const cs = Math.abs(c - Math.round(c)) < 1e-6 ? [Math.round(c)] : [Math.floor(c), Math.ceil(c)];
  for (const rr of rs) {
    for (const cc of cs) {
      if (rr >= 0 && rr < rows && cc >= 0 && cc < cols) out.add(rr * cols + cc);
    }
  }
}

// Cuántas celdas hay desde (r, c) hasta salir de la cuadrícula avanzando por u.
function distanceToBoundary(r, c, ur, uc, cols, rows) {
  let d = 0;
  while (true) {
    const rr = Math.round(r + ur * (d + 1));
    const cc = Math.round(c + uc * (d + 1));
    if (rr < 0 || rr >= rows || cc < 0 || cc >= cols) return d;
    d += 1;
    if (d > cols + rows) return d;
  }
}

export function buildActionPlan({ grid, cols, rows, env, scaleMeters, responseMin, forecast }) {
  const burning = [];
  const footprint = [];
  for (let i = 0; i < grid.length; i++) {
    const s = grid[i].cellState;
    if (s === STATE_BURNING) burning.push(i);
    if (s === STATE_BURNING || s === STATE_BURNT) footprint.push(i);
  }
  if (burning.length === 0) {
    return { ok: false, reason: footprint.length > 0 ? 'extinct' : 'nofire' };
  }

  // Ejes: u = hacia dónde empuja el viento (cabeza); p = perpendicular (flancos)
  const [wr, wc] = WIND_VECTORS[env.windDirection];
  const wlen = Math.hypot(wr, wc) || 1;
  const ur = wr / wlen;
  const uc = wc / wlen;
  const pr = -uc;
  const pc = ur;
  const along = (i) => Math.floor(i / cols) * ur + (i % cols) * uc;
  const across = (i) => Math.floor(i / cols) * pr + (i % cols) * pc;

  // Cabeza y talón del fuego activo
  let head = burning[0];
  let heel = burning[0];
  for (const i of burning) {
    if (along(i) > along(head)) head = i;
    if (along(i) < along(heel)) heel = i;
  }
  let tMin = Infinity;
  let tMax = -Infinity;
  for (const i of footprint) {
    const t = across(i);
    if (t < tMin) tMin = t;
    if (t > tMax) tMax = t;
  }
  const headR = Math.floor(head / cols);
  const headC = head % cols;
  const heelR = Math.floor(heel / cols);
  const heelC = heel % cols;

  // Comportamiento del fuego
  const mix = vegetationMix(grid);
  const rosKmH = spreadRateKmH(env, mix);
  const rosMH = rosKmH * 1000;
  const flameM = flameLengthM(rosKmH, meanFuelLoad(mix));
  const tactic = classifyFlame(flameM);
  // Ráfagas: con viento variable, el pico típico (~media + 1.65σ) puede cambiar la táctica
  const sigma = windSigmas(env.windSpeed, env.windVariability || 0);
  const gustSpeed = Math.min(MAX_WIND_KMH, env.windSpeed + TYPICAL_Z * sigma.speed);
  const flameGustM = flameLengthM(spreadRateKmH({ ...env, windSpeed: gustSpeed }, mix), meanFuelLoad(mix));
  const tacticGust = classifyFlame(flameGustM);
  const tickMin = tickMinutes(env, mix, scaleMeters);
  const cellsPerMin = rosMH / 60 / scaleMeters;

  // Cortafuego por delante de la cabeza
  const advanceCells = cellsPerMin * responseMin; // lo que avanzará el frente mientras llega la brigada
  const desired = Math.ceil(advanceCells) + 2; // + margen de seguridad
  const toBoundary = distanceToBoundary(headR, headC, ur, uc, cols, rows);
  const feasible = desired <= toBoundary - 1;
  const lineDistance = Math.max(1, Math.min(desired, toBoundary - 1));
  // Anchura: con vecindad de Moore el fuego rodea gratis una línea cuya media-anchura sea menor que
  // la distancia que debe recorrer hacia delante. Para que el rodeo cueste tiempo, la media-anchura
  // debe superar esa distancia (más el ancho del propio incendio y un margen).
  const halfWidth = (tMax - tMin) / 2 + 3 + lineDistance;
  const centerT = (tMin + tMax) / 2;
  const headT = across(head);

  const breakSet = new Set();
  if (toBoundary >= 2) {
    const baseR = headR + ur * lineDistance + pr * (centerT - headT);
    const baseC = headC + uc * lineDistance + pc * (centerT - headT);
    for (let tau = -halfWidth; tau <= halfWidth; tau += 0.5) {
      cellsAroundPoint(baseR + pr * tau, baseC + pc * tau, cols, rows, breakSet);
    }
  }
  const breakCells = [...breakSet].filter((i) => grid[i].cellState === STATE_UNBURNED && VEG[grid[i].veg].flammability > 0);

  // Ruta de ataque: desde el talón por cada flanco hasta la altura de la cabeza
  const flankSets = [new Set(), new Set()];
  const heelT = across(heel);
  const sides = [tMin - 1 - heelT, tMax + 1 - heelT];
  const span = Math.max(0, along(head) - along(heel));
  sides.forEach((offsetT, k) => {
    for (let a = 0; a <= span; a += 0.5) {
      cellsAroundPoint(heelR + ur * a + pr * offsetT, heelC + uc * a + pc * offsetT, cols, rows, flankSets[k]);
    }
  });
  const flankA = [...flankSets[0]].filter((i) => grid[i].cellState === STATE_UNBURNED);
  const flankB = [...flankSets[1]].filter((i) => grid[i].cellState === STATE_UNBURNED);

  // Ventana horaria (requiere pronóstico real)
  const outlook = hourlyOutlook(forecast, mix);

  return {
    ok: true,
    anchor: { r: heelR, c: heelC },
    head: { r: headR, c: headC },
    axis: { ur, uc },
    lineAlong: along(head) + lineDistance,
    flankA,
    flankB,
    breakCells,
    outlook,
    applied: false,
    metrics: {
      rosKmH,
      rosMH,
      flameM,
      tactic,
      gustSpeed,
      flameGustM,
      tacticGust,
      tickMin,
      responseMin,
      advanceMeters: advanceCells * scaleMeters,
      lineDistanceMeters: lineDistance * scaleMeters,
      lineLengthMeters: breakCells.length > 0 ? Math.round(2 * halfWidth * scaleMeters) : 0,
      toBoundaryCells: toBoundary,
      minutesToBoundary: toBoundary / Math.max(cellsPerMin, 1e-9),
      feasible,
      activeCells: burning.length,
    },
  };
}

// Convierte el plan en filas de texto para la interfaz.
export function describePlan(plan, scaleMeters) {
  if (!plan.ok) {
    return [
      plan.reason === 'extinct'
        ? { icon: 'check_circle', tone: 'ok', title: 'Sin fuego activo', text: 'El incendio ya se extinguió; no hay nada que combatir.' }
        : { icon: 'radio_button_unchecked', tone: 'neutral', title: 'Sin incendio', text: 'Coloca un punto de ignición (herramienta Ignición) y vuelve a generar el plan.' },
    ];
  }
  const m = plan.metrics;
  const rows = [];

  rows.push({
    icon: 'local_fire_department',
    tone: m.tactic.tone,
    title: `Llama de ${m.flameM.toFixed(1)} m · ${m.tactic.label}`,
    text:
      `Propagación estimada del frente: ${m.rosKmH.toFixed(2)} km/h (${Math.round(m.rosMH)} m/h). En ${m.responseMin} min la cabeza avanzará unos ${Math.round(m.advanceMeters).toLocaleString('es-HN')} m.` +
      (m.flameGustM > m.flameM * 1.05
        ? ` Con ráfagas de hasta ~${Math.round(m.gustSpeed)} km/h la llama podría alcanzar ${m.flameGustM.toFixed(1)} m` +
          (m.tacticGust.level > m.tactic.level ? `: ${m.tacticGust.label.charAt(0).toLowerCase()}${m.tacticGust.label.slice(1)}.` : '.')
        : ''),
  });

  rows.push({
    icon: 'my_location',
    tone: 'info',
    title: `Iniciar en el talón: celda [${plan.anchor.r}, ${plan.anchor.c}]`,
    text:
      'Es el lado contrario al viento, donde el fuego es más lento y menos intenso (círculo azul). Avanzar por ambos flancos hacia la cabeza (puntos azules claros) y estrangular el frente desde los lados.' +
      (m.tactic.level >= 3 ? ' No atacar la cabeza de frente con estas condiciones.' : ''),
  });

  if (m.lineLengthMeters > 0) {
    const dist = Math.round(m.lineDistanceMeters).toLocaleString('es-HN');
    const len = m.lineLengthMeters.toLocaleString('es-HN');
    rows.push(
      m.feasible
        ? {
            icon: 'fence',
            tone: 'info',
            title: `Cortafuego de ~${len} m a ${dist} m delante de la cabeza`,
            text: `Perpendicular al viento (franja azul). Con ${m.responseMin} min de respuesta hay margen para construirlo antes de que llegue el frente.`,
          }
        : {
            icon: 'warning',
            tone: 'critical',
            title: 'El frente llegará al borde antes de que la brigada actúe',
            text: `La cabeza alcanza el límite del área en ~${formatDuration(m.minutesToBoundary)}, menos que el tiempo de respuesta (${m.responseMin} min). El cortafuego propuesto (~${len} m a ${dist} m) queda lo más lejos posible dentro del área; reduce el tiempo de respuesta o prioriza proteger lo que está más adelante.`,
          },
    );
  } else {
    rows.push({
      icon: 'warning',
      tone: 'critical',
      title: 'No hay espacio para un cortafuego por delante',
      text: 'La cabeza ya está en el borde del área simulada en la dirección del viento. Amplía el área (Resolución) o concéntrate en los flancos.',
    });
  }

  if (plan.outlook && plan.outlook.best) {
    const b = plan.outlook.best;
    const w = plan.outlook.worst;
    rows.push({
      icon: 'schedule',
      tone: 'info',
      title: `Mejor ventana para atacar: ${b.start}–${b.end}`,
      text: `Con el pronóstico real, la propagación media sería ~${b.meanRosKmH.toFixed(2)} km/h. La peor ventana es ${w.start}–${w.end} (~${w.meanRosKmH.toFixed(2)} km/h): evita exponer personal ahí.`,
    });
  } else {
    rows.push({
      icon: 'schedule',
      tone: 'neutral',
      title: 'Mejor momento del día',
      text: 'Abre "Mapa y datos reales" y carga el clima real para ver la mejor y la peor ventana horaria de las próximas 24 h. Mientras tanto: el fuego es más manejable cuanto más pequeño; cada minuto de demora lo agranda.',
    });
  }
  return rows;
}

// Evalúa el cortafuego con simulaciones Monte Carlo "en seco" desde el estado actual.
//
// Métrica: TIEMPO que tarda el fuego en alcanzar la zona protegida (todo lo que
// queda más allá de la línea, en la dirección del viento), con y sin cortafuego.
// Se mide tiempo y no área final porque, sin supresión directa de las brigadas,
// un fuego en combustible seco siempre termina rodeando una línea finita: lo que
// el cortafuego compra es tiempo para evacuar, proteger y atacar los flancos.
// El cortafuego se construye al cumplirse el tiempo de respuesta de la brigada.
export async function evaluatePlan({
  grid, cols, rows, env, scaleMeters, plan, runs = 30, maxSteps = 800, onProgress, stepOpts,
}) {
  const mix = vegetationMix(grid);
  const tickMin = tickMinutes(env, mix, scaleMeters);
  const buildStep = Math.max(0, Math.round(plan.metrics.responseMin / tickMin));
  const { ur, uc } = plan.axis;

  // Zona protegida: celdas con combustible más allá de la línea
  const zone = [];
  for (let i = 0; i < grid.length; i++) {
    const r = Math.floor(i / cols);
    const c = i % cols;
    if (r * ur + c * uc > plan.lineAlong + 0.5 && VEG[grid[i].veg].flammability > 0) zone.push(i);
  }

  // Con viento variable, cada simulación tiene su propia historia de ráfagas y cambios de dirección
  const variability = env.windVariability || 0;
  const meanAngle = COMPASS_ANGLE[env.windDirection];
  const runOnce = (withBreak) => {
    const g = grid.map((cell) => ({ ...cell }));
    const wind = variability > 0 ? new WindProcess({ meanSpeed: env.windSpeed, meanAngleDeg: meanAngle, variability }) : null;
    for (let step = 1; step <= maxSteps; step++) {
      if (withBreak && step === buildStep + 1) {
        for (const i of plan.breakCells) if (g[i].cellState === STATE_UNBURNED) g[i].veg = 'empty';
      }
      let stepEnv = env;
      if (wind) {
        const w = wind.step(tickMin);
        stepEnv = { humidity: env.humidity, temperature: env.temperature, windSpeed: w.speed, windDirection: env.windDirection, windAngleDeg: w.angleDeg };
      }
      const { stillBurning } = stepGrid(g, cols, rows, stepEnv, stepOpts);
      for (const i of zone) {
        if (g[i].cellState !== STATE_UNBURNED) return step; // el fuego llegó a la zona protegida
      }
      if (!stillBurning) return null; // se apagó sin llegar
    }
    return null;
  };

  const base = [];
  const guarded = [];
  for (let r = 0; r < runs; r++) {
    base.push(runOnce(false));
    guarded.push(runOnce(true));
    if (onProgress) onProgress((r + 1) / runs);
    await new Promise((resolve) => setTimeout(resolve, 0)); // cede el hilo a la interfaz
  }

  const summarize = (arr) => {
    const hits = arr.filter((x) => x !== null);
    return {
      reachedPct: (hits.length / arr.length) * 100,
      meanMinutes: hits.length ? (hits.reduce((a, b) => a + b, 0) / hits.length) * tickMin : null,
    };
  };
  const b = summarize(base);
  const w = summarize(guarded);
  return {
    runs,
    zoneHa: (zone.length * scaleMeters * scaleMeters) / 10000,
    base: b,
    plan: w,
    gainMinutes: b.meanMinutes !== null && w.meanMinutes !== null ? w.meanMinutes - b.meanMinutes : null,
  };
}
