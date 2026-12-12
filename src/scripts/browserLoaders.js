// ============================================================================
// FireForestSim — cargadores de imágenes y JSON del navegador
//
// Aquí vive lo que SOLO funciona en un navegador (fetch + canvas). Los errores se
// traducen a mensajes comprensibles. No se puede distinguir "sin conexión" de
// "el servicio no permite leer la imagen desde un navegador (CORS)": ambos son un
// TypeError de fetch, por eso el mensaje menciona las dos posibilidades.
// ============================================================================

import { ZoneCopyError } from './zoneCopy.js';

const NETWORK_MSG =
  'sin conexión, o el servicio no permite leer la imagen desde el navegador (CORS). Si persiste, configura el servidor intermedio en "Avanzado".';

async function timedFetch(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { mode: 'cors', signal: controller.signal });
  } catch (err) {
    if (err && err.name === 'AbortError') throw new ZoneCopyError('network', `el servicio tardó más de ${Math.round(timeoutMs / 1000)} s en responder.`);
    throw new ZoneCopyError('network', NETWORK_MSG);
  } finally {
    clearTimeout(timer);
  }
}

// Descarga una imagen y devuelve sus píxeles { data (RGBA), width, height }.
export async function loadRgba(url, { timeoutMs = 30000 } = {}) {
  const res = await timedFetch(url, timeoutMs);
  if (!res.ok) throw new ZoneCopyError('http', `el servicio respondió con el error ${res.status}.`);

  const blob = await res.blob();
  if (!blob.type || !blob.type.startsWith('image/')) {
    let snippet = '';
    try {
      snippet = (await blob.text()).replace(/\s+/g, ' ').slice(0, 120);
    } catch {
      /* sin texto legible */
    }
    throw new ZoneCopyError('service', `el servicio no devolvió una imagen${snippet ? `: "${snippet}"` : ''}.`);
  }

  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    throw new ZoneCopyError('service', 'la respuesta no es una imagen válida.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  try {
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return { data, width, height };
  } catch {
    throw new ZoneCopyError('network', NETWORK_MSG);
  } finally {
    if (typeof bitmap.close === 'function') bitmap.close();
  }
}

// GET que devuelve JSON (Overpass). Los errores llevan un mensaje corto: osm.js los agrupa por servidor.
export async function fetchJson(url, { timeoutMs = 30000 } = {}) {
  let res;
  try {
    res = await timedFetch(url, timeoutMs);
  } catch (err) {
    throw new Error(err.message);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  try {
    return await res.json();
  } catch {
    throw new Error('respuesta que no es JSON');
  }
}
