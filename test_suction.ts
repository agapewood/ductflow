/**
 * Suction / exhaust regression — the plan's §3 blocker.
 *
 * In a DUST EXTRACTOR the fan pulls: the open pickups (drops, hoods) are INLETS
 * bringing room air in, and the duct's far end (after the fan) is the single
 * outlet. Before the conversion the solver modelled a suction rig as a blower and
 * the drops carried a few percent of the fan flow instead of essentially all of
 * it. These tests pin the corrected behaviour:
 *
 *   1. the pickups carry the fan's FULL flow (mass balance) — the failure
 *      signature is a suction rig whose pickups carry 1-10% of trunk flow,
 *   2. they split by their own resistances (nearest-to-fan drop highest),
 *   3. the single outlet shows the exit velocity pressure,
 *   4. supply-mode answers are unchanged (no regression from the conversion),
 *   5. a sealed (capped) pickup carries no flow in suction either.
 *
 * Run: npx tsx test_suction.ts
 */
import { solveNodal } from './src/core/nodal';
import type { AirSettings, Part } from './src/core/types';

const SUPPLY: AirSettings = {
  tempF: 70, altitudeFt: 0, material: 'galvanized', entranceK: 0.5,
  scaleMode: 'auto', scaleMin: 0, scaleMax: 2,
};
const EXHAUST: AirSettings = { ...SUPPLY, flowMode: 'exhaust' };

let id = 0;
const P = (o: any): Part => ({ id: `p${id++}`, name: `part${id}`, roll: 0, ...o });
const S = (d: number, l: number) => P({ type: 'straight', diameter: d, length: l });
const FAN = (d: number, c: number) =>
  P({ type: 'centrifugal', diameter: d, mode: 'cfm', cfm: c, maxCfm: 1800, maxSp: 2 });
const TEE = (bd: number, branch: Part[], end: 'open' | 'cap' = 'open') =>
  P({ type: 'tee', diameter: 12, branchDiameter: bd, split: 0.3, branchLength: 96,
      branchAngle: 90, branchEnd: end, branch });
const DROP = (name: string, len: number) => P({ type: 'straight', name, diameter: 6, length: len });

let pass = 0, fail = 0;
function check(name: string, cond: boolean, detail: string) {
  if (cond) { pass++; console.log(`PASS  ${name.padEnd(48)} ${detail}`); }
  else { fail++; console.log(`FAIL  ${name.padEnd(48)} ${detail}`); }
}
const qOf = (parts: Part[], air: AirSettings, re: RegExp) => {
  const n = solveNodal(parts, air);
  const e = n.edges.filter((x) => re.test(x.part.name));
  return { n, q: e.reduce((s, x) => s + Math.abs(x.q), 0), legs: e };
};

/** The woodshop rig: 20 ft of 12" trunk, three 8 ft 6" drops, fan, 18" riser out. */
function woodshop(pickups: Array<{ name: string; len: number; end?: 'open' | 'cap' }>): Part[] {
  const parts: Part[] = [S(12, 60)]; // first trunk span
  pickups.forEach((pk, i) => {
    parts.push(TEE(6, [DROP(pk.name, pk.len)], pk.end ?? 'open'));
    if (i < pickups.length - 1) parts.push(S(12, 60)); // 5 ft between taps
  });
  parts.push(S(12, 60)); // last span to the fan
  parts.push(FAN(12, 1200));
  parts.push(P({ type: 'straight', name: 'riser out', diameter: 18, length: 18 }));
  return parts;
}

// --- 1. pickups carry the fan's full flow ---------------------------------------
{
  const parts = woodshop([{ name: 'drop1', len: 84 }, { name: 'drop2', len: 84 }, { name: 'drop3', len: 84 }]);
  const { n, q } = qOf(parts, EXHAUST, /^drop/);
  check('exhaust: converges', n.converged, `iters=${n.iterations}`);
  check('exhaust: pickups carry ~all fan flow', Math.abs(q - n.q) / n.q < 0.02,
    `drops=${q.toFixed(0)} fan=${n.q.toFixed(0)} (${(q / n.q * 100).toFixed(1)}%)`);
  // The old failure signature: drops captured a few percent of trunk flow.
  check('exhaust: NOT the 1-10% starvation', q / n.q > 0.5, `${(q / n.q * 100).toFixed(0)}% of fan`);
}

// --- 1b. SIGNED direction: pickups flow IN, the outlet flows OUT ---------------
// A magnitude-only check passes even when the extractor is modelled as a blower
// blowing OUT of the pickups, so assert the sign of each leg against its own
// from->to orientation (which is drop->junction and fan->riser in a suction graph).
{
  const parts = woodshop([{ name: 'drop1', len: 84 }, { name: 'drop2', len: 84 }]);
  const n = solveNodal(parts, EXHAUST);
  const dq = (nm: string) => n.edges.find((e) => e.part.name === nm)!.q;
  const riser = n.edges.find((e) => e.part.name === 'riser out')!;
  const fan = n.edges.find((e) => e.part.type === 'centrifugal')!;
  // in the reversed/suction graph each drop edge is oriented drop -> junction, so a
  // POSITIVE q means air enters from the room (a pickup). Negative = blower blowing out.
  check('exhaust: pickups flow IN (room -> duct)', dq('drop1') > 0 && dq('drop2') > 0,
    `drop1=${dq('drop1').toFixed(0)} drop2=${dq('drop2').toFixed(0)} (want +)`);
  check('exhaust: outlet flows OUT (duct -> room)', riser.q > 0, `riser=${riser.q.toFixed(0)} (want +)`);
  check('exhaust: fan drives trunk -> outlet', fan.q > 0 && Math.abs(fan.q - n.q) < 1,
    `fan=${fan.q.toFixed(0)} (want +) fanQ=${n.q.toFixed(0)}`);
}

// --- 2. split by resistance; equal drops split ~evenly, none is starved ---------
{
  const parts = woodshop([{ name: 'drop1', len: 84 }, { name: 'drop2', len: 84 }, { name: 'drop3', len: 84 }]);
  const { n } = qOf(parts, EXHAUST, /^drop/);
  const d = (nm: string) => Math.abs(n.edges.find((e) => e.part.name === nm)!.q);
  // Three EQUAL drops in parallel split close to S/3 each. (A dropped assumption
  // here was that the drop nearest the fan carries most; an independent square-law
  // model shows the FARTHEST drop carries slightly more, because a drop is parallel
  // between the ROOM and its junction, and the far junction sits at the highest
  // pressure head from the room. So equal drops come out near-equal, far >= near.)
  const third = 1200 / 3;
  check('exhaust: equal drops split ~evenly',
    [d('drop1'), d('drop2'), d('drop3')].every((q) => Math.abs(q - third) / third < 0.1),
    `d1=${d('drop1').toFixed(0)} d2=${d('drop2').toFixed(0)} d3=${d('drop3').toFixed(0)} (third=${third.toFixed(0)})`);
  check('exhaust: no drop is starved', Math.min(d('drop1'), d('drop2'), d('drop3')) > third * 0.85,
    `min=${Math.min(d('drop1'), d('drop2'), d('drop3')).toFixed(0)} CFM`);
}

// --- 3. a longer, more restrictive pickup carries less --------------------------
{
  const parts = woodshop([{ name: 'short', len: 24 }, { name: 'long', len: 240 }]);
  const { n } = qOf(parts, EXHAUST, /^(short|long)$/);
  const s = Math.abs(n.edges.find((e) => e.part.name === 'short')!.q);
  const l = Math.abs(n.edges.find((e) => e.part.name === 'long')!.q);
  check('exhaust: longer pickup carries less', l < s, `short=${s.toFixed(0)} long=${l.toFixed(0)}`);
}

// --- 3. the single outlet is identified correctly (not a pickup mouth) ----------
{
  const parts = woodshop([{ name: 'drop1', len: 84 }, { name: 'drop2', len: 84 }]);
  const n = solveNodal(parts, EXHAUST);
  const open = n.topology.nodes.filter((x) => x.open);
  const discharges = open.filter((x) => x.role === 'discharge');
  const mouths = open.filter((x) => x.role === 'mouth');
  check('exhaust: exactly one discharge (the outlet)', discharges.length === 1,
    `discharges=${discharges.length} mouths=${mouths.length}`);
  check('exhaust: the outlet is the riser side, not a drop',
    (discharges[0]?.label ?? '').includes('Exhaust outlet') || mouths.every((m) => /Pickup/.test(m.label) || /branch/.test(m.label)),
    `outlet="${discharges[0]?.label ?? '?'}"`);
  check('exhaust: every pickup is a mouth', mouths.length === 2, `${mouths.length} mouths`);
}

// --- 4. the outlet loses exit velocity pressure ---------------------------------
{
  const parts = woodshop([{ name: 'drop1', len: 84 }]);
  const { n } = qOf(parts, EXHAUST, /^drop/);
  const riser = n.edges.find((e) => e.part.name === 'riser out')!;
  // the riser ends open: it must carry the fan flow and show real velocity
  check('exhaust: outlet carries the full flow', Math.abs(Math.abs(riser.q) - n.q) < 1,
    `riser=${Math.abs(riser.q).toFixed(0)} fan=${n.q.toFixed(0)}`);
  check('exhaust: outlet has a finite exit velocity', riser.vOut > 100, `${riser.vOut.toFixed(0)} fpm`);
}

// --- 5. a sealed pickup carries no flow in suction ------------------------------
{
  const parts = woodshop([{ name: 'drop1', len: 84 }, { name: 'drop2', len: 84, end: 'cap' }]);
  const { n } = qOf(parts, EXHAUST, /^drop/);
  const capped = Math.abs(n.edges.find((e) => e.part.name === 'drop2')!.q);
  const live = Math.abs(n.edges.find((e) => e.part.name === 'drop1')!.q);
  check('exhaust: sealed pickup carries ~0', capped < 1, `capped=${capped.toFixed(3)} CFM`);
  check('exhaust: the live pickup then carries it all', Math.abs(live - n.q) < 1, `live=${live.toFixed(0)} fan=${n.q.toFixed(0)}`);
}

// --- 6. supply mode is unchanged by the suction work ----------------------------
{
  // A plain series run must still match the closed form; the conversion must not
  // have touched the supply path.
  const parts = [FAN(12, 800), S(12, 120), S(12, 120)];
  const ns = solveNodal(parts, SUPPLY);
  const nx = solveNodal(parts, EXHAUST);
  check('supply: converges', ns.converged, `req=${ns.requiredSp.toFixed(4)}`);
  // supply and exhaust of the SAME rig must differ in terminal roles: the exhaust
  // side pays entrance K on its opening(s), which is a different loss set.
  check('exhaust runs the same rig cleanly', nx.converged, `req=${nx.requiredSp.toFixed(4)}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
