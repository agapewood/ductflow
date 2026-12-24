/**
 * Nested-branch regression (D1 in AUDIT-nested-branches.md).
 *
 * Before the recursive topology, a tee INSIDE a branch was emitted as one plain
 * edge with the through-leg K — its own branch[] was dropped entirely and the
 * solve still reported converged=true with no warning. These checks fail on the
 * old code and must keep passing.
 *
 * Run: npx tsx test_nested.ts
 */
import { solveNodal } from './src/core/nodal';
import type { AirSettings, Part } from './src/core/types';

const AIR: AirSettings = {
  tempF: 70, altitudeFt: 0, material: 'galvanized', entranceK: 0.5,
  scaleMode: 'auto', scaleMin: 0, scaleMax: 2,
};
let id = 0;
const P = (o: any): Part => ({ id: `n${id++}`, name: `p${id}`, roll: 0, ...o });
const S = (name: string, d: number, l: number) => P({ type: 'straight', name, diameter: d, length: l });

let pass = 0, fail = 0;
function check(name: string, cond: boolean, detail: string) {
  if (cond) { pass++; console.log(`PASS  ${name.padEnd(46)} ${detail}`); }
  else { fail++; console.log(`FAIL  ${name.padEnd(46)} ${detail}`); }
}

/** trunk TeeA(branch = [8" duct, cone 8->5, TeeB(branch = [4" duct]), 5" tail]) */
function nestedRig(teeBbore = 4) {
  const teeB = P({
    type: 'tee', name: 'TeeB', diameter: 5, branchDiameter: teeBbore, split: 0.5,
    branchLength: 24, branchAngle: 90, branchEnd: 'open',
    branch: [S('Sub', teeBbore, 36)],
  });
  const teeA = P({
    type: 'tee', name: 'TeeA', diameter: 12, branchDiameter: 8, split: 0.4,
    branchLength: 24, branchAngle: 90, branchEnd: 'open',
    branch: [
      S('B8', 8, 96),
      P({ type: 'cone', name: 'Cone 8->5', diameterIn: 8, diameterOut: 5, length: 12 }),
      teeB,
      S('T5', 5, 24),
    ],
  });
  const parts = [
    P({ type: 'centrifugal', name: 'Blower', diameter: 12, mode: 'cfm', cfm: 800, maxCfm: 1200, maxSp: 1.5 }),
    S('Trunk', 12, 240),
    teeA,
    S('Trunk8', 8, 48),
  ];
  return { parts, teeA, teeB, n: solveNodal(parts, AIR) };
}

// ---- 1. the nested tee is a real junction, not a flattened edge -------------
{
  const { n, teeB } = nestedRig();
  const bThrough = n.edges.find((e) => e.teeOwner === teeB.id && e.teeLeg === 'through');
  const bBranch = n.edges.find((e) => e.teeOwner === teeB.id && e.teeLeg === 'branch');
  const bSub = n.edges.find((e) => e.part.name === 'Sub');
  check('nested tee still converges', n.converged, `iters=${n.iterations}`);
  check('nested tee HAS a through leg', !!bThrough, bThrough ? `q=${Math.abs(bThrough.q).toFixed(1)}` : 'MISSING');
  check('nested tee HAS a branch leg', !!bBranch, bBranch ? `q=${Math.abs(bBranch.q).toFixed(1)}` : 'MISSING');
  check("nested tee's own sub-branch exists", !!bSub, bSub ? `q=${Math.abs(bSub.q).toFixed(1)}` : 'MISSING');
  check('nested tee is NOT solved as a plain straight',
    !!bThrough && !!bBranch && !!bSub, 'through/branch/sub all present');
}

// ---- 2. nested junction conserves mass and shares its static ---------------
{
  const { n, teeB } = nestedRig();
  const t = n.edges.find((e) => e.teeOwner === teeB.id && e.teeLeg === 'through')!;
  const b = n.edges.find((e) => e.teeOwner === teeB.id && e.teeLeg === 'branch')!;
  const worst = Math.max(...n.nodes.filter((x) => !x.open).map((x) => Math.abs(x.imbalance)));
  check('continuity holds inside the branch', worst < 1.0, `worst=${worst.toFixed(4)} CFM`);
  check('nested legs share junction static', Math.abs(t.spIn - b.spIn) < 1e-6,
    `through ${t.spIn.toFixed(5)} vs branch ${b.spIn.toFixed(5)}`);
  check('nested flows add up', Math.abs(Math.abs(t.q) + Math.abs(b.q) - Math.abs(n.edges.find((e) => e.part.name === 'Cone 8->5')!.q)) < 1.0,
    `${Math.abs(t.q).toFixed(0)}+${Math.abs(b.q).toFixed(0)} vs cone ${Math.abs(n.edges.find((e) => e.part.name === 'Cone 8->5')!.q).toFixed(0)}`);
}

// ---- 3. the nested split still responds to resistance (physics, not plumbing)
{
  const thin = nestedRig(3);
  const wide = nestedRig(6);
  const sub = (r: ReturnType<typeof nestedRig>) => Math.abs(r.n.edges.find((e) => e.part.name === 'Sub')!.q);
  check('wider nested sub-branch takes more flow', sub(wide) > sub(thin) * 1.5,
    `3"=${sub(thin).toFixed(0)}  6"=${sub(wide).toFixed(0)}`);
}

// ---- 4. three-deep nesting does not collapse ------------------------------
{
  const deep = P({
    type: 'tee', name: 'T3', diameter: 3, branchDiameter: 2, split: 0.5,
    branchLength: 18, branchAngle: 90, branchEnd: 'open', branch: [S('L3', 2, 24)],
  });
  const mid = P({
    type: 'tee', name: 'T2', diameter: 4, branchDiameter: 3, split: 0.5,
    branchLength: 18, branchAngle: 90, branchEnd: 'open', branch: [deep, S('L2', 3, 24)],
  });
  const top = P({
    type: 'tee', name: 'T1', diameter: 8, branchDiameter: 4, split: 0.5,
    branchLength: 18, branchAngle: 90, branchEnd: 'open', branch: [mid, S('L1', 4, 24)],
  });
  const parts = [
    P({ type: 'centrifugal', name: 'Blower', diameter: 8, mode: 'cfm', cfm: 500, maxCfm: 900, maxSp: 1.5 }),
    S('T', 8, 120), top, S('X', 8, 36),
  ];
  const n = solveNodal(parts, AIR);
  const allOwned = ['T1', 'T2', 'T3'].every((nm) => {
    const owner = n.edges.find((e) => e.part.name === `${nm} through`)!;
    const idn = n.edges.find((e) => e.part.name === `${nm} junction`);
    return !!owner;
  });
  const teeIds = parts.flatMap((p) => [p]).concat(
    ((parts[2] as any).branch?.[0]?.branch ?? []).length ? [] : []
  );
  const ownerSet = new Set(n.edges.map((e) => e.teeOwner).filter(Boolean));
  check('three levels of nesting all become junctions', ownerSet.size === 3,
    `tee owners in graph = ${ownerSet.size}`);
  check('three-deep nesting converges', n.converged, `iters=${n.iterations} resid=${n.residual.toExponential(1)}`);
  check('every level carries flow', n.edges.filter((e) => e.teeLeg).every((e) => Math.abs(e.q) > 0.01),
    n.edges.filter((e) => e.teeLeg).map((e) => `${e.part.name.replace(' through (tee)', '')}=${Math.abs(e.q).toFixed(0)}`).join(' '));
}

// ---- 5. a branchless run is untouched (no index regression) --------------
{
  const parts = [P({ type: 'centrifugal', diameter: 12, mode: 'cfm', cfm: 800, maxCfm: 1200, maxSp: 1.5 }),
    S('A', 12, 120), S('B', 12, 120)];
  const n = solveNodal(parts, AIR);
  check('trunk part indices still 0..n-1', parts.every((p, i) => n.byPartId.get(p.id)?.index === i),
    n.edges.map((e) => `${e.part.name}:${e.index}`).join(' '));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
