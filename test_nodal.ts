/**
 * Nodal-vs-series regression harness (run with: npx tsx test_nodal.ts)
 *
 * The nodal solver must reproduce the series solver exactly on branchless runs.
 * If this holds, the graph plumbing, device handling and pressure bookkeeping are
 * correct, and anything that differs later is genuinely new behaviour (branches).
 */
import { solveNetwork } from './src/core/solver';
import { solveNodal } from './src/core/nodal';
import type { AirSettings, Part } from './src/core/types';

const AIR: AirSettings = {
  tempF: 70, altitudeFt: 0, material: 'galvanized', entranceK: 0.5,
  scaleMode: 'auto', scaleMin: 0, scaleMax: 2,
};

let id = 0;
const P = (o: any): Part => ({ id: `p${id++}`, name: `part${id}`, roll: 0, ...o });

const S = (d: number, len: number) => P({ type: 'straight', diameter: d, length: len });
const E = (d: number, angle = 90) => P({ type: 'elbow', diameter: d, angle, kind: 'sweep', insideRadius: d, bend: '+y' });
const C = (di: number, do_: number, len: number) => P({ type: 'cone', diameterIn: di, diameterOut: do_, length: len });
const FAN = (d: number, cfm: number) => P({ type: 'centrifugal', diameter: d, mode: 'cfm', cfm, maxCfm: 1200, maxSp: 1.5 });

function seriesCheck(name: string, parts: Part[]) {
  const s = solveNetwork(parts, AIR);
  const n = solveNodal(parts, AIR);
  const dq = Math.abs(s.q - n.q) / Math.max(1, Math.abs(s.q));
  const dsp = Math.abs(s.requiredSp - n.requiredSp) / Math.max(0.01, Math.abs(s.requiredSp));
  const ok = dq < 1e-3 && dsp < 5e-3;
  console.log(
    `${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(28)} series Q=${s.q.toFixed(2)} SP=${s.requiredSp.toFixed(4)} | nodalbranch Q=${n.q.toFixed(2)} SP=${n.requiredSp.toFixed(4)} conv=${n.converged}(${n.iterations}) dQ=${(dq * 100).toFixed(3)}% dSP=${(dsp * 100).toFixed(3)}%`
  );
  return ok;
}

const cases: Array<[string, Part[]]> = [
  ['single fan', [FAN(12, 800)]],
  ['fan + straight', [FAN(12, 800), S(12, 30)]],
  ['induct + fan + duct', [S(12, 30), FAN(12, 800), S(12, 24)]],
  ['fan + elbow', [FAN(12, 800), E(12, 90), S(12, 24)]],
  ['fan + cone + straight', [FAN(12, 800), C(12, 8, 12), S(8, 18)]],
  ['full demo chain', [S(12, 30), FAN(12, 800), S(12, 24), E(12, 90), S(12, 24), C(12, 8, 12), S(8, 18)]],
];

let pass = 0;
for (const [name, parts] of cases) if (seriesCheck(name, parts)) pass++;
console.log(`\n${pass}/${cases.length} branchless runs match the series solver within tolerance`);
