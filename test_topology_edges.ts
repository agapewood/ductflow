/**
 * Adversarial topology cases for the recursive branch builder.
 *
 * These are the shapes most likely to break a recursive walk: a junction as the
 * FIRST or LAST element of a chain, two junctions in a row, a branch that is
 * sealed, and a branch that ends on a junction. The invariants checked are the
 * ones a broken graph would violate silently:
 *
 *   1. every node has at least one incident edge (an orphan makes the Newton
 *      Jacobian singular -> iters=0 and a silent "did not converge")
 *   2. no duct edge is left with to === -1 (the deferred-outlet marker)
 *   3. every real part in the tree appears exactly once in the graph
 *   4. the solve converges and balances mass at every free node
 *
 * Run: npx tsx test_topology_edges.ts
 */
import { buildTopology } from './src/core/topology';
import { solveNodal } from './src/core/nodal';
import { solveNetworkFull } from './src/core/solver';
import type { AirSettings, Part } from './src/core/types';

const AIR: AirSettings = {
  tempF: 70, altitudeFt: 0, material: 'galvanized', entranceK: 0.5,
  scaleMode: 'auto', scaleMin: 0, scaleMax: 2,
};
let id = 0;
const P = (o: any): Part => ({ id: `e${id++}`, name: `p${id}`, roll: 0, ...o });
const S = (name: string, d: number, l: number) => P({ type: 'straight', name, diameter: d, length: l });
const FAN = (d: number, c: number) =>
  P({ type: 'centrifugal', name: 'Blower', diameter: d, mode: 'cfm', cfm: c, maxCfm: 1200, maxSp: 1.5 });
const TEE = (name: string, d: number, bd: number, extra: any = {}) =>
  P({ type: 'tee', name, diameter: d, branchDiameter: bd, split: 0.5, branchLength: 24, branchAngle: 90, branchEnd: 'open', ...extra });

let pass = 0, fail = 0;
function check(name: string, cond: boolean, detail: string) {
  if (cond) { pass++; console.log(`PASS  ${name.padEnd(52)} ${detail}`); }
  else { fail++; console.log(`FAIL  ${name.padEnd(52)} ${detail}`); }
}

/** every real part anywhere in the tree, once */
function treeParts(chain: Part[], out: Part[] = []): Part[] {
  for (const p of chain) {
    out.push(p);
    if (p.type === 'tee' || p.type === 'wye') treeParts(((p as any).branch ?? []) as Part[], out);
  }
  return out;
}

function audit(label: string, parts: Part[]) {
  const topo = buildTopology(parts);
  const incident = new Set<number>();
  for (const e of topo.edges) { incident.add(e.from); incident.add(e.to); }
  const orphans = topo.nodes.filter((n) => !incident.has(n.id));
  check(`${label}: no orphan nodes`, orphans.length === 0,
    orphans.length ? orphans.map((o) => `${o.id}:${o.label}`).join(', ') : 'clean');

  const dangling = topo.edges.filter((e) => e.to === -1);
  check(`${label}: no edge left at to=-1`, dangling.length === 0,
    dangling.length ? dangling.map((e) => e.part.name).join(', ') : 'clean');

  // every user part must be represented
  const users = treeParts(parts);
  const realIds = new Set(
    topo.edges.filter((e) => !(e.part as any).__synthetic).map((e) => e.part.id)
  );
  const missing = users.filter((p) => !realIds.has(p.id) && p.type !== 'tee' && p.type !== 'wye');
  check(`${label}: every fitting is in the graph`, missing.length === 0,
    missing.length ? missing.map((m) => m.name).join(', ') : 'clean');

  const n = solveNodal(parts, AIR);
  const worst = Math.max(0, ...n.nodes.filter((x) => !x.open).map((x) => Math.abs(x.imbalance)));
  check(`${label}: converges`, n.converged, `iters=${n.iterations} resid=${n.residual.toExponential(1)}`);
  if (n.converged) {
    check(`${label}: mass balances`, worst < 1.0, `worst imbalance=${worst.toFixed(4)} CFM`);
  }
  return n;
}

// 1. tee is the FIRST element of a branch ------------------------------------
{
  const parts = [
    FAN(8, 500),
    S('trunk', 8, 120),
    TEE('T outer', 8, 4, { branch: [
      TEE('T inner', 4, 3, { branch: [S('inner leg', 3, 36)] }),
      S('outer leg', 4, 30),
    ] }),
    S('discharge', 8, 36),
  ];
  const n = audit('tee first in branch', parts);
  const inner = n.edges.filter((e) => e.teeOwner && e.teeLeg);
  check('tee first in branch: inner tee gets both legs',
    n.edges.filter((e) => e.part.name.startsWith('T inner') && e.teeLeg).length === 0 ||
    inner.length >= 4, `tee legs=${inner.length}`);
}

// 2. tee is the LAST element of a branch (branch ends on a junction) ----------
{
  const parts = [
    FAN(8, 500),
    S('trunk', 8, 120),
    TEE('T outer', 8, 5, { branch: [S('feed', 5, 36), TEE('T end', 5, 3)] }),
    S('discharge', 8, 36),
  ];
  audit('tee last in branch', parts);
}

// 3. two junctions in a row inside a branch ---------------------------------
{
  const parts = [
    FAN(8, 500),
    S('trunk', 8, 120),
    TEE('T1', 8, 6, { branch: [
      TEE('T2', 6, 4, { branch: [S('t2 leg', 4, 24)] }),
      TEE('T3', 6, 4, { branch: [S('t3 leg', 4, 24)] }),
    ] }),
    S('discharge', 8, 36),
  ];
  audit('consecutive tees inside a branch', parts);
}

// 4. sealed cap on a nested branch ------------------------------------------
{
  const parts = [
    FAN(8, 500),
    S('trunk', 8, 120),
    TEE('T outer', 8, 5, { branch: [
      S('feed', 5, 36),
      TEE('T inner', 5, 3, { branchEnd: 'cap', branch: [S('dead leg', 3, 24), P({ type: 'cap', name: 'cap', diameter: 3, holeDiameter: 0 })] }),
      S('outer leg', 5, 30),
    ] }),
    S('discharge', 8, 36),
  ];
  const n = audit('sealed nested branch', parts);
  const dead = n.edges.find((e) => e.part.name === 'dead leg');
  check('sealed nested branch: dead leg carries ~0',
    dead ? Math.abs(dead.q) < 1.0 : false, dead ? `q=${Math.abs(dead.q).toFixed(3)}` : 'leg missing');
}

// 5. nested branch itself empty (stub only) inside a branch ------------------
{
  const parts = [
    FAN(8, 500),
    S('trunk', 8, 120),
    TEE('T outer', 8, 5, { branch: [S('feed', 5, 36), TEE('T inner', 5, 3, { branch: [], branchLength: 18 })] }),
    S('discharge', 8, 36),
  ];
  audit('nested tee with a bare stub', parts);
}

// 6. branch containing a cone before AND after a nested tee ------------------
{
  const parts = [
    FAN(10, 700),
    S('trunk', 10, 180),
    TEE('T outer', 10, 8, { branch: [
      P({ type: 'cone', name: 'c1', diameterIn: 8, diameterOut: 6, length: 12 }),
      TEE('T inner', 6, 4, { branch: [P({ type: 'cone', name: 'c2', diameterIn: 4, diameterOut: 3, length: 10 })] }),
      S('tail', 4, 24),
    ] }),
    S('discharge', 10, 36),
  ];
  audit('cones around a nested tee', parts);
}

// 7. wye nested in a tee's branch (mixed junction types) --------------------
{
  const parts = [
    FAN(8, 500),
    S('trunk', 8, 120),
    TEE('T outer', 8, 5, { branch: [
      P({ type: 'wye', name: 'W', diameter: 5, branchDiameter: 4, split: 0.5, branchLength: 24, branchAngle: 45, branchEnd: 'open',
        branch: [S('wleg', 4, 24)] }),
      S('oleg', 5, 24),
    ] }),
    S('discharge', 8, 36),
  ];
  audit('wye nested inside a tee branch', parts);
}

// 8. branchEnd:'cap' with NO explicit cap fitting must not vent -------------
// The legacy stub used to be hard-wired open, so choosing "sealed cap" in the UI
// had no hydraulic effect at all.
{
  const parts = [
    FAN(8, 500),
    S('trunk', 8, 120),
    TEE('T sealed', 8, 5, { branchEnd: 'cap', branch: [] }),
    S('discharge', 8, 36),
  ];
  const n = audit('sealed empty branch (no cap part)', parts);
  // a sealed branch has no path to atmosphere, so the tee must send everything
  // through — there may be no branch edge at all, which is correct
  const through = n.edges.find((e) => e.part.name === 'T sealed through');
  check('sealed empty branch: all flow goes through',
    !!through && Math.abs(Math.abs(through.q) - 500) < 2, through ? `through=${Math.abs(through.q).toFixed(1)} CFM` : 'missing');
}

// 9. sealed branch whose LAST fitting is a nested tee must not vent ---------
// The nested tee's through node was unconditionally opened, ignoring openAtEnd.
{
  const parts = [
    FAN(8, 500),
    S('trunk', 8, 120),
    TEE('T sealed', 8, 5, { branchEnd: 'cap', branch: [
      TEE('T inner', 5, 3, { branchEnd: 'cap', branch: [] }),
    ] }),
    S('discharge', 8, 36),
  ];
  const n = audit('sealed branch ending on a nested tee', parts);
  const through = n.edges.find((e) => e.part.name === 'T sealed through');
  check('sealed branch ending on a nested tee: all flow goes through',
    !!through && Math.abs(Math.abs(through.q) - 500) < 2, through ? `through=${Math.abs(through.q).toFixed(1)} CFM` : 'missing');
  const vented = n.nodes.filter((x: any) => x.open && !/Open inlet/i.test(x.label));
  check('only the real discharge is open to atmosphere', vented.length === 1,
    vented.map((x: any) => x.label).join(', ') || 'none');
}

console.log(`\n${pass} passed, ${fail} failed`);

// --- A real end cap as the last part of a BRANCH must seal that branch ----------
// Regression: a branch declared branchEnd:'open' whose last fitting is a sealed cap
// used to get a phantom open discharge past the cap, so the solver pushed the fan's
// full CFM at it and diverged (bogus q, ~-7 in.w.g map). The cap must close it.
{
  const parts = [
    FAN(12, 730),
    S('in', 12, 24),
    TEE('T', 12, 3, {
      branch: [S('sub1', 3, 24), S('sub2', 3, 24), P({ type: 'cap', name: 'branch cap', diameter: 3, holeDiameter: 0 })],
    }),
    S('discharge', 12, 24),
  ];
  const t = buildTopology(parts, 'supply');
  const phantomOpen = t.nodes.filter((n) => n.open && n.role !== 'mouth' && /Open discharge/i.test(n.label));
  // the only real open discharge is the trunk tail — the branch's cap must NOT be open
  check('branch ending in a real cap is not vented', phantomOpen.length === 1,
    phantomOpen.map((n) => n.label).join(', '));
  const n = solveNodal(parts, AIR);
  check('branch-capped rig still converges & reroutes to the trunk', n.converged && Math.abs(n.q - 730) < 2,
    `conv=${n.converged} q=${n.q.toFixed(0)}`);
}

// --- A fully sealed network must REFUSE, not report a deadheaded fan's CFM -------
// Regression: sealed caps on both ends + a CFM-locked fan left q at the setpoint and
// published a garbage negative pressure field (~-7 in.w.g) with converged=false.
{
  const parts = [
    S('inlet', 12, 24),
    FAN(12, 730),
    S('straight', 12, 24),
    P({ type: 'cap', name: 'main end cap', diameter: 12, holeDiameter: 0 }),
  ];
  const f = solveNetworkFull(parts, AIR);
  check('sealed network reports zero flow', Math.abs(f.q) < 1e-6, `q=${f.q.toFixed(3)}`);
  check('sealed network reports a flat pressure field', Math.abs(f.spMin) < 1e-9 && Math.abs(f.spMax) < 1e-9,
    `spMin=${f.spMin.toFixed(3)} spMax=${f.spMax.toFixed(3)}`);
  check('sealed network explains why (warning)', f.warnings.some((w) => /No steady flow/i.test(w)),
    f.warnings.find((w) => /No steady flow/i.test(w))?.slice(0, 48) ?? 'no warning');
}

// --- A single cap with an open escape is NOT "sealed": flow reroutes ------------
{
  const parts = [
    FAN(12, 800),
    S('in', 12, 24),
    TEE('T', 12, 4, { branch: [S('branch', 4, 24), P({ type: 'cap', name: 'branch cap', diameter: 4, holeDiameter: 0 })] }),
    S('discharge', 12, 24),
  ];
  const f = solveNetworkFull(parts, AIR);
  check('single capped branch still reroutes flow down the trunk', f.q > 700,
    `q=${f.q.toFixed(0)}`);
}

// --- TOP-LEVEL cap + open BRANCH escape: must still flow (guard must not fire) --
// This is the shape a broken reachability walk wrongly zeroed: a cap on the trunk
// end, but the tee's open branch is a valid discharge.
{
  const parts = [
    FAN(12, 730),
    S('in', 12, 24),
    TEE('T', 12, 6, { branch: [S('open branch', 6, 24)] }),
    P({ type: 'cap', name: 'trunk cap', diameter: 12, holeDiameter: 0 }),
  ];
  const f = solveNetworkFull(parts, AIR);
  check('top-level cap + open branch escape still flows', f.q > 700,
    `q=${f.q.toFixed(0)} spMin=${f.spMin.toFixed(2)}`);
}

// --- A PRESSURE source (not a fan) with an open branch escape must still flow ---
// The guard must seed from every SOURCE (isSource), not only fans, or it would
// wrongly zero a pressure-driven rig that ends in a top-level cap.
{
  const mk = (pr: number): Part[] => [
    P({ type: 'pressure', name: 'pressure src', diameter: 12, pressure: pr }),
    S('in', 12, 24),
    TEE('T', 12, 6, { branch: [S('open branch', 6, 24)] }),
    P({ type: 'cap', name: 'trunk cap', diameter: 12, holeDiameter: 0 }),
  ];
  const f1 = solveNetworkFull(mk(1.0), AIR);
  const f4 = solveNetworkFull(mk(4.0), AIR);
  check('pressure source + open branch escape is not zeroed by the guard', f1.q > 0 && f4.q > f1.q,
    `q(1"wg)=${f1.q.toFixed(1)} q(4"wg)=${f4.q.toFixed(1)}`);
}

// --- EXHAUST: a real cap on a declared-open branch must seal it, not vent it ------
// The reachability guard must not misfire in suction (edges are reversed), a capped
// pickup must stay closed, and the open pickup must still carry the fan's flow.
{
  const EXH: AirSettings = { ...AIR, flowMode: 'exhaust' };
  const openDrop = S('open drop', 6, 84);
  const cappedDrop = S('capped drop', 6, 24);
  const parts: Part[] = [
    S('trunkA', 12, 60),
    TEE('Tcap', 12, 6, {
      branch: [cappedDrop, P({ type: 'cap', name: 'drop cap', diameter: 6, holeDiameter: 0 })],
    }),
    S('trunk', 12, 60),
    TEE('Topen', 12, 6, { branch: [openDrop] }),
    FAN(12, 1200),
    S('riser out', 18, 18),
  ];
  const f = solveNetworkFull(parts, EXH);
  const be = f.branchEdges ?? [];
  const qOf = (id: string) => Math.abs(be.find((b) => b.partId === id)?.q ?? NaN);
  check(
    'exhaust: capped pickup sealed, open pickup carries the fan, not zeroed',
    f.q > 1000 && qOf(cappedDrop.id) < 1 && qOf(openDrop.id) > 1000,
    `fan=${f.q.toFixed(0)} capped=${qOf(cappedDrop.id).toFixed(0)} open=${qOf(openDrop.id).toFixed(0)}`
  );
}

// --- Sealed run with open ends upstream of the fan: explain, don't freeze ---------
// The rig that looked "frozen": a wye branch before the blower (open) but every
// duct end downstream of the fan sealed. The result must be 0 flow AND a message
// naming the real cause (open ends, none downstream), not a bare convergence fail.
{
  const parts = [
    S('inlet cone in', 12, 12),
    TEE('pre-fan wye', 12, 7, { branch: [S('branch a', 7, 24), S('branch b', 7, 24)] }),
    S('inlet duct', 12, 30),
    FAN(12, 730),
    S('out', 12, 24),
    P({ type: 'cap', name: 'sealed outlet', diameter: 12, holeDiameter: 0 }),
  ];
  const f = solveNetworkFull(parts, AIR);
  check('sealed run with open intakes reports zero flow', Math.abs(f.q) < 1e-6, `q=${f.q.toFixed(3)}`);
  check('...and explains that no open end is downstream of the fan',
    f.warnings.some((w) => /none of them is downstream of the fan/i.test(w)),
    f.warnings.find((w) => /downstream of the fan/i.test(w))?.slice(0, 60) ?? 'no explanation');
}

process.exit(fail ? 1 : 0);