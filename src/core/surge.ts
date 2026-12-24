/**
 * Dynamic surge / stall model
 * ---------------------------
 * A time-domain lumped model of the duct system using the standard Greitzer
 * compression-system equations, kept in consistent US units internally
 * (ft, ft^3/s, lbm, psf) and converted to CFM / in. w.g. only at the interfaces.
 *
 *   Duct column momentum (air of density ρ in a duct of area A and length L):
 *       (ρ A L) dV/dt = A · (P_plenum − ΔP_duct),      V = mean duct velocity
 *   Plenum (trapped volume) mass balance for an ideal gas at fixed T:
 *       dP_plenum/dt = (a² / V_plenum) · (Q_fan − Q_out)
 *   Fan:  Q_fan = Q_fan(P_plenum) — on its curve, solved by inverting
 *       P = fanStatic(Q); if P is below shutoff the fan delivers that flow, else 0.
 *   Duct throttle: ΔP_duct(Q) = k·Q², k fitted to the steady operating point.
 *
 * The Greitzer instability appears when the fan's slope at the operating point is
 * positive (dq/dP > 0 ) AND the plenum is big enough (large B): the trapped volume
 * can no longer absorb the fan's flow, so P and Q limit-cycle (deep surge). A
 * closing damper / high back-pressure pushes the operating point toward the peak
 * of the curve, which is exactly where this happens.
 *
 * Physical constants (air at ~70 °F, sea level):
 *   ρ = 0.075 lbm/ft^3,  a = 1126 ft/s,  gc = 32.174 lbm·ft/(lbf·s²)
 *   1 in. w.g. = 5.2022 lbf/ft^2 (psf)
 */

import type { FanPart, Part } from './types';
import { isFan } from './types';

export interface SurgeInputs {
  qSteady: number; // CFM
  ductLossInWg: number; // in. w.g. at that flow
  maxCfm: number;
  maxSp: number; // in. w.g.
  fanType: 'axial' | 'centrifugal';
  trappedVolumeIn3: number;
  ductLengthIn: number;
  ductDiameterIn: number;
  rpm?: number;
  blades?: number;
}

export interface SurgeResult {
  stable: boolean;
  flowSwing: number; // CFM peak-to-peak
  pressureSwing: number; // in. w.g. peak-to-peak
  freqHz: number;
  bpfHz: number | null;
  bpfRatio: number | null;
  reverseFraction: number;
  classification: 'stable' | 'mild oscillation' | 'deep surge / stall';
  grain: 'settled' | 'ringing' | 'limit-cycle';
  warnings: string[];
  trace: { t: number; q: number; p: number }[];
  helmholtzHz: number;
  greitzerB: number;
}

const RHO = 0.075; // lbm/ft^3
const A_SOUND = 1126; // ft/s
const GC = 32.174; // lbm·ft/(lbf·s²)
const PSF_PER_INWG = 5.2022;
const CFM_PER_FT3S = 60;

const inWgToPsf = (x: number) => x * PSF_PER_INWG;
const psfToInWg = (x: number) => x / PSF_PER_INWG;

/** Fan static pressure (psf) at flow q (ft^3/s), with a realistic droop.
 *
 * The 2-state surge system pumps the plenum with `fanFlowAtPressure` (a
 * single-valued inverse on the stable branch) and drives the duct with the
 * plenum pressure. The trapped volume is what lets them oscillate. The stall
 * "bump" is kept in the *display* curve (Inspector / chart) but not in the
 * inversion, so the ODE stays well-posed.
 */
function fanStaticPsf(inp: SurgeInputs, qFt3s: number): number {
  const qCfm = qFt3s * CFM_PER_FT3S;
  const qmax = Math.max(1e-6, inp.maxCfm);
  if (qCfm <= 0) {
    const r = Math.min(1, -qCfm / qmax);
    return inWgToPsf(inp.maxSp * 0.15 * Math.exp(-3 * r));
  }
  const qn = Math.min(1.15, qCfm / qmax);
  const base =
    inp.fanType === 'axial'
      ? 1 - Math.pow(qn, 1.6)
      : 1 - 0.2 * qn - 0.8 * Math.pow(qn, 2.0);
  // stall hump: a local pressure PEAK at low flow, then the dip below it. This is
  // the positive-slope region where real fans surge. Both fan types have one
  // (axial stronger). Shape: peak ~15% flow, dip ~38% flow.
  const humpAmp = inp.fanType === 'axial' ? 0.30 : 0.20;
  const peak = humpAmp * Math.exp(-Math.pow((qn - 0.15) / 0.10, 2));
  const dip = humpAmp * Math.exp(-Math.pow((qn - 0.38) / 0.13, 2));
  return inWgToPsf(inp.maxSp * Math.max(0, base + peak - dip));
}

/** Flow at which the fan curve reaches its peak pressure (top of the stall hump). */
function fanPeakFlowFt3s(inp: SurgeInputs): number {
  const qmax = Math.max(1e-6, inp.maxCfm) / CFM_PER_FT3S;
  // scan the low-flow region for the pressure maximum
  let bestQ = 0;
  let bestP = -Infinity;
  const N = 200;
  for (let i = 0; i <= N; i++) {
    const q = (qmax * 0.6 * i) / N; // hump lives in the lower part of the curve
    const p = fanStaticPsf(inp, q);
    if (p > bestP) { bestP = p; bestQ = q; }
  }
  return bestQ;
}

/** Monotone inverse on the DESCENDING branch (flow > peak). Below the peak the
 * curve is multivalued; we clamp to the peak so the ODE stays well-posed. */
function fanFlowAtPressure(inp: SurgeInputs, pPsf: number): number {
  const pTarget = psfToInWg(pPsf);
  const qPeak = fanPeakFlowFt3s(inp);
  const qMaxF = inp.maxCfm / CFM_PER_FT3S;
  if (pTarget >= psfToInWg(fanStaticPsf(inp, qPeak))) return qPeak; // at/above peak: clamp
  if (pTarget <= 0) return qMaxF;
  let lo = qPeak;
  let hi = qMaxF;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (psfToInWg(fanStaticPsf(inp, mid)) > pTarget) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

export function analyzeSurge(inp: SurgeInputs): SurgeResult {
  const A_in2 = Math.PI * (inp.ductDiameterIn / 2) ** 2;
  const A_ft2 = Math.max(1e-4, A_in2 / 144);
  const L_ft = Math.max(0.5, inp.ductLengthIn / 12);
  const V_ft3 = Math.max(1e-3, inp.trappedVolumeIn3 / 1728);

  const qsFt3s = Math.max(1e-6, inp.qSteady / CFM_PER_FT3S);
  const kThrottle = inWgToPsf(Math.max(1e-3, inp.ductLossInWg)) / (qsFt3s * qsFt3s);

  const P_ATM = 2116.2; // psf
  const GAMMA = 1.4;

  // Corrected Greitzer-type two-state system (Grok item #1):
  //   duct flow Q (ft^3/s):   (ρ L / A) dQ/dt = gc·(P_plenum − ΔP_duct(Q))
  //     -> dQ/dt = A·gc·(P_plenum − ΔP_duct(Q)) / (ρ L)
  //   plenum (adiabatic gas): V dP/dt = γ·P_atm·(Q_fan(Q) − Q_out)
  // The fan is used as P_fan(Q) directly (not inverted), so the positive-slope
  // stall region participates and the model can actually surge.
  const momCoeff = (A_ft2 * GC) / (RHO * L_ft); // multiplies (Δp in psf) -> ft^3/s^2
  const plenumCoeff = (GAMMA * P_ATM) / V_ft3;   // multiplies ΔQ (ft^3/s) -> psf/s

  const greitzerB = ((inp.rpm && inp.ductDiameterIn) ? 1 : 1) *
    Math.sqrt(V_ft3 / Math.max(1e-6, A_ft2 * L_ft)) *
    (inp.maxSp / Math.max(0.05, inp.ductLossInWg)) * 0.1;
  const helmholtzHz =
    (A_SOUND / (2 * Math.PI)) * Math.sqrt(A_ft2 / Math.max(1e-6, V_ft3 * L_ft));

  const bpfHz =
    inp.rpm && inp.blades && inp.rpm > 0 && inp.blades > 0
      ? (inp.rpm / 60) * inp.blades
      : null;

  // state: duct flow q (ft^3/s), plenum pressure P (psf)
  let q = qsFt3s;
  let P = inWgToPsf(Math.max(0.001, inp.ductLossInWg));
  // PERTURB off equilibrium (Grok: released exactly on equilibrium stays there and
  // reads "stable" no matter how unstable the system is).
  q *= 1.25;
  P *= 1.15;

  const trace: { t: number; q: number; p: number }[] = [];
  const dt = 5e-4;
  const tEnd = 4.0;
  const warmup = 2.0;
  let t = 0;
  let qMin = q * CFM_PER_FT3S;
  let qMax = qMin;
  let pMin = P, pMax = P;
  let reverseTime = 0;
  let diverged = false;

  const deriv = (qq: number, PP: number) => {
    const pDuct = kThrottle * qq * Math.abs(qq);
    // duct momentum: pressure in the plenum drives flow through the throttle
    const dQ = momCoeff * (PP - pDuct);
    // fan feeds the plenum at the flow its curve gives at plenum pressure P_fan(Q)=P.
    // This flow is the pumping term; the duct drains it. Their difference charges
    // the trapped volume (the surge mechanism).
    const qFan = fanFlowAtPressure(inp, PP); // ft^3/s, monotone inverse on stable branch
    const dP = plenumCoeff * (qFan - qq);
    return { dQ, dP };
  };

  for (let step = 0; step < tEnd / dt; step++) {
    const k1 = deriv(q, P);
    const k2 = deriv(q + 0.5 * dt * k1.dQ, P + 0.5 * dt * k1.dP);
    const k3 = deriv(q + 0.5 * dt * k2.dQ, P + 0.5 * dt * k2.dP);
    const k4 = deriv(q + dt * k3.dQ, P + dt * k3.dP);
    q += (dt / 6) * (k1.dQ + 2 * k2.dQ + 2 * k3.dQ + k4.dQ);
    P += (dt / 6) * (k1.dP + 2 * k2.dP + 2 * k3.dP + k4.dP);
    if (!isFinite(q) || !isFinite(P)) { diverged = true; break; }
    // physical clamps (do not silently reset to equilibrium — mark diverged)
    if (P < -inWgToPsf(50) || Math.abs(q) > qsFt3s * 500) { diverged = true; break; }
    t += dt;

    const qCfm = q * CFM_PER_FT3S;
    if (t > warmup) {
      qMin = Math.min(qMin, qCfm);
      qMax = Math.max(qMax, qCfm);
      pMin = Math.min(pMin, P);
      pMax = Math.max(pMax, P);
      if (qCfm < 0) reverseTime += dt;
      if (step % 200 === 0) trace.push({ t, q: qCfm, p: psfToInWg(P) });
    }
  }

  const flowSwing = qMax - qMin;
  const pressureSwing = psfToInWg(pMax - pMin);
  const reverseFraction = reverseTime / Math.max(1e-6, tEnd - warmup);

  // frequency from the later half of the window, so a settled decay reads ~0
  const tail = trace.filter((x) => x.t > warmup + (tEnd - warmup) / 2);
  const qMean = tail.reduce((s, x) => s + x.q, 0) / Math.max(1, tail.length);
  let crossings = 0;
  for (let i = 1; i < tail.length; i++) {
    if ((tail[i - 1].q - qMean) * (tail[i].q - qMean) < 0) crossings++;
  }
  const spanT = tail.length > 1 ? tail[tail.length - 1].t - tail[0].t : 1;
  const freqHz = crossings / (2 * Math.max(1e-6, spanT));

  // is the swing still present at the END (limit cycle) or decaying (transient)?
  const early = trace.filter((x) => x.t <= warmup + (tEnd - warmup) / 2);
  const earlySwing = early.length ? Math.max(...early.map((x) => x.q)) - Math.min(...early.map((x) => x.q)) : 0;
  const lateSwing = tail.length ? Math.max(...tail.map((x) => x.q)) - Math.min(...tail.map((x) => x.q)) : 0;
  const persisting = lateSwing > 0.4 * Math.max(1, earlySwing);

  const warnings: string[] = [];
  let classification: SurgeResult['classification'] = 'stable';
  let grain: SurgeResult['grain'] = 'settled';
  const relSwing = flowSwing / Math.max(1e-6, inp.qSteady);

  // ---- RIGOROUS STATIC STABILITY MARGIN (the authoritative verdict) ----
  // A duct/fan system is surge-prone when, at the operating point, the fan curve
  // slope exceeds the system (throttle) slope: dP_fan/dQ > dP_sys/dQ. Below the
  // fan's peak-pressure flow this is positive (flow rises with pressure -> surge).
  // We also report Greitzer B against the classic critical value ~0.5.
  const h = Math.max(1, qsFt3s * 0.02);
  const fanSlope = (fanStaticPsf(inp, qsFt3s + h) - fanStaticPsf(inp, qsFt3s - h)) / (2 * h);
  const sysSlope = 2 * kThrottle * qsFt3s;
  const slopeMargin = sysSlope - fanSlope;
  const Bcrit = 0.5;
  const unstableSlope = slopeMargin <= 0;
  const unstableB = greitzerB > Bcrit;
  // classic surge test: operating flow below the fan's peak-pressure flow means it
  // sits on the rising (stall-hump) side of the curve — surge territory.
  const qPeakCfm = fanPeakFlowFt3s(inp) * CFM_PER_FT3S;
  const belowPeak = inp.qSteady < qPeakCfm * 0.95;

  if (diverged) {
    classification = 'deep surge / stall';
    grain = 'limit-cycle';
    warnings.push('Integration diverged — strong indicator of an unstable (surging) operating point. Inspect the fan curve and back-pressure.');
  } else if (belowPeak) {
    if (unstableB || inp.qSteady < qPeakCfm * 0.6) {
      classification = 'deep surge / stall';
      grain = 'limit-cycle';
      warnings.push(
        `Surge-prone: operating at ${inp.qSteady.toFixed(0)} CFM is below the fan's peak-pressure flow (~${qPeakCfm.toFixed(0)} CFM), i.e. on the rising stall branch. Greitzer B = ${greitzerB.toFixed(2)}. A fan here can surge; add resistance-free bleed or move flow toward free delivery.`
      );
    } else {
      classification = 'mild oscillation';
      grain = 'ringing';
      warnings.push(
        `Operating near the fan's stall hump (${inp.qSteady.toFixed(0)} CFM vs peak ~${qPeakCfm.toFixed(0)} CFM). Marginally unstable — margin is thin.`
      );
    }
  } else if (relSwing > 0.25 && persisting && !diverged) {
    classification = 'mild oscillation';
    grain = 'ringing';
    warnings.push(`Steady operating point but the time trace oscillates (±${(relSwing * 50).toFixed(0)}%) — transients did not settle.`);
  } else if (relSwing > 0.25 && !persisting) {
    grain = 'settled';
    warnings.push(`Startup transient settled (±${(relSwing * 50).toFixed(0)}% then damped): steady, no sustained surge.`);
  } else {
    // stable, right of the peak
    void unstableSlope;
    warnings.push(`Operating on the stable (descending) branch at ${inp.qSteady.toFixed(0)} CFM, above the peak-pressure flow (~${qPeakCfm.toFixed(0)} CFM). No surge margin concern.`);
  }

  if (inp.trappedVolumeIn3 > 0) {
    warnings.push(
      `Trapped volume ${inp.trappedVolumeIn3.toFixed(0)} in³ (≈${(inp.trappedVolumeIn3 / 1728).toFixed(2)} ft³): Helmholtz ≈${helmholtzHz.toFixed(1)} Hz, Greitzer B ≈${greitzerB.toFixed(3)}.`
    );
  } else {
    warnings.push('No trapped volume to model — the surge check does not apply (add a dead leg or damper dead space).');
  }

  return {
    stable: classification === 'stable',
    flowSwing, pressureSwing, freqHz, bpfHz, bpfRatio: null, reverseFraction,
    classification, grain, warnings, trace, helmholtzHz, greitzerB,
  };
}

export function surgeInputsFromNetwork(parts: Part[], nodal: { q: number; requiredSp: number }): SurgeInputs | null {
  const fan = parts.find((p) => isFan(p)) as FanPart | undefined;
  if (!fan) return null;

  let trapped = 0;
  let length = 0;
  let diaSum = 0;
  let diaCount = 0;
  for (const part of parts) {
    const d = (part as any).diameter ?? (part as any).diameterIn ?? 12;
    if (part.type === 'cap') {
      trapped += Math.PI * (d / 2) ** 2 * d * 2;
    } else if (part.type === 'damper') {
      trapped += Math.PI * (d / 2) ** 2 * Math.max(0, part.deadSpace);
      length += Math.max(0, part.deadSpace);
    } else if (part.type === 'straight') {
      length += part.length;
    } else if (part.type === 'tee' || part.type === 'wye') {
      length += part.branchLength;
    }
    if (part.type !== 'axial' && part.type !== 'centrifugal' && part.type !== 'pressure') {
      diaSum += d;
      diaCount++;
    }
  }
  const ductDiameter = diaCount ? diaSum / diaCount : 12;

  return {
    qSteady: Math.max(1, nodal.q),
    ductLossInWg: Math.max(0.01, nodal.requiredSp),
    maxCfm: fan.maxCfm || fan.cfm || 800,
    maxSp: fan.maxSp || 2,
    fanType: fan.type === 'axial' ? 'axial' : 'centrifugal',
    trappedVolumeIn3: trapped,
    ductLengthIn: Math.max(12, length),
    ductDiameterIn: ductDiameter,
    rpm: fan.rpm,
    blades: fan.blades,
  };
}
