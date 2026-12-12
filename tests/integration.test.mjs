// Smoke test de integración: ejecuta simulation.js completo contra un DOM simulado
// construido desde simulador.astro (ids/clases/data-* reales), con Leaflet y fetch simulados.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register('./hooks.mjs', import.meta.url);

// ------------------------------------------------------------------ DOM simulado
const html = readFileSync(new URL('../src/pages/simulador.astro', import.meta.url), 'utf8');

class FakeEl {
  constructor(tag, attrs = {}) {
    this.tag = tag; this.attrs = attrs; this.id = attrs.id || '';
    this._classes = new Set((attrs.class || '').split(/\s+/).filter(Boolean));
    this.classList = {
      toggle: (c, force) => { const on = force === undefined ? !this._classes.has(c) : force; on ? this._classes.add(c) : this._classes.delete(c); return on; },
      add: (...c) => c.forEach((x) => this._classes.add(x)),
      remove: (...c) => c.forEach((x) => this._classes.delete(x)),
      contains: (c) => this._classes.has(c),
    };
    this.dataset = {};
    for (const [k, v] of Object.entries(attrs)) {
      if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = v;
    }
    this.value = attrs.value ?? ''; this.disabled = 'disabled' in attrs; this.open = false; this.inert = false;
    this.style = {}; this.children = []; this._text = ''; this.listeners = {};
    this.width = 300; this.height = 150;
  }
  get className() { return [...this._classes].join(' '); }
  set className(v) { this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join('\n') : this._text; }
  set textContent(v) { this._text = String(v); this.children = []; }
  addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
  dispatchEvent(evt) {
    // Event real de Node tiene `target` de solo lectura: se entrega una copia simple con target.
    const e = { type: evt.type, bubbles: evt.bubbles, target: this, preventDefault() {} };
    for (const k of Object.keys(evt)) if (k !== 'target') e[k] = evt[k];
    (this.listeners[evt.type] || []).forEach((fn) => fn(e));
    return true;
  }
  click() { this.dispatchEvent({ type: 'click', preventDefault() {} }); }
  setAttribute(k, v) { this.attrs[k] = v; } getAttribute(k) { return this.attrs[k]; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 800 }; }
  getContext() { return ctx; }
  querySelector() { return new FakeEl('span'); }
  append(...c) { this.children.push(...c); } replaceChildren(...c) { this.children = c; this._text = ''; }
  setPointerCapture() {} hasPointerCapture() { return false; } releasePointerCapture() {}
}

const fills = new Set();
const ctx = new Proxy({}, {
  get: (t, p) => (p in t ? t[p] : () => {}),
  set: (t, p, v) => { if (p === 'fillStyle') fills.add(v); t[p] = v; return true; },
});

let lastBitmap = null;
ctx.drawImage = (bmp) => { lastBitmap = bmp; };
ctx.getImageData = () => ({ data: lastBitmap.pixels, width: lastBitmap.width, height: lastBitmap.height });
globalThis.createImageBitmap = async (blob) => ({ width: blob.width, height: blob.height, pixels: blob.pixels, close() {} });

const els = [];
for (const m of html.matchAll(/<([a-zA-Z][\w-]*)((?:\s[^>]*?)?)\/?>/g)) {
  const attrs = {};
  for (const a of m[2].matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) attrs[a[1]] = a[2] ?? '';
  els.push(new FakeEl(m[1], attrs));
}
const byId = Object.fromEntries(els.filter((e) => e.id).map((e) => [e.id, e]));
const $ = (id) => { assert.ok(byId[id], `falta #${id}`); return byId[id]; };

const docListeners = {};
globalThis.document = {
  getElementById: (id) => byId[id] || null,
  querySelectorAll: (sel) => els.filter((e) => e.classList.contains(sel.slice(1))),
  createElement: (tag) => new FakeEl(tag),
  addEventListener: (t, fn) => { (docListeners[t] ||= []).push(fn); },
  body: new FakeEl('body'),
};
const intervals = []; // { fn, ms, cleared }: el bucle de simulación
globalThis.window = {
  matchMedia: () => ({ matches: true, addEventListener() {} }),
  addEventListener() {}, devicePixelRatio: 1,
  setInterval: (fn, ms) => { intervals.push({ fn, ms, cleared: false }); return intervals.length; },
  clearInterval: (id) => { if (intervals[id - 1]) intervals[id - 1].cleared = true; },
  setTimeout, clearTimeout,
};
globalThis.requestAnimationFrame = (cb) => { cb(); return 1; };
globalThis.cancelAnimationFrame = () => {};
Object.defineProperty(globalThis, 'navigator', { value: { geolocation: null }, configurable: true });

// fetch simulado (forma de respuesta de Open-Meteo)
const zoneSim = { mode: 'ok', calls: [] }; // mode: 'ok' | 'wc-down' | 'all-down'
const WC = { forest: [0, 100, 0], built: [250, 0, 0], shrub: [255, 187, 34] };
const paintPixels = (W, H, colorAt) => {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data.set([...colorAt(x / W, y / H), 255], (y * W + x) * 4);
  return data;
};
globalThis.fetch = async (url) => {
  const u = new URL(url);
  if (u.hostname === 'services.terrascope.be' || u.hostname === 'server.arcgisonline.com' || u.hostname.startsWith('overpass')) {
    const kind = u.hostname.startsWith('services') ? 'wc' : u.hostname.startsWith('server') ? 'esri' : 'osm';
    zoneSim.calls.push(kind);
    if (zoneSim.mode === 'all-down' || (zoneSim.mode === 'wc-down' && kind === 'wc')) throw new TypeError('Failed to fetch');
    if (kind === 'osm') {
      const m = u.searchParams.get('data').match(/way\["building"\]\(([-0-9.]+),([-0-9.]+),([-0-9.]+),([-0-9.]+)\)/);
      const [south, west, north, east] = m.slice(1).map(Number);
      const lat = (f) => north - f * (north - south), lon = (f) => west + f * (east - west);
      return { ok: true, status: 200, json: async () => ({ elements: [
        { type: 'way', tags: { highway: 'residential' }, geometry: [{ lat: lat(0.52), lon: lon(0.5) }, { lat: lat(0.52), lon: lon(1) }] },
      ] }) };
    }
    const [W, H] = kind === 'wc' ? [u.searchParams.get('WIDTH'), u.searchParams.get('HEIGHT')].map(Number) : u.searchParams.get('size').split(',').map(Number);
    const pixels = kind === 'wc'
      ? paintPixels(W, H, (fx, fy) => (fx < 0.5 ? WC.forest : fy < 0.7 ? WC.built : WC.shrub))
      : paintPixels(W, H, (fx, fy) => (fx > 0.1 && fx < 0.25 && fy > 0.1 && fy < 0.25 ? [190, 170, 110] : fx < 0.5 ? [40, 80, 40] : [150, 150, 150]));
    return { ok: true, status: 200, blob: async () => ({ type: kind === 'wc' ? 'image/png' : 'image/jpeg', pixels, width: W, height: H }) };
  }
  if (u.pathname === '/v1/forecast') {
    const times = Array.from({ length: 72 }, (_, h) => `2026-11-${23 + Math.floor(h / 24)}T${String(h % 24).padStart(2, '0')}:00`);
    const day = (i) => i % 24 >= 10 && i % 24 <= 18;
    return { ok: true, json: async () => ({
      current: { time: '2026-11-23T14:15', temperature_2m: 31.4, relative_humidity_2m: 38, wind_speed_10m: 14.2, wind_direction_10m: 225, wind_gusts_10m: 20 },
      hourly: { time: times,
        temperature_2m: times.map((_, i) => (day(i) ? 33 : 20)), relative_humidity_2m: times.map((_, i) => (day(i) ? 25 : 80)),
        wind_speed_10m: times.map((_, i) => (day(i) ? 28 : 7)), wind_direction_10m: times.map(() => 225), wind_gusts_10m: times.map(() => 20) },
    }) };
  }
  if (u.pathname === '/v1/elevation') {
    const n = u.searchParams.get('latitude').split(',').length;
    return { ok: true, json: async () => ({ elevation: Array.from({ length: n }, (_, i) => 600 + (i % 24) * 12) }) };
  }
  return { ok: false, status: 404 };
};

// ------------------------------------------------------------------ arranque
await import('../src/scripts/simulation.js');
(docListeners.DOMContentLoaded || []).forEach((fn) => fn());

const text = (id) => $(id).textContent;
const press = (id) => $(id).click();
const setVal = (id, value, type = 'input') => { $(id).value = String(value); $(id).dispatchEvent({ type, target: $(id) }); };
const canvas = $('sim-canvas');
const pointer = (type, x, y) => canvas.dispatchEvent({ type, pointerType: 'mouse', button: 0, pointerId: 1, clientX: x, clientY: y, preventDefault() {} });
const clickCanvas = (x, y) => { pointer('pointerdown', x, y); pointer('pointerup', x, y); };
const mode = (m) => els.find((e) => e.classList.contains('mode-btn') && e.dataset.mode === m).click();
const simLoop = () => intervals.filter((i) => i.ms < 10000).at(-1); // aunque el fuego ya se apagó y canceló su bucle
const runTicks = (n) => { for (let i = 0; i < n; i++) simLoop().fn(); };
const waitFor = async (pred, ms = 8000) => { const t0 = Date.now(); while (!pred()) { if (Date.now() - t0 > ms) throw new Error('timeout esperando condición'); await new Promise((r) => setTimeout(r, 10)); } };

// 1) Estado inicial
assert.equal(text('area-label-canvas'), '23.04 ha');
assert.equal(text('metric-time-value'), '--');
assert.match(text('metric-time-detail'), /1 s a x2 ≈ \d+ min reales/);
assert.match(text('plan-output'), /Generar plan/);
assert.equal($('btn-plan-apply').disabled, true);
assert.equal($('wind-variability').value, '60');
assert.match(text('wind-range-hint'), /^Oscilará entre ~\d+ y ~\d+ km\/h y ±30°/);
console.log('  ok: arranque sin errores; ids y TDZ correctos');

// 2) Clima severo, ignición y simulación
setVal('humidity', 20); setVal('temperature', 34); setVal('wind-speed', 30); setVal('wind-direction', 'E', 'change');
assert.match(text('wind-range-hint'), /~23 y ~37 km\/h/, '30 km/h con variabilidad 60 %');
mode('ignite');
clickCanvas(150, 400);
assert.match(text('metric-fire-status'), /Preparado|Sin iniciar/);
press('btn-deploy');
const windTexts = new Set();
for (let i = 0; i < 12; i++) { runTicks(1); windTexts.add(text('stat-wind')); }
assert.ok(windTexts.size > 3, `el viento debe variar ciclo a ciclo: ${[...windTexts].join(' | ')}`);
console.log(`  ok: viento variable durante la simulación: ${[...windTexts].slice(0, 6).join(' | ')}`);
assert.match(text('stat-wind-detail'), /Media 30 km\/h E · variabilidad 60 %/);
assert.ok(fills.has('rgba(255,255,255,0.85)'), 'la brújula de viento se dibuja en el canvas');
const timeValue = text('metric-time-value');
assert.notEqual(timeValue, '--');
assert.match(text('metric-time-detail'), /de simulación a x2 · 1 s ≈/);
console.log(`  ok: tiempo real tras 12 ciclos = ${timeValue} (${text('metric-time-detail')})`);

// 3) Plan de acción
press('btn-plan-generate');
const rowsText = text('plan-output');
assert.match(rowsText, /Llama de [\d.]+ m/);
assert.match(rowsText, /Iniciar en el talón/);
assert.match(rowsText, /Cortafuego|borde|espacio/);
assert.equal($('btn-plan-apply').disabled, false);
assert.equal($('btn-plan-evaluate').disabled, false);
assert.equal($('btn-plan-clear').disabled, false);
assert.ok(fills.has('rgba(37,99,235,0.5)'), 'el overlay del cortafuego debe dibujarse');
console.log('  ok: plan generado y dibujado en el canvas');

// 4) Evaluación Monte Carlo (async)
press('btn-plan-evaluate');
await waitFor(() => text('plan-eval').includes('Zona protegida'));
console.log('  ok: Monte Carlo ->\n    ' + text('plan-eval').split('\n').join('\n    '));
assert.equal($('btn-plan-generate').disabled, false);

// 5) Aplicar cortafuego
press('btn-plan-apply');
assert.match(text('plan-eval'), /Cortafuego aplicado: \d+ celdas/);
assert.equal($('btn-plan-apply').disabled, true);
assert.equal($('btn-plan-evaluate').disabled, true, 'no se puede evaluar "sin cortafuego" si ya está aplicado');
assert.ok(fills.has('#d9c6a0'), 'las celdas de cortafuego se dibujan como suelo desnudo');
press('btn-plan-clear');
assert.equal($('btn-plan-clear').disabled, true);

// 6) Herramientas: cortafuego manual y apagar
fills.delete('#d9c6a0');
mode('break'); clickCanvas(600, 600);
assert.ok(fills.has('#d9c6a0'), 'herramienta Cortafuego');
press('btn-reset');
assert.equal(text('metric-time-value'), '--', 'Reiniciar pone el reloj en cero');
assert.match(text('plan-output'), /Generar plan/, 'Reiniciar limpia el plan');
mode('ignite'); clickCanvas(400, 400);
mode('extinguish'); clickCanvas(400, 400);
assert.match(text('metric-burning-detail'), /^0 celdas activas/, 'Apagar extingue las celdas en llamas');
console.log('  ok: herramientas Cortafuego/Apagar y Reiniciar');

// 7) Mapa y datos reales
press('btn-import-weather');
await waitFor(() => /Primero elige el centro/.test(text('real-status')));
$('real-data-panel').open = true;
$('real-data-panel').dispatchEvent({ type: 'toggle' });
const map = globalThis.__leaflet.maps[0];
assert.ok(map, 'el mapa se crea al abrir el panel');
assert.equal(globalThis.__leaflet.rectangles.length, 1);
map.fire('click', { latlng: { lat: 14.1, lng: -87.2 } });
assert.equal(text('geo-label'), 'Centro: 14.1000, -87.2000');

press('btn-import-weather');
await waitFor(() => /Clima real \(/.test(text('real-status')));
assert.equal($('humidity').value, '38');
assert.equal($('temperature').value, '31');
assert.equal($('wind-speed').value, '14');
assert.equal($('wind-direction').value, 'NE', 'viento del SO (225°) sopla hacia el NE');
assert.equal(text('humidity-value'), '38%');
assert.equal($('wind-variability').value, '65', 'variabilidad derivada de las ráfagas (14 km/h, ráfagas de 20)');
assert.equal(text('wind-variability-value'), '65%');
assert.match(text('real-status'), /ráfagas de hasta 20 km\/h/);
console.log('  ok: clima real aplicado (' + text('real-status').slice(0, 95) + '…)');

// área grande para que el relieve real no sea "casi plano"
setVal('grid-resolution', 60);
await waitFor(() => text('grid-resolution-value') === '60×60' && text('area-label-canvas') === '36.00 ha');
press('btn-import-relief');
await waitFor(() => /Relieve real importado/.test(text('real-status')));
console.log('  ok: ' + text('real-status'));

// cambiar el área descarta el relieve real e informa
setVal('grid-resolution', 40);
await waitFor(() => /se descartó/.test(text('real-status')));
press('btn-random-relief');
assert.match(text('real-status'), /Relieve aleatorio restaurado/);

// el rectángulo del mapa sigue al área
const before = globalThis.__leaflet.rectangles[0].bounds;
els.find((e) => e.classList.contains('scale-btn') && e.dataset.scale === '100').click();
const after = globalThis.__leaflet.rectangles[0].bounds;
assert.notDeepEqual(before, after, 'el rectángulo del mapa debe actualizarse con la escala');
console.log('  ok: relieve real descartado al cambiar el área; el mapa sigue a la escala');

// 8) Viento variable vs constante
press('btn-reset');
setVal('wind-speed', 40); setVal('wind-direction', 'E', 'change'); setVal('wind-variability', 60);
assert.match(text('wind-range-hint'), /~30 y ~50 km\/h/, 'el ejemplo del usuario: 40 km/h => entre ~30 y ~50');
assert.equal(text('stat-wind'), '40 km/h E', 'en reposo se muestra el viento medio');
mode('ignite'); clickCanvas(150, 400);
press('btn-deploy');
const speeds = [];
for (let i = 0; i < 40; i++) { runTicks(1); speeds.push(Number(text('stat-wind').match(/^(\d+) km\/h/)[1])); }
assert.ok(Math.max(...speeds) - Math.min(...speeds) >= 8, `rango observado ${Math.min(...speeds)}–${Math.max(...speeds)}`);
console.log(`  ok: a 40 km/h medios el viento observado osciló entre ${Math.min(...speeds)} y ${Math.max(...speeds)} km/h`);

setVal('wind-variability', 0);
assert.match(text('wind-range-hint'), /Viento constante/);
runTicks(1);
const constant = new Set();
for (let i = 0; i < 8; i++) { runTicks(1); constant.add(text('stat-wind')); }
assert.deepEqual([...constant], ['40 km/h E'], 'con variabilidad 0 el viento es constante');
assert.match(text('stat-wind-detail'), /^Constante$/);
console.log('  ok: variabilidad 0 = viento constante (como en la v1)');

// 9) Tipos de vegetación nuevos
const vegBtn = (v) => els.find((e) => e.classList.contains('veg-btn') && e.dataset.veg === v);
assert.equal(els.filter((e) => e.classList.contains('veg-btn')).length, 13, '4 estados + 5 tipos + 4 urbanos');
vegBtn('pino').click();
assert.ok(vegBtn('pino').classList.contains('bg-secondary-container') && !vegBtn('viva').classList.contains('bg-secondary-container'));
press('btn-reset'); mode('plant'); fills.delete('#1f5a45');
clickCanvas(300, 300);
assert.ok(fills.has('#1f5a45'), 'el pincel pinta el nuevo tipo (pino)');
console.log('  ok: 13 tipos de vegetación seleccionables y pintables');

// 10) Modo urbano y ciudad
assert.match(text('urban-hint'), /^Desactivado/);
els.find((e) => e.classList.contains('scale-btn') && e.dataset.scale === '1000').click();   // celdas de 1 km
$('urban-mode').checked = true; $('urban-mode').dispatchEvent({ type: 'change' });
assert.match(text('urban-hint'), /sin radiación.*sin pavesas/, 'a 1 km no aplican ni radiación ni pavesas');
fills.clear();
press('btn-generate-city');
assert.equal($('urban-mode').checked, true);
assert.match(text('urban-hint'), /Activo: radiación entre fachadas .* y pavesas/, 'la ciudad pasa la escala a 10 m');
for (const c of ['#b08968', '#7d8590', '#4b5563']) assert.ok(fills.has(c), `la ciudad dibuja ${c}`);
for (let x = 150; x <= 650; x += 100) for (let y = 150; y <= 650; y += 100) { mode('ignite'); clickCanvas(x, y); }
press('btn-deploy');
runTicks(25);
assert.notEqual(text('metric-time-value'), '--');
assert.ok(Number.isFinite(Number(text('stat-wind').match(/^(\d+)/)[1])));
console.log(`  ok: ciudad generada y simulada en modo urbano (${text('metric-time-value')} reales tras 25 ciclos)`);
$('urban-mode').checked = false; $('urban-mode').dispatchEvent({ type: 'change' });
assert.match(text('urban-hint'), /^Desactivado/);
press('btn-reset');

// 11) Copiar la zona del mapa (relieve + vegetación + construcciones)
els.find((e) => e.classList.contains('scale-btn') && e.dataset.scale === '10').click();    // 48×48 celdas de 10 m = 480 m
assert.ok(!$('btn-copy-zone').disabled);
fills.clear(); zoneSim.calls.length = 0;
press('btn-copy-zone');
await waitFor(() => /Zona copiada/.test(text('real-status')), 15000);
const status = text('real-status');
assert.match(status, /Zona copiada \(480 m de lado\): .*% bosque de pino/);
assert.match(status, /% viviendas/); assert.match(status, /% calles/); assert.match(status, /% vegetación seca/);
assert.match(status, /Relieve real: \d+–\d+ m/);
assert.deepEqual([...new Set(zoneSim.calls)].sort(), ['esri', 'osm', 'wc']);
for (const [name, color] of [['pino', '#1f5a45'], ['viviendas', '#b08968'], ['calles', '#4b5563'], ['seca', '#c99a2e'], ['matorral', '#8a9a4b']]) {
  assert.ok(fills.has(color), `el canvas dibuja ${name} (${color})`);
}
assert.equal(text('metric-time-value'), '--', 'copiar la zona reinicia el reloj y el fuego');
assert.equal($('btn-copy-zone').disabled, false, 'el botón se vuelve a habilitar');
console.log('  ok: zona copiada -> ' + status.slice(0, 120) + '…');

// Reiniciar restaura la zona copiada (en vez de volver a la vegetación aleatoria)
fills.clear(); press('btn-reset');
assert.ok(fills.has('#1f5a45') && fills.has('#b08968'), 'Reiniciar conserva la zona copiada');
assert.ok(!fills.has('#2a6b2c'), 'sin vegetación "viva" aleatoria');

// Se pueden retocar opciones: bosque latifoliado y sin detección de sequedad (no descarga la imagen)
$('zone-forest').value = 'latifoliado'; $('zone-dry').checked = false;
fills.clear(); zoneSim.calls.length = 0;
press('btn-copy-zone');
await waitFor(() => /Zona copiada/.test(text('real-status')) && fills.has('#4c9a52'), 15000);
assert.ok(!zoneSim.calls.includes('esri'), 'sin detectar sequedad no se pide la imagen satelital');
assert.ok(!fills.has('#c99a2e') && !fills.has('#1f5a45'), 'sin sequedad y con latifoliado');
$('zone-forest').value = 'pino'; $('zone-dry').checked = true;

// Degradación: sin WorldCover se clasifica por color y se avisa
zoneSim.mode = 'wc-down'; fills.clear();
press('btn-copy-zone');
await waitFor(() => /solo por el color/.test(text('real-status')), 15000);
assert.match(text('real-status'), /Zona copiada/); assert.match(text('real-status'), /WorldCover/);
console.log('  ok: sin WorldCover -> ' + text('real-status').match(/Avisos: .{0,90}/)[0] + '…');

// Todo caído: error claro, pero el relieve (otro servicio) sí se copia
zoneSim.mode = 'all-down';
press('btn-copy-zone');
await waitFor(() => /No se pudo copiar la vegetación/.test(text('real-status')), 15000);
assert.match(text('real-status'), /Relieve real:/);
assert.match(text('real-status'), /CORS/);
zoneSim.mode = 'ok';

// Cambiar el área descarta la zona copiada y avisa
press('btn-copy-zone');
await waitFor(() => /Zona copiada/.test(text('real-status')), 15000);
setVal('grid-resolution', 40);
await waitFor(() => /la vegetación copiada o generada y el relieve real se descartaron/.test(text('real-status')));
fills.clear(); press('btn-reset');
assert.ok(fills.has('#2a6b2c'), 'tras descartar la zona vuelve la vegetación aleatoria');
console.log('  ok: Reiniciar restaura la zona; cambiar el área la descarta con aviso');

// "Generar ciudad" reemplaza a la zona copiada, y Reiniciar restaura LA CIUDAD (no la zona anterior ni lo aleatorio)
press('btn-copy-zone'); await waitFor(() => /Zona copiada/.test(text('real-status')), 15000);
press('btn-generate-city');
fills.clear(); press('btn-reset');
assert.ok(fills.has('#4b5563') && fills.has('#b08968') && fills.has('#7d8590'), 'Reiniciar restaura la ciudad generada (calles, viviendas y edificios)');
// (la zona copiada de prueba no tiene edificios: su presencia prueba que es la ciudad y no la zona anterior)
console.log('  ok: Generar ciudad reemplaza la zona copiada y Reiniciar la restaura');

console.log('OK integración');
process.exit(0);
