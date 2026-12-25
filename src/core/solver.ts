/**
 * 1D incompressible duct-network solver.
 *
 * Model
 * -----
 * Flow is steady and incompressible (valid below ~0.3 Mach), and the run is a
 * single series path, so CFM is identical at every station. Pressure devices
 * (axial fan, centrifugal blower, fixed-pressure air source) may sit ANYWHERE
 * in the run — not just at the inlet. That is what produces suction upstream
 * and positive pressure downstream of a mid-run blower.
 *
 *   friction  Darcy-Weisbach:  dp = f (L/D) (rho v^2 / 2)
 *   fittings  minor loss:      dp = K (rho v^2 / 2)
 *   devices   total-pressure rise, taken as their static rise (constant bore)
 *
 * Boundary conditions: still air outside both open ends (total pressure = 0).
 * The inlet therefore sits slightly below atmosphere (intake loss) and the
 * discharge sits at 0 gauge with velocity pressure VP_n still in the stream.
 * Marching forward from the inlet with those conditions gives the full static
 * pressure profile, including negative pressure on the suction side.
 */

import type { AirSettings, FanPart, Part, TeePart, WyePart } from './types';
import { isFan, isSource } from './types';
import {
  airDensity,
  airViscosity,
  inToFt,
  velocityFpm,
  velocityPressureInWg,
} from './units';
import { coneK, elbowK, frictionFactor, MATERIALS, deg2rad, damperK, capOrificeK } from './fittings';
import { solveNodal } from './nodal';
import { analyzeStall, stallInputsFromNetwork } from './surge';

export interface Hydraulics {
  id: string;
  dIn: number;
  dOut: number;
  /** friction length along the centerline, inches */
  lengthIn: number;
  /** minor-loss coefficient */
  k: number;
  /** diameter used for Reynolds number and K velocity pressure */
  dRefIn: number;
  notes: string[];
}

export function hydraulicsOf(part: Part): Hydraulics {
  switch (part.type) {
    case 'straight':
      return { id: part.id, dIn: part.diameter, dOut: part.diameter, lengthIn: Math.max(0, part.length), k: 0, dRefIn: part.diameter, notes: [] };
    case 'elbow': {
      const e = elbowK(part.diameter, part.angle, part.kind, part.insideRadius);
      // ASHRAE K already includes the bend; do not add arc friction on top.
      return { id: part.id, dIn: part.diameter, dOut: part.diameter, lengthIn: 0, k: e.k, dRefIn: part.diameter, notes: e.notes };
    }
    case 'cone': {
      const c = coneK(part.diameterIn, part.diameterOut, part.length);
      return {
        id: part.id,
        dIn: part.diameterIn,
        dOut: part.diameterOut,
        lengthIn: Math.max(0, part.length),
        k: c.k,
        dRefIn: Math.min(part.diameterIn, part.diameterOut),
        notes: c.notes,
      };
    }
    case 'tee':
    case 'wye': {
      // the through leg; the branch is handled by the nodal solver
      return { id: part.id, dIn: part.diameter, dOut: part.diameter, lengthIn: Math.max(1, part.branchDiameter), k: 0, dRefIn: part.diameter, notes: [] };
    }
    case 'damper': {
      const d = damperK(part.diameter, part.closed);
      return { id: part.id, dIn: part.diameter, dOut: part.diameter, lengthIn: Math.max(0, part.deadSpace), k: d.k, dRefIn: part.diameter, notes: d.notes };
    }
    case 'cap': {
      if (part.holeDiameter > 0) {
        const o = capOrificeK(part.diameter, part.holeDiameter);
        return { id: part.id, dIn: part.diameter, dOut: part.diameter, lengthIn: 0, k: o.k, dRefIn: part.diameter, notes: o.notes };
      }
      return { id: part.id, dIn: part.diameter, dOut: part.diameter, lengthIn: 0, k: 1e5, dRefIn: part.diameter, notes: ['Sealed cap'] };
    }
    default:
      return { id: part.id, dIn: part.diameter, dOut: part.diameter, lengthIn: 0, k: 0, dRefIn: part.diameter, notes: [] };
  }
}

export interface NodeResult {
  index: number;
  label: string;
  diameter: number;
  velocityFpm: number;
  vp: number;
  sp: number;
  tp: number;
}

export interface PartResult {
  id: string;
  name: string;
  type: Part['type'];
  dIn: number;
  dOut: number;
  lengthIn: number;
  k: number;
  f: number;
  re: number;
  velocityFpm: number;
  vpIn: number;
  vpOut: number;
  spIn: number;
  spOut: number;
  tpIn: number;
  tpOut: number;
  frictionLoss: number;
  minorLoss: number;
  loss: number;
  /** static pressure rise added by a fan / air source, 0 for passive parts */
  rise: number;
  notes: string[];
}

export interface CurvePoint {
  q: number;
  sp: number;
}

export interface SolveResult {
  q: number;
  rho: number;
  mu: number;
  roughnessFt: number;
  /** total static pressure rise the run needs from its devices, in. w.g. */
  requiredSp: number;
  /** total static pressure the devices deliver at the operating flow */
  availableSp: number;
  totalLoss: number;
  maxVelocityFpm: number;
  parts: PartResult[];
  nodes: NodeResult[];
  warnings: string[];
  systemCurve: CurvePoint[];
  fanCurve: CurvePoint[] | null;
  operatingPoint: CurvePoint | null;
  spMin: number;
  spMax: number;
  /**
   * Per-fitting results INSIDE branches (and nested branches). `parts` only holds
   * trunk entries, so without this the viewport had no solved pressure or flow for
   * a branch fitting and painted every branch at a constant colour.
   */
  branchEdges?: BranchEdgeResult[];
  /** dynamic surge analysis (present when a fan drives the run) */
  surge?: import('./surge').StallResult | null;
}

/** A solved edge that lives inside a branch chain (not on the trunk). */
export interface BranchEdgeResult {
  partId: string;
  ownerId: string;
  leg: 'through' | 'branch';
  q: number;
  spIn: number;
  spOut: number;
  loss: number;
}

const EMPTY: SolveResult = {
  q: 0, rho: 0.075, mu: 1.2e-5, roughnessFt: 0.0005,
  requiredSp: 0, availableSp: 0, totalLoss: 0, maxVelocityFpm: 0,
  parts: [], nodes: [], warnings: ['Add a source to start the run.'],
  systemCurve: [], fanCurve: null, operatingPoint: null, spMin: 0, spMax: 0,
};

/** Fan static-pressure curve, in. w.g. Axial fans droop harder than centrifugal. */
export function fanStaticAt(part: Part, q: number): number {
  if (!isFan(part)) return part.type === 'pressure' ? part.pressure : 0;
  const qn = Math.max(0, Math.min(1, q / Math.max(1e-6, part.maxCfm)));
  const base = part.type === 'axial' ? 1 - Math.pow(qn, 1.8) : 1 - 0.25 * qn - 0.75 * Math.pow(qn, 2.2);
  return Math.max(0, part.maxSp * base);
}

export function solveNetwork(parts: Part[], air: AirSettings): SolveResult {
  if (parts.length === 0) return { ...EMPTY };
  const devices = parts.filter(isSource);
  if (devices.length === 0) {
    return { ...EMPTY, warnings: ['Add a fan, blower or air source somewhere in the run.'] };
  }

  const rho = airDensity(air.tempF, air.altitudeFt);
  const mu = airViscosity(air.tempF);
  const roughnessFt = MATERIALS[air.material].roughnessFt;
  const warnings: string[] = [];
  const n = parts.length;
  const hy = parts.map(hydraulicsOf);

  const vpOf = (q: number, d: number) => velocityPressureInWg(velocityFpm(q, d), rho);

  /** velocity pressure at every node: node i = inlet of part i, node n = outlet */
  function nodeVp(q: number): number[] {
    const arr: number[] = [vpOf(q, hy[0].dIn)];
    for (let i = 1; i < n; i++) arr.push(vpOf(q, hy[i].dIn));
    arr.push(vpOf(q, hy[n - 1].dOut));
    return arr;
  }

  function partLoss(i: number, q: number) {
    const h = hy[i];
    const dMean = Math.max(0.05, (h.dIn + h.dOut) / 2);
    const vMeanFpm = velocityFpm(q, dMean);
    const re = (rho * (vMeanFpm / 60) * inToFt(dMean)) / mu;
    const f = frictionFactor(re, roughnessFt / Math.max(1e-6, inToFt(dMean)));
    const friction = f * (h.lengthIn / 12) / Math.max(1e-6, inToFt(dMean)) * vpOf(q, dMean);
    const vRef = velocityFpm(q, h.dRefIn);
    const minor = h.k * velocityPressureInWg(vRef, rho);
    return { friction, minor, loss: friction + minor, f, re, vMeanFpm, vRefFpm: vRef };
  }

  /**
   * Total static pressure the devices must add:
   *   intake loss + all duct/fitting losses + discharge velocity pressure
   * (the discharge velocity head is lost when the jet dumps into still air).
   */
  function requiredRise(q: number): number {
    const vp = nodeVp(q);
    let total = air.entranceK * vp[0] + vp[n];
    for (let i = 0; i < n; i++) total += partLoss(i, q).loss;
    return total;
  }

  function availableRise(q: number): number {
    let total = 0;
    for (const d of devices) {
      total += d.type === 'pressure' ? d.pressure : fanStaticAt(d, q);
    }
    return total;
  }

  // ---- pick the flow ----
  const cfmDevices = devices.filter((d): d is FanPart => isFan(d) && d.mode === 'cfm');
  let q: number;
  let operatingPoint: CurvePoint | null = null;

  if (cfmDevices.length > 0) {
    q = Math.max(0, cfmDevices[0].cfm);
    if (cfmDevices.some((d) => Math.abs(d.cfm - q) > 0.5)) {
      warnings.push('More than one fan is holding CFM with different setpoints — using the first one.');
    }
    operatingPoint = { q, sp: requiredRise(q) };
  } else {
    const qMaxHint = Math.max(200, ...devices.map((d) => (d.type === 'pressure' ? 200 : d.maxCfm)));
    q = solveFlow(availableRise, requiredRise, qMaxHint);
    operatingPoint = { q, sp: availableRise(q) };
  }

  // ---- distribute the required rise among the devices ----
  const rises = new Map<string, number>();
  let fixedRise = 0;
  for (const d of devices) {
    if (d.type === 'pressure') {
      rises.set(d.id, d.pressure);
      fixedRise += d.pressure;
    } else if (d.mode === 'curve') {
      const r = fanStaticAt(d, q);
      rises.set(d.id, r);
      fixedRise += r;
    }
  }
  const residual = requiredRise(q) - fixedRise;
  for (const d of cfmDevices) rises.set(d.id, residual / cfmDevices.length);

  // ---- march forward from the open inlet ----
  const vp = nodeVp(q);
  const entranceLoss = air.entranceK * vp[0];
  // still air outside -> TP = 0, so just inside the inlet TP = -intake loss
  let tp = -entranceLoss;
  let sp = tp - vp[0];

  const spNode: number[] = [sp];
  const tpNode: number[] = [tp];
  const partRes: PartResult[] = [];

  for (let i = 0; i < n; i++) {
    const pl = partLoss(i, q);
    const rise = rises.get(parts[i].id) ?? 0;
    // total pressure falls by the loss, then the device adds its rise
    const tpOut = tp - pl.loss + rise;
    const spOut = tpOut - vp[i + 1];
    const vIn = velocityFpm(q, hy[i].dIn);
    const vOut = velocityFpm(q, hy[i].dOut);

    partRes.push({
      id: parts[i].id,
      name: parts[i].name,
      type: parts[i].type,
      dIn: hy[i].dIn,
      dOut: hy[i].dOut,
      lengthIn: hy[i].lengthIn,
      k: hy[i].k,
      f: pl.f,
      re: pl.re,
      velocityFpm: Math.max(vIn, vOut),
      vpIn: vp[i],
      vpOut: vp[i + 1],
      spIn: sp,
      spOut,
      tpIn: tp,
      tpOut,
      frictionLoss: pl.friction,
      minorLoss: pl.minor,
      loss: pl.loss,
      rise,
      notes: hy[i].notes,
    });

    spNode.push(spOut);
    tpNode.push(tpOut);
    sp = spOut;
    tp = tpOut;
  }

  const nodes: NodeResult[] = parts.map((p, i) => ({
    index: i,
    label: i === 0 ? 'Open inlet' : `${p.name} inlet`,
    diameter: hy[i].dIn,
    velocityFpm: velocityFpm(q, hy[i].dIn),
    vp: vp[i],
    sp: spNode[i],
    tp: tpNode[i],
  }));
  nodes.push({
    index: n,
    label: 'Open discharge',
    diameter: hy[n - 1].dOut,
    velocityFpm: velocityFpm(q, hy[n - 1].dOut),
    vp: vp[n],
    sp: 0,
    tp: vp[n],
  });

  const requiredSp = requiredRise(q);
  const availableSp = availableRise(q);
  const totalLoss = partRes.reduce((s, p) => s + p.loss, 0);
  const maxVelocityFpm = Math.max(0, ...partRes.map((p) => p.velocityFpm));

  // ---- diagnostics ----
  for (let i = 1; i < n; i++) {
    const prevOut = hy[i - 1].dOut;
    const thisIn = hy[i].dIn;
    if (Math.abs(prevOut - thisIn) > 0.05) {
      warnings.push(
        `${parts[i].name}: ${prevOut.toFixed(2)}" outlet meets ${thisIn.toFixed(2)}" inlet — abrupt mismatch is not counted as a fitting loss.`
      );
    }
  }
  if (cfmDevices.length > 0 && requiredSp > availableSp + 1e-4) {
    warnings.push(
      `Required ${requiredSp.toFixed(2)} in. w.g. exceeds what the fan delivers at ${q.toFixed(0)} CFM (${availableSp.toFixed(2)} in. w.g.). Lower the CFM or use a bigger fan.`
    );
  }
  if (maxVelocityFpm > 2500) warnings.push(`${maxVelocityFpm.toFixed(0)} fpm is above the usual 2500 fpm noise/erosion limit.`);
  if (maxVelocityFpm > 4000) warnings.push('Above 4000 fpm friction rises steeply — expect regeneration noise.');
  if (requiredSp > 8) warnings.push('Static pressure above 8 in. w.g. is beyond typical single-fan HVAC practice.');
  if (parts.length === 1) warnings.push('Only a device — add duct to see pressure change.');

  const suction = Math.min(...spNode, 0);
  if (suction < -2.5) {
    warnings.push(
      `Suction reaches ${suction.toFixed(2)} in. w.g. — check the duct/plenum collapse rating on the intake side.`
    );
  }
  const deviceIndex = parts.findIndex(isSource);
  if (deviceIndex > 0) {
    warnings.push(
      `Device is mid-run (position ${deviceIndex}): it draws suction on the upstream run and discharges into the downstream run.`
    );
  }

  const spVals = nodes.map((x) => x.sp);
  const spMin = Math.min(...spVals, 0);
  const spMax = Math.max(...spVals, 0);

  // ---- curves for the operating-point chart ----
  const qMax = Math.max(100, q * 1.6, ...devices.map((d) => (d.type === 'pressure' ? 0 : d.maxCfm)));
  const systemCurve: CurvePoint[] = [];
  const N = 32;
  for (let i = 0; i <= N; i++) {
    const qq = (qMax * i) / N;
    systemCurve.push({ q: qq, sp: requiredRise(qq) });
  }
  let fanCurve: CurvePoint[] | null = null;
  if (devices.some(isFan)) {
    fanCurve = [];
    for (let i = 0; i <= N; i++) {
      const qq = (qMax * i) / N;
      fanCurve.push({ q: qq, sp: availableRise(qq) });
    }
  }

  return {
    q, rho, mu, roughnessFt,
    requiredSp, availableSp, totalLoss, maxVelocityFpm,
    parts: partRes, nodes, warnings,
    systemCurve, fanCurve, operatingPoint,
    spMin, spMax,
    surge: null,
  };
}

/**
 * Solve available(q) = required(q).
 * required rises with q; available falls (fan) or is flat (pressure source),
 * so the root is unique. The upper bracket expands until it straddles it.
 */
function solveFlow(
  available: (q: number) => number,
  required: (q: number) => number,
  qMaxHint: number
): number {
  const f = (q: number) => available(q) - required(q);
  let hi = Math.max(10, qMaxHint);
  let guard = 0;
  while (f(hi) > 0 && guard++ < 40) hi *= 1.6;
  if (f(hi) > 0) return hi;
  let lo = 0;
  for (let i = 0; i < 120; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) > 0) lo = mid;
    else hi = mid;
    if (hi - lo < 1e-7) break;
  }
  return (lo + hi) / 2;
}

/**
 * Solve with the nodal (branching) solver and adapt the result to the flat
 * `SolveResult` shape the viewport / results panels already consume.
 *
 * For series runs this is identical to `solveNetwork`. For a run containing a
 * tee it uses the balanced branch flows and per-edge pressures from the nodal
 * solve, so the 3D colouring, the table and the stats all reflect the branches.
 *
 * Synthetic tee legs (the through stub and the branch leg) are not real parts in
 * the run list, so they are folded into their owning tee's PartResult as extra
 * loss, keeping `parts[]` aligned 1:1 with the user's part list.
 */
export function solveNetworkFull(parts: Part[], air: AirSettings): SolveResult {
  // Any of these fittings changes the network in a way the series march cannot
  // represent: a branch (tee/wye) or a strongly non-linear obstruction (damper /
  // cap). Route those to the nodal solver so a closed damper or a capped dead end
  // actually affects the result (Grok item #3).
  // Route to the nodal solver when the run needs a graph OR when it is a suction
  // run. The series solver (solveNetwork) has no notion of flow direction, so a
  // plain exhaust run sent there would silently apply supply terminal losses and
  // make the Supply/Exhaust switch a no-op on simple layouts.
  const needsNodal =
    (air.flowMode ?? 'supply') === 'exhaust' ||
    parts.some((p) => p.type === 'tee' || p.type === 'wye' || p.type === 'damper' || p.type === 'cap');
  if (!needsNodal) {
    const s = solveNetwork(parts, air);
    s.surge = computeSurge(parts, { q: s.q, requiredSp: s.requiredSp });
    return s;
  }

  const n = solveNodal(parts, air);
  // Does a sealed cap exist ANYWHERE in the tree (trunk or any nested branch)?
  const hasSealedCap = (() => {
    const walk = (chain: Part[]): boolean =>
      chain.some(
        (p) =>
          (p.type === 'cap' && ((p as any).holeDiameter ?? 0) <= 0) ||
          ((p.type === 'tee' || p.type === 'wye') && walk(((p as TeePart | WyePart) as any).branch ?? []))
      );
    return walk(parts);
  })();
  // A sealed network leaves no steady path: the fan would deadhead. Detect it
  // STRUCTURALLY — is any open discharge reachable from the source along directed
  // edges? — because a CFM-locked fan still reports its setpoint `q` even with
  // nowhere to blow, which defeated the old `n.q < 1e-6` test and let a stalled
  // run show the full fan CFM against a garbage (~-7 in.w.g) pressure field.
  //
  // The walk must read the TOPOLOGY edges: `NodalEdgeResult` carries no from/to
  // (they live on `TopoEdge`), so walking `n.edges` silently produced an empty
  // adjacency and made this guard fire on every capped run.
  const reachableOpen = !hasSealedCap
    ? true // nothing is capped, so nothing can be sealed
    : (() => {
        const topo = n.topology;
        if (!topo) return true; // no structure to contradict a converged solve
        const adj = new Map<number, number[]>();
        for (const e of topo.edges) {
          const a = adj.get(e.from) ?? [];
          a.push(e.to);
          adj.set(e.from, a);
        }
        // an "escape" is any open node that air can LEAVE through — every open
        // node except the mouth(s) the air enters by
        const openIds = new Set(
          topo.nodes.filter((nd) => nd.open && nd.role !== 'mouth').map((nd) => nd.id)
        );
        const seen = new Set<number>();
        const stack: number[] = [];
        // seed at every source's DOWNSTREAM node (fans and pressure sources alike;
        // a trunk edge through the source is never reversed, so `to` is downstream)
        for (const e of topo.edges) if (isSource(e.part)) stack.push(e.to);
        while (stack.length) {
          const id = stack.pop()!;
          if (seen.has(id)) continue;
          seen.add(id);
          if (openIds.has(id)) return true;
          for (const nx of adj.get(id) ?? []) if (!seen.has(nx)) stack.push(nx);
        }
        return false;
      })();
  const sealedNetwork = hasSealedCap && (!n.converged || !reachableOpen);
  if (sealedNetwork) {
    // Honest report: no path for the air. Zero the flow and the field rather than
    // publishing a deadheaded fan's setpoint against a divergent pressure solve.
    n.converged = true;
    n.q = 0;
    n.spMin = 0;
    n.spMax = 0;
    n.requiredSp = 0;
    n.availableSp = 0;
    n.maxVelocityFpm = 0;
    n.totalLoss = 0;
    for (const e of n.edges as any[]) {
      e.q = 0; e.spIn = 0; e.spOut = 0; e.vIn = 0; e.vOut = 0; e.loss = 0; e.rise = 0;
    }
    for (const nd of n.nodes) nd.p = 0;
    n.warnings = n.warnings.filter((w) => !/did not fully converge|converge/i.test(w));
    n.warnings.push(
      !reachableOpen
        ? 'No steady flow: every path from the fan is sealed by an end cap, so there is no open discharge to carry the air. Open one end (or remove a cap) to get a flow.'
        : 'No steady flow: the fan is dead-ended by a sealed cap, so it has nowhere to discharge. This is a stalled/blocked system, not a solvable airflow.'
    );
    // Point out the specific trap this rig hit: a run with open INTAKE ends (e.g. a
    // wye branch that feeds the fan) but every OUTLET sealed. The open intakes make
    // it look like flow should go somewhere, but supply air has to leave downstream
    // of the fan — so name the sealed outlet rather than leaving a silent freeze.
    // Count open ends role-agnostically: any open node that is NOT a reachable
    // downstream discharge (the destination of the walk above) is on the intake side.
    const topoNodes = n.topology?.nodes ?? [];
    const openCount = topoNodes.filter((nd) => nd.open).length;
    if (openCount > 0) {
      n.warnings.push(
        `This run has ${openCount} open end${openCount === 1 ? '' : 's'}, but none of them is downstream of the fan — so there is no outlet for the air to leave by. In ${(air.flowMode ?? 'supply') === 'exhaust' ? 'Exhaust' : 'Supply'} mode the outlet must be a duct end on the discharge side of the fan; remove the end cap there (or open that end).`
      );
    }
  }
  const sys = solveNetwork(parts, air); // for system/fan curves the chart needs

  // map part id -> nodal edge result (real parts only; synthetic legs share id)
  const byId = new Map<string, any>();
  const syntheticLossByTee = new Map<string, number>();
  for (const e of n.edges as any[]) {
    if (e.index >= 0) byId.set(e.part.id, e);
    else if (e.teeOwner) {
      syntheticLossByTee.set(e.teeOwner, (syntheticLossByTee.get(e.teeOwner) ?? 0) + (e.loss ?? 0));
    }
  }

  const partRes: PartResult[] = parts.map((p) => {
    const e = byId.get(p.id);
    // A tee/wye is a JUNCTION, not an edge: byId never has it. Build its row from
    // its own nodal through+branch edges so the table, 3-D colour and footer all
    // come from the nodal solve (one source of truth — Grok crit #1).
    if (!e && (p.type === 'tee' || p.type === 'wye')) {
      const through = n.edges.find((x) => x.teeOwner === p.id && x.teeLeg === 'through');
      const branch = n.edges.find((x) => x.teeOwner === p.id && x.teeLeg === 'branch');
      if (through || branch) {
        const legs = [through, branch].filter(Boolean) as typeof n.edges;
        // junction static = the common inlet of both legs (they share it)
        const spJunction = through?.spIn ?? branch?.spIn ?? 0;
        const totalLegLoss = legs.reduce((s, x) => s + Math.abs(x.loss), 0);
        const maxV = Math.max(0, ...legs.map((x) => Math.max(x.vIn, x.vOut)));
        const qIn = Math.abs(through?.q ?? 0) + Math.abs(branch?.q ?? 0);
        return {
          id: p.id,
          name: p.name,
          type: p.type,
          dIn: through?.dIn ?? (p as any).diameter ?? 0,
          dOut: branch?.dOut ?? (p as any).branchDiameter ?? 0,
          lengthIn: 0,
          k: syntheticLossByTee.get(p.id) ?? 0,
          f: 0,
          re: 0,
          velocityFpm: maxV,
          vpIn: velocityPressureInWg(maxV, n.rho),
          vpOut: velocityPressureInWg(maxV, n.rho),
          spIn: spJunction,
          spOut: spJunction - totalLegLoss,
          tpIn: spJunction + velocityPressureInWg(maxV, n.rho),
          tpOut: spJunction - totalLegLoss + velocityPressureInWg(maxV, n.rho),
          frictionLoss: totalLegLoss,
          minorLoss: 0,
          loss: totalLegLoss,
          rise: 0,
          notes: [`incoming ${qIn.toFixed(0)} CFM: through ${Math.abs(through?.q ?? 0).toFixed(0)}, branch ${Math.abs(branch?.q ?? 0).toFixed(0)}`],
        };
      }
    }
    if (!e) {
      // Only a part with no nodal edge at all lands here (should not happen for a
      // real part); report zeros rather than silently substituting the series value.
      return {
        id: p.id, name: p.name, type: p.type, dIn: 0, dOut: 0, lengthIn: 0, k: 0, f: 0, re: 0,
        velocityFpm: 0, vpIn: 0, vpOut: 0, spIn: 0, spOut: 0, tpIn: 0, tpOut: 0,
        frictionLoss: 0, minorLoss: 0, loss: 0, rise: 0, notes: ['no nodal result'],
      };
    }
    const dRef = e.dIn || (p as any).diameter || 0;
    return {
      id: p.id,
      name: p.name,
      type: p.type,
      dIn: e.dIn,
      dOut: e.dOut,
      lengthIn: 0,
      k: e.teeLeg ? syntheticLossByTee.get(e.part.id) ?? 0 : 0,
      f: e.f ?? 0,
      re: e.re ?? 0,
      velocityFpm: Math.max(e.vIn ?? 0, e.vOut ?? 0),
      vpIn: velocityPressureInWg(e.vIn ?? 0, n.rho),
      vpOut: velocityPressureInWg(e.vOut ?? 0, n.rho),
      spIn: e.spIn ?? 0,
      spOut: e.spOut ?? 0,
      tpIn: (e.spIn ?? 0) + velocityPressureInWg(e.vIn ?? 0, n.rho),
      tpOut: (e.spOut ?? 0) + velocityPressureInWg(e.vOut ?? 0, n.rho),
      frictionLoss: e.loss ?? 0,
      minorLoss: 0,
      loss: e.loss ?? 0,
      rise: e.rise ?? 0,
      notes: [],
    };
  });

  const nodes: NodeResult[] = n.nodes.map((x, i) => ({
    index: i,
    label: x.label,
    diameter: 0,
    velocityFpm: n.q > 0 ? (n.maxVelocityFpm || 0) : 0,
    vp: 0,
    sp: x.p,
    tp: x.p,
  }));

  return {
    q: n.q,
    rho: n.rho,
    mu: n.mu,
    roughnessFt: n.roughnessFt,
    requiredSp: n.requiredSp,
    availableSp: n.availableSp,
    totalLoss: n.totalLoss,
    maxVelocityFpm: n.maxVelocityFpm,
    parts: partRes,
    nodes,
    // Chart: the system/fan curves are the series-equivalent shape (branching shifts
    // them), so we mark the operating point at the NODAL flow and warn that the drawn
    // curve ignores the split (Grok item #6). At least the dot matches the reported CFM.
    warnings: (() => {
      const w = [
        ...(parts.some((p) => p.type === 'tee' || p.type === 'wye')
          ? [...n.warnings, 'The system/fan curve chart is the series-equivalent shape; the reported CFM is the branched (nodal) flow.']
          : n.warnings),
      ];
      // The series solver carries the "required static exceeds the fan" and the
      // velocity/suction advisories; the nodal path used to drop them, so an
      // overloaded fan (e.g. 730 CFM through a 1" inlet needing ~30 in.w.g against
      // a 1.5 in.w.g blower) showed flow but never said the blower can't do it.
      // When the run is sealed, the series solver priced the cap at K=1e5 and its
      // "required exceeds" / suction advisories are meaningless — skip them.
      if (sealedNetwork) return w;
      for (const x of sys.warnings) {
        if (/Required .* exceeds|above 4000 fpm|2500 fpm|Suction reaches|above 8 in/.test(x) && !w.includes(x)) w.push(x);
      }
      return w;
    })(),
    systemCurve: sealedNetwork ? [] : sys.systemCurve,
    fanCurve: sealedNetwork ? null : sys.fanCurve,
    operatingPoint: { q: n.q, sp: n.requiredSp },
    spMin: n.spMin,
    spMax: n.spMax,
    surge: computeSurge(parts, n),
    // Per-fitting results for everything that lives inside a branch. `parts` above
    // only covers the trunk, so the viewport looks branches up here by part id.
    branchEdges: collectBranchEdges(parts, n),
  };
}

/**
 * Walk the branch chains (recursively) and pair each fitting with its solved
 * nodal edge. Synthetic legs (the tee's own through/branch stubs) are reported
 * with `leg` so the viewport can colour a bare stub, and are keyed by owner.
 */
function collectBranchEdges(
  parts: Part[],
  n: { edges: { part: Part; q: number; spIn: number; spOut: number; loss: number; teeOwner?: string; teeLeg?: 'through' | 'branch' }[] }
): BranchEdgeResult[] {
  const byId = new Map<string, (typeof n.edges)[number]>();
  for (const e of n.edges) byId.set(e.part.id, e);
  const out: BranchEdgeResult[] = [];
  // synthetic legs need an owner lookup: their part id is `${ownerId}-branchstub`
  const legOf = new Map<string, (typeof n.edges)[number]>();
  for (const e of n.edges) {
    if (e.teeOwner && e.teeLeg) legOf.set(`${e.teeOwner}/${e.teeLeg}`, e);
  }
  const walk = (chain: Part[]) => {
    for (const p of chain) {
      const e = byId.get(p.id);
      if (e) {
        out.push({ partId: p.id, ownerId: '', leg: 'branch', q: e.q, spIn: e.spIn, spOut: e.spOut, loss: e.loss });
      }
      if (p.type === 'tee' || p.type === 'wye') {
        // A junction is not an edge: publish its two legs so the UI can show the
        // nested tee's own through/branch flows, then recurse into its branch.
        for (const leg of ['through', 'branch'] as const) {
          const ed = legOf.get(`${p.id}/${leg}`);
          if (ed) out.push({ partId: ed.part.id, ownerId: p.id, leg, q: ed.q, spIn: ed.spIn, spOut: ed.spOut, loss: ed.loss });
        }
        walk(((p as TeePart).branch ?? []) as Part[]);
      }
    }
  };
  for (const p of parts) {
    if (p.type === 'tee' || p.type === 'wye') {
      // the tee's OWN legs, whether or not it has a real branch chain
      const through = legOf.get(`${p.id}/through`);
      const branch = legOf.get(`${p.id}/branch`);
      for (const [leg, ed] of [['through', through], ['branch', branch]] as const) {
        if (ed) out.push({ partId: ed.part.id, ownerId: p.id, leg, q: ed.q, spIn: ed.spIn, spOut: ed.spOut, loss: ed.loss });
      }
      walk(((p as TeePart).branch ?? []) as Part[]);
    }
  }
  return out;
}

/** Run the dynamic surge model for a solved network (fan-driven only). */
function computeSurge(parts: Part[], n: { q: number; requiredSp: number }) {
  try {
    const inp = stallInputsFromNetwork(parts as any, n);
    if (!inp) return null;
    return analyzeStall(inp);
  } catch {
    return null;
  }
}
