// ============================================================================
// FireForestSim — viento variable (ráfagas y cambios de dirección)
//
// El viento real no es constante: fluctúa en ráfagas alrededor de un valor medio
// y su dirección oscila lentamente. Se modela con dos procesos de
// Ornstein-Uhlenbeck (fluctuación con retorno a la media), uno para la velocidad
// y otro, más lento, para la dirección:
//
//     x(t+Δt) = μ + (x(t) − μ)·φ + σ·√(1 − φ²)·ε,     φ = exp(−Δt/τ),  ε ~ N(0,1)
//
//   · Velocidad: τ ≈ 10 min (las ráfagas duran minutos), σ = media × 0.25 × variabilidad
//   · Dirección: τ ≈ 30 min (cambia más despacio),        σ = 30° × variabilidad
//
// Con Δt >> τ (celdas grandes, ciclos de horas) cada ciclo es un muestreo
// independiente; con Δt << τ (celdas pequeñas) el viento cambia suavemente.
// Con variabilidad 0 el viento es constante (comportamiento de la v1).
// ============================================================================

export const SPEED_TAU_MIN = 10;
export const DIRECTION_TAU_MIN = 30;
export const SPEED_SIGMA_FRACTION = 0.25; // σ de la velocidad = media × 0.25 × variabilidad
export const DIRECTION_SIGMA_DEG = 30; // σ de la dirección en grados con variabilidad = 1
export const MAX_WIND_KMH = 150;
export const TYPICAL_Z = 1.65; // ±1.65σ contiene ~90 % del tiempo

// Octantes del simulador y su ángulo (hacia dónde sopla; 0° = norte, horario).
export const COMPASS_ANGLE = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SO: 225, O: 270, NO: 315 };
const COMPASS_ORDER = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];

// Octante más cercano a un ángulo en grados.
export function angleToCompass(angleDeg) {
  const a = ((angleDeg % 360) + 360) % 360;
  return COMPASS_ORDER[Math.round(a / 45) % 8];
}

// Desviaciones típicas (σ) para una media y una variabilidad (0..1).
export function windSigmas(meanSpeed, variability) {
  return {
    speed: meanSpeed * SPEED_SIGMA_FRACTION * variability,
    angle: DIRECTION_SIGMA_DEG * variability,
  };
}

// Rango "típico" (~90 % del tiempo) que se mostrará al usuario.
export function typicalRange(meanSpeed, variability) {
  const sig = windSigmas(meanSpeed, variability);
  return {
    minSpeed: Math.max(0, meanSpeed - TYPICAL_Z * sig.speed),
    maxSpeed: Math.min(MAX_WIND_KMH, meanSpeed + TYPICAL_Z * sig.speed),
    angleSpread: TYPICAL_Z * sig.angle,
  };
}

// Normal estándar por Box-Muller (usa el generador `rng`, por defecto Math.random).
function gaussian(rng) {
  const u = rng() || 1e-12; // evita log(0) sin bucles abiertos
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

export class WindProcess {
  constructor({ meanSpeed = 0, meanAngleDeg = 0, variability = 0, rng = Math.random } = {}) {
    this.meanSpeed = meanSpeed;
    this.meanAngleDeg = meanAngleDeg;
    this.variability = variability;
    this.rng = rng;
    this.devSpeed = 0;
    this.devAngle = 0;
  }

  setMean(speed, angleDeg) {
    this.meanSpeed = speed;
    this.meanAngleDeg = angleDeg;
  }

  setVariability(variability) {
    this.variability = Math.min(1, Math.max(0, variability));
  }

  // Vuelve al viento medio (sin ráfaga en curso).
  reset() {
    this.devSpeed = 0;
    this.devAngle = 0;
  }

  // Viento instantáneo: { speed (km/h), angleDeg (0..360) }
  get current() {
    return {
      speed: Math.min(MAX_WIND_KMH, Math.max(0, this.meanSpeed + this.devSpeed)),
      angleDeg: (((this.meanAngleDeg + this.devAngle) % 360) + 360) % 360,
    };
  }

  // Avanza `dtMinutes` minutos de tiempo real y devuelve el viento resultante.
  step(dtMinutes) {
    if (this.variability <= 0) {
      this.reset();
      return this.current;
    }
    const dt = Math.max(0, dtMinutes);
    const sig = windSigmas(this.meanSpeed, this.variability);
    const phiS = Math.exp(-dt / SPEED_TAU_MIN);
    const phiA = Math.exp(-dt / DIRECTION_TAU_MIN);
    this.devSpeed = this.devSpeed * phiS + sig.speed * Math.sqrt(1 - phiS * phiS) * gaussian(this.rng);
    this.devAngle = this.devAngle * phiA + sig.angle * Math.sqrt(1 - phiA * phiA) * gaussian(this.rng);
    return this.current;
  }
}
