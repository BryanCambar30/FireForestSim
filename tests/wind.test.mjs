import assert from 'node:assert/strict';
import { WindProcess, windSigmas, typicalRange, angleToCompass, COMPASS_ANGLE } from '../src/scripts/wind.js';
import { windFactor } from '../src/scripts/engine.js';

function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const std = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };
const corr1 = (a) => {
  const m = mean(a); let num = 0, den = 0;
  for (let i = 1; i < a.length; i++) num += (a[i] - m) * (a[i - 1] - m);
  for (const x of a) den += (x - m) ** 2;
  return num / den;
};

// --- Estadística: 40 km/h con variabilidad 60 % => σ = 6 km/h, ~90 % del tiempo entre 30 y 50 km/h
{
  const w = new WindProcess({ meanSpeed: 40, meanAngleDeg: 45, variability: 0.6, rng: seeded(42) });
  const speeds = []; const angles = [];
  for (let i = 0; i < 30000; i++) { const c = w.step(10); speeds.push(c.speed); angles.push(c.angleDeg); }
  assert.ok(Math.abs(mean(speeds) - 40) < 0.4, `media velocidad ${mean(speeds)}`);
  assert.ok(Math.abs(std(speeds) - 6) < 0.5, `σ velocidad ${std(speeds)}`);
  const inside = speeds.filter((v) => v >= 30 && v <= 50).length / speeds.length;
  assert.ok(inside > 0.86 && inside < 0.94, `fracción en [30,50] = ${inside}`);
  // Los ángulos son circulares: se mide la desviación respecto a la media en (-180, 180],
  // no el promedio de valores envueltos (p. ej. -1° guardado como 359° sesgaría la media).
  const devs = angles.map((a) => ((a - 45 + 540) % 360) - 180);
  assert.ok(Math.abs(mean(devs)) < 1, `sesgo de dirección ${mean(devs)}`);
  assert.ok(Math.abs(std(devs) - 18) < 1.5, `σ dirección ${std(devs)}`);
  console.log(`  40 km/h @60 %: media ${mean(speeds).toFixed(1)}, σ ${std(speeds).toFixed(1)}, ${(inside * 100).toFixed(0)} % del tiempo entre 30 y 50 km/h; dirección 45° ± ${std(devs).toFixed(0)}°`);
}

// --- Memoria: dt pequeño => correlacionado (ráfagas); dt grande => independiente
{
  const ser = (dt) => { const w = new WindProcess({ meanSpeed: 40, variability: 0.6, rng: seeded(7) }); return Array.from({ length: 20000 }, () => w.step(dt).speed); };
  const cShort = corr1(ser(5));      // φ = e^-0.5 ≈ 0.61
  const cLong = corr1(ser(600));     // ≈ 0
  assert.ok(Math.abs(cShort - Math.exp(-0.5)) < 0.04, `autocorrelación dt=5: ${cShort}`);
  assert.ok(Math.abs(cLong) < 0.04, `autocorrelación dt=600: ${cLong}`);
}

// --- Variabilidad 0 = viento constante (comportamiento de la v1)
{
  const w = new WindProcess({ meanSpeed: 25, meanAngleDeg: 90, variability: 0, rng: seeded(1) });
  for (let i = 0; i < 50; i++) { const c = w.step(7); assert.equal(c.speed, 25); assert.equal(c.angleDeg, 90); }
}

// --- Límites: nunca negativo, ángulo siempre en [0,360), pasa por el norte sin romperse
{
  const w = new WindProcess({ meanSpeed: 2, meanAngleDeg: 3, variability: 1, rng: seeded(99) });
  let crossed = false;
  for (let i = 0; i < 20000; i++) {
    const c = w.step(10);
    assert.ok(c.speed >= 0 && c.speed <= 150);
    assert.ok(c.angleDeg >= 0 && c.angleDeg < 360);
    if (c.angleDeg > 300) crossed = true;
  }
  assert.ok(crossed, 'la dirección debe poder cruzar el norte (360° -> 0°)');
}

// --- setMean / reset
{
  const w = new WindProcess({ meanSpeed: 10, meanAngleDeg: 0, variability: 0.8, rng: seeded(3) });
  for (let i = 0; i < 20; i++) w.step(10);
  w.setMean(60, 180); w.reset();
  assert.deepEqual(w.current, { speed: 60, angleDeg: 180 });
}

// --- Rango típico mostrado al usuario
{
  const r = typicalRange(40, 0.6);
  assert.ok(Math.abs(r.minSpeed - 30.1) < 0.2 && Math.abs(r.maxSpeed - 49.9) < 0.2, JSON.stringify(r));
  assert.ok(Math.abs(r.angleSpread - 29.7) < 0.2);
  assert.equal(windSigmas(40, 0).speed, 0);
}

// --- Brújula
assert.equal(angleToCompass(0), 'N'); assert.equal(angleToCompass(359), 'N');
assert.equal(angleToCompass(22), 'N'); assert.equal(angleToCompass(23), 'NE');
assert.equal(angleToCompass(225), 'SO'); assert.equal(angleToCompass(-45), 'NO');
for (const [k, v] of Object.entries(COMPASS_ANGLE)) assert.equal(angleToCompass(v), k);

// --- Motor: el ángulo continuo reproduce exactamente los octantes y es continuo entre ellos
{
  const base = { humidity: 40, temperature: 30, windSpeed: 30 };
  const toward = [[-1, 0], [-1, 1], [0, 1], [1, 1], [1, 0], [1, -1], [0, -1], [-1, -1]];
  for (const [dir, angle] of Object.entries(COMPASS_ANGLE)) {
    for (const [dr, dc] of toward) {
      const a = windFactor({ ...base, windDirection: dir }, 0, 0, dr, dc);
      const b = windFactor({ ...base, windDirection: 'N', windAngleDeg: angle }, 0, 0, dr, dc);
      assert.ok(Math.abs(a - b) < 1e-12, `${dir}/${dr},${dc}: ${a} vs ${b}`);
    }
  }
  // Vecino hacia el norte: el factor cae al girar el viento de 0° a 180°
  const f = (deg) => windFactor({ ...base, windDirection: 'N', windAngleDeg: deg }, 0, 0, -1, 0);
  const seq = [0, 22.5, 45, 90, 135, 180].map(f);
  for (let i = 1; i < seq.length; i++) assert.ok(seq[i] < seq[i - 1], `no monótono: ${seq}`);
}
console.log('OK wind');
