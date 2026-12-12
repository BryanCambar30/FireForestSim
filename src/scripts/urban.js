// ============================================================================
// FireForestSim — escena urbana
//
// Genera una ciudad esquemática para simular incendios en zonas urbanas y en la
// interfaz urbano-forestal (WUI, "wildland-urban interface"): una retícula de
// calles (no inflamables) que delimita manzanas de viviendas, edificios de
// concreto y parques, rodeada por un anillo de vegetación.
//
// Las proporciones son esquemáticas; pensadas para escalas de 1 a 10 m por celda.
// ============================================================================

export const BLOCK_SIZE = 6; // celdas por lado de una manzana
export const STREET_PERIOD = BLOCK_SIZE + 1; // manzana + calle de 1 celda

// Vegetación del anillo exterior (interfaz urbano-forestal)
const OUTSKIRTS = [
  ['pastizal', 0.4],
  ['matorral', 0.25],
  ['pino', 0.2],
  ['seca', 0.15],
];

function pick(table, rng) {
  let r = rng();
  for (const [value, weight] of table) {
    if (r < weight) return value;
    r -= weight;
  }
  return table[table.length - 1][0];
}

// Tipo de manzana: residencial, comercial/edificios, parque o mixta
function blockType(rng) {
  const r = rng();
  if (r < 0.55) return 'residencial';
  if (r < 0.75) return 'comercial';
  if (r < 0.9) return 'parque';
  return 'mixta';
}

function blockCell(type, rng) {
  switch (type) {
    case 'residencial':
      return rng() < 0.8 ? 'casa' : pick([['viva', 0.6], ['pastizal', 0.4]], rng); // casa o patio/jardín
    case 'comercial':
      return rng() < 0.9 ? 'edificio' : 'calle'; // estacionamientos y plazoletas
    case 'parque':
      return pick([['viva', 0.45], ['pastizal', 0.3], ['latifoliado', 0.25]], rng);
    default:
      return rng() < 0.5 ? 'casa' : rng() < 0.7 ? 'edificio' : 'viva';
  }
}

// Devuelve un arreglo plano (fila a fila) con el tipo de vegetación de cada celda.
export function generateUrbanGrid(cols, rows, rng = Math.random) {
  const margin = Math.max(2, Math.round(Math.min(cols, rows) * 0.1));
  const out = new Array(cols * rows);
  const blocks = new Map();

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const lr = r - margin;
      const lc = c - margin;
      const inCity = lr >= 0 && lc >= 0 && lr < rows - 2 * margin && lc < cols - 2 * margin;

      if (!inCity) {
        out[i] = pick(OUTSKIRTS, rng);
        continue;
      }
      if (lr % STREET_PERIOD === 0 || lc % STREET_PERIOD === 0) {
        out[i] = 'calle';
        continue;
      }
      const key = `${Math.floor(lr / STREET_PERIOD)},${Math.floor(lc / STREET_PERIOD)}`;
      if (!blocks.has(key)) blocks.set(key, blockType(rng));
      out[i] = blockCell(blocks.get(key), rng);
    }
  }
  return out;
}
