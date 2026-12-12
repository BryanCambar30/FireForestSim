// Hooks de carga para pruebas en Node: sustituyen 'leaflet' y los .css por stubs.
const LEAFLET_STUB = `
const calls = { maps: [], rectangles: [] };
globalThis.__leaflet = calls;
const chain = () => ({ addTo() { return this; } });
const L = {
  map(container, opts) {
    const handlers = {};
    const m = {
      container, opts, handlers, view: null, bounds: null,
      setView(v, z) { this.view = [v, z]; return this; },
      on(ev, fn) { handlers[ev] = fn; return this; },
      fire(ev, payload) { handlers[ev] && handlers[ev](payload); },
      fitBounds(b) { this.bounds = b; return this; },
      invalidateSize() { this.invalidated = (this.invalidated || 0) + 1; },
    };
    calls.maps.push(m);
    return m;
  },
  tileLayer(url, options) { const t = { url, options, addTo() { return this; } }; calls.tiles = calls.tiles || []; calls.tiles.push(t); return t; },
  control: { layers(base) { calls.layerNames = Object.keys(base); return chain(); } },
  rectangle(bounds, opts) { const r = { bounds, opts, removed: false, addTo() { return this; }, setBounds(b) { this.bounds = b; }, remove() { this.removed = true; } }; calls.rectangles.push(r); return r; },
  circleMarker(ll, opts) {
    const m = { ll, opts, popup: null, addTo(group) { if (group && group.layers) group.layers.push(this); return this; }, setLatLng(x) { this.ll = x; }, bindPopup(p) { this.popup = p; return this; } };
    return m;
  },
  layerGroup() { const g = { layers: [], addTo() { return this; }, clearLayers() { this.layers.length = 0; } }; calls.groups = calls.groups || []; calls.groups.push(g); return g; },
};
export default L;
`;
export async function resolve(specifier, context, next) {
  if (specifier === 'leaflet') return { url: 'stub:leaflet', shortCircuit: true };
  if (specifier.endsWith('.css')) return { url: 'stub:css', shortCircuit: true };
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (url === 'stub:leaflet') return { format: 'module', source: LEAFLET_STUB, shortCircuit: true };
  if (url === 'stub:css') return { format: 'module', source: 'export default {};', shortCircuit: true };
  return next(url, context);
}
