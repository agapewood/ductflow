import * as THREE from 'three';
import type { AxisDir, BendDir, CapPart, ConePart, DamperPart, ElbowPart, Part, Rotation3, StraightPart, TeePart, WyePart } from './types';
import { AXIS_DIRS, normalizeBend } from './types';
import { deg2rad } from './fittings';

export interface Ring {
  p: THREE.Vector3;
  r: number;
}

export interface LocalShape {
  rings: Ring[];
  endPos: THREE.Vector3;
  endQuat: THREE.Quaternion;
  /** axial length of the fitting (centerline) */
  lengthIn: number;
  dIn: number;
  dOut: number;
}

const V = (x: number, y: number, z = 0) => new THREE.Vector3(x, y, z);

export function sourceBodyLength(part: Part): number {
  switch (part.type) {
    case 'axial':
      return Math.max(6, part.diameter * 0.8);
    case 'centrifugal':
      return Math.max(8, part.diameter * 0.9);
    case 'pressure':
      return Math.max(4, part.diameter * 0.35);
    default:
      return 0;
  }
}

export function localShape(part: Part): LocalShape {
  switch (part.type) {
    case 'straight': {
      const s = part as StraightPart;
      const r = s.diameter / 2;
      return {
        rings: [
          { p: V(0, 0), r },
          { p: V(s.length, 0), r },
        ],
        endPos: V(s.length, 0),
        endQuat: new THREE.Quaternion(),
        lengthIn: s.length,
        dIn: s.diameter,
        dOut: s.diameter,
      };
    }
    case 'cone': {
      const c = part as ConePart;
      return {
        rings: [
          { p: V(0, 0), r: c.diameterIn / 2 },
          { p: V(Math.max(0.5, c.length), 0), r: c.diameterOut / 2 },
        ],
        endPos: V(Math.max(0.5, c.length), 0),
        endQuat: new THREE.Quaternion(),
        lengthIn: c.length,
        dIn: c.diameterIn,
        dOut: c.diameterOut,
      };
    }
    case 'tee': {
      const t = part as TeePart;
      const len = Math.max(4, t.diameter * 1.2);
      const r = t.diameter / 2;
      return {
        rings: [
          { p: V(0, 0), r },
          { p: V(len, 0), r },
        ],
        endPos: V(len, 0),
        endQuat: new THREE.Quaternion(),
        lengthIn: len,
        dIn: t.diameter,
        dOut: t.diameter,
      };
    }
    case 'wye': {
      const w = part as WyePart;
      const len = Math.max(4, w.diameter * 1.2);
      const r = w.diameter / 2;
      return {
        rings: [
          { p: V(0, 0), r },
          { p: V(len, 0), r },
        ],
        endPos: V(len, 0),
        endQuat: new THREE.Quaternion(),
        lengthIn: len,
        dIn: w.diameter,
        dOut: w.diameter,
      };
    }
    case 'damper': {
      const dm = part as DamperPart;
      const len = Math.max(2, dm.diameter * 0.35 + dm.deadSpace);
      const r = dm.diameter / 2;
      return {
        rings: [
          { p: V(0, 0), r },
          { p: V(len, 0), r },
        ],
        endPos: V(len, 0),
        endQuat: new THREE.Quaternion(),
        lengthIn: len,
        dIn: dm.diameter,
        dOut: dm.diameter,
      };
    }
    case 'cap': {
      const cp = part as CapPart;
      const len = Math.max(1, cp.diameter * 0.25);
      const r = cp.diameter / 2;
      return {
        rings: [
          { p: V(0, 0), r },
          { p: V(len, 0), r },
        ],
        endPos: V(len, 0),
        endQuat: new THREE.Quaternion(),
        lengthIn: len,
        dIn: cp.diameter,
        dOut: cp.diameter,
      };
    }
    case 'elbow': {
      const e = part as ElbowPart;
      const theta = deg2rad(Math.max(1, Math.min(180, e.angle)));
      const r = e.diameter / 2;
      if (e.kind === 'sharp') {
        const leg = Math.max(1, r);
        const corner = V(leg, 0);
        const end = V(leg + leg * Math.cos(theta), leg * Math.sin(theta));
        return {
          rings: [
            { p: V(0, 0), r },
            { p: corner, r },
            { p: end, r },
          ],
          endPos: end,
          endQuat: new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), theta),
          lengthIn: 2 * leg,
          dIn: e.diameter,
          dOut: e.diameter,
        };
      }
      const R = Math.max(0.5, e.insideRadius + r);
      const segs = Math.max(6, Math.ceil((e.angle / 4)));
      const rings: Ring[] = [];
      for (let i = 0; i <= segs; i++) {
        const phi = (theta * i) / segs;
        rings.push({ p: V(R * Math.sin(phi), R * (1 - Math.cos(phi))), r });
      }
      return {
        rings,
        endPos: V(R * Math.sin(theta), R * (1 - Math.cos(theta))),
        endQuat: new THREE.Quaternion().setFromAxisAngle(V(0, 0, 1), theta),
        lengthIn: R * theta,
        dIn: e.diameter,
        dOut: e.diameter,
      };
    }
    default: {
      const len = sourceBodyLength(part);
      const d = (part as any).diameter as number;
      return {
        rings: [
          { p: V(0, 0), r: d / 2 },
          { p: V(len, 0), r: d / 2 },
        ],
        endPos: V(len, 0),
        endQuat: new THREE.Quaternion(),
        lengthIn: len,
        dIn: d,
        dOut: d,
      };
    }
  }
}

export interface PlacedPart {
  index: number;
  part: Part;
  shape: LocalShape;
  matrix: THREE.Matrix4;
  endMatrix: THREE.Matrix4;
  start: THREE.Vector3;
  end: THREE.Vector3;
  dIn: number;
  dOut: number;
  /** rotation actually applied about the incoming centerline, degrees */
  rollDeg: number;
  /** world direction of the incoming flow at this part */
  inDir: THREE.Vector3;
  /** world axes that are (nearly) parallel to the incoming flow */
  parallelAxes: AxisDir[];
}

export const AXIS_VECTORS: Record<AxisDir, THREE.Vector3> = {
  '+x': new THREE.Vector3(1, 0, 0),
  '-x': new THREE.Vector3(-1, 0, 0),
  '+y': new THREE.Vector3(0, 1, 0),
  '-y': new THREE.Vector3(0, -1, 0),
  '+z': new THREE.Vector3(0, 0, 1),
  '-z': new THREE.Vector3(0, 0, -1),
};

/**
 * Roll (degrees about the incoming centerline) that makes the elbow bend
 * toward a fixed world axis.
 *
 * The bend direction after the roll is quat * RotX(r) * (0,1,0). We want that
 * to equal the world target projected perpendicular to the incoming tangent, so
 *   RotX(r) * (0,1,0) = quat^-1 * d   =>   r = atan2(local.z, local.y)
 */
function rollForWorldBend(quat: THREE.Quaternion, bend: AxisDir): number {
  const tangent = new THREE.Vector3(1, 0, 0).applyQuaternion(quat).normalize();
  const target = AXIS_VECTORS[bend].clone();
  let d = target.clone().sub(tangent.clone().multiplyScalar(target.dot(tangent)));
  if (d.lengthSq() < 1e-6) {
    // tangent is parallel to the requested axis — fall back to another axis
    const alt = Math.abs(tangent.y) > 0.9 ? AXIS_VECTORS['+z'] : AXIS_VECTORS['+y'];
    d = alt.clone().sub(tangent.clone().multiplyScalar(alt.dot(tangent)));
  }
  d.normalize();
  const local = d.applyQuaternion(quat.clone().invert());
  return (Math.atan2(local.z, local.y) * 180) / Math.PI;
}

/**
 * Place the chain forward from the open inlet.
 *
 * Each fitting is generated from its inlet frame, so joints are connected by
 * construction. A fitting's own locals determine its shape:
 *   - an elbow's intrinsic `angle` (about local Z) turns the flow,
 *   - a tee/wye's branch geometry is a separate leg off its junction,
 *   - `rotation` (local Rx/Ry/Rz) is applied at the inlet, AFTER the intrinsic
 *     shape, so you can spin/orient any fitting about the joint without ever
 *     detaching it. The downstream run is rebuilt from the resulting outlet
 *     frame, so it always follows.
 *
 * `startDir` orients the whole run (the open inlet faces this world axis).
 */
export function placeParts(
  parts: Part[],
  startDir: AxisDir = '+x',
  _anchorIndex = 0
): PlacedPart[] {
  const n = parts.length;
  if (n === 0) return [];
  const shapes = parts.map(localShape);
  const one = new THREE.Vector3(1, 1, 1);
  const X = new THREE.Vector3(1, 0, 0);

  const startQ = new THREE.Quaternion().setFromUnitVectors(
    X,
    AXIS_VECTORS[startDir].clone().normalize()
  );

  const inlet: THREE.Matrix4[] = new Array(n);
  const rolls: number[] = new Array(n).fill(0);

  /** Local rotation matrix about the inlet frame (Rx then Ry then Rz). */
  const rotM = (r?: Rotation3) => {
    const m = new THREE.Matrix4();
    if (!r) return m;
    const q = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(deg2rad(r.x || 0), deg2rad(r.y || 0), deg2rad(r.z || 0), 'XYZ')
    );
    return m.makeRotationFromQuaternion(q);
  };

  /**
   * Inlet->outlet local transform for one fitting: its intrinsic shape, with the
   * user rotation applied at the inlet (before the shape). For an elbow with a
   * world reference bend we solve the roll so the bend points along that axis.
   */
  const localFor = (i: number, inletQuat: THREE.Quaternion) => {
    const part = parts[i];
    const shapeM = new THREE.Matrix4().compose(shapes[i].endPos, shapes[i].endQuat, one);

    // intrinsic roll for elbows with a world bend target (keeps existing feel)
    let intrinsicRoll = 0;
    if (part.type === 'elbow') {
      const bend = normalizeBend(part.bend);
      if (bend !== 'free') {
        intrinsicRoll = rollForWorldBend(inletQuat, bend);
        rolls[i] = intrinsicRoll;
      } else {
        intrinsicRoll = part.roll || 0;
        rolls[i] = intrinsicRoll;
      }
    } else {
      rolls[i] = part.roll || 0;
    }

    const rollM = new THREE.Matrix4().compose(
      new THREE.Vector3(),
      new THREE.Quaternion().setFromAxisAngle(X, deg2rad(intrinsicRoll)),
      one
    );
    const userRot = rotM(part.rotation);
    // outlet = inlet * userRot * roll * shape
    return userRot.multiply(rollM).multiply(shapeM);
  };

  // open inlet frame
  inlet[0] = new THREE.Matrix4().compose(new THREE.Vector3(), startQ, one);

  // forward placement: every downstream frame is the previous inlet * its local
  for (let i = 1; i < n; i++) {
    const prevQuat = new THREE.Quaternion().setFromRotationMatrix(inlet[i - 1]);
    const local = localFor(i - 1, prevQuat);
    inlet[i] = inlet[i - 1].clone().multiply(local);
  }
  // ensure the last fitting's roll is computed (its localFor is not used above)
  {
    const lastQuat = new THREE.Quaternion().setFromRotationMatrix(inlet[n - 1]);
    localFor(n - 1, lastQuat);
  }

  return parts.map((part, i) => {
    const shape = shapes[i];
    const inletM = i === 0
      ? new THREE.Matrix4().compose(new THREE.Vector3(), startQ, one)
      : inlet[i];
    const intrinsicRoll = rolls[i] || 0;
    const rollPart = new THREE.Matrix4().compose(
      new THREE.Vector3(),
      new THREE.Quaternion().setFromAxisAngle(X, deg2rad(intrinsicRoll)),
      one
    );
    const userRot = rotM(part.rotation);
    const shapeM = new THREE.Matrix4().compose(shape.endPos, shape.endQuat, one);
    const matrix = inletM.clone().multiply(userRot).multiply(rollPart);
    const endMatrix = matrix.clone().multiply(shapeM);
    const start = new THREE.Vector3().setFromMatrixPosition(matrix);
    const end = new THREE.Vector3().setFromMatrixPosition(endMatrix);
    const inDir = new THREE.Vector3(1, 0, 0).applyQuaternion(
      new THREE.Quaternion().setFromRotationMatrix(inletM)
    );
    const parallelAxes = AXIS_DIRS.filter(
      (d) => Math.abs(AXIS_VECTORS[d].dot(inDir)) > 0.95
    );
    return {
      index: i,
      part,
      shape,
      matrix,
      endMatrix,
      start,
      end,
      dIn: shape.dIn,
      dOut: shape.dOut,
      rollDeg: intrinsicRoll,
      inDir,
      parallelAxes,
    };
  });
}

/** World-space centerline polyline of the whole run */
export function chainPolyline(placed: PlacedPart[]): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  placed.forEach((p, i) => {
    p.shape.rings.forEach((ring, j) => {
      if (i > 0 && j === 0) return; // shared with previous end
      pts.push(ring.p.clone().applyMatrix4(p.matrix));
    });
  });
  return pts;
}

export function chainLength(placed: PlacedPart[]): number {
  return placed.reduce((s, p) => s + p.shape.lengthIn, 0);
}

export function defaultPart(
  type: Part['type'],
  upstreamDiameter: number,
  id: string,
  name: string
): Part {
  const d = Math.max(3, Math.round(upstreamDiameter * 2) / 2);
  const base = { id, name, roll: 0 };
  switch (type) {
    case 'straight':
      return { ...base, type: 'straight', diameter: d, length: 24 };
    case 'elbow':
      return { ...base, type: 'elbow', diameter: d, angle: 90, kind: 'sweep', insideRadius: d, bend: '+y' };
    case 'cone':
      return {
        ...base,
        type: 'cone',
        diameterIn: d,
        diameterOut: Math.max(3, Math.round(d * 0.66 * 2) / 2),
        length: 12,
      };
    case 'tee':
      return {
        ...base,
        type: 'tee',
        diameter: d,
        branchDiameter: Math.max(3, Math.round(d * 0.6 * 2) / 2),
        split: 0.4,
        branchLength: 18,
        branchAngle: 90,
      };
    case 'wye':
      return {
        ...base,
        type: 'wye',
        diameter: d,
        branchDiameter: Math.max(3, Math.round(d * 0.6 * 2) / 2),
        split: 0.4,
        branchLength: 18,
        branchAngle: 45,
      };
    case 'damper':
      return { ...base, type: 'damper', diameter: d, closed: 0.3, deadSpace: 4 };
    case 'cap':
      return { ...base, type: 'cap', diameter: d, holeDiameter: 0 };
    case 'axial':
      return { ...base, type: 'axial', diameter: d, mode: 'cfm', cfm: 800, maxCfm: 1200, maxSp: 2 };
    case 'centrifugal':
      return { ...base, type: 'centrifugal', diameter: d, mode: 'cfm', cfm: 800, maxCfm: 1600, maxSp: 4 };
    case 'pressure':
      return { ...base, type: 'pressure', diameter: d, pressure: 1 };
  }
}
