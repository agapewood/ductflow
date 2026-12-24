import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { PlacedPart } from '../core/network';
import { localShape } from '../core/network';
import type { SolveResult } from '../core/solver';
import { pressureColor, sweepGeometry } from './sweep';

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

function discTexture(): THREE.Texture {  const c = document.createElement('canvas');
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
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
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
      s: new Float32Array(0),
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
      if (P && S.current.samples.length > 1) {
        const arr = P.geometry.getAttribute('position') as THREE.BufferAttribute;
        const sArr = S.current.s as Float32Array;
        const samples = S.current.samples as { p: THREE.Vector3; cum: number; v: number }[];
        const total = S.current.total as number;
        for (let i = 0; i < sArr.length; i++) {
          let s = sArr[i];
          // find segment (samples are sorted by cum)
          let k = 0;
          while (k < samples.length - 2 && samples[k + 1].cum < s) k++;
          const v = samples[k].v;
          s += (v / 60) * 0.55 * dt;
          if (s > total) s -= total;
          sArr[i] = s;
          const a = samples[k];
          const b = samples[k + 1];
          const span = Math.max(1e-6, b.cum - a.cum);
          const f = Math.max(0, Math.min(1, (s - a.cum) / span));
          arr.setXYZ(
            i,
            a.p.x + (b.p.x - a.p.x) * f,
            a.p.y + (b.p.y - a.p.y) * f,
            a.p.z + (b.p.z - a.p.z) * f
          );
        }
        arr.needsUpdate = true;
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
        const len = pp.shape.lengthIn;
        const R = d / 2;
        const pr2 = result.parts[pp.index];
        const spCol = pressureColor(norm((pr2?.spIn ?? 0) + ((pr2?.spOut ?? 0) - (pr2?.spIn ?? 0)) * 0.5));
        const bmat = new THREE.MeshStandardMaterial({ color: spCol, metalness: 0.12, roughness: 0.55, side: THREE.DoubleSide });
        const dir = new THREE.Vector3(Math.cos(ang), Math.sin(ang), 0).normalize();
        const junction = new THREE.Vector3(len * 0.5, 0, 0);
        const base = junction.clone().addScaledVector(dir, R * 0.6);
        const g = new THREE.Group();

        // saddle bridging main surface into the branch
        const saddle = new THREE.Mesh(new THREE.CylinderGeometry(bd * 0.62, bd * 0.5, R * 1.4, 28, 1, true), bmat);
        saddle.position.copy(junction.clone().addScaledVector(dir, R * 0.55));
        saddle.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
        g.add(saddle);

        const brParts: any[] = (pp.part as any).branch ?? [];
        if (brParts.length === 0) {
          // legacy stub: one cylinder of branchLength
          const bl = Math.max(6, (pp.part as any).branchLength as number);
          const cyl = new THREE.Mesh(new THREE.CylinderGeometry(bd / 2, bd / 2, bl, 32, 1, true), bmat);
          cyl.position.copy(base.clone().addScaledVector(dir, bl / 2));
          cyl.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
          g.add(cyl);
          const mouth = new THREE.Mesh(new THREE.TorusGeometry(bd / 2 + 0.12, 0.13, 8, 32), flangeMat);
          mouth.position.copy(base.clone().addScaledVector(dir, bl));
          mouth.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
          g.add(mouth);
        } else {
          // REAL branch chain: march each fitting along `dir`, drawing its swept tube.
          // local part frame: +X is that part's flow; we map +X -> dir and advance.
          const xToDir = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
          let cursor = base.clone();
          brParts.forEach((bp: any) => {
            const shp = localShape(bp as any);
            const fwd = shp.lengthIn;
            const geo = sweepGeometry(shp.rings, 28, () => pressureColor(norm(0.5)));
            const m = new THREE.Mesh(geo, bmat.clone());
            const mtx = new THREE.Matrix4().compose(cursor, xToDir, new THREE.Vector3(1, 1, 1));
            m.applyMatrix4(mtx);
            g.add(m);
            cursor = cursor.clone().addScaledVector(dir, fwd);
          });
          // mouth flange at the end of the chain
          const lastShape = localShape(brParts[brParts.length - 1] as any);
          const mouth = new THREE.Mesh(new THREE.TorusGeometry((lastShape.dOut || bd) / 2 + 0.12, 0.13, 8, 32), flangeMat);
          mouth.position.copy(cursor);
          mouth.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
          g.add(mouth);
        }

        g.applyMatrix4(pp.matrix);
        g.traverse((o: any) => (o.userData.partId = pp.part.id));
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
    const samples: { p: THREE.Vector3; cum: number; v: number }[] = [];
    let cum = 0;
    placed.forEach((pp) => {
      const v = result.parts[pp.index]?.velocityFpm ?? 0;
      pp.shape.rings.forEach((ring, j) => {
        const p = ring.p.clone().applyMatrix4(pp.matrix);
        if (samples.length) cum += p.distanceTo(samples[samples.length - 1].p);
        if (samples.length && j === 0) {
          samples[samples.length - 1].v = Math.max(samples[samples.length - 1].v, v);
          return;
        }
        samples.push({ p, cum, v });
      });
    });
    st.samples = samples;
    st.total = Math.max(1e-3, cum);

    const COUNT = 850;
    const pos = new Float32Array(COUNT * 3);
    const sArr = new Float32Array(COUNT);
    for (let i = 0; i < COUNT; i++) {
      sArr[i] = Math.random() * st.total;
      const p0 = samples[0]?.p ?? new THREE.Vector3();
      pos[i * 3] = p0.x;
      pos[i * 3 + 1] = p0.y;
      pos[i * 3 + 2] = p0.z;
    }
    st.s = sArr;
    if (samples.length > 1) {
      const pg = new THREE.BufferGeometry();
      pg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const pm = new THREE.PointsMaterial({
        size: 1.6,
        map: st.particleTex,
        transparent: true,
        opacity: 0.62,
        depthWrite: false,
        depthTest: false,
        blending: THREE.AdditiveBlending,
        sizeAttenuation: true,
      });
      const points = new THREE.Points(pg, pm);
      st.particles = points;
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
