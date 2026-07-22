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
// ============================================================================

document.addEventListener('DOMContentLoaded', () => {
  const canvas = document.getElementById('sim-canvas');
  if (!canvas) return; // Seguridad: si esta página no tiene canvas, no hacer nada.
  const ctx = canvas.getContext('2d');

  // --- Configuración de la cuadrícula -------------------------------------
  // La "escala" (1m / 10m / 100m / 1km) define cuántos metros representa
  // cada celda del Autómata Celular. Por eso, al cambiar de escala, cambia
  // también la resolución (nº de celdas) que se dibuja en el canvas: una
  // escala fina (1m) usa muchas celdas pequeñas; una escala gruesa (1km)
  // usa pocas celdas, cada una mucho más grande.
  const GRID_RESOLUTION_BY_SCALE = { 1: 80, 10: 48, 100: 30, 1000: 16 };
  const BURN_DURATION = 3; // nº de "ticks" que una celda permanece ardiendo antes de convertirse en ceniza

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
    mode: 'ignite', // 'plant' | 'ignite'
    running: false,
    paused: false,
    isDrawing: false,
    intervalId: null,
  };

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

  // Reconstruye la cuadrícula completa (vegetación + relieve) para una
  // escala dada, ajustando la resolución visible del canvas.
  function rebuildGridForScale(scaleMeters) {
    const resolution = GRID_RESOLUTION_BY_SCALE[scaleMeters] || 48;
    state.gridCols = resolution;
    state.gridRows = resolution;
    state.grid = createInitialGrid(state.gridCols, state.gridRows);
  }

  rebuildGridForScale(state.scaleMeters);

  // --- Canvas: tamaño responsivo -------------------------------------------
  function resizeCanvas() {
    const wrapper = canvas.parentElement;
    const size = Math.min(wrapper.clientWidth, wrapper.clientHeight) || wrapper.clientWidth;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(size * dpr));
    canvas.height = Math.max(1, Math.floor(size * dpr));
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    draw();
  }

  window.addEventListener('resize', resizeCanvas);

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
        // Esto hace visible el factor topográfico f(Pendiente) del modelo.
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

    draw();
    updateStats();

    // Si ya no queda ninguna celda ardiendo, detener automáticamente
    const stillBurning = state.grid.some((c) => c.cellState === STATE_BURNING);
    if (!stillBurning && state.running) {
      stopLoop();
      setDeployLabel('Deploy Simulation');
    }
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
  function updateStats() {
    let burning = 0;
    let burnt = 0;
    let vegetated = 0;

    for (const cell of state.grid) {
      if (cell.veg !== 'empty') vegetated++;
      if (cell.cellState === STATE_BURNING) burning++;
      if (cell.cellState === STATE_BURNT) burnt++;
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
  // cuadrícula con la resolución correspondiente, por lo que el tamaño de
  // los cuadrantes dibujados en el canvas cambia visiblemente.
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

      stopLoop();
      state.running = false;
      state.paused = false;
      if (pauseBtn) pauseBtn.textContent = 'PAUSAR';
      setDeployLabel('Deploy Simulation');

      rebuildGridForScale(state.scaleMeters);
      draw();
      updateStats();
    });
  });

  // Botones de modo de herramienta (Plantar / Ignición)
  const modeButtons = Array.from(document.querySelectorAll('.mode-btn'));
  function setActiveModeButton(mode) {
    modeButtons.forEach((btn) => {
      const active = btn.dataset.mode === mode;
      btn.classList.toggle('text-primary', active);
      btn.classList.toggle('font-bold', active);
      btn.classList.toggle('text-on-surface-variant', !active);
    });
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
  });

  const resetBtn = document.getElementById('btn-reset');
  resetBtn?.addEventListener('click', () => {
    stopLoop();
    state.running = false;
    state.paused = false;
    state.grid = createInitialGrid(state.gridCols, state.gridRows);
    if (pauseBtn) pauseBtn.textContent = 'PAUSAR';
    setDeployLabel('Deploy Simulation');
    draw();
    updateStats();
  });

  // --- Interacción con la cuadrícula (pintar / ignición) ----------------------
  function cellFromEvent(evt) {
    const rect = canvas.getBoundingClientRect();
    const x = evt.clientX - rect.left;
    const y = evt.clientY - rect.top;
    const col = Math.floor((x / rect.width) * state.gridCols);
    const row = Math.floor((y / rect.height) * state.gridRows);
    if (!inBounds(row, col)) return null;
    return { row, col };
  }

  function applyToolAt(row, col) {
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
    }
    draw();
    updateStats();
  }

  const coordEl = document.getElementById('stat-coord');

  canvas.addEventListener('mousedown', (evt) => {
    const c = cellFromEvent(evt);
    if (!c) return;
    state.isDrawing = true;
    applyToolAt(c.row, c.col);
  });

  canvas.addEventListener('mousemove', (evt) => {
    const c = cellFromEvent(evt);
    if (coordEl && c) coordEl.textContent = `CELDA: [${c.row}, ${c.col}]`;
    if (state.isDrawing && c) applyToolAt(c.row, c.col);
  });

  window.addEventListener('mouseup', () => {
    state.isDrawing = false;
  });

  canvas.addEventListener('mouseleave', () => {
    if (coordEl) coordEl.textContent = 'CELDA: [--, --]';
  });

  // --- Inicialización ----------------------------------------------------------
  setActiveVegButton(state.paintVeg);
  setActiveSpeedButton(state.speedMultiplier);
  setActiveScaleButton(state.scaleMeters);
  setActiveModeButton(state.mode);
  resizeCanvas();
  updateStats();
});
