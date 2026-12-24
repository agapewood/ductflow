/**
 * Stall-margin check (static only).
 *
 * Why this replaced a dynamic ODE: at HVAC/industrial-exhaust pressures (~0.5–15
 * in. w.g., a few thousand fpm) duct air is incompressible and the Greitzer
 * surge/limit-cycle model is the wrong phenomenon (it is a compressor-plenum
 * instability). A time-domain ODE here was measuring transients, not stall. What
 * an engineer actually checks is simple: is the fan operating to the LEFT of its
 * peak-pressure flow (the rising/stall side of its curve)?
 *
 * That check needs the fan's real peak-pressure flow. A two-parameter cartoon
 * curve (free-delivery CFM + shutoff static) has no reliable peak, so unless the
 * caller supplies one we say "unknown" — we do not invent a peak and we never
 * print "stable" from a guess.
 */

export interface StallInputs {
  /** steady operating flow, CFM */
  qSteady: number;
  /** required static at that flow, in. w.g. */
  requiredInWg: number;
  /** fan free-delivery flow, CFM */
  maxCfm: number;
  /** fan shutoff static, in. w.g. */
  maxSp: number;
  fanType: 'axial' | 'centrifugal';
  /** user-supplied peak-pressure flow (CFM) from a real/measured curve, if known */
  peakFlowCfm?: number;
}

export type StallClass = 'stall-risk' | 'stable' | 'unknown';

export interface StallResult {
  classification: StallClass;
  /** the peak flow the verdict used, if supplied */
  peakFlowCfm: number | null;
  operatingCfm: number;
  /** true when the operating point is left of the supplied peak (rising side) */
  leftOfPeak: boolean | null;
  warnings: string[];
}

export function analyzeStall(inp: StallInputs): StallResult {
  const warnings: string[] = [];
  const op = inp.qSteady;

  if (inp.peakFlowCfm && inp.peakFlowCfm > 0) {
    const left = op < inp.peakFlowCfm * 0.95; // 5% guard band around the peak
    if (left) {
      warnings.push(
        `Operating at ${op.toFixed(0)} CFM is left of the stated peak-pressure flow (${inp.peakFlowCfm.toFixed(0)} CFM) — the fan is on its rising/stall side. Confirm against the manufacturer curve before buying.`
      );
      return { classification: 'stall-risk', peakFlowCfm: inp.peakFlowCfm, operatingCfm: op, leftOfPeak: true, warnings };
    }
    return {
      classification: 'stable',
      peakFlowCfm: inp.peakFlowCfm,
      operatingCfm: op,
      leftOfPeak: false,
      warnings,
    };
  }

  // No peak supplied: a cartoon curve has no trustworthy peak. Say so; do not guess.
  warnings.push(
    'Stall margin unknown — a shutoff-plus-free-delivery curve has no reliable peak-pressure point. Enter the fan\'s peak-pressure flow (from its published curve) to check stall margin.'
  );
  return { classification: 'unknown', peakFlowCfm: null, operatingCfm: op, leftOfPeak: null, warnings };
}

export interface StallFromNetwork {
  q: number;
  requiredSp: number;
}

/** Build stall inputs from a solved network + the fan part, if a fan exists. */
export function stallInputsFromNetwork(
  parts: { type: string; maxCfm?: number; maxSp?: number; peakCfm?: number }[],
  nodal: StallFromNetwork
): StallInputs | null {
  const fan = parts.find((p) => p.type === 'centrifugal' || p.type === 'axial');
  if (!fan) return null;
  return {
    qSteady: Math.max(1, nodal.q),
    requiredInWg: Math.max(0.01, nodal.requiredSp),
    maxCfm: fan.maxCfm || 800,
    maxSp: fan.maxSp || 2,
    fanType: fan.type === 'axial' ? 'axial' : 'centrifugal',
    peakFlowCfm: fan.peakCfm && fan.peakCfm > 0 ? fan.peakCfm : undefined,
  };
}
