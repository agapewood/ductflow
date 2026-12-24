"""
Independent Python nodal solver for branching duct networks.

Mirrors the physics of src/core/nodal.ts + src/core/topology.ts (the source of
truth), but solves with successive substitution on node static pressures instead
of damped Newton; both converge to the same fixed point.

Model
-----
Steady, incompressible. The network is a graph of nodes joined by edges (duct
parts). Unknowns are node static pressures; open ends are still air at 0 gauge.
A passive edge obeys the monotone head relation

    |drop(q)| - rise(q) = dp        dp = p_from - p_to

(Darcy-Weisbach friction + minor loss K*VP; rise = 0 for a passive edge), so its
flow is found by bisection on q with the sign of dp.

Topology (topology.ts)
----------------------
Parts become series edges. A tee/wye is a 3-port junction: the arriving edge is
retargeted to end at the junction, a short "through" stub (straight, bore = main)
continues the main line, and a "branch" stub (straight, bore = branchDiameter,
length = branchLength) runs to its own open discharge. Each stub carries the
fitting's K converted from the ASHRAE common-leg basis to the leg's own velocity
basis with the fixed split:

    K_leg = K_common * (1/f)^2 * (d_leg/d_common)^4      f = leg flow fraction

Devices (nodal.ts)
------------------
A CFM-locked fan/blower is a FLOW SOURCE: its edge flow is fixed to its own
setpoint and it enters the pressure update as a known injection, not a g-term.
A curve fan or fixed-pressure air source is a PRESSURE SOURCE (rise =
fan_static(part, q) folded into the edge equation). When no CFM device exists,
the operating flow is found first by bisection on fan_static(q) - total network
loss (the TS qMain block) and that device edge is then fed as a flow source at
that flow. NOTE: like nodal.ts, that network loss is the sum of the passive
edge drops only — entrance/exit are NOT in it — so the operating point is the
friction-only match, exactly the TS approximation (the TS app reaches this path
only for runs that also contain a tee/wye/damper/cap; plain series runs are
solved by the series solver).

Sealed cap (holeDiameter <= 0)
------------------------------
Its edge flow is 0 structurally. If the only discharge is behind one, the run is
dead-ended: q = 0 is reported with a plain warning instead of a convergence
failure.

Entrance / exit
---------------
nodal.ts keeps the intake entrance loss and the exit velocity head OUT of the
edge Ks (its openNodeSet is unused; the comment about folding is stale) and adds
them once per open discharge path in requiredSp:

    requiredSp = max over open discharges of
        entranceK*VP(inlet flow, inlet dia)      (entrance, once)
      + suction-side loss (open inlet -> fan inlet, min-loss path)
      + discharge-path loss (fan outlet -> that open node, min-loss, never
        crossing the fan)
      + exit VP at that discharge's own flow and diameter

Folding them into the edges as well would double-count, so they stay out of the
edge losses here too — identical numbers to the TS solver.

Solve
-----
Each pass: (1) conductance g = 1/R at the current flows (R = |drop|/q, linearised
at q = 1 near zero flow); (2) every free node's pressure moves (0.5
under-relaxed) toward the conductance-weighted average of its neighbours, with
flow-source edges entering as fixed injections; (3) every edge flow is re-solved
from the new pressures by bisection and relaxed (0.4) — flows are NEVER frozen at
the fan CFM; (4) stop when the max pressure change < 1e-7 and the continuity
residual at free nodes < 1e-3 CFM.

Known limitation of the prescribed scheme: a junction rigidly tied to a dead-end
cluster (e.g. a tee whose through leg ends behind a sealed cap while a branch
stays open) converges very slowly — the near-zero-flow edges of the cluster have
a linearised conductance that blows up as q -> 0 and swamp the weighted average.
Such runs hit MAX_ITER and report converged=False with the usual warning. The
all-discharges-dead-ended case is detected up front instead (see above).
"""

from __future__ import annotations

import math
import os
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

# Reuse the verified helpers from server/solver.py (do NOT re-implement them).
# damper_k / cap_orifice_k feed hydraulics() internally for damper and cap edges.
from solver import (  # noqa: E402
    MATERIAL_ROUGHNESS_FT,
    SOURCE_TYPES,
    air_density,
    air_viscosity,
    velocity_fpm,
    vp_inwg,
    friction_factor,
    hydraulics,
    fan_static,
    tee_k,
    wye_k,
    damper_k,
    cap_orifice_k,
)

FAN_TYPES = ("axial", "centrifugal")

PRESSURE_RELAX = 0.5   # under-relaxation on the node-pressure update
FLOW_RELAX = 0.4       # under-relaxation on the edge-flow update (same as TS)
MAX_ITER = 6000   # stiff junctions (widely differing leg resistances) converge slowly
RESID_TOL = 1e-3       # CFM, continuity residual at free nodes
DP_TOL = 1e-7          # in. w.g., max pressure change per pass

SEALED_CAP_MSG = "No steady flow: the run is dead-ended by a sealed cap"


class _Node:
    __slots__ = ("id", "label", "open", "tee")

    def __init__(self, nid, label, open_, tee=None):
        self.id = nid
        self.label = label
        self.open = open_
        self.tee = tee


class _Edge:
    __slots__ = ("part", "frm", "to", "hy", "leg", "owner", "index", "sealed")

    def __init__(self, part, frm, to, hy, leg=None, owner=None, index=-1, sealed=False):
        self.part = part
        self.frm = frm
        self.to = to
        self.hy = hy
        self.leg = leg
        self.owner = owner
        self.index = index
        self.sealed = sealed


# --------------------------------------------------------------------------- #
# topology (mirrors src/core/topology.ts buildTopology)
# --------------------------------------------------------------------------- #
def _build_topology(parts):
    """Parts -> (nodes, edges, warnings, has_tee, tee_nodes)."""
    nodes = []
    edges = []
    warnings = []
    tee_nodes = {}
    has_tee = False
    nid = [0]

    def mk_node(label, open_, tee=None):
        nid[0] += 1
        nd = _Node(nid[0], label, open_, tee)
        nodes.append(nd)
        return nd

    if not parts:
        return nodes, edges, warnings, has_tee, tee_nodes

    first = mk_node("Open inlet", True)
    cur = first

    for i, part in enumerate(parts):
        is_last = i == len(parts) - 1
        t = part["type"]

        if t in ("tee", "wye"):
            has_tee = True
            name = part.get("name", part["id"])
            split = float(part.get("split", 0.5))
            if split <= 0:
                warnings.append(f"{name}: branch split is 0 — no flow leaves the branch.")
            if split >= 1:
                warnings.append(f"{name}: branch split is 100% — nothing continues through the main line.")

            # the tee is a junction node; retarget the arriving edge to end here
            tee_node = mk_node(f"{name} junction", False, part["id"])
            tee_nodes[part["id"]] = tee_node
            if edges:
                edges[-1].to = tee_node

            # fitting K on the ASHRAE common-leg basis -> each leg's own basis
            dc = max(0.5, float(part["diameter"]))
            db = max(0.5, float(part["branchDiameter"]))
            angle = float(part.get("branchAngle", 90.0))
            if t == "wye":
                k_th_c, k_br_c, _ = wye_k(dc, db, split, angle)
            else:
                k_th_c, k_br_c, _ = tee_k(dc, db, split, angle)
            f_branch = max(1e-3, min(0.999, split))
            f_through = max(1e-3, 1.0 - split)
            k_through_own = k_th_c * (1.0 / f_through) ** 2 * (dc / dc) ** 4
            k_branch_own = k_br_c * (1.0 / f_branch) ** 2 * (db / dc) ** 4

            # through stub: short straight through the tee body
            through_node = mk_node(f"{name} through", False)
            thru_part = {"id": f"{part['id']}-through", "name": f"{name} through", "roll": 0,
                         "type": "straight", "diameter": dc, "length": max(1.0, dc * 0.6)}
            thru_hy = hydraulics(thru_part)
            thru_hy["k"] = k_through_own
            edges.append(_Edge(thru_part, tee_node, through_node, thru_hy, "through", part["id"]))

            # branch stub: its own leg out to an open discharge
            br_node = mk_node(f"{name} branch discharge", True)
            br_part = {"id": f"{part['id']}-branch", "name": f"{name} branch leg", "roll": 0,
                       "type": "straight", "diameter": db,
                       "length": max(1.0, float(part["branchLength"]))}
            br_hy = hydraulics(br_part)
            br_hy["k"] = k_branch_own
            edges.append(_Edge(br_part, tee_node, br_node, br_hy, "branch", part["id"]))

            # if the tee is the last part, its through node is the open discharge
            if is_last:
                through_node.open = True
                through_node.label = "Open discharge"
            cur = through_node
            continue

        # ordinary series edge. If the next part is a tee the outlet node is not
        # created yet — the tee handler retargets this edge to its junction.
        next_is_tee = i + 1 < len(parts) and parts[i + 1]["type"] in ("tee", "wye")
        if next_is_tee:
            edges.append(_Edge(part, cur, None, hydraulics(part), index=i))
            continue

        nxt = mk_node("Open discharge", True) if is_last else mk_node(f"{part.get('name', '')} outlet", False)
        sealed = t == "cap" and float(part.get("holeDiameter", 0.0)) <= 0
        edges.append(_Edge(part, cur, nxt, hydraulics(part), index=i, sealed=sealed))
        cur = nxt

    # a "through" node left without an outgoing edge is a dead end -> open discharge
    for nd in nodes:
        if nd.label.endswith("through") and not nd.open:
            if not any(e.frm is nd for e in edges):
                nd.open = True
                nd.label = "Open discharge"

    return nodes, edges, warnings, has_tee, tee_nodes


# --------------------------------------------------------------------------- #
# edge hydraulics (mirrors nodal.ts hydraulicDrop / resistance)
# --------------------------------------------------------------------------- #
def _drop(hy, q, rho, mu, rough):
    """Signed static pressure drop along an edge at flow q + friction factor + Re."""
    aq = abs(q)
    d_mean = max(0.05, (hy["dIn"] + hy["dOut"]) / 2.0)
    v_mean = velocity_fpm(aq, d_mean)
    re = rho * (v_mean / 60.0) * (d_mean / 12.0) / mu
    f = friction_factor(re, rough / max(1e-6, d_mean / 12.0))
    friction = f * (hy["lengthIn"] / 12.0) / max(1e-6, d_mean / 12.0) * vp_inwg(v_mean, rho)
    minor = hy["k"] * vp_inwg(velocity_fpm(aq, hy["dRef"]), rho)
    return math.copysign(friction + minor, q), f, re


def _resistance(hy, q, rho, mu, rough):
    """R = |drop|/q at the current flow, linearised at q = 1 near zero flow."""
    drop, _, _ = _drop(hy, q, rho, mu, rough)
    d = abs(drop)
    if abs(q) > 1e-6 and d > 1e-9:
        return d / abs(q)
    ref, _, _ = _drop(hy, 1.0, rho, mu, rough)
    return abs(ref)


def _solve_q(hy, dp, rise_fn, rho, mu, rough):
    """Signed edge flow for dp = p_from - p_to.

    Solves drop(m) - rise(m) = |dp| for m >= 0 by bisection (drop is monotone
    increasing in m, rise non-increasing), then takes the sign of dp. Passive
    edges have rise_fn = None.
    """
    target = abs(dp)
    if target <= 0.0:
        return 0.0

    def g(m):
        d, _, _ = _drop(hy, m, rho, mu, rough)
        return d - (rise_fn(m) if rise_fn is not None else 0.0) - target

    lo, hi = 0.0, 1.0
    guard = 0
    while g(hi) < 0.0 and guard < 60:  # expand the bracket (drop grows ~ q^2)
        hi *= 2.0
        guard += 1
    for _ in range(45):
        mid = (lo + hi) / 2.0
        if g(mid) < 0.0:
            lo = mid
        else:
            hi = mid
    return math.copysign((lo + hi) / 2.0, dp)


def _empty(rho, mu, roughness, warnings, msg, converged=False):
    return {
        "q": 0.0, "rho": rho, "mu": mu, "roughnessFt": roughness,
        "requiredSp": 0.0, "availableSp": 0.0, "totalLoss": 0.0, "maxVelocityFpm": 0.0,
        "converged": converged, "iterations": 0, "residual": 0.0,
        "parts": [], "nodes": [], "edges": [], "flows": {},
        "spMin": 0.0, "spMax": 0.0,
        "warnings": list(warnings) + [msg],
    }


# --------------------------------------------------------------------------- #
# solve
# --------------------------------------------------------------------------- #
def solve_nodal(network: dict) -> dict:
    parts = network.get("parts") or []
    air = network.get("air") or {}
    temp_f = float(air.get("tempF", 70.0))
    altitude = float(air.get("altitudeFt", 0.0))
    entrance_k = float(air.get("entranceK", 0.5))
    roughness = MATERIAL_ROUGHNESS_FT.get(air.get("material", "galvanized"), 0.0005)

    rho = air_density(temp_f, altitude)
    mu = air_viscosity(temp_f)

    if not parts:
        return _empty(rho, mu, roughness, [], "Add a source to start the run.")

    nodes, edges, warnings, has_tee, tee_nodes = _build_topology(parts)
    E = len(edges)
    if not edges or not any(e.part["type"] in SOURCE_TYPES for e in edges):
        return _empty(rho, mu, roughness, warnings,
                      "Add a fan, blower or air source somewhere in the run.")

    # ---- device classification (nodal.ts) -----------------------------------
    # CFM-locked fan/blower -> flow source; curve fan / air source -> pressure
    # source (rise folded into the edge equation).
    flow_src = [e.part["type"] in FAN_TYPES and e.part.get("mode", "cfm") == "cfm"
                for e in edges]
    pressure_src = [e.part["type"] in SOURCE_TYPES and not flow_src[i]
                    for i, e in enumerate(edges)]
    sealed = [e.sealed for e in edges]

    # device / topology guards (nodal.ts): fail loudly, not silently
    cfm_setpoints = [max(0.0, float(e.part["cfm"])) for i, e in enumerate(edges) if flow_src[i]]
    if len(cfm_setpoints) > 1:
        spread = max(cfm_setpoints) - min(cfm_setpoints)
        if spread > 0.5:
            joined = ", ".join(f"{v:g}" for v in cfm_setpoints)
            warnings.append(
                f"More than one CFM-locked fan with different setpoints ({joined} CFM): only the "
                f"first is honoured; the others' setpoints are ignored. Set them equal, or use fan curves."
            )
    has_cfm = any(flow_src)
    if has_cfm and any(e.part["type"] in FAN_TYPES and e.part.get("mode", "cfm") != "cfm" for e in edges):
        warnings.append(
            "A fan on a curve shares the run with a CFM-locked fan: the curve is not solved here — "
            "check the real operating point, or make the second device the only source."
        )
    if parts[0]["type"] in ("tee", "wye"):
        warnings.append(
            f"\"{parts[0].get('name', parts[0]['id'])}\" is the first fitting — the open inlet has no "
            f"duct into it, so the tee is not fed from the inlet. Put a duct or a fan before the tee."
        )

    # ---- operating flow for a non-CFM device (nodal.ts qMain block) ---------
    def net_loss(q):
        # sum of |drop| over every non-source edge (series-equivalent resistance)
        s = 0.0
        for i, e in enumerate(edges):
            if e.part["type"] in SOURCE_TYPES:
                continue
            d, _, _ = _drop(edges[i].hy, q, rho, mu, roughness)
            s += abs(d)
        return s

    if has_cfm:
        i0 = flow_src.index(True)
        q_main = max(0.0, float(edges[i0].part["cfm"]))
    else:
        fan_edge = next((e for e in edges if e.part["type"] in FAN_TYPES), None)
        if fan_edge is None:
            fan_edge = next((e for e in edges if e.part["type"] == "pressure"), None)
        if fan_edge is None:
            q_main = 0.0
        else:
            rise_at = lambda q: fan_static(fan_edge.part, q)
            f = lambda q: rise_at(q) - net_loss(q)
            if f(0.0) <= 0.0:
                q_main = 0.0
            else:
                hi = 200.0 if fan_edge.part["type"] == "pressure" else \
                    max(10.0, float(fan_edge.part.get("maxCfm") or 800))
                guard = 0
                while f(hi) > 0.0 and guard < 40:
                    hi *= 1.6
                    guard += 1
                if f(hi) > 0.0:
                    q_main = hi
                else:
                    lo = 0.0
                    for _ in range(100):
                        mid = (lo + hi) / 2.0
                        if f(mid) > 0.0:
                            lo = mid
                        else:
                            hi = mid
                        if hi - lo < 1e-4:
                            break
                    q_main = (lo + hi) / 2.0

    # A curve fan / air source driven at its operating flow becomes a flow source
    # too (its rise is reported afterwards from the pressure gap).
    if q_main > 0.0:
        for i in range(E):
            if pressure_src[i]:
                flow_src[i] = True
                pressure_src[i] = False
                break

    # fixed flow per flow-source edge: a CFM-mode device carries its OWN setpoint;
    # a converted curve fan / air source carries the operating flow q_main
    fixed_q = [0.0] * E
    for i, e in enumerate(edges):
        if flow_src[i]:
            cfm_mode = e.part["type"] in FAN_TYPES and e.part.get("mode", "cfm") == "cfm"
            fixed_q[i] = max(0.0, float(e.part["cfm"])) if cfm_mode else q_main

    # rise function per edge (pressure sources only)
    rise_fns = [None] * E
    for i, e in enumerate(edges):
        if pressure_src[i]:
            _part = e.part
            rise_fns[i] = lambda m, _p=_part: fan_static(_p, m)

    # ---- sealed caps: a dead end blocks its edge -----------------------------
    inlet_node = edges[0].frm
    exits = [nd for nd in nodes if nd.open and nd is not inlet_node]
    adj = {}
    for i, e in enumerate(edges):
        if sealed[i]:
            continue
        adj.setdefault(e.frm.id, []).append(e.to)
        adj.setdefault(e.to.id, []).append(e.frm)
    seen = {inlet_node.id}
    stack = [inlet_node]
    while stack:
        at = stack.pop()
        for nb in adj.get(at.id, []):
            if nb.id not in seen:
                seen.add(nb.id)
                stack.append(nb)
    live_exits = [nd for nd in exits if nd.id in seen]
    if exits and not live_exits:
        # definitive answer, not a solver failure
        return _empty(rho, mu, roughness, warnings, SEALED_CAP_MSG, converged=True)

    # ---- successive substitution on node pressures ---------------------------
    free_nodes = [nd for nd in nodes if not nd.open]
    p = {nd.id: 0.0 for nd in nodes}  # open nodes stay fixed at 0 gauge

    # per free node: passive (non-sealed, non-source) neighbour edges + the fixed
    # injection from flow-source edges
    nbr_passive = {nd.id: [] for nd in free_nodes}
    src_inject = {nd.id: 0.0 for nd in free_nodes}
    for i, e in enumerate(edges):
        if sealed[i]:
            continue
        if flow_src[i]:
            for nd in (e.frm, e.to):
                if nd.id in src_inject:
                    src_inject[nd.id] += fixed_q[i] if nd is e.to else -fixed_q[i]
        else:
            if e.frm.id in nbr_passive:
                nbr_passive[e.frm.id].append((i, e.to))
            if e.to.id in nbr_passive:
                nbr_passive[e.to.id].append((i, e.frm))

    passive_idx = [i for i in range(E) if not flow_src[i] and not sealed[i]]

    q = [q_main] * E  # initial guess (nodal.ts fills qMain); sealed edges carry 0
    for i in range(E):
        if sealed[i]:
            q[i] = 0.0

    iterations = 0
    residual = float("inf")
    converged = False

    def solved_flows():
        """Every edge flow re-solved from the current pressures (monotone bisection)."""
        out = [0.0] * E
        for i in range(E):
            if sealed[i]:
                out[i] = 0.0
            elif flow_src[i]:
                out[i] = fixed_q[i]
            else:
                e = edges[i]
                dp = p[e.frm.id] - p[e.to.id]
                out[i] = _solve_q(e.hy, dp, rise_fns[i], rho, mu, roughness)
        return out

    def continuity_residual(qs):
        """Worst |sum q_in - sum q_out| over the free nodes, in CFM."""
        worst = 0.0
        for nd in free_nodes:
            net = 0.0
            for i, e in enumerate(edges):
                if e.to is nd:
                    net += qs[i]
                if e.frm is nd:
                    net -= qs[i]
            worst = max(worst, abs(net))
        return worst

    for iterations in range(1, MAX_ITER + 1):
        # 1. conductances at the current flows
        g = [0.0] * E
        for i in passive_idx:
            r = _resistance(edges[i].hy, q[i], rho, mu, roughness)
            g[i] = 1.0 / r if r > 0.0 else 0.0

        # 2. pressure: conductance-weighted neighbour average, under-relaxed.
        #    Flow sources enter as known injections, never as g-terms.
        max_dp = 0.0
        for nd in free_nodes:
            num = src_inject[nd.id]
            den = 0.0
            for i, other in nbr_passive[nd.id]:
                num += g[i] * p[other.id]
                den += g[i]
            if den <= 0.0:
                continue
            step = PRESSURE_RELAX * (num / den - p[nd.id])
            p[nd.id] += step
            if abs(step) > max_dp:
                max_dp = abs(step)

        # 3. flows: re-solve every edge from the new pressures, then relax
        qs = solved_flows()
        for i in range(E):
            q[i] = (1.0 - FLOW_RELAX) * q[i] + FLOW_RELAX * qs[i]

        # 4. convergence: pressure settled AND continuity balanced
        residual = continuity_residual(qs)
        if residual < RESID_TOL and max_dp < DP_TOL:
            converged = True
            break

    # final refresh at the converged pressures (nodal.ts does the same)
    q = solved_flows()
    residual = continuity_residual(q)

    # ---- assemble (nodal.ts) --------------------------------------------------
    losses = [0.0] * E
    rises = [0.0] * E
    max_velocity = 0.0
    total_loss = 0.0
    for i, e in enumerate(edges):
        drop, _, _ = _drop(e.hy, q[i], rho, mu, roughness)
        losses[i] = abs(drop)
        total_loss += losses[i]
        v_in = velocity_fpm(abs(q[i]), e.hy["dIn"])
        v_out = velocity_fpm(abs(q[i]), e.hy["dOut"])
        max_velocity = max(max_velocity, v_in, v_out)
        if flow_src[i]:
            # the device's rise is whatever the pressure gap demands
            rises[i] = max(p[e.to.id] - p[e.frm.id] + losses[i], losses[i])
        elif pressure_src[i]:
            rises[i] = fan_static(e.part, q[i])

    q_total = abs(q[0]) if E else 0.0

    # ---- required static, per open discharge path (max, never summed) ---------
    neigh = {}
    for i, e in enumerate(edges):
        neigh.setdefault(e.frm.id, []).append(i)
        neigh.setdefault(e.to.id, []).append(i)

    fan_idx = next((i for i, e in enumerate(edges)
                    if e.part["type"] in ("centrifugal", "axial", "pressure")), -1)
    ladder = edges[fan_idx].to if fan_idx >= 0 else edges[0].frm

    def min_loss_paths(start):
        """Bellman-Ford style min-loss map (node id -> accumulated |loss|)."""
        best = {start.id: 0.0}
        queue = [start]
        while queue:
            at = queue.pop(0)
            base = best[at.id]
            for i in neigh.get(at.id, []):
                if i == fan_idx or sealed[i]:
                    continue  # never cross the fan; sealed legs carry no flow
                e = edges[i]
                nxt = e.to if e.frm is at else e.frm
                cand = base + losses[i]
                if nxt.id not in best or cand < best[nxt.id] - 1e-9:
                    best[nxt.id] = cand
                    queue.append(nxt)
        return best

    best = min_loss_paths(ladder)

    # suction side: open inlet -> fan inlet (a mid-run fan pulls through it too)
    suction_loss = 0.0
    if fan_idx >= 0:
        sbest = min_loss_paths(edges[fan_idx].frm)
        suction_loss = sbest.get(edges[0].frm.id, 0.0)

    inlet_vp = vp_inwg(velocity_fpm(q_total, edges[0].hy["dIn"]), rho)
    entrance_loss = entrance_k * inlet_vp

    max_path_req = 0.0
    for nd in nodes:
        if not nd.open or nd is edges[0].frm:
            continue  # the open inlet is not a discharge
        end_edge = next((i for i, e in enumerate(edges) if e.to is nd), -1)
        if end_edge < 0:
            continue
        exit_vp = vp_inwg(velocity_fpm(abs(q[end_edge]), edges[end_edge].hy["dOut"]), rho)
        path_loss = best.get(nd.id)
        if path_loss is None:
            continue
        max_path_req = max(max_path_req, entrance_loss + suction_loss + path_loss + exit_vp)

    fan_rise = sum(r for r in rises if r > 0.0)
    required_sp = max_path_req if max_path_req > 1e-6 else fan_rise
    available_sp = fan_rise

    # ---- output records --------------------------------------------------------
    rec_by_index = {}
    stub_acc = {}
    for i, e in enumerate(edges):
        v = max(velocity_fpm(abs(q[i]), e.hy["dIn"]), velocity_fpm(abs(q[i]), e.hy["dOut"]))
        rec = {
            "id": e.part["id"], "name": e.part.get("name", e.part["id"]), "type": e.part["type"],
            "dIn": e.hy["dIn"], "dOut": e.hy["dOut"], "k": e.hy["k"],
            "velocityFpm": v, "loss": losses[i], "q": q[i],
            "spIn": p[e.frm.id], "spOut": p[e.to.id],
        }
        if flow_src[i] or pressure_src[i]:
            rec["rise"] = rises[i]  # devices only, per the result contract
        if e.leg is None:
            rec_by_index[e.index] = rec
        else:
            # synthetic leg: folded into its owner's tee/wye row below
            acc = stub_acc.setdefault(e.owner, {"k": 0.0, "loss": 0.0})
            acc["k"] += e.hy["k"]
            acc["loss"] += losses[i]

    parts_out = []
    for idx, part in enumerate(parts):
        if part["type"] in ("tee", "wye"):
            # the fitting itself is a junction, not an edge: report the junction
            # summary (stub K/loss summed, flow and statics of the junction node)
            acc = stub_acc.get(part["id"], {"k": 0.0, "loss": 0.0})
            jnode = tee_nodes.get(part["id"])
            q_in = sum(q[i] for i, e in enumerate(edges) if jnode is not None and e.to is jnode)
            d = float(part["diameter"])
            jp = p[jnode.id] if jnode is not None else 0.0
            parts_out.append({
                "id": part["id"], "name": part.get("name", part["id"]), "type": part["type"],
                "dIn": d, "dOut": d, "k": acc["k"],
                "velocityFpm": velocity_fpm(q_in, d), "loss": acc["loss"], "q": q_in,
                "spIn": jp, "spOut": jp,
            })
        elif idx in rec_by_index:
            parts_out.append(rec_by_index[idx])

    nodes_out = [
        {"id": nd.id, "label": nd.label, "open": nd.open,
         "p": 0.0 if nd.open else p[nd.id]}
        for nd in nodes
    ]

    sp_vals = [nd["p"] for nd in nodes_out]
    sp_min = min(sp_vals + [0.0])
    sp_max = max(sp_vals + [0.0])

    if not converged:
        warnings.append("Nodal solver did not fully converge — check branch sizes and split settings.")
    if has_tee:
        warnings.append("Branching network: flow splits at each tee; node pressures solved simultaneously.")

    flows = {e.part["id"]: q[i] for i, e in enumerate(edges)}

    return {
        "q": q_total, "rho": rho, "mu": mu, "roughnessFt": roughness,
        "requiredSp": required_sp, "availableSp": available_sp,
        "totalLoss": total_loss, "maxVelocityFpm": max_velocity,
        "converged": converged, "iterations": iterations, "residual": residual,
        "parts": parts_out, "nodes": nodes_out,
        "edges": [
            {"id": e.part["id"], "leg": e.leg, "q": q[i], "loss": losses[i], "k": e.hy["k"]}
            for i, e in enumerate(edges)
        ],
        "flows": flows,
        "warnings": warnings,
        "spMin": sp_min, "spMax": sp_max,
    }