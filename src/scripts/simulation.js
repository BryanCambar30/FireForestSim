// ============================================================================
// FireForestSim — motor de simulación de propagación de incendios forestales
//
// Implementa el modelo híbrido propuesto en el documento del proyecto:
// Autómatas Celulares (AC) + Método de Monte Carlo, donde la probabilidad
// total de ignición de una celda vecina a una celda en llamas se calcula como:
//
//   Ptotal = Pbase(vegetación) × f(Viento) × f(Humedad, Temperatura) × f(Pendiente)
//
// y la transición se resuelve generando un número pseudoaleatorio R ∈ [0,1]
// (Monte Carlo): la celda se enciende si R < Ptotal.
//
// Herramientas de edición sobre la cuadrícula: Plantar (vegetación), Ignición
// y Relieve (elevar/bajar terreno), todas con tamaño de pincel ajustable.
// El área total representada por el canvas (resolución × escala) también es
// ajustable en tiempo real desde el panel lateral.
//
// V2: el núcleo del modelo vive ahora en engine.js; además se integran el mapa y
// los datos reales (map.js / realData.js), el análisis de tiempo real
// (fireBehavior.js) y el plan de acción para brigadas (actionPlan.js).
// ============================================================================

import {
  STATE_UNBURNED, STATE_BURNING, STATE_BURNT, VEG, COLOR_BURNING_A, COLOR_BURNING_B, COLOR_BURNT, stepGrid, isFlammable,
} from './engine.js';
import { vegetationMix, tickMinutes, formatDuration, classifyFlame } from './fireBehavior.js';
import { geocode, fetchWeather, fetchElevationGrid, windToSimDirection, variabilityFromGusts } from './realData.js';
import { createMapController } from './map.js';
import { buildActionPlan, describePlan, evaluatePlan } from './actionPlan.js';
import { WindProcess, COMPASS_ANGLE, angleToCompass, typicalRange } from './wind.js';
import { generateUrbanGrid } from './urban.js';
import { copyZoneFromMap, summaryText } from './zoneCopy.js';
import { loadRgba, fetchJson } from './browserLoaders.js';

document.addEventListener('DOMContentLoaded', () => {
  const canvas = document.getElementById('sim-canvas');
  if (!canvas) return; // Seguridad: si esta página no tiene canvas, no hacer nada.
  const ctx = canvas.getContext('2d');

  // --- Panel de controles responsive ---------------------------------------
  const controlsPanel = document.getElementById('simulation-controls');
  const controlsOverlay = document.getElementById('controls-overlay');
  const openControlsBtn = document.getElementById('btn-open-controls');
  const closeControlsBtn = document.getElementById('btn-close-controls');
  const desktopMedia = window.matchMedia('(min-width: 1024px)');

  function setControlsOpen(open) {
    const isDesktop = desktopMedia.matches;
    controlsPanel?.classList.toggle('is-open', open && !isDesktop);
    controlsOverlay?.classList.toggle('hidden', !open || isDesktop);
    document.body.classList.toggle('simulation-drawer-open', open && !isDesktop);
    openControlsBtn?.setAttribute('aria-expanded', String(open && !isDesktop));
    controlsPanel?.setAttribute('aria-hidden', String(!isDesktop && !open));
    if (controlsPanel) controlsPanel.inert = !isDesktop && !open;
  }

  openControlsBtn?.addEventListener('click', () => setControlsOpen(true));
  closeControlsBtn?.addEventListener('click', () => setControlsOpen(false));
  controlsOverlay?.addEventListener('click', () => setControlsOpen(false));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setControlsOpen(false);
  });
  if (desktopMedia.addEventListener) {
    desktopMedia.addEventListener('change', () => setControlsOpen(false));
  } else {
    desktopMedia.addListener(() => setControlsOpen(false));
  }
  setControlsOpen(false);

  // --- Configuración de la cuadrícula -------------------------------------
  // La "escala" (1m / 10m / 100m / 1km) define cuántos metros representa
  // cada celda del Autómata Celular. Estos son los valores POR DEFECTO de
  // resolución (celdas por lado) al elegir cada escala; el usuario puede
  // luego ajustar la resolución manualmente con el control "Área de Simulación".
  const GRID_RESOLUTION_BY_SCALE = { 1: 80, 10: 48, 100: 30, 1000: 16 };
  const MIN_RESOLUTION = 6;
  const MAX_RESOLUTION = 120;
  const TERRAIN_STEP = 0.06; // cuánto sube/baja la elevación de una celda por cada aplicación del pincel de Relieve

  // --- Estado de la aplicación --------------------------------------------
  const state = {
    grid: [], // array plano de { veg, cellState, burnTicks, elevation }
    gridCols: GRID_RESOLUTION_BY_SCALE[10],
    gridRows: GRID_RESOLUTION_BY_SCALE[10],
    humidity: 45,
    temperature: 28,
    windSpeed: 15,
    windDirection: 'NE',
    scaleMeters: 10,
    speedMultiplier: 2,
    paintVeg: 'viva',
    mode: 'ignite', // 'plant' | 'ignite' | 'relieve'
    terrainDirection: 'up', // 'up' | 'down' — usado por el modo 'relieve'
    brushSize: 2, // 1 = una sola celda; valores mayores = pincel más grande
    running: false,
    paused: false,
    isDrawing: false,
    intervalId: null,
    cycleCount: 0,
    previousBurningCount: 0,
    lastStatsCycle: -1,
    fireTrend: 'stable',
    hasIgnited: false,
    // V2
    simMinutes: 0, // tiempo real estimado acumulado del incendio (minutos)
    wallSeconds: 0, // segundos de simulación transcurridos (a la velocidad elegida)
    responseMin: 45, // minutos que tarda la brigada en tener listo el cortafuego
    plan: null, // plan de acción vigente
    forecast: null, // pronóstico horario real (si se cargó el clima)
    realRelief: null, // { cols, rows, sideMeters, values } si se importó relieve real
    realZone: null, // { cols, rows, sideMeters, veg[] } si se copió la vegetación de una zona real
    geo: null, // { lat, lon } centro elegido en el mapa
    // Viento variable: windSpeed/windDirection son el viento MEDIO configurado;
    // `wind` es el viento instantáneo (ráfagas) que usa el motor en cada ciclo.
    windVariability: 0.6, // 0 = constante, 1 = muy racheado
    wind: { speed: 15, angleDeg: 45 },
    // Modo urbano: radiación entre fachadas y pavesas (ver engine.js)
    urbanMode: false,
  };

  // Opciones del motor según el modo. La radiación entre fachadas solo tiene sentido con celdas de
  // calle (≤ 20 m) y las pavesas con celdas ≤ 100 m: a escalas mayores una celda ya abarca ambas cosas.
  function stepOptions() {
    if (!state.urbanMode) return undefined;
    return {
      radiation: state.scaleMeters <= 20,
      spotting: state.scaleMeters <= 100 ? { scaleMeters: state.scaleMeters } : null,
    };
  }

  const windProcess = new WindProcess({
    meanSpeed: state.windSpeed,
    meanAngleDeg: COMPASS_ANGLE[state.windDirection],
    variability: state.windVariability,
  });

  // Entorno que recibe el motor en cada ciclo: clima + viento instantáneo.
  function effectiveEnv() {
    return {
      humidity: state.humidity,
      temperature: state.temperature,
      windSpeed: state.wind.speed,
      windDirection: angleToCompass(state.wind.angleDeg),
      windAngleDeg: state.wind.angleDeg,
    };
  }

  function resetSimulationProgress() {
    state.cycleCount = 0;
    state.previousBurningCount = 0;
    state.lastStatsCycle = -1;
    state.fireTrend = 'stable';
    state.hasIgnited = false;
    state.simMinutes = 0;
    state.wallSeconds = 0;
    state.plan = null;
    windProcess.reset();
    state.wind = windProcess.current;
    clearPlanUI();
  }

  // --- Utilidades de la cuadrícula ----------------------------------------
  function idx(row, col) {
    return row * state.gridCols + col;
  }

  function inBounds(row, col) {
    return row >= 0 && row < state.gridRows && col >= 0 && col < state.gridCols;
  }

  function randomVegType() {
    const r = Math.random();
    if (r < 0.72) return 'viva';
    if (r < 0.86) return 'seca';
    if (r < 0.95) return 'muerta';
    return 'humeda';
  }

  // Genera un mapa de elevación suave (0..1) combinando dos frentes
  // senoidales orientados aleatoriamente, simulando una ladera/cordillera
  // dominante sobre el terreno. Esto alimenta el factor topográfico f(Pendiente).
  function generateElevationGrid(cols, rows) {
    const freqA = 1 + Math.random() * 2;
    const freqB = 1 + Math.random() * 2;
    const phaseA = Math.random() * Math.PI * 2;
    const phaseB = Math.random() * Math.PI * 2;
    const angle = Math.random() * Math.PI;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);

    const elevations = new Array(cols * rows);
    let min = Infinity;
    let max = -Infinity;

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const nx = col / cols;
        const ny = row / rows;
        const u = nx * cosA + ny * sinA;
        const v = -nx * sinA + ny * cosA;
        const value = Math.sin(u * Math.PI * freqA + phaseA) * 0.6 + Math.sin(v * Math.PI * freqB + phaseB) * 0.4;
        elevations[row * cols + col] = value;
        if (value < min) min = value;
        if (value > max) max = value;
      }
    }

    const range = max - min || 1;
    for (let i = 0; i < elevations.length; i++) {
      elevations[i] = (elevations[i] - min) / range; // normalizado a 0..1
    }
    return elevations;
  }

  function createInitialGrid(cols, rows) {
    const relief = state.realRelief;
    const elevations =
      relief && relief.cols === cols && relief.rows === rows ? Array.from(relief.values) : generateElevationGrid(cols, rows);
    const zone = state.realZone;
    const copied = zone && zone.cols === cols && zone.rows === rows ? zone.veg : null;
    const cells = new Array(cols * rows);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const i = row * cols + col;
        cells[i] = {
          veg: (copied && copied[i]) || randomVegType(),
          cellState: STATE_UNBURNED,
          burnTicks: 0,
          elevation: elevations[i],
        };
      }
    }
    return cells;
  }

  // --- Área de simulación (resolución × escala) ---------------------------
  function formatArea(resolution, scaleMeters) {
    const sideMeters = resolution * scaleMeters;
    const areaM2 = sideMeters * sideMeters;
    if (areaM2 >= 1e6) return `${(areaM2 / 1e6).toFixed(2)} km²`;
    if (areaM2 >= 1e4) return `${(areaM2 / 1e4).toFixed(2)} ha`;
    return `${areaM2.toFixed(0)} m²`;
  }

  const gridResolutionInput = document.getElementById('grid-resolution');
  const gridResolutionValue = document.getElementById('grid-resolution-value');
  const areaLabel = document.getElementById('area-label');
  const areaLabelCanvas = document.getElementById('area-label-canvas');

  function updateAreaUI(resolution) {
    if (gridResolutionValue) gridResolutionValue.textContent = `${resolution}×${resolution}`;
    if (areaLabel) areaLabel.textContent = `Área representada: ${formatArea(resolution, state.scaleMeters)}`;
    if (areaLabelCanvas) areaLabelCanvas.textContent = `${formatArea(resolution, state.scaleMeters)}`;
    mapCtl?.refreshArea();
  }

  // Reconstruye la cuadrícula completa (vegetación + relieve) con una
  // resolución dada, deteniendo y reseteando la simulación en curso.
  function rebuildGrid(resolution) {
    stopLoop();
    state.running = false;
    state.paused = false;
    resetSimulationProgress();
    if (pauseBtn) pauseBtn.textContent = 'PAUSAR';
    setDeployLabel('Iniciar Simulación');

    const newSide = resolution * state.scaleMeters;
    const stale = [];
    if (state.realZone && state.realZone.sideMeters !== newSide) {
      state.realZone = null;
      stale.push('la vegetación copiada o generada');
    }
    if (state.realRelief && state.realRelief.sideMeters !== newSide) {
      state.realRelief = null;
      stale.push('el relieve real');
    }
    if (stale.length > 0) {
      setRealStatus(`Cambiaste el área simulada: ${stale.join(' y ')} ${stale.length > 1 ? 'se descartaron' : 'se descartó'}. Vuelve a copiar la zona si lo necesitas.`);
    }

    state.gridCols = resolution;
    state.gridRows = resolution;
    state.grid = createInitialGrid(resolution, resolution);
    updateAreaUI(resolution);
    draw();
    updateStats();
  }

  // Aplica la resolución por defecto asociada a una escala (usada al pulsar
  // los botones 1m/10m/100m/1km) y sincroniza el slider de resolución.
  function rebuildGridForScale(scaleMeters) {
    const resolution = GRID_RESOLUTION_BY_SCALE[scaleMeters] || 48;
    if (gridResolutionInput) gridResolutionInput.value = String(resolution);
    rebuildGrid(resolution);
  }

  // --- Canvas: tamaño responsivo -------------------------------------------
  const canvasStage = document.getElementById('canvas-stage') || canvas.parentElement;
  let canvasResizeFrame = 0;

  function resizeCanvas() {
    if (!canvasStage) return;

    // Agrupa notificaciones consecutivas del ResizeObserver. En niveles de
    // zoom fraccionarios, el navegador puede reportar diferencias inferiores
    // a un píxel durante el reflujo de otros elementos de la interfaz.
    cancelAnimationFrame(canvasResizeFrame);
    canvasResizeFrame = requestAnimationFrame(() => {
      const rect = canvasStage.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const nextWidth = Math.max(1, Math.round(rect.width * dpr));
      const nextHeight = Math.max(1, Math.round(rect.height * dpr));

      if (canvas.width === nextWidth && canvas.height === nextHeight) return;

      canvas.width = nextWidth;
      canvas.height = nextHeight;
      draw();
    });
  }

  if ('ResizeObserver' in window && canvasStage) {
    const canvasResizeObserver = new ResizeObserver(resizeCanvas);
    canvasResizeObserver.observe(canvasStage);
  }
  window.addEventListener('resize', resizeCanvas, { passive: true });

  // --- Dibujo ---------------------------------------------------------------
  function draw() {
    const w = canvas.width;
    const h = canvas.height;
    const cellW = w / state.gridCols;
    const cellH = h / state.gridRows;

    ctx.clearRect(0, 0, w, h);

    for (let row = 0; row < state.gridRows; row++) {
      for (let col = 0; col < state.gridCols; col++) {
        const cell = state.grid[idx(row, col)];
        let color;
        if (cell.cellState === STATE_BURNING) {
          // Parpadeo sutil entre dos tonos de naranja para simular llamas
          color = cell.burnTicks % 2 === 0 ? COLOR_BURNING_A : COLOR_BURNING_B;
        } else if (cell.cellState === STATE_BURNT) {
          color = COLOR_BURNT;
        } else {
          color = VEG[cell.veg].color;
        }
        const x = Math.floor(col * cellW);
        const y = Math.floor(row * cellH);
        const cw = Math.ceil(cellW) + 1;
        const ch = Math.ceil(cellH) + 1;

        ctx.fillStyle = color;
        ctx.fillRect(x, y, cw, ch);

        // Sombreado sutil de relieve (hillshade) sobre celdas aún no quemadas:
        // zonas más altas se aclaran, zonas más bajas se oscurecen ligeramente.
        // Esto hace visible el factor topográfico f(Pendiente) del modelo, y
        // permite ver el efecto del pincel de Relieve al elevar/bajar terreno.
        if (cell.cellState === STATE_UNBURNED) {
          const shade = (cell.elevation - 0.5) * 0.28;
          ctx.fillStyle = shade >= 0 ? `rgba(255,255,255,${shade})` : `rgba(0,0,0,${-shade})`;
          ctx.fillRect(x, y, cw, ch);
        }
      }
    }
    drawPlanOverlay();
    drawWindIndicator();
  }

  // Brújula con el viento instantáneo (esquina superior derecha): la flecha apunta
  // hacia donde sopla y su largo crece con la velocidad.
  function drawWindIndicator() {
    const u = window.devicePixelRatio || 1; // 1 unidad = 1 px CSS
    const cx = canvas.width - 44 * u;
    const cy = 44 * u;
    const r = 32 * u;
    const { speed, angleDeg } = state.wind;
    const a = (angleDeg * Math.PI) / 180;
    const dx = Math.sin(a);
    const dy = -Math.cos(a);
    const half = (9 + Math.min(1, speed / 60) * 12) * u;
    const tipX = cx + dx * half;
    const tipY = cy + dy * half;

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.fill();
    ctx.lineWidth = 1.5 * u;
    ctx.strokeStyle = 'rgba(143,112,102,0.85)';
    ctx.stroke();

    ctx.fillStyle = '#5a4138';
    ctx.font = `700 ${9 * u}px Inter, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', cx, cy - r + 8 * u);

    ctx.strokeStyle = '#a43700';
    ctx.fillStyle = '#a43700';
    ctx.lineWidth = 3 * u;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - dx * half, cy - dy * half);
    ctx.lineTo(tipX, tipY);
    ctx.stroke();
    ctx.beginPath();
    const head = 6 * u;
    for (const off of [Math.PI * 0.8, -Math.PI * 0.8]) {
      ctx.moveTo(tipX, tipY);
      ctx.lineTo(tipX + Math.sin(a + off) * head, tipY - Math.cos(a + off) * head);
    }
    ctx.stroke();

    ctx.font = `700 ${11 * u}px Inter, sans-serif`;
    ctx.lineWidth = 3 * u;
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.fillStyle = '#191c1d';
    const label = `${Math.round(speed)} km/h`;
    ctx.strokeText(label, cx, cy + r + 12 * u);
    ctx.fillText(label, cx, cy + r + 12 * u);
    ctx.restore();
  }

  // Superposición del plan de acción: franja azul = cortafuego sugerido, puntos
  // azul claro = ruta de ataque por los flancos, círculo = punto de anclaje (talón).
  function drawPlanOverlay() {
    const plan = state.plan;
    if (!plan || !plan.ok) return;
    const cellW = canvas.width / state.gridCols;
    const cellH = canvas.height / state.gridRows;
    const pos = (i) => [(i % state.gridCols) * cellW, Math.floor(i / state.gridCols) * cellH];

    ctx.save();
    ctx.fillStyle = plan.applied ? 'rgba(37,99,235,0.18)' : 'rgba(37,99,235,0.5)';
    ctx.strokeStyle = 'rgba(30,64,175,0.9)';
    ctx.lineWidth = Math.max(1, cellW * 0.08);
    for (const i of plan.breakCells) {
      const [x, y] = pos(i);
      ctx.fillRect(x, y, cellW, cellH);
      ctx.strokeRect(x + 0.5, y + 0.5, cellW - 1, cellH - 1);
    }

    ctx.fillStyle = 'rgba(96,165,250,0.95)';
    const dot = Math.max(1.5, Math.min(cellW, cellH) * 0.18);
    for (const list of [plan.flankA, plan.flankB]) {
      for (const i of list) {
        const [x, y] = pos(i);
        ctx.beginPath();
        ctx.arc(x + cellW / 2, y + cellH / 2, dot, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.beginPath();
    ctx.arc((plan.anchor.c + 0.5) * cellW, (plan.anchor.r + 0.5) * cellH, Math.max(5, Math.min(cellW, cellH) * 0.9), 0, Math.PI * 2);
    ctx.fillStyle = '#1d4ed8';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.restore();
  }

  // --- Avance de la simulación -----------------------------------------------
  // El núcleo del modelo (Pbase × f(Viento) × f(Humedad) × f(Pendiente) + Monte
  // Carlo) vive en engine.js; aquí solo se avanza un ciclo y se actualiza la interfaz.
  function tick() {
    state.cycleCount += 1;

    // Viento variable: el proceso de ráfagas avanza el tiempo real que dura este ciclo
    const mix = vegetationMix(state.grid);
    windProcess.step(tickMinutes(state, mix, state.scaleMeters));
    state.wind = windProcess.current;
    const env = effectiveEnv();

    const { stillBurning } = stepGrid(state.grid, state.gridCols, state.gridRows, env, stepOptions());
    advanceClock(env, mix);

    // Si ya no queda ninguna celda ardiendo, detener automáticamente
    if (!stillBurning && state.running) {
      stopLoop();
      state.running = false;
      state.paused = false;
      setDeployLabel('Iniciar Simulación');
    }

    draw();
    updateStats();
  }

  // Cada ciclo equivale al tiempo que tarda el frente principal en cruzar una
  // celda (ver fireBehavior.js). Se acumula el tiempo real estimado y los
  // segundos de simulación transcurridos a la velocidad elegida.
  function advanceClock(env, mix) {
    state.simMinutes += tickMinutes(env, mix, state.scaleMeters);
    state.wallSeconds += BASE_INTERVAL_MS / state.speedMultiplier / 1000;
  }

  function formatWallSeconds(seconds) {
    const total = Math.round(seconds);
    if (total < 60) return `${total} s`;
    return `${Math.floor(total / 60)} min ${String(total % 60).padStart(2, '0')} s`;
  }

  // Tarjeta "Tiempo real estimado" del panel de Monitoreo.
  function updateTimeMetrics(burning) {
    const mix = vegetationMix(state.grid);
    const secondsPerTick = BASE_INTERVAL_MS / state.speedMultiplier / 1000;
    const minutesPerSecond = tickMinutes(state, mix, state.scaleMeters) / secondsPerTick;
    const finished = state.hasIgnited && burning === 0 && !state.running;

    setMetricText('metric-time-label', finished ? 'Duración del incendio' : 'Tiempo real estimado');
    if (!state.hasIgnited) {
      setMetricText('metric-time-value', '--');
      setMetricText('metric-time-detail', `1 s a x${state.speedMultiplier} ≈ ${formatDuration(minutesPerSecond)} reales`);
      return;
    }
    setMetricText('metric-time-value', formatDuration(state.simMinutes));
    setMetricText(
      'metric-time-detail',
      `${formatWallSeconds(state.wallSeconds)} de simulación a x${state.speedMultiplier} · 1 s ≈ ${formatDuration(minutesPerSecond)}`,
    );
  }

  // --- Control del bucle de simulación ---------------------------------------
  const BASE_INTERVAL_MS = 650;

  function startLoop() {
    stopLoop();
    state.intervalId = window.setInterval(tick, BASE_INTERVAL_MS / state.speedMultiplier);
  }

  function stopLoop() {
    if (state.intervalId) {
      window.clearInterval(state.intervalId);
      state.intervalId = null;
    }
  }

  function setDeployLabel(text) {
    const label = document.getElementById('btn-deploy-label');
    if (label) label.textContent = text;
  }

  // --- Estadísticas -----------------------------------------------------------
  function formatMetricArea(cellCount) {
    const areaM2 = cellCount * state.scaleMeters * state.scaleMeters;
    if (areaM2 >= 1e6) return `${(areaM2 / 1e6).toFixed(2)} km²`;
    if (areaM2 >= 1e4) return `${(areaM2 / 1e4).toFixed(2)} ha`;
    return `${Math.round(areaM2).toLocaleString('es-HN')} m²`;
  }

  function formatPercent(ratio) {
    const safePercent = Math.min(100, Math.max(0, ratio * 100));
    const decimals = safePercent > 0 && safePercent < 10 ? 1 : 0;
    return `${safePercent.toFixed(decimals)}%`;
  }

  function setMetricText(id, value) {
    const element = document.getElementById(id);
    if (element) element.textContent = value;
  }

  function getFireStatus({ burning, affectedCells, affectedRatio, burningRatio }) {
    if (affectedCells === 0) {
      return {
        label: 'Sin iniciar',
        detail: 'Coloca un punto de ignición',
        valueClass: 'text-on-surface-variant',
        iconClass: 'bg-surface-container-high text-on-surface-variant',
        icon: 'radio_button_unchecked',
      };
    }

    if (state.paused && burning > 0) {
      return {
        label: 'Pausado',
        detail: 'La propagación está detenida',
        valueClass: 'text-tertiary',
        iconClass: 'bg-tertiary-fixed text-tertiary',
        icon: 'pause_circle',
      };
    }

    if (burning === 0) {
      return {
        label: 'Extinguido',
        detail: `Finalizó en el ciclo ${state.cycleCount}`,
        valueClass: 'text-secondary',
        iconClass: 'bg-secondary-fixed text-secondary',
        icon: 'check_circle',
      };
    }

    if (!state.running) {
      return {
        label: 'Preparado',
        detail: 'Presiona iniciar simulación',
        valueClass: 'text-primary',
        iconClass: 'bg-primary-fixed text-primary',
        icon: 'play_circle',
      };
    }

    if (affectedRatio >= 0.5 || burningRatio >= 0.18) {
      return {
        label: 'Crítico',
        detail: 'Alta proporción del terreno comprometida',
        valueClass: 'text-error',
        iconClass: 'bg-error-container text-error',
        icon: 'warning',
      };
    }

    if (state.fireTrend === 'growing') {
      return {
        label: 'En expansión',
        detail: 'Aumentaron las celdas con fuego activo',
        valueClass: 'text-error',
        iconClass: 'bg-error-container text-error',
        icon: 'trending_up',
      };
    }

    if (state.fireTrend === 'shrinking') {
      return {
        label: 'Disminuyendo',
        detail: 'El fuego activo se está reduciendo',
        valueClass: 'text-secondary',
        iconClass: 'bg-secondary-fixed text-secondary',
        icon: 'trending_down',
      };
    }

    return {
      label: 'Estable',
      detail: 'El fuego activo mantiene un nivel similar',
      valueClass: 'text-primary',
      iconClass: 'bg-primary-fixed text-primary',
      icon: 'trending_flat',
    };
  }

  function updateStats() {
    let burning = 0;
    let burnt = 0;
    let vegetated = 0;

    for (const cell of state.grid) {
      if (isFlammable(cell.veg)) vegetated++;
      if (cell.cellState === STATE_BURNING) burning++;
      if (cell.cellState === STATE_BURNT) burnt++;
    }

    const totalCells = state.grid.length;
    const affectedCells = burning + burnt;
    const unaffectedCells = Math.max(0, totalCells - affectedCells);
    const affectedRatioTotal = totalCells > 0 ? affectedCells / totalCells : 0;
    const unaffectedRatio = totalCells > 0 ? unaffectedCells / totalCells : 0;
    const burningRatio = totalCells > 0 ? burning / totalCells : 0;

    if (affectedCells > 0) state.hasIgnited = true;

    if (state.lastStatsCycle !== state.cycleCount) {
      const difference = burning - state.previousBurningCount;
      const trendThreshold = Math.max(1, Math.ceil(state.previousBurningCount * 0.05));
      if (difference >= trendThreshold) state.fireTrend = 'growing';
      else if (difference <= -trendThreshold) state.fireTrend = 'shrinking';
      else state.fireTrend = 'stable';

      state.previousBurningCount = burning;
      state.lastStatsCycle = state.cycleCount;
    }

    const cellAreaM2 = state.scaleMeters * state.scaleMeters;
    const fireHa = (burning * cellAreaM2) / 10000;
    const fireHaEl = document.getElementById('stat-fire-ha');
    if (fireHaEl) fireHaEl.textContent = `${fireHa.toFixed(2)} Ha`;

    const affectedRatio = vegetated > 0 ? (burning + burnt) / vegetated : 0;
    const bioEl = document.getElementById('stat-biodiversity');
    if (bioEl) {
      let label = 'Baja';
      let colorClass = 'text-secondary';
      if (affectedRatio > 0.35) {
        label = 'Alta';
        colorClass = 'text-error';
      } else if (affectedRatio > 0.1) {
        label = 'Media';
        colorClass = 'text-primary';
      }
      bioEl.textContent = label;
      bioEl.className = `text-headline-sm font-headline-sm ${colorClass}`;
    }

    const windEl = document.getElementById('stat-wind');
    if (windEl) windEl.textContent = `${Math.round(state.wind.speed)} km/h ${angleToCompass(state.wind.angleDeg)}`;
    setMetricText(
      'stat-wind-detail',
      state.windVariability <= 0
        ? 'Constante'
        : `Media ${state.windSpeed} km/h ${state.windDirection} · variabilidad ${Math.round(state.windVariability * 100)} %`,
    );

    setMetricText('metric-affected-area', formatMetricArea(affectedCells));
    setMetricText('metric-affected-detail', `${formatPercent(affectedRatioTotal)} del terreno · ${affectedCells.toLocaleString('es-HN')} celdas`);
    setMetricText('metric-unaffected-area', formatMetricArea(unaffectedCells));
    setMetricText('metric-unaffected-detail', `${formatPercent(unaffectedRatio)} del terreno · ${unaffectedCells.toLocaleString('es-HN')} celdas`);
    setMetricText('metric-burning-area', formatMetricArea(burning));
    setMetricText('metric-burning-detail', `${burning.toLocaleString('es-HN')} ${burning === 1 ? 'celda activa' : 'celdas activas'}`);

    const fireStatus = getFireStatus({
      burning,
      affectedCells,
      affectedRatio: affectedRatioTotal,
      burningRatio,
    });
    const statusValue = document.getElementById('metric-fire-status');
    const statusDetail = document.getElementById('metric-fire-status-detail');
    const statusIcon = document.getElementById('metric-status-icon');
    if (statusValue) {
      statusValue.textContent = fireStatus.label;
      statusValue.className = `dynamic-result-card__value ${fireStatus.valueClass}`;
    }
    if (statusDetail) statusDetail.textContent = fireStatus.detail;
    if (statusIcon) {
      statusIcon.className = `dynamic-result-card__icon ${fireStatus.iconClass}`;
      const symbol = statusIcon.querySelector('.material-symbols-outlined');
      if (symbol) symbol.textContent = fireStatus.icon;
    }

    updateTimeMetrics(burning);
  }

  // --- Interacción con el panel de controles ----------------------------------
  const humidityInput = document.getElementById('humidity');
  const humidityValue = document.getElementById('humidity-value');
  humidityInput?.addEventListener('input', (e) => {
    state.humidity = Number(e.target.value);
    if (humidityValue) humidityValue.textContent = `${state.humidity}%`;
  });

  const temperatureInput = document.getElementById('temperature');
  const temperatureValue = document.getElementById('temperature-value');
  temperatureInput?.addEventListener('input', (e) => {
    state.temperature = Number(e.target.value);
    if (temperatureValue) temperatureValue.textContent = `${state.temperature}°`;
  });

  const windSpeedInput = document.getElementById('wind-speed');
  const windSpeedValue = document.getElementById('wind-speed-value');
  windSpeedInput?.addEventListener('input', (e) => {
    state.windSpeed = Number(e.target.value);
    if (windSpeedValue) windSpeedValue.textContent = `${state.windSpeed} km/h`;
    syncWind();
  });

  const windDirectionSelect = document.getElementById('wind-direction');
  windDirectionSelect?.addEventListener('change', (e) => {
    state.windDirection = e.target.value;
    syncWind();
  });

  // Variabilidad del viento (ráfagas y cambios de dirección)
  const windVariabilityInput = document.getElementById('wind-variability');
  const windVariabilityValue = document.getElementById('wind-variability-value');
  windVariabilityInput?.addEventListener('input', (e) => {
    const pct = Number(e.target.value);
    state.windVariability = pct / 100;
    if (windVariabilityValue) windVariabilityValue.textContent = `${pct}%`;
    syncWind();
  });

  function updateWindHint() {
    const hint = document.getElementById('wind-range-hint');
    if (!hint) return;
    if (state.windVariability <= 0) {
      hint.textContent = 'Viento constante: sin ráfagas ni cambios de dirección.';
      return;
    }
    const r = typicalRange(state.windSpeed, state.windVariability);
    hint.textContent = `Oscilará entre ~${Math.round(r.minSpeed)} y ~${Math.round(r.maxSpeed)} km/h y ±${Math.round(r.angleSpread)}° en dirección (≈90 % del tiempo).`;
  }

  // Sincroniza el proceso de viento con los controles. En reposo se muestra el viento medio;
  // con la simulación en marcha se conserva la ráfaga en curso para que no haya saltos.
  function syncWind() {
    windProcess.setMean(state.windSpeed, COMPASS_ANGLE[state.windDirection]);
    windProcess.setVariability(state.windVariability);
    if (!state.running) windProcess.reset();
    state.wind = windProcess.current;
    updateWindHint();
    updateStats();
    draw();
  }

  // Botones de tipo de vegetación (herramienta "Plantar")
  const vegButtons = Array.from(document.querySelectorAll('.veg-btn'));
  function setActiveVegButton(veg) {
    vegButtons.forEach((btn) => {
      const active = btn.dataset.veg === veg;
      btn.classList.toggle('bg-secondary-container', active);
      btn.classList.toggle('font-bold', active);
    });
  }
  vegButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.paintVeg = btn.dataset.veg;
      setActiveVegButton(state.paintVeg);
    });
  });

  // Botones de velocidad de simulación
  const speedButtons = Array.from(document.querySelectorAll('.speed-btn'));
  function setActiveSpeedButton(speed) {
    speedButtons.forEach((btn) => {
      const active = Number(btn.dataset.speed) === speed;
      btn.classList.toggle('bg-primary', active);
      btn.classList.toggle('text-on-primary', active);
      btn.classList.toggle('bg-surface-container-lowest', !active);
      btn.classList.toggle('border', !active);
      btn.classList.toggle('border-outline-variant', !active);
    });
  }
  speedButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.speedMultiplier = Number(btn.dataset.speed);
      setActiveSpeedButton(state.speedMultiplier);
      if (state.running && !state.paused) startLoop();
    });
  });

  // Botones de escala de la cuadrícula — al cambiar, se reconstruye la
  // cuadrícula con la resolución por defecto de esa escala (el usuario
  // puede luego ajustarla manualmente con el slider de "Área de Simulación").
  const scaleButtons = Array.from(document.querySelectorAll('.scale-btn'));
  function setActiveScaleButton(scale) {
    scaleButtons.forEach((btn) => {
      const active = Number(btn.dataset.scale) === scale;
      btn.classList.toggle('bg-primary', active);
      btn.classList.toggle('text-on-primary', active);
      btn.classList.toggle('bg-surface-container-lowest', !active);
    });
  }
  scaleButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const newScale = Number(btn.dataset.scale);
      if (newScale === state.scaleMeters) return;
      state.scaleMeters = newScale;
      setActiveScaleButton(state.scaleMeters);
      rebuildGridForScale(state.scaleMeters);
      updateUrbanHint();
    });
  });

  // Slider de resolución / área simulada — el área mostrada se previsualiza
  // al instante; la cuadrícula se reconstruye tras una breve pausa (debounce)
  // para no regenerar el mundo en cada píxel de arrastre del slider.
  let resolutionDebounceTimer = null;
  gridResolutionInput?.addEventListener('input', (e) => {
    const val = Number(e.target.value);
    updateAreaUI(val); // vista previa inmediata del área
    clearTimeout(resolutionDebounceTimer);
    resolutionDebounceTimer = window.setTimeout(() => rebuildGrid(val), 180);
  });

  // Slider de tamaño de pincel — aplica a Plantar, Ignición y Relieve
  const brushSizeInput = document.getElementById('brush-size');
  const brushSizeValue = document.getElementById('brush-size-value');
  brushSizeInput?.addEventListener('input', (e) => {
    state.brushSize = Number(e.target.value);
    if (brushSizeValue) brushSizeValue.textContent = String(state.brushSize);
  });

  // Botones de dirección del pincel de Relieve (Elevar / Bajar)
  const terrainDirButtons = Array.from(document.querySelectorAll('.terrain-dir-btn'));
  function setActiveTerrainDirButton(dir) {
    terrainDirButtons.forEach((btn) => {
      const active = btn.dataset.terrainDir === dir;
      btn.classList.toggle('bg-primary', active);
      btn.classList.toggle('text-on-primary', active);
      btn.classList.toggle('text-on-surface-variant', !active);
    });
  }
  terrainDirButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.terrainDirection = btn.dataset.terrainDir;
      setActiveTerrainDirButton(state.terrainDirection);
    });
  });

  // Botones de modo de herramienta (Plantar / Ignición / Relieve)
  const modeButtons = Array.from(document.querySelectorAll('.mode-btn'));
  const terrainDirWrapper = document.getElementById('terrain-direction-buttons');
  function setActiveModeButton(mode) {
    modeButtons.forEach((btn) => {
      const active = btn.dataset.mode === mode;
      btn.classList.toggle('text-primary', active);
      btn.classList.toggle('font-bold', active);
      btn.classList.toggle('bg-primary-fixed', active);
      btn.classList.toggle('text-on-surface-variant', !active);
    });
    if (terrainDirWrapper) {
      terrainDirWrapper.classList.toggle('hidden', mode !== 'relieve');
      terrainDirWrapper.classList.toggle('flex', mode === 'relieve');
    }
  }
  modeButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mode = btn.dataset.mode;
      setActiveModeButton(state.mode);
    });
  });

  // --- Botones principales: Deploy / Pausar / Reiniciar -----------------------
  const deployBtn = document.getElementById('btn-deploy');
  deployBtn?.addEventListener('click', () => {
    if (state.running && !state.paused) return; // ya corriendo
    state.running = true;
    state.paused = false;
    startLoop();
    setDeployLabel('Simulando…');
    setControlsOpen(false);
    updateStats();
  });

  const pauseBtn = document.getElementById('btn-pause');
  pauseBtn?.addEventListener('click', () => {
    if (!state.running) return;
    if (state.paused) {
      state.paused = false;
      startLoop();
      pauseBtn.textContent = 'PAUSAR';
      setDeployLabel('Simulando…');
    } else {
      state.paused = true;
      stopLoop();
      pauseBtn.textContent = 'REANUDAR';
      setDeployLabel('Pausado');
    }
    updateStats();
  });

  const resetBtn = document.getElementById('btn-reset');
  resetBtn?.addEventListener('click', () => {
    stopLoop();
    state.running = false;
    state.paused = false;
    resetSimulationProgress();
    state.grid = createInitialGrid(state.gridCols, state.gridRows);
    if (pauseBtn) pauseBtn.textContent = 'PAUSAR';
    setDeployLabel('Iniciar Simulación');
    draw();
    updateStats();
  });

  // --- Interacción con la cuadrícula (pintar / ignición / relieve) ------------
  function cellFromEvent(evt) {
    const rect = canvas.getBoundingClientRect();
    const x = evt.clientX - rect.left;
    const y = evt.clientY - rect.top;
    const col = Math.floor((x / rect.width) * state.gridCols);
    const row = Math.floor((y / rect.height) * state.gridRows);
    if (!inBounds(row, col)) return null;
    return { row, col };
  }

  // Aplica la herramienta activa a UNA celda (sin redibujar) — usado como
  // paso interno del pincel, que puede tocar varias celdas a la vez.
  function applySingleCellTool(row, col) {
    const cell = state.grid[idx(row, col)];
    if (state.mode === 'plant') {
      if (cell.cellState === STATE_UNBURNED) {
        cell.veg = state.paintVeg;
      }
    } else if (state.mode === 'ignite') {
      if (cell.cellState === STATE_UNBURNED && isFlammable(cell.veg)) {
        cell.cellState = STATE_BURNING;
        cell.burnTicks = 0;
      }
    } else if (state.mode === 'relieve') {
      const delta = state.terrainDirection === 'down' ? -TERRAIN_STEP : TERRAIN_STEP;
      cell.elevation = Math.min(1, Math.max(0, cell.elevation + delta));
    } else if (state.mode === 'break') {
      // Cortafuego: franja de suelo desnudo, sin combustible
      if (cell.cellState === STATE_UNBURNED) cell.veg = 'empty';
    } else if (state.mode === 'extinguish') {
      // Apagar: ataque directo sobre celdas en llamas
      if (cell.cellState === STATE_BURNING) cell.cellState = STATE_BURNT;
    }
  }

  // Aplica la herramienta activa dentro de un pincel circular centrado en
  // (centerRow, centerCol), cuyo radio depende de state.brushSize.
  function applyToolAt(centerRow, centerCol) {
    const radius = state.brushSize - 1;
    const radiusSq = radius * radius + 0.5; // margen para un contorno circular más agradable
    for (let dr = -radius; dr <= radius; dr++) {
      for (let dc = -radius; dc <= radius; dc++) {
        if (dr * dr + dc * dc > radiusSq) continue;
        const r = centerRow + dr;
        const c = centerCol + dc;
        if (!inBounds(r, c)) continue;
        applySingleCellTool(r, c);
      }
    }
    draw();
    updateStats();
  }

  const coordEl = document.getElementById('stat-coord');
  let lastCoordLabel = 'CELDA: [--, --]';

  // Pointer Events permite usar la cuadrícula tanto con ratón como con tacto
  // y lápiz, manteniendo el mismo cálculo de coordenadas en todos los equipos.
  canvas.addEventListener('pointerdown', (evt) => {
    if (evt.pointerType === 'mouse' && evt.button !== 0) return;
    const c = cellFromEvent(evt);
    if (!c) return;

    evt.preventDefault();
    canvas.setPointerCapture?.(evt.pointerId);
    state.isDrawing = true;
    applyToolAt(c.row, c.col);
  });

  canvas.addEventListener('pointermove', (evt) => {
    const c = cellFromEvent(evt);
    if (coordEl && c) {
      const nextCoordLabel = `CELDA: [${c.row}, ${c.col}]`;
      // Evita modificar el DOM en cada píxel recorrido cuando el puntero
      // continúa dentro de la misma celda.
      if (nextCoordLabel !== lastCoordLabel) {
        coordEl.textContent = nextCoordLabel;
        lastCoordLabel = nextCoordLabel;
      }
    }
    if (state.isDrawing && c) {
      evt.preventDefault();
      applyToolAt(c.row, c.col);
    }
  });

  function finishDrawing(evt) {
    state.isDrawing = false;
    if (evt?.pointerId !== undefined && canvas.hasPointerCapture?.(evt.pointerId)) {
      canvas.releasePointerCapture(evt.pointerId);
    }
  }

  canvas.addEventListener('pointerup', finishDrawing);
  canvas.addEventListener('pointercancel', finishDrawing);
  canvas.addEventListener('pointerleave', () => {
    if (!state.isDrawing && coordEl && lastCoordLabel !== 'CELDA: [--, --]') {
      lastCoordLabel = 'CELDA: [--, --]';
      coordEl.textContent = lastCoordLabel;
    }
  });

  // ==========================================================================
  // V2 — Mapa real, clima real y relieve real
  // ==========================================================================
  const MAP_DEFAULT_CENTER = { lat: 14.0723, lon: -87.1921 }; // Honduras (centro por defecto del mapa)
  const mapContainer = document.getElementById('real-map');
  const realPanel = document.getElementById('real-data-panel');
  const realStatus = document.getElementById('real-status');
  const geoLabel = document.getElementById('geo-label');
  const placeInput = document.getElementById('place-input');

  const STATUS_TONES = { neutral: 'text-on-surface-variant', ok: 'text-secondary', error: 'text-error' };
  function setRealStatus(text, tone = 'neutral') {
    if (!realStatus) return;
    realStatus.textContent = text;
    realStatus.className = `text-body-sm leading-relaxed ${STATUS_TONES[tone] || STATUS_TONES.neutral}`;
  }

  const mapCtl = mapContainer
    ? createMapController({
        container: mapContainer,
        initialCenter: MAP_DEFAULT_CENTER,
        getSideMeters: () => state.gridCols * state.scaleMeters,
        onCenterChange: (lat, lon) => {
          state.geo = { lat, lon };
          if (geoLabel) geoLabel.textContent = `Centro: ${lat.toFixed(4)}, ${lon.toFixed(4)}`;
        },
      })
    : null;

  // El mapa se crea al abrir el panel por primera vez (necesita un contenedor visible).
  realPanel?.addEventListener('toggle', () => {
    if (!realPanel.open || !mapCtl) return;
    requestAnimationFrame(() => {
      mapCtl.init();
      mapCtl.invalidate();
    });
  });

  function requireGeo() {
    if (state.geo) return state.geo;
    setRealStatus('Primero elige el centro: haz clic en el mapa, busca un lugar o usa tu ubicación.', 'error');
    return null;
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  // Cambia un control del panel y dispara su evento para reutilizar los manejadores existentes.
  function setControl(id, value, eventName = 'input') {
    const el = document.getElementById(id);
    if (!el) return;
    el.value = String(value);
    el.dispatchEvent(new Event(eventName, { bubbles: true }));
  }

  async function searchPlace() {
    const query = placeInput?.value.trim();
    if (!query || !mapCtl) return;
    setRealStatus('Buscando lugar…');
    try {
      const hit = await geocode(query);
      if (!hit) {
        setRealStatus('No se encontró ese lugar. Prueba con otro nombre.', 'error');
        return;
      }
      mapCtl.init();
      mapCtl.setCenter(hit.lat, hit.lon);
      setRealStatus(`Centro movido a ${hit.name}. Ahora puedes cargar clima y relieve reales.`, 'ok');
    } catch (err) {
      console.error(err);
      setRealStatus('No se pudo buscar el lugar. Revisa tu conexión e inténtalo de nuevo.', 'error');
    }
  }

  function useMyLocation() {
    if (!navigator.geolocation || !mapCtl) {
      setRealStatus('Tu navegador no permite obtener la ubicación.', 'error');
      return;
    }
    setRealStatus('Solicitando tu ubicación…');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        mapCtl.init();
        mapCtl.setCenter(pos.coords.latitude, pos.coords.longitude);
        setRealStatus('Centro movido a tu ubicación actual.', 'ok');
      },
      () => setRealStatus('No se concedió el permiso de ubicación.', 'error'),
      { timeout: 10000 },
    );
  }

  async function importWeather() {
    const geo = requireGeo();
    if (!geo) return;
    setRealStatus('Consultando clima real…');
    try {
      const w = await fetchWeather(geo.lat, geo.lon);
      state.forecast = w.hourly;
      const c = w.current;
      setControl('humidity', Math.round(clamp(c.humidity, 0, 100)));
      setControl('temperature', Math.round(clamp(c.temperature, -10, 50)));
      setControl('wind-speed', Math.round(clamp(c.windSpeed, 0, 120)));
      const dir = windToSimDirection(c.windFromDeg);
      setControl('wind-direction', dir, 'change');
      if (Number.isFinite(c.windGustKmh)) {
        setControl('wind-variability', Math.round(variabilityFromGusts(c.windSpeed, c.windGustKmh) * 100));
      }
      setRealStatus(
        `Clima real (${String(c.time).replace('T', ' ')}): ${c.temperature} °C, ${c.humidity}% HR, viento de ${Math.round(c.windSpeed)} km/h${Number.isFinite(c.windGustKmh) ? ` con ráfagas de hasta ${Math.round(c.windGustKmh)} km/h` : ''} desde ${Math.round(c.windFromDeg)}°, es decir, sopla hacia ${dir}. Se cargó también el pronóstico de las próximas horas para el plan de acción.`,
        'ok',
      );
    } catch (err) {
      console.error(err);
      setRealStatus('No se pudo obtener el clima real. Revisa tu conexión e inténtalo de nuevo.', 'error');
    }
  }

  async function importRelief() {
    const geo = requireGeo();
    if (!geo) return;
    const sideMeters = state.gridCols * state.scaleMeters;
    setRealStatus('Descargando relieve real…');
    try {
      const res = await fetchElevationGrid({
        lat: geo.lat,
        lon: geo.lon,
        sideMeters,
        cols: state.gridCols,
        rows: state.gridRows,
      });
      if (res.values.length !== state.grid.length || sideMeters !== state.gridCols * state.scaleMeters) {
        setRealStatus('El área cambió durante la descarga; inténtalo de nuevo.', 'error');
        return;
      }
      state.realRelief = { cols: state.gridCols, rows: state.gridRows, sideMeters, values: res.values };
      for (let i = 0; i < state.grid.length; i++) state.grid[i].elevation = res.values[i];
      draw();
      const note =
        sideMeters < 500
          ? ' Aviso: a esta escala el relieve disponible (resolución ~90 m) es casi plano; usa una escala mayor para ver más detalle.'
          : '';
      setRealStatus(
        `Relieve real importado: ${Math.round(res.minM)}–${Math.round(res.maxM)} m de altitud (desnivel de ${Math.round(res.rangeM)} m).${note}`,
        'ok',
      );
    } catch (err) {
      console.error(err);
      setRealStatus('No se pudo descargar el relieve real. Revisa tu conexión e inténtalo de nuevo.', 'error');
    }
  }

  function randomRelief() {
    state.realRelief = null;
    const elevations = generateElevationGrid(state.gridCols, state.gridRows);
    for (let i = 0; i < state.grid.length; i++) state.grid[i].elevation = elevations[i];
    draw();
    setRealStatus('Relieve aleatorio restaurado.');
  }

  document.getElementById('btn-place-search')?.addEventListener('click', searchPlace);
  placeInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      searchPlace();
    }
  });
  document.getElementById('btn-use-location')?.addEventListener('click', useMyLocation);
  document.getElementById('btn-import-weather')?.addEventListener('click', importWeather);
  document.getElementById('btn-import-relief')?.addEventListener('click', importRelief);
  document.getElementById('btn-random-relief')?.addEventListener('click', randomRelief);

  // ==========================================================================
  // V2 — Copiar la zona del mapa: relieve + vegetación + construcciones
  // ==========================================================================
  const zoneForest = document.getElementById('zone-forest');
  const zoneDry = document.getElementById('zone-dry');
  const zoneOsm = document.getElementById('zone-osm');
  const zoneProxy = document.getElementById('zone-proxy');
  const btnCopyZone = document.getElementById('btn-copy-zone');
  let zoneBusy = false;

  function zoneOptions() {
    const proxy = (zoneProxy?.value || '').trim().replace(/\/+$/, '');
    return {
      forest: zoneForest?.value || 'pino',
      detectDry: zoneDry ? zoneDry.checked !== false : true,
      useOsm: zoneOsm ? zoneOsm.checked !== false : true,
      bases: proxy
        ? { worldcover: `${proxy}/terrascope`, esri: `${proxy}/esri`, overpassEndpoints: [`${proxy}/overpass/api/interpreter`] }
        : {},
    };
  }

  async function copyZone() {
    if (zoneBusy) return;
    const geo = requireGeo();
    if (!geo) return;
    zoneBusy = true;
    if (btnCopyZone) btnCopyZone.disabled = true;
    const cols = state.gridCols;
    const rows = state.gridRows;
    const scale = state.scaleMeters;
    const sideMeters = cols * scale;
    setRealStatus('Copiando la zona del mapa… (puede tardar unos segundos)');
    try {
      const [zoneRes, reliefRes] = await Promise.allSettled([
        copyZoneFromMap({ lat: geo.lat, lon: geo.lon, cols, rows, scaleMeters: scale, options: zoneOptions(), deps: { loadRgba, fetchJson } }),
        fetchElevationGrid({ lat: geo.lat, lon: geo.lon, sideMeters, cols, rows }),
      ]);
      if (state.gridCols !== cols || state.gridRows !== rows || state.scaleMeters !== scale) {
        setRealStatus('El área cambió mientras se copiaba la zona; vuelve a intentarlo.', 'error');
        return;
      }

      const lines = [];
      let applied = false;
      if (zoneRes.status === 'fulfilled') {
        const z = zoneRes.value;
        for (let i = 0; i < state.grid.length; i++) {
          const cell = state.grid[i];
          if (z.veg[i]) cell.veg = z.veg[i]; // null = sin datos: se conserva lo que había
          cell.cellState = STATE_UNBURNED;
          cell.burnTicks = 0;
        }
        state.realZone = { cols, rows, sideMeters, veg: state.grid.map((c) => c.veg) };
        applied = true;
        lines.push(`Zona copiada (${sideMeters} m de lado): ${summaryText(z)}.`);
        if (z.problems.length > 0) lines.push(`Avisos: ${z.problems.join(' ')}`);
      } else {
        lines.push(`No se pudo copiar la vegetación: ${zoneRes.reason.message}`);
      }
      if (reliefRes.status === 'fulfilled') {
        const res = reliefRes.value;
        state.realRelief = { cols, rows, sideMeters, values: res.values };
        for (let i = 0; i < state.grid.length; i++) state.grid[i].elevation = res.values[i];
        applied = true;
        lines.push(`Relieve real: ${Math.round(res.minM)}–${Math.round(res.maxM)} m (desnivel de ${Math.round(res.rangeM)} m).`);
        if (sideMeters < 500) lines.push('A esta escala el relieve disponible (~90 m de resolución) es casi plano.');
      } else {
        lines.push('No se pudo descargar el relieve real.');
      }

      if (applied) {
        // El mundo cambió: se detiene la simulación y se limpia el fuego, el reloj y el plan
        stopLoop();
        state.running = false;
        state.paused = false;
        resetSimulationProgress();
        if (pauseBtn) pauseBtn.textContent = 'PAUSAR';
        setDeployLabel('Iniciar Simulación');
        draw();
        updateStats();
      }
      setRealStatus(lines.join(' '), zoneRes.status === 'fulfilled' ? 'ok' : 'error');
    } finally {
      zoneBusy = false;
      if (btnCopyZone) btnCopyZone.disabled = false;
    }
  }
  btnCopyZone?.addEventListener('click', copyZone);

  // ==========================================================================
  // V2 — Plan de acción para brigadas
  // ==========================================================================
  const planOutput = document.getElementById('plan-output');
  const planOutlook = document.getElementById('plan-outlook');
  const planEval = document.getElementById('plan-eval');
  const planResponseInput = document.getElementById('plan-response');
  const planResponseValue = document.getElementById('plan-response-value');
  const btnPlanGenerate = document.getElementById('btn-plan-generate');
  const btnPlanApply = document.getElementById('btn-plan-apply');
  const btnPlanEvaluate = document.getElementById('btn-plan-evaluate');
  const btnPlanClear = document.getElementById('btn-plan-clear');

  const PLAN_TONES = {
    ok: 'text-secondary',
    warn: 'text-primary',
    danger: 'text-error',
    critical: 'text-error',
    info: 'text-primary',
    neutral: 'text-on-surface-variant',
  };
  const BAR_COLORS = { ok: '#2a6b2c', warn: '#c99a2e', danger: '#cd4700', critical: '#ba1a1a' };

  // Las filas se construyen con DOM + textContent (sin innerHTML) por seguridad.
  function renderPlanRows(rows) {
    if (!planOutput) return;
    planOutput.replaceChildren(
      ...rows.map((row) => {
        const wrap = document.createElement('div');
        wrap.className = 'flex gap-3';
        const icon = document.createElement('span');
        icon.className = `material-symbols-outlined mt-0.5 shrink-0 ${PLAN_TONES[row.tone] || PLAN_TONES.neutral}`;
        icon.textContent = row.icon;
        icon.setAttribute('aria-hidden', 'true');
        const body = document.createElement('div');
        body.className = 'min-w-0';
        const title = document.createElement('p');
        title.className = 'font-bold text-on-surface';
        title.textContent = row.title;
        const text = document.createElement('p');
        text.className = 'text-body-sm text-on-surface-variant leading-relaxed';
        text.textContent = row.text;
        body.append(title, text);
        wrap.append(icon, body);
        return wrap;
      }),
    );
  }

  // Barras por hora con la propagación esperada (pronóstico real).
  function renderOutlook(outlook) {
    if (!planOutlook) return;
    if (!outlook) {
      planOutlook.replaceChildren();
      planOutlook.classList.add('hidden');
      return;
    }
    const maxRos = Math.max(...outlook.rows.map((r) => r.rosKmH), 0.001);
    const title = document.createElement('p');
    title.className = 'mb-2 text-label-md font-label-md uppercase tracking-wider text-outline';
    title.textContent = 'Propagación esperada por hora (próximas 24 h)';
    const bars = document.createElement('div');
    bars.className = 'flex h-24 items-end gap-[2px]';
    outlook.rows.forEach((r, i) => {
      const col = document.createElement('div');
      col.className = 'flex h-full min-w-0 flex-1 flex-col items-center justify-end';
      col.title = `${r.label} · ${r.rosKmH.toFixed(2)} km/h · llama ${r.flameM.toFixed(1)} m`;
      const bar = document.createElement('div');
      bar.className = 'w-full rounded-t-sm';
      bar.style.height = `${Math.max(4, (r.rosKmH / maxRos) * 100)}%`;
      bar.style.background = BAR_COLORS[classifyFlame(r.flameM).tone];
      const tick = document.createElement('span');
      tick.className = 'mt-1 h-3 text-[9px] leading-3 text-on-surface-variant';
      tick.textContent = i % 3 === 0 ? r.label.slice(0, 2) : '';
      col.append(bar, tick);
      bars.append(col);
    });
    planOutlook.replaceChildren(title, bars);
    planOutlook.classList.remove('hidden');
  }

  function setPlanButtons() {
    const plan = state.plan;
    const hasPlan = Boolean(plan && plan.ok);
    if (btnPlanApply) btnPlanApply.disabled = !(hasPlan && !plan.applied && plan.breakCells.length > 0);
    if (btnPlanEvaluate) btnPlanEvaluate.disabled = !(hasPlan && !plan.applied && plan.breakCells.length > 0);
    if (btnPlanClear) btnPlanClear.disabled = !hasPlan;
  }

  function clearPlanUI() {
    planOutput?.replaceChildren();
    if (planOutput) {
      const hint = document.createElement('p');
      hint.className = 'text-body-sm text-on-surface-variant';
      hint.textContent = 'Coloca un punto de ignición, deja que el fuego avance un poco y pulsa "Generar plan".';
      planOutput.append(hint);
    }
    renderOutlook(null);
    if (planEval) planEval.textContent = '';
    setPlanButtons();
  }

  function generatePlan() {
    const plan = buildActionPlan({
      grid: state.grid,
      cols: state.gridCols,
      rows: state.gridRows,
      env: state,
      scaleMeters: state.scaleMeters,
      responseMin: state.responseMin,
      forecast: state.forecast,
    });
    state.plan = plan.ok ? plan : null;
    renderPlanRows(describePlan(plan, state.scaleMeters));
    renderOutlook(plan.ok ? plan.outlook : null);
    if (planEval) planEval.textContent = '';
    setPlanButtons();
    draw();
  }

  function applyPlanBreak() {
    const plan = state.plan;
    if (!plan || !plan.ok || plan.applied) return;
    let changed = 0;
    for (const i of plan.breakCells) {
      const cell = state.grid[i];
      if (cell.cellState === STATE_UNBURNED && isFlammable(cell.veg)) {
        cell.veg = 'empty';
        changed += 1;
      }
    }
    plan.applied = true;
    setPlanButtons();
    if (planEval) {
      planEval.textContent = `Cortafuego aplicado: ${changed} celdas sin combustible. Presiona "Iniciar simulación" para ver cómo responde el fuego.`;
    }
    draw();
    updateStats();
  }

  async function evaluateCurrentPlan() {
    const plan = state.plan;
    if (!plan || !plan.ok || !planEval) return;
    [btnPlanGenerate, btnPlanApply, btnPlanEvaluate].forEach((b) => b && (b.disabled = true));
    planEval.textContent = 'Simulando… 0 %';
    try {
      const runs = 30;
      const res = await evaluatePlan({
        grid: state.grid,
        cols: state.gridCols,
        rows: state.gridRows,
        env: state,
        scaleMeters: state.scaleMeters,
        plan,
        runs,
        stepOpts: stepOptions(),
        onProgress: (p) => {
          planEval.textContent = `Simulando… ${Math.round(p * 100)} %`;
        },
      });
      const count = (pct) => Math.round((pct * runs) / 100);
      const lines = [`Zona protegida: ${res.zoneHa.toFixed(1)} ha (todo lo que queda detrás de la línea).`];
      if (res.base.reachedPct === 0) {
        lines.push('En estas condiciones el fuego se apaga solo antes de llegar a esa zona: el cortafuego no es necesario.');
      } else {
        lines.push(`Sin cortafuego: el fuego llega en ~${formatDuration(res.base.meanMinutes)} (${count(res.base.reachedPct)} de ${runs} simulaciones).`);
        lines.push(
          res.plan.reachedPct === 0
            ? `Con cortafuego: no llega en ninguna de las ${runs} simulaciones.`
            : `Con cortafuego: llega en ~${formatDuration(res.plan.meanMinutes)} (${count(res.plan.reachedPct)} de ${runs} simulaciones).`,
        );
        if (res.gainMinutes !== null) lines.push(`Tiempo ganado para evacuar y atacar los flancos: ~${formatDuration(res.gainMinutes)}.`);
      }
      lines.push('Mide cuánto retrasa el cortafuego al fuego; no modela la supresión directa de las brigadas sobre los flancos.');
      planEval.textContent = lines.join('\n');
    } catch (err) {
      console.error(err);
      planEval.textContent = 'No se pudo completar la evaluación.';
    } finally {
      if (btnPlanGenerate) btnPlanGenerate.disabled = false;
      setPlanButtons();
    }
  }

  planResponseInput?.addEventListener('input', (e) => {
    state.responseMin = Number(e.target.value);
    if (planResponseValue) planResponseValue.textContent = `${state.responseMin} min`;
  });
  btnPlanGenerate?.addEventListener('click', generatePlan);
  btnPlanApply?.addEventListener('click', applyPlanBreak);
  btnPlanEvaluate?.addEventListener('click', evaluateCurrentPlan);
  btnPlanClear?.addEventListener('click', () => {
    state.plan = null;
    clearPlanUI();
    draw();
  });

  // ==========================================================================
  // V2 — Modo urbano y más tipos de vegetación
  // ==========================================================================
  const urbanToggle = document.getElementById('urban-mode');
  const urbanHint = document.getElementById('urban-hint');

  function updateUrbanHint() {
    if (!urbanHint) return;
    if (!state.urbanMode) {
      urbanHint.textContent = 'Desactivado: el fuego solo se propaga entre celdas vecinas.';
      return;
    }
    const opts = stepOptions();
    const parts = [];
    parts.push(opts.radiation ? 'radiación entre fachadas a través de calles de 1 celda' : 'sin radiación (requiere celdas de 20 m o menos)');
    parts.push(opts.spotting ? 'pavesas que el viento lanza por delante del frente' : 'sin pavesas (requiere celdas de 100 m o menos)');
    urbanHint.textContent = `Activo: ${parts.join(' y ')}.`;
  }

  urbanToggle?.addEventListener('change', () => {
    state.urbanMode = urbanToggle.checked;
    updateUrbanHint();
  });

  // Genera una ciudad esquemática (calles, viviendas, edificios, parques y un anillo de vegetación).
  function generateCity() {
    state.realZone = null; // la ciudad generada reemplaza a una zona copiada (Reiniciar ya no la restaura)
    // Una ciudad solo tiene sentido con celdas pequeñas: si la escala es mayor, se pasa a 10 m.
    if (state.scaleMeters > 10) {
      const btn = scaleButtons.find((b) => Number(b.dataset.scale) === 10);
      btn?.click();
    } else {
      rebuildGrid(state.gridCols); // detiene la simulación y crea una cuadrícula nueva
    }
    const vegs = generateUrbanGrid(state.gridCols, state.gridRows);
    for (let i = 0; i < state.grid.length; i++) state.grid[i].veg = vegs[i];
    // Se guarda como la zona vigente: Reiniciar restaura la ciudad en vez de volver a vegetación aleatoria
    state.realZone = { cols: state.gridCols, rows: state.gridRows, sideMeters: state.gridCols * state.scaleMeters, veg: vegs.slice() };
    if (urbanToggle && !urbanToggle.checked) {
      urbanToggle.checked = true;
      urbanToggle.dispatchEvent(new Event('change', { bubbles: true }));
    }
    draw();
    updateStats();
  }
  document.getElementById('btn-generate-city')?.addEventListener('click', generateCity);

  // --- Inicialización ----------------------------------------------------------
  setActiveVegButton(state.paintVeg);
  setActiveSpeedButton(state.speedMultiplier);
  setActiveScaleButton(state.scaleMeters);
  setActiveModeButton(state.mode);
  setActiveTerrainDirButton(state.terrainDirection);
  if (brushSizeValue) brushSizeValue.textContent = String(state.brushSize);
  if (gridResolutionInput) gridResolutionInput.value = String(state.gridCols);

  clearPlanUI();
  updateWindHint();
  updateUrbanHint();
  state.grid = createInitialGrid(state.gridCols, state.gridRows);
  updateAreaUI(state.gridCols);
  resizeCanvas();
  updateStats();
});
