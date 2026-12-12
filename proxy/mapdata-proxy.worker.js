// ============================================================================
// Proxy opcional para los datos del mapa (Cloudflare Workers) — SIN PROBAR contra los servicios reales
//
// ¿Para qué? "Copiar zona del mapa" lee imágenes y datos de tres servicios públicos. Si el navegador
// bloquea alguno (CORS), este servidor intermedio hace la consulta por ti y responde con las cabeceras
// CORS correctas. Solo reenvía rutas concretas (lista blanca):
//
//   /terrascope/wms/v2                                         → services.terrascope.be   (ESA WorldCover)
//   /esri/ArcGIS/rest/services/World_Imagery/MapServer/export  → server.arcgisonline.com  (imagen satelital)
//   /overpass/api/interpreter                                  → overpass-api.de          (OpenStreetMap)
//
// Despliegue (resumen):
//   1. Crea un Worker en Cloudflare y pega este archivo.
//   2. (Opcional) variable ALLOWED_ORIGIN, p. ej. https://tu-sitio.com; si no, se permite cualquier origen.
//   3. En el simulador: "Copiar la zona" → Avanzado → pega la URL de tu Worker (sin barra final).
// ============================================================================

const ROUTES = {
  '/terrascope/wms/v2': 'https://services.terrascope.be/wms/v2',
  '/esri/ArcGIS/rest/services/World_Imagery/MapServer/export': 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export',
  '/overpass/api/interpreter': 'https://overpass-api.de/api/interpreter',
};

function corsHeaders(env) {
  return {
    'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

export default {
  async fetch(request, env) {
    const cors = corsHeaders(env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'GET') return new Response('Método no permitido', { status: 405, headers: cors });

    const url = new URL(request.url);
    const target = ROUTES[url.pathname];
    if (!target) return new Response('Ruta no permitida', { status: 404, headers: cors });

    const upstream = await fetch(target + url.search, { headers: { 'User-Agent': 'FireForestSim-proxy' } });
    const headers = new Headers(cors);
    headers.set('Content-Type', upstream.headers.get('Content-Type') || 'application/octet-stream');
    headers.set('Cache-Control', 'public, max-age=300');
    return new Response(upstream.body, { status: upstream.status, headers });
  },
};
