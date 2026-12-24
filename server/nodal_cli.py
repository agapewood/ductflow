"""
DuctFlow nodal network verification (JSON in, JSON out).

    server/.venv/bin/python server/nodal_cli.py network.json

Runs the Python nodal solver on a network file and prints the result as JSON.
Used by server/compare_solvers.py to diff Python against the TypeScript solver
(the same file is fed to `npx tsx`).
"""

from __future__ import annotations

import json
import sys

import nodal_solver


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: python nodal_cli.py network.json", file=sys.stderr)
        return 2
    with open(sys.argv[1], "r", encoding="utf-8") as fh:
        net = json.load(fh)
    res = nodal_solver.solve_nodal(net)
    print(json.dumps(res))
    return 0


if __name__ == "__main__":
    sys.exit(main())
