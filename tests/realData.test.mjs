import assert from 'node:assert/strict';
import { windToSimDirection, bilinearResample, normalizeElevation, fetchWeather, fetchElevationGrid, geocode, variabilityFromGusts } from '../src/scripts/realData.js';

// Viento meteorológico (DESDE) -> dirección del simulador (HACIA)
assert.equal(windToSimDirection(0), 'S');     // viento del norte empuja hacia el sur
assert.equal(windToSimDirection(180), 'N');   // viento del sur empuja hacia el norte
assert.equal(windToSimDirection(225), 'NE');  // viento del suroeste empuja hacia el noreste
assert.equal(windToSimDirection(90), 'O');    // viento del este empuja hacia el oeste
assert.equal(windToSimDirection(270), 'E');
assert.equal(windToSimDirection(45), 'SO');
assert.equal(windToSimDirection(360), 'S');
assert.equal(windToSimDirection(-90), 'E'); // -90° == 270° -> hacia el este
assert.equal(windToSimDirection(337), 'SE');  // 337° desde NNO -> hacia SSE -> redondea a SE

// Remuestreo: una rampa lineal de oeste a este se conserva
const src = new Float32Array(4 * 4);
for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) src[r * 4 + c] = c * 10;
const out = bilinearResample(src, 4, 12, 12);
for (let r = 0; r < 12; r++) for (let c = 1; c < 12; c++) assert.ok(out[r * 12 + c] >= out[r * 12 + c - 1] - 1e-6);
assert.ok(out[0] >= 0 && out[11] <= 30);
// Malla constante -> constante
const flat = bilinearResample(new Float32Array(9).fill(5), 3, 20, 20);
assert.ok(flat.every((v) => Math.abs(v - 5) < 1e-6));

// Normalización: terreno plano NO se exagera; montaña sí usa todo el rango
const almostFlat = normalizeElevation([1000, 1001, 1002, 1001.5]);
assert.ok(Math.max(...almostFlat.values) < 0.05, 'terreno plano debe quedar casi en 0');
const mountain = normalizeElevation([500, 900, 1300]);
assert.equal(Math.min(...mountain.values), 0);
assert.ok(Math.abs(Math.max(...mountain.values) - 1) < 1e-6);
assert.equal(mountain.rangeM, 800);

// ---- Clientes HTTP con fetch simulado (forma de respuesta de Open-Meteo) ----
const calls = [];
globalThis.fetch = async (url) => {
  calls.push(url);
  const u = new URL(url);
  if (u.hostname === 'api.open-meteo.com' && u.pathname === '/v1/forecast') {
    const times = [];
    for (let h = 0; h < 72; h++) times.push(`2026-11-${String(23 + Math.floor(h / 24))}T${String(h % 24).padStart(2, '0')}:00`);
    const mk = (f) => times.map((_, i) => f(i));
    return { ok: true, json: async () => ({
      current: { time: '2026-11-23T14:15', temperature_2m: 31, relative_humidity_2m: 38, wind_speed_10m: 14, wind_direction_10m: 225, wind_gusts_10m: 30 },
      hourly: { time: times, temperature_2m: mk((i) => 20 + (i % 24)), relative_humidity_2m: mk(() => 50), wind_speed_10m: mk(() => 10), wind_direction_10m: mk(() => 90), wind_gusts_10m: mk(() => 20) },
    }) };
  }
  if (u.pathname === '/v1/elevation') {
    const n = u.searchParams.get('latitude').split(',').length;
    assert.ok(n <= 100, 'máximo 100 coordenadas por consulta');
    return { ok: true, json: async () => ({ elevation: Array.from({ length: n }, (_, i) => 600 + i) }) };
  }
  if (u.hostname === 'geocoding-api.open-meteo.com') {
    return { ok: true, json: async () => ({ results: [{ name: 'Tegucigalpa', admin1: 'Francisco Morazán', country: 'Honduras', latitude: 14.0723, longitude: -87.1921 }] }) };
  }
  return { ok: false, status: 404 };
};

const w = await fetchWeather(14.07, -87.19);
assert.equal(w.current.temperature, 31);
assert.equal(w.hourly[0].time, '2026-11-23T14:00', 'el pronóstico debe iniciar en la hora actual');
assert.ok(w.hourly.length >= 24);
assert.ok(calls.at(-1).includes('wind_speed_unit=kmh'));
assert.ok(calls.at(-1).includes('wind_gusts_10m'), 'debe pedir las ráfagas');
assert.equal(w.current.windGustKmh, 30);
assert.equal(w.hourly[0].windGustKmh, 20);

const g = await fetchElevationGrid({ lat: 14.07, lon: -87.19, sideMeters: 5000, cols: 48, rows: 48 });
assert.equal(g.values.length, 48 * 48);
assert.ok(calls.filter((c) => c.includes('/v1/elevation')).length === 6, '24×24=576 puntos => 6 consultas');
const geo = await geocode('Tegucigalpa');
assert.equal(geo.name, 'Tegucigalpa, Francisco Morazán, Honduras');

// Cuadrícula pequeña: no pide más puntos de los necesarios
calls.length = 0;
const small = await fetchElevationGrid({ lat: 14, lon: -87, sideMeters: 100, cols: 6, rows: 6 });
assert.equal(small.values.length, 36);
assert.equal(calls.length, 1);

// Variabilidad a partir de ráfagas: consistente con σ = media × 0.25 × variabilidad (ráfaga ≈ media + 2.5σ)
assert.ok(Math.abs(variabilityFromGusts(40, 55) - 0.6) < 1e-9);   // 40 km/h con ráfagas de 55 => 60 %
assert.equal(variabilityFromGusts(10, 60), 1);                    // acotado a 1
assert.equal(variabilityFromGusts(40, 40), 0.2);                  // sin ráfaga: mínimo 20 %
assert.equal(variabilityFromGusts(0, 20), 0.6);                   // sin viento medio: valor por defecto
assert.equal(variabilityFromGusts(20, undefined), 0.6);

console.log('OK realData');
