// ============================================================================
// FireForestSim — utilidades geográficas (sin dependencias)
// ============================================================================

const METERS_PER_DEGREE_LAT = 111320;

// Límites [[sur, oeste], [norte, este]] (formato Leaflet) de un cuadrado de `sideMeters` centrado en (lat, lon).
export function boundsAround(lat, lon, sideMeters) {
  const dLat = sideMeters / 2 / METERS_PER_DEGREE_LAT;
  const dLon = sideMeters / 2 / (METERS_PER_DEGREE_LAT * Math.cos((lat * Math.PI) / 180));
  return [
    [lat - dLat, lon - dLon],
    [lat + dLat, lon + dLon],
  ];
}

// Mismo cuadrado como { west, south, east, north } (oeste, sur, este, norte).
export function bboxAround(lat, lon, sideMeters) {
  const [[south, west], [north, east]] = boundsAround(lat, lon, sideMeters);
  return { west, south, east, north };
}
