# DuctFlow

A 3D duct-network editor and airflow/pressure simulator that runs in the browser,
with an independent Python solver used to cross-check the physics.

You build a run Tetris-style: drop a fan / blower / air source, then keep adding
straights, elbows and cones. Everything is centerline-dimensioned in inches. The
duct surface is coloured by local static pressure, particles show flow direction
and speed, and the right-hand panel reports the required static pressure, peak
velocity and the fan operating point.

```
        ┌──────────────┐   source → fittings → open discharge
  fan → │ straight     │
        └──────┬───────┘
               │ 90° sweep elbow (R = inside radius + D/2)
               ▼
          cone 12→8  →  straight 8
```

## Run it

```powershell
# frontend (Vite + React + three.js)
cd C:\Users\KarlHoffman\ductflow
npm.cmd install
npm.cmd run dev            # http://localhost:5173

# optional: Python verifier (FastAPI on :8000)
cd server
.\run_server.ps1
# if PowerShell blocks the script:
#   powershell -ExecutionPolicy Bypass -File .\run_server.ps1
```

The "Verify with Python" button posts the current network to `/api/verify`; Vite
proxies `/api` to `127.0.0.1:8000`. The badge clears itself whenever the network
changes, so a green result always describes what is on screen.

Standalone checks:

```powershell
cd server
python test_solver.py                 # 9 physics sanity tests, stdlib only
python solver.py sample_network.json  # CLI table for a saved run
```

## What is modelled

Steady, incompressible 1D flow in series (CFM is identical at every station):

| Effect | Model |
| --- | --- |
| Wall friction | Darcy–Weisbach, `f` from Colebrook–White (iterated, Swamee–Jain start) |
| Fittings | `Δp = K · VP`, K from ASHRAE-style fits in `src/core/fittings.ts` |
| Area change | velocity-pressure conversion is handled by marching total pressure |
| Discharge | open to atmosphere, so exit velocity pressure is lost |
| Device position | a fan / blower / air source can sit **anywhere** in the run |
| Fan | static-pressure curve `SP(Q)`, intersection with the system curve |
| Air | density from ideal gas at temp/altitude, viscosity from Sutherland's law |

The run is marched **forward from the open inlet** with still air outside
(total pressure = 0). That is what makes a mid-run blower behave correctly:

```
   inlet duct            blower            discharge duct
  ──●──────●──────────────[==]──────────────●──────────●──▶
   -0.10   -0.10          suction          +0.32      0.00   in. w.g.
                          (negative)        (positive)
```

Total pressure falls through every passive part and jumps by the device's rise.
`Required static` is the total static rise the devices must add: intake loss +
all duct/fitting losses + discharge velocity pressure. Because the ends are open
to still air, the profile is pinned at 0 gauge at the discharge and slightly
below atmosphere at the inlet.

### Elbows

* **Sharp (miter)** — a true mitered corner, `K = 1.3` at 90°, the worst case.
* **Sweep** — constant-radius bend. You define it by the **inside radius** or by
  the **overall height** (face of one leg to the centreline of the other), with
  `R_center = r_inside + D/2` and `H = r_inside + D`. So a 12″ long-radius elbow
  (R/D = 1.5) has r_inside = 12″, R = 18″, H = 24″ — the catalogue numbers.
* Any bend angle 1–180°; `K(θ) = K90 · (θ/90)^p` (p = 0.9 mitered, 0.6 sweep).
* **Bend direction is a world axis.** Pick +X / −X / +Y / −Y / +Z / −Z and the
  elbow turns toward that axis no matter how the upstream run is oriented (the
  roll is re-solved from the incoming frame each time the run changes). Free
  sets the rotation about the flow axis directly with the slider — 0–360°.
* **Inlet faces** (left panel) orients the whole run: the open inlet flange
  points along the chosen world axis. Combined with a world bend on the first
  elbow this lets you bring the duct in from any direction while the fan and
  blower stay lined up on X:

  ```
  inlet −Z ──▶ [elbow, bend +X] ──▶ blower ──▶ straight ──▶ …   (all on X)
  ```

  Example: drag the elbow to the top of the run list, set *Inlet faces* = −Z,
  select the elbow and set *Bend toward* = +X. The inspector shows the solved
  roll (90° in that case).
* The axis gizmo in the corner of the viewport shows world X/Y/Z; Y is up.

### Reordering and saving

* Drag any row in the Run list to move it — the row highlights and a blue line
  shows where it will land. The ↑/↓ buttons still work.
* **Save** downloads the run as JSON, **Open** loads it back. Browser storage
  (localStorage) keeps the last layout automatically, but the file is the
  durable copy.

### Cones

Inlet Ø, outlet Ø, centerline length → included angle
`θ = 2·atan(|D₂−D₁| / 2L)`, area ratio, and K:

* contraction `K = (1 − A₂/A₁)(0.1 + 0.4 sin²(θ/2))`
* expansion `K = (1 − A₁/A₂)² (1 − e^(−θ/50))`

Both reduce to the classical sudden-change values at θ = 180°. The inspector
warns above 45° included angle, where real diffusers separate and the fit is
optimistic.

### Sources

Any of these can be placed **anywhere** in the run — at the inlet, mid-run, or at
the discharge. A mid-run blower sucks on everything upstream and pressurises
everything downstream; the flow rate is unchanged by moving it, because the run
is in series and the total resistance is the same. The solver checks this in
`test_midrun_blower`.

* **Axial fan** — ducted, inline. Either hold a CFM setpoint (pressure is
  whatever the run needs) or give a fan curve (free-delivery CFM + shutoff
  static), and the operating point is solved.
* **Centrifugal blower** — same, with a flatter curve shape.
* **Air source** — fixed supply static pressure; flow falls out of the
  resistance.

Several devices in series add their rises. The intake loss (sharp 0.5 / rounded
0.2 / bellmouth 0.05) is applied at the open inlet of the run. The inspector and
the results panel report each fan's suction-side and discharge-side static
pressure, and warn above 2.5 in. w.g. of suction (duct collapse).

## Layout

```
src/core/units.ts      unit conversions, air properties
src/core/types.ts      part model (straight | elbow | cone | axial | centrifugal | pressure)
src/core/fittings.ts   K-factor fits, Colebrook
src/core/solver.ts     the 1D network solver
src/core/network.ts    chain placement (frames, miter vs sweep geometry), defaults
src/core/store.ts      zustand app state
src/viewer/sweep.ts    swept-tube geometry with baked pressure colours
src/viewer/Viewport.tsx three.js scene, particles, picking
src/ui/*               palette, inspector, results, chart
server/solver.py       independent Python solver (no third-party deps)
server/verify.py       FastAPI /api/solve, /api/verify
server/test_solver.py  physics sanity tests
```

The Python solver shares no code with the TypeScript one on purpose. A formula
typo in either shows up as a non-zero deviation instead of being copied twice.

## Model & scope (what it does and does not do)

DuctFlow is a **diagnostic** model — it shows roughly how much static a layout
needs, where flow goes, and whether the fan is in the right ballpark. It is not a
stamped/submittal-grade calculation; real systems deviate 10%+ from any ideal
model (leakage, fitting installation, system effect).

**Supported shape — one trunk with side branches:**

* One **trunk** (the ordered run list): fan → duct → elbow → tee → duct …
* A **tee/wye** is a junction. The through leg continues down the trunk; the
  **branch** is an optional real chain of fittings (straights, elbows, cones,
  dampers) ending **open to room** or at a **sealed cap**. Build it from the tee's
  `↳ branch` row in the run list; the first branch fitting inherits the branch bore.
* Splits are the **natural** split the resistances produce (solved so both legs
  reach equal pressure at their ends, including exit velocity pressure). A
  user-placed Damper on a leg shifts the split — there is no "force this %" dial.
* One **source.** A fan/air source is on the trunk (supply splits at takeoffs;
  exhaust merges — same tree, fan on the other side).

**Refused (not guessable by this model), blocked in the UI:**

* A second fan / blower / air source.
* A tee/wye **inside** a branch (nested branches) — not yet implemented.
* A tee/wye as the very first part (no duct from the open inlet into it).
* Loops, rejoins, ring mains, crossovers — any branch tied back into the trunk.
* A branched operating point from a two-parameter curve fan (use CFM mode).

**Physics limits:**

* Incompressible; fine to ~12,000 fpm and ~15 in.w.g. Warns near the edge.
* Round duct only; rectangular/oval need equivalent-diameter tables.
* Fitting K are published-table fits (ASHRAE 5-22/5-23, CR9-4, Idelchik), ±15–20%
  — swap `fittings.ts` for measured data when you have it.
* No acoustic/thermal/leakage/system-effect modelling.
* Pressure is 1D along each leg's centerline (no in-bend recirculation).
* Stall margin is a **static** check vs the fan's peak-pressure flow (enter it from
  the fan's published curve); with no peak supplied it reports "unknown", never a
  guessed "stable".

The next natural fidelity steps are nested branches + a real branch-subgraph
solver, and a nodal (loop) solver for rejoins — but neither is needed for the
trunk-and-takeoffs layout this tool targets.

