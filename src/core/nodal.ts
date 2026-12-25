/**
 * Nodal duct-network solver
 * -------------------------
 * Solves a network (a graph with branches), not just a single series run.
 *
 * Model
 * -----
 * Steady, incompressible (valid below ~0.3 Mach). The network is a graph of
 * nodes joined by edges (duct parts). Every edge has a monotone head-loss
 * relation:
 *
 *      ΔP_e(q) = R_e(q) · q           (Darcy–Weisbach friction + minor loss)
 *
 * Unknowns are node static pressures p_n. Open ends are still air at 0 gauge.
 * For a passive edge between nodes a,b:
 *
 *      q_e = sign(ΔP) · sqrt(|ΔP| / R_e)        ΔP = p_a − p_b
 *
 * Devices
 * -------
 *   CFM-locked fan/blower  -> FLOW SOURCE. Its edge flow is known; it injects
 *                             +q at its outlet node and −q at its inlet node.
 *                             Removed from the pressure network; its required
 *                             static rise is reported afterwards.
 *   Fan on a curve / fixed  -> PRESSURE SOURCE. A driven edge whose rise
 *   pressure air source        depends on its own flow; folded into the energy
 *                             relation as a head gain along the edge.
 *
 * Solve
 * -----
 * Successive substitution on node pressures with conductance-weighted updates.
 * For every free node we set
 *
 *      p_n ← ( Σ g_e·p_other + Σ (injected flow) ) / Σ g_e
 *
 * which is a weighted average (stable for any topology). Edges are re-linearised
 * each pass from the current flow. Converges geometrically for duct networks.
 *
 * On a branchless run this reproduces the series solver exactly (test_nodal.ts).
 * On a tee, continuity is enforced at the junction and the branch carries the
 * flow its resistance earns (test_branch.ts).
 */

import type { AirSettings, FanPart, Part } from './types';
import { isFan, isSource } from './types';
import { airDensity, airViscosity, inToFt, velocityFpm, velocityPressureInWg } from './units';
import { coneK, elbowK, frictionFactor, MATERIALS, deg2rad, teeK, wyeK, convergingTeeK, damperK, capOrificeK } from './fittings';
import { buildTopology, type TopoEdge, type Topology } from './topology';

export interface EdgeHydraulics {
  dIn: number;
  dOut: number;
  lengthIn: number;
  k: number;
  dRefIn: number;
}

export function hydraulics(part: Part, reversed = false): EdgeHydraulics {
  switch (part.type) {
    case 'straight': {
      const synthK = (part as any).__syntheticK as number | undefined;
      return { dIn: part.diameter, dOut: part.diameter, lengthIn: Math.max(0, part.length), k: synthK ?? 0, dRefIn: part.diameter };
    }
    case 'elbow': {
      const e = elbowK(part.diameter, part.angle, part.kind, part.insideRadius);
      // The ASHRAE elbow K ALREADY includes the bend loss. Adding arc-length
      // friction on top double-counts (~+20% per sweep at R/D 1.5), so lengthIn = 0.
      return { dIn: part.diameter, dOut: part.diameter, lengthIn: 0, k: e.k, dRefIn: part.diameter };
    }
    case 'cone': {
      // A reversed (suction) cone sees the SAME geometry from the other side: an
      // authored 6->12 expansion becomes a 12->6 CONTRACTION. The loss coefficient
      // and the Bernoulli ΔVP both depend on the direction, so swap the effective
      // inlet/outlet when the edge is reversed. (Without this a suction funnel used
      // the diffuser curve and lost the wrong amount.)
      const dIn = reversed ? part.diameterOut : part.diameterIn;
      const dOut = reversed ? part.diameterIn : part.diameterOut;
      const c = coneK(dIn, dOut, part.length);
      return { dIn, dOut, lengthIn: Math.max(0, part.length), k: c.k, dRefIn: Math.min(dIn, dOut) };
    }
    case 'tee': {
      const t = teeK(part.diameter, part.branchDiameter, part.split, part.branchAngle);
      return { dIn: part.diameter, dOut: part.diameter, lengthIn: Math.max(1, part.branchDiameter), k: t.kThrough, dRefIn: part.diameter };
    }
    case 'wye': {
      const w = wyeK(part.diameter, part.branchDiameter, part.split, part.branchAngle);
      return { dIn: part.diameter, dOut: part.diameter, lengthIn: Math.max(1, part.branchDiameter), k: w.kThrough, dRefIn: part.diameter };
    }
    case 'damper': {
      const d = damperK(part.diameter, part.closed);
      // dead space behind the blade: a short equivalent duct length for friction
      const deadLen = Math.max(0, part.deadSpace);
      return { dIn: part.diameter, dOut: part.diameter, lengthIn: deadLen, k: d.k, dRefIn: part.diameter };
    }
    case 'cap': {
      if (part.holeDiameter > 0) {
        const o = capOrificeK(part.diameter, part.holeDiameter);
        return { dIn: part.diameter, dOut: part.diameter, lengthIn: 0, k: o.k, dRefIn: part.diameter };
      }
      // sealed cap: a large but solvable resistance (effectively no flow)
      return { dIn: part.diameter, dOut: part.diameter, lengthIn: 0, k: 1e5, dRefIn: part.diameter };
    }
    default:
      return { dIn: (part as any).diameter, dOut: (part as any).diameter, lengthIn: 0, k: 0, dRefIn: (part as any).diameter };
  }
}

export interface NodalEdgeResult {
  index: number;
  part: Part;
  q: number;
  dIn: number;
  dOut: number;
  vIn: number;
  vOut: number;
  rho: number;
  loss: number;
  rise: number;
  /** static pressure at the upstream / downstream node, in. w.g. */
  spIn: number;
  spOut: number;
  f: number;
  re: number;
  teeLeg?: 'through' | 'branch';
  teeOwner?: string;
}

export interface NodalNodeResult {
  id: number;
  label: string;
  open: boolean;
  /** intake ('mouth') or outlet ('discharge') for an open node; unset for internal nodes */
  role?: 'mouth' | 'discharge';
  p: number;
  imbalance: number;
}

export interface NodalResult {
  q: number;
  rho: number;
  mu: number;
  roughnessFt: number;
  requiredSp: number;
  availableSp: number;
  totalLoss: number;
  maxVelocityFpm: number;
  edges: NodalEdgeResult[];
  nodes: NodalNodeResult[];
  byPartId: Map<string, NodalEdgeResult>;
  warnings: string[];
  converged: boolean;
  iterations: number;
  residual: number;
  spMin: number;
  spMax: number;
  topology: Topology;
}

// Fan static curve. NOTE: this intentionally differs from solver.ts's copy — here
// the flow is abs()'d so a momentary reverse-flow iteration does not blow up the
// nodal Newton. Do NOT "deduplicate" by importing solver.ts: solver already imports
// from this module, so that would create a circular dependency.
function fanStaticAt(part: Part, q: number): number {
  if (!isFan(part)) return part.type === 'pressure' ? part.pressure : 0;
  const qn = Math.max(0, Math.min(1, Math.abs(q) / Math.max(1e-6, part.maxCfm)));
  const base = part.type === 'axial' ? 1 - Math.pow(qn, 1.8) : 1 - 0.25 * qn - 0.75 * Math.pow(qn, 2.2);
  return Math.max(0, part.maxSp * base);
}

function hydraulicDrop(hy: EdgeHydraulics, q: number, rho: number, mu: number, roughnessFt: number) {
  const aq = Math.abs(q);
  const dMean = Math.max(0.05, (hy.dIn + hy.dOut) / 2);
  const vMean = velocityFpm(aq, dMean);
  const re = (rho * (vMean / 60) * inToFt(dMean)) / mu;
  const f = frictionFactor(re, roughnessFt / Math.max(1e-6, inToFt(dMean)));
  const friction = (f * (hy.lengthIn / 12)) / Math.max(1e-6, inToFt(dMean)) * velocityPressureInWg(vMean, rho);
  const minor = hy.k * velocityPressureInWg(velocityFpm(aq, hy.dRefIn), rho);
  return { drop: Math.sign(q) * (friction + minor), f, re };
}

/**
 * Signed static-pressure head the edge sustains at flow q (in. w.g.):
 *   head(q) = loss(q) + ΔVP(q)
 * where loss = friction + K·VP (signed by q) and ΔVP = VP_out − VP_in accounts for
 * the Bernoulli effect of an area change (a reducer raises velocity pressure and so
 * drops static more than its friction/K alone). For a constant-bore edge ΔVP = 0 and
 * head == loss. Monotone in q for a positive resistance, so it inverts by bisection.
 */
function edgeHead(hy: EdgeHydraulics, q: number, rho: number, mu: number, roughnessFt: number, exitDiaIn?: number, mouthK = 0, mouthDiaIn?: number): number {
  const loss = hydraulicDrop(hy, q, rho, mu, roughnessFt).drop;
  const aq = Math.abs(q);
  const vpIn = velocityPressureInWg(velocityFpm(aq, hy.dIn), rho);
  const vpOut = velocityPressureInWg(velocityFpm(aq, hy.dOut), rho);
  const dVp = Math.sign(q || 1) * (vpOut - vpIn);
  // Free discharge to a room: static ≈ 0 at the exit plane but total pressure is
  // the exit velocity pressure, which the room (at TP=0) must absorb. So an edge
  // that ENDS open owes its own exit VP — this belongs in the balance, not just the
  // reported fan pressure, otherwise two unequal-open stubs mis-split (Grok).
  const exitVp = exitDiaIn
    ? Math.sign(q || 1) * velocityPressureInWg(velocityFpm(aq, exitDiaIn), rho)
    : 0;
  // Entry loss at an open MOUTH (a suction pickup): the room feeds this edge, so its
  // entrance K·VP is part of the edge's resistance and must affect the SPLIT, not
  // just requiredSp. Without it a restrictive hood would not starve its own pickup.
  const mouthVp = mouthK > 0
    ? Math.sign(q || 1) * mouthK * velocityPressureInWg(velocityFpm(aq, mouthDiaIn ?? hy.dIn), rho)
    : 0;
  return loss + dVp + exitVp + mouthVp;
}

/** Flow that sustains head Δp across the edge (solve head(q) = dp), by bisection. */

/**
 * Resistance R = ΔP/q at the current flow.
 *
 * For turbulent flow ΔP ∝ q², so R ∝ |q| → 0 as q → 0, which would make the
 * conductance 1/R blow up. We therefore REGULARISE near zero: below a small
 * flow q_eps, evaluate R at q_eps so it stays finite (a linearised conductance,
 * not a physical resistance). q_eps is tiny (1e-3 of a CFM) so it does not bias
 * real flows; it only stabilises the matrix at dead ends / sealed sections.
 * (Earlier code used q_eps = 1 CFM — an arbitrary, diameter-dependent bias.)
 */
function resistance(hy: EdgeHydraulics, q: number, rho: number, mu: number, roughnessFt: number, exitDiaIn?: number, mouthK = 0, mouthDiaIn?: number): number {
  const qEps = 1e-3; // CFM: pure numerical regularisation, far below any real flow
  const aq = Math.max(Math.abs(q), qEps);
  // R = head/q where head = loss + ΔVP (Bernoulli), so the lagged linear step
  // converges to the relation that includes area-change velocity pressure.
  const d = Math.abs(edgeHead(hy, Math.sign(q || 1) * aq, rho, mu, roughnessFt, exitDiaIn, mouthK, mouthDiaIn));
  return Math.max(1e-12, d / aq);
}

/**
 * Every tee/wye in the tree, at any nesting depth. The solver's K re-solve and
 * the split report both iterate this, so a nested junction is not left out.
 */
export function allJunctions(parts: Part[], out: Part[] = []): Part[] {
  for (const p of parts) {
    if (p.type === 'tee' || p.type === 'wye') {
      out.push(p);
      allJunctions(((p as any).branch ?? []) as Part[], out);
    }
  }
  return out;
}

export function solveNodal(parts: Part[], air: AirSettings): NodalResult {
  // Natural split: each tee/wye splits by its resistances (the design-target
  // "balancing damper" was removed — it was forcing an answer inside the error bar).
  // A damper the USER places is a real part and is already in `parts`.
  //
  // Tee K is read ONCE at the solved natural split, not the typed `split`: the
  // ASHRAE table moves ~2x across the split range, so a K frozen at a typed value
  // while reporting a different split is a first-order error in K. We do a SINGLE
  // re-solve (not an iteration loop — that was found to run away when the branch
  // is restrictive). The fraction is clamped so K cannot explode.
  // ALL junctions, at any depth — a tee inside a branch must get the same
  // achieved-split K treatment as one on the trunk, or its loss stays stuck on
  // the typed nominal split while its neighbour uses the real one.
  const tees = allJunctions(parts);
  let solved = solveCore(parts, air);

  if (tees.length > 0 && solved.converged) {
    const exhaust = (air.flowMode ?? 'supply') === 'exhaust';
    const override = new Map<string, number>();
    for (const t of tees) {
      const br = solved.edges.find((e) => e.teeOwner === t.id && e.teeLeg === 'branch');
      const thr = solved.edges.find((e) => e.teeOwner === t.id && e.teeLeg === 'through');
      if (!br || !thr) continue;
      // Diverging: the through stub is the OTHER leg, so f = Qb/(Qb+Qs). Converging
      // (suction): the through stub carries the STRAIGHT leg (Qs); the combined flow
      // is Qb + Qs. The fraction used for the K table is Qb/Qc = Qb/(Qb+Qs), same
      // denominator as diverging — reversal changes direction, not which passage
      // carries which flow, so reading Qb/Qthrough alone (Qb/Qs) was wrong.
      const f0 = Math.abs(br.q) / Math.max(1e-6, Math.abs(br.q) + Math.abs(thr.q));
      const f = Math.min(0.95, Math.max(0.05, f0));
      override.set(t.id, f);
    }
    if (override.size > 0) {
      const re = solveCore(parts, air, override);
      if (re.converged) {
        solved = re;
      } else {
        // Do NOT silently keep the typed-K solve while claiming a natural split.
        solved.warnings.push(
          'Natural-split re-solve (tee K read at the achieved split) did not converge; the result uses the tee K from the typed split. Treat the split as approximate.'
        );
      }
    }
  }

  // Report the achieved branch share as plain information (not a target check).
  if (solved.converged) {
    for (const t of tees) {
      const br = solved.edges.find((e) => e.teeOwner === t.id && e.teeLeg === 'branch');
      const thr = solved.edges.find((e) => e.teeOwner === t.id && e.teeLeg === 'through');
      if (!br || !thr) continue;
      const inc = Math.abs(br.q) + Math.abs(thr.q);
      if (inc < 1e-6) continue;
      // A "split" only exists when the junction is fed BOTH by an upstream edge and
      // continues downstream, i.e. the through and branch carry different streams.
      // When the trunk is dead-ended (a sealed cap at the start, or a branch that is
      // the only way in), the branch and the through carry the SAME air in series —
      // 380 in the branch and 380 through is 100%, not "50% of a split".
      const sameStream = Math.abs(Math.abs(br.q) - Math.abs(thr.q)) <= Math.max(0.5, 0.02 * inc);
      if (sameStream) {
        solved.warnings.push(
          `${t.name}: branch is the sole inlet/outlet here (the other side is capped or dead-ended), so all ${Math.abs(br.q).toFixed(0)} CFM passes through it to the run — this is not a split.`
        );
        continue;
      }
      const frac = (Math.abs(br.q) / inc) * 100;
      solved.warnings.push(`${t.name}: branch carries ${frac.toFixed(0)}% of the flow (natural split, K read at that split).`);
    }
  }
  return solved;
}

function solveCore(parts: Part[], air: AirSettings, splitOverride?: Map<string, number>): NodalResult {
  const topo = buildTopology(parts, air.flowMode ?? 'supply');
  const rho = airDensity(air.tempF, air.altitudeFt);
  const mu = airViscosity(air.tempF);
  const roughnessFt = MATERIALS[air.material].roughnessFt;
  const warnings: string[] = [...topo.warnings];

  const empty = (msg: string): NodalResult => ({
    q: 0, rho, mu, roughnessFt, requiredSp: 0, availableSp: 0, totalLoss: 0, maxVelocityFpm: 0,
    edges: [], nodes: [], byPartId: new Map(), warnings: [...warnings, msg],
    converged: false, iterations: 0, residual: 0, spMin: 0, spMax: 0, topology: topo,
  });
  if (parts.length === 0) return empty('Add a source to start the run.');

  const edges = topo.edges;
  const E = edges.length;
  if (!edges.some((e) => isSource(e.part))) return empty('Add a fan, blower or air source somewhere in the run.');

  // Entrance and exit losses are NOT folded into the edge Ks. They are applied
  // once per open path in the requiredSp computation below (entrance K at the
  // inlet, K_exit=1 at each discharge), so the solved field and the reported
  // required static agree without double-counting (Grok item #2).
  const hy = edges.map((e) => {
    const h = hydraulics(e.part, e.reversed === true);
    // An outer re-solve may supply the solved natural split per tee; rebuild the
    // synthetic leg K at that split (same common->leg basis conversion as topology).
    if (e.teeOwner && e.teeLeg && splitOverride) {
      const f = splitOverride.get(e.teeOwner);
      const owner = allJunctions(parts).find((p) => p.id === e.teeOwner);
      if (f !== undefined && owner && (owner.type === 'tee' || owner.type === 'wye')) {
        const t = owner as any;
        const dc = Math.max(0.5, t.diameter);
        const db = Math.max(0.5, t.branchDiameter);
        const exhaust = (air.flowMode ?? 'supply') === 'exhaust';
        // Match topology.ts: a converging (suction) tee uses convergingTeeK on the
        // downstream-combined basis; a diverging tee uses 5-22/5-23 on the common.
        const branchBasis = Math.pow(1 / Math.max(1e-3, f), 2) * Math.pow(db / dc, 4);
        let kOwn: number;
        if (exhaust) {
          const conv = convergingTeeK(dc, db, f);
          if (e.teeLeg === 'branch') {
            kOwn = conv.kBranch * branchBasis;
          } else {
            // the parts-list "through" stub is the DOWNSTREAM COMBINED leg in the
            // reversed graph, so it carries the straight-passage loss directly.
            kOwn = conv.kStraight;
          }
        } else {
          const coeff = owner.type === 'wye' ? wyeK(dc, db, f, t.branchAngle) : teeK(dc, db, f, t.branchAngle);
          const fLeg = e.teeLeg === 'branch' ? Math.max(1e-3, f) : Math.max(1e-3, 1 - f);
          const kCommon = e.teeLeg === 'branch' ? coeff.kBranch : coeff.kThrough;
          const dLeg = e.teeLeg === 'branch' ? db : dc;
          kOwn = kCommon * Math.pow(1 / fLeg, 2) * Math.pow(dLeg / dc, 4);
        }
        return { ...h, k: kOwn };
      }
    }
    return { ...h, k: h.k };
  });
  // a sealed cap closes its edge: no flow through it (structural dead end)
  const sealed = edges.map((e) => e.part.type === 'cap' && (e.part as any).holeDiameter <= 0);
  const flowSrc = edges.map((e) => isFan(e.part) && e.part.mode === 'cfm');
  const pressureSrc = edges.map((e) => isSource(e.part) && !flowSrc[edges.indexOf(e)]);

  // ---- device / topology guards (Grok item #9): fail loudly, not silently ----
  const cfmSetpoints = edges
    .map((e, i) => (flowSrc[i] ? Math.max(0, (e.part as FanPart).cfm) : null))
    .filter((v): v is number => v !== null);
  if (cfmSetpoints.length > 1) {
    const spread = Math.max(...cfmSetpoints) - Math.min(...cfmSetpoints);
    if (spread > 0.5) {
      warnings.push(
        `More than one CFM-locked fan with different setpoints (${cfmSetpoints.join(', ')} CFM): only the first is honoured; the others' setpoints are ignored. Set them equal, or use fan curves.`
      );
    }
  }
  const curveFanBeyondCfm = edges.findIndex(
    (e, i) => isFan(e.part) && (e.part as FanPart).mode === 'curve' && flowSrc.some((f) => f)
  );
  if (curveFanBeyondCfm >= 0 && cfmSetpoints.length >= 1) {
    warnings.push(
      'A fan on a curve shares the run with a CFM-locked fan: the curve is not solved here — check the real operating point, or make the second device the only source.'
    );
  }
  // a tee first in the list: the open inlet has no edge into it (orphan inlet)
  if (parts[0]?.type === 'tee' || parts[0]?.type === 'wye') {
    warnings.push(
      `"${(parts[0] as any).name}" is the first fitting — the open inlet has no duct into it, so the tee is not fed from the inlet. Put a duct or a fan before the tee.`
    );
  }
  // SUCTION sanity: a suction run must resolve to exactly ONE exhaust outlet (the
  // discharge) with at least one pickup (a mouth). Anything else means the run does
  // not describe an extractor, and the terminal losses / split would be meaningless.
  // (Roles are already resolved from the oriented graph, so this cannot misfire on a
  // valid many-pickup layout — an earlier fan-side walk did.)
  if ((air.flowMode ?? 'supply') === 'exhaust') {
    const openR = topo.nodes.filter((n) => n.open);
    const nDischarge = openR.filter((n) => n.role === 'discharge').length;
    const nMouth = openR.filter((n) => n.role === 'mouth').length;
    if (nDischarge !== 1) {
      warnings.push(
        `Suction: the run resolves to ${nDischarge} exhaust outlet(s); an extractor needs exactly ONE open discharge (e.g. the riser after the fan). Cap or remove the extra open ends.`
      );
    }
    if (nMouth === 0) {
      warnings.push(
        'Suction: no open pickup on the inlet side — the fan has nothing to pull from. Add a pickup, or check the Supply/Exhaust setting.'
      );
    }
  }
  // a curve fan as the only source in a branching network: the operating flow is
  // pre-solved from a series-equivalent loss, which over-counts parallel branches
  // (Grok item #6) — flag it rather than present a confident number.
  if (
    !flowSrc.some(Boolean) &&
    (parts[0]?.type === 'tee' || parts.some((p) => p.type === 'tee' || p.type === 'wye')) &&
    parts.some((p) => isFan(p) && p.mode === 'curve')
  ) {
    warnings.push(
      'A fan on a curve is the only source in a branching network: its operating flow is pre-solved from a series-equivalent loss, so the CFM is approximate. Use a CFM setting, or a fan curve on a non-branching run, for an exact operating point.'
    );
  }

  // main flow: from the first CFM device, or (for a fan on a curve / air source)
  // from the operating point the full network demands. The operating point is
  // found with the same curve-vs-resistance root solve the series solver uses, so
  // a curve fan is fed as a fixed flow source at that point (bounded by its curve).
  const qMain = (() => {
    const i = flowSrc.indexOf(true);
    if (i >= 0) return Math.max(0, (edges[i].part as FanPart).cfm);
    // no CFM device: solve the operating flow from the series-equivalent model
    try {
      // lazy import avoided — inline via the solver module would cycle; approximate
      // with a bracketed root solve on the first fan against total network loss.
      const fanEdge = edges.find((e) => isFan(e.part)) || edges.find((e) => e.part.type === 'pressure');
      if (!fanEdge) return 0;
      const part = fanEdge.part;
      const riseAt = (q: number) => fanStaticAt(part, q);
      // Resistance along the WORST real path, not a sum of every edge: a branching
      // network's loss is the worst fan->outlet path, and summing all parallel legs
      // (the old series-equivalent) over-counted so badly that a manifold's operating
      // flow collapsed to a few CFM. Find the max-loss path fan-outlet as a widest
      // path over the topology.
      const fanIdx0 = edges.indexOf(fanEdge);
      const pathLoss = (q: number) => {
        const adj = new Map<number, { to: number; w: number }[]>();
        for (let j = 0; j < E; j++) {
          if (j === fanIdx0) continue;
          // a sealed cap is a WALL: it carries no flow, so it can never be part of
          // the path the fan pushes through. Including it made the "worst path" run
          // through the cap's K=1e5, which priced the network at ~129,000 in.w.g and
          // collapsed a curve fan's operating flow to a few CFM.
          if (edges[j].part.type === 'cap' && ((edges[j].part as any).holeDiameter ?? 0) <= 0) continue;
          const w = Math.abs(hydraulicDrop(hy[j], q, rho, mu, roughnessFt).drop);
          (adj.get(edges[j].from) ?? adj.set(edges[j].from, []).get(edges[j].from)!).push({ to: edges[j].to, w });
          (adj.get(edges[j].to) ?? adj.set(edges[j].to, []).get(edges[j].to)!).push({ to: edges[j].from, w });
        }
        // widest path from the fan's outlet to every open node (Bellman-Ford style
        // relaxation — small graphs, no sorting, bounded passes so it can't hang)
        const bestP = new Map<number, number>([[fanEdge.to, 0]]);
        const nodeIds = topo.nodes.map((nd) => nd.id);
        for (let pass = 0; pass < nodeIds.length; pass++) {
          let changed = false;
          for (const id of nodeIds) {
            const d = bestP.get(id);
            if (d === undefined) continue;
            for (const { to, w } of adj.get(id) ?? []) {
              const cand = d + w;
              if (cand > (bestP.get(to) ?? -1) + 1e-12) { bestP.set(to, cand); changed = true; }
            }
          }
          if (!changed) break;
        }
        const openIds = new Set(topo.nodes.filter((nd) => nd.open && nd.role !== 'mouth').map((nd) => nd.id));
        let worst = 0;
        for (const [id, d] of bestP) if (openIds.has(id)) worst = Math.max(worst, d);
        return worst;
      };
      const netLoss = (q: number) => {
        let s = pathLoss(q);
        // terminal losses: one intake entrance + one discharge exit VP
        const dIn = hy[0]?.dIn ?? 12;
        const dOut = hy[E - 1]?.dOut ?? 12;
        s += air.entranceK * velocityPressureInWg(velocityFpm(q, dIn), rho);
        s += velocityPressureInWg(velocityFpm(q, dOut), rho);
        return s;
      };
      const f = (q: number) => riseAt(q) - netLoss(q);
      if (f(0) <= 0) return 0;
      let hi = part.type === 'pressure' ? 200 : Math.max(10, (part as FanPart).maxCfm || 800);
      let guard = 0;
      while (f(hi) > 0 && guard++ < 40) hi *= 1.6;
      if (f(hi) > 0) return hi;
      let lo = 0;
      for (let k = 0; k < 100; k++) {
        const mid = (lo + hi) / 2;
        if (f(mid) > 0) lo = mid; else hi = mid;
        if (hi - lo < 1e-4) break;
      }
      return (lo + hi) / 2;
    } catch {
      return 400;
    }
  })();

  // A fan on a curve / air source is now driven at its operating flow, so treat
  // that edge as a flow source too (rise reported afterwards from the pressure gap).
  if (qMain > 0) {
    for (let i = 0; i < E; i++) {
      if (pressureSrc[i] && (isFan(edges[i].part) || edges[i].part.type === 'pressure')) {
        // first such device carries the flow; leave others as pressure sources
        flowSrc[i] = true;
        pressureSrc[i] = false;
        break;
      }
    }
  }

  // nodes
  const openSet = new Set(topo.nodes.filter((n) => n.open).map((n) => n.id));
  // A node is a real pressure unknown unless it's open OR it's a dead-end whose
  // only incident edge is a sealed cap (no flow through it → its static is free
  // and would leave the system underdetermined). Exclude those from the solve.
  const freeIds = topo.nodes
    .filter((n) => !n.open)
    .filter((n) => {
      const inc = edges.map((e, i) => ({ e, i })).filter(({ e }) => e.from === n.id || e.to === n.id);
      return !(inc.length > 0 && inc.every(({ i }) => sealed[i]));
    })
    .map((n) => n.id);
  const p = new Map<number, number>();
  for (const n of topo.nodes) p.set(n.id, 0);

  // flow on every edge (flow-source edges are fixed; others solved)
  const q = new Float64Array(E).fill(qMain);

  const passive = flowSrc.map((f) => !f); // index list

  // ---- Newton on node pressures with proper flow balance ----
  // Every edge carries a flow. A CFM device edge has its flow FIXED at qMain; its
  // static rise is whatever it takes (reported later). Passive edges obey
  // q = (p_from − p_to + rise)/R. Residual at each free node:
  //      Σ q_in − Σ q_out = 0
  // Open nodes are fixed at 0. Damped Newton with finite-difference Jacobian.
  const freeIdx = new Map<number, number>();
  freeIds.forEach((id, i) => freeIdx.set(id, i));
  const Nf = freeIds.length;
  const pv = new Float64Array(Nf);
  for (let i = 0; i < Nf; i++) pv[i] = p.get(freeIds[i]) ?? 0;

  const getP = (id: number) => (openSet.has(id) ? 0 : pv[freeIdx.get(id)!]);

  const MAX_ITER = 300;
  let iter = 0;
  let converged = false;
  let resid = Infinity;

  // Exit velocity pressure applies only to an edge that actually ENDS in open air
  // (a discharge to a room). An edge that flows into more duct carries no exit VP.
  const exitDiaOf = (i: number): number | undefined =>
    openSet.has(edges[i].to) && !sealed[i] ? hy[i].dOut : undefined;
  // An edge that STARTS at an open mouth is fed by the room: it owes an entrance
  // K·VP on its mouth-side bore. Put it in the resistance so a restrictive hood
  // reduces that pickup's flow (both supply intakes and suction pickups).
  const mouthOf = (i: number): { k: number; d: number } | undefined =>
    openSet.has(edges[i].from) && !sealed[i] ? { k: air.entranceK, d: hy[i].dIn } : undefined;

  const Rcur = () => {
    const R = new Float64Array(E);
    for (let i = 0; i < E; i++) {
      const m = mouthOf(i);
      R[i] = resistance(hy[i], q[i], rho, mu, roughnessFt, exitDiaOf(i), m?.k ?? 0, m?.d);
    }
    return R;
  };

  const edgeFlow = (i: number, R: number) => {
    if (sealed[i]) return 0; // sealed cap: no through-flow
    if (flowSrc[i]) {
      const p = edges[i].part;
      return isFan(p) && p.mode === 'cfm' ? Math.max(0, p.cfm) : qMain;
    }
    const e = edges[i];
    const rise = pressureSrc[i] ? fanStaticAt(e.part, q[i]) : 0;
    // linear conductance step; R is lagged and built from edgeHead (loss + ΔVP),
    // so at convergence dp = R·q = edgeHead(q) includes the Bernoulli term exactly.
    const dp = getP(e.from) - getP(e.to) + rise;
    return dp / Math.max(1e-9, R);
  };

  const residuals = (R: Float64Array): Float64Array => {
    const F = new Float64Array(Nf);
    for (let i = 0; i < E; i++) {
      const e = edges[i];
      const qe = edgeFlow(i, R[i]);
      if (e.from !== undefined && freeIdx.has(e.from)) F[freeIdx.get(e.from)!] -= qe;
      if (freeIdx.has(e.to)) F[freeIdx.get(e.to)!] += qe;
    }
    return F;
  };

  for (iter = 0; iter < MAX_ITER; iter++) {
    const R = Rcur();
    const F = residuals(R);
    resid = 0;
    for (let k = 0; k < Nf; k++) resid = Math.max(resid, Math.abs(F[k]));
    if (resid < 1e-3) {
      converged = true;
      break;
    }
    const Jm: number[][] = Array.from({ length: Nf }, () => new Array(Nf).fill(0));
    const h = 1e-4;
    for (let c = 0; c < Nf; c++) {
      const save = pv[c];
      pv[c] = save + h;
      const Fp = residuals(R);
      pv[c] = save;
      for (let r = 0; r < Nf; r++) Jm[r][c] = (Fp[r] - F[r]) / h;
    }
    const sol = solveDense(Jm, F, Nf);
    if (!sol) break;
    let maxStep = 0;
    for (let k = 0; k < Nf; k++) maxStep = Math.max(maxStep, Math.abs(sol[k]));
    const cap = maxStep > 5 ? 5 / maxStep : 1;
    const lambda = (iter < 4 ? 0.8 : 1) * cap;
    for (let k = 0; k < Nf; k++) pv[k] -= lambda * sol[k];
    // IMPORTANT: refresh each edge's flow from the new pressures so the next
    // pass re-evaluates R at the *solved* flow (not the frozen qMain). Without
    // this the resistance stays wrong on low-flow branches and the pressure
    // field does not satisfy the reported losses (Grok item #5).
    // Under-relax the flow update: R(q) and ΔP(q) are both flow-dependent, so a
    // full Gauss-Seidel step can overshoot into 2-cycle oscillation.
    const relax = 0.4;
    for (let i = 0; i < E; i++) {
      const qNew = edgeFlow(i, R[i]);
      // a flow-source (CFM) edge is a hard constraint: snap it to its setpoint,
      // do not relax it toward it (Grok/Nemotron: keeps the fan on its setpoint)
      q[i] = flowSrc[i] || sealed[i] ? qNew : (1 - relax) * q[i] + relax * qNew;
    }
  }

  for (let k = 0; k < Nf; k++) p.set(freeIds[k], pv[k]);

  // final flows
  {
    const R = Rcur();
    for (let i = 0; i < E; i++) q[i] = edgeFlow(i, R[i]);
  }

  resid = 0;
  {
    const F = residuals(Rcur());
    for (let k = 0; k < Nf; k++) resid = Math.max(resid, Math.abs(F[k]));
  }
  if (resid < 1e-2) converged = true;

  // ---- assemble ----
  const edgesOut: NodalEdgeResult[] = [];
  const byPartId = new Map<string, NodalEdgeResult>();
  let maxVelocityFpm = 0;
  let totalLoss = 0;

  for (let i = 0; i < E; i++) {
    const e = edges[i];
    const qq = q[i];
    const { f, re, drop } = hydraulicDrop(hy[i], qq, rho, mu, roughnessFt);
    const vIn = velocityFpm(Math.abs(qq), hy[i].dIn);
    const vOut = velocityFpm(Math.abs(qq), hy[i].dOut);
    let rise = 0;
    if (flowSrc[i]) {
      rise = (p.get(e.to) ?? 0) - (p.get(e.from) ?? 0) + Math.abs(drop);
      rise = Math.max(rise, Math.abs(drop));
    } else if (pressureSrc[i]) {
      rise = fanStaticAt(e.part, qq);
    }
    const er: NodalEdgeResult = {
      index: e.index, part: e.part, q: qq, dIn: hy[i].dIn, dOut: hy[i].dOut, vIn, vOut, rho,
      loss: Math.abs(drop), rise, spIn: p.get(e.from) ?? 0, spOut: p.get(e.to) ?? 0,
      f, re, teeLeg: e.teeLeg, teeOwner: e.teeOwner,
    };
    edgesOut.push(er);
    if (e.index >= 0) byPartId.set(e.part.id, er);
    maxVelocityFpm = Math.max(maxVelocityFpm, vIn, vOut);
    totalLoss += Math.abs(drop);
  }

  const nodesOut: NodalNodeResult[] = topo.nodes.map((n) => {
    let net = 0;
    for (let i = 0; i < E; i++) {
      const e = edges[i];
      if (e.to === n.id) net += q[i];
      if (e.from === n.id) net -= q[i];
    }
    return { id: n.id, label: n.label, open: n.open, role: n.role, p: n.open ? 0 : p.get(n.id) ?? 0, imbalance: net };
  });

  const spVals = nodesOut.map((n) => n.p);
  const spMin = Math.min(...spVals, 0);
  const spMax = Math.max(...spVals, 0);
  // System flow = what the source actually passes. edge[0] is the trunk start,
  // which in a suction run is a sealed end carrying no flow, so key off a source.
  const srcIdx = edges.findIndex((e) => isSource(e.part));
  const qTotal = Math.abs(srcIdx >= 0 ? q[srcIdx] : q[0] ?? 0);

  // Required static, computed per open path (Grok item #2): entrance loss once,
  // plus for each open discharge the sum of the edge losses on the path the fan
  // feeds, plus that discharge's own exit velocity pressure. The fan must satisfy
  // the WORST path, so take the max — never the sum across parallel branches.
  const lossOf = (i: number) => Math.abs(edgesOut[i].loss);
  const neigh = new Map<number, number[]>(); // node -> [edge index]
  for (let i = 0; i < E; i++) {
    const e = edges[i];
    if (!neigh.has(e.from)) neigh.set(e.from, []);
    if (!neigh.has(e.to)) neigh.set(e.to, []);
    neigh.get(e.from)!.push(i);
    neigh.get(e.to)!.push(i);
  }

  // BFS from the fan-outlet node to each open node, tracking the accumulating loss
  const fanEdgeIdx = edges.findIndex((e) => e.part.type === 'centrifugal' || e.part.type === 'axial' || e.part.type === 'pressure');
  const ladderNode = fanEdgeIdx >= 0 ? edges[fanEdgeIdx].to : (edges[0]?.from ?? 0);
  const best = new Map<number, number>([[ladderNode, 0]]);
  const queue = [ladderNode];
  while (queue.length) {
    const at = queue.shift()!;
    const base = best.get(at)!;
    for (const i of neigh.get(at) ?? []) {
      if (i === fanEdgeIdx) continue; // don't cross back through the fan
      const e = edges[i];
      if (sealed[i]) continue;
      const nxt = e.from === at ? e.to : e.from;
      const cand = base + lossOf(i);
      if (!best.has(nxt) || cand < best.get(nxt)! - 1e-9) {
        best.set(nxt, cand);
        queue.push(nxt);
      }
    }
  }

  // Terminal losses are priced per open end: a mouth pays its entrance K, a
  // discharge pays its exit velocity pressure. Which is which comes from the roles
  // the topology assigned (supply: trunk start = mouth; exhaust: pickups = mouths,
  // the far outlet = discharge). They are added to requiredSp below (the static
  // balance that sets the SPLIT uses edgeHead separately — don't mix the two).
  const roleOf = new Map<number, 'mouth' | 'discharge'>();
  for (const nd of topo.nodes) {
    if (!nd.open) continue;
    roleOf.set(nd.id, nd.role ?? (nd.id === edges[0]?.from ? 'mouth' : 'discharge'));
  }
  /** entrance loss at an open mouth fed by `edgeIdx`, priced on the mouth-side bore */
  const mouthLoss = (edgeIdx: number, nodeId: number): number => {
    if (edgeIdx < 0) return 0;
    const e = edges[edgeIdx];
    // the edge may arrive at or leave the mouth; the mouth-side end is the one
    // touching `nodeId`.
    const bore = e.to === nodeId ? hy[edgeIdx].dOut : hy[edgeIdx].dIn;
    const d = bore || hy[edgeIdx].dIn || hy[edgeIdx].dOut;
    return air.entranceK * velocityPressureInWg(velocityFpm(Math.abs(q[edgeIdx]), d), rho);
  };
  /** exit velocity pressure lost at a discharge, priced on its own outlet bore */
  const exitLoss = (edgeIdx: number, nodeId: number): number => {
    if (edgeIdx < 0) return 0;
    const e = edges[edgeIdx];
    const bore = e.to === nodeId ? hy[edgeIdx].dOut : hy[edgeIdx].dIn;
    return velocityPressureInWg(velocityFpm(Math.abs(q[edgeIdx]), bore || hy[edgeIdx].dOut), rho);
  };

  let suctionLoss = 0;
  if (fanEdgeIdx >= 0) {
    const fanInNode = edges[fanEdgeIdx].from;
    const sbest = new Map<number, number>([[fanInNode, 0]]);
    const sq = [fanInNode];
    while (sq.length) {
      const at = sq.shift()!;
      const base = sbest.get(at)!;
      for (const i of neigh.get(at) ?? []) {
        if (i === fanEdgeIdx) continue;
        const e = edges[i];
        if (sealed[i]) continue;
        const nxt = e.from === at ? e.to : e.from;
        const cand = base + lossOf(i);
        if (!sbest.has(nxt) || cand < sbest.get(nxt)! - 1e-9) {
          sbest.set(nxt, cand);
          sq.push(nxt);
        }
      }
    }
    // The far end the fan pulls/pushes FROM depends on orientation: in supply the
    // air enters at the trunk start (edges[0].from); in exhaust it enters at the
    // drops (mouths), so we take the worst mouth reachable from the fan inlet.
    if ((air.flowMode ?? 'supply') === 'supply') {
      suctionLoss = sbest.get(edges[0].from) ?? 0;
    } else {
      let worst = 0;
      for (const [id, d] of sbest) if (roleOf.get(id) === 'mouth') worst = Math.max(worst, d);
      suctionLoss = worst;
    }
  }

  // requiredSp is the fan's TOTAL-pressure rise over the WORST path. Along any one
  // path the air passes through exactly one mouth (entrance) and one discharge
  // (exit VP), so both terminal losses on that path must ADD — taking a max across
  // terminals silently dropped the entrance loss (it halved requiredSp on a bare
  // fan and made every branchless run disagree with the series solver).
  const mouthByEdge = new Map<number, number>();
  const exitByEdge = new Map<number, number>();
  for (const n of nodesOut) {
    if (!n.open) continue;
    const role = roleOf.get(n.id) ?? 'discharge';
    const endEdge = edges.findIndex((e) => e.to === n.id);
    const startEdge = edges.findIndex((e) => e.from === n.id);
    const ei = endEdge >= 0 ? endEdge : startEdge;
    if (ei < 0) continue;
    if (role === 'mouth') mouthByEdge.set(n.id, mouthLoss(ei, n.id));
    else exitByEdge.set(n.id, exitLoss(ei, n.id));
  }

  let maxPathReq = 0;
  for (const n of nodesOut) {
    if (!n.open) continue;
    const pathLoss = best.get(n.id);
    if (pathLoss === undefined) continue;
    const here = (mouthByEdge.get(n.id) ?? 0) + (exitByEdge.get(n.id) ?? 0);
    // The far end of the path is the SINGLE exhaust outlet (exhaust) or the intake
    // (supply). Pair each with the worst opposite terminal on a real path, not an
    // arbitrary first entry: the fan must satisfy the worst mouth AND the worst
    // discharge independently, so take the max of each set rather than whichever
    // map entry happened to come first. (An arbitrary find() mispriced a
    // multi-pickup exhaust rig's requiredSp.)
    const otherMouth = mouthByEdge.size ? Math.max(...mouthByEdge.values()) : 0;
    const otherExit = exitByEdge.size ? Math.max(...exitByEdge.values()) : 0;
    // don't double-count a terminal that is this very node
    const pairsOwnMouth = mouthByEdge.has(n.id);
    const pairsOwnExit = exitByEdge.has(n.id);
    maxPathReq = Math.max(
      maxPathReq,
      here + (pairsOwnMouth ? 0 : otherMouth) + (pairsOwnExit ? 0 : otherExit) + suctionLoss + pathLoss
    );
  }

  const fanRise = edgesOut.reduce((s, e) => (e.rise > 0 ? s + e.rise : s), 0);
  // For a CFM-locked fan the rise is whatever the network demands; for judging fan
  // adequacy the meaningful number is the worst-path requirement.
  const requiredSp = maxPathReq > 1e-6 ? maxPathReq : fanRise;
  const availableSp = fanRise;

  if (!converged) warnings.push('Nodal solver did not fully converge — check branch sizes and split settings.');
  if (topo.hasTee) warnings.push('Branching network: flow splits at each tee; node pressures solved simultaneously.');

  return {
    q: qTotal, rho, mu, roughnessFt, requiredSp, availableSp, totalLoss, maxVelocityFpm,
    edges: edgesOut, nodes: nodesOut, byPartId, warnings, converged, iterations: iter, residual: resid,
    spMin, spMax, topology: topo,
  };
}

/** Dense Gaussian elimination with partial pivoting: solves J·x = F. */
function solveDense(J: number[][], F: Float64Array, n: number): Float64Array | null {
  const M = J.map((row) => row.slice());
  const b = Array.from(F);
  for (let col = 0; col < n; col++) {
    let piv = col;
    let maxv = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > maxv) { maxv = Math.abs(M[r][col]); piv = r; }
    if (maxv < 1e-14) return null;
    if (piv !== col) { [M[col], M[piv]] = [M[piv], M[col]]; [b[col], b[piv]] = [b[piv], b[col]]; }
    for (let r = col + 1; r < n; r++) {
      const f = M[r][col] / M[col][col];
      if (f === 0) continue;
      for (let c = col; c < n; c++) M[r][c] -= f * M[col][c];
      b[r] -= f * b[col];
    }
  }
  const out = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let sum = b[r];
    for (let c = r + 1; c < n; c++) sum -= M[r][c] * out[c];
    out[r] = sum / M[r][r];
  }
  return out;
}
