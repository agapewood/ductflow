/**
 * SUCTION-SIDE PLUG RULE (owner's law).
 *
 * On the suction side every open intake feeds the same fan, so:
 *   plug ONE suction port  =>  every OTHER open suction port's flow must RISE
 *                              (its share is redistributed, total intake = fan flow)
 *                              and the suction static must go MORE negative.
 *
 * This test asserts that law on a true intake manifold (junctions on the suction
 * side). A violation is the "construction is backwards" bug.
 *
 * Run: npx tsx test_suction_plug.ts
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

/** intake manifold: two suction junction legs A,B + the open lead-in mouth, and one
 *  discharge leg C. All legs 6" so none is starved just by being small. */
function rig(caps: { a?: boolean; b?: boolean; c?: boolean } = {}): Part[] {
  const leg = (id: string, n: string, cap?: boolean): Part[] => {
    const p: Part[] = [S(id, n, 6, 24)];
    if (cap) p.push(CAP(id + 'cap', n + ' cap', 6));
    return p;
  };
  return [
    S('lead', 'inlet lead', 12, 24),        // open suction mouth #1
    TEE('t1', 'Intake Tee 1', 12, 6, leg('a', 'leg A', caps.a)),   // suction port A
    S('span', 'intake span', 12, 24),
    TEE('t2', 'Intake Tee 2', 12, 6, leg('b', 'leg B', caps.b)),   // suction port B
    S('ind', 'inlet duct', 12, 24),
    R({ id: 'fan', name: 'Blower', type: 'centrifugal', diameter: 12, mode: 'cfm', cfm: 800, maxCfm: 1600, maxSp: 4 }),
    S('outd', 'outlet duct', 12, 24),
    TEE('t3', 'Discharge Tee', 12, 6, leg('c', 'leg C', caps.c)),  // discharge port C
    CAP('tail', 'tail cap', 12),            // single sealed discharge end -> C is the only outlet
  ];
}
function run(caps: any) {
  const n = solveNodal(rig(caps), AIR);
  const q = new Map<string, number>();
  for (const e of n.edges) q.set(e.part.id, e.q);
  const suctionStatic = n.edges.find((e) => e.part.id === 'ind')?.spIn ?? 0;
  return { q, fan: n.q, conv: n.converged, suctionStatic };
}

let pass = 0, fail = 0;
function check(name: string, cond: boolean, detail: string) {
  if (cond) { pass++; console.log(`PASS  ${name.padEnd(60)} ${detail}`); }
  else { fail++; console.log(`FAIL  ${name.padEnd(60)} ${detail}`); }
}
const abs = (m: Map<string, number>, id: string) => Math.abs(m.get(id) ?? 0);

const base = run({});
check('base converges', base.conv, `fan=${base.fan.toFixed(0)} CFM`);
console.log(`  base: lead=${abs(base.q, 'lead').toFixed(1)} A=${abs(base.q, 'a').toFixed(1)} B=${abs(base.q, 'b').toFixed(1)} C=${abs(base.q, 'c').toFixed(1)} suctionStatic=${base.suctionStatic.toFixed(3)}`);

// --- plug A: B and the lead-in mouth must both RISE -------------------------
{
  const after = run({ a: true });
  check('plug A: converges', after.conv, `fan=${after.fan.toFixed(0)}`);
  check('plug A: port A carries no flow', abs(after.q, 'a') < 0.05, `A=${abs(after.q, 'a').toFixed(3)}`);
  check('plug A: port B RISES', abs(after.q, 'b') > abs(base.q, 'b') + 0.05,
    `B ${abs(base.q, 'b').toFixed(2)} -> ${abs(after.q, 'b').toFixed(2)}`);
  check('plug A: remaining suction mouth (lead) RISES', abs(after.q, 'lead') > abs(base.q, 'lead') + 0.05,
    `lead ${abs(base.q, 'lead').toFixed(2)} -> ${abs(after.q, 'lead').toFixed(2)}`);
  check('plug A: suction static goes MORE negative', after.suctionStatic < base.suctionStatic - 1e-6,
    `${base.suctionStatic.toFixed(3)} -> ${after.suctionStatic.toFixed(3)} in.w.g`);
  check('plug A: total suction still equals fan flow',
    Math.abs(abs(after.q, 'a') + abs(after.q, 'b') + abs(after.q, 'lead') - after.fan) < 1,
    `A+B+lead=${(abs(after.q, 'a') + abs(after.q, 'b') + abs(after.q, 'lead')).toFixed(1)} fan=${after.fan.toFixed(0)}`);
}

// --- plug B: A and the lead-in must both RISE ------------------------------
{
  const after = run({ b: true });
  check('plug B: port A RISES', abs(after.q, 'a') > abs(base.q, 'a') + 0.05,
    `A ${abs(base.q, 'a').toFixed(2)} -> ${abs(after.q, 'a').toFixed(2)}`);
  check('plug B: remaining suction mouth (lead) RISES', abs(after.q, 'lead') > abs(base.q, 'lead') + 0.05,
    `lead ${abs(base.q, 'lead').toFixed(2)} -> ${abs(after.q, 'lead').toFixed(2)}`);
  check('plug B: suction static goes MORE negative', after.suctionStatic < base.suctionStatic - 1e-6,
    `${base.suctionStatic.toFixed(3)} -> ${after.suctionStatic.toFixed(3)}`);
}

// --- plug A and B: everything left on suction must take ALL the flow -------
{
  const after = run({ a: true, b: true });
  check('plug A+B: only the lead-in feeds the fan',
    Math.abs(abs(after.q, 'lead') - after.fan) < 1,
    `lead=${abs(after.q, 'lead').toFixed(1)} fan=${after.fan.toFixed(0)}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
