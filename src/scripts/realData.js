// ============================================================================
// FireForestSim — datos reales (sin claves de API)
//
//  - Clima actual y pronóstico horario: Open-Meteo (https://open-meteo.com)
//  - Relieve (elevación):               Open-Meteo Elevation API (DEM ~90 m)
//  - Búsqueda de lugares:               Open-Meteo Geocoding API
//
// Todas permiten uso desde el navegador (CORS) para proyectos no comerciales.
// ============================================================================

const WEATHER_URL = 'https://api.open-meteo.com/v1/forecast';
const ELEVATION_URL = 'https://api.open-meteo.com/v1/elevation';
const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';

const SIM_DIRECTIONS = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];

// Open-Meteo (y toda la meteorología) da la dirección DESDE la que sopla el
// viento (0° = viene del norte). El simulador usa la dirección HACIA la que
// sopla (hacia donde empuja el fuego), así que se invierte 180° y se redondea
// al octante más cercano.
export function windToSimDirection(fromDegrees) {
  const toward = (((fromDegrees + 180) % 360) + 360) % 360;
  return SIM_DIRECTIONS[Math.round(toward / 45) % 8];
}

// Variabilidad del simulador (0..1) a partir de las ráfagas reportadas. Con el modelo de
// viento (σ = media × 0.25 × variabilidad) una ráfaga máxima ronda media + 2.5σ, así que:
//     variabilidad = (ráfaga − media) / (0.625 × media)
// Se acota a [0.2, 1]: el viento real nunca es perfectamente constante.
export function variabilityFromGusts(meanKmH, gustKmH) {
  if (!(meanKmH > 0) || !Number.isFinite(gustKmH)) return 0.6;
  const level = (gustKmH - meanKmH) / (0.625 * meanKmH);
  return Math.min(1, Math.max(0.2, level));
}

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

// Busca un lugar por nombre. Devuelve { lat, lon, name } o null.
export async function geocode(query) {
  const url = `${GEOCODING_URL}?name=${encodeURIComponent(query)}&count=1&language=es&format=json`;
  const data = await getJson(url);
  const hit = data.results && data.results[0];
  if (!hit) return null;
  const name = [hit.name, hit.admin1, hit.country].filter(Boolean).join(', ');
  return { lat: hit.latitude, lon: hit.longitude, name };
}

// Clima actual + pronóstico de las próximas horas.
// Devuelve { current: {...}, hourly: [{ time, temperature, humidity, windSpeed, windFromDeg }] }
export async function fetchWeather(lat, lon) {
  const vars = 'temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m';
  const url =
    `${WEATHER_URL}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&current=${vars}&hourly=${vars}&forecast_days=3&wind_speed_unit=kmh&timezone=auto`;
  const data = await getJson(url);

  const c = data.current;
  if (!c) throw new Error('Respuesta sin datos actuales');
  const current = {
    time: c.time,
    temperature: c.temperature_2m,
    humidity: c.relative_humidity_2m,
    windSpeed: c.wind_speed_10m,
    windFromDeg: c.wind_direction_10m,
    windGustKmh: c.wind_gusts_10m,
  };

  const h = data.hourly;
  const hourly = [];
  if (h && Array.isArray(h.time)) {
    // Primera hora cuyo sello es >= a la hora actual (mismo huso horario que `current`)
    const nowHour = String(c.time).slice(0, 13);
    let start = h.time.findIndex((t) => String(t).slice(0, 13) >= nowHour);
    if (start < 0) start = 0;
    for (let i = start; i < h.time.length; i++) {
      hourly.push({
        time: h.time[i],
        temperature: h.temperature_2m[i],
        humidity: h.relative_humidity_2m[i],
        windSpeed: h.wind_speed_10m[i],
        windFromDeg: h.wind_direction_10m[i],
        windGustKmh: h.wind_gusts_10m ? h.wind_gusts_10m[i] : undefined,
      });
    }
  }
  return { current, hourly };
}

// Remuestreo bilineal de una malla srcSize×srcSize (fila 0 = norte) a cols×rows.
export function bilinearResample(src, srcSize, cols, rows) {
  const out = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    const fy = Math.min(srcSize - 1, Math.max(0, ((r + 0.5) / rows) * srcSize - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(srcSize - 1, y0 + 1);
    const ty = fy - y0;
    for (let c = 0; c < cols; c++) {
      const fx = Math.min(srcSize - 1, Math.max(0, ((c + 0.5) / cols) * srcSize - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(srcSize - 1, x0 + 1);
      const tx = fx - x0;
      const top = src[y0 * srcSize + x0] * (1 - tx) + src[y0 * srcSize + x1] * tx;
      const bottom = src[y1 * srcSize + x0] * (1 - tx) + src[y1 * srcSize + x1] * tx;
      out[r * cols + c] = top * (1 - ty) + bottom * ty;
    }
  }
  return out;
}

// Normaliza elevaciones reales (m) a 0..1 para el factor f(Pendiente).
// El denominador nunca baja de 100 m: un terreno casi plano (p. ej. 2 m de
// desnivel) NO debe exagerarse hasta parecer una montaña.
export function normalizeElevation(valuesM, minRangeM = 100) {
  let min = Infinity;
  let max = -Infinity;
  for (const v of valuesM) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const range = max - min;
  const denom = Math.max(range, minRangeM);
  const values = new Float32Array(valuesM.length);
  for (let i = 0; i < valuesM.length; i++) values[i] = (valuesM[i] - min) / denom;
  return { values, minM: min, maxM: max, rangeM: range };
}

// Descarga la elevación del cuadrado de `sideMeters` centrado en (lat, lon) y la
// remuestrea a cols×rows. Muestrea una malla de hasta 24×24 puntos (≤ 6 consultas).
export async function fetchElevationGrid({ lat, lon, sideMeters, cols, rows }) {
  const size = Math.max(2, Math.min(24, cols, rows));
  const dLat = sideMeters / 111320;
  const dLon = sideMeters / (111320 * Math.cos((lat * Math.PI) / 180));

  const lats = [];
  const lons = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      lats.push(lat + dLat / 2 - ((r + 0.5) / size) * dLat); // fila 0 = norte
      lons.push(lon - dLon / 2 + ((c + 0.5) / size) * dLon); // col 0 = oeste
    }
  }

  const chunkSize = 100; // límite de la API por consulta
  const jobs = [];
  for (let i = 0; i < lats.length; i += chunkSize) {
    const la = lats.slice(i, i + chunkSize).map((v) => v.toFixed(5)).join(',');
    const lo = lons.slice(i, i + chunkSize).map((v) => v.toFixed(5)).join(',');
    jobs.push(getJson(`${ELEVATION_URL}?latitude=${la}&longitude=${lo}`));
  }
  const results = await Promise.all(jobs);
  const elevations = results.flatMap((r) => r.elevation);
  if (elevations.length !== lats.length || elevations.some((v) => !Number.isFinite(v))) {
    throw new Error('Respuesta de elevación incompleta');
  }

  const resampled = bilinearResample(elevations, size, cols, rows);
  return normalizeElevation(resampled);
}
