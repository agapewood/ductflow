# DuctFlow — nested-branch audit (2026-12-24)

Working notes for the "can't add to branches / branch shows no flow" session.
Owner's rig is the test bench. Superseded by DUCTFLOW-NOTES.md when this lands.

## The four defects, with the exact line that causes each

### D1 — nested tee/wye silently solves as a plain straight (PHYSICS, silent)
`topology.ts:81-219` walks `parts[]` (the trunk) only. Branch parts are emitted as
plain edges in the loop at line ~175:

```
brParts.forEach((bp, bi) => { ... edges.push({ part: bp, from: bcur.id, to: bnext.id }) ... })
```

A `tee`/`wye` in `brParts` therefore becomes ONE edge. `nodal.ts:74-81 hydraulics()`
returns `kThrough` and `lengthIn = branchDiameter` for it — i.e. a straight with the
through-leg K. **Its own branch[] is never emitted, so it does not exist.**
`solveNodal` then reports `converged: true` and no warning. Verified:

- rig `TeeA(branch=[B8, Cone8->5, TeeB(branch=[S4]), T5])` gives 9 edges, no `S4`,
  no `TeeB through`/`TeeB branch` stubs, converged=true.
- flow out of Tee B is therefore 100% "through", which is physically wrong.

Fix: make topology recursive (`buildChain(parts, startNode)`), so every junction at
any depth emits its through stub, its tee-K branch stub, and recurses into branch[].

### D2 — branch chain is rendered at a constant colour (COSMETIC, misleading)
`Viewport.tsx:349` calls `sweepGeometry(..., () => pressureColor(norm(0.5)))`.
`norm(0.5)` is a constant → every branch fitting is painted the same mid-scale colour
regardless of its solved static pressure. Introduced by commit `d1ef011`.
Also `spCol` at line 316 reads `result.parts[pp.index]` = the TEE's result, not the
branch's. Fix: look the branch part up by id in the solved edges.

### D3 — flow particles only travel the trunk (COSMETIC, no physics)
`Viewport.tsx:540` builds one linear sample array from `placed.forEach` (trunk only).
Branch tubes are appended geometry at line 334 and never sampled, so
`total`/`cum` have no branch segment. Nothing can ever animate down a branch.
Fix: build a segment tree (trunk + each branch chain) and split the particle pool
by solved flow, so a 440 CFM branch carries visibly more dots than a 141 CFM one.

### D4 — a tee/wye cannot be placed inside a branch (UI, blocks the use case)
`store.ts:217` `addBranchPart` returns the tee unchanged for `tee`/`wye`.
`Palette.tsx:119` disables the button. `README.md:187` documents it as refused.
Fix: allow it, and let the editor address nested paths (`path: string[]` of ids)
instead of a single owning tee id.

### Not a bug (checked, leave alone)
`topology.ts:111` `branchBasis = (1/fBranch)² · (db/dc)⁴`. I suspected this
double-counted the split. It does not: the K tables were fitted on the common-leg
basis and the *split dependence is already inside* `teeK`/`wyeK` (grep
`if (x > 0.8)` in fittings.ts). The term only under-corrects (0.625× instead of
1.3× at split 0.4), it does not invert the physics. Do not "fix" it.

### Also worth knowing
- `Inspector.tsx:337` regex `/through .* branch/i` against a note that reads
  `incoming 800 CFM: through 620, branch 180` — the ` *` greedily spans `: ` so it
  happens to match, but it is fragile; match `/incoming .* through/` instead.
- Branch parts are not click-selectable in the run list, so their per-part results
  are unreachable in the UI even when solved.

## Owner's rig (saved 2026-12-24) — what it actually contains
7 parts: fan, 20ft 12", Tee(12/8, branch=[8ft 8"]), Cone 12->8, Tee2(8/5),
Cone 8->5.5, Straight 12".

Two things are not what they look like: **Cone 2 (8->5.5) is the trunk**, not a
second branch, and the **exit duct is 12" after an 8->5.5 cone**. The second tee is
on the trunk. Solved correctly as-is: 800 in -> 360/440 at Tee 1 -> 219/141 at Tee 2,
requiredSp 0.2196 in.w.g., converged.

The intended layout (TeeA on the trunk, TeeB inside TeeA's branch): 632 through /
168 branch, requiredSp 0.2907, and it is where the D1 bug shows up.
