/**
 * Branch geometry regression.
 *
 * The viewport used to advance a branch cursor along ONE fixed direction by each
 * fitting's axial length. An elbow inside a branch was therefore drawn as a
 * straight section and the next fitting jumped forward — the geometry detached at
 * every bend. (Owner report 2026-12-24: "as soon as you add elbows and things to
 * a Y".)
 *
 * The fix walks a branch with a carried frame, using each fitting's own
 * endPos/endQuat. These checks pin the frame maths (the same maths the viewport
 * uses) so a regression is caught without a browser.
 *
 * Run: npx tsx test_geometry.ts
 */
import * as THREE from 'three';
import { localShape } from './src/core/network';

let pass = 0, fail = 0;
function check(name: string, cond: boolean, detail: string) {
  if (cond) { pass++; console.log(`PASS  ${name.padEnd(56)} ${detail}`); }
  else { fail++; console.log(`FAIL  ${name.padEnd(56)} ${detail}`); }
}

const P = (o: any) => ({ id: o.id ?? o.name, name: o.name, roll: 0, ...o });

/** the frame walk used by drawBranchChain in the viewport */
function walk(chain: any[]) {
  let at = new THREE.Vector3();
  let quat = new THREE.Quaternion();
  const dirs: THREE.Vector3[] = [];
  const starts: THREE.Vector3[] = [];
  for (const bp of chain) {
    const shp = localShape(bp);
    dirs.push(new THREE.Vector3(1, 0, 0).applyQuaternion(quat).clone());
    starts.push(at.clone());
    at = at.clone().add(shp.endPos.clone().applyQuaternion(quat));
    quat = quat.clone().multiply(shp.endQuat);
  }
  return { end: at, dirs, starts, endDir: new THREE.Vector3(1, 0, 0).applyQuaternion(quat) };
}

// ---- 1. an elbow turns the run -------------------------------------------------
{
  const r = walk([
    P({ type: 'straight', name: 'a', diameter: 6, length: 24 }),
    P({ type: 'elbow', name: 'e', diameter: 6, angle: 90, kind: 'sweep', insideRadius: 6 }),
    P({ type: 'straight', name: 'b', diameter: 6, length: 36 }),
  ]);
  check('outlet turned 90 deg after a sweep elbow',
    Math.abs(r.endDir.x) < 0.01 && Math.abs(r.endDir.y) > 0.99,
    `dir=(${r.endDir.toArray().map((n) => n.toFixed(2)).join(', ')})`);
  // a straight march would end at (sum of lengths, 0); the bend must not
  const straightEnd = new THREE.Vector3(24 + 36 + 6 * Math.PI / 2, 0, 0);
  check('end differs from a straight-line march', straightEnd.distanceTo(r.end) > 1,
    `${straightEnd.distanceTo(r.end).toFixed(2)} in apart`);
}

// ---- 2. fittings stay contiguous (no gaps between rings) ----------------------
{
  const r = walk([
    P({ type: 'straight', name: 'a', diameter: 6, length: 30 }),
    P({ type: 'elbow', name: 'e', diameter: 6, angle: 45, kind: 'sweep', insideRadius: 5 }),
    P({ type: 'straight', name: 'b', diameter: 6, length: 30 }),
  ]);
  // each fitting's start must equal the previous fitting's end
  const lengths = [30, null, 30];
  void lengths;
  check('second fitting starts where the first ended',
    r.starts[1].distanceTo(new THREE.Vector3(30, 0, 0)) < 1e-6,
    r.starts[1].toArray().map((n) => n.toFixed(3)).join(','));
  check('third fitting starts at the elbow outlet (not the elbow inlet)',
    r.starts[2].distanceTo(r.starts[1]) > 1, `moved ${r.starts[2].distanceTo(r.starts[1]).toFixed(1)} in`);
}

// ---- 3. a cone's end frame keeps the axis, so downstream stays aligned --------
{
  const r = walk([
    P({ type: 'cone', name: 'c', diameterIn: 6, diameterOut: 12, length: 12 }),
    P({ type: 'straight', name: 'b', diameter: 12, length: 24 }),
  ]);
  check('cone does not rotate the following fitting', r.endDir.x > 0.999,
    `dir.x=${r.endDir.x.toFixed(3)}`);
}

// ---- 4. two elbows compose to 180 deg -----------------------------------------
{
  const r = walk([
    P({ type: 'elbow', name: 'e1', diameter: 6, angle: 90, kind: 'sweep', insideRadius: 6 }),
    P({ type: 'elbow', name: 'e2', diameter: 6, angle: 90, kind: 'sweep', insideRadius: 6 }),
  ]);
  check('two 90 deg elbows compose to 180 deg', r.endDir.x < -0.99,
    `dir.x=${r.endDir.x.toFixed(3)}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
