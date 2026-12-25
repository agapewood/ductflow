/**
 * Side-based placement — "add to intake" / "add to output" for EVERY fitting.
 *
 * The owner's rule: rather than appending and then dragging a junction up the tree,
 * you say which SIDE of the system the fitting belongs to and it lands there:
 *   - intake    -> upstream of the source (the end of the suction run nearest the fan)
 *   - discharge -> downstream of the source
 * This suite pins that for every fitting type, so a tee/wye can never silently land
 * on the wrong side again.
 *
 * Run: npx tsx test_side_placement.ts
 */
import { useStore } from './src/core/store';
import { isSource } from './src/core/types';
import type { Part, PartType } from './src/core/types';

let pass = 0, fail = 0;
function check(name: string, cond: boolean, detail: string) {
  if (cond) { pass++; console.log(`PASS  ${name.padEnd(56)} ${detail}`); }
  else { fail++; console.log(`FAIL  ${name.padEnd(56)} ${detail}`); }
}

const S = (id: string, d: number, l: number): Part =>
  ({ id, name: id, roll: 0, type: 'straight', diameter: d, length: l } as Part);
const FAN = (id: string): Part =>
  ({ id, name: id, roll: 0, type: 'centrifugal', diameter: 12, mode: 'cfm', cfm: 800, maxCfm: 1600, maxSp: 4 } as Part);

/** a rig with duct on BOTH sides of the blower: in -> fan -> out */
function rig(): Part[] {
  return [S('lead', 12, 24), S('preFan', 12, 24), FAN('fan'), S('postFan', 12, 24), S('tail', 12, 24)];
}

const TYPES: PartType[] = ['straight', 'elbow', 'cone', 'tee', 'wye', 'damper', 'cap'];
const srcIdx = (parts: Part[]) => parts.findIndex((p) => isSource(p));

for (const side of ['intake', 'discharge'] as const) {
  for (const type of TYPES) {
    // fresh store per case
    useStore.getState().loadRun(rig(), {}, '+x', null);
    useStore.setState({ selectedId: null, branchTarget: [] });
    const before = useStore.getState().parts.map((p) => p.id);
    useStore.getState().addToSide(side, type);
    const after = useStore.getState().parts;
    const ids = after.map((p) => p.id);
    const added = ids.filter((id) => !before.includes(id));
    const addedIdx = ids.indexOf(added[0]);
    const fanIdx = srcIdx(after);
    const okSide =
      side === 'intake' ? addedIdx < fanIdx : addedIdx > fanIdx;
    check(
      `${type} -> ${side} lands on the right side`,
      added.length === 1 && okSide,
      `at index ${addedIdx}, fan at ${fanIdx} (n=${after.length})`
    );
    // exactly one source in the run afterwards
    check(
      `${type} -> ${side} keeps a single source`,
      after.filter((p) => isSource(p)).length === 1,
      `sources=${after.filter((p) => isSource(p)).length}`
    );
  }
}

// intake add goes immediately BEFORE the fan (end of the suction run), not at the
// very start — so it connects to the duct that already feeds the blower.
{
  useStore.getState().loadRun(rig(), {}, '+x', null);
  useStore.setState({ selectedId: null, branchTarget: [] });
  useStore.getState().addToSide('intake', 'tee');
  const parts = useStore.getState().parts;
  const fanIdx = srcIdx(parts);
  const added = parts[fanIdx - 1];
  check('intake add sits immediately before the fan', added.type === 'tee',
    `[${parts.map((p) => p.name).join(' > ')}]`);
}

// discharge add appends at the far (open) end of the discharge run.
{
  useStore.getState().loadRun(rig(), {}, '+x', null);
  useStore.setState({ selectedId: null, branchTarget: [] });
  useStore.getState().addToSide('discharge', 'tee');
  const parts = useStore.getState().parts;
  check('discharge add sits at the far discharge end',
    parts[parts.length - 1].type === 'tee',
    `[${parts.map((p) => p.name).join(' > ')}]`);
}

// a run with NO source yet: intake prepends, discharge appends, both allowed once
// there is at least one part.
{
  useStore.getState().loadRun([FAN('fan'), S('tail', 12, 24)], {}, '+x', null);
  useStore.setState({ selectedId: null, branchTarget: [] });
  useStore.getState().addToSide('intake', 'tee');
  const parts = useStore.getState().parts;
  check('fan-first run: intake add goes before the fan', parts[0].type === 'tee',
    `[${parts.map((p) => p.name).join(' > ')}]`);
}

// inside a branch target, side placement still routes into that branch (nested tee)
{
  useStore.getState().loadRun([
    S('lead', 12, 24),
    { id: 'tee', name: 'Tee 1', roll: 0, type: 'tee', diameter: 12, branchDiameter: 6, split: 0.4, branchLength: 18, branchAngle: 90, branchEnd: 'open', branch: [S('br', 6, 24)] } as Part,
    FAN('fan'),
    S('tail', 12, 24),
  ], {}, '+x', null);
  useStore.setState({ selectedId: null, branchTarget: ['tee'] });
  useStore.getState().addToSide('discharge', 'wye');
  const parts = useStore.getState().parts;
  const tee = parts.find((p) => p.id === 'tee') as any;
  check('add while targeting a branch lands inside that branch',
    tee.branch.length === 2 && tee.branch[1].type === 'wye',
    `branch has ${tee.branch.length} parts`);
  useStore.setState({ branchTarget: [] });
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
