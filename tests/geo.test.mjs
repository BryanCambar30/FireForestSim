import assert from 'node:assert/strict';
import { boundsAround, bboxAround } from '../src/scripts/geo.js';

const [[s, w], [n, e]] = boundsAround(14, -87, 10000);
assert.ok(Math.abs((n - s) * 111320 - 10000) < 1, 'alto = 10 km');
assert.ok(Math.abs((e - w) * 111320 * Math.cos((14 * Math.PI) / 180) - 10000) < 1, 'ancho = 10 km a esa latitud');
const bb = bboxAround(14, -87, 10000);
assert.deepEqual(Object.keys(bb), ['west', 'south', 'east', 'north']);
assert.ok(bb.west < -87 && bb.east > -87 && bb.south < 14 && bb.north > 14);
console.log('OK geo');
