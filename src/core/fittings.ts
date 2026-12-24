/**
 * Fitting loss coefficients (ASHRAE-style).
 *
 * Every coefficient in this file is a curve fit to published round-duct
 * fitting data (ASHRAE Fundamentals Ch. 21 / Duct Fitting Database). They are
 * deliberately centralised here so they can be swapped for a measured fitting
 * database later without touching the solver.
 */

import type { MaterialKey } from './types';

export const MATERIALS: Record<MaterialKey, { label: string; roughnessFt: number }> = {
  galvanized: { label: 'Galvanized steel', roughnessFt: 0.0005 },
  aluminum: { label: 'Aluminum', roughnessFt: 0.00016 },
  stainless: { label: 'Stainless steel', roughnessFt: 0.00016 },
  flex: { label: 'Flexible duct', roughnessFt: 0.003 },
  pvc: { label: 'PVC / smooth plastic', roughnessFt: 0.000005 },
  concrete: { label: 'Concrete', roughnessFt: 0.001 },
};

export const deg2rad = (d: number) => (d * Math.PI) / 180;
export const rad2deg = (r: number) => (r * 180) / Math.PI;

/**
 * Smooth (sweep) 90 deg elbow, K vs R/D, from ASHRAE round elbow table.
 * R = centerline bend radius, D = duct diameter.
 */
const SWEEP90: Array<[number, number]> = [
  [0.5, 0.71],
  [0.75, 0.5],
  [1.0, 0.35],
  [1.5, 0.22],
  [2.0, 0.19],
  [2.5, 0.17],
  [3.0, 0.16],
  [4.0, 0.15],
  [6.0, 0.14],
];

/** log-log interpolation of the sweep-90 table, clamped at the ends */
function sweep90K(rOverD: number): number {
  const rd = Math.max(SWEEP90[0][0], Math.min(SWEEP90[SWEEP90.length - 1][0], rOverD));
  for (let i = 0; i < SWEEP90.length - 1; i++) {
    const [x0, y0] = SWEEP90[i];
    const [x1, y1] = SWEEP90[i + 1];
    if (rd >= x0 && rd <= x1) {
      const t = Math.log(rd / x0) / Math.log(x1 / x0);
      return Math.exp(Math.log(y0) + t * (Math.log(y1) - Math.log(y0)));
    }
  }
  return SWEEP90[SWEEP90.length - 1][1];
}

/** Mitered (sharp) 90 deg elbow, no turning vanes. */
export const MITERED90_K = 1.3;

/**
 * Elbow loss coefficient.
 * K(angle) = K90 * (angle/90)^p, p = 0.9 mitered / 0.6 smooth.
 * This reproduces the ASHRAE trend that loss falls faster than linearly with
 * bend angle; it is an approximation for angles other than 90 deg.
 */
export function elbowK(
  diameterIn: number,
  angleDeg: number,
  kind: 'sharp' | 'sweep',
  insideRadiusIn: number
): { k: number; rOverD: number; centerlineRadiusIn: number; notes: string[] } {
  const notes: string[] = [];
  const theta = Math.max(1, Math.min(180, angleDeg));
  const d = Math.max(0.5, diameterIn);
  let k90: number;
  let rOverD: number;
  let centerlineRadiusIn: number;

  if (kind === 'sharp') {
    k90 = MITERED90_K;
    centerlineRadiusIn = d / 2;
    rOverD = 0.5;
    notes.push('Mitered corner, no turning vanes — worst-case elbow.');
  } else {
    const ri = Math.max(0, insideRadiusIn);
    centerlineRadiusIn = ri + d / 2;
    rOverD = centerlineRadiusIn / d;
    k90 = sweep90K(rOverD);
    if (rOverD < 0.5) notes.push('R/D below 0.5: outside the fitted table, clamped.');
    if (rOverD > 6) notes.push('R/D above 6: diminishing returns, clamped at K=0.14.');
  }

  const p = kind === 'sharp' ? 0.9 : 0.6;
  const k = k90 * Math.pow(theta / 90, p);
  if (theta > 90) notes.push('Angles above 90° are outside normal fitting practice.');
  return { k, rOverD, centerlineRadiusIn, notes };
}

/**
 * Gradual contraction (reducer), included angle theta, area ratio.
 * K = (1 - A2/A1) * (0.1 + 0.4 sin^2(theta/2))
 * Limits: theta -> 180 (sudden) gives the classic 0.5*(1-A2/A1).
 */
function contractionK(areaRatio: number, thetaDeg: number): number {
  const s = Math.sin(deg2rad(Math.min(180, Math.max(1, thetaDeg))) / 2);
  return (1 - areaRatio) * (0.1 + 0.4 * s * s);
}

/**
 * Gradual expansion (diffuser), included angle theta, area ratio A1/A2 < 1.
 * K = (1 - A1/A2)^2 * (1 - exp(-theta/50))
 * Limits: theta -> 180 gives the sudden-expansion value (1-A1/A2)^2;
 * theta -> 0 gives no loss, as a zero-angle diffuser should.
 */
function expansionK(areaRatio: number, thetaDeg: number): number {
  const theta = Math.min(180, Math.max(1, thetaDeg));
  const base = Math.pow(1 - areaRatio, 2);
  return base * (1 - Math.exp(-theta / 50));
}

export interface ConeResult {
  k: number;
  angleDeg: number;
  areaRatio: number;
  notes: string[];
  direction: 'contraction' | 'expansion' | 'straight';
}

export function coneK(dIn: number, dOut: number, lengthIn: number): ConeResult {
  const a1 = Math.PI * (dIn / 2) ** 2;
  const a2 = Math.PI * (dOut / 2) ** 2;
  const notes: string[] = [];
  if (Math.abs(dIn - dOut) < 1e-6) {
    return { k: 0, angleDeg: 0, areaRatio: 1, notes: ['Equal diameters — behaves as straight duct.'], direction: 'straight' };
  }
  const theta = lengthIn > 1e-6
    ? rad2deg(2 * Math.atan(Math.abs(dOut - dIn) / (2 * lengthIn)))
    : 180;
  if (lengthIn <= 1e-6) notes.push('Zero length cone treated as a sudden area change.');

  let k: number;
  let direction: ConeResult['direction'];
  let areaRatio: number;
  if (dOut < dIn) {
    direction = 'contraction';
    areaRatio = a2 / a1;
    k = contractionK(areaRatio, theta);
  } else {
    direction = 'expansion';
    areaRatio = a1 / a2;
    k = expansionK(areaRatio, theta);
  }
  if (theta > 45) notes.push(`Included angle ${theta.toFixed(0)}° — flow separation likely, loss is optimistic.`);
  if (theta > 60) notes.push('Above 60° the transition behaves closer to a sudden change.');
  return { k, angleDeg: theta, areaRatio, notes, direction };
}

/** Implicit Colebrook-White friction factor, solved by fixed-point iteration. */
export function frictionFactor(re: number, relRoughness: number): number {
  if (re < 1) return 0.02;
  if (re < 2300) return 64 / Math.max(re, 1);
  // Swamee-Jain as the starting point
  let f = 0.25 / Math.pow(Math.log10(relRoughness / 3.7 + 5.74 / Math.pow(re, 0.9)), 2);
  for (let i = 0; i < 40; i++) {
    const rhs = -2 * Math.log10(relRoughness / 3.7 + 2.51 / (re * Math.sqrt(f)));
    const fNext = 1 / (rhs * rhs);
    if (Math.abs(fNext - f) < 1e-12) break;
    f = fNext;
  }
  return f;
}

/**
 * Square tee (90°) diverging loss — ASHRAE Handbook—Fundamentals 2025 Ch. 21
 * supplement fitting 5-22 (Idelchik Diagram 7-22), common-leg velocity-pressure
 * basis (C_c,b / C_c,s). Basis conversion to a leg's own VP is done by the caller
 * (topology.ts): K_leg = K_common · (V_common/V_leg)².
 *
 * Note the MAIN leg can be NEGATIVE (static regain) at low branch split — that is
 * real and expected, not a bug.
 *
 * Table (branches): rows A_b/A_c, cols Q_b/Q_c. We interpolate bilinearly and
 * clamp outside the tabulated range.
 *
 * Sources: ASHRAE Fitting_Loss_Coefficients supplement §5-22
 * (xp20.ashrae.org/SupplementalFiles/PHVAC9/Fitting_Loss_Coefficients.pdf),
 * cross-checked with AFT/Datacor Idelchik worked example (straight K −0.064).
 */
const TEE_QS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];

// branch C_c,b  (rows: A_b/A_c = 0.5, 1.0, 2.0)
const TEE_BRANCH: Array<{ ar: number; row: number[] }> = [
  { ar: 0.5, row: [0.62, 0.48, 0.40, 0.40, 0.48, 0.60, 0.78, 1.1, 1.5] },
  { ar: 1.0, row: [0.67, 0.55, 0.46, 0.37, 0.32, 0.29, 0.29, 0.30, 0.37] },
  { ar: 2.0, row: [0.60, 0.52, 0.43, 0.33, 0.24, 0.17, 0.15, 0.17, 0.21] },
];
// through C_c,s  (same rows)
const TEE_THROUGH: Array<{ ar: number; row: number[] }> = [
  { ar: 0.5, row: [-0.03, -0.06, -0.05, 0.0, 0.06, 0.12, 0.19, 0.27, 0.35] },
  { ar: 1.0, row: [-0.02, -0.04, -0.04, -0.01, 0.06, 0.13, 0.22, 0.30, 0.38] },
  { ar: 2.0, row: [0.10, 0.08, 0.06, 0.03, 0.0, -0.01, -0.02, -0.02, -0.03] },
];

/** Interpolate a two-axis table: pick/interpolate rows by area ratio, then by split. */
function tableInterp(rows: Array<{ ar: number; row: number[] }>, ar: number, qbQc: number): number {
  // row interpolation by area ratio
  const sorted = [...rows].sort((a, b) => a.ar - b.ar);
  let lower = sorted[0];
  let upper = sorted[sorted.length - 1];
  if (ar <= lower.ar) upper = lower;
  else if (ar >= upper.ar) lower = upper;
  else {
    for (let i = 0; i < sorted.length - 1; i++) {
      if (ar >= sorted[i].ar && ar <= sorted[i + 1].ar) { lower = sorted[i]; upper = sorted[i + 1]; break; }
    }
  }
  const rt = lower.ar === upper.ar ? 0 : (ar - lower.ar) / (upper.ar - lower.ar);
  const rowVals = lower.row.map((v, i) => v + (upper.row[i] - v) * rt);
  // column interpolation by Q_b/Q_c
  const x = Math.max(TEE_QS[0], Math.min(TEE_QS[TEE_QS.length - 1], qbQc));
  for (let i = 0; i < TEE_QS.length - 1; i++) {
    if (x >= TEE_QS[i] && x <= TEE_QS[i + 1]) {
      const t = (x - TEE_QS[i]) / (TEE_QS[i + 1] - TEE_QS[i]);
      return rowVals[i] + (rowVals[i + 1] - rowVals[i]) * t;
    }
  }
  return rowVals[rowVals.length - 1];
}

export function teeK(
  commonDiameterIn: number,
  branchDiameterIn: number,
  branchFraction: number,
  branchAngleDeg: number
): { kThrough: number; kBranch: number; areaRatio: number; notes: string[] } {
  const notes: string[] = [];
  const dc = Math.max(0.5, commonDiameterIn);
  const db = Math.max(0.5, branchDiameterIn);
  const areaRatio = (db * db) / (dc * dc);
  const x = Math.max(0.1, Math.min(0.9, branchFraction));

  // ASHRAE 5-22 is a 90° square tee; other angles are not tabulated here.
  if (Math.abs(branchAngleDeg - 90) > 5) {
    notes.push(`ASHRAE 5-22 is tabulated for a 90° tee; using it at ${branchAngleDeg.toFixed(0)}° is approximate (use a wye for acute branches).`);
  }
  const kBranch = tableInterp(TEE_BRANCH, areaRatio, x);
  const kThrough = tableInterp(TEE_THROUGH, areaRatio, x);
  if (kThrough < 0) notes.push('Main-leg loss is negative — static regain in the through leg (ASHRAE 5-22 allows this).');
  if (areaRatio > 1.5) notes.push('Branch area well above the tabulated range — loss extrapolated.');
  if (areaRatio < 0.4) notes.push(`Branch/main area ratio ${areaRatio.toFixed(2)} is below the tabulated 0.5 row — a small tap like this is common but the K is extrapolated (±20%).`);
  if (x > 0.8) notes.push(`Branch takes ${(x * 100).toFixed(0)}% of the flow — the through leg is nearly stagnant.`);
  notes.push('ASHRAE 5-22 basis: common-leg velocity pressure (converted to leg basis by the solver).');

  return { kThrough, kBranch, areaRatio, notes };
}

/**
 * Converging (suction) tee / wye loss — a CONFLUENCE, not a split.
 *
 * In an extractor two streams merge into one, so ASHRAE 5-22 / 5-23 (both
 * DIVERGING: one stream split into two) must not be used. In particular their
 * through-leg "static regain" (a negative K at low split) is meaningless for a
 * merge, and applying the diverging basis conversion to a converging flow
 * inflates the branch K on the tap nearest the fan — which inverted the drop
 * split in the suction regression.
 *
 * CONSERVATIVE INTERIM MODEL (flagged, not a transcribed table):
 *   - straight (combined, downstream) leg: a 90° side stream enters the main with
 *     no axial momentum and must be accelerated to the combined velocity, so a
 *     momentum balance gives ζ_s = 1 − (Q_s/Q_c)² = 1 − (1 − x)², where
 *     x = Q_branch/Q_total. Always ≥ 0 (no static regain in a merge).
 *   - side / branch leg: flat constant 1.0 on the downstream basis. A wrong
 *     curve is worse than a flagged constant; real converging branch C values
 *     (ASHRAE DFDB ED5 class, Idelchik diagrams 7-20 / 7-29) still need to be
 *     transcribed and will replace this.
 *
 * Reference velocity pressure is the DOWNSTREAM COMBINED leg (the flow after the
 * merge), unlike 5-22's upstream common. `split` is Q_branch / Q_total.
 */
export function convergingTeeK(
  commonDiameterIn: number,
  branchDiameterIn: number,
  branchFraction: number
): { kStraight: number; kBranch: number; areaRatio: number; notes: string[] } {
  const notes: string[] = [];
  const dc = Math.max(0.5, commonDiameterIn);
  const db = Math.max(0.5, branchDiameterIn);
  const areaRatio = (db * db) / (dc * dc);
  const x = Math.max(0.01, Math.min(0.99, branchFraction));
  const kStraight = Math.max(0, 1 - (1 - x) * (1 - x));
  const kBranch = 1.0;
  notes.push('Converging (suction) tee: momentum straight-leg model + flat branch C = 1.0, referenced to the downstream combined leg. Interim — replace with transcribed ED5 / Idelchik 7-29 coefficients.');
  return { kStraight, kBranch, areaRatio, notes };
}
/**
 * Wye (acute-angle branch) diverging loss — ASHRAE supplement fitting 5-23
 * (Idelchik Diagram 7-21), common-leg VP basis. Published for 30° and 45°.
 * Between/around those we interpolate; below 30° we clamp to 30° (no published
 * 20° data) and say so.
 *
 * Branch C_c,b at Q_b/Q_c = 0.5, by A_b/A_c:
 *   A_b/A_c=0.5: 30°→0.18, 45°→0.40 ; main C_c,s at V_s/V_c=0.5 → ~0.10
 */
const WYE_AR = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8];
const WYE_BRANCH_30 = [15.0, 2.5, 0.76, 0.27, 0.18, 0.16, 0.15, 0.15];
const WYE_BRANCH_45 = [16.0, 3.2, 1.2, 0.54, 0.40, 0.35, 0.32, 0.31];

function interp1(xs: number[], ys: number[], x: number): number {
  const xc = Math.max(xs[0], Math.min(xs[xs.length - 1], x));
  for (let i = 0; i < xs.length - 1; i++) {
    if (xc >= xs[i] && xc <= xs[i + 1]) {
      const t = (xc - xs[i]) / (xs[i + 1] - xs[i]);
      return ys[i] + (ys[i + 1] - ys[i]) * t;
    }
  }
  return ys[ys.length - 1];
}

export function wyeK(
  commonDiameterIn: number,
  branchDiameterIn: number,
  branchFraction: number,
  branchAngleDeg: number
): { kThrough: number; kBranch: number; areaRatio: number; notes: string[] } {
  const notes: string[] = [];
  const dc = Math.max(0.5, commonDiameterIn);
  const db = Math.max(0.5, branchDiameterIn);
  const areaRatio = (db * db) / (dc * dc);
  const theta = branchAngleDeg;

  // branch C_c,b interpolated between the 30° and 45° tables, at split 0.5
  const bAt30 = interp1(WYE_AR, WYE_BRANCH_30, areaRatio);
  const bAt45 = interp1(WYE_AR, WYE_BRANCH_45, areaRatio);
  let kBranch: number;
  if (theta <= 30) {
    kBranch = bAt30;
    if (theta < 29.5) notes.push(`No published wye data below 30°; using the 30° value (a ${theta.toFixed(0)}° wye would be slightly lower).`);
  } else if (theta >= 45) {
    kBranch = bAt45;
    if (theta > 45.5) notes.push(`No published wye data above 45°; using the 45° value.`);
  } else {
    const t = (theta - 30) / 15;
    kBranch = bAt30 + (bAt45 - bAt30) * t;
  }
  // split dependence: ASHRAE 5-23 is tabulated at Q_b/Q_c = 0.5. The 0.6+0.8x
  // scale below is an INTERPOLATION away from that point, not published data —
  // so say so, and warn when the split is far from 0.5 where it is least reliable.
  const x = Math.max(0.1, Math.min(0.9, branchFraction));
  const splitFactor = 0.6 + 0.8 * x; // ~1.0 at x=0.5
  kBranch *= splitFactor;
  if (Math.abs(x - 0.5) > 0.2) {
    notes.push(`Branch split ${(x * 100).toFixed(0)}% is away from the tabulated ~50%; wye K here is an interpolation (±20%), not ASHRAE data.`);
  }

  // main (through) leg: 5-23 gives a small positive C_c,s (~0.1 at 50% split). A
  // constant 0.10 is an approximation across split/area — flagged, not claimed exact.
  const kThrough = 0.10;
  notes.push('ASHRAE 5-23 branch data at 30°/45°, ~50% split; through-K and off-50% scaling are approximations.');
  return { kThrough, kBranch, areaRatio, notes };
}

/**
 * Inline opposed-blade / multi-blade damper loss — ASHRAE Handbook—Fundamentals
 * damper table CR9-4 (Brown & Fellows) with the log-linear blade-angle
 * characteristic (Legg 1986 / ASHRAE 825-RP). Basis: upstream duct (face)
 * velocity pressure. `closed` is the fraction the blades are shut (0 = wide open,
 * 1 = shut). Blade angle θ = closed·80°.
 *
 * L/R≈0.5 row of CR9-4: θ=0°→0.52, 20°→2.25, 40°→12.3, 60°→119, 80°→1045.
 */
export function damperK(diameterIn: number, closed: number): { k: number; areaRatio: number; openAreaIn2: number; notes: string[] } {
  const c = Math.max(0, Math.min(0.97, closed));
  const thetaDeg = c * 80; // blade rotation from fully open
  const T: Array<[number, number]> = [
    [0, 0.52], [10, 0.93], [20, 2.25], [30, 5.44], [40, 12.3],
    [50, 34.0], [60, 119], [70, 393], [80, 1045],
  ];
  let k = T[T.length - 1][1];
  for (let i = 0; i < T.length - 1; i++) {
    if (thetaDeg >= T[i][0] && thetaDeg <= T[i + 1][0]) {
      const t = (thetaDeg - T[i][0]) / (T[i + 1][0] - T[i][0]);
      k = Math.exp(Math.log(T[i][1]) + t * (Math.log(T[i + 1][1]) - Math.log(T[i][1])));
      break;
    }
  }
  const alpha = Math.max(0.02, 1 - c);
  const d = Math.max(0.5, diameterIn);
  const fullArea = Math.PI * (d / 2) ** 2;
  const notes: string[] = ['ASHRAE CR9-4 opposed-blade damper, L/R~0.5, face velocity-pressure basis.'];
  if (c >= 0.95) notes.push('Damper nearly shut — check the fan can still pass this flow.');
  if (c > 0.85) notes.push('High damper loss: most of the fan pressure is being throttled here.');
  return { k, areaRatio: alpha, openAreaIn2: fullArea * alpha, notes };
}

/**
 * Loss of an orifice formed by a hole of d_hole in a cap of diameter d_duct,
 * with a small through-flow to the next section. Sharp-edged orifice:
 *   β = d_hole / d_duct
 *   K (referenced to the hole velocity) ≈ 0.5 + (1 - β²)² ... but referenced to
 * the main-bore velocity it is K_main = (1/β⁴ - 1)·0.5·... — we return K relative
 * to the main bore so it plugs straight into the solver as a minor loss.
 */
export function capOrificeK(diameterIn: number, holeDiameterIn: number): { k: number; beta: number; notes: string[] } {
  const d = Math.max(0.5, diameterIn);
  const h = Math.max(0, Math.min(d, holeDiameterIn));
  if (h <= 0) return { k: Infinity, beta: 0, notes: ['Sealed cap: no through-flow.'] };
  const beta = h / d;
  const m = beta * beta;
  // TERMINAL sharp-edged orifice to the surrounding space (no downstream
  // recovery), referenced to the main-duct velocity pressure: K = 1/(Cd²·m²).
  // (Idelchik Diagram 4-14 with recovery would be lower; a cap jet does not
  // recover, so this is the right form here.)
  const cd = 0.6;
  const k = 1 / (cd * cd * m * m);
  const notes: string[] = ['Sharp-edged orifice to a space, duct velocity-pressure basis (Cd≈0.6).'];
  if (beta < 0.1) notes.push('Very small bleed hole — tiny purge flow, mainly a pressure bleed.');
  if (beta > 0.85) notes.push('Hole nearly the full bore — behaves more like an open end than an orifice.');
  return { k, beta, notes };
}

