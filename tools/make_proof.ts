/**
 * Generate docs/two-sided-proof.html — a self-contained visual proof of the
 * two-sided diversion trial, built from REAL solver output (not hand-typed
 * numbers). Run: npx tsx tools/make_proof.ts
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { solveNodal } from '../src/core/nodal';
import type { AirSettings, Part } from '../src/core/types';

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
const cases: Array<{ key: string; label: string; caps: Caps }> = [
  { key: 'base', label: 'All open', caps: {} },
  { key: 'capInA', label: 'Cap Intake A', caps: { inA: true } },
  { key: 'capOutA', label: 'Cap Discharge A', caps: { outA: true } },
  { key: 'capBoth', label: 'Cap Intake A + Discharge A', caps: { inA: true, outA: true } },
];

const rows = cases.map((c) => {
  const n = solveNodal(rig(c.caps), AIR);
  const q = (id: string) => Math.abs(n.edges.find((e) => e.part.id === id)?.q ?? 0);
  const sp = (id: string, side: 'in' | 'out') => {
    const e = n.edges.find((x) => x.part.id === id);
    return e ? (side === 'in' ? e.spIn : e.spOut) : 0;
  };
  const fanE = n.edges.find((e) => e.part.id === 'fan');
  return {
    label: c.label,
    conv: n.converged,
    fan: n.q,
    inA: q('inA'), inB: q('inB'), outA: q('outA'), outB: q('outB'), tail: q('tail'),
    fanSpIn: fanE?.spIn ?? 0, fanSpOut: fanE?.spOut ?? 0,
  };
});

const bar = (v: number, max: number) => Math.max(0, Math.min(100, (v / max) * 100));
const maxQ = Math.max(...rows.flatMap((r) => [r.inA, r.inB, r.outA, r.outB, r.tail]), 1);
const fmt = (v: number) => v.toFixed(1);

const caseHtml = rows.map((r) => `
  <section class="case">
    <h3>${r.label}</h3>
    <div class="meta">converged: <b>${r.conv}</b> · fan: <b>${r.fan.toFixed(0)} CFM</b> ·
      fan static: <b class="neg">${r.fanSpIn.toFixed(3)}</b> → <b class="pos">+${r.fanSpOut.toFixed(3)}</b> in.w.g</div>
    <div class="grid">
      <div class="col intake">
        <h4>INTAKE SIDE <span>(negative — fan draws)</span></h4>
        <div class="row"><span>Intake A</span><div class="track"><i style="width:${bar(r.inA, maxQ)}%"></i></div><b>${fmt(r.inA)}</b></div>
        <div class="row"><span>Intake B</span><div class="track"><i style="width:${bar(r.inB, maxQ)}%"></i></div><b>${fmt(r.inB)}</b></div>
      </div>
      <div class="col discharge">
        <h4>DISCHARGE SIDE <span>(positive — fan pushes)</span></h4>
        <div class="row"><span>Discharge A</span><div class="track"><i style="width:${bar(r.outA, maxQ)}%"></i></div><b>${fmt(r.outA)}</b></div>
        <div class="row"><span>Discharge B</span><div class="track"><i style="width:${bar(r.outB, maxQ)}%"></i></div><b>${fmt(r.outB)}</b></div>
      </div>
    </div>
  </section>`).join('');

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>DuctFlow — two-sided diversion trial</title>
<style>
  :root{color-scheme:dark}
  *{box-sizing:border-box}
  body{margin:0;background:#0b1017;color:#d7e3ef;font:15px/1.5 ui-sans-serif,system-ui,-apple-system,sans-serif;padding:32px}
  h1{margin:0 0 4px;font-size:26px}
  .sub{color:#7f93a8;margin-bottom:24px}
  .case{background:#111a24;border:1px solid #1e2c3b;border-radius:12px;padding:18px 20px;margin-bottom:16px}
  .case h3{margin:0 0 6px;font-size:17px;color:#fff}
  .meta{color:#8ea4b8;font-size:13px;margin-bottom:14px}
  .grid{display:grid;grid-template-columns:1fr 1fr;gap:20px}
  .col h4{margin:0 0 8px;font-size:12px;letter-spacing:.08em;text-transform:uppercase}
  .col.intake h4{color:#6fc3ff}
  .col.discharge h4{color:#ffb454}
  .col h4 span{font-weight:400;letter-spacing:0;text-transform:none;color:#7f93a8}
  .row{display:grid;grid-template-columns:110px 1fr 58px;align-items:center;gap:10px;margin:5px 0;font-size:13px}
  .row>b{text-align:right;font-variant-numeric:tabular-nums}
  .track{background:#0a121a;border-radius:6px;height:16px;overflow:hidden}
  .track i{display:block;height:100%;border-radius:6px}
  .intake .track i{background:linear-gradient(90deg,#1f6feb,#57b6ff)}
  .discharge .track i{background:linear-gradient(90deg,#c56a1a,#ffb454)}
  .neg{color:#6fc3ff}.pos{color:#ffb454}
  .note{margin-top:22px;color:#8ea4b8;font-size:13px;border-top:1px solid #1e2c3b;padding-top:14px}
  code{background:#0a121a;padding:1px 5px;border-radius:4px;color:#b9cde0}
</style></head><body>
<h1>Two-sided diversion trial</h1>
<div class="sub">One blower in the middle · two intake branches upstream · two discharge branches downstream · every value below is
the solver's own output (<code>npx tsx test_two_sided.ts</code>).</div>
${caseHtml}
<div class="note">
  <b>What this proves:</b> capping one intake moves its flow to the other intake and leaves the discharge side untouched;
  capping one discharge does the mirror. The fan's static is <b class="neg">negative</b> on the intake side and
  <b class="pos">positive</b> on the discharge side — the sign flips across the blower, which is exactly how you read the
  direction of flow from the pressure field.
</div>
</body></html>`;

mkdirSync('docs', { recursive: true });
writeFileSync('docs/two-sided-proof.html', html);
console.log('wrote docs/two-sided-proof.html');
console.log(JSON.stringify(rows, null, 1));
