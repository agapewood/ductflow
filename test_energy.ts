/**
 * Energy-closure regression (Grok item #5 / #2).
 *
 * The balancing-split and mass tests can pass while the pressure field is wrong,
 * because they never check that the fan's rise equals what each path actually
 * loses. This test does: on a single path from the fan to an open discharge, the
 * fan's static rise must equal the sum of that path's losses (including intake
 * entrance K and the discharge exit velocity pressure). If the solver freezes
 * resistance or drops the exit loss, this fails.
 *
 * Run: npx tsx test_energy.ts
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
const TEE = (d: number, bd: number, sp: number) => P({ type: 'tee', diameter: d, branchDiameter: bd, split: sp, branchLength: 18, branchAngle: 90 });
const WYE = (d: number, bd: number, sp: number, a: number) => P({ type: 'wye', diameter: d, branchDiameter: bd, split: sp, branchLength: 18, branchAngle: a });

let pass = 0, fail = 0;
function check(name: string, cond: boolean, detail: string) {
  if (cond) { pass++; console.log(`PASS  ${name.padEnd(42)} ${detail}`); }
  else { fail++; console.log(`FAIL  ${name.padEnd(42)} ${detail}`); }
}

function energyClosure(label: string, parts: Part[]) {
  const n = solveNodal(parts, AIR);
  check(`${label}: converges`, n.converged, `iters=${n.iterations}`);

  const fan = n.edges.find((e) => e.part.type === 'centrifugal')!;
  const tee = parts.find((p) => p.type === 'tee' || p.type === 'wye');
  const thr = tee ? n.edges.find((e) => e.teeOwner === tee.id && e.teeLeg === 'through')! : null;
  const br = tee ? n.edges.find((e) => e.teeOwner === tee.id && e.teeLeg === 'branch')! : null;
  const lastMain = n.edges[n.edges.length - 1];

  // A mid-run fan must overcome BOTH the suction side (open inlet -> fan) and the
  // discharge side (fan -> open discharge) on the through path. So the invariant is
  //   fan rise == (suction-side loss) + (discharge-side through loss)
  const fanIdx = n.edges.indexOf(fan);
  const vpOf = (q: number, d: number) => 0.5 * 0.075 * Math.pow((Math.abs(q) / (Math.PI * (d / 24) ** 2)) / 60, 2) / 32.174 / 5.2022;
  // full head of a leg = loss + exit VP if it ends open (spOut≈0), + entrance K·VP
  // if it starts at an open mouth (the room feeds it). Both terminal terms are part
  // of the edge's head now, so the path must include them to close the balance.
  const entranceK = 0.5; // AIR.entranceK in this suite
  const headOf = (e: (typeof n.edges)[number]) =>
    e.loss +
    (Math.abs(e.spOut) < 1e-4 ? vpOf(e.q, e.dOut) : 0) +
    (Math.abs(e.spIn) < 1e-4 ? entranceK * vpOf(e.q, e.dIn) : 0);
  const suctionLoss = n.edges.filter((e, idx) => idx < fanIdx).reduce((s, e) => s + headOf(e), 0);
  const dischargeThroughLoss = n.edges
    .filter((e, idx) => idx > fanIdx && e !== br)
    .reduce((s, e) => s + headOf(e), 0);
  const pathLoss = suctionLoss + dischargeThroughLoss;

  const rel = Math.abs(fan.rise - pathLoss) / Math.max(1e-6, Math.abs(fan.rise));
  check(`${label}: fan rise == full-path loss`, rel < 0.01,
    `rise=${fan.rise.toFixed(4)} suction+discharge=${pathLoss.toFixed(4)} dev=${(rel * 100).toFixed(2)}%`);

  // both branches must see the same junction pressure => their instantaneous
  // total drop from the junction to their own open end must be consistent
  if (br) {
    const qThr = Math.abs(thr!.q), qBr = Math.abs(br.q);
    // continuity at the tee
    const main = Math.abs(fan.q);
    check(`${label}: mass at tee`, Math.abs(qThr + qBr - main) < 1.0,
      `${qThr.toFixed(0)}+${qBr.toFixed(0)}=${(qThr + qBr).toFixed(0)} vs ${main.toFixed(0)}`);

    // ENERGY CLOSURE ON BOTH LEGS: they leave one junction node (same spIn) and
    // each ends at open air (spOut ≈ 0). A leg's static drop = its friction+minor
    // loss PLUS the exit velocity head it dumps at its own diameter. This is the
    // exit-VP-aware balance Grok specified — the invariant a wrong split breaks.
    check(`${label}: both legs share the junction static`,
      Math.abs(thr!.spIn - br.spIn) < 1e-6,
      `through ${thr!.spIn.toFixed(5)} vs branch ${br.spIn.toFixed(5)}`);
    // exit VP on a leg's own exit diameter
    const vpOf = (q: number, d: number) => 0.5 * 0.075 * Math.pow((Math.abs(q) / (Math.PI * (d / 24) ** 2)) / 60, 2) / 32.174 / 5.2022;
    const thrDrop = Math.abs(thr!.spIn - thr!.spOut);
    const brDrop = Math.abs(br.spIn - br.spOut);
    // the through leg continues into downstream duct (spOut ≠ 0) so it owes no exit
    // VP here; the branch ends open (spOut ≈ 0) so it does.
    const thrExpect = thr!.loss + (Math.abs(thr!.spOut) < 1e-4 ? vpOf(thr!.q, thr!.dOut) : 0);
    const brExpect = br.loss + vpOf(br.q, br.dOut);
    check(`${label}: through-leg drop == head`,
      Math.abs(thrDrop - thrExpect) < 1e-3,
      `drop ${thrDrop.toFixed(5)} head ${thrExpect.toFixed(5)}`);
    check(`${label}: branch-leg drop == loss + exitVP`,
      Math.abs(brDrop - brExpect) < 1e-3,
      `drop ${brDrop.toFixed(5)} loss+exitVP ${brExpect.toFixed(5)}`);
  }
}

energyClosure('tee 40%', [S(12, 24), FAN(12, 800), S(12, 6), TEE(12, 10, 0.4), S(12, 24)]);
energyClosure('tee 65%', [S(12, 18), FAN(12, 800), TEE(12, 8, 0.65), S(12, 30)]);
energyClosure('wye 30° 35%', [S(12, 24), FAN(12, 800), S(12, 6), WYE(12, 10, 0.35, 30), S(12, 24)]);
energyClosure('tee 20%', [S(12, 24), FAN(12, 600), TEE(12, 10, 0.2), S(12, 24)]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
