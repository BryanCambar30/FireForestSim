// ============================================================================
// FireForestSim — copiar la zona del mapa al simulador
//
// Combina tres fuentes para decidir el tipo de cada celda, en este orden de prioridad:
//
//   1. OpenStreetMap  → viviendas, edificios, calles y agua (manda sobre lo demás)
//   2. Imagen satelital → ¿la vegetación se ve seca o muerta?  (refina el tipo)
//   3. ESA WorldCover → bosque, matorral, pastizal, cultivo, construido, suelo desnudo, agua
//
// Cada fuente puede fallar (sin conexión, CORS, servicio caído). El resultado se degrada
// con gracia: lo que no se pudo obtener se informa en `problems` y se usa lo demás.
//   · Sin WorldCover  → se clasifica por color de la imagen (menos fiable)
//   · Sin imagen      → no se detecta vegetación seca/muerta
//   · Sin OSM         → la zona construida queda como viviendas, sin calles
//   · Sin nada        → ZoneCopyError('nodata')
//
// Las dependencias de red se inyectan (`deps`), así este módulo es puro y probable.
// ============================================================================

import { bboxAround } from './geo.js';
import {
  SUBSAMPLE, mercatorBBox, worldCoverUrl, esriImageryUrl, classifyWorldCoverPixels, modeByCell, meanColorByCell,
  worldCoverToVeg, refineVegetationState, classifyImageryCell,
} from './landcover.js';
import { osmUsable, fetchOsmFeatures, rasterizeOsm, OSM_MAX_SCALE_M, OSM_MAX_SIDE_M } from './osm.js';

export class ZoneCopyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ZoneCopyError';
    this.code = code; // 'network' | 'http' | 'service' | 'unrecognized' | 'nodata'
  }
}

export const VEG_LABELS = {
  empty: 'suelo desnudo', seca: 'vegetación seca', viva: 'vegetación viva', muerta: 'vegetación muerta', humeda: 'vegetación húmeda',
  pastizal: 'pastizal', matorral: 'matorral', pino: 'bosque de pino', latifoliado: 'bosque latifoliado', cultivo: 'cultivo',
  casa: 'viviendas', edificio: 'edificios', calle: 'calles', agua: 'agua',
};

const MIN_RECOGNIZED = 0.3; // si WorldCover devuelve menos de 30 % de colores reconocibles, no se confía en él

const message = (err) => (err && err.message ? err.message : String(err));

// options: { forest: 'pino'|'latifoliado'|'mixto', detectDry: bool, useOsm: bool, bases?: {...} }
// deps:    { loadRgba(url) → { data, width, height }, fetchJson(url) → objeto }
export async function copyZoneFromMap({ lat, lon, cols, rows, scaleMeters, options = {}, deps }) {
  const { forest = 'pino', detectDry = true, useOsm = true, bases = {} } = options;
  const sideMeters = cols * scaleMeters;
  const width = cols * SUBSAMPLE;
  const height = rows * SUBSAMPLE;
  const mbbox = mercatorBBox(lat, lon, sideMeters);
  const geoBBox = bboxAround(lat, lon, sideMeters);
  const n = cols * rows;
  const problems = [];
  const used = { landcover: false, imagery: false, osm: false };

  const wantOsm = useOsm && osmUsable(scaleMeters, sideMeters);
  if (useOsm && !wantOsm) {
    problems.push(
      `OpenStreetMap no se usa con celdas de ${scaleMeters} m en un área de ${(sideMeters / 1000).toFixed(1)} km ` +
        `(requiere celdas de ${OSM_MAX_SCALE_M} m o menos y áreas de hasta ${OSM_MAX_SIDE_M / 1000} km): las construcciones se toman solo de WorldCover.`,
    );
  }

  const loadChecked = async (url, label) => {
    const img = await deps.loadRgba(url);
    if (img.width !== width || img.height !== height) {
      throw new ZoneCopyError('service', `${label} devolvió una imagen de ${img.width}×${img.height} en vez de ${width}×${height}.`);
    }
    return img;
  };
  const wcUrl = worldCoverUrl({ base: bases.worldcover, bbox: mbbox, width, height });
  const imUrl = esriImageryUrl({ base: bases.esri, bbox: mbbox, width, height });

  const [wcRes, imRes, osmRes] = await Promise.allSettled([
    loadChecked(wcUrl, 'WorldCover'),
    detectDry ? loadChecked(imUrl, 'La imagen satelital') : null,
    wantOsm ? fetchOsmFeatures({ bbox: geoBBox, endpoints: bases.overpassEndpoints, fetchJson: deps.fetchJson }) : null,
  ]);

  // --- 1) WorldCover: clase de cada celda
  let cellClass = null;
  if (wcRes.status === 'fulfilled') {
    const { classes, matched } = classifyWorldCoverPixels(wcRes.value.data, width, height);
    if (matched >= MIN_RECOGNIZED) {
      cellClass = modeByCell(classes, width, height, cols, rows);
      used.landcover = true;
    } else {
      problems.push('WorldCover devolvió colores que no reconozco (¿otro estilo de capa o un mensaje de error?): se ignora.');
    }
  } else {
    problems.push(`No se pudo obtener la cobertura del suelo (WorldCover): ${message(wcRes.reason)}`);
  }

  // --- 2) Imagen satelital: se pide ahora solo si hace falta como respaldo
  let imageRes = imRes;
  if (!used.landcover && !detectDry) imageRes = await Promise.allSettled([loadChecked(imUrl, 'La imagen satelital')]).then((r) => r[0]);
  let colors = null;
  if (imageRes && imageRes.status === 'fulfilled' && imageRes.value) {
    colors = meanColorByCell(imageRes.value.data, width, height, cols, rows);
    used.imagery = true;
  } else if (imageRes && imageRes.status === 'rejected') {
    problems.push(`No se pudo obtener la imagen satelital: ${message(imageRes.reason)}`);
  }

  // --- Tipo de cada celda a partir de raster (WorldCover y/o imagen)
  const veg = new Array(n).fill(null);
  let holes = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      let v = null;
      if (cellClass) {
        v = worldCoverToVeg(cellClass[i], { forest, row: r, col: c });
        if (v && detectDry && colors) v = refineVegetationState(v, colors[i]);
      }
      if (v === null && colors) {
        v = classifyImageryCell(colors[i], { forest, row: r, col: c });
        if (cellClass && v !== null) holes += 1;
      }
      veg[i] = v;
    }
  }
  if (!used.landcover && used.imagery) {
    problems.push('Sin WorldCover, la vegetación se clasificó solo por el color de la imagen: es una aproximación menos fiable y no distingue zonas construidas.');
  }
  if (holes > 0) problems.push(`${holes} celda(s) sin dato en WorldCover se completaron por el color de la imagen.`);

  // --- 3) OpenStreetMap: construcciones, calles y agua (prioridad máxima)
  let osmCells = 0;
  if (osmRes && osmRes.status === 'fulfilled' && osmRes.value) {
    const { cells } = rasterizeOsm({ features: osmRes.value, bbox: geoBBox, cols, rows, scaleMeters });
    for (const [i, v] of cells) veg[i] = v;
    osmCells = cells.size;
    used.osm = true;
    if (osmCells === 0) problems.push('OpenStreetMap no tiene edificios, calles ni agua mapeados en esta zona.');
  } else if (osmRes && osmRes.status === 'rejected') {
    problems.push(`No se pudieron obtener las construcciones (OpenStreetMap): ${message(osmRes.reason)} La zona construida queda como viviendas, sin calles.`);
  }

  const covered = veg.filter((v) => v !== null).length;
  if (covered === 0) {
    throw new ZoneCopyError('nodata', `No se pudo copiar nada de la zona. ${problems.join(' ')}`);
  }
  if (!used.landcover && !used.imagery) {
    problems.push('Sin cobertura del suelo ni imagen: solo se copiaron las construcciones, calles y agua de OpenStreetMap; el resto de la zona no se modificó.');
  }

  const counts = {};
  for (const v of veg) if (v !== null) counts[v] = (counts[v] || 0) + 1;
  return { veg, counts, covered: covered / n, used, problems, sideMeters, osmCells };
}

// Texto corto con la composición copiada: "52 % bosque de pino, 20 % viviendas, ..."
export function summaryText(result, top = 6) {
  const total = Object.values(result.counts).reduce((s, x) => s + x, 0);
  const parts = Object.entries(result.counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, top)
    .map(([v, k]) => `${Math.round((k / total) * 100)} % ${VEG_LABELS[v] || v}`);
  return parts.join(', ');
}
