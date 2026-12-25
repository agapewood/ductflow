import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { PlacedPart } from '../core/network';
import { localShape } from '../core/network';
import type { SolveResult } from '../core/solver';
import { pressureColor, pressureRGB, sweepGeometry } from './sweep';

interface Props {
  placed: PlacedPart[];
  result: SolveResult;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  fitSignal: number;
}

const METAL = () =>
  new THREE.MeshStandardMaterial({ color: 0x8fa6bd, metalness: 0.85, roughness: 0.32 });
const DARK = () =>
  new THREE.MeshStandardMaterial({ color: 0x1d2733, metalness: 0.7, roughness: 0.5 });

/**
 * Draw a tee/wye that lives INSIDE a branch, recursively, so nested branches are
 * rendered instead of being flattened into the parent tube. `matrix` places the
 * nested tee's inlet in world space; `axis` is the world direction of its flow.
 */
function drawNestedBranch(
  tee: any,
  at: THREE.Vector3,
  frame: THREE.Quaternion,
  matrix: THREE.Matrix4,
  group: THREE.Group,
  record: (
    m: THREE.Matrix4,
    pts: { p: THREE.Vector3; frac: number }[],
    q: number,
    bore: number,
    spIn: number,
    spOut: number
  ) => void,
  norm: (x: number) => number,
  branchEdges: { partId: string; ownerId: string; leg: string; q: number; spIn: number; spOut: number }[]
) {
  const ang = ((Math.max(5, Math.min(90, tee.branchAngle ?? 90))) * Math.PI) / 180;
  // a flip mirrors the leg to the other side of the run; the angle (and so the
  // loss coefficient) is untouched
  const flip = tee.branchFlip ? -1 : 1;
  const bd = tee.branchDiameter ?? tee.diameter ?? 6;
  const R = (tee.diameter ?? 8) / 2;
  // `at` is the nested tee's inlet, ALREADY in the parent tee's local space, and
  // `frame` is the nested tee's orientation in that same local space. Building
  // here (rather than in world space) matches how a top-level tee is drawn and
  // lets the parent group's matrix carry the whole nested chain.
  const localDir = new THREE.Vector3(Math.cos(ang), flip * Math.sin(ang), 0).normalize();
  const dir = localDir.clone().applyQuaternion(frame).normalize();
  const base = at.clone().addScaledVector(dir, R * 0.6);
  const xToDir = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
  const brParts: any[] = tee.branch ?? [];
  if (brParts.length === 0) {
    // bare stub: straight out to its declared length
    const stubLen = Math.max(6, tee.branchLength ?? 18);
    const legNested = branchEdges.find((e) => e.ownerId === tee.id && e.leg === 'branch');
    const stubSp = legNested ? (legNested.spIn + legNested.spOut) / 2 : 0;
    const stir = new THREE.Mesh(
      new THREE.CylinderGeometry(bd / 2, bd / 2, stubLen, 24, 1, true),
      new THREE.MeshStandardMaterial({ color: pressureColor(norm(stubSp)), metalness: 0.12, roughness: 0.55, side: THREE.DoubleSide })
    );
    stir.position.copy(base.clone().addScaledVector(dir, stubLen / 2));
    stir.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    // the bare stub IS this junction's branch leg — selecting it selects the tee
    stir.userData.partId = tee.id;
    group.add(stir);
    const leg = branchEdges.find((e) => e.ownerId === tee.id && e.leg === 'branch');
    record(
      matrix,
      [{ p: base.clone(), frac: 0 }, { p: base.clone().addScaledVector(dir, stubLen), frac: 1 }],
      leg?.q ?? 0,
      bd,
      leg?.spIn ?? stubSp,
      leg?.spOut ?? stubSp
    );
    return;
  }
  // real chain: walk with a carried frame so elbows inside a nested branch turn too
  const walked = drawBranchChain(brParts, base.clone(), xToDir, group, {
    norm,
    segs: 24,
    pressureOf: (partId) => {
      const sol = branchEdges.find((e) => e.partId === partId);
      return sol ? { s0: sol.spIn, s1: sol.spOut } : null;
    },
    onJunction: (nested, at, quat) => {
      drawNestedBranch(nested, at.clone(), quat.clone(), matrix, group, record, norm, branchEdges);
    },
  });
  const leg = branchEdges.find((e) => e.ownerId === tee.id && e.leg === 'branch');
  record(matrix, walked.pts, leg?.q ?? 0, walked.lastBore, leg?.spIn ?? walked.spIn, leg?.spOut ?? walked.spOut);
}

/**
 * Draw one branch chain with real turning.
 *
 * The old code advanced a cursor along a FIXED direction by the fitting's axial
 * length, so an elbow inside a branch was drawn as a straight section that then
 * jumped forward — the geometry detached at the bend. A branch is an ordinary
 * series run, so it must be walked the same way `placeParts` walks the trunk:
 * carry an inlet transform, and for each fitting use `localShape`'s own endPos /
 * endQuat to find where the next fitting starts and which way it faces.
 */
function drawBranchChain(
  chain: any[],
  start: THREE.Vector3,
  startQuat: THREE.Quaternion,
  group: THREE.Group,
  opts: {
    norm: (x: number) => number;
    pressureOf: (partId: string) => { s0: number; s1: number } | null;
    /** recurse when the chain contains a junction */
    onJunction?: (tee: any, at: THREE.Vector3, quat: THREE.Quaternion) => void;
    /** resolution of the swept tube */
    segs?: number;
  }
): {
  pts: { p: THREE.Vector3; frac: number; sp: number }[];
  end: THREE.Vector3;
  endQuat: THREE.Quaternion;
  lastBore: number;
  spIn: number;
  spOut: number;
} {
  const pts: { p: THREE.Vector3; frac: number; sp: number }[] = [];
  let at = start.clone();
  let quat = startQuat.clone();
  let lastBore = 6;
  let spIn = 0;
  let spOut = 0;
  // pressure mark carried along the chain, interpolated per fitting so each
  // recorded point has the static pressure actually present there
  let spCursor: number | null = null;

  for (const bp of chain) {
    const shp = localShape(bp as any);
    const w = opts.pressureOf(bp.id);
    const f0: number = w ? w.s0 : (spCursor ?? 0);
    const f1: number = w ? w.s1 : f0;
    if (spCursor === null) spCursor = f0;
    if (pts.length === 0) spIn = f0;
    // inlet sample of this fitting, then its outlet sample
    pts.push({ p: at.clone(), frac: 0, sp: f0 });
    const geo = sweepGeometry(shp.rings, opts.segs ?? 28, (v) =>
      pressureColor(opts.norm(w ? w.s0 + (w.s1 - w.s0) * v : 0))
    );
    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        metalness: 0.1,
        roughness: 0.6,
        side: THREE.DoubleSide,
      })
    );
    // place this fitting at the running frame, THEN advance using its own ending
    mesh.applyMatrix4(new THREE.Matrix4().compose(at, quat, new THREE.Vector3(1, 1, 1)));
    // give this fitting its OWN id so clicking a straight/cone/elbow inside a
    // branch selects that fitting (and shows its pressure) instead of the parent
    // tee. Without this the caller's group-wide partId stamp wins on click.
    mesh.userData.partId = bp.id;
    group.add(mesh);

    // a junction's branch geometry is drawn by the caller (nested recursion)
    if ((bp.type === 'tee' || bp.type === 'wye') && opts.onJunction) {
      opts.onJunction(bp, at.clone(), quat.clone());
    }

    // advance: rotate the shape's end offset into world space, and compose the turn
    const endLocal = shp.endPos.clone().applyQuaternion(quat);
    at = at.clone().add(endLocal);
    quat = quat.clone().multiply(shp.endQuat);
    lastBore = shp.dOut || lastBore;
    spOut = f1;
    pts.push({ p: at.clone(), frac: 0, sp: f1 });
  }
  // normalise `frac` to 0..1 over the whole chain length so the caller can
  // interpolate the leg's spIn -> spOut across it
  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i].p.distanceTo(pts[i - 1].p));
  const total = Math.max(1e-6, cum[cum.length - 1]);
  pts.forEach((pt, i) => (pt.frac = cum[i] / total));
  if (pts.length) {
    pts[0].sp = spIn;
    pts[pts.length - 1].sp = spOut;
  }

  return { pts, end: at, endQuat: quat, lastBore, spIn, spOut };
}

function discTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(210,240,255,0.85)');
  grad.addColorStop(1, 'rgba(120,190,255,0)');
  g.fillStyle = grad;
  g.beginPath();
  g.arc(32, 32, 32, 0, Math.PI * 2);
  g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Billboard label used to mark the open inlet / outlet placeholders */
function labelSprite(text: string, color: string): THREE.Sprite {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 72;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgba(6,12,18,0.72)';
  g.fillRect(0, 0, 256, 72);
  g.strokeStyle = color;
  g.lineWidth = 3;
  g.strokeRect(2, 2, 252, 68);
  g.font = '600 30px ui-sans-serif, system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = color;
  g.fillText(text, 128, 37);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false });
  const s = new THREE.Sprite(mat);
  s.scale.set(17, 4.8, 1);
  return s;
}

export default function Viewport({ placed, result, selectedId, onSelect, fitSignal }: Props) {
  const mountRef = useRef<HTMLDivElement>(null);
  const axisRef = useRef<HTMLCanvasElement>(null);
  const S = useRef<any>({});
  const fitRef = useRef<() => void>(() => {});
  const firstFit = useRef(true);

  useEffect(() => {
    const el = mountRef.current!;
    // WebGL can be unavailable (headless/sandboxed browser, GPU driver reset, remote
    // desktop). three.js throws from the constructor, which used to unmount the WHOLE
    // app to a blank screen. Degrade to a message over the results panel instead.
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch (err) {
      console.error('WebGL unavailable, 3-D view disabled:', err);
      el.innerHTML =
        '<div style="display:flex;height:100%;align-items:center;justify-content:center;' +
        'padding:24px;text-align:center;color:#9fb3c8;font:14px/1.5 system-ui,sans-serif">' +
        '3-D view unavailable — this browser could not create a WebGL context.<br>' +
        'The airflow results on the right are still valid.</div>';
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x0a0f16, 900, 4000);

    const camera = new THREE.PerspectiveCamera(42, el.clientWidth / el.clientHeight, 0.5, 40000);
    camera.position.set(140, 110, 170);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI * 0.92;

    scene.add(new THREE.HemisphereLight(0xcfe4ff, 0x1a2432, 1.6));
    scene.add(new THREE.AmbientLight(0xffffff, 0.55));
    const key = new THREE.DirectionalLight(0xffffff, 1.5);
    key.position.set(1, 1.5, 0.9);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0x6fa8ff, 1.0);
    rim.position.set(-1, 0.5, -1.1);
    scene.add(rim);
    const fill = new THREE.DirectionalLight(0xffe9d0, 0.7);
    fill.position.set(-0.7, -0.4, 0.9);
    scene.add(fill);

    const model = new THREE.Group();
    scene.add(model);

    const grid = new THREE.GridHelper(600, 60, 0x1f3550, 0x141d29);
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.55;
    scene.add(grid);

    const particleTex = discTexture();
    S.current = {
      renderer, scene, camera, controls, model, grid, el, particleTex,
      particles: null as THREE.Points | null,
      samples: [] as { p: THREE.Vector3; cum: number; v: number }[],
      total: 1,
      /** particle strands: index 0 is the trunk, then one per branch (and nested branch) */
      strands: [] as { samples: { p: THREE.Vector3; cum: number; v: number }[]; total: number }[],
      strandOf: null as Uint16Array | null,
      s: new Float32Array(0),
      particleCol: null as Float32Array | null,
      norm: ((x: number) => x) as (x: number) => number,
      raycaster: new THREE.Raycaster(),
      pointer: new THREE.Vector2(),
      clock: new THREE.Clock(),
    };

    const ro = new ResizeObserver(() => {
      const w = el.clientWidth, h = el.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    });
    ro.observe(el);

    let raf = 0;
    const axisCanvas = axisRef.current;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (axisCanvas) {
      axisCanvas.width = 110 * dpr;
      axisCanvas.height = 110 * dpr;
    }

    const drawAxes = () => {
      if (!axisCanvas) return;
      const g = axisCanvas.getContext('2d');
      if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, 110, 110);
      const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
      const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
      const back = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 2);
      const cx = 55;
      const cy = 55;
      const L = 34;
      const axes: [THREE.Vector3, string, string][] = [
        [new THREE.Vector3(1, 0, 0), '#ff8080', 'X'],
        [new THREE.Vector3(0, 1, 0), '#6ee7a8', 'Y'],
        [new THREE.Vector3(0, 0, 1), '#84b4ff', 'Z'],
      ];
      const proj = axes
        .map(([a, c, l]) => ({ c, l, x: a.dot(right), y: -a.dot(up), d: a.dot(back) }))
        .sort((p, q) => p.d - q.d);
      g.lineCap = 'round';
      g.lineWidth = 2.2;
      g.font = '600 11px ui-sans-serif, system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      for (const p of proj) {
        g.globalAlpha = 0.4 + 0.6 * (1 - Math.max(0, p.d) * 0.55);
        g.strokeStyle = p.c;
        g.beginPath();
        g.moveTo(cx, cy);
        g.lineTo(cx + p.x * L, cy + p.y * L);
        g.stroke();
        g.globalAlpha = 1;
        g.fillStyle = p.c;
        g.fillText(p.l, cx + p.x * (L + 10), cy + p.y * (L + 10));
      }
      g.fillStyle = '#4f6a85';
      g.beginPath();
      g.arc(cx, cy, 2.2, 0, Math.PI * 2);
      g.fill();
    };

    const loop = () => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, S.current.clock.getDelta());
      controls.update();
      const P = S.current.particles as THREE.Points | null;
      if (P && S.current.strands.length > 0) {
        const arr = P.geometry.getAttribute('position') as THREE.BufferAttribute;
        const sArr = S.current.s as Float32Array;
        const strands = S.current.strands as {
          samples: { p: THREE.Vector3; cum: number; v: number; sp: number }[];
          total: number;
        }[];
        const col = S.current.particleCol as Float32Array | undefined;
        for (let i = 0; i < sArr.length; i++) {
          // each particle belongs to exactly one strand (trunk or one branch)
          const si = S.current.strandOf?.[i] ?? 0;
          const strand = strands[si] ?? strands[0];
          if (!strand) continue;
          const samples = strand.samples;
          let s = sArr[i];
          // a parked particle (s < 0) has no strand position — leave it alone
          if (!(s >= 0)) continue;
          let k = 0;
          while (k < samples.length - 2 && samples[k + 1].cum < s) k++;
          const v = samples[k].v;
          s += (v / 60) * 0.55 * dt;
          if (s > strand.total) s -= strand.total;
          sArr[i] = s;
          const a = samples[k];
          const b = samples[k + 1] ?? a;
          const span = Math.max(1e-6, b.cum - a.cum);
          const f = Math.max(0, Math.min(1, (s - a.cum) / span));
          arr.setXYZ(
            i,
            a.p.x + (b.p.x - a.p.x) * f,
            a.p.y + (b.p.y - a.p.y) * f,
            a.p.z + (b.p.z - a.p.z) * f
          );
          // colour the dot by the static pressure here (same ramp as the walls)
          if (col) {
            const sp = a.sp + (b.sp - a.sp) * f;
            pressureRGB(S.current.norm(sp), col, i * 3);
          }
        }
        arr.needsUpdate = true;
        if (col) (P.geometry.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
      }
      renderer.render(scene, camera);
      drawAxes();
    };
    loop();

    const onClick = (ev: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      S.current.pointer.set(
        ((ev.clientX - rect.left) / rect.width) * 2 - 1,
        -((ev.clientY - rect.top) / rect.height) * 2 + 1
      );
      S.current.raycaster.setFromCamera(S.current.pointer, camera);
      const hits = S.current.raycaster.intersectObjects(model.children, true);
      for (const h of hits) {
        let o: THREE.Object3D | null = h.object;
        while (o && !o.userData.partId) o = o.parent;
        if (o?.userData.partId) {
          onSelect(o.userData.partId);
          return;
        }
      }
      onSelect(null);
    };
    renderer.domElement.addEventListener('click', onClick);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.domElement.removeEventListener('click', onClick);
      controls.dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === el) el.removeChild(renderer.domElement);
      particleTex.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- build / rebuild the model ----
  useEffect(() => {
    const st = S.current;
    if (!st.model) return;
    const model: THREE.Group = st.model;

    model.traverse((o: any) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        const m = o.material;
        if (Array.isArray(m)) m.forEach((x) => x.dispose());
        else m.dispose();
      }
    });
    model.clear();
    st.particles = null;

    const { spMin, spMax } = result;
    const span = Math.max(1e-6, spMax - spMin);
    const norm = (p: number) => Math.max(0, Math.min(1, (p - spMin) / span));
    st.norm = norm;

    const flangeMat = METAL();
    const flangeGeoCache = new Map<string, THREE.TorusGeometry>();
    const flange = (r: number) => {
      const key = r.toFixed(2);
      if (!flangeGeoCache.has(key)) flangeGeoCache.set(key, new THREE.TorusGeometry(r + 0.25, 0.16, 8, 44));
      return flangeGeoCache.get(key)!;
    };
    const zToX = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3(1, 0, 0)
    );

    // Branch chains record their centreline points here while being drawn, so the
    // particle set can walk down them (previously branches had no samples at all).
    const branchPaths: {
      pts: { p: THREE.Vector3; frac: number; sp: number }[];
      q: number;
      v: number;
    }[] = [];
    /**
     * Record a branch centreline for the particle system. `m` is the transform
     * that takes the supplied points to WORLD space; pass the identity when the
     * points are already world-space (nested chains are built in their parent's
     * local space and carry `pp.matrix` explicitly).
     *
     * Points carry their OWN `sp` (static pressure, in.w.g.) when they come from
     * a real branch chain — that is how each fitting keeps its individual drop
     * instead of being blended into one smooth ramp. `spIn`/`spOut` are supplied
     * only for a single straight stub, where the pressure is interpolated along
     * the stub by its `frac`.
     */
    const recordPath = (
      m: THREE.Matrix4,
      pts: { p: THREE.Vector3; frac: number; sp?: number }[],
      q: number,
      boreIn: number,
      spIn: number,
      spOut: number
    ) => {
      const world = pts.map((pt) => ({
        p: pt.p.clone().applyMatrix4(m),
        frac: pt.frac,
        sp: pt.sp !== undefined
          ? pt.sp
          : spIn + (spOut - spIn) * Math.max(0, Math.min(1, pt.frac)),
      }));
      // fpm for a round duct: q (CFM) / area (ft^2)
      const areaFt2 = Math.PI * Math.pow(Math.max(1, boreIn) / 24, 2);
      branchPaths.push({ pts: world, q, v: Math.abs(q) / Math.max(1e-6, areaFt2) });
    };

    placed.forEach((pp) => {
      const pr = result.parts[pp.index];
      const spIn = pr ? pr.spIn : 0;
      const spOut = pr ? pr.spOut : 0;
      const geo = sweepGeometry(pp.shape.rings, 44, (v) =>
        pressureColor(norm(spIn + (spOut - spIn) * v))
      );
      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        metalness: 0.1,
        roughness: 0.62,
        side: THREE.DoubleSide,
        emissive: new THREE.Color(0x000000),
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.applyMatrix4(pp.matrix);
      mesh.userData.partId = pp.part.id;
      mesh.userData.partIndex = pp.index;
      model.add(mesh);

      // joint flange at the inlet of each fitting
      const r0 = pp.shape.rings[0].r;
      const fl = new THREE.Mesh(flange(r0), flangeMat);
      fl.quaternion.copy(new THREE.Quaternion().setFromRotationMatrix(pp.matrix)).multiply(zToX);
      fl.position.copy(pp.start);
      model.add(fl);

      if (pp.part.type === 'tee' || pp.part.type === 'wye') {
        const d = (pp.part as any).diameter as number;
        const bd = (pp.part as any).branchDiameter as number;
        const ang = ((Math.max(5, Math.min(90, (pp.part as any).branchAngle))) * Math.PI) / 180;
        const flip = (pp.part as any).branchFlip ? -1 : 1;
        const len = pp.shape.lengthIn;
        const R = d / 2;
        const dir = new THREE.Vector3(Math.cos(ang), flip * Math.sin(ang), 0).normalize();
        const junction = new THREE.Vector3(len * 0.5, 0, 0);
        const base = junction.clone().addScaledVector(dir, R * 0.6);
        const g = new THREE.Group();

        // saddle bridging main surface into the branch
        const spAt = (x: number) => pressureColor(norm(x));
        const saddle = new THREE.Mesh(
          new THREE.CylinderGeometry(bd * 0.62, bd * 0.5, R * 1.4, 28, 1, true),
          new THREE.MeshStandardMaterial({ color: spAt(result.parts[pp.index]?.spIn ?? 0), metalness: 0.12, roughness: 0.55, side: THREE.DoubleSide })
        );
        saddle.position.copy(junction.clone().addScaledVector(dir, R * 0.55));
        saddle.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
        g.add(saddle);

        const brParts: any[] = (pp.part as any).branch ?? [];
        if (brParts.length === 0) {
          // legacy stub: one cylinder of branchLength, coloured by the tee's branch leg
          const legEdge = result.branchEdges?.find(
            (e) => e.ownerId === pp.part.id && e.leg === 'branch'
          );
          const sp = legEdge ? (legEdge.spIn + legEdge.spOut) / 2 : (result.parts[pp.index]?.spOut ?? 0);
          const bl = Math.max(6, (pp.part as any).branchLength as number);
          const cyl = new THREE.Mesh(
            new THREE.CylinderGeometry(bd / 2, bd / 2, bl, 32, 1, true),
            new THREE.MeshStandardMaterial({ color: spAt(sp), metalness: 0.12, roughness: 0.55, side: THREE.DoubleSide })
          );
          cyl.position.copy(base.clone().addScaledVector(dir, bl / 2));
          cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
          g.add(cyl);
          const mouth = new THREE.Mesh(new THREE.TorusGeometry(bd / 2 + 0.12, 0.13, 8, 32), flangeMat);
          mouth.position.copy(base.clone().addScaledVector(dir, bl));
          mouth.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
          g.add(mouth);
          // sample path for the flow particles
          recordPath(pp.matrix, [
            { p: base.clone(), frac: 0 },
            { p: base.clone().addScaledVector(dir, bl), frac: 1 },
          ], legEdge?.q ?? 0, bd, legEdge?.spIn ?? sp, legEdge?.spOut ?? sp);
        } else {
          // REAL branch chain: walk it like a series run so elbows/cones turn
          // properly instead of being forced straight down one fixed direction.
          const xToDir = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
          const legEdge = result.branchEdges?.find(
            (e) => e.ownerId === pp.part.id && e.leg === 'branch'
          );
          const walked = drawBranchChain(brParts, base.clone(), xToDir, g, {
            norm,
            pressureOf: (partId) => {
              const sol = result.branchEdges?.find((e) => e.partId === partId);
              return sol ? { s0: sol.spIn, s1: sol.spOut } : null;
            },
            onJunction: (nested, at, quat) => {
              drawNestedBranch(
                nested, at.clone(), quat.clone(), pp.matrix, g, recordPath, norm, result.branchEdges ?? []
              );
            },
          });
          // mouth flange at the end of the chain
          const mouth = new THREE.Mesh(
            new THREE.TorusGeometry(walked.lastBore / 2 + 0.12, 0.13, 8, 32),
            flangeMat
          );
          mouth.position.copy(walked.end);
          mouth.quaternion.copy(walked.endQuat).multiply(zToX);
          // the mouth flange belongs to the last branch fitting, not the tee
          mouth.userData.partId = brParts[brParts.length - 1]?.id ?? pp.part.id;
          g.add(mouth);
          recordPath(
            pp.matrix,
            walked.pts,
            legEdge?.q ?? 0,
            walked.lastBore,
            legEdge?.spIn ?? walked.spIn,
            legEdge?.spOut ?? walked.spOut
          );
        }

        g.applyMatrix4(pp.matrix);
        // default anything unclaimed (saddle, legacy stub, mouth flange) to the
        // tee itself, but DO NOT overwrite a branch fitting's own id — otherwise
        // clicking a straight/cone/elbow in the branch selects the whole tee.
        g.traverse((o: any) => { if (!o.userData.partId) o.userData.partId = pp.part.id; });
        model.add(g);
      }

      if (pp.part.type === 'axial') {
        const g = new THREE.Group();
        const d = pp.part.diameter;
        const len = pp.shape.lengthIn;
        const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.13 * d, 0.13 * d, 0.42 * d, 20), METAL());
        hub.rotation.z = Math.PI / 2;
        hub.position.x = len * 0.5;
        g.add(hub);
        const bladeMat = DARK();
        for (let i = 0; i < 7; i++) {
          const a = (i / 7) * Math.PI * 2;
          const blade = new THREE.Mesh(new THREE.BoxGeometry(0.04 * d, 0.34 * d, 0.09 * d), bladeMat);
          blade.rotation.set(a, 0.55, 0);
          blade.position.set(len * 0.5, 0, 0);
          blade.position.y += Math.cos(a) * 0.27 * d;
          blade.position.z += Math.sin(a) * 0.27 * d;
          g.add(blade);
        }
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.47 * d, 0.05 * d, 8, 40), METAL());
        ring.position.x = len * 0.5;
        ring.rotation.y = Math.PI / 2;
        g.add(ring);
        g.applyMatrix4(pp.matrix);
        g.traverse((o: any) => (o.userData.partId = pp.part.id));
        model.add(g);
      }

      if (pp.part.type === 'centrifugal') {
        const g = new THREE.Group();
        const d = pp.part.diameter;
        const len = pp.shape.lengthIn;
        // duct axis is local +X: the blower housing is a short drum on X, the
        // intake eye faces upstream (−X), and the scroll wraps around the drum.
        const housing = new THREE.Mesh(new THREE.CylinderGeometry(0.72 * d, 0.72 * d, 0.5 * d, 36), DARK());
        housing.rotation.z = Math.PI / 2; // cylinder Y -> X (flow axis)
        housing.position.set(len * 0.5, 0, 0);
        g.add(housing);

        // intake eye: a ring on the upstream face, facing −X
        const eye = new THREE.Mesh(new THREE.TorusGeometry(0.3 * d, 0.06 * d, 8, 36), METAL());
        eye.rotation.y = Math.PI / 2; // torus XY plane -> YZ plane, faces ±X
        eye.position.set(len * 0.5 - 0.25 * d - 0.02, 0, 0);
        g.add(eye);

        // scroll: an annular shell around the drum, also on the flow axis
        const scroll = new THREE.Mesh(new THREE.TorusGeometry(0.58 * d, 0.1 * d, 10, 40), METAL());
        scroll.rotation.y = Math.PI / 2;
        scroll.position.set(len * 0.5, 0, 0);
        g.add(scroll);

        g.applyMatrix4(pp.matrix);
        g.traverse((o: any) => (o.userData.partId = pp.part.id));
        model.add(g);
      }

      if (pp.part.type === 'pressure') {
        const g = new THREE.Group();
        const d = pp.part.diameter;
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.46 * d, 0.05 * d, 8, 40), METAL());
        ring.rotation.y = Math.PI / 2;
        g.add(ring);
        for (let i = 0; i < 3; i++) {
          const bar = new THREE.Mesh(new THREE.BoxGeometry(0.04 * d, 0.9 * d, 0.04 * d), DARK());
          bar.rotation.x = (i / 3) * Math.PI;
          g.add(bar);
        }
        g.applyMatrix4(pp.matrix);
        g.traverse((o: any) => (o.userData.partId = pp.part.id));
        model.add(g);
      }

      if (pp.part.type === 'damper') {
        // a thin blade across the bore, tilted in proportion to how closed it is
        const g = new THREE.Group();
        const d = pp.part.diameter;
        const len = pp.shape.lengthIn;
        const blade = new THREE.Mesh(new THREE.BoxGeometry(0.06 * d, d * 0.96, d * 0.96), new THREE.MeshStandardMaterial({ color: 0xb0703a, metalness: 0.6, roughness: 0.45 }));
        blade.position.set(len * 0.35, 0, 0);
        // tilt the blade about the vertical (Y) axis: open = nearly parallel to flow
        blade.rotation.z = (pp.part.closed || 0) * (Math.PI / 2.2);
        g.add(blade);
        const pivot = new THREE.Mesh(new THREE.CylinderGeometry(0.04 * d, 0.04 * d, d * 1.04, 12), METAL());
        pivot.rotation.z = Math.PI / 2;
        pivot.position.set(len * 0.35, 0, 0);
        g.add(pivot);
        g.applyMatrix4(pp.matrix);
        g.traverse((o: any) => (o.userData.partId = pp.part.id));
        model.add(g);
      }

      if (pp.part.type === 'cap') {
        // an end plate across the outlet face, with a hole if one is set
        const g = new THREE.Group();
        const d = pp.part.diameter;
        const len = pp.shape.lengthIn;
        const plate = new THREE.Mesh(
          new THREE.CylinderGeometry(d / 2, d / 2, 0.08 * d, 40, 1, false),
          new THREE.MeshStandardMaterial({ color: 0x9aa7b4, metalness: 0.8, roughness: 0.4 })
        );
        plate.rotation.z = Math.PI / 2;
        plate.position.set(len, 0, 0);
        g.add(plate);
        if (pp.part.holeDiameter > 0) {
          const hole = new THREE.Mesh(
            new THREE.CylinderGeometry(pp.part.holeDiameter / 2, pp.part.holeDiameter / 2, 0.1 * d, 24),
            new THREE.MeshStandardMaterial({ color: 0x10161e, metalness: 0.3, roughness: 0.9 })
          );
          hole.rotation.z = Math.PI / 2;
          hole.position.set(len, 0, 0);
          g.add(hole);
        }
        g.applyMatrix4(pp.matrix);
        g.traverse((o: any) => (o.userData.partId = pp.part.id));
        model.add(g);
      }
    });

    // outlet flange
    if (placed.length) {
      const last = placed[placed.length - 1];
      const fl = new THREE.Mesh(flange(last.shape.rings[last.shape.rings.length - 1].r), flangeMat);
      fl.quaternion
        .copy(new THREE.Quaternion().setFromRotationMatrix(last.endMatrix))
        .multiply(zToX);
      fl.position.copy(last.end);
      model.add(fl);
    }

    // ---- open-end placeholders (nothing attached = inlet / outlet) ----
    if (placed.length) {
      const first = placed[0];
      const last = placed[placed.length - 1];
      const rIn = first.shape.rings[0].r;
      const rOut = last.shape.rings[last.shape.rings.length - 1].r;

      const ghostRing = (r: number, color: number) =>
        new THREE.Mesh(
          new THREE.TorusGeometry(r + 0.9, 0.3, 8, 48),
          new THREE.MeshStandardMaterial({
            color,
            emissive: new THREE.Color(color),
            emissiveIntensity: 0.35,
            transparent: true,
            opacity: 0.45,
            metalness: 0.2,
            roughness: 0.6,
          })
        );

      const inRing = ghostRing(rIn, 0x35c8ff);
      inRing.quaternion.copy(new THREE.Quaternion().setFromRotationMatrix(first.matrix)).multiply(zToX);
      inRing.position.copy(first.start);
      model.add(inRing);

      const outRing = ghostRing(rOut, 0xffb020);
      outRing.quaternion.copy(new THREE.Quaternion().setFromRotationMatrix(last.endMatrix)).multiply(zToX);
      outRing.position.copy(last.end);
      model.add(outRing);

      const inLabel = labelSprite('INLET', '#5fd0ff');
      inLabel.position.copy(new THREE.Vector3(0, rIn + 12, 0).applyMatrix4(first.matrix));
      model.add(inLabel);

      const outLabel = labelSprite('OUTLET', '#ffc55c');
      outLabel.position.copy(new THREE.Vector3(0, rOut + 12, 0).applyMatrix4(last.endMatrix));
      model.add(outLabel);
    }

    // ---- flow particles ----
    // A particle set is built per STRAND: the trunk, plus one for every branch
    // (recursively, so nested branches get their own). Dots are then allocated
    // in proportion to each strand's SOLVED flow, so a branch carrying 440 CFM
    // visibly shows ~3x the dots of one carrying 141 CFM.
    const trunkSamples: { p: THREE.Vector3; cum: number; v: number; sp: number }[] = [];
    let tCum = 0;
    // total axial length of the trunk, so per-ring `frac` can interpolate spIn->spOut
    const trunkParts = placed.map((pp) => {
      let len = 0;
      for (let j = 1; j < pp.shape.rings.length; j++) {
        len += pp.shape.rings[j].p.distanceTo(pp.shape.rings[j - 1].p);
      }
      return { pp, len: Math.max(1e-6, len) };
    });
    trunkParts.forEach(({ pp, len }) => {
      const pr = result.parts[pp.index];
      // A sealed cap is a WALL: it has no through-flow of its own, so taking its
      // velocityFpm (0) made the dots freeze for the whole cap+inlet-duct stretch at
      // the start of the run. Use the velocity only when this part actually carries
      // air; a wall contributes no particle samples at all.
      const isWall =
        pp.part.type === 'cap' && ((pp.part as any).holeDiameter ?? 0) <= 0;
      const v = pr?.velocityFpm ?? 0;
      const spIn = pr?.spIn ?? 0;
      const spOut = pr?.spOut ?? 0;
      if (isWall) {
        // skip the cap body entirely; keep cum continuous by not advancing
        return;
      }
      let along = 0;
      pp.shape.rings.forEach((ring, j) => {
        const p = ring.p.clone().applyMatrix4(pp.matrix);
        if (trunkSamples.length) tCum += p.distanceTo(trunkSamples[trunkSamples.length - 1].p);
        if (j > 0) along += ring.p.distanceTo(pp.shape.rings[j - 1].p);
        const frac = along / len;
        const sp = spIn + (spOut - spIn) * Math.max(0, Math.min(1, frac));
        if (trunkSamples.length && j === 0) {
          trunkSamples[trunkSamples.length - 1].v = Math.max(trunkSamples[trunkSamples.length - 1].v, v);
          return;
        }
        trunkSamples.push({ p, cum: tCum, v, sp });
      });
    });
    // Do NOT backfill velocity across dead sections: a duct behind a sealed cap
    // genuinely carries no air, and showing dots crawling through it would be a lie.
    // Segments with v ~ 0 simply hold their particles still (correct).
    const strands: { samples: typeof trunkSamples; total: number; q: number }[] = [];
    // points already carry their own `sp` (from recordPath); interpolate only as
    // a fallback so a real chain keeps each fitting's individual drop.
    const mkStrand = (pts: { p: THREE.Vector3; frac: number; sp?: number }[], q: number, v: number, spIn: number, spOut: number) => {
      if (pts.length < 2) return;
      const xs: typeof trunkSamples = [];
      let c = 0;
      pts.forEach((pt) => {
        if (xs.length) c += pt.p.distanceTo(xs[xs.length - 1].p);
        const sp = pt.sp !== undefined
          ? pt.sp
          : spIn + (spOut - spIn) * Math.max(0, Math.min(1, pt.frac));
        xs.push({ p: pt.p, cum: c, v, sp });
      });
      strands.push({ samples: xs, total: Math.max(1e-3, c), q: Math.abs(q) });
    };
    if (trunkSamples.length > 1) {
      strands.push({ samples: trunkSamples, total: Math.max(1e-3, tCum), q: Math.abs(result.q) });
    }
    for (const b of branchPaths) {
      const p0 = b.pts[0], p1 = b.pts[b.pts.length - 1];
      mkStrand(b.pts, b.q, b.v, p0?.sp ?? 0, p1?.sp ?? 0);
    }

    st.strands = strands.map((s) => ({ samples: s.samples, total: s.total }));
    st.samples = trunkSamples;
    st.total = Math.max(1e-3, tCum);

    const COUNT = 850;
    const pos = new Float32Array(COUNT * 3);
    const sArr = new Float32Array(COUNT);
    const strandOf = new Uint16Array(COUNT);
    // Weight a strand by the FLOW it carries AND by how much of it actually moves:
    // a strand that is half dead duct should not get the same dots as one that is all
    // moving, or the dots bunch up in the still part and look like "no flow".
    const movingLength = (s: typeof strands[number]) => {
      let d = 0;
      for (let i = 1; i < s.samples.length; i++) {
        const a = s.samples[i - 1], b = s.samples[i];
        if ((a.v + b.v) * 0.5 > 1) d += b.cum - a.cum;
      }
      return d;
    };
    const weights = strands.map((s) => Math.max(0.001, s.q * Math.max(1, movingLength(s))));
    const wSum = weights.reduce((a, b) => a + b, 0) || 1;
    let cursor = 0;
    strands.forEach((s, si) => {
      const share = si === strands.length - 1
        ? COUNT - cursor
        : Math.round((weights[si] / wSum) * COUNT);
      for (let k = 0; k < share && cursor < COUNT; k++, cursor++) {
        strandOf[cursor] = si;
        sArr[cursor] = Math.random() * s.total;
        const p0 = s.samples[0]?.p ?? new THREE.Vector3();
        pos[cursor * 3] = p0.x;
        pos[cursor * 3 + 1] = p0.y;
        pos[cursor * 3 + 2] = p0.z;
      }
    });
    for (; cursor < COUNT; cursor++) {
      // Unused particles: park them far away AND mark them as trunk-strand so the
      // animation loop does not drag them along a real duct (they used to sit at an
      // uninitialised position that the loop then moved, showing stray dots).
      strandOf[cursor] = 0;
      sArr[cursor] = -1e9;
      pos[cursor * 3] = 0;
      pos[cursor * 3 + 1] = 0;
      pos[cursor * 3 + 2] = 0;
    }
    st.s = sArr;
    st.strandOf = strandOf;
    if (strands.length > 0) {
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      // per-particle colour, driven by the local static pressure each frame
      const col = new Float32Array(COUNT * 3);
      for (let i = 0; i < COUNT; i++) {
        const c = pressureColor(0.5);
        col[i * 3] = c.r;
        col[i * 3 + 1] = c.g;
        col[i * 3 + 2] = c.b;
      }
      pg.setAttribute('color', new THREE.BufferAttribute(col, 3));
      const pm = new THREE.PointsMaterial({
        size: 2.1,
        map: st.particleTex,
        transparent: true,
        // Normal (not additive) blending: additive dots WASH OUT against a bright
        // duct surface — which is what made a branch stub's particles invisible while
        // the same dots read clearly over the dark background. Normal blending keeps
        // them visible whatever colour the duct is behind them.
        opacity: 0.95,
        depthWrite: false,
        depthTest: false,
        blending: THREE.NormalBlending,
        sizeAttenuation: true,
        vertexColors: true,
      });
      const points = new THREE.Points(pg, pm);
      st.particles = points;
      st.particleCol = col;
      model.add(points);
    }

    // ---- grid + framing ----
    const box = new THREE.Box3();
    placed.forEach((pp) =>
      pp.shape.rings.forEach((r) => box.expandByPoint(r.p.clone().applyMatrix4(pp.matrix)))
    );
    if (!box.isEmpty()) {
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const gridY = box.min.y - Math.max(8, size.y * 0.25);
      st.grid.position.set(Math.round(center.x / 12) * 12, gridY, Math.round(center.z / 12) * 12);

      const dist = Math.max(90, size.length() * 1.9);
      st.fit = () => {
        const dir = new THREE.Vector3(1.0, 0.45, 1.15).normalize();
        st.camera.position.copy(center).addScaledVector(dir, dist);
        st.controls.target.copy(center);
        st.controls.minDistance = Math.max(8, dist * 0.15);
        st.controls.maxDistance = dist * 8;
        st.camera.near = Math.max(0.5, dist / 2000);
        st.camera.far = dist * 60;
        st.camera.updateProjectionMatrix();
        st.controls.update();
      };
      if (firstFit.current) {
        firstFit.current = false;
        st.fit();
      }
    }
  }, [placed, result]);

  // ---- selection highlight ----
  useEffect(() => {
    const st = S.current;
    if (!st.model) return;
    st.model.traverse((o: any) => {
      if (o.userData?.partId && o.isMesh && o.material?.emissive) {
        const on = o.userData.partId === selectedId;
        o.material.emissive.setHex(on ? 0x2f6fd0 : 0x000000);
        o.material.emissiveIntensity = on ? 0.55 : 0;
      }
    });
  }, [selectedId, placed, result]);

  useEffect(() => {
    if (fitSignal > 0) S.current.fit?.();
  }, [fitSignal]);

  return (
    <>
      <div ref={mountRef} className="viewport" />
      <canvas ref={axisRef} className="axis-gizmo" />
    </>
  );
}
