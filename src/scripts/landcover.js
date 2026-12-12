// ============================================================================
// FireForestSim — copiar la vegetación de una zona real
//
// Convierte imágenes de un lugar real en el tipo de vegetación de cada celda del
// simulador. Dos fuentes de imagen, con responsabilidades distintas:
//
//  1. ESA WorldCover 2021 (10 m, Sentinel-1/2; precisión global validada 76.7 %):
//     decide la CLASE de cada píxel (arbóreo, matorral, pastizal, cultivo, construido,
//     suelo desnudo, agua, humedal...) a partir de los colores oficiales de su leyenda.
//  2. Imagen satelital (Esri World Imagery): sirve para lo que ningún mapa de cobertura
//     dice: si la vegetación SE VE seca o muerta (índice verde-rojo y brillo).
//
// Las construcciones individuales (viviendas, edificios, calles) las aporta osm.js.
//
// Todo aquí son funciones puras sobre arreglos RGBA: no tocan el DOM ni la red.
// ============================================================================

export const DEFAULT_WORLDCOVER_BASE = 'https://services.terrascope.be';
export const DEFAULT_ESRI_BASE = 'https://server.arcgisonline.com';
export const SUBSAMPLE = 3; // píxeles de imagen por lado de celda (para votar por mayoría y promediar color)

// --- Proyección y URLs -----------------------------------------------------------------
const EARTH_RADIUS = 6378137;

export function toMercator(lat, lon) {
  const rad = Math.PI / 180;
  return {
    x: EARTH_RADIUS * lon * rad,
    y: EARTH_RADIUS * Math.log(Math.tan(Math.PI / 4 + (lat * rad) / 2)),
  };
}

// Cuadrado de `sideMeters` (terreno) centrado en (lat, lon), en metros Web Mercator.
// En Mercator 1 m de terreno mide 1/cos(lat) metros, igual en ambos ejes: el cuadrado sigue siendo cuadrado.
export function mercatorBBox(lat, lon, sideMeters) {
  const { x, y } = toMercator(lat, lon);
  const half = sideMeters / 2 / Math.cos((lat * Math.PI) / 180);
  return { minx: x - half, miny: y - half, maxx: x + half, maxy: y + half };
}

const trimSlash = (u) => String(u).replace(/\/+$/, '');
const bboxParam = (b) => [b.minx, b.miny, b.maxx, b.maxy].map((v) => v.toFixed(2)).join(',');

// WMS 1.1.1 en EPSG:3857 (el orden de ejes es x,y; no tiene la trampa lat/lon de WMS 1.3.0 con EPSG:4326).
export function worldCoverUrl({ base = DEFAULT_WORLDCOVER_BASE, bbox, width, height }) {
  const q = new URLSearchParams({
    SERVICE: 'WMS',
    VERSION: '1.1.1',
    REQUEST: 'GetMap',
    LAYERS: 'WORLDCOVER_2021_MAP',
    STYLES: '',
    SRS: 'EPSG:3857',
    BBOX: bboxParam(bbox),
    WIDTH: String(width),
    HEIGHT: String(height),
    FORMAT: 'image/png',
    TRANSPARENT: 'true',
  });
  return `${trimSlash(base)}/wms/v2?${q}`;
}

// "Exportar mapa" de ArcGIS REST: una imagen del área exacta, a la resolución pedida.
export function esriImageryUrl({ base = DEFAULT_ESRI_BASE, bbox, width, height }) {
  const q = new URLSearchParams({
    bbox: bboxParam(bbox),
    bboxSR: '3857',
    imageSR: '3857',
    size: `${width},${height}`,
    format: 'jpg',
    f: 'image',
  });
  return `${trimSlash(base)}/ArcGIS/rest/services/World_Imagery/MapServer/export?${q}`;
}

// --- ESA WorldCover ---------------------------------------------------------------------
// Leyenda y colores oficiales de WorldCover 2021.
export const WORLDCOVER_CLASSES = {
  10: { name: 'Cobertura arbórea', rgb: [0, 100, 0] },
  20: { name: 'Matorral', rgb: [255, 187, 34] },
  30: { name: 'Pastizal', rgb: [255, 255, 76] },
  40: { name: 'Cultivos', rgb: [240, 150, 255] },
  50: { name: 'Zona construida', rgb: [250, 0, 0] },
  60: { name: 'Suelo desnudo o vegetación escasa', rgb: [180, 180, 180] },
  70: { name: 'Nieve y hielo', rgb: [240, 240, 240] },
  80: { name: 'Agua permanente', rgb: [0, 100, 200] },
  90: { name: 'Humedal herbáceo', rgb: [0, 150, 160] },
  95: { name: 'Manglar', rgb: [0, 207, 117] },
  100: { name: 'Musgo y líquenes', rgb: [250, 230, 160] },
};
const PALETTE = Object.entries(WORLDCOVER_CLASSES).map(([id, c]) => ({ id: Number(id), rgb: c.rgb }));
const COLOR_TOLERANCE = 60; // distancia RGB máxima para reconocer una clase (tolera el suavizado de bordes)

// Clase WorldCover más cercana por color (0 = transparente o color desconocido).
export function nearestWorldCoverClass(r, g, b, a = 255) {
  if (a < 128) return 0;
  let best = 0;
  let bestD = COLOR_TOLERANCE * COLOR_TOLERANCE;
  for (const p of PALETTE) {
    const d = (r - p.rgb[0]) ** 2 + (g - p.rgb[1]) ** 2 + (b - p.rgb[2]) ** 2;
    if (d <= bestD) {
      bestD = d;
      best = p.id;
    }
  }
  return best;
}

// Clasifica todos los píxeles de una imagen RGBA. `matched` = fracción de píxeles opacos reconocidos:
// si es baja, el servicio devolvió otra cosa (otro estilo, un error dibujado...) y no se debe confiar.
export function classifyWorldCoverPixels(rgba, width, height) {
  const classes = new Uint8Array(width * height);
  let opaque = 0;
  let matched = 0;
  for (let i = 0; i < classes.length; i++) {
    const o = i * 4;
    if (rgba[o + 3] >= 128) opaque += 1;
    const c = nearestWorldCoverClass(rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3]);
    classes[i] = c;
    if (c !== 0) matched += 1;
  }
  return { classes, matched: opaque === 0 ? 0 : matched / opaque };
}

// Clase predominante (mayoría) en cada celda. 0 = sin datos. Requiere width = cols·k y height = rows·k.
export function modeByCell(classes, width, height, cols, rows) {
  const kx = Math.floor(width / cols);
  const ky = Math.floor(height / rows);
  const out = new Uint8Array(cols * rows);
  const counts = new Uint16Array(101);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      counts.fill(0);
      for (let y = r * ky; y < (r + 1) * ky; y++) {
        for (let x = c * kx; x < (c + 1) * kx; x++) counts[classes[y * width + x]] += 1;
      }
      let best = 0;
      let bestN = 0;
      for (let id = 1; id <= 100; id++) {
        if (counts[id] > bestN) {
          bestN = counts[id];
          best = id;
        }
      }
      out[r * cols + c] = best;
    }
  }
  return out;
}

// Color medio [r, g, b] de cada celda (ignorando píxeles transparentes). null = sin datos.
export function meanColorByCell(rgba, width, height, cols, rows) {
  const kx = Math.floor(width / cols);
  const ky = Math.floor(height / rows);
  const out = new Array(cols * rows).fill(null);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let sr = 0, sg = 0, sb = 0, n = 0;
      for (let y = r * ky; y < (r + 1) * ky; y++) {
        for (let x = c * kx; x < (c + 1) * kx; x++) {
          const o = (y * width + x) * 4;
          if (rgba[o + 3] < 128) continue;
          sr += rgba[o]; sg += rgba[o + 1]; sb += rgba[o + 2]; n += 1;
        }
      }
      if (n > 0) out[r * cols + c] = [sr / n, sg / n, sb / n];
    }
  }
  return out;
}

// --- De clase de WorldCover a tipo del simulador ---------------------------------------------
function hash2(a, b) {
  let h = (Math.imul(a, 374761393) + Math.imul(b, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Bosque "mixto": parches de 6×6 celdas, mitad pino y mitad latifoliado.
export function mixedForest(row, col) {
  return hash2(Math.floor(row / 6), Math.floor(col / 6)) < 0.5 ? 'pino' : 'latifoliado';
}

function forestType(forest, row, col) {
  if (forest === 'latifoliado') return 'latifoliado';
  if (forest === 'mixto') return mixedForest(row, col);
  return 'pino';
}

// `forest`: 'pino' | 'latifoliado' | 'mixto'. La cobertura arbórea no distingue especies: lo elige el usuario.
export function worldCoverToVeg(classId, { forest = 'pino', row = 0, col = 0 } = {}) {
  switch (classId) {
    case 10: return forestType(forest, row, col);
    case 20: return 'matorral';
    case 30: return 'pastizal';
    case 40: return 'cultivo';
    case 50: return 'casa'; // OSM refina a edificio / calle; sin OSM queda como viviendas
    case 60: return 'empty';
    case 70: return 'empty';
    case 80: return 'agua';
    case 90: return 'humeda';
    case 95: return 'latifoliado';
    case 100: return 'empty';
    default: return null;
  }
}

// --- Estado de la vegetación según el color de la imagen -------------------------------------
// Umbrales heurísticos (ajustables). Se probaron sobre colores sintéticos; en imágenes reales dependen de
// la fecha, la época del año y las sombras, por eso la detección se puede desactivar.
export const GREEN_INDEX_MIN = 0.015; // (G−R)/(G+R): por debajo, el píxel ya no es "verde"
export const DARK_BRIGHTNESS = 85; // brillo medio por debajo del cual lo no verde se considera oscuro
export const WARM_MIN = 20; // R−B mínimo para considerar amarillento/tostado (seco)

export function greenIndex([r, g, b]) {
  return (g - r) / (g + r + 1);
}

const REFINABLE = new Set(['pino', 'latifoliado', 'matorral', 'pastizal', 'cultivo']);

// Vegetación que no se ve verde: oscura => 'muerta' (marrón oscuro, quemada); amarillenta => 'seca'.
export function refineVegetationState(veg, rgb) {
  if (!REFINABLE.has(veg) || !rgb) return veg;
  if (greenIndex(rgb) >= GREEN_INDEX_MIN) return veg;
  const brightness = (rgb[0] + rgb[1] + rgb[2]) / 3;
  if (brightness < DARK_BRIGHTNESS) return 'muerta';
  if (rgb[0] - rgb[2] >= WARM_MIN) return 'seca';
  return veg; // ambiguo (gris, sombra): se conserva el tipo
}

// Clasificación SOLO por color (respaldo cuando WorldCover no está disponible). Menos fiable: no distingue
// zonas construidas ni suelo desnudo de techos, y confunde sombras con agua.
export function classifyImageryCell(rgb, { forest = 'pino', row = 0, col = 0 } = {}) {
  if (!rgb) return null;
  const [r, g, b] = rgb;
  const brightness = (r + g + b) / 3;
  if (b > r + 12 && b >= g - 3 && brightness < 140) return 'agua';
  if (greenIndex(rgb) >= GREEN_INDEX_MIN) {
    if (brightness < 85) return forestType(forest, row, col);
    return brightness < 120 ? 'matorral' : 'pastizal';
  }
  if (brightness < DARK_BRIGHTNESS) return 'muerta';
  if (r - b >= WARM_MIN) return 'seca';
  return brightness >= 110 ? 'empty' : 'seca';
}
