# DuctFlow

A 3D duct-network editor and airflow/pressure simulator that runs entirely in the
browser. It solves a duct network **nodally** — one trunk with tee/wye branches, at
any nesting depth — in either **supply** (a fan pushes, ends discharge) or
**exhaust** (an extractor pulls, drops/hoods are pickups).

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

> **On Windows and not a developer?** Open **[`WINDOWS-README.txt`](WINDOWS-README.txt)**
> and follow it — it walks you through it with double-clicks only (run
> `DuctFlow - Setup.bat` once, then `DuctFlow - Start.bat` to open it).

**Requirements:** [Node.js](https://nodejs.org) **20.6 or newer** (LTS 20/22 are fine) and
npm, which ships with Node. No Python, no database, no backend — the solver runs in the
browser.

### Windows (PowerShell or Command Prompt)

```powershell
node --version          # must be v20.6+ ; if not, install Node LTS from nodejs.org
git clone <repo-url>
cd ductflow
npm install
npm run dev
```

Then open <http://localhost:5173> in a browser. If PowerShell blocks `npm.ps1`, use
`npm.cmd install` / `npm.cmd run dev`, or run
`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once.

### Linux (and macOS)

```bash
node --version          # must be v20.6+
git clone <repo-url>
cd ductflow
npm install
npm run dev             # http://localhost:5173
```

### Same commands on both

`npm install`, `npm run dev`, `npm test`, `npm run build` are identical across Windows,
Linux and macOS — there are no shell scripts or OS-specific steps.

```bash
npm run dev        # live dev server  -> http://localhost:5173
npm run build      # typecheck + production build into dist/
npm run preview    # serve the built dist/ (http://localhost:4173)
npm test           # run every test_*.ts suite
npm run typecheck  # types only
```

`npm run preview` is the simplest way to see the production build; `dist/` uses
relative asset paths so it also works when hosted under a subpath (e.g. GitHub Pages
`/repo/`). Opening `dist/index.html` by double-click will **not** work — browsers block
ES modules over `file://` — use `npm run preview` or any static server.

There is **no backend**. The solver is TypeScript in `src/core/` and runs in the
browser; the tests and the scripts in `examples/` run it under Node via `tsx`.

Try the woodshop-extractor example (a 12" trunk, three 6" drops, a fan and an 18"
riser, solved in both directions):

```bash
npx tsx examples/probe_woodshop.ts
npx tsx examples/probe_suction.ts
```

## Supply vs exhaust

The **Flow direction** control (Air & duct panel) decides which way the run moves
air. Every edge is solved as `q = (p_from − p_to + rise)/R`, so the flow direction
*is* the graph orientation:

* **Supply** — the trunk start is the open intake (a **mouth**); branches and the
  far end are **discharges** that lose their exit velocity pressure.
* **Exhaust** (a shop extractor) — every drop/hood is a **mouth** bringing room air
  in; the duct **upstream of the fan** is reversed to carry air toward the fan, and
  the section **downstream of the fan** discharges to a single **outlet**. Each
  pickup pays its own entrance loss of `K·VP`, so a restrictive hood starves its own
  pickup.

In **both** modes the role of an open end is decided by **which side of the fan it
is on**, not by its position in the part list: everything upstream of the blower is
an **intake**, everything downstream a **discharge**. Capping one end therefore
diverts its share to the other open ends on the *same* side and leaves the other
side alone. The pressure field shows this directly — static is **negative** on the
intake side and **positive** on the discharge side, flipping sign across the blower.

### Placing fittings: add to intake or add to output

Every fitting is added to an explicit **side of the system**:

* **Add to intake** — the suction side, upstream of the blower (the fitting joins the
  end of the suction run nearest the fan).
* **Add to output** — the discharge side, downstream of the blower.

This applies to every part, junctions included, so a tee/wye always lands on the
side you named — there is no "add it at the end and drag it up the tree" step. A
secondary **insert after selected** action is available for mid-run edits.
`test_side_placement.ts` pins it for every fitting type (32 checks).

### Two-sided diversion trial

`test_two_sided.ts` proves it: a blower in the middle with two intake branches
upstream and two discharge branches downstream. Capping **Intake A** moves its flow
to **Intake B** (86 → 118 CFM) and does not touch the discharges; capping
**Discharge A** moves its flow to **Discharge B** (164 → 208 CFM) and does not touch
the intakes. See `docs/two-sided-proof.html` (rendered in `docs/two-sided-proof.png`).

> **Building parallel ports:** several straights stacked in **one** branch chain are
> a **single series run with one open end** — capping it kills the whole leg. To get
> independent parallel ports, put a **tee/wye inside the branch** for each extra
> port. The solver warns when it sees stacked straights in a branch.

A suction tee is a **merge**, not a split, so it uses a converging loss coefficient
(see *Physics limits*). The regression is `test_suction.ts`; `examples/probe_suction.ts`
prints the same rig solved both ways.

## What is modelled

| Effect | Model |
| --- | --- |
| Wall friction | Darcy–Weisbach, `f` from Colebrook–White (iterated, Swamee–Jain start) |
| Fittings | `Δp = K · VP`, K from ASHRAE-style fits in `src/core/fittings.ts` |
| Splits/merges | nodal solve — junction continuity + equal pressure at each open end |
| Area change | velocity-pressure conversion (Bernoulli) carried through each edge |
| Terminals | entrance `K·VP` at mouths, exit velocity pressure at discharges — in the solved field |
| Fan | static-pressure curve `SP(Q)`, or a CFM setpoint; rise from the pressure gap |
| Air | density from ideal gas at temp/altitude, viscosity from Sutherland's law |

Total pressure falls through every passive part and jumps by the device's rise.
`Required static` is the worst-path total static rise the devices must add:
intake loss + duct/fitting losses + discharge velocity pressure. On a branchless
run this reproduces the series solver exactly (`test_nodal.ts`, `dSP = 0.000%`).

### Elbows

* **Sharp (miter)** — `K = 1.3` at 90°, the worst case.
* **Sweep** — constant-radius bend, defined by **inside radius** or **overall
  height**. `R_center = r_inside + D/2`, `H = r_inside + D`. A 12″ long-radius
  elbow (R/D = 1.5) has r_inside = 12″, R = 18″, H = 24″.
* Any bend angle 1–180°: `K(θ) = K90 · (θ/90)^p` (p = 0.9 mitered, 0.6 sweep).
* **Bend direction is a world axis** (+X/−X/+Y/−Y/+Z/−Z); the roll is re-solved from
  the incoming frame on every change. *Free* sets rotation about the flow axis.
* *Inlet faces* orients the whole run; the axis gizmo in the viewport shows X/Y/Z (Y up).

### Cones

Inlet Ø, outlet Ø, length → included angle `θ = 2·atan(|D₂−D₁| / 2L)` and K:

* contraction `K = (1 − A₂/A₁)(0.1 + 0.4 sin²(θ/2))`
* expansion `K = (1 − A₁/A₂)² (1 − e^(−θ/50))`

Both reduce to the sudden-change values at θ = 180°. In a suction run a cone is
evaluated from its real flow direction (a reversed 6→12 expansion is a contraction).
The inspector warns above 45° included angle, where diffusers separate and the fit
is optimistic.

### Sources

* **Axial fan** — ducted, inline. Hold a CFM setpoint (pressure is whatever the run
  needs) or give a fan curve (free-delivery CFM + shutoff static) and solve the point.
* **Centrifugal blower** — same, flatter curve.
* **Air source** — fixed supply static pressure; flow falls out of the resistance.

The intake loss (sharp 0.5 / rounded 0.2 / bellmouth 0.05) is applied at the open
inlet. The results panel reports each device's suction/discharge static and warns
above 2.5 in. w.g. of suction (duct collapse).

### Reordering and saving

* Drag any row in the Run list to move it; the row highlights and a blue line shows
  where it lands. ↑/↓ buttons also work; a fitting can be dropped onto a `↳ branch`
  block to move it into that branch.
* **Save** downloads the run as JSON, **Open** loads it back. localStorage keeps the
  last layout automatically; the file is the durable copy.

## Layout

```
src/core/units.ts      unit conversions, air properties
src/core/types.ts      part model (straight | elbow | cone | tee | wye | damper | cap | fan | source)
src/core/fittings.ts   K-factor fits (friction, elbow, cone, tee/wye, converging tee), Colebrook
src/core/topology.ts   parts -> graph (recursive branches, supply/exhaust orientation, roles)
src/core/nodal.ts      nodal solver (node pressures, junction continuity, split)
src/core/solver.ts     public entry: series solver for plain runs, nodal for graphs/suction
src/core/network.ts    chain placement (frames, miter vs sweep geometry), defaults
src/core/store.ts      zustand app state
src/viewer/sweep.ts    swept-tube geometry with baked pressure colours
src/viewer/Viewport.tsx three.js scene, particles, picking
src/ui/*               palette, inspector, results, chart
test_*.ts              regression suites (run with `npm test`)
examples/*.ts          runnable example rigs
```

## Model & scope

DuctFlow is a **diagnostic** model — it shows roughly how much static a layout needs,
where flow goes, and whether the fan is in the right ballpark. It is **not** a
stamped/submittal-grade calculation; real systems deviate 10%+ from any ideal model
(leakage, installation, system effect).

**Supported shape — one trunk with side branches:**

* One **trunk** (the ordered run list); tees/wyes add **branches** that may be real
  chains (straights, elbows, cones, dampers, further tees) ending open or sealed.
* Splits are **natural** (each leg flows what its resistance earns). A user-placed
  damper shifts the split; there is no "force this %" dial.
* One **source.** Supply splits at takeoffs; exhaust merges — same tree, opposite flow.

**Refused / blocked in the UI:** a second source; a tee/wye as the very first part;
loops/rejoins/ring mains; a branched operating point from a two-parameter curve fan.

**Physics limits / known gaps (v1):**

* Incompressible; fine to ~12,000 fpm and ~15 in.w.g.
* Round duct only.
* Fitting K are published-table fits (±15–20%).
* **Converging (suction) tee:** uses a momentum straight-leg model and a **flat
  branch C = 1.0** (flagged) on the downstream basis; converging **wyes are treated
  as 90° tees** and warn. The demand/supply split is directionally right; the exact
  drop split is provisional until real converging tables are transcribed.
* No acoustic/thermal/leakage/system-effect modelling; 1D along each leg.
* Stall margin is a **static** check vs the fan's peak-pressure flow; "unknown"
  (never a guessed "stable") when no peak is supplied.
* A **curve fan as the only source on a branched run** is a series-equivalent
  approximation (warned).

Nested branches are supported: a tee/wye may sit inside a branch to any depth
(`test_nested.ts`). The natural next step is a loop solver for rejoins.

### ⚠ Known issue: intake-manifold tees and wyes

> **Severe, known, unfixed.** A **tee** or **wye** used as an **intake manifold**
> junction — a junction on the *suction* side splitting one intake into several
> parallel pickup legs — is **not reliable yet**. Flow diversion when one leg is
> capped can be wrong or stall (zero flow), even though the same junction behaves
> correctly on the discharge side and as a plain split.
>
> What works today: side placement (`Add to intake` / `Add to output`), role
> classification by fan side, and **discharge-side** junctions and diversion
> (`test_two_sided.ts` verifies both). What does *not*: a suction-side **manifold**
> formed by nesting intake tees to make 3+ parallel pickups off one blower. The
> suction tee loss model is still the flagged converging approximation (see above),
> and the intake-manifold nesting path has not been validated end to end.
>
> **Workaround:** build intake pickups as **separate branches off the discharge-side
> pattern that you then move**, or model the suction side as **one leg** and set each
> pickup's diameter. Treat any intake-manifold split as an estimate, not a result.
>
> Tracked as the open item; do not rely on intake-manifold splits for design.

## License

MIT — see `LICENSE`.
