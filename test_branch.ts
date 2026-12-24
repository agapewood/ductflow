/**
 * Branching regression — NATURAL split (no virtual balancing damper).
 *
 * A tee/wye now splits by its resistances. The meaningful checks are:
 *   - convergence and mass conservation at the junction,
 *   - the split goes the right way: a more restrictive branch carries less,
 *   - both legs leave the same junction static and each leg's drop equals its loss
 *     (energy closure — the invariant that a frozen/wrong split cannot satisfy).
 *
 * The old "target split honoured" behaviour was removed on purpose: forcing an
 * exact design split with a virtual damper was an answer inside the error bar.
 *
 * Run: npx tsx test_branch.ts
 */
import { solveNodal } from './src/core/nodal';
import type { AirSettings, Part } from './src/core/types';

const AIR: AirSettings = {
  tempF: 70, altitudeFt: 0, material: 'galvanized', entranceK: 0.5,
  scaleMode: 'auto', scaleMin: 0, scaleMax: 2,
};
let id = 0;
const P = (o: any): Part => ({ id: `p${id++}`, name: `part${id}`, roll: 0, ...o });
const S = (d: number, l: number) => P({ type: 'straight', diameter: d, length: l });
const FAN = (d: number, c: number) => P({ type: 'centrifugal', diameter: d, mode: 'cfm', cfm: c, maxCfm: 1200, maxSp: 1.5 });
const TEE = (d: number, bd: number, sp: number, bl = 18, ba = 90) =>
  P({ type: 'tee', diameter: d, branchDiameter: bd, split: sp, branchLength: bl, branchAngle: ba });

let pass = 0, fail = 0;
function check(name: string, cond: boolean, detail: string) {
  if (cond) { pass++; console.log(`PASS  ${name.padEnd(44)} ${detail}`); }
  else { fail++; console.log(`FAIL  ${name.padEnd(44)} ${detail}`); }
}

function solve(parts: Part[]) {
  const n = solveNodal(parts, AIR);
  const tee = parts.find((p) => p.type === 'tee') as any;
  const br = n.edges.find((e) => e.teeOwner === tee.id && e.teeLeg === 'branch')!;
  const thr = n.edges.find((e) => e.teeOwner === tee.id && e.teeLeg === 'through')!;
  const fan = n.edges.find((e) => e.part.type === 'centrifugal')!;
  return { n, br, thr, fan, tee };
}

// ---- 1. converges, mass conserved, both legs close energy -------------------
{
  const { n, br, thr, fan } = solve([S(12, 24), FAN(12, 800), TEE(12, 10, 0.4), S(12, 24)]);
  check('converges', n.converged, `iters=${n.iterations}`);
  check('mass conserved at tee',
    Math.abs(Math.abs(br.q) + Math.abs(thr.q) - Math.abs(fan.q)) < 1.0,
    `${Math.abs(thr.q).toFixed(0)}+${Math.abs(br.q).toFixed(0)}=${(Math.abs(thr.q) + Math.abs(br.q)).toFixed(0)} vs ${Math.abs(fan.q).toFixed(0)}`);
  const worst = Math.max(...n.nodes.filter((x) => !x.open).map((x) => Math.abs(x.imbalance)));
  check('continuity at all junctions', worst < 1.0, `worst=${worst.toFixed(4)} CFM`);
  check('both legs share junction static', Math.abs(thr.spIn - br.spIn) < 1e-6,
    `through ${thr.spIn.toFixed(5)} vs branch ${br.spIn.toFixed(5)}`);
  // branch ends open: its static drop = friction+minor loss + exit velocity head
  const vpOf = (q: number, d: number) => 0.5 * 0.075 * Math.pow((Math.abs(q) / (Math.PI * (d / 24) ** 2)) / 60, 2) / 32.174 / 5.2022;
  const brDrop = Math.abs(br.spIn - br.spOut);
  const brExpect = br.loss + vpOf(br.q, br.dOut);
  check('branch-leg drop == loss + exitVP', Math.abs(brDrop - brExpect) < 1e-3,
    `drop ${brDrop.toFixed(5)} loss+exitVP ${brExpect.toFixed(5)}`);
}

// ---- 2. NATURAL split physics: more restrictive branch takes less flow -----
{
  // Same geometry, three branch diameters: bigger bore -> more branch flow.
  const frac = (bd: number) => {
    const { br, thr } = solve([S(12, 24), FAN(12, 800), TEE(12, bd, 0.4), S(12, 24)]);
    return Math.abs(br.q) / (Math.abs(br.q) + Math.abs(thr.q));
  };
  const f6 = frac(6), f10 = frac(10), f12 = frac(12);
  check('branch flow rises with branch bore', f6 < f10 && f10 < f12,
    `6"=${(f6 * 100).toFixed(0)}%  10"=${(f10 * 100).toFixed(0)}%  12"=${(f12 * 100).toFixed(0)}%`);
  // longer branch -> more friction -> less flow
  const shortLeg = solve([S(12, 24), FAN(12, 800), TEE(12, 10, 0.4, 24), S(12, 24)]);
  const longLeg = solve([S(12, 24), FAN(12, 800), TEE(12, 10, 0.4, 240), S(12, 24)]);
  check('longer branch carries less', Math.abs(longLeg.br.q) < Math.abs(shortLeg.br.q),
    `24"=${Math.abs(shortLeg.br.q).toFixed(0)}  240"=${Math.abs(longLeg.br.q).toFixed(0)}`);
}

// ---- 3. Wye is not identical to a square tee (angle matters) --------------
{
  const tee = solve([S(12, 24), FAN(12, 800), TEE(12, 10, 0.4, 18, 90), S(12, 24)]);
  const wyeParts = [S(12, 24), FAN(12, 800),
    P({ type: 'wye', diameter: 12, branchDiameter: 10, split: 0.4, branchLength: 18, branchAngle: 30 }), S(12, 24)];
  const wye = solveNodal(wyeParts, AIR);
  const wtee = wyeParts.find((p) => p.type === 'wye') as any;
  const wbr = wye.edges.find((e) => e.teeOwner === wtee.id && e.teeLeg === 'branch')!;
  check('30° wye differs from 90° tee', Math.abs(Math.abs(wbr.q) - Math.abs(tee.br.q)) > 1, 
    `tee branch ${Math.abs(tee.br.q).toFixed(0)} vs wye branch ${Math.abs(wbr.q).toFixed(0)}`);
}

// ---- 4. split is reported as information, not forced ----------------------
{
  const { n } = solve([S(12, 24), FAN(12, 800), TEE(12, 10, 0.4), S(12, 24)]);
  const info = n.warnings.find((w) => w.includes('natural split'));
  check('reports natural split as info', !!info, info ?? '(none)');
  check('no longer claims to force a target',
    !n.warnings.some((w) => w.includes('balancing damper')), n.warnings.filter((w) => w.includes('damper')).join('; ') || 'none');
}

// ---- 5. REAL branch chain: length matters, sealed cap = zero ---------------
{
  const run = (extra: any) => {
    const parts = [
      FAN(12, 800),
      P({ type: 'tee', diameter: 12, branchDiameter: 6, split: 0.3, branchLength: 18, branchAngle: 90, ...extra }),
      S(12, 24),
    ];
    const n = solveNodal(parts, AIR);
    const br = n.edges.find((e) => e.teeLeg === 'branch' && e.teeOwner)!;
    return { n, q: Math.abs(br.q) };
  };
  const short = run({ branch: [P({ type: 'straight', diameter: 6, length: 60 })], branchEnd: 'open' });
  const long = run({ branch: [P({ type: 'straight', diameter: 6, length: 600 })], branchEnd: 'open' });
  check('real branch chain converges', short.n.converged && long.n.converged, `short=${short.n.converged} long=${long.n.converged}`);
  check('longer real branch carries less', long.q < short.q, `60in=${short.q.toFixed(0)} 600in=${long.q.toFixed(0)}`);
  const sealed = run({ branch: [P({ type: 'cap', diameter: 6, holeDiameter: 0 })], branchEnd: 'cap' });
  check('sealed-cap branch carries zero', Math.abs(sealed.q) < 0.01 && sealed.n.converged, `q=${sealed.q.toFixed(3)} conv=${sealed.n.converged}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
