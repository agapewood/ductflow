import * as THREE from 'three';
import type { Ring } from '../core/network';

/** Blue -> cyan -> green -> yellow -> red pressure ramp */
const STOPS: Array<[number, number, number]> = [
  [0.16, 0.38, 1.0],
  [0.09, 0.76, 0.85],
  [0.22, 0.83, 0.33],
  [1.0, 0.82, 0.25],
  [1.0, 0.3, 0.3],
];

export function pressureColor(t: number): THREE.Color {
  const x = Math.max(0, Math.min(1, t)) * (STOPS.length - 1);
  const i = Math.min(STOPS.length - 2, Math.floor(x));
  const f = x - i;
  const a = STOPS[i];
  const b = STOPS[i + 1];
  return new THREE.Color(
    a[0] + (b[0] - a[0]) * f,
    a[1] + (b[1] - a[1]) * f,
    a[2] + (b[2] - a[2]) * f
  );
}

/**
 * Allocation-free pressure ramp: writes r,g,b into a caller-owned array at `o`.
 * Used by the particle animation loop, which recolours ~850 points every frame
 * and must not allocate a THREE.Color each time.
 */
export function pressureRGB(t: number, out: Float32Array, o: number): void {
  const x = Math.max(0, Math.min(1, t)) * (STOPS.length - 1);
  const i = Math.min(STOPS.length - 2, Math.floor(x));
  const f = x - i;
  const a = STOPS[i];
  const b = STOPS[i + 1];
  out[o] = a[0] + (b[0] - a[0]) * f;
  out[o + 1] = a[1] + (b[1] - a[1]) * f;
  out[o + 2] = a[2] + (b[2] - a[2]) * f;
}

export function cssRamp(t: number): string {
  const c = pressureColor(t);
  return `rgb(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)})`;
}

/**
 * Sweep a circular section along a polyline with parallel-transport frames.
 * At a sharp corner the ring is placed on the bisector plane, which produces a
 * correct miter joint instead of a rounded fillet.
 */
export function sweepGeometry(
  rings: Ring[],
  radialSegments: number,
  colorAt: (v: number) => THREE.Color
): THREE.BufferGeometry {
  const n = rings.length;
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const tangents: THREE.Vector3[] = [];
  for (let i = 0; i < n; i++) {
    const t = new THREE.Vector3();
    if (i === 0) t.subVectors(rings[1].p, rings[0].p);
    else if (i === n - 1) t.subVectors(rings[n - 1].p, rings[n - 2].p);
    else {
      t.subVectors(rings[i].p, rings[i - 1].p).normalize();
      t.add(new THREE.Vector3().subVectors(rings[i + 1].p, rings[i].p).normalize());
    }
    if (t.lengthSq() < 1e-9) t.set(1, 0, 0);
    tangents.push(t.normalize());
  }

  const normalsArr: THREE.Vector3[] = [];
  let nrm = new THREE.Vector3(0, 1, 0);
  if (Math.abs(nrm.dot(tangents[0])) > 0.9) nrm.set(1, 0, 0);
  nrm.sub(tangents[0].clone().multiplyScalar(nrm.dot(tangents[0]))).normalize();
  normalsArr.push(nrm.clone());
  for (let i = 1; i < n; i++) {
    const q = new THREE.Quaternion().setFromUnitVectors(tangents[i - 1], tangents[i]);
    nrm.applyQuaternion(q);
    nrm.sub(tangents[i].clone().multiplyScalar(nrm.dot(tangents[i]))).normalize();
    normalsArr.push(nrm.clone());
  }

  const cum: number[] = [0];
  for (let i = 1; i < n; i++) cum.push(cum[i - 1] + rings[i].p.distanceTo(rings[i - 1].p));
  const total = Math.max(1e-6, cum[n - 1]);

  for (let i = 0; i < n; i++) {
    const N = normalsArr[i];
    const B = new THREE.Vector3().crossVectors(tangents[i], N).normalize();
    const v = cum[i] / total;
    const c = colorAt(v);
    for (let j = 0; j <= radialSegments; j++) {
      const a = (j / radialSegments) * Math.PI * 2;
      const dir = new THREE.Vector3()
        .addScaledVector(N, Math.cos(a))
        .addScaledVector(B, Math.sin(a))
        .normalize();
      const p = rings[i].p.clone().addScaledVector(dir, rings[i].r);
      positions.push(p.x, p.y, p.z);
      normals.push(dir.x, dir.y, dir.z);
      colors.push(c.r, c.g, c.b);
      uvs.push(j / radialSegments, v);
    }
  }

  const row = radialSegments + 1;
  for (let i = 0; i < n - 1; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * row + j;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}
