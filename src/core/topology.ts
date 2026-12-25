/**
 * Network topology
 * ----------------
 * Turns the flat list of fittings the user builds into a graph the nodal solver
 * can work on.
 *
 * Without a tee, `Part[]` is a single series path:
 *
 *      ○──e0──○──e1──○──e2──○
 *      inlet                  discharge
 *
 * A tee is a junction, not an edge. It has three ports:
 *
 *                    ┌── through edge ──► (main line continues) ──► ○ open
 *      inlet ──e0──► (T) front
 *                    └── branch edge  ──► ○ open
 *
 * So a tee introduces:
 *   - ONE junction node (the tee itself),
 *   - an incoming edge (the uptream duct, ending at the junction),
 *   - a `through` edge (the next main-line part, leaving the junction),
 *   - a `branch` edge (a synthetic leg to its own open discharge).
 *
 * Every edge records which tee leg it belongs to, so the solver can tag the
 * branch flow and pressure. With no tee this is the same series path as before,
 * which is why the nodal solver reproduces the series answer exactly.
 */

import type { Part, TeePart, WyePart } from './types';
import { isSource } from './types';
import { teeK, wyeK, convergingTeeK } from './fittings';

export interface TopoEdge {
  index: number;
  part: Part;
  from: number;
  to: number;
  openIn: boolean;
  openOut: boolean;
  /** set when this edge leaves (or arrives at) a tee: which leg */
  teeLeg?: 'through' | 'branch';
  /** owner tee part id */
  teeOwner?: string;
  /**
   * True when this edge was emitted with from/to swapped relative to the authored
   * part (suction-side edges). It tells the hydraulics which physical end is the
   * inlet, so a cone's contraction/expansion (and its ΔVP) is computed for the
   * real flow direction.
   */
  reversed?: boolean;
}

export interface TopoNode {
  id: number;
  open: boolean;
  label: string;
  /** true when this node is a tee junction (3 ports) */
  tee?: string;
  /**
   * How an open node faces the room:
   *   'mouth'    — air enters here (an entrance loss applies)
   *   'discharge'— air leaves here (an exit velocity pressure is lost)
   * Set from AirSettings.flowMode; when absent the caller infers it.
   */
  role?: 'mouth' | 'discharge';
}

export interface Topology {
  nodes: TopoNode[];
  edges: TopoEdge[];
  hasTee: boolean;
  warnings: string[];
}

/**
 * Why exhaust REVERSES the graph instead of only relabelling roles
 * ---------------------------------------------------------------
 * Every edge is solved as q = (p_from − p_to + rise)/R, so an edge's `from`/`to`
 * orientation IS its flow direction. Relabelling a node `mouth` vs `discharge`
 * only changes which terminal loss is priced — it does not move any air. That is
 * exactly why the first half-conversion gave exhaust drops the same (wrong) flows
 * as supply.
 *
 * So exhaust builds the same physical parts with every edge's `from`/`to` swapped:
 * air runs room → pickup → junction → trunk → fan → outlet. Nothing else in the
 * solver needs to know: it still solves (p_from − p_to + rise)/R and the field now
 * points the right way. Open-node roles are then assigned from the resulting graph
 * (see the role block at the end of this function).
 */

let __nodeSeq = 1;
const nextNode = () => __nodeSeq++;

/** bore of the downstream end of a part, used to size a zero-loss connector */
function hydraulicsInlet(p: Part): number {
  const any = p as any;
  if (p.type === 'cone') return any.diameterOut ?? any.diameterIn ?? 12;
  return any.diameter ?? 12;
}

let __synthCallSeq = 0;

export function buildTopology(parts: Part[], flowMode: 'supply' | 'exhaust' = 'supply'): Topology {
  const nodes: TopoNode[] = [];
  const edges: TopoEdge[] = [];
  const warnings: string[] = [];
  let hasTee = false;
  /** through-nodes whose enclosing chain ends sealed — must not be vented */
  const sealedThrough = new Set<number>();

  const reversing = flowMode === 'exhaust';
  // In suction, air runs the OPPOSITE way through everything UPSTREAM of the fan
  // (the pickups feed it), but keeps its authored direction DOWNSTREAM of it (the
  // fan discharges out the outlet duct). So a trunk part reverses only when it sits
  // before the source; a branch leg always reverses (it is a pickup). This is how a
  // real extractor is plumbed: suction side, fan, discharge side.
  const firstSourceIdx = parts.findIndex((p) => isSource(p));
  /**
   * Should this trunk edge be reversed? `i` is the part's top-level index and
   * `isBranch` marks edges inside a branch chain (always on the suction side).
   */
  const reverseEdge = (i: number, isBranch: boolean): boolean => {
    // Branch legs are decided by `towardFan` at the call site, not here.
    if (firstSourceIdx < 0) return reversing; // no source: reverse only in suction
    // Trunk parts keep their AUTHORED direction in supply: the list runs
    // inlet -> ... -> fan -> ... -> outlet, so intake ductwork already points toward
    // the fan (do NOT reverse it, or air would leave at the open inlet). Only the
    // suction graph (exhaust) reverses the trunk upstream of the fan.
    if (!reversing) return false;
    return i < firstSourceIdx;
  };
  /**
   * In SUPPLY mode, does this branch (owned by the part at top-level index `ownerIdx`)
   * sit on the INTAKE side of the fan? If so its legs feed the blower and must be
   * reversed to point toward it — otherwise the solver tries to push air OUT of an
   * intake. A branch on the discharge side flows outward and is left as authored.
   */
  const supplyBranchUpstream = (ownerIdx: number): boolean =>
    !reversing && firstSourceIdx > 0 && ownerIdx < firstSourceIdx;

  const mkNode = (label: string, open: boolean, tee?: string): TopoNode => {
    const nd: TopoNode = { id: nextNode(), label, open, tee };
    nodes.push(nd);
    return nd;
  };

  if (parts.length === 0) return { nodes, edges, hasTee, warnings };

  /**
   * Walk an ordered chain of fittings from `startNode`. Shared by the trunk (at
   * depth 0) and by every tee/wye branch (at any depth), which is what makes
   * NESTED branches work: a tee inside a branch gets the same junction treatment
   * as one on the trunk, instead of being flattened into a single edge.
   *
   * `prefix` only names the synthetic edges/nodes so a branch tee is legible in
   * the table; ids must stay stable because the UI looks edges up by id.
   */
  // Synthetic index budget. Real trunk parts MUST keep index 0..n-1 (the UI and
  // byPartId key off those). Branch chains get negative indices unique PER CALL —
  // a module-level base would collide on the second buildTopology in one process.
  let synthIdx = -(1000 + __synthCallSeq * 100000);
  __synthCallSeq++;
  const nextSynthIdx = () => --synthIdx;

  const buildChain = (
    chain: Part[],
    startNode: TopoNode,
    openAtEnd: boolean,
    idxBase: number,      // 0 for the trunk; >0 for a branch chain
    prefix: string,
    isBranch: boolean,    // edges here live inside a branch chain
    towardFan = false     // air in this chain flows TOWARD the fan (an intake leg)
  ): TopoNode => {
    // A sealed cap as the last part of a chain is a physical wall: it closes the
    // run no matter what `openAtEnd` (the tee's branchEnd / trunk ending) says.
    // Without this a branch declared "open" that ends in a real end cap still got
    // a phantom open discharge past the cap, so the solver tried to push the fan's
    // full CFM through the cap, diverged, and reported a bogus fan flow and a
    // ~-7 in.w.g field instead of "no flow: the run is capped".
    const lastPart = chain[chain.length - 1];
    const lastIsSealedCap =
      !!lastPart && lastPart.type === 'cap' && ((lastPart as any).holeDiameter ?? 0) <= 0;
    const effectiveOpen = openAtEnd && !lastIsSealedCap;
    let cur = startNode;
    for (let i = 0; i < chain.length; i++) {
      const part = chain[i];
      const isLast = i === chain.length - 1;
      // reverse THIS part's edges? (see reverseEdge: branches always, trunk only
      // before the fan)
      const rev = isBranch ? towardFan : reverseEdge(i, isBranch);

      if (part.type === 'tee' || part.type === 'wye') {
        hasTee = true;
        const tee = part as TeePart | WyePart;
        if (tee.split <= 0) warnings.push(`${tee.name}: branch split is 0 — no flow leaves the branch.`);
        if (tee.split >= 1) warnings.push(`${tee.name}: branch split is 100% — nothing continues through the main line.`);

        // The tee is a junction node. The edge arriving at `cur` (from upstream)
        // must end at the junction, so re-point it at the junction.
        // Only an edge that was BUILT to arrive at `cur` may be moved: its `to`
        // is `cur.id` and its `from` is cur's parent. The tee-K stub that feeds a
        // branch-starting tee is a synthetic leg (teeLeg set) with `from` = the
        // OUTER junction, so it is not that edge and must be left alone. Moving
        // the wrong edge orphans a node, which makes the Newton Jacobian singular
        // and the solve silently returns iters=0.
        const teeNode = mkNode(`${prefix}${tee.name} junction`, false, tee.id);
        const incoming = edges[edges.length - 1];
        if (incoming && (incoming.to === -1 || incoming.from === -1)) {
          // the "next part is a tee" case: a port was deferred. The deferred port
          // is the side that meets the tee — in supply that is `to`, in reversing
          // (suction) orientation it is `from`.
          if (incoming.to === -1) incoming.to = teeNode.id;
          else incoming.from = teeNode.id;
        } else if (incoming && incoming.teeLeg === undefined && (incoming.to === cur.id || incoming.from === cur.id)) {
          // A ready edge that already touches the tee's chain start: send its
          // tee-side port into the junction.
          if (incoming.to === cur.id) incoming.to = teeNode.id;
          else incoming.from = teeNode.id;
        } else {
          // The tee is FIRST in its chain (e.g. it opens a branch): the stub that
          // feeds `cur` already exists, so nothing yet connects `cur` to this new
          // junction. Emit that connector, or the junction is unreachable and the
          // Newton solve collapses the whole sub-chain to zero flow.
          // length 0 and K 0: this is pure connectivity, it must add NO friction
          // and NO minor loss, and it must take the bore of the leg feeding it so
          // it cannot mask a diameter step.
          const inDia = Math.max(0.5, edges.length ? hydraulicsInlet(edges[edges.length - 1].part) : (part as TeePart | WyePart).diameter);
          const linkPart: Part = {
            id: `${tee.id}-in`,
            name: `${prefix}${tee.name} inlet`,
            roll: 0,
            type: 'straight',
            diameter: inDia,
            length: 0,
          };
          (linkPart as any).__synthetic = true;
          (linkPart as any).__syntheticK = 0;
          edges.push({
            index: -1,
            part: linkPart,
            from: rev ? teeNode.id : cur.id,
            to: rev ? cur.id : teeNode.id,
            reversed: rev,
            openIn: false,
            openOut: false,
          });
        }

        // tee / wye loss coefficients, referenced to the COMMON-leg velocity (the
        // ASHRAE basis). Convert to each leg's OWN velocity basis using the nominal
        // split, so the solver (which evaluates K per-edge) applies the right loss:
        //   loss = K_own · VP(q_leg, d_leg),  with
        //   K_own = K_common · (q_common/q_leg)² · (d_leg/d_common)⁴
        // NOTE the split dependence is ALREADY inside teeK/wyeK, so this term only
        // refines the basis; it is not what sets the split (the solver does).
        const isWye = part.type === 'wye';
        const coeff = isWye
          ? wyeK(tee.diameter, tee.branchDiameter, tee.split, tee.branchAngle)
          : teeK(tee.diameter, tee.branchDiameter, tee.split, tee.branchAngle);
        const dc = Math.max(0.5, tee.diameter);
        const db = Math.max(0.5, tee.branchDiameter);
        // In a SUCTION (converging) tee the tables and the basis are different: the
        // reference is the DOWNSTREAM COMBINED leg, the straight leg's K is the
        // momentum result (positive), and the branch K is a flagged constant. See
        // convergingTeeK(). Using 5-22 here inflated the near tee's branch K 3.5x and
        // inverted the drop split.
        const conv = reversing
          ? convergingTeeK(tee.diameter, tee.branchDiameter, tee.split)
          : null;
        const fBranch = Math.max(1e-3, Math.min(0.999, tee.split));
        const fThrough = Math.max(1e-3, 1 - tee.split);
        // VP(q_leg) ∝ q²/d⁴, so K_own = K_common · (VP_common / VP_leg)
        const branchBasis = (1 / fBranch) ** 2 * (db / dc) ** 4;
        const throughBasis = (1 / fThrough) ** 2 * (dc / dc) ** 4;
        // Diverging basis is the upstream common. Converging basis is the DOWNSTREAM
        // COMBINED leg — which, in the reversed graph, is exactly the parts-list
        // "through" stub (same bore, same flow), so its own-basis K is kStraight.
        const kThroughOwn = conv ? conv.kStraight : coeff.kThrough * throughBasis;
        const kBranchOwn = conv
          ? conv.kBranch * branchBasis
          : coeff.kBranch * branchBasis;
        if (conv) {
          // one notice, not one per tee
          for (const nt of conv.notes) if (!warnings.includes(nt)) warnings.push(nt);
        }

        // through port: short stub through the tee body to a continuation node
        const throughNode = mkNode(`${prefix}${tee.name} through`, false);
        const throughPart: Part = {
          id: `${tee.id}-through`,
          name: `${tee.name} through`,
          roll: 0,
          type: 'straight',
          diameter: dc,
          length: Math.max(1, dc * 0.6),
        };
        (throughPart as any).__synthetic = true;
        (throughPart as any).__syntheticK = kThroughOwn;
        edges.push({
          index: -1,
          part: throughPart,
          from: rev ? throughNode.id : teeNode.id,
          to: rev ? teeNode.id : throughNode.id,
          reversed: rev,
          openIn: false,
          openOut: false,
          teeLeg: 'through',
          teeOwner: tee.id,
        });

        // branch port. If the tee carries a REAL branch run (`tee.branch`), build it
        // as a chain of real edges ending at the declared termination; else fall back
        // to the legacy synthetic stub (one straight to an open discharge).
        const brParts = (tee.branch as Part[] | undefined) ?? [];
        // Guard against the common modelling mistake: stacking several straights in
        // ONE branch chain reads as "several ports" but is a single series run with a
        // single open end. Capping that one end then kills the whole leg (there is
        // nothing to divert to), which surprises users. Two or more straights in a
        // row (no junction between) means "series, one port" — say so.
        {
          let run = 0;
          let sawStack = false;
          for (const bp of brParts) {
            if (bp.type === 'straight') { run++; if (run >= 2) sawStack = true; }
            else run = 0;
          }
          if (sawStack) {
            warnings.push(
              `${tee.name}: its branch is a single series run, so it has ONE open end (not one port per straights). To make parallel ports, put a tee/wye inside the branch for each extra port — capping one then diverts to the others.`
            );
          }
        }
        // Does this tee's branch feed the fan (an intake leg)? Then its stub and
        // chain must point INTO the junction; otherwise out (a discharge branch).
        const branchTowardFan =
          reversing || towardFan || (idxBase === 0 && supplyBranchUpstream(i));
        const brRev = branchTowardFan || rev;
        if (brParts.length > 0) {
          const endKind = tee.branchEnd ?? 'open';
          // FIRST insert a dedicated tee-branch-loss stub carrying the tee's own K,
          // so the user's first branch fitting keeps ITS OWN loss coefficient (Grok:
          // painting the tee K onto the first user fitting clobbers e.g. an elbow K).
          const teeStubNode = mkNode(`${prefix}${tee.name} branch tee`, false);
          const teeStubPart: Part = {
            id: `${tee.id}-branchstub`,
            name: `${tee.name} branch (tee)`,
            roll: 0,
            type: 'straight',
            diameter: db,
            length: Math.max(1, dc * 0.4),
          };
          (teeStubPart as any).__synthetic = true;
          (teeStubPart as any).__syntheticK = kBranchOwn;
          edges.push({
            index: -1,
            part: teeStubPart,
            from: brRev ? teeStubNode.id : teeNode.id,
            to: brRev ? teeNode.id : teeStubNode.id,
            reversed: brRev,
            openIn: false,
            openOut: false,
            teeLeg: 'branch',
            teeOwner: tee.id,
          });
          // RECURSE: the branch is another chain, so a tee/wye living in it becomes
          // a junction of its own (nested branches). Deeper chains get their own
          // synthetic index space so ids stay unique. The branch inherits the
          // toward-fan side computed above for its stub.
          buildChain(brParts, teeStubNode, endKind === 'open', idxBase + 1, `${prefix}${tee.name} › `, true, branchTowardFan);
        } else {
          // legacy stub: a short straight of branchLength to its declared ending.
          // It must respect branchEnd — a "sealed cap" branch with no explicit cap
          // fitting was previously forced open to atmosphere.
          const stubOpen = (tee.branchEnd ?? 'open') === 'open';
          const branchEndNode = mkNode(
            `${prefix}${tee.name} branch ${stubOpen ? 'discharge' : 'dead end'}`,
            stubOpen
          );
          const branchPart: Part = {
            id: `${tee.id}-branch`,
            name: `${tee.name} branch leg`,
            roll: 0,
            type: 'straight',
            diameter: db,
            length: Math.max(1, tee.branchLength),
          };
          (branchPart as any).__synthetic = true;
          (branchPart as any).__syntheticK = kBranchOwn;
          edges.push({
            index: -1,
            part: branchPart,
            from: brRev ? branchEndNode.id : teeNode.id,
            to: brRev ? teeNode.id : branchEndNode.id,
            reversed: brRev,
            openIn: false,
            openOut: stubOpen,
            teeLeg: 'branch',
            teeOwner: tee.id,
          });
        }

        // the main line continues from the through node — but if this is the last
        // part, its ending depends on whether the chain itself ends open or sealed.
        if (isLast && effectiveOpen) {
          throughNode.open = true;
          throughNode.label = `${prefix}Open discharge`;
        } else if (isLast) {
          // ends here but the chain is sealed: record it so the trailing sweep
          // does not mistake it for a discharge
          sealedThrough.add(throughNode.id);
          throughNode.label = `${prefix}Dead end (sealed)`;
        }
        cur = throughNode;
        continue;
      }

      // ordinary series edge from cur to the next node. If the NEXT part is a tee,
      // this edge will be retargeted to the tee junction, so don't create an
      // outlet node for it yet (avoids an orphan node).
      const nextIsTee =
        i + 1 < chain.length && (chain[i + 1].type === 'tee' || chain[i + 1].type === 'wye');
      if (nextIsTee) {
        edges.push({
          index: idxBase === 0 ? i : nextSynthIdx(),
          part,
          from: rev ? -1 : cur.id,
          to: rev ? cur.id : -1, // filled in by the tee handler (retargeted to the junction)
          reversed: rev,
          openIn: false,
          openOut: false,
        });
        continue;
      }

      const next = isLast
        ? mkNode(`${prefix}${effectiveOpen ? 'Open discharge' : 'Dead end'}`, effectiveOpen)
        : mkNode(`${prefix}${part.name} outlet`, false);
      edges.push({
        index: idxBase === 0 ? i : nextSynthIdx(),
        part,
        from: rev ? next.id : cur.id,
        to: rev ? cur.id : next.id,
        reversed: rev,
        openIn: false,
        openOut: isLast && effectiveOpen,
      });
      cur = next;
    }
    return cur;
  };

  // The trunk-start node. In supply it is always the open intake. In exhaust it is
  // only room-facing if the run OPENS there (a fan sitting at the intake, drawing
  // room air) — otherwise it is the closed far end of a suction trunk and must not
  // be vented, or it becomes a phantom inlet that steals flow from the pickups.
  const firstOpensInExhaust = isSource(parts[0] ?? ({} as Part));
  const first = mkNode('Open inlet', reversing ? firstOpensInExhaust : true);
  // NOTE: real trunk parts keep index = 0..n-1 (idxBase 0 → -0-i = -i) — that is
  // the convention byPartId and the UI already rely on.
  buildChain(parts, first, true, 0, '', false);

  // A tee's through node with no outgoing edge opened to atmosphere. That is
  // correct in SUPPLY orientation (air leaves through it). In EXHAUST orientation
  // air flows the other way, so "no outgoing edge" is the FEEDING end: such a
  // node must not be opened as a discharge — its real ending is whatever feeds it
  // (the trunk start, or a sealed cap). Opening it there would vent the suction
  // trunk to the room and short-circuit the fan.
  for (const nd of nodes) {
    if (sealedThrough.has(nd.id)) continue;
    if (!reversing && nd.label.endsWith('through') && !nd.open) {
      const hasOut = edges.some((e) => e.from === nd.id);
      if (!hasOut) {
        nd.open = true;
        nd.label = 'Open discharge';
      }
    }
  }

  // --- roles ---------------------------------------------------------------
  // Supply: the trunk start is the mouth, every other open end a discharge.
  // Exhaust: every branch/drop terminal is an INLET (mouth); the single OUTLET is
  // the trunk end on the far side of the fan along the parts list — the fan
  // discharges there to the room. Everything else open is a hood/pickup.
  const trunkStart = first;
  const outletId = (() => {
    if (!reversing) return -1;
    const openIds = new Set(nodes.filter((n) => n.open).map((n) => n.id));
    const fanIdx = edges.findIndex((e) => isSource(e.part));
    if (fanIdx < 0) return [...openIds][0] ?? -1;
    // Air runs along `from -> to`. From the fan's OUTLET node (`to`), follow edges
    // strictly downstream; the first open node reached is the exhaust outlet. A
    // directed walk cannot wander back to a pickup mouth the way an undirected one
    // did (which mislabelled the first drop as the outlet).
    const seen = new Set<number>();
    const queue = [edges[fanIdx].to];
    seen.add(edges[fanIdx].to);
    let outlet = -1;
    while (queue.length) {
      const at = queue.shift()!;
      if (at !== edges[fanIdx].to && openIds.has(at)) { outlet = at; break; }
      for (let i = 0; i < edges.length; i++) {
        if (i === fanIdx) continue;
        const e = edges[i];
        if (e.from === at && !seen.has(e.to)) { seen.add(e.to); queue.push(e.to); }
      }
    }
    if (outlet >= 0) return outlet;
    // Fan discharges straight to room (its `to` is itself open): that node is it.
    if (openIds.has(edges[fanIdx].to)) return edges[fanIdx].to;
    return [...openIds][0] ?? -1;
  })();

  for (const nd of nodes) {
    if (!nd.open) continue;
    if (!reversing) {
      // SUPPLY: decide intake vs discharge by which SIDE OF THE FAN the open end is
      // on — not by its position in the list. Everything upstream of the fan is an
      // INTAKE (air is drawn in there), everything downstream a DISCHARGE. Position
      // in the parts list is meaningless: a wye branch can sit before the blower and
      // is still an intake. Labelling it a discharge made the solver push air OUT of
      // an intake (and price an exit velocity pressure on it) — with the outlet
      // capped nothing could balance and the run froze. Cutting the graph at the fan
      // fixes that: remove the fan edge, then whichever component each open node is
      // in is its side.
      const fanIdx = edges.findIndex((e) => isSource(e.part));
      if (fanIdx < 0) {
        nd.role = nd.id === trunkStart.id ? 'mouth' : 'discharge';
        continue;
      }
      const fanEdge = edges[fanIdx];
      // adjacency WITHOUT the fan edge, so the two sides are disconnected
      const adj = new Map<number, number[]>();
      for (const e of edges) {
        if (e === fanEdge) continue;
        (adj.get(e.from) ?? adj.set(e.from, []).get(e.from)!).push(e.to);
        (adj.get(e.to) ?? adj.set(e.to, []).get(e.to)!).push(e.from);
      }
      const sideOf = (start: number): 'inlet' | 'outlet' | null => {
        if (start === fanEdge.from) return 'inlet';
        if (start === fanEdge.to) return 'outlet';
        const seen = new Set<number>([start]);
        const stack = [start];
        while (stack.length) {
          const id = stack.pop()!;
          if (id === fanEdge.from) return 'inlet';
          if (id === fanEdge.to) return 'outlet';
          for (const nx of adj.get(id) ?? []) if (!seen.has(nx)) { seen.add(nx); stack.push(nx); }
        }
        return null;
      };
      const side = sideOf(nd.id);
      const isIntake = side === 'inlet' || (side === null && nd.id === trunkStart.id);
      nd.role = isIntake ? 'mouth' : 'discharge';
      // Relabel by the resolved role, whatever the placeholder said. A branch stub
      // is created as "‹tee› branch discharge" before roles exist, so an INTAKE stub
      // used to display "discharge" — reading exactly like no flow.
      nd.label = nd.label
        .replace(/Open discharge/i, '')
        .replace(/branch discharge/i, 'branch')
        .replace(/branch dead end/i, 'branch dead end')
        .trim();
      nd.label = isIntake
        ? `${nd.label}${nd.label ? ' ' : ''}intake`
        : `${nd.label}${nd.label ? ' ' : ''}discharge`;
      continue;
    }
    const isOutlet = nd.id === outletId;
    nd.role = isOutlet ? 'discharge' : 'mouth';
    nd.label = isOutlet ? 'Exhaust outlet' : nd.label.replace('Open discharge', 'Pickup mouth');
  }

  // NOTE: no virtual "atmosphere" node is added here. An open node already IS the
  // room at zero static, so a fan whose outlet discharges straight into it is
  // modelled correctly by the existing open boundary — adding a second node for
  // the same room only splits the flow between two zero-pressure sinks.
  return { nodes, edges, hasTee, warnings };
}

export function openNodes(topo: Topology): TopoNode[] {
  return topo.nodes.filter((n) => n.open);
}

export function deviceEdges(topo: Topology): TopoEdge[] {
  return topo.edges.filter((e) => isSource(e.part));
}
