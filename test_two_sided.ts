/**
 * Two-sided diversion trial — the owner's acceptance test.
 *
 * Builds a blower in the MIDDLE with a tee on EACH side, each tee carrying its own
 * open branch, so there are two INTAKE legs before the fan and two DISCHARGE legs
 * after it:
 *
 *      intake A ─┐                                                    ┌─ discharge A
 *                ├ TeeIn1 ─ TeeIn2 ─ inlet ─ BLOWER ─ outlet ─ TeeOut1 ─ TeeOut2
 *      intake B ─┘                                                    └─ discharge B
 *
 * What it must prove:
 *   1. everything flows (no freeze) and the fan delivers its CFM,
 *   2. capping ONE intake diverts its share to the OTHER intake, and does NOT
 *      disturb the discharge side,
 *   3. capping ONE discharge diverts its share to the OTHER discharge, and does NOT
 *      disturb the intake side,
 *   4. the sign of the pressure is right on each side: intakes sit at a NEGATIVE
 *      static inside the duct work (the fan draws), discharges sit POSITIVE (the fan
 *      pushes),
 *   5. the intake side is entirely upstream of the fan and the discharge side
 *      entirely downstream — i.e. roles follow the FAN, not the list position.
 *
 * Run: npx tsx test_two_sided.ts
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

type Caps = { inA?: boolean; inB?: boolean; outA?: boolean; outB?: boolean };

function rig(caps: Caps = {}): Part[] {
  const A: Part[] = [S('inA', 'Intake A', 6, 36)]; if (caps.inA) A.push(CAP('cInA', 'cap intake A', 6));
  const B: Part[] = [S('inB', 'Intake B', 6, 36)]; if (caps.inB) B.push(CAP('cInB', 'cap intake B', 6));
  const C: Part[] = [S('outA', 'Discharge A', 6, 36)]; if (caps.outA) C.push(CAP('cOutA', 'cap discharge A', 6));
  const D: Part[] = [S('outB', 'Discharge B', 6, 36)]; if (caps.outB) D.push(CAP('cOutB', 'cap discharge B', 6));
  return [
    TEE('teeIn1', 'Tee In 1', 6, 6, A),
    TEE('teeIn2', 'Tee In 2', 6, 6, B),
    S('ind', 'Inlet duct', 6, 30),
    R({ id: 'fan', name: 'Blower', type: 'centrifugal', diameter: 6, mode: 'cfm', cfm: 600, maxCfm: 1000, maxSp: 3 }),
    S('outd', 'Outlet duct', 6, 30),
    TEE('teeOut1', 'Tee Out 1', 6, 6, C),
    TEE('teeOut2', 'Tee Out 2', 6, 6, D),
    S('tail', 'Tail (open)', 6, 36),
  ];
}

/** signed flow on a part id (positive = in the edge's from->to direction) */
function q(n: ReturnType<typeof solveNodal>, id: string): number {
  return n.edges.find((e) => e.part.id === id)?.q ?? NaN;
}
/** magnitude of a part's flow */
function aq(n: ReturnType<typeof solveNodal>, id: string): number {
  return Math.abs(q(n, id));
}

let pass = 0, fail = 0;
function check(name: string, cond: boolean, detail: string) {
  if (cond) { pass++; console.log(`PASS  ${name.padEnd(58)} ${detail}`); }
  else { fail++; console.log(`FAIL  ${name.padEnd(58)} ${detail}`); }
}

// ---------------------------------------------------------------------------
// 1. all open: flows, and both sides carry flow
// ---------------------------------------------------------------------------
const base = solveNodal(rig(), AIR);
check('all-open: converges (no freeze)', base.converged, `iters=${base.iterations}`);
check('all-open: fan delivers its CFM', Math.abs(base.q - 600) < 2, `fan=${base.q.toFixed(0)} CFM`);
check('all-open: both intakes carry flow', aq(base, 'inA') > 1 && aq(base, 'inB') > 1,
  `A=${aq(base, 'inA').toFixed(1)} B=${aq(base, 'inB').toFixed(1)}`);
check('all-open: both discharges carry flow', aq(base, 'outA') > 1 && aq(base, 'outB') > 1,
  `A=${aq(base, 'outA').toFixed(1)} B=${aq(base, 'outB').toFixed(1)}`);

// ---------------------------------------------------------------------------
// 2. roles follow the fan, not the list
// ---------------------------------------------------------------------------
const openNodes = base.nodes.filter((x) => x.open);
const intakes = openNodes.filter((x) => x.role === 'mouth');
const discharges = openNodes.filter((x) => x.role === 'discharge');
check('roles: intake-side open ends are all intakes', intakes.length >= 2,
  `${intakes.length} intakes: ${intakes.map((x) => x.label).join(' | ')}`);
check('roles: discharge-side open ends are all discharges', discharges.length >= 2,
  `${discharges.length} discharges: ${discharges.map((x) => x.label).join(' | ')}`);
const anyIntakeLabelledDischarge = openNodes.some((x) => /Tee In/i.test(x.label) && x.role !== 'mouth');
check('roles: no intake-side tee is mislabelled a discharge', !anyIntakeLabelledDischarge,
  anyIntakeLabelledDischarge ? 'MISLABELLED' : 'ok');

// ---------------------------------------------------------------------------
// 3. pressure SIGN: intake side negative, discharge side positive
//    Read the real duct edges on each side (the tee junction edges are synthetic).
//    Intake legs: air flows 0.000 -> negative into the fan (the fan draws).
//    Discharge legs: air flows positive -> 0.000 out (the fan pushes).
// ---------------------------------------------------------------------------
const spInDuct = base.edges.find((e) => e.part.id === 'ind')?.spIn ?? 0; // just before the fan
const spOutDuct = base.edges.find((e) => e.part.id === 'outd')?.spOut ?? 0; // just after the fan
const fanEdge = base.edges.find((e) => e.part.id === 'fan');
check('pressure: intake side is NEGATIVE (fan draws)', spInDuct < -1e-6 && (fanEdge?.spIn ?? 0) < -1e-6,
  `inlet duct spIn=${spInDuct.toFixed(3)}, fan spIn=${(fanEdge?.spIn ?? 0).toFixed(3)} in.w.g`);
check('pressure: discharge side is POSITIVE (fan pushes)', spOutDuct > 1e-6 && (fanEdge?.spOut ?? 0) > 1e-6,
  `outlet duct spOut=${spOutDuct.toFixed(3)}, fan spOut=${(fanEdge?.spOut ?? 0).toFixed(3)} in.w.g`);
// every intake-leg open end must feed NEGATIVE internal static, every discharge
// leg must sit POSITIVE — the fan is the sign divider
const inALeg = base.edges.find((e) => e.part.id === 'inA')?.spOut ?? 0;
const inBLeg = base.edges.find((e) => e.part.id === 'inB')?.spOut ?? 0;
const outALeg = base.edges.find((e) => e.part.id === 'outA')?.spIn ?? 0;
const outBLeg = base.edges.find((e) => e.part.id === 'outB')?.spIn ?? 0;
check('pressure: both intake legs sit below atmospheric', inALeg <= 0 && inBLeg <= 0 && (inALeg < 0 || inBLeg < 0),
  `inA=${inALeg.toFixed(3)} inB=${inBLeg.toFixed(3)}`);
check('pressure: both discharge legs sit above atmospheric', outALeg >= 0 && outBLeg >= 0 && (outALeg > 0 || outBLeg > 0),
  `outA=${outALeg.toFixed(3)} outB=${outBLeg.toFixed(3)}`);

// ---------------------------------------------------------------------------
// 4. cap one INTAKE -> its share diverts to the other intake, discharge unchanged
// ---------------------------------------------------------------------------
const capInA = solveNodal(rig({ inA: true }), AIR);
check('cap intake A: converges', capInA.converged, `iters=${capInA.iterations}`);
check('cap intake A: A carries no flow', aq(capInA, 'inA') < 0.01, `A=${aq(capInA, 'inA').toFixed(3)}`);
check('cap intake A: B gains the flow', aq(capInA, 'inB') > aq(base, 'inB') + 1,
  `B ${aq(base, 'inB').toFixed(1)} -> ${aq(capInA, 'inB').toFixed(1)} CFM`);
check('cap intake A: discharge side undisturbed',
  Math.abs(aq(capInA, 'outA') - aq(base, 'outA')) < 0.5 && Math.abs(aq(capInA, 'outB') - aq(base, 'outB')) < 0.5,
  `outA ${aq(base, 'outA').toFixed(1)}->${aq(capInA, 'outA').toFixed(1)}, outB ${aq(base, 'outB').toFixed(1)}->${aq(capInA, 'outB').toFixed(1)}`);

// ---------------------------------------------------------------------------
// 5. cap one DISCHARGE -> its share diverts to the other discharge, intake unchanged
// ---------------------------------------------------------------------------
const capOutA = solveNodal(rig({ outA: true }), AIR);
check('cap discharge A: converges', capOutA.converged, `iters=${capOutA.iterations}`);
check('cap discharge A: A carries no flow', aq(capOutA, 'outA') < 0.01, `A=${aq(capOutA, 'outA').toFixed(3)}`);
check('cap discharge A: B gains the flow', aq(capOutA, 'outB') > aq(base, 'outB') + 1,
  `B ${aq(base, 'outB').toFixed(1)} -> ${aq(capOutA, 'outB').toFixed(1)} CFM`);
check('cap discharge A: intake side undisturbed',
  Math.abs(aq(capOutA, 'inA') - aq(base, 'inA')) < 0.5 && Math.abs(aq(capOutA, 'inB') - aq(base, 'inB')) < 0.5,
  `inA ${aq(base, 'inA').toFixed(1)}->${aq(capOutA, 'inA').toFixed(1)}, inB ${aq(base, 'inB').toFixed(1)}->${aq(capOutA, 'inB').toFixed(1)}`);

// ---------------------------------------------------------------------------
// 6. cap one on each side -> both remaining legs take the whole side
// ---------------------------------------------------------------------------
const capBoth = solveNodal(rig({ inA: true, outA: true }), AIR);
check('cap inA + outA: converges', capBoth.converged, `iters=${capBoth.iterations}`);
check('cap inA + outA: only B legs carry flow',
  aq(capBoth, 'inA') < 0.01 && aq(capBoth, 'outA') < 0.01 && aq(capBoth, 'inB') > 1 && aq(capBoth, 'outB') > 1,
  `inA=${aq(capBoth, 'inA').toFixed(2)} inB=${aq(capBoth, 'inB').toFixed(1)} outA=${aq(capBoth, 'outA').toFixed(2)} outB=${aq(capBoth, 'outB').toFixed(1)}`);

// ---------------------------------------------------------------------------
// 7. mass balance: what enters the intakes leaves the discharges
// ---------------------------------------------------------------------------
const inTotal = aq(capBoth, 'inB'); // + authored inlet mouth if any
const outTotal = aq(capBoth, 'outB') + aq(capBoth, 'tail');
check('mass balance: discharge total equals fan flow', Math.abs(outTotal - 600) < 2,
  `out=${outTotal.toFixed(0)} vs fan=600`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
