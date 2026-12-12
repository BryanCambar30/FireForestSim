import assert from 'node:assert/strict';
import {
  ffdi, spreadRateKmH, flameLengthM, classifyFlame, tickMinutes, formatDuration, hourlyOutlook, meanFuelLoad,
} from '../src/scripts/fireBehavior.js';

const forestMix = { seca: 0, muerta: 0, viva: 1, humeda: 0 };
const dryMix = { seca: 0.5, muerta: 0.5, viva: 0, humeda: 0 };

// FFDI de referencia: T=28, H=45, V=15, D=6 -> ~5.8 (verificado a mano)
assert.ok(Math.abs(ffdi({ temperature: 28, humidity: 45, windSpeed: 15 }, 6) - 5.8) < 0.1);

// Monotonía: más viento / calor / sequedad => más rápido
const mild = { temperature: 25, humidity: 60, windSpeed: 10 };
const severe = { temperature: 38, humidity: 20, windSpeed: 40 };
assert.ok(spreadRateKmH(severe, dryMix) > spreadRateKmH(mild, dryMix) * 10);
assert.ok(spreadRateKmH(mild, dryMix) > spreadRateKmH(mild, forestMix));

// Condiciones severas (38 °C, 20 % HR, 40 km/h) -> llama 2.4–3.4 m: solo ataque indirecto
const rosSevere = spreadRateKmH(severe, dryMix);
const flameSevere = flameLengthM(rosSevere, meanFuelLoad(dryMix));
assert.ok(flameSevere >= 2.4 && flameSevere < 3.4, `llama severa=${flameSevere}`);
assert.equal(classifyFlame(flameSevere).level, 3);
// Condiciones extremas (42 °C, 10 % HR, 60 km/h) -> no atacar el frente
const extreme = { temperature: 42, humidity: 10, windSpeed: 60 };
const flameExtreme = flameLengthM(spreadRateKmH(extreme, dryMix), meanFuelLoad(dryMix));
assert.ok(flameExtreme > 3.4, `llama extrema=${flameExtreme}`);
assert.equal(classifyFlame(flameExtreme).level, 4);
// Condiciones suaves -> ataque directo posible
const flameMild = flameLengthM(spreadRateKmH(mild, forestMix), meanFuelLoad(forestMix));
assert.ok(flameMild < 1.2, `llama suave=${flameMild}`);
assert.equal(classifyFlame(0.8).level, 1);
assert.equal(classifyFlame(1.8).level, 2);
assert.equal(classifyFlame(3.0).level, 3);

// Piso de ROS: clima extremo húmedo no produce ciclos infinitos
const wet = { temperature: -10, humidity: 100, windSpeed: 0 };
assert.ok(Number.isFinite(tickMinutes(wet, forestMix, 1000)));

// Ejemplo del usuario: ciclos -> horas reales
const env = { temperature: 28, humidity: 45, windSpeed: 15 };
const tick = tickMinutes(env, forestMix, 10); // celdas de 10 m
console.log(`  1 ciclo a 10 m con clima por defecto = ${formatDuration(tick)} reales (ROS ${(spreadRateKmH(env, forestMix) * 1000).toFixed(0)} m/h)`);
assert.ok(tick > 1 && tick < 60);

// Formato
assert.equal(formatDuration(0), '0 min');
assert.equal(formatDuration(0.4), '< 1 min');
assert.equal(formatDuration(45), '45 min');
assert.equal(formatDuration(220), '3 h 40 min');
assert.equal(formatDuration(180), '3 h');
assert.equal(formatDuration(3000), '2 d 2 h');
assert.equal(formatDuration(NaN), '--');

// Perspectiva horaria: noche húmeda y fría vs tarde seca y ventosa
const forecast = [];
for (let h = 0; h < 24; h++) {
  const day = Math.sin(((h - 9) / 24) * 2 * Math.PI) > 0; // más caliente y seco 9–21 h
  forecast.push({
    time: `2026-11-23T${String(h).padStart(2, '0')}:00`,
    temperature: day ? 34 : 20,
    humidity: day ? 25 : 80,
    windSpeed: day ? 30 : 8,
  });
}
const outlook = hourlyOutlook(forecast, dryMix);
assert.equal(outlook.rows.length, 24);
assert.ok(outlook.best.meanRosKmH < outlook.worst.meanRosKmH);
assert.ok(Number(outlook.best.start.slice(0, 2)) < 9 || Number(outlook.best.start.slice(0, 2)) >= 21);
assert.equal(hourlyOutlook([], dryMix), null);

console.log('OK fireBehavior');
