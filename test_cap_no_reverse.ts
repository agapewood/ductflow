/**
 * LEAK / CAP test — the owner's physical sanity check.
 *
 * Real world: if you plug a leak the system pressure RISES and the flow moves to the
 * remaining open ends. What must NEVER happen is flow REVERSING somewhere — air
 * cannot flow backwards through a duct because you blocked another port.
 *
 * This suite:
 *   1. builds a run, then for every open port caps it and re-solves,
 *   2. records each edge's signed flow BEFORE and AFTER the cap,
 *   3. fails if any edge that carried flow changed SIGN (reversed),
 *   4. fails if the fan's flow went UP when a port was closed (closing can only
 *      raise resistance at a fixed CFM, or lower a curve fan's flow),
 *   5. prints the pressure before/after so a rise is visible.
 *
 * Run: npx tsx test_cap_no_reverse.ts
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
  if (cond) { pass++; console.log(`PASS  ${name.padEnd(62)} ${detail}`); }
  else { fail++; console.log(`FAIL  ${name.padEnd(62)} ${detail}`); }
}

type Caps = { inA?: boolean; inB?: boolean; outA?: boolean; outB?: boolean };
function rig(caps: Caps = {}): Part[] {
  const A: Part[] = [S('inA', 'Intake A', 6, 36)]; if (caps.inA) A.push(CAP('cInA', 'cap intake A', 6));
  const B: Part[] = [S('inB', 'Intake B', 6, 36)]; if (caps.inB) B.push(CAP('cInB', 'cap intake B', 6));
  const C: Part[] = [S('outA', 'Discharge A', 6, 36)]; if (caps.outA) C.push(CAP('cOutA', 'cap discharge A', 6));
  const D: Part[] = [S('outB', 'Discharge B', 6, 36)]; if (caps.outB) D.push(CAP('cOutB', 'cap discharge B', 6));
  return [
    S('lead', 'Inlet duct', 6, 24),
    TEE('teeIn1', 'Tee In 1', 6, 6, A),
    TEE('teeIn2', 'Tee In 2', 6, 6, B),
    S('ind', 'Inlet duct 2', 6, 30),
    R({ id: 'fan', name: 'Blower', type: 'centrifugal', diameter: 6, mode: 'cfm', cfm: 600, maxCfm: 1000, maxSp: 3 }),
    S('outd', 'Outlet duct', 6, 30),
    TEE('teeOut1', 'Tee Out 1', 6, 6, C),
    TEE('teeOut2', 'Tee Out 2', 6, 6, D),
    S('tail', 'Tail (open)', 6, 36),
  ];
}

/** signed flow per part id (positive = authored from->to) */
function flows(parts: Part[]): { q: Map<string, number>; fan: number; spMin: number; spMax: number; conv: boolean } {
  const n = solveNodal(parts, AIR);
  const q = new Map<string, number>();
  for (const e of n.edges) q.set(e.part.id, e.q);
  return { q, fan: n.q, spMin: n.spMin, spMax: n.spMax, conv: n.converged };
}

const base = flows(rig());
check('base: converges', base.conv, `fan=${base.fan.toFixed(0)} CFM`);

const CASES: Array<{ label: string; caps: Caps }> = [
  { label: 'cap intake A', caps: { inA: true } },
  { label: 'cap intake B', caps: { inB: true } },
  { label: 'cap discharge A', caps: { outA: true } },
  { label: 'cap discharge B', caps: { outB: true } },
];

for (const c of CASES) {
  const after = flows(rig(c.caps));
  const reversed: string[] = [];
  for (const [id, q0] of base.q) {
    const q1 = after.q.get(id) ?? 0;
    // only judge edges that actually carried meaningful flow both times
    if (Math.abs(q0) > 1 && Math.abs(q1) > 1 && Math.sign(q0) !== Math.sign(q1)) reversed.push(id);
  }
  check(`${c.label}: converges`, after.conv, `fan=${after.fan.toFixed(0)} CFM`);
  check(`${c.label}: NO flow reversal`, reversed.length === 0,
    reversed.length ? `reversed: ${reversed.join(', ')}` : 'no edge changed sign');
  // a CFM-locked fan must still deliver its setpoint (it is a hard source)
  check(`${c.label}: fan still delivers 600`, Math.abs(after.fan - 600) < 2, `fan=${after.fan.toFixed(0)}`);
  // the capped port itself must carry ~0
  const cappedId = c.caps.inA ? 'inA' : c.caps.inB ? 'inB' : c.caps.outA ? 'outA' : 'outB';
  check(`${c.label}: capped port carries no flow`, Math.abs(after.q.get(cappedId) ?? 0) < 0.05,
    `${cappedId}=${(after.q.get(cappedId) ?? 0).toFixed(3)}`);
  // and the rest of THAT side must take the load
  const partner = c.caps.inA ? 'inB' : c.caps.inB ? 'inA' : c.caps.outA ? 'outB' : 'outA';
  const b0 = Math.abs(base.q.get(partner) ?? 0), b1 = Math.abs(after.q.get(partner) ?? 0);
  check(`${c.label}: partner port ${partner} takes the load`, b1 > b0 + 0.5,
    `${partner} ${b0.toFixed(1)} -> ${b1.toFixed(1)} CFM`);
  console.log(`      pressure span: ${base.spMin.toFixed(3)}/${base.spMax.toFixed(3)} -> ${after.spMin.toFixed(3)}/${after.spMax.toFixed(3)}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
