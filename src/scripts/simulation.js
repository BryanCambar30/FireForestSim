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
// ============================================================================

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
  const BURN_DURATION = 3; // nº de "ticks" que una celda permanece ardiendo antes de convertirse en ceniza
  const TERRAIN_STEP = 0.06; // cuánto sube/baja la elevación de una celda por cada aplicación del pincel de Relieve

  // Estados posibles de una celda
  const STATE_UNBURNED = 0;
  const STATE_BURNING = 1;
  const STATE_BURNT = 2;

  // Tipos de vegetación y su inflamabilidad relativa base (0-1) — esto es Pbase
  const VEG = {
    empty: { flammability: 0, color: '#e1e3e4' },
    seca: { flammability: 0.55, color: '#c99a2e' }, // amarillo/dorado — vegetación seca
    viva: { flammability: 0.22, color: '#2a6b2c' }, // verde — vegetación viva
    muerta: { flammability: 0.6, color: '#6b5b4d' }, // pardo — vegetación muerta
    humeda: { flammability: 0.05, color: '#0c5216' }, // verde oscuro — vegetación húmeda
  };
  const COLOR_BURNING_A = '#ff6a2c';
  const COLOR_BURNING_B = '#a43700';
  const COLOR_BURNT = '#3a3532';

  // Vectores de dirección del viento (fila, columna). fila+ = hacia el sur, col+ = hacia el este.
  const WIND_VECTORS = {
    N: [-1, 0],
    NE: [-1, 1],
    E: [0, 1],
    SE: [1, 1],
    S: [1, 0],
    SO: [1, -1],
    O: [0, -1],
    NO: [-1, -1],
  };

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
  };

  function resetSimulationProgress() {
    state.cycleCount = 0;
    state.previousBurningCount = 0;
    state.lastStatsCycle = -1;
    state.fireTrend = 'stable';
    state.hasIgnited = false;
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
    const elevations = generateElevationGrid(cols, rows);
    const cells = new Array(cols * rows);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const i = row * cols + col;
        cells[i] = {
          veg: randomVegType(),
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
  }

  // --- Lógica de propagación del fuego --------------------------------------
  // f(Humedad): la humedad relativa reduce la susceptibilidad del combustible.
  function humidityFactor() {
    return 1 - (state.humidity / 100) * 0.85;
  }

  // Complemento de f(Humedad): el balance hídrico también depende de la
  // temperatura ambiente (a mayor temperatura, mayor facilidad de ignición).
  function temperatureFactor() {
    // Mapea -10..50°C a un multiplicador aproximado de 0.4..1.6
    const t = Math.min(50, Math.max(-10, state.temperature));
    return 0.4 + ((t + 10) / 60) * 1.2;
  }

  // f(Viento): si el vector del viento sopla desde la celda en llamas hacia
  // la celda candidata, la probabilidad crece EXPONENCIALMENTE con la
  // velocidad del viento; si sopla en contra, la reduce de igual forma.
  function windFactor(rowFrom, colFrom, rowTo, colTo) {
    const [wr, wc] = WIND_VECTORS[state.windDirection];
    const wlen = Math.hypot(wr, wc) || 1;
    const wux = wc / wlen;
    const wuy = wr / wlen;

    const dr = rowTo - rowFrom;
    const dc = colTo - colFrom;
    const dlen = Math.hypot(dr, dc) || 1;
    const dux = dc / dlen;
    const duy = dr / dlen;

    const alignment = wux * dux + wuy * duy; // -1 (contra el viento) a 1 (a favor del viento)
    const intensity = state.windSpeed / 40;
    const factor = Math.exp(alignment * intensity); // crecimiento/decrecimiento exponencial
    return Math.min(4, Math.max(0.12, factor));
  }

  // f(Pendiente): las celdas ubicadas en una cota superior respecto a la
  // celda vecina en llamas multiplican su probabilidad de ignición (el fuego
  // asciende de forma acelerada por convección); cuesta abajo, la atenúan.
  function slopeFactor(elevFrom, elevTo) {
    const diff = elevTo - elevFrom; // positivo = la celda candidata está cuesta arriba
    const raw = diff >= 0 ? 1 + diff * 6 : 1 + diff * 2.5;
    return Math.min(3, Math.max(0.4, raw));
  }

  // Ptotal = Pbase × f(Viento) × f(Humedad) × f(Pendiente)
  function ignitionProbability(veg, elevFrom, elevTo, rowFrom, colFrom, rowTo, colTo) {
    const base = VEG[veg].flammability; // Pbase
    if (base <= 0) return 0;
    const pClimate = humidityFactor() * temperatureFactor(); // f(Humedad)
    const pWind = windFactor(rowFrom, colFrom, rowTo, colTo); // f(Viento)
    const pSlope = slopeFactor(elevFrom, elevTo); // f(Pendiente)
    const p = base * pClimate * pWind * pSlope;
    return Math.min(0.95, Math.max(0, p));
  }

  const NEIGHBOR_OFFSETS = [
    [-1, -1], [-1, 0], [-1, 1],
    [0, -1], [0, 1],
    [1, -1], [1, 0], [1, 1],
  ];

  function tick() {
    state.cycleCount += 1;
    const toIgnite = [];
    const toBurnOut = [];

    for (let row = 0; row < state.gridRows; row++) {
      for (let col = 0; col < state.gridCols; col++) {
        const cell = state.grid[idx(row, col)];
        if (cell.cellState !== STATE_BURNING) continue;

        // Intentar propagar a vecinos
        for (const [dr, dc] of NEIGHBOR_OFFSETS) {
          const nr = row + dr;
          const nc = col + dc;
          if (!inBounds(nr, nc)) continue;
          const neighborIdx = idx(nr, nc);
          const neighbor = state.grid[neighborIdx];
          if (neighbor.cellState !== STATE_UNBURNED || neighbor.veg === 'empty') continue;

          const p = ignitionProbability(neighbor.veg, cell.elevation, neighbor.elevation, row, col, nr, nc);

          // Método de Monte Carlo: R ~ U[0,1); la celda se enciende si R < Ptotal
          const R = Math.random();
          if (R < p) {
            toIgnite.push(neighborIdx);
          }
        }

        cell.burnTicks += 1;
        if (cell.burnTicks >= BURN_DURATION) {
          toBurnOut.push(idx(row, col));
        }
      }
    }

    for (const i of toIgnite) {
      const cell = state.grid[i];
      if (cell.cellState === STATE_UNBURNED) {
        cell.cellState = STATE_BURNING;
        cell.burnTicks = 0;
      }
    }
    for (const i of toBurnOut) {
      state.grid[i].cellState = STATE_BURNT;
    }

    // Si ya no queda ninguna celda ardiendo, detener automáticamente
    const stillBurning = state.grid.some((c) => c.cellState === STATE_BURNING);
    if (!stillBurning && state.running) {
      stopLoop();
      state.running = false;
      state.paused = false;
      setDeployLabel('Iniciar Simulación');
    }

    draw();
    updateStats();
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
      if (cell.veg !== 'empty') vegetated++;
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
    if (windEl) windEl.textContent = `${state.windSpeed} km/h ${state.windDirection}`;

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
    updateStats();
  });

  const windDirectionSelect = document.getElementById('wind-direction');
  windDirectionSelect?.addEventListener('change', (e) => {
    state.windDirection = e.target.value;
    updateStats();
  });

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
      if (cell.cellState === STATE_UNBURNED && cell.veg !== 'empty') {
        cell.cellState = STATE_BURNING;
        cell.burnTicks = 0;
      }
    } else if (state.mode === 'relieve') {
      const delta = state.terrainDirection === 'down' ? -TERRAIN_STEP : TERRAIN_STEP;
      cell.elevation = Math.min(1, Math.max(0, cell.elevation + delta));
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

  // --- Inicialización ----------------------------------------------------------
  setActiveVegButton(state.paintVeg);
  setActiveSpeedButton(state.speedMultiplier);
  setActiveScaleButton(state.scaleMeters);
  setActiveModeButton(state.mode);
  setActiveTerrainDirButton(state.terrainDirection);
  if (brushSizeValue) brushSizeValue.textContent = String(state.brushSize);
  if (gridResolutionInput) gridResolutionInput.value = String(state.gridCols);

  state.grid = createInitialGrid(state.gridCols, state.gridRows);
  updateAreaUI(state.gridCols);
  resizeCanvas();
  updateStats();
});
