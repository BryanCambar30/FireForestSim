// ============================================================================
// FireForestSim — construcciones, calles y agua desde OpenStreetMap
//
// WorldCover solo dice "zona construida". OpenStreetMap (Overpass API) aporta lo que
// necesita el simulador urbano: cada edificio (vivienda o edificio de concreto), las
// calles (que frenan el fuego) y los ríos y lagos.
//
// Notas de uso:
//  · Se piden SOLO las geometrías de caminos cerrados (ways). Los multipolígonos (bosques
//    o lagos grandes) los cubre WorldCover.
//  · El servidor principal de Overpass solo acepta peticiones simples (GET) del navegador;
//    por eso se usa GET y se prueban servidores espejo en orden.
//  · Solo tiene sentido con celdas de 10 m o menos y áreas pequeñas (ver osmUsable).
//  · Los datos de OSM son colaborativos: la cobertura varía mucho según el lugar.
// ============================================================================

export const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

export const OSM_MAX_SCALE_M = 10; // celdas de hasta 10 m
export const OSM_MAX_SIDE_M = 3000; // áreas de hasta 3 km de lado (más datos saturan el servicio)

export class OsmError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'OsmError';
    this.code = code; // 'network' | 'service' | 'empty'
  }
}

export function osmUsable(scaleMeters, sideMeters) {
  return scaleMeters <= OSM_MAX_SCALE_M && sideMeters <= OSM_MAX_SIDE_M;
}

// bbox = { west, south, east, north }
export function overpassQuery(bbox) {
  const area = `(${bbox.south},${bbox.west},${bbox.north},${bbox.east})`;
  const roads =
    'motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|' +
    'motorway_link|trunk_link|primary_link|secondary_link|tertiary_link';
  return (
    '[out:json][timeout:25];(' +
    `way["building"]${area};` +
    `way["highway"~"^(${roads})$"]${area};` +
    `way["natural"="water"]${area};` +
    `way["waterway"~"^(river|stream|canal|drain)$"]${area};` +
    ');out geom;'
  );
}

export function overpassUrl(endpoint, query) {
  return `${endpoint}?data=${encodeURIComponent(query)}`;
}

// Entrada: JSON de Overpass con `out geom`. Salida: elementos clasificados.
export function parseOverpass(json) {
  const out = { buildings: [], roads: [], waters: [], rivers: [] };
  for (const el of (json && json.elements) || []) {
    if (el.type !== 'way' || !Array.isArray(el.geometry) || el.geometry.length < 2) continue;
    const pts = el.geometry.map((g) => [g.lat, g.lon]);
    const tags = el.tags || {};
    if (tags.building) out.buildings.push({ ring: pts, tags });
    else if (tags.highway) out.roads.push({ pts, tags });
    else if (tags.natural === 'water') out.waters.push({ ring: pts, tags });
    else if (tags.waterway) out.rivers.push({ pts, tags });
  }
  return out;
}

// --- Geometría --------------------------------------------------------------------------------
const M_PER_DEG = 111320;

// Área de un polígono en m² (fórmula del topógrafo en metros locales).
export function polygonAreaM2(ring) {
  if (ring.length < 3) return 0;
  const lat0 = ring.reduce((s, p) => s + p[0], 0) / ring.length;
  const kx = M_PER_DEG * Math.cos((lat0 * Math.PI) / 180);
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [la1, lo1] = ring[i];
    const [la2, lo2] = ring[(i + 1) % ring.length];
    sum += lo1 * kx * (la2 * M_PER_DEG) - lo2 * kx * (la1 * M_PER_DEG);
  }
  return Math.abs(sum) / 2;
}

function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// --- Clasificación ----------------------------------------------------------------------------
const EDIFICIO_TYPES = new Set([
  'apartments', 'commercial', 'industrial', 'office', 'retail', 'hospital', 'school', 'university', 'hotel',
  'warehouse', 'church', 'cathedral', 'public', 'civic', 'government', 'supermarket', 'stadium', 'hangar', 'factory',
]);
export const EDIFICIO_MIN_AREA_M2 = 1500;
export const EDIFICIO_MIN_LEVELS = 4;

// 'edificio' = construcción de concreto o de uso comercial/público/institucional; 'casa' = vivienda.
export function classifyBuilding(tags, areaM2) {
  const levels = parseInt(tags['building:levels'], 10);
  if (Number.isFinite(levels) && levels >= EDIFICIO_MIN_LEVELS) return 'edificio';
  if (EDIFICIO_TYPES.has(tags.building)) return 'edificio';
  if (areaM2 >= EDIFICIO_MIN_AREA_M2) return 'edificio';
  return 'casa';
}

const ROAD_WIDTH_M = {
  motorway: 14, trunk: 14, primary: 12, secondary: 10, tertiary: 8,
  unclassified: 6, residential: 6, living_street: 5, service: 3,
};
export function roadWidthM(tags) {
  const base = String(tags.highway || '').replace(/_link$/, '');
  return ROAD_WIDTH_M[base] ?? 6;
}
const RIVER_WIDTH_M = { river: 15, canal: 8, stream: 3, drain: 2 };

// Medio ancho (en celdas) de una línea de `widthM` metros: 0 = una sola celda de grosor.
export function halfWidthCells(widthM, scaleMeters) {
  return Math.max(0, Math.floor((widthM / scaleMeters - 1) / 2));
}

// --- Rasterización ----------------------------------------------------------------------------
// Devuelve { cells: Map<índice, tipo>, counts }. Orden de pintado (lo último gana):
// lagos → ríos → calles → edificios (un edificio pegado a una calle no la borra, y una calle sobre un río es un puente).
export function rasterizeOsm({ features, bbox, cols, rows, scaleMeters }) {
  const cells = new Map();
  const counts = { casa: 0, edificio: 0, calle: 0, agua: 0 };
  const dLat = bbox.north - bbox.south;
  const dLon = bbox.east - bbox.west;
  const toRow = (lat) => ((bbox.north - lat) / dLat) * rows; // coordenadas en celdas (fraccionarias)
  const toCol = (lon) => ((lon - bbox.west) / dLon) * cols;
  const inGrid = (r, c) => r >= 0 && r < rows && c >= 0 && c < cols;

  const paint = (r, c, veg) => {
    if (!inGrid(r, c)) return;
    const i = r * cols + c;
    const prev = cells.get(i);
    if (prev === veg) return;
    if (prev) counts[prev] -= 1;
    cells.set(i, veg);
    counts[veg] += 1;
  };

  // Polígono → todas las celdas cuyo centro cae dentro (y siempre la celda del centroide)
  const fillPolygon = (ring, veg) => {
    const poly = ring.map(([lat, lon]) => [toCol(lon), toRow(lat)]); // x = columna, y = fila
    let minR = Infinity, maxR = -Infinity, minC = Infinity, maxC = -Infinity, cx = 0, cy = 0;
    for (const [x, y] of poly) {
      minC = Math.min(minC, x); maxC = Math.max(maxC, x);
      minR = Math.min(minR, y); maxR = Math.max(maxR, y);
      cx += x; cy += y;
    }
    for (let r = Math.max(0, Math.floor(minR)); r <= Math.min(rows - 1, Math.floor(maxR)); r++) {
      for (let c = Math.max(0, Math.floor(minC)); c <= Math.min(cols - 1, Math.floor(maxC)); c++) {
        if (pointInPolygon(c + 0.5, r + 0.5, poly)) paint(r, c, veg);
      }
    }
    paint(Math.floor(cy / poly.length), Math.floor(cx / poly.length), veg);
  };

  // Línea → celdas muestreadas cada 0.3 celdas, con grosor y conectadas por lados:
  // si dos celdas marcadas consecutivas se tocan solo en diagonal se agrega una intermedia,
  // porque el fuego (vecindad de Moore) se filtraría por una calle diagonal "con huecos".
  const strokeLine = (pts, veg, half) => {
    let prev = null;
    const mark = (r, c) => {
      for (let dr = -half; dr <= half; dr++) for (let dc = -half; dc <= half; dc++) paint(r + dr, c + dc, veg);
    };
    for (let k = 0; k < pts.length - 1; k++) {
      const [r1, c1] = [toRow(pts[k][0]), toCol(pts[k][1])];
      const [r2, c2] = [toRow(pts[k + 1][0]), toCol(pts[k + 1][1])];
      const steps = Math.max(1, Math.ceil(Math.hypot(r2 - r1, c2 - c1) / 0.3));
      for (let s = 0; s <= steps; s++) {
        const r = Math.floor(r1 + ((r2 - r1) * s) / steps);
        const c = Math.floor(c1 + ((c2 - c1) * s) / steps);
        if (prev && (prev[0] !== r || prev[1] !== c) && Math.abs(prev[0] - r) === 1 && Math.abs(prev[1] - c) === 1) mark(prev[0], c);
        if (!prev || prev[0] !== r || prev[1] !== c) mark(r, c);
        prev = [r, c];
      }
    }
  };

  for (const w of features.waters) fillPolygon(w.ring, 'agua');
  for (const w of features.rivers) strokeLine(w.pts, 'agua', halfWidthCells(RIVER_WIDTH_M[w.tags.waterway] ?? 3, scaleMeters));
  for (const rd of features.roads) strokeLine(rd.pts, 'calle', halfWidthCells(roadWidthM(rd.tags), scaleMeters));
  for (const b of features.buildings) fillPolygon(b.ring, classifyBuilding(b.tags, polygonAreaM2(b.ring)));

  return { cells, counts };
}

// Prueba los servidores en orden. `fetchJson(url)` se inyecta (en el navegador es un fetch con tiempo límite).
export async function fetchOsmFeatures({ bbox, endpoints = OVERPASS_ENDPOINTS, fetchJson }) {
  const query = overpassQuery(bbox);
  const failures = [];
  for (const endpoint of endpoints) {
    try {
      const json = await fetchJson(overpassUrl(endpoint, query));
      if (json && typeof json.remark === 'string' && /error|timed out|too many/i.test(json.remark)) {
        failures.push(`${new URL(endpoint).hostname}: ${json.remark}`);
        continue;
      }
      return parseOverpass(json);
    } catch (err) {
      failures.push(`${new URL(endpoint).hostname}: ${err.message}`);
    }
  }
  throw new OsmError('network', `Ningún servidor de OpenStreetMap respondió (${failures.join('; ')}).`);
}
