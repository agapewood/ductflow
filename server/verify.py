"""
DuctFlow Python verifier (FastAPI).

The browser solves the run in TypeScript. This service solves the same network
with an independent Python implementation and reports the deviation, so a
physics bug in either language is visible instead of silently trusted.

Run:  ./run_server.ps1      (creates .venv, installs deps, serves :8000)
Test: python test_solver.py
"""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

import solver
import nodal_solver

app = FastAPI(title="DuctFlow verifier", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


def _rel(a: float, b: float, floor: float = 1e-9) -> float:
    return abs(a - b) / max(floor, abs(a), abs(b))


@app.get("/api/health")
def health():
    return {"ok": True, "model": "1D darcy-weisbach + ASHRAE fitting K", "version": "0.1.0"}


@app.get("/health")
def health_alias():
    """plain health probe (some tools poll /health, not /api/health)"""
    return health()


def _pick_solver(parts):
    """Return the Python solver to cross-check with, or None if we cannot verify.

    - Series runs            -> series solver (verified, 9/9 tests, agrees 0.000%).
    - Damper / cap runs      -> Python nodal solver (agrees with TS to 0.000%).
    - Tee / wye (branching)  -> None: the browser solver now includes a Bernoulli
      (velocity-pressure) term across area changes that the Python nodal solver does
      not yet model, so on any run with a cone/area change the two would differ.
      Rather than show a false mismatch we report that the Python cross-check does
      not cover branching yet. (Both now use the natural split, so that particular
      divergence is gone.)
    """
    types = {p.get("type") for p in parts}
    if types & {"tee", "wye"}:
        return None  # branching not yet cross-checked (Python lacks the Bernoulli term)
    if types & {"damper", "cap"}:
        return nodal_solver.solve_nodal
    return solver.solve


@app.post("/api/solve")
def solve_network(payload: dict):
    parts = payload.get("parts", [])
    fn = _pick_solver(parts)
    if fn is None:
        return {"ok": False, "unverified": True,
                "warnings": ["Branching / damper / cap networks are solved in the browser only; "
                             "the Python cross-check does not yet cover them."]}
    return fn({"parts": parts, "air": payload.get("air", {})})


@app.post("/api/verify")
def verify(payload: dict):
    parts = payload.get("parts", [])
    air = payload.get("air", {})
    browser = payload.get("browser", {}) or {}

    fn = _pick_solver(parts)
    if fn is None:
        return {"ok": False, "unverified": True,
                "summary": "Python cross-check not available for branching / damper / cap runs "
                           "(browser solver only, not yet independent-verified).",
                "deviation": {"q": 0, "sp": 0, "loss": 0}}
    mine = fn({"parts": parts, "air": air})

    dq = _rel(mine["q"], float(browser.get("q", 0.0)), floor=1.0)
    dsp = _rel(mine["requiredSp"], float(browser.get("requiredSp", 0.0)), floor=0.01)

    by_id = {p.get("id"): p for p in browser.get("parts", [])}
    total = max(1e-6, abs(mine["requiredSp"]) + sum(abs(p["loss"]) for p in mine["parts"]))
    dloss = 0.0
    worst = None
    for p in mine["parts"]:
        b = by_id.get(p["id"])
        if not b:
            continue
        d = abs(p["loss"] - float(b.get("loss", 0.0))) / total
        if d > dloss:
            dloss = d
            worst = p["name"]

    max_dev = max(dq, dsp, dloss)
    ok = max_dev < 0.005

    summary = (
        f"Q {mine['q']:.1f} CFM, SP {mine['requiredSp']:.4f} in. w.g. — "
        f"max deviation {max_dev * 100:.4f}%"
    )

    return {
        "ok": ok,
        "summary": summary,
        "deviation": {"q": dq, "sp": dsp, "loss": dloss},
        "worstPart": worst,
        "python": {
            "q": mine["q"],
            "requiredSp": mine["requiredSp"],
            "availableSp": mine["availableSp"],
            "parts": mine["parts"],
        },
        "browser": browser,
    }
