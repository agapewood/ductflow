"""
Sanity tests for the Python reference solver. No pytest needed:

    python test_solver.py
"""

from __future__ import annotations

import math

import solver

AIR = {"tempF": 70, "altitudeFt": 0, "material": "galvanized", "entranceK": 0.5}


def approx(a: float, b: float, tol: float = 1e-6) -> bool:
    return abs(a - b) <= tol * max(1.0, abs(a), abs(b))


def colebrook_bisect(re: float, rel: float) -> float:
    """Independent implicit solve of Colebrook-White, used to check the
    fixed-point implementation."""
    def g(f: float) -> float:
        return 1.0 / math.sqrt(f) + 2.0 * math.log10(rel / 3.7 + 2.51 / (re * math.sqrt(f)))

    lo, hi = 0.001, 0.2
    for _ in range(200):
        mid = (lo + hi) / 2.0
        if g(mid) > 0:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2.0


def straight_chain(diameter=12.0, length=120.0, cfm=800.0):
    return {
        "parts": [
            {"id": "f", "type": "axial", "name": "fan", "diameter": diameter,
             "mode": "cfm", "cfm": cfm, "maxCfm": 1200, "maxSp": 2.0},
            {"id": "s", "type": "straight", "name": "straight", "diameter": diameter, "length": length},
        ],
        "air": dict(AIR),
    }


def expected_straight(cfm: float, diameter: float = 12.0, length: float = 120.0) -> float:
    """Hand calculation: intake loss + friction + discharge velocity head."""
    rho = solver.air_density(70.0, 0.0)
    mu = solver.air_viscosity(70.0)
    v = solver.velocity_fpm(cfm, diameter)
    re = rho * (v / 60.0) * (diameter / 12.0) / mu
    f = colebrook_bisect(re, 0.0005 / (diameter / 12.0))
    vp = solver.vp_inwg(v, rho)
    friction = f * (length / 12.0) / (diameter / 12.0) * vp
    return 0.5 * vp + friction + vp


def test_density():
    rho = solver.air_density(70.0, 0.0)
    assert approx(rho, 0.0749, 1e-3), rho
    assert solver.air_density(70.0, 5000.0) < rho
    print(f"  air density 70F/0ft = {rho:.4f} lbm/ft3")


def test_friction_factor():
    for re, rel in [(1e4, 0.0005), (1e5, 0.0005), (1e6, 0.00016), (3e3, 0.003)]:
        a = solver.friction_factor(re, rel)
        b = colebrook_bisect(re, rel)
        assert abs(a - b) < 2e-5, (re, rel, a, b)
    print("  colebrook matches independent bisection")


def test_straight_duct():
    res = solver.solve(straight_chain())
    expected = expected_straight(800.0)
    assert approx(res["requiredSp"], expected, 1e-5), (res["requiredSp"], expected)
    assert approx(res["q"], 800.0)
    # inlet is below atmosphere because of the intake loss
    assert res["nodes"][0]["sp"] < 0
    # discharge is exactly at atmosphere
    assert abs(res["nodes"][-1]["sp"]) < 1e-12
    print(f"  120in of 12in duct @800CFM -> {res['requiredSp']:.4f} in. w.g. "
          f"(friction {res['parts'][1]['loss']:.4f} + intake/exit {expected - res['parts'][1]['loss']:.4f})")


def test_quadratic_scaling():
    a = solver.solve(straight_chain(cfm=500.0))["requiredSp"]
    b = solver.solve(straight_chain(cfm=1000.0))["requiredSp"]
    ratio = b / a
    expected = expected_straight(1000.0) / expected_straight(500.0)
    assert abs(ratio - expected) < 1e-3 * expected, (ratio, expected)
    assert 3.4 < ratio < 4.2, ratio
    print(f"  doubling flow multiplies pressure by {ratio:.3f} (Q^2 expects 4.000)")


def test_energy_conservation():
    net = {
        "parts": [
            {"id": "f", "type": "axial", "name": "fan", "diameter": 12, "mode": "cfm",
             "cfm": 900, "maxCfm": 1200, "maxSp": 3},
            {"id": "s1", "type": "straight", "name": "s1", "diameter": 12, "length": 24},
            {"id": "e1", "type": "elbow", "name": "e1", "diameter": 12, "angle": 90,
             "kind": "sweep", "insideRadius": 12},
            {"id": "c1", "type": "cone", "name": "c1", "diameterIn": 12, "diameterOut": 8, "length": 12},
            {"id": "s2", "type": "straight", "name": "s2", "diameter": 8, "length": 18},
        ],
        "air": dict(AIR),
    }
    res = solver.solve(net)
    parts = res["parts"]
    # the run ends at atmosphere with its velocity head still in the stream
    assert abs(parts[-1]["tpOut"] - parts[-1]["vpOut"]) < 1e-12
    # the fan supplies exactly the total pressure the run needs
    assert approx(parts[0]["rise"], res["requiredSp"], 1e-6)
    # total pressure never rises except across the fan
    for a, b in zip(parts, parts[1:]):
        assert b["tpOut"] <= a["tpOut"] + 1e-9, (a["tpOut"], b["tpOut"])
    # static pressure drops through a contraction (velocity head increases)
    cone = parts[3]
    assert cone["spOut"] < cone["spIn"], (cone["spIn"], cone["spOut"])
    print(f"  fan rise {parts[0]['rise']:.4f} in. w.g. = required, TP out {parts[-1]['tpOut']:.4f}")


def test_fan_operating_point():
    net = straight_chain()
    net["parts"][0].update({"mode": "curve", "maxCfm": 1200, "maxSp": 1.5})
    res = solver.solve(net)
    q = res["q"]
    assert 0 < q < 1200
    assert abs(res["availableSp"] - res["requiredSp"]) < 1e-3, (res["availableSp"], res["requiredSp"])
    print(f"  fan curve operating point {q:.1f} CFM at {res['requiredSp']:.4f} in. w.g.")


def test_fittings():
    k_long, _ = solver.elbow_k(12, 90, "sweep", 12)
    k_short, _ = solver.elbow_k(12, 90, "sweep", 6)
    k_sharp, _ = solver.elbow_k(12, 90, "sharp", 12)
    assert k_long < k_short < k_sharp
    k45, _ = solver.elbow_k(12, 45, "sweep", 12)
    assert k45 < k_long
    print(f"  elbow K: long {k_long:.3f} < short {k_short:.3f} < miter {k_sharp:.3f}")

    kc, theta_c, ratio_c, dir_c = solver.cone_k(12, 8, 12)
    ke, theta_e, ratio_e, dir_e = solver.cone_k(8, 12, 12)
    assert dir_c == "contraction" and dir_e == "expansion"
    assert kc < ke
    assert 15 < theta_c < 25, theta_c
    print(f"  cone 12->8 over 12in: {theta_c:.1f} deg, K {kc:.4f} (expansion K {ke:.4f})")

    sudden_c = solver.cone_k(12, 8, 0.0001)[0]
    assert sudden_c > kc
    print(f"  sudden contraction K {sudden_c:.3f} > gradual {kc:.3f}")


def test_mass_flow_constant():
    net = straight_chain()
    net["parts"].append({"id": "c", "type": "cone", "name": "c", "diameterIn": 12,
                         "diameterOut": 6, "length": 10})
    net["parts"].append({"id": "s2", "type": "straight", "name": "s2", "diameter": 6, "length": 12})
    res = solver.solve(net)
    v12 = res["parts"][1]["velocityFpm"]
    v6 = res["parts"][-1]["velocityFpm"]
    assert approx(v6 / v12, 4.0, 1e-9), (v12, v6)
    print(f"  continuity: {v12:.0f} fpm in 12in -> {v6:.0f} fpm in 6in")


def test_midrun_blower():
    """A blower in the middle must suck upstream and blow downstream, and must
    not change the flow versus the same blower at the inlet (series run)."""
    blower = {"id": "b", "type": "centrifugal", "name": "Blower", "diameter": 12,
              "mode": "curve", "maxCfm": 1600, "maxSp": 4.0}
    s_in = {"id": "s0", "type": "straight", "name": "Inlet duct", "diameter": 12, "length": 30}
    s_mid = {"id": "s1", "type": "straight", "name": "Discharge duct", "diameter": 12, "length": 24}
    cone = {"id": "c1", "type": "cone", "name": "Cone", "diameterIn": 12, "diameterOut": 8, "length": 12}
    s_out = {"id": "s2", "type": "straight", "name": "Tail", "diameter": 8, "length": 18}

    mid = solver.solve({"parts": [s_in, blower, s_mid, cone, s_out], "air": dict(AIR)})
    front = solver.solve({"parts": [blower, s_in, s_mid, cone, s_out], "air": dict(AIR)})

    # same series resistance -> same operating point
    assert approx(mid["q"], front["q"], 1e-9), (mid["q"], front["q"])
    assert approx(mid["requiredSp"], front["requiredSp"], 1e-9)

    fan = mid["parts"][1]
    assert fan["spIn"] < 0, fan["spIn"]
    assert fan["spOut"] > 0, fan["spOut"]
    assert fan["spOut"] > fan["spIn"]
    assert approx(fan["spOut"] - fan["spIn"], fan["rise"], 1e-6)

    # suction is deepest at the blower inlet, and the inlet duct is all negative
    assert mid["nodes"][0]["sp"] < 0
    assert min(nd["sp"] for nd in mid["nodes"]) == fan["spIn"]
    assert mid["parts"][0]["spOut"] <= 0.0 + 1e-9
    assert mid["parts"][1]["spIn"] <= 0.0 + 1e-9
    assert mid["parts"][2]["spOut"] > 0
    print(f"  mid-run blower: {mid['q']:.0f} CFM, suction {fan['spIn']:.3f} -> "
          f"discharge {fan['spOut']:.3f} in. w.g. (same Q as blower-first: {front['q']:.0f})")


def main():
    tests = [
        test_density,
        test_friction_factor,
        test_straight_duct,
        test_quadratic_scaling,
        test_energy_conservation,
        test_fan_operating_point,
        test_fittings,
        test_mass_flow_constant,
        test_midrun_blower,
    ]
    for t in tests:
        print(t.__name__)
        t()
    print(f"\n{len(tests)} tests passed")


if __name__ == "__main__":
    main()
