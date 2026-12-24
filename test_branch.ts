/**
 * Branching tests: with a tee the nodal solver must (a) split flow according to
 * the tee setting, (b) conserve mass at every junction, (c) converge.
 * Run: npx tsx test_branch.ts
 */
import { solveNodal } from './src/core/nodal';
import { solveNetwork } from './src/core/solver';
import type { AirSettings, Part } from './src/core/types';

const AIR: AirSettings = {
  tempF: 70, altitudeFt: 0, material: 'galvanized', entranceK: 0.5,
  scaleMode: 'auto', scaleMin: 0, scaleMax: 2,
};

let id = 0;
const P = (o: any): Part => ({ id: `p${id++}`, name: `part${id}`, roll: 0, ...o });
const S = (d: number, len: number) => P({ type: 'straight', diameter: d, length: len });
const TEE = (d: number, bd: number, split: number, blen = 18, bang = 90) =>
  P({ type: 'tee', diameter: d, branchDiameter: bd, split, branchLength: blen, branchAngle: bang });
const FAN = (d: number, cfm: number) => P({ type: 'centrifugal', diameter: d, mode: 'cfm', cfm, maxCfm: 1200, maxSp: 1.5 });

let pass = 0, fail = 0;
function check(name: string, cond: boolean, detail: string) {
  if (cond) { pass++; console.log(`PASS  ${name.padEnd(40)} ${detail}`); }
  else { fail++; console.log(`FAIL  ${name.padEnd(40)} ${detail}`); }
}

// ---- Case 1: fan -> duct -> tee(40%) -> through duct ----
{
  const parts = [S(12, 24), FAN(12, 800), S(12, 24), TEE(12, 10, 0.4), S(12, 24)];
  const n = solveNodal(parts, AIR);
  check('tee case converges', n.converged, `iters=${n.iterations} resid=${n.residual.toExponential(2)}`);

  const tee = parts.find((p) => p.type === 'tee')!;
  const through = n.edges.find((e) => e.teeOwner === tee.id && e.teeLeg === 'through');
  const branch = n.edges.find((e) => e.teeOwner === tee.id && e.teeLeg === 'branch');
  const main = n.edges.find((e) => e.part.type === 'centrifugal')!;

  const qmain = Math.abs(main.q);
  const qthr = Math.abs(through?.q ?? 0);
  const qbr = Math.abs(branch?.q ?? 0);

  check('branch fraction ≈ 40%', Math.abs(qbr / qmain - 0.4) < 0.01, `branch=${(qbr / qmain * 100).toFixed(1)}%`);
  check('through fraction ≈ 60%', Math.abs(qthr / qmain - 0.6) < 0.01, `through=${(qthr / qmain * 100).toFixed(1)}%`);
  check('mass conserved at tee', Math.abs(qthr + qbr - qmain) < 1.0, `in=${qmain.toFixed(1)} out=${(qthr + qbr).toFixed(1)}`);

  // every internal node must balance
  const worst = Math.max(...n.nodes.filter((x) => !x.open).map((x) => Math.abs(x.imbalance)));
  check('continuity at all junctions', worst < 1.0, `worst imbalance=${worst.toFixed(3)} CFM`);
}

// ---- Case 2: two different splits ----
for (const split of [0.2, 0.5, 0.7]) {
  const parts = [S(12, 24), FAN(12, 800), TEE(12, 10, split), S(12, 24)];
  const n = solveNodal(parts, AIR);
  const tee = parts.find((p) => p.type === 'tee')!;
  const branch = n.edges.find((e) => e.teeOwner === tee.id && e.teeLeg === 'branch');
  const main = n.edges.find((e) => e.part.type === 'centrifugal')!;
  const frac = Math.abs(branch?.q ?? 0) / Math.abs(main.q);
  check(`split ${(split * 100).toFixed(0)}% honoured`, Math.abs(frac - split) < 0.02 && n.converged, `actual=${(frac * 100).toFixed(1)}% conv=${n.converged}`);
}

// ---- Case 3: bigger branch bore carries its share (continuity still holds) ----
{
  const parts = [FAN(12, 800), TEE(12, 12, 0.5), S(12, 24)];
  const n = solveNodal(parts, AIR);
  check('equal-bore tee converges', n.converged, `iters=${n.iterations}`);
  const worst = Math.max(...n.nodes.filter((x) => !x.open).map((x) => Math.abs(x.imbalance)));
  check('equal-bore tee mass balance', worst < 1.0, `worst=${worst.toFixed(3)} CFM`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
