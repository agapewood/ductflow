/**
 * Unit system
 * -------------
 * Geometry: inches (centerline dimensions, as specified)
 * Flow:     CFM
 * Pressure: inches of water gauge (in. w.g.)
 * Velocity: feet per minute (fpm) for display, ft/s internally
 *
 * All internal math is done in ft / lbm / s so the Reynolds number and
 * Darcy-Weisbach come out dimensionally correct.
 */

export const IN_PER_FT = 12;
export const FT2_PER_IN2 = 1 / 144;
export const PA_PER_INWG = 249.08891;
/** 1 in. w.g. = 5.2022 lbf/ft^2 (water at 4 C, standard gravity) */
export const INWG_PER_PSF = 1 / 5.2022;
export const GC = 32.174; // lbm*ft/(lbf*s^2)

export const inToFt = (inches: number) => inches / IN_PER_FT;
export const ftToIn = (ft: number) => ft * IN_PER_FT;

/** Circular duct area, ft^2, from diameter in inches */
export function circleAreaFt2(diameterIn: number): number {
  const rFt = inToFt(diameterIn) / 2;
  return Math.PI * rFt * rFt;
}

/** Velocity in ft/min from CFM and diameter (in) */
export function velocityFpm(cfm: number, diameterIn: number): number {
  const a = circleAreaFt2(diameterIn);
  return a > 1e-9 ? cfm / a : 0;
}

/** Velocity in ft/s */
export function velocityFps(cfm: number, diameterIn: number): number {
  return velocityFpm(cfm, diameterIn) / 60;
}

/** Velocity pressure in in. w.g. from velocity in ft/min */
export function velocityPressureInWg(vFpm: number, rho: number): number {
  const vFps = vFpm / 60;
  const psf = 0.5 * rho * vFps * vFps / GC;
  return psf * INWG_PER_PSF;
}

/** Air density, lbm/ft^3, from dry-bulb temp (F) and altitude (ft) */
export function airDensity(tempF: number, altitudeFt: number): number {
  const tRankine = tempF + 459.67;
  const pressureRatio = Math.pow(1 - 6.8756e-6 * Math.max(0, altitudeFt), 5.2559);
  // ideal gas: p = 2116.2 psf at sea level, R_air = 53.35 ft*lbf/(lbm*R)
  return (2116.2 * pressureRatio) / (53.35 * tRankine);
}

/**
 * Dynamic viscosity of air, lbm/(ft*s), via Sutherland's law.
 * mu_SI(T) = 1.458e-6 * T^1.5 / (T + 110.4)  [Pa*s], T in K
 * 1 Pa*s = 0.6719689 lbm/(ft*s)
 */
export function airViscosity(tempF: number): number {
  const tK = (tempF - 32) * (5 / 9) + 273.15;
  const muSi = (1.458e-6 * Math.pow(tK, 1.5)) / (tK + 110.4);
  return muSi * 0.6719689;
}

export function toDisplayPressure(inWg: number, unit: 'inwg' | 'pa' | 'psi'): number {
  if (unit === 'pa') return inWg * PA_PER_INWG;
  if (unit === 'psi') return inWg / 27.6799;
  return inWg;
}

export const pressureUnitLabel = (u: 'inwg' | 'pa' | 'psi') =>
  u === 'pa' ? 'Pa' : u === 'psi' ? 'psi' : 'in. w.g.';

export function fmt(n: number, digits = 2): string {
  if (!isFinite(n)) return '—';
  const a = Math.abs(n);
  if (a === 0) return (0).toFixed(digits);
  if (a < 0.01) return n.toFixed(4);
  if (a >= 100000) return n.toExponential(2);
  return n.toFixed(digits);
}
