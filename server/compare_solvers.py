"""
Compare the TypeScript nodal solver with the independent Python nodal solver on
the same networks, so a physics fix in one language is visible in the other.

    server/.venv/bin/python server/compare_solvers.py            # run comparison
    server/.venv/bin/python server/compare_solvers.py --dump x.json  # same, keep nets

Each case is solved twice:
  * TS  : `npx tsx server/_ts_nodal_runner.ts <nets.json>`
  * py  : `server/.venv/bin/python server/nodal_cli.py <net.json>`

For every case it prints total flow, required static, the per-part losses and the
discharge/branch flows so the numbers can be compared side by side.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
PY = sys.executable
TS_RUNNER = os.path.join(HERE, "_ts_nodal_runner.ts")

AIR = {"tempF": 70, "altitudeFt": 0, "material": "galvanized", "entranceK": 0.5,
       "scaleMode": "auto", "scaleMin": 0, "scaleMax": 2}


def S(i, d, length, name=None):
    return {"id": i, "name": name or i, "roll": 0, "type": "straight", "diameter": d, "length": length}


def FAN(i="fan", d=12, cfm=800):
    return {"id": i, "name": i, "roll": 0, "type": "centrifugal", "diameter": d,
            "mode": "cfm", "cfm": cfm, "maxCfm": 1200, "maxSp": 1.5}


def TEE(i, d, bd, split, blen=18, angle=90, kind="tee"):
    return {"id": i, "name": i, "roll": 0, "type": kind, "diameter": d, "branchDiameter": bd,
            "split": split, "branchLength": blen, "branchAngle": angle}


def DAMPER(i, d, closed, dead=4):
    return {"id": i, "name": i, "roll": 0, "type": "damper", "diameter": d,
            "closed": closed, "deadSpace": dead}


def CAP(i, d, hole):
    return {"id": i, "name": i, "roll": 0, "type": "cap", "diameter": d, "holeDiameter": hole}


CASES = [
    {"name": "tee 40% (12x10, 800 CFM)",
     "parts": [S("s0", 12, 24), FAN(), S("s1", 12, 24),
               TEE("t", 12, 10, 0.4), S("s2", 12, 24)], "air": AIR},
    {"name": "wye 30% 40deg (12x10, 800 CFM)",
     "parts": [S("s0", 12, 24), FAN(), TEE("w", 12, 10, 0.3, angle=40, kind="wye"),
               S("s2", 12, 36)], "air": AIR},
    {"name": "damper 50% straight series",
     "parts": [S("s0", 12, 24), FAN(), DAMPER("d", 12, 0.5), S("s1", 12, 30)], "air": AIR},
    {"name": "holed cap 3in straight series",
     "parts": [S("s0", 12, 24), FAN(), CAP("c", 12, 3), S("s1", 12, 30)], "air": AIR},
    # extra guard: series run without tee/wye/damper/cap must equal the series solver
    {"name": "plain series (nodal vs series)",
     "parts": [S("s0", 12, 24), FAN(), S("s1", 8, 36)], "air": AIR},
]


def run_ts(nets, tmp):
    path = os.path.join(tmp, "nets.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(nets, fh)
    # run tsx from the project root so it resolves node_modules/tsx and the
    # tsconfig there; fall back to npx tsx if no local launcher is installed
    local = os.path.join(ROOT, "node_modules", ".bin", "tsx")
    cmd = ([local] if os.path.exists(local) else [shutil.which("npx") or "npx", "tsx"])
    out = subprocess.run([*cmd, TS_RUNNER, path], cwd=ROOT, capture_output=True,
                         text=True, timeout=600)
    if out.returncode != 0:
        raise SystemExit(f"tsx failed ({' '.join(cmd)}):\n{out.stdout}\n{out.stderr}")
    # one JSON line per network on stdout; anything else (warnings) is skipped
    res = {}
    for line in out.stdout.splitlines():
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            rec = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(rec, dict) and "name" in rec:
            res[rec["name"]] = rec
    if not res:
        raise SystemExit(f"tsx produced no JSON lines:\n{out.stdout}\n{out.stderr}")
    return res


def run_py(net, tmp):
    path = os.path.join(tmp, "net.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(net, fh)
    out = subprocess.run([PY, os.path.join(HERE, "nodal_cli.py"), path], cwd=HERE,
                         capture_output=True, text=True, timeout=300)
    if out.returncode != 0:
        raise SystemExit(f"python nodal failed:\n{out.stdout}\n{out.stderr}")
    return json.loads(out.stdout)


def run_series(net, tmp):
    """python series solver, for the plain-series guard case"""
    path = os.path.join(tmp, "series.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(net, fh)
    sys.path.insert(0, HERE)
    import solver  # noqa: E402  (server/solver.py — independent series implementation)
    with open(path, "r", encoding="utf-8") as fh:
        return solver.solve(json.load(fh))


def _fmt_parts(parts):
    return "  ".join(f"{p['id']}={p['loss']:.4f}" for p in parts)


def _ts_flows(res):
    """TS result -> {id: q} flow map, matching the Python solver's `flows` dict.

    The TS runner reports an `edges` array (each {id, leg, q, loss}), not a
    `flows` dict — hence the old `ts flows: None`. Real parts are keyed by their
    part id, and the synthetic tee/wye legs already come through as
    `<owner>-through` / `<owner>-branch`, which is exactly how nodal_solver.py
    keys them, so the two maps line up entry for entry.
    """
    flows = {}
    for e in res.get("edges") or []:
        eid = e.get("id") or (f"{e['owner']}-{e['leg']}" if e.get("leg") else None)
        if eid is not None:
            flows[eid] = e.get("q", 0.0)
    return flows


def main() -> int:
    keep = None
    if "--dump" in sys.argv:
        keep = sys.argv[sys.argv.index("--dump") + 1]

    tmp = keep or tempfile.mkdtemp(prefix="ductflow_cmp_")
    os.makedirs(tmp, exist_ok=True)
    ts = run_ts(CASES, tmp)

    worst_sp = 0.0
    worst_q = 0.0
    rows = []
    for case in CASES:
        name = case["name"]
        t = ts[name]
        t["flows"] = _ts_flows(t)  # runner reports `edges`, not a `flows` dict
        p = run_py({"parts": case["parts"], "air": case["air"]}, tmp)
        dq = abs(p["q"] - t["q"]) / max(1.0, abs(t["q"]))
        dsp = abs(p["requiredSp"] - t["requiredSp"]) / max(0.01, abs(t["requiredSp"]))
        worst_q = max(worst_q, dq)
        worst_sp = max(worst_sp, dsp)
        rows.append((name, t, p, dq, dsp))

    print(f"{'case':<38}{'Q ts':>9}{'Q py':>9}{'reqSp ts':>11}{'reqSp py':>11}{'dQ%':>8}{'dSp%':>8}")
    print("-" * 94)
    for name, t, p, dq, dsp in rows:
        print(f"{name:<38}{t['q']:>9.1f}{p['q']:>9.1f}{t['requiredSp']:>11.5f}"
              f"{p['requiredSp']:>11.5f}{dq * 100:>8.3f}{dsp * 100:>8.3f}")
    print()
    for name, t, p, dq, dsp in rows:
        print(name)
        print(f"  ts losses: {_fmt_parts(t['parts'])}")
        print(f"  py losses: {_fmt_parts(p['parts'])}")
        if t.get("flows") or p.get("flows"):
            print(f"  ts flows : {t.get('flows')}")
            print(f"  py flows : {p.get('flows')}")
        if p.get("warnings"):
            print(f"  py warn  : {p['warnings']}")
        print()

    # plain-series guard: nodal must reproduce the series solver
    plain = next(c for c in CASES if c["name"].startswith("plain"))
    s = run_series({"parts": plain["parts"], "air": plain["air"]}, tmp)
    t = ts[plain["name"]]
    p = next(r for r in rows if r[0] == plain["name"])
    print("plain series guard (no tee/wye/damper/cap)")
    print(f"  series py  q={s['q']:.2f} requiredSp={s['requiredSp']:.6f}")
    print(f"  nodal  py  q={p[2]['q']:.2f} requiredSp={p[2]['requiredSp']:.6f}")
    print(f"  nodal  ts  q={t['q']:.2f} requiredSp={t['requiredSp']:.6f}")
    print()

    tol = 0.02
    ok = worst_sp <= tol and worst_q <= tol
    print(f"worst deviation: Q {worst_q * 100:.3f}%  requiredSp {worst_sp * 100:.3f}%  "
          f"(tolerance {tol * 100:.0f}%) -> {'AGREE' if ok else 'DISAGREE'}")
    print(f"workdir: {tmp}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
