/**
 * Store / editing-path regressions for nested branches.
 *
 * The solver-side tests (test_nested, test_topology_edges) do not exercise the
 * editing layer at all: these cover the drag-and-drop, path addressing and
 * branch-target rules, which is where a nested model is easiest to corrupt.
 *
 * Run: npx tsx test_store.ts
 */
import { useStore, chainAt, findDeep, pathToPart } from './src/core/store';
import type { Part } from './src/core/types';

let pass = 0, fail = 0;
function check(name: string, cond: boolean, detail: string) {
  if (cond) { pass++; console.log(`PASS  ${name.padEnd(56)} ${detail}`); }
  else { fail++; console.log(`FAIL  ${name.padEnd(56)} ${detail}`); }
}

const S = (id: string, d: number, l: number, name = id): any =>
  ({ id, name, roll: 0, type: 'straight', diameter: d, length: l });
const T = (id: string, d: number, bd: number, branch: Part[] = [], extra: any = {}): any =>
  ({ id, name: id, roll: 0, type: 'tee', diameter: d, branchDiameter: bd, split: 0.5, branchLength: 24, branchAngle: 90, branchEnd: 'open', branch, ...extra });

function load(parts: Part[]) {
  useStore.getState().loadRun(parts, undefined, undefined, null);
  useStore.setState({ branchTarget: [] });
}

/** TeeA -> branch [8in, TeeB -> branch [sub4], tail] */
function nestedRig() {
  const teeB = T('TeeB', 5, 4, [S('sub4', 4, 36)]);
  const teeA = T('TeeA', 12, 8, [S('b8', 8, 96), teeB, S('tail5', 5, 24)]);
  return [S('fan', 12, 12, 'Blower'), S('trunk', 12, 240), teeA, S('disch', 8, 48)];
}

// ---- 1. a junction cannot be dropped into its own subtree ------------------
// This was destructive: the guard compared relative paths to absolute ones, so
// the move was allowed, the junction was removed and the re-insert silently
// failed (setChainAt could no longer find the destination) -> subtree deleted.
{
  load(nestedRig());
  useStore.getState().moveToBranch(['TeeA'], 'TeeB', ['TeeA', 'TeeB']);
  const parts = useStore.getState().parts;
  const teeA = findDeep(parts, 'TeeA');
  check('junction not lost when dropped into own branch', !!findDeep(parts, 'TeeB'), findDeep(parts, 'TeeB') ? 'TeeB survives' : 'TeeB DELETED');
  check('sub-branch of dropped junction also survives', !!findDeep(parts, 'sub4'), findDeep(parts, 'sub4') ? 'sub4 survives' : 'sub4 DELETED');
  check('TeeB still lives under TeeA', !!teeA && ((teeA as any).branch ?? []).some((b: any) => b.id === 'TeeB'), 'structure intact');
}

// ---- 2. a junction cannot be moved into a deeper descendant ----------------
{
  const teeC = T('TeeC', 4, 3, []);
  const teeB = T('TeeB', 5, 4, [teeC]);
  const teeA = T('TeeA', 12, 8, [teeB]);
  load([S('fan', 12, 12, 'Blower'), S('trunk', 12, 240), teeA, S('disch', 8, 48)]);
  useStore.getState().moveToBranch(['TeeA'], 'TeeB', ['TeeA', 'TeeB', 'TeeC']);
  check('deeper descendant drop refused too', !!findDeep(useStore.getState().parts, 'TeeB'), 'TeeB survives');
}

// ---- 3. legitimate moves still work ---------------------------------------
{
  load(nestedRig());
  // move the 8in takeoff from TeeA's branch into TeeB's sub-branch
  useStore.getState().moveToBranch(['TeeA'], 'b8', ['TeeA', 'TeeB']);
  const sub = chainAt(useStore.getState().parts, ['TeeA', 'TeeB'])!;
  check('valid branch-to-branch move works', sub.some((p) => p.id === 'b8'), sub.map((p) => p.name).join(','));
}

// ---- 4. nested branch targeting addresses the full path -------------------
{
  load(nestedRig());
  useStore.getState().setBranchTargetByPath(['TeeA', 'TeeB']);
  const target = useStore.getState().branchTarget;
  check('targeting nested tee keeps full path', target.join('/') === 'TeeA/TeeB', `[${target.join('/')}]`);
  // adding must land in the DEEPEST branch, not a one-element path on the trunk
  useStore.getState().addBranchPart(target, 'straight');
  const sub = chainAt(useStore.getState().parts, ['TeeA', 'TeeB'])!;
  check('add goes into the nested branch', sub.length === 2, `sub-branch now ${sub.length} parts`);
}

// ---- 5. stale target is cleared when its junction is deleted ---------------
{
  load(nestedRig());
  useStore.getState().setBranchTargetByPath(['TeeA', 'TeeB']);
  useStore.getState().removeBranchPart(['TeeA'], 'TeeB');
  const target = useStore.getState().branchTarget;
  check('deleting the targeted junction clears the target', target.length === 0, `[${target.join('/')}]`);
  // and adding still works (falls back to the trunk) rather than silently no-op
  const before = useStore.getState().parts.length;
  useStore.getState().add('straight');
  check('add still works after target invalidation', useStore.getState().parts.length === before + 1, 'added to trunk');
}

// ---- 6. branch edits actually persist (Inspector uses updateBranchPart) ----
{
  load(nestedRig());
  useStore.getState().updateBranchPart(['TeeA', 'TeeB'], 'sub4', { diameter: 3 } as any);
  const sub = chainAt(useStore.getState().parts, ['TeeA', 'TeeB'])!.find((p) => p.id === 'sub4')!;
  check('branch fitting edit persists', (sub as any).diameter === 3, `diameter=${(sub as any).diameter}`);
}

// ---- 7. pathToPart round-trips a nested address ---------------------------
{
  load(nestedRig());
  const addr = pathToPart(useStore.getState().parts, 'sub4');
  check('pathToPart resolves a nested fitting', !!addr && addr.path.join('/') === 'TeeA/TeeB', addr ? `[${addr.path.join('/')}]#${addr.index}` : 'null');
}

// ---- 8. cone resize keeps the destination bore ---------------------------
{
  const cone: any = { id: 'cone1', name: 'cone', roll: 0, type: 'cone', diameterIn: 12, diameterOut: 8, length: 12 };
  const teeB = T('TeeB', 6, 4, []);
  const teeA = T('TeeA', 12, 8, [cone, teeB]);
  load([S('fan', 12, 12, 'Blower'), S('trunk', 12, 240), teeA, S('disch', 8, 48)]);
  // move the cone into TeeB's branch, whose bore is 4"
  useStore.getState().moveToBranch(['TeeA'], 'cone1', ['TeeA', 'TeeB']);
  const moved: any = findDeep(useStore.getState().parts, 'cone1')!;
  check('moved cone inlet matches destination bore', moved.diameterIn === 4, `${moved.diameterIn}->${moved.diameterOut}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
