/**
 * CURVE-FAN operating point in a branching network (regression).
 *
 * A centrifugal fan on a CURVE, in a duct network that contains a SEALED cap, used
 * to collapse to a few CFM (measured 4.45 on a 12" run with a 4 in.w.g blower).
 * Cause: the operating-point search found the "worst path" by walking every edge,
 * including the sealed cap whose K = 1e5, so netLoss came out ~129,000 in.w.g and
 * the curve's crossing with it was at ~4 CFM. A sealed cap carries no flow and must
 * be excluded from the path search.
 *
 * Also pins the owner's suction law for a curve fan: plugging one suction port
 * RAISES the other open suction ports.
 *
 * Run: npx tsx test_curve_fan.ts
 */
import { solveNodal } from './src/core/nodal';
import type { AirSettings, Part } from './src/core/types';

const AIR: AirSettings = {
  tempF: 70, altitudeFt: 0, material: 'galvanized', entranceK: 0.5,
  flowMode: 'supply', scaleMode: 'auto', scaleMin: 0, scaleMax: 2,
};
const R = (o: any): Part => ({ roll: 0, ...o } as Part);
const S = (id: string, n: string, d: number, l: number) => R({ id, name: n, type: 'straight', diameter: d, length: l });
const CAP = (id: string, n: string, d: number) => R({ id, name: n, type: 'cap', diameter: d, holeDiameter: 0 });
const TEE = (id: string, n: string, d: number, bd: number, branch: Part[]) =>
  R({ id, name: n, type: 'tee', diameter: d, branchDiameter: bd, split: 0.4, branchLength: 18, branchAngle: 90, branchEnd: 'open', branch });

let pass = 0, fail = 0;
function check(name: string, cond: boolean, detail: string) {
  if (cond) { pass++; console.log(`PASS  ${name.padEnd(58)} ${detail}`); }
  else { fail++; console.log(`FAIL  ${name.padEnd(58)} ${detail}`); }
}

function rig(opts: { capA?: boolean; mode: 'curve' | 'cfm' }): Part[] {
  const A: Part[] = [S('a', 'suction A', 12, 36)];
  if (opts.capA) A.push(CAP('ac', 'cap A', 12));
  return [
    S('lead', 'lead', 12, 24),
    TEE('t1', 'T1', 12, 12, A),
    S('ind', 'inlet duct', 12, 24),
    R({ id: 'fan', name: 'Blower', type: 'centrifugal', diameter: 12, mode: opts.mode, cfm: 800, maxCfm: 1600, maxSp: 4 }),
    S('outd', 'outlet duct', 12, 24),
    TEE('t2', 'T2', 12, 12, [S('c', 'discharge C', 12, 36)]),
    CAP('tail', 'tail cap', 12),   // sealed cap IN the network — must not poison the search
  ];
}
function run(o: { capA?: boolean; mode: 'curve' | 'cfm' }) {
  const n = solveNodal(rig(o), AIR);
  const q = new Map<string, number>();
  for (const e of n.edges) q.set(e.part.id, e.q);
  return { q, fan: n.q, conv: n.converged };
}
const abs = (m: Map<string, number>, id: string) => Math.abs(m.get(id) ?? 0);

// --- the bug: a curve fan with a sealed cap in the run must not collapse ----------
const curve = run({ mode: 'curve' });
check('curve fan converges with a sealed cap in the network', curve.conv, `fan=${curve.fan.toFixed(1)} CFM`);
check('curve fan operating flow is realistic (>= 50 CFM)', curve.fan >= 50,
  `${curve.fan.toFixed(1)} CFM (regression was 4.45)`);
check('curve fan flow is below its free-air maxCfm', curve.fan < 1600, `${curve.fan.toFixed(1)} < 1600`);

// --- CFM mode is unaffected by the same network -------------------------------
const cfm = run({ mode: 'cfm' });
check('CFM fan still delivers its setpoint', Math.abs(cfm.fan - 800) < 2, `fan=${cfm.fan.toFixed(0)}`);

// --- owner's suction law holds for a CURVE fan too ----------------------------
const curveCap = run({ mode: 'curve', capA: true });
check('curve: plugging A converges', curveCap.conv, `fan=${curveCap.fan.toFixed(1)}`);
check('curve: plugged port A carries no flow', abs(curveCap.q, 'a') < 0.05, `A=${abs(curveCap.q, 'a').toFixed(3)}`);
check('curve: remaining suction port RISES when A is plugged',
  abs(curveCap.q, 'lead') > abs(curve.q, 'lead') + 0.1,
  `lead ${abs(curve.q, 'lead').toFixed(1)} -> ${abs(curveCap.q, 'lead').toFixed(1)} CFM`);
check('curve: suction total still equals fan flow',
  Math.abs(abs(curveCap.q, 'a') + abs(curveCap.q, 'lead') - curveCap.fan) < 1,
  `A+lead=${(abs(curveCap.q, 'a') + abs(curveCap.q, 'lead')).toFixed(1)} fan=${curveCap.fan.toFixed(1)}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
