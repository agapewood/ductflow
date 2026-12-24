import { create } from 'zustand';
import type { AirSettings, AxisDir, Part, PartType } from './types';
import { defaultPart, localShape } from './network';

let seq = 1;
const nextId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

function demoChain(): Part[] {
  // blower mid-run on purpose: suction upstream, positive pressure downstream
  const inletDuct: Part = { id: nextId(), name: 'Inlet duct', roll: 0, type: 'straight', diameter: 12, length: 30 };
  const blower: Part = {
    id: nextId(), name: 'Blower', roll: 0, type: 'centrifugal',
    diameter: 12, mode: 'cfm', cfm: 800, maxCfm: 1200, maxSp: 1.5,
  };
  const s1: Part = { id: nextId(), name: 'Straight 1', roll: 0, type: 'straight', diameter: 12, length: 24 };
  const e1: Part = { id: nextId(), name: 'Elbow 1', roll: 0, type: 'elbow', diameter: 12, angle: 90, kind: 'sweep', insideRadius: 12 };
  const s2: Part = { id: nextId(), name: 'Straight 2', roll: 0, type: 'straight', diameter: 12, length: 24 };
  const c1: Part = { id: nextId(), name: 'Cone 1', roll: 0, type: 'cone', diameterIn: 12, diameterOut: 8, length: 12 };
  const s3: Part = { id: nextId(), name: 'Straight 3', roll: 0, type: 'straight', diameter: 8, length: 18 };
  return [inletDuct, blower, s1, e1, s2, c1, s3];
}

const DEFAULT_AIR: AirSettings = {
  tempF: 70,
  altitudeFt: 0,
  material: 'galvanized',
  entranceK: 0.5,
  scaleMode: 'auto',
  scaleMin: 0,
  scaleMax: 2,
};

export type PressureUnit = 'inwg' | 'pa' | 'psi';

interface Store {
  parts: Part[];
  selectedId: string | null;
  air: AirSettings;
  pressureUnit: PressureUnit;
  /** world axis the open inlet faces; rotates the whole run */
  startDir: AxisDir;
  /** part id pinned in space; everything else is placed relative to it */
  anchorId: string | null;
  /**
   * When set, END/After and add() target this tee's BRANCH instead of the main
   * run. null = adding to the main (spine) run. This is the "adding to: main run
   * vs Tee 1 branch" context from the two design reviews.
   */
  branchTargetId: string | null;
  add: (type: PartType) => void;
  insertAfter: (id: string, type: PartType) => void;
  update: (id: string, patch: Partial<Part>) => void;
  remove: (id: string) => void;
  move: (id: string, dir: -1 | 1) => void;
  reorder: (id: string, toIndex: number) => void;
  select: (id: string | null) => void;
  loadRun: (parts: Part[], air?: Partial<AirSettings>, startDir?: AxisDir, anchorId?: string | null) => void;
  reset: () => void;
  setAir: (patch: Partial<AirSettings>) => void;
  setPressureUnit: (u: PressureUnit) => void;
  setStartDir: (d: AxisDir) => void;
  setAnchor: (id: string | null) => void;
  setBranchTarget: (teeId: string | null) => void;
  // ---- branch-chain editing (address parts inside a tee's branch[]) ----
  addBranchPart: (teeId: string, type: PartType) => void;
  removeBranchPart: (teeId: string, branchPartId: string) => void;
  reorderBranchPart: (teeId: string, branchPartId: string, toIndex: number) => void;
  updateBranchPart: (teeId: string, branchPartId: string, patch: Partial<Part>) => void;
  setBranchEnd: (teeId: string, end: 'open' | 'cap') => void;
}

function endDiameter(parts: Part[]): number {
  if (parts.length === 0) return 12;
  return localShape(parts[parts.length - 1]).dOut;
}

function nameFor(parts: Part[], type: PartType): string {
  const prefix =
    type === 'straight' ? 'Straight'
    : type === 'elbow' ? 'Elbow'
    : type === 'cone' ? 'Cone'
    : type === 'tee' ? 'Tee'
    : type === 'wye' ? 'Wye'
    : type === 'damper' ? 'Damper'
    : type === 'cap' ? 'End cap'
    : type === 'axial' ? 'Axial fan'
    : type === 'centrifugal' ? 'Blower'
    : 'Air source';
  const n = parts.filter((p) => p.type === type).length + 1;
  return `${prefix} ${n}`;
}

const INITIAL_PARTS = demoChain();
const STORAGE_KEY = 'ductflow-v1';

/** restore the last run from localStorage so a reload doesn't lose the layout */
function loadSaved(): {
  parts?: Part[];
  air?: AirSettings;
  pressureUnit?: PressureUnit;
  startDir?: AxisDir;
  anchorId?: string | null;
} {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const d = JSON.parse(raw);
    if (!Array.isArray(d.parts)) return {};
    return {
      parts: d.parts,
      air: { ...DEFAULT_AIR, ...(d.air ?? {}) },
      pressureUnit: d.pressureUnit ?? 'inwg',
      startDir: d.startDir ?? '+x',
      anchorId: d.anchorId ?? null,
    };
  } catch {
    return {};
  }
}

const SAVED = loadSaved();

export const useStore = create<Store>((set, get) => ({
  parts: SAVED.parts ?? INITIAL_PARTS,
  selectedId: (SAVED.parts ?? INITIAL_PARTS)[0]?.id ?? null,
  air: SAVED.air ?? { ...DEFAULT_AIR },
  pressureUnit: SAVED.pressureUnit ?? 'inwg',
  startDir: SAVED.startDir ?? '+x',
  anchorId: SAVED.anchorId ?? null,
  branchTargetId: null,

  add: (type) => {
    const { parts, branchTargetId } = get();
    // branch context: append to the selected tee's branch instead of the spine
    if (branchTargetId) { get().addBranchPart(branchTargetId, type); return; }
    if (parts.length === 0 && !['axial', 'centrifugal', 'pressure'].includes(type)) return;
    const d = endDiameter(parts);
    const part = defaultPart(type, d, nextId(), nameFor(parts, type));
    set({ parts: [...parts, part], selectedId: part.id });
  },

  insertAfter: (id, type) => {
    const { parts, branchTargetId } = get();
    // branch context: insert into the branch after the selected branch part
    if (branchTargetId) { get().addBranchPart(branchTargetId, type); return; }
    const i = parts.findIndex((p) => p.id === id);
    if (i < 0) return;
    const d = localShape(parts[i]).dOut;
    const part = defaultPart(type, d, nextId(), nameFor(parts, type));
    const next = [...parts];
    next.splice(i + 1, 0, part);
    set({ parts: next, selectedId: part.id });
  },

  update: (id, patch) => {
    set({
      parts: get().parts.map((p) => (p.id === id ? ({ ...p, ...patch } as Part) : p)),
    });
  },

  remove: (id) => {
    const parts = get().parts.filter((p) => p.id !== id);
    set({
      parts,
      selectedId: get().selectedId === id ? null : get().selectedId,
      anchorId: get().anchorId === id ? null : get().anchorId,
    });
  },

  move: (id, dir) => {
    const parts = [...get().parts];
    const i = parts.findIndex((p) => p.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= parts.length) return;
    [parts[i], parts[j]] = [parts[j], parts[i]];
    set({ parts });
  },

  select: (id) => set({ selectedId: id }),
  reorder: (id, toIndex) => {
    const parts = [...get().parts];
    const from = parts.findIndex((p) => p.id === id);
    if (from < 0) return;
    const [item] = parts.splice(from, 1);
    const to = Math.max(0, Math.min(parts.length, toIndex));
    parts.splice(to, 0, item);
    set({ parts });
  },
  loadRun: (parts, air, startDir, anchorId) =>
    set({
      parts,
      air: { ...get().air, ...(air ?? {}) },
      startDir: startDir ?? get().startDir,
      anchorId: anchorId === undefined ? get().anchorId : anchorId,
      selectedId: parts[0]?.id ?? null,
    }),
  reset: () => {
    const parts = demoChain();
    set({
      parts,
      selectedId: parts[0]?.id ?? null,
      air: { ...DEFAULT_AIR },
      startDir: '+x',
      anchorId: null,
    });
  },
  setAir: (patch) => set({ air: { ...get().air, ...patch } }),
  setPressureUnit: (pressureUnit) => set({ pressureUnit }),
  setStartDir: (startDir) => set({ startDir }),
  setAnchor: (anchorId) => set({ anchorId }),
  setBranchTarget: (branchTargetId) => set({ branchTargetId }),

  addBranchPart: (teeId, type) => {
    set((state) => {
      const parts = state.parts.map((p) => {
        if (p.id !== teeId || (p.type !== 'tee' && p.type !== 'wye')) return p;
        if (type === 'axial' || type === 'centrifugal' || type === 'pressure' || type === 'tee' || type === 'wye') return p; // handled elsewhere / refused
        const tee = p as any;
        const branch: Part[] = tee.branch ? [...tee.branch] : [];
        // first branch fitting snaps to the branch bore
        const upstream = branch.length ? localShape(branch[branch.length - 1]).dOut : tee.branchDiameter;
        const bp = defaultPart(type, upstream, nextId(), nameFor(branch, type));
        branch.push(bp);
        return { ...p, branch, branchEnd: tee.branchEnd ?? 'open' } as Part;
      });
      return { parts };
    });
  },
  removeBranchPart: (teeId, branchPartId) => {
    set((state) => ({
      parts: state.parts.map((p) => {
        if (p.id !== teeId || (p.type !== 'tee' && p.type !== 'wye')) return p;
        const tee = p as any;
        const branch = (tee.branch ?? []).filter((b: Part) => b.id !== branchPartId);
        return { ...p, branch } as Part;
      }),
    }));
  },
  reorderBranchPart: (teeId, branchPartId, toIndex) => {
    set((state) => ({
      parts: state.parts.map((p) => {
        if (p.id !== teeId || (p.type !== 'tee' && p.type !== 'wye')) return p;
        const tee = p as any;
        const branch: Part[] = [...(tee.branch ?? [])];
        const from = branch.findIndex((b) => b.id === branchPartId);
        if (from < 0) return p;
        const [it] = branch.splice(from, 1);
        branch.splice(Math.max(0, Math.min(branch.length, toIndex)), 0, it);
        return { ...p, branch } as Part;
      }),
    }));
  },
  updateBranchPart: (teeId, branchPartId, patch) => {
    set((state) => ({
      parts: state.parts.map((p) => {
        if (p.id !== teeId || (p.type !== 'tee' && p.type !== 'wye')) return p;
        const tee = p as any;
        const branch = (tee.branch ?? []).map((b: Part) => (b.id === branchPartId ? ({ ...b, ...patch } as Part) : b));
        return { ...p, branch } as Part;
      }),
    }));
  },
  setBranchEnd: (teeId, end) => {
    set((state) => ({
      parts: state.parts.map((p) => (p.id === teeId && (p.type === 'tee' || p.type === 'wye') ? ({ ...p, branchEnd: end } as Part) : p)),
    }));
  },
}));

useStore.subscribe((s) => {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        parts: s.parts,
        air: s.air,
        pressureUnit: s.pressureUnit,
        startDir: s.startDir,
        anchorId: s.anchorId,
      })
    );
  } catch {
    /* storage full or blocked — the app still works in memory */
  }
});
