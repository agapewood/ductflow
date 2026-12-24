"""
Independent Python re-implementation of the DuctFlow 1D solver.

This exists to cross-check the TypeScript solver that runs in the browser. It is
written from the same physics but as separate code (pure stdlib, no shared
constants file) so that a mistake in either implementation shows up as a
deviation instead of being copied twice.

Pressure devices (fan / blower / air source) may sit anywhere in the run. The
profile is marched forward from the open inlet, so a mid-run blower produces
negative pressure upstream (suction) and positive pressure downstream.

Units: inches / CFM / in. w.g. at the boundary, ft / lbm / s internally.
"""

from __future__ import annotations

import json
import math
import sys

GC = 32.174
INWG_PER_PSF = 1.0 / 5.2022

MATERIAL_ROUGHNESS_FT = {
    "galvanized": 0.0005,
    "aluminum": 0.00016,
    "stainless": 0.00016,
    "flex": 0.003,
    "pvc": 0.000005,
    "concrete": 0.001,
}

# smooth 90 deg elbow, K vs R/D (ASHRAE round elbow table)
SWEEP90 = [
    (0.5, 0.71),
    (0.75, 0.50),
    (1.0, 0.35),
    (1.5, 0.22),
    (2.0, 0.19),
    (2.5, 0.17),
    (3.0, 0.16),
    (4.0, 0.15),
    (6.0, 0.14),
]
MITERED90_K = 1.3

SOURCE_TYPES = ("axial", "centrifugal", "pressure")


# --------------------------------------------------------------------------- #
# air properties
# --------------------------------------------------------------------------- #
def air_density(temp_f: float, altitude_ft: float) -> float:
    t_rankine = temp_f + 459.67
    pressure_ratio = (1.0 - 6.8756e-6 * max(0.0, altitude_ft)) ** 5.2559
    return (2116.2 * pressure_ratio) / (53.35 * t_rankine)


def air_viscosity(temp_f: float) -> float:
    """lbm/(ft*s) via Sutherland's law"""
    t_k = (temp_f - 32.0) * 5.0 / 9.0 + 273.15
    mu_si = 1.458e-6 * t_k ** 1.5 / (t_k + 110.4)
    return mu_si * 0.6719689


# --------------------------------------------------------------------------- #
# geometry helpers
# --------------------------------------------------------------------------- #
def area_ft2(diameter_in: float) -> float:
    r = (diameter_in / 12.0) / 2.0
    return math.pi * r * r


def velocity_fpm(cfm: float, diameter_in: float) -> float:
    a = area_ft2(diameter_in)
    return cfm / a if a > 1e-9 else 0.0


def vp_inwg(v_fpm: float, rho: float) -> float:
    v_fps = v_fpm / 60.0
    return 0.5 * rho * v_fps * v_fps / GC * INWG_PER_PSF


def d_in(part: dict) -> float:
    return float(part["diameterIn"]) if part["type"] == "cone" else float(part["diameter"])


def d_out(part: dict) -> float:
    return float(part["diameterOut"]) if part["type"] == "cone" else float(part["diameter"])


# --------------------------------------------------------------------------- #
# loss coefficients
# --------------------------------------------------------------------------- #
def friction_factor(re: float, rel_roughness: float) -> float:
    if re < 1.0:
        return 0.02
    if re < 2300.0:
        return 64.0 / max(re, 1.0)
    f = 0.25 / math.log10(rel_roughness / 3.7 + 5.74 / re ** 0.9) ** 2
    for _ in range(40):
        rhs = -2.0 * math.log10(rel_roughness / 3.7 + 2.51 / (re * math.sqrt(f)))
        f_next = 1.0 / rhs ** 2
        if abs(f_next - f) < 1e-12:
            break
        f = f_next
    return f


def sweep90_k(r_over_d: float) -> float:
    rd = min(max(r_over_d, SWEEP90[0][0]), SWEEP90[-1][0])
    for i in range(len(SWEEP90) - 1):
        x0, y0 = SWEEP90[i]
        x1, y1 = SWEEP90[i + 1]
        if x0 <= rd <= x1:
            t = math.log(rd / x0) / math.log(x1 / x0)
            return math.exp(math.log(y0) + t * (math.log(y1) - math.log(y0)))
    return SWEEP90[-1][1]


def elbow_k(diameter: float, angle: float, kind: str, inside_radius: float):
    theta = min(180.0, max(1.0, angle))
    d = max(0.5, diameter)
    if kind == "sharp":
        k90 = MITERED90_K
        r_center = d / 2.0
        p = 0.9
    else:
        r_center = max(0.0, inside_radius) + d / 2.0
        k90 = sweep90_k(r_center / d)
        p = 0.6
    k = k90 * (theta / 90.0) ** p
    return k, r_center


def cone_k(din: float, dout: float, length: float):
    a1 = math.pi * (din / 2.0) ** 2
    a2 = math.pi * (dout / 2.0) ** 2
    if abs(din - dout) < 1e-6:
        return 0.0, 0.0, 1.0, "straight"
    theta = 2.0 * math.degrees(math.atan(abs(dout - din) / (2.0 * length))) if length > 1e-6 else 180.0
    s = math.sin(math.radians(min(180.0, max(1.0, theta))) / 2.0)
    if dout < din:
        ratio = a2 / a1
        k = (1.0 - ratio) * (0.1 + 0.4 * s * s)
        return k, theta, ratio, "contraction"
    ratio = a1 / a2
    k = (1.0 - ratio) ** 2 * (1.0 - math.exp(-theta / 50.0))
    return k, theta, ratio, "expansion"


def hydraulics(part: dict) -> dict:
    t = part["type"]
    if t == "straight":
        d = float(part["diameter"])
        return {"dIn": d, "dOut": d, "lengthIn": max(0.0, float(part["length"])), "k": 0.0, "dRef": d}
    if t == "elbow":
        d = float(part["diameter"])
        k, r_center = elbow_k(d, float(part["angle"]), part["kind"], float(part["insideRadius"]))
        # ASHRAE elbow K already includes the bend loss; do not add arc friction.
        return {"dIn": d, "dOut": d, "lengthIn": 0.0, "k": k, "dRef": d}
    if t == "cone":
        din, dout = float(part["diameterIn"]), float(part["diameterOut"])
        k, _, _, _ = cone_k(din, dout, float(part["length"]))
        return {
            "dIn": din,
            "dOut": dout,
            "lengthIn": max(0.0, float(part["length"])),
            "k": k,
            "dRef": min(din, dout),
        }
    if t == "tee":
        d = float(part["diameter"])
        k_through, _, _ = tee_k(d, float(part["branchDiameter"]), float(part["split"]), float(part["branchAngle"]))
        return {"dIn": d, "dOut": d, "lengthIn": max(1.0, float(part["branchDiameter"])), "k": k_through, "dRef": d}
    if t == "wye":
        d = float(part["diameter"])
        k_through, _, _ = wye_k(d, float(part["branchDiameter"]), float(part["split"]), float(part["branchAngle"]))
        return {"dIn": d, "dOut": d, "lengthIn": max(1.0, float(part["branchDiameter"])), "k": k_through, "dRef": d}
    if t == "damper":
        d = float(part["diameter"])
        k, _ = damper_k(d, float(part.get("closed", 0.0)))
        return {"dIn": d, "dOut": d, "lengthIn": max(0.0, float(part.get("deadSpace", 0.0))), "k": k, "dRef": d}
    if t == "cap":
        d = float(part["diameter"])
        hole = float(part.get("holeDiameter", 0.0))
        if hole > 0:
            k, _ = cap_orifice_k(d, hole)
            return {"dIn": d, "dOut": d, "lengthIn": 0.0, "k": k, "dRef": d}
        return {"dIn": d, "dOut": d, "lengthIn": 0.0, "k": 1e5, "dRef": d}
    d = float(part["diameter"])
    return {"dIn": d, "dOut": d, "lengthIn": 0.0, "k": 0.0, "dRef": d}


def fan_static(part: dict, q: float) -> float:
    if part["type"] == "pressure":
        return float(part["pressure"])
    qmax = max(1e-6, float(part["maxCfm"]))
    qn = min(1.0, max(0.0, q / qmax))
    if part["type"] == "axial":
        base = 1.0 - qn ** 1.8
    else:
        base = 1.0 - 0.25 * qn - 0.75 * qn ** 2.2
    return max(0.0, float(part["maxSp"]) * base)


def device_rise(part: dict, q: float) -> float:
    return float(part["pressure"]) if part["type"] == "pressure" else fan_static(part, q)


# --------------------------------------------------------------------------- #
# tee / wye / damper / cap loss coefficients (independent port of the TS curves)
# --------------------------------------------------------------------------- #
# ASHRAE Fitting_Loss_Coefficients supplement 5-22 (Idelchik 7-22): square 90 tee,
# common-leg VP basis. Rows A_b/A_c, cols Q_b/Q_c (0.1..0.9), bilinear interpolation.
TEE_QS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]
TEE_BRANCH = [
    (0.5, [0.62, 0.48, 0.40, 0.40, 0.48, 0.60, 0.78, 1.1, 1.5]),
    (1.0, [0.67, 0.55, 0.46, 0.37, 0.32, 0.29, 0.29, 0.30, 0.37]),
    (2.0, [0.60, 0.52, 0.43, 0.33, 0.24, 0.17, 0.15, 0.17, 0.21]),
]
TEE_THROUGH = [
    (0.5, [-0.03, -0.06, -0.05, 0.0, 0.06, 0.12, 0.19, 0.27, 0.35]),
    (1.0, [-0.02, -0.04, -0.04, -0.01, 0.06, 0.13, 0.22, 0.30, 0.38]),
    (2.0, [0.10, 0.08, 0.06, 0.03, 0.0, -0.01, -0.02, -0.02, -0.03]),
]


def _table_interp(rows, ar: float, qb_qc: float) -> float:
    """Pick/interpolate a row by area ratio, then interpolate along the split axis."""
    sorted_rows = sorted(rows, key=lambda r: r[0])
    lower, upper = sorted_rows[0], sorted_rows[-1]
    if ar <= lower[0]:
        upper = lower
    elif ar >= upper[0]:
        lower = upper
    else:
        for i in range(len(sorted_rows) - 1):
            if sorted_rows[i][0] <= ar <= sorted_rows[i + 1][0]:
                lower, upper = sorted_rows[i], sorted_rows[i + 1]
                break
    rt = 0.0 if lower[0] == upper[0] else (ar - lower[0]) / (upper[0] - lower[0])
    row = [v + (u - v) * rt for v, u in zip(lower[1], upper[1])]
    x = min(TEE_QS[-1], max(TEE_QS[0], qb_qc))
    for i in range(len(TEE_QS) - 1):
        if TEE_QS[i] <= x <= TEE_QS[i + 1]:
            t = (x - TEE_QS[i]) / (TEE_QS[i + 1] - TEE_QS[i])
            return row[i] + (row[i + 1] - row[i]) * t
    return row[-1]


def tee_k(common_d: float, branch_d: float, branch_frac: float, angle_deg: float):
    """ASHRAE 5-22 square tee, common-leg VP basis (K_main may be negative:
    static regain in the through leg)."""
    dc = max(0.5, common_d)
    db = max(0.5, branch_d)
    area_ratio = (db * db) / (dc * dc)
    x = min(0.9, max(0.1, branch_frac))
    k_branch = _table_interp(TEE_BRANCH, area_ratio, x)
    k_through = _table_interp(TEE_THROUGH, area_ratio, x)
    return k_through, k_branch, area_ratio


# ASHRAE supplement 5-23 (Idelchik 7-21): wye branch C_c,b by A_b/A_c, published
# at 30 and 45 deg; interpolate between, clamp outside.
WYE_AR = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]
WYE_BRANCH_30 = [15.0, 2.5, 0.76, 0.27, 0.18, 0.16, 0.15, 0.15]
WYE_BRANCH_45 = [16.0, 3.2, 1.2, 0.54, 0.40, 0.35, 0.32, 0.31]


def _interp1(xs, ys, x: float) -> float:
    xc = min(xs[-1], max(xs[0], x))
    for i in range(len(xs) - 1):
        if xs[i] <= xc <= xs[i + 1]:
            t = (xc - xs[i]) / (xs[i + 1] - xs[i])
            return ys[i] + (ys[i + 1] - ys[i]) * t
    return ys[-1]


def wye_k(common_d: float, branch_d: float, branch_frac: float, angle_deg: float):
    """ASHRAE 5-23 wye, common-leg VP basis. Branch evaluated at 50% split then
    scaled mildly with the split; main leg a small positive 0.10."""
    dc = max(0.5, common_d)
    db = max(0.5, branch_d)
    area_ratio = (db * db) / (dc * dc)
    theta = angle_deg
    b_at_30 = _interp1(WYE_AR, WYE_BRANCH_30, area_ratio)
    b_at_45 = _interp1(WYE_AR, WYE_BRANCH_45, area_ratio)
    if theta <= 30:
        k_branch = b_at_30
    elif theta >= 45:
        k_branch = b_at_45
    else:
        k_branch = b_at_30 + (b_at_45 - b_at_30) * ((theta - 30.0) / 15.0)
    x = min(0.9, max(0.1, branch_frac))
    k_branch *= 0.6 + 0.8 * x
    k_through = 0.10
    return k_through, k_branch, area_ratio


# ASHRAE CR9-4 opposed-blade damper (Brown & Fellows), log-linear blade-angle
# characteristic, L/R ~ 0.5: blade angle -> K on the upstream (face) VP basis.
DAMPER_CR94 = [
    (0.0, 0.52),
    (10.0, 0.93),
    (20.0, 2.25),
    (30.0, 5.44),
    (40.0, 12.3),
    (50.0, 34.0),
    (60.0, 119.0),
    (70.0, 393.0),
    (80.0, 1045.0),
]


def damper_k(diameter_in: float, closed: float):
    """Opposed-blade damper K, ASHRAE CR9-4. `closed` is the fraction shut
    (0 = wide open, 1 = shut); blade angle = closed * 80 deg. Log-log
    interpolation of the table, exactly as src/core/fittings.ts damperK."""
    c = min(0.97, max(0.0, closed))
    theta = c * 80.0
    k = DAMPER_CR94[-1][1]
    for i in range(len(DAMPER_CR94) - 1):
        t0, k0 = DAMPER_CR94[i]
        t1, k1 = DAMPER_CR94[i + 1]
        if t0 <= theta <= t1:
            t = (theta - t0) / (t1 - t0)
            k = math.exp(math.log(k0) + t * (math.log(k1) - math.log(k0)))
            break
    # blade-open area fraction (reported only; the loss uses the face VP basis)
    alpha = max(0.02, 1.0 - c)
    return k, alpha


def cap_orifice_k(diameter_in: float, hole_in: float):
    """Loss of a sharp-edged cap orifice, referenced to the MAIN-BORE velocity
    pressure: K = 1/(Cd^2 * beta^4), beta = d_hole/d_duct, Cd = 0.6.
    Terminal orifice to the surrounding space (no downstream recovery), exactly
    as src/core/fittings.ts capOrificeK."""
    d = max(0.5, diameter_in)
    h = max(0.0, min(d, hole_in))
    if h <= 0:
        return float("inf"), 0.0
    beta = h / d
    cd = 0.6
    m = beta * beta
    k = 1.0 / (cd * cd * m * m)
    return k, beta


# --------------------------------------------------------------------------- #
# solve
# --------------------------------------------------------------------------- #
def solve(network: dict) -> dict:
    parts = network.get("parts") or []
    air = network.get("air") or {}
    temp_f = float(air.get("tempF", 70.0))
    altitude = float(air.get("altitudeFt", 0.0))
    entrance_k = float(air.get("entranceK", 0.5))
    roughness = MATERIAL_ROUGHNESS_FT.get(air.get("material", "galvanized"), 0.0005)

    if not parts:
        return {"q": 0.0, "requiredSp": 0.0, "availableSp": 0.0, "parts": [], "nodes": [], "warnings": ["no parts"]}
    devices = [p for p in parts if p["type"] in SOURCE_TYPES]
    if not devices:
        return {"q": 0.0, "requiredSp": 0.0, "availableSp": 0.0, "parts": [], "nodes": [],
                "warnings": ["no fan, blower or air source in the run"]}

    rho = air_density(temp_f, altitude)
    mu = air_viscosity(temp_f)
    n = len(parts)
    hy = [hydraulics(p) for p in parts]

    def vp_at(q: float, d: float) -> float:
        return vp_inwg(velocity_fpm(q, d), rho)

    def node_vp(q: float) -> list[float]:
        vp = [vp_at(q, hy[0]["dIn"])]
        for i in range(1, n):
            vp.append(vp_at(q, hy[i]["dIn"]))
        vp.append(vp_at(q, hy[-1]["dOut"]))
        return vp

    def part_loss(i: int, q: float) -> dict:
        h = hy[i]
        d_mean = max(0.05, (h["dIn"] + h["dOut"]) / 2.0)
        v_mean = velocity_fpm(q, d_mean)
        re = rho * (v_mean / 60.0) * (d_mean / 12.0) / mu
        f = friction_factor(re, roughness / max(1e-6, d_mean / 12.0))
        friction = f * (h["lengthIn"] / 12.0) / max(1e-6, d_mean / 12.0) * vp_inwg(v_mean, rho)
        v_ref = velocity_fpm(q, h["dRef"])
        minor = h["k"] * vp_inwg(v_ref, rho)
        return {"friction": friction, "minor": minor, "loss": friction + minor, "f": f, "re": re}

    def required_rise(q: float) -> float:
        vp = node_vp(q)
        total = entrance_k * vp[0] + vp[n]
        for i in range(n):
            total += part_loss(i, q)["loss"]
        return total

    def available_rise(q: float) -> float:
        return sum(device_rise(p, q) for p in devices)

    def solve_flow(qmax_hint: float) -> float:
        f = lambda q: available_rise(q) - required_rise(q)
        hi = max(10.0, qmax_hint)
        guard = 0
        while f(hi) > 0 and guard < 40:
            hi *= 1.6
            guard += 1
        if f(hi) > 0:
            return hi
        lo = 0.0
        for _ in range(120):
            mid = (lo + hi) / 2.0
            if f(mid) > 0:
                lo = mid
            else:
                hi = mid
            if hi - lo < 1e-7:
                break
        return (lo + hi) / 2.0

    cfm_devices = [p for p in devices if p["type"] != "pressure" and p.get("mode", "cfm") == "cfm"]
    if cfm_devices:
        q = max(0.0, float(cfm_devices[0]["cfm"]))
    else:
        hint = max(200.0, max([float(p["maxCfm"]) for p in devices if p["type"] != "pressure"] or [200.0]))
        q = solve_flow(hint)

    # distribute the required rise among the devices
    rises: dict[str, float] = {}
    fixed = 0.0
    for d in devices:
        if d["type"] == "pressure":
            rises[d["id"]] = float(d["pressure"])
            fixed += float(d["pressure"])
        elif d.get("mode", "cfm") == "curve":
            r = fan_static(d, q)
            rises[d["id"]] = r
            fixed += r
    residual = required_rise(q) - fixed
    for d in cfm_devices:
        rises[d["id"]] = residual / len(cfm_devices)

    # forward march from the open inlet (still air outside: TP = 0)
    vp = node_vp(q)
    tp = -entrance_k * vp[0]
    sp = tp - vp[0]

    sp_node = [sp]
    tp_node = [tp]
    out_parts = []
    for i in range(n):
        pl = part_loss(i, q)
        rise = rises.get(parts[i]["id"], 0.0)
        tp_out = tp - pl["loss"] + rise
        sp_out = tp_out - vp[i + 1]
        sp_in = sp
        out_parts.append({
            "id": parts[i]["id"],
            "name": parts[i].get("name", f"part {i}"),
            "type": parts[i]["type"],
            "dIn": hy[i]["dIn"],
            "dOut": hy[i]["dOut"],
            "k": hy[i]["k"],
            "f": pl["f"],
            "re": pl["re"],
            "velocityFpm": max(velocity_fpm(q, hy[i]["dIn"]), velocity_fpm(q, hy[i]["dOut"])),
            "frictionLoss": pl["friction"],
            "minorLoss": pl["minor"],
            "loss": pl["loss"],
            "rise": rise,
            "spIn": sp_in,
            "spOut": sp_out,
            "vpIn": vp[i],
            "vpOut": vp[i + 1],
            "tpIn": tp,
            "tpOut": tp_out,
        })
        sp_node.append(sp_out)
        tp_node.append(tp_out)
        sp = sp_out
        tp = tp_out

    nodes = []
    for i, p in enumerate(parts):
        nodes.append({
            "index": i,
            "label": "Open inlet" if i == 0 else f"{p.get('name','')} inlet",
            "diameter": hy[i]["dIn"],
            "velocityFpm": velocity_fpm(q, hy[i]["dIn"]),
            "vp": vp[i],
            "sp": sp_node[i],
            "tp": tp_node[i],
        })
    nodes.append({
        "index": n,
        "label": "Open discharge",
        "diameter": hy[-1]["dOut"],
        "velocityFpm": velocity_fpm(q, hy[-1]["dOut"]),
        "vp": vp[-1],
        "sp": 0.0,
        "tp": vp[-1],
    })

    return {
        "q": q,
        "rho": rho,
        "mu": mu,
        "requiredSp": required_rise(q),
        "availableSp": available_rise(q),
        "totalLoss": sum(p["loss"] for p in out_parts),
        "maxVelocityFpm": max(p["velocityFpm"] for p in out_parts),
        "parts": out_parts,
        "nodes": nodes,
        "warnings": [],
    }


# --------------------------------------------------------------------------- #
# CLI: python solver.py network.json
# --------------------------------------------------------------------------- #
def _print_table(result: dict) -> None:
    print(f"Q = {result['q']:.1f} CFM   required rise = {result['requiredSp']:.4f} in. w.g.   "
          f"available = {result['availableSp']:.4f} in. w.g.")
    print(f"{'fitting':<22}{'D in':>7}{'v fpm':>9}{'K':>8}{'loss':>10}{'rise':>9}{'SP out':>10}")
    for p in result["parts"]:
        print(f"{p['name'][:21]:<22}{p['dIn']:>7.2f}{p['velocityFpm']:>9.0f}"
              f"{p['k']:>8.3f}{p['loss']:>10.4f}{p['rise']:>9.4f}{p['spOut']:>10.4f}")


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("usage: python solver.py network.json", file=sys.stderr)
        sys.exit(2)
    with open(sys.argv[1], "r", encoding="utf-8") as fh:
        _print_table(solve(json.load(fh)))