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
  const suctionLoss = n.edges
    .filter((e, idx) => idx < fanIdx)
    .reduce((s, e) => s + e.loss, 0);
  const dischargeThroughLoss = n.edges
    .filter((e, idx) => idx > fanIdx && e !== br)
    .reduce((s, e) => s + e.loss, 0);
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

    // ENERGY CLOSURE ON BOTH LEGS: they leave one junction node, so their inlet
    // static must be identical, and each leg's static drop must equal its own loss
    // (plus the exit/downstream of that leg). This is the invariant the split-
    // target test cannot see (Nemotron/Grok item #11).
    check(`${label}: both legs share the junction static`,
      Math.abs(thr!.spIn - br.spIn) < 1e-6,
      `through ${thr!.spIn.toFixed(5)} vs branch ${br.spIn.toFixed(5)}`);
    const thrDrop = Math.abs(thr!.spIn - thr!.spOut);
    const brDrop = Math.abs(br.spIn - br.spOut);
    check(`${label}: through-leg drop == its loss`,
      Math.abs(thrDrop - thr!.loss) < 1e-4,
      `drop ${thrDrop.toFixed(5)} loss ${thr!.loss.toFixed(5)}`);
    check(`${label}: branch-leg drop == its loss`,
      Math.abs(brDrop - br.loss) < 1e-4,
      `drop ${brDrop.toFixed(5)} loss ${br.loss.toFixed(5)}`);
  }
}

energyClosure('tee 40%', [S(12, 24), FAN(12, 800), S(12, 6), TEE(12, 10, 0.4), S(12, 24)]);
energyClosure('tee 65%', [S(12, 18), FAN(12, 800), TEE(12, 8, 0.65), S(12, 30)]);
energyClosure('wye 30° 35%', [S(12, 24), FAN(12, 800), S(12, 6), WYE(12, 10, 0.35, 30), S(12, 24)]);
energyClosure('tee 20%', [S(12, 24), FAN(12, 600), TEE(12, 10, 0.2), S(12, 24)]);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
