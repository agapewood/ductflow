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
import { teeK, wyeK } from './fittings';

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
}

export interface TopoNode {
  id: number;
  open: boolean;
  label: string;
  /** true when this node is a tee junction (3 ports) */
  tee?: string;
}

export interface Topology {
  nodes: TopoNode[];
  edges: TopoEdge[];
  hasTee: boolean;
  warnings: string[];
}

let __nodeSeq = 1;
const nextNode = () => __nodeSeq++;

export function buildTopology(parts: Part[]): Topology {
  const nodes: TopoNode[] = [];
  const edges: TopoEdge[] = [];
  const warnings: string[] = [];
  let hasTee = false;

  const mkNode = (label: string, open: boolean, tee?: string): TopoNode => {
    const nd: TopoNode = { id: nextNode(), label, open, tee };
    nodes.push(nd);
    return nd;
  };

  if (parts.length === 0) return { nodes, edges, hasTee, warnings };

  const first = mkNode('Open inlet', true);
  let cur = first;

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const isLast = i === parts.length - 1;

    if (part.type === 'tee' || part.type === 'wye') {
      hasTee = true;
      const tee = part as TeePart | WyePart;
      if (tee.split <= 0) warnings.push(`${tee.name}: branch split is 0 — no flow leaves the branch.`);
      if (tee.split >= 1) warnings.push(`${tee.name}: branch split is 100% — nothing continues through the main line.`);

      // The tee is a junction node. The edge arriving at `cur` (from upstream)
      // must end at the junction, so create the junction and retarget.
      const teeNode = mkNode(`${tee.name} junction`, false, tee.id);
      const incoming = edges[edges.length - 1];
      if (incoming) incoming.to = teeNode.id;

      // tee / wye loss coefficients, referenced to the COMMON-leg velocity (the
      // ASHRAE basis). Convert to each leg's OWN velocity basis using the fixed
      // split, so the solver (which evaluates K per-edge) applies the right loss:
      //   loss = K_own · VP(q_leg, d_leg),  with
      //   K_own = K_common · (q_common/q_leg)² · (d_leg/d_common)⁴
      const isWye = part.type === 'wye';
      const coeff = isWye
        ? wyeK(tee.diameter, tee.branchDiameter, tee.split, tee.branchAngle)
        : teeK(tee.diameter, tee.branchDiameter, tee.split, tee.branchAngle);
      const dc = Math.max(0.5, tee.diameter);
      const db = Math.max(0.5, tee.branchDiameter);
      const fBranch = Math.max(1e-3, Math.min(0.999, tee.split));
      const fThrough = Math.max(1e-3, 1 - tee.split);
      // VP(q_leg) ∝ q²/d⁴, so K_own = K_common · (VP_common / VP_leg)
      const branchBasis = (1 / fBranch) ** 2 * (db / dc) ** 4;
      const throughBasis = (1 / fThrough) ** 2 * (dc / dc) ** 4;
      const kThroughOwn = coeff.kThrough * throughBasis;
      const kBranchOwn = coeff.kBranch * branchBasis;

      // through port: short stub through the tee body to a continuation node
      const throughNode = mkNode(`${tee.name} through`, false);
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
        from: teeNode.id,
        to: throughNode.id,
        openIn: false,
        openOut: false,
        teeLeg: 'through',
        teeOwner: tee.id,
      });

      // branch port. If the tee carries a REAL branch run (`tee.branch`), build it
      // as a chain of real edges ending at the declared termination; else fall back
      // to the legacy synthetic stub (one straight to an open discharge).
      const brParts = (tee.branch as Part[] | undefined) ?? [];
      if (brParts.length > 0) {
        const endKind = tee.branchEnd ?? 'open';
        // FIRST insert a dedicated tee-branch-loss stub carrying the tee's own K,
        // so the user's first branch fitting keeps ITS OWN loss coefficient (Grok:
        // painting the tee K onto the first user fitting clobbers e.g. an elbow K).
        const teeStubNode = mkNode(`${tee.name} branch tee`, false);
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
          from: teeNode.id,
          to: teeStubNode.id,
          openIn: false,
          openOut: false,
          teeLeg: 'branch',
          teeOwner: tee.id,
        });
        let bcur = teeStubNode;
        brParts.forEach((bp, bi) => {
          const last = bi === brParts.length - 1;
          const isCap = bp.type === 'cap';
          const bnext = mkNode(`${bp.name} ${isCap ? 'cap' : 'outlet'}`,
            last ? (endKind === 'open' && !isCap) : false);
          edges.push({
            index: -(1000 + bi), // synthetic index space for branch parts
            part: bp,
            from: bcur.id,
            to: bnext.id,
            openIn: false,
            openOut: last && endKind === 'open' && !isCap,
            // no teeLeg here: these are the user's real fittings with their own K
          });
          bcur = bnext;
        });
      } else {
        // legacy stub: a short straight of branchLength to an open discharge
        const branchEndNode = mkNode(`${tee.name} branch discharge`, true);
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
          from: teeNode.id,
          to: branchEndNode.id,
          openIn: false,
          openOut: true,
          teeLeg: 'branch',
          teeOwner: tee.id,
        });
      }

      // the main line continues from the through node — but if this is the last
      // part, the through node is the open discharge.
      if (isLast) {
        throughNode.open = true;
        throughNode.label = 'Open discharge';
      }
      cur = throughNode;
      continue;
    }

    // ordinary series edge from cur to the next node. If the NEXT part is a tee,
    // this edge will be retargeted to the tee junction, so don't create an
    // outlet node for it yet (avoids an orphan node).
    const nextIsTee = i + 1 < parts.length && (parts[i + 1].type === 'tee' || parts[i + 1].type === 'wye');
    if (nextIsTee) {
      edges.push({
        index: i,
        part,
        from: cur.id,
        to: -1, // filled in by the tee handler (retargeted to the junction)
        openIn: false,
        openOut: false,
      });
      continue;
    }

    const next = isLast ? mkNode('Open discharge', true) : mkNode(`${part.name} outlet`, false);
    edges.push({
      index: i,
      part,
      from: cur.id,
      to: next.id,
      openIn: false,
      openOut: isLast,
    });
    cur = next;
  }

  // If the run ended *on* a tee, its through node has no outgoing edge and is a
  // dead end that should be an open discharge.
  for (const nd of nodes) {
    if (nd.label.endsWith('through') && !nd.open) {
      const hasOut = edges.some((e) => e.from === nd.id);
      if (!hasOut) {
        nd.open = true;
        nd.label = 'Open discharge';
      }
    }
  }

  return { nodes, edges, hasTee, warnings };
}

export function openNodes(topo: Topology): TopoNode[] {
  return topo.nodes.filter((n) => n.open);
}

export function deviceEdges(topo: Topology): TopoEdge[] {
  return topo.edges.filter((e) => isSource(e.part));
}
