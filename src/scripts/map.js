// ============================================================================
// FireForestSim — mapa real (Leaflet)
//
// Muestra imagen satelital y un rectángulo con el área que representa la
// cuadrícula del simulador (resolución × escala). Al hacer clic en el mapa se
// mueve el centro de la simulación.
//
// Proveedores: imagen satelital de Esri World Imagery y calles de OpenStreetMap
// (ambos sin clave de API; respeta sus términos de uso y atribuciones).
// Google Earth no ofrece un visor embebible gratuito: para usarlo habría que
// contratar Google Maps Platform (Map Tiles API) con clave y facturación.
// Para cambiar de proveedor basta editar `buildTileLayers()`.
// ============================================================================

import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { boundsAround } from './geo.js';

export function buildTileLayers() {
  return {
    Satélite: {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      options: { maxZoom: 19, attribution: 'Imágenes © Esri — Maxar, Earthstar Geographics y la comunidad GIS' },
    },
    Calles: {
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      options: { maxZoom: 19, attribution: '© colaboradores de OpenStreetMap' },
    },
  };
}

export { boundsAround };

// `getSideMeters()` devuelve el lado actual del área simulada.
// `onCenterChange(lat, lon)` se llama cuando el usuario elige un nuevo centro.
export function createMapController({ container, initialCenter, getSideMeters, onCenterChange }) {
  let map = null;
  let rectangle = null;
  let marker = null;
  let center = { ...initialCenter };

  function refreshOverlay(fit) {
    if (!map) return;
    const bounds = boundsAround(center.lat, center.lon, getSideMeters());
    if (!rectangle) {
      rectangle = L.rectangle(bounds, { color: '#a43700', weight: 2, fillColor: '#ff6a2c', fillOpacity: 0.12 }).addTo(map);
      marker = L.circleMarker([center.lat, center.lon], { radius: 5, color: '#ffffff', weight: 2, fillColor: '#a43700', fillOpacity: 1 }).addTo(map);
    } else {
      rectangle.setBounds(bounds);
      marker.setLatLng([center.lat, center.lon]);
    }
    if (fit) map.fitBounds(bounds, { maxZoom: 16, padding: [30, 30] });
  }

  return {
    // Crea el mapa la primera vez (se hace de forma diferida: el contenedor debe ser visible).
    init() {
      if (map) return;
      map = L.map(container, { zoomControl: true, attributionControl: true });
      const layers = {};
      for (const [name, def] of Object.entries(buildTileLayers())) layers[name] = L.tileLayer(def.url, def.options);
      layers['Satélite'].addTo(map);
      L.control.layers(layers, null, { position: 'topright', collapsed: true }).addTo(map);

      map.setView([center.lat, center.lon], 12);
      map.on('click', (e) => {
        center = { lat: e.latlng.lat, lon: e.latlng.lng };
        refreshOverlay(false);
        if (onCenterChange) onCenterChange(center.lat, center.lon);
      });
      refreshOverlay(true);
    },
    isReady: () => map !== null,
    getCenter: () => ({ ...center }),
    setCenter(lat, lon, { fit = true } = {}) {
      center = { lat, lon };
      refreshOverlay(fit);
      if (onCenterChange) onCenterChange(lat, lon);
    },
    // Redibuja el rectángulo cuando cambian la escala o la resolución.
    refreshArea() {
      refreshOverlay(false);
    },
    invalidate() {
      if (map) map.invalidateSize();
    },
  };
}
