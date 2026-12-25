import { create } from 'zustand';
import type { AirSettings, AxisDir, BranchEnd, Part, PartType, TeePart } from './types';
import { isSource } from './types';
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
  flowMode: 'supply',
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
   * Where new fittings go. [] = the main (spine) run; [teeId] = that tee's branch;
   * [teeA, teeB] = the tee nested in teeA's branch. This is the "adding to: main
   * run vs Tee 1 › Tee 2 branch" context from the two design reviews, extended to
   * nested branches.
   */
  branchTarget: string[];
  add: (type: PartType) => void;
  /**
   * Add a fitting to an explicit SIDE of the system. `intake` places it on the
   * suction side (upstream of the source — the end nearest the source), `discharge`
   * on the output side (downstream of the source). With no source yet, a discharge
   * add simply appends. This is the primary placement action: the side decides
   * which half of the run the fitting joins, so a junction never lands on the wrong
   * side or needs dragging up the tree.
   */
  addToSide: (side: 'intake' | 'discharge', type: PartType) => void;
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
  setBranchTargetByPath: (path: string[]) => void;
  /** clear branchTarget if it no longer addresses a live chain */
  validateTarget: () => void;
  // ---- branch-chain editing (address parts inside a tee's branch[]) ----
  // `path` addresses a nested chain: [] = the trunk, [teeId] = that tee's branch,
  // [teeA, teeB] = the branch of the tee living inside teeA's branch, etc. The
  // nested-branch model is a tree of ordered runs, so an address is the chain of
  // owning junction ids, not a single owner.
  addBranchPart: (path: string[], type: PartType) => void;
  removeBranchPart: (path: string[], branchPartId: string) => void;
  reorderBranchPart: (path: string[], branchPartId: string, toIndex: number) => void;
  updateBranchPart: (path: string[], branchPartId: string, patch: Partial<Part>) => void;
  setBranchEnd: (path: string[], end: BranchEnd) => void;
  /** move a branch part onto another chain (drag a fitting onto a tee/branch) */
  moveToBranch: (fromPath: string[], partId: string, toPath: string[]) => void;
  /** move a part from a branch back onto the main run, after `afterId` */
  moveToTrunk: (path: string[], partId: string, afterId?: string) => void;
}

/** Find an ordered chain by address. `path=[]` returns the trunk itself. */
export function chainAt(parts: Part[], path: string[]): Part[] | null {
  if (path.length === 0) return parts;
  let chain: Part[] = parts;
  for (let d = 0; d < path.length; d++) {
    const owner = chain.find((p) => p.id === path[d]);
    if (!owner || (owner.type !== 'tee' && owner.type !== 'wye')) return null;
    const next = ((owner as TeePart).branch ?? []) as Part[];
    if (d === path.length - 1) return next;
    chain = next;
  }
  return null;
}

/** Return a new trunk with the chain at `path` replaced by `fn(oldChain)`. */
function setChainAt(parts: Part[], path: string[], fn: (chain: Part[]) => Part[]): Part[] {
  if (path.length === 0) return fn(parts);
  const [ownerId, ...rest] = path;
  return parts.map((p) => {
    if (p.id !== ownerId || (p.type !== 'tee' && p.type !== 'wye')) return p;
    const tee = p as TeePart;
    const current = (tee.branch ?? []) as Part[];
    const replaced = setChainAt(current, rest, fn);
    return { ...tee, branch: replaced } as Part;
  });
}

/** Deepest junction nested inside a branch chain — used to reach its innermost end. */
function lastJunction(chain: Part[]): Part | undefined {
  const t = chain[chain.length - 1];
  return t && (t.type === 'tee' || t.type === 'wye') ? t : undefined;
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
  branchTarget: [],

  add: (type) => {
    const { parts, branchTarget } = get();
    // branch context: append to the targeted chain instead of the spine
    if (branchTarget.length > 0) { get().addBranchPart(branchTarget, type); return; }
    if (parts.length === 0 && !['axial', 'centrifugal', 'pressure'].includes(type)) return;
    const d = endDiameter(parts);
    const part = defaultPart(type, d, nextId(), nameFor(parts, type));
    set({ parts: [...parts, part], selectedId: part.id });
  },

  addToSide: (side, type) => {
    const { parts, branchTarget } = get();
    // A junction inside a branch is a nested tee: place it at the end of that chain.
    if (branchTarget.length > 0) {
      get().addBranchPart(branchTarget, type);
      return;
    }
    const srcIdx = parts.findIndex((p) => isSource(p));
    // No source yet: everything is "before" the fan. Intake means a new lead-in,
    // discharge simply appends; either way the fitting has an upstream bore.
    if (srcIdx < 0) {
      if (parts.length === 0 && !['axial', 'centrifugal', 'pressure'].includes(type)) return;
      const d = endDiameter(parts);
      const part = defaultPart(type, d, nextId(), nameFor(parts, type));
      if (side === 'intake') set({ parts: [part, ...parts], selectedId: part.id });
      else set({ parts: [...parts, part], selectedId: part.id });
      return;
    }
    // Add at the far end of the chosen side: intake -> immediately BEFORE the source
    // (the end of the suction run nearest the fan); discharge -> immediately AFTER
    // the source only if nothing follows else the end of the run.
    let idx: number;
    let d: number;
    if (side === 'intake') {
      idx = srcIdx;                                   // insert before the source
      d = srcIdx > 0 ? localShape(parts[srcIdx - 1]).dOut : localShape(parts[srcIdx]).dIn;
    } else {
      idx = parts.length;                             // append at the discharge end
      d = srcIdx + 1 <= parts.length - 1
        ? localShape(parts[parts.length - 1]).dOut
        : localShape(parts[srcIdx]).dOut;
    }
    const part = defaultPart(type, d, nextId(), nameFor(parts, type));
    const next = [...parts];
    next.splice(idx, 0, part);
    set({ parts: next, selectedId: part.id });
  },

  insertAfter: (id, type) => {
    const { parts, branchTarget } = get();
    // branch context: insert into the targeted chain after `id`
    if (branchTarget.length > 0) {
      const chain = chainAt(parts, branchTarget);
      const at = chain ? chain.findIndex((p) => p.id === id) : -1;
      if (chain && at >= 0) {
        const part = defaultPart(type, localShape(chain[at]).dOut, nextId(), nameFor(chain, type));
        const next = [...chain];
        next.splice(at + 1, 0, part);
        set({ parts: setChainAt(parts, branchTarget, () => next), selectedId: part.id });
        return;
      }
      get().addBranchPart(branchTarget, type);
      return;
    }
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

  /** drop any branch target that no longer addresses a live chain */
  validateTarget: () => {
    const { branchTarget, parts } = get();
    if (branchTarget.length === 0) return;
    if (!chainAt(parts, branchTarget)) set({ branchTarget: [] });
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
      branchTarget: [],
    }),
  reset: () => {
    const parts = demoChain();
    set({
      parts,
      selectedId: parts[0]?.id ?? null,
      air: { ...DEFAULT_AIR },
      startDir: '+x',
      anchorId: null,
      branchTarget: [],
    });
  },
  setAir: (patch) => set({ air: { ...get().air, ...patch } }),
  setPressureUnit: (pressureUnit) => set({ pressureUnit }),
  setStartDir: (startDir) => set({ startDir }),
  setAnchor: (anchorId) => set({ anchorId }),
  setBranchTarget: (teeId) => set({ branchTarget: teeId ? [teeId] : [] }),
  /** target a branch by its FULL address, so nested branches work */
  setBranchTargetByPath: (path: string[]) => set({ branchTarget: [...path] }),
  addBranchPart: (path, type) => {
    set((state) => {
      const chain = chainAt(state.parts, path);
      if (!chain) return {};
      // Sources are refused inside a branch (the solver is single-source); a
      // tee/wye is now ALLOWED — that is what makes nested branches possible.
      if (type === 'axial' || type === 'centrifugal' || type === 'pressure') return {};
      // the owning junction supplies the branch bore for the first fitting
      const ownerId = path[path.length - 1];
      const ownerPart = ownerId ? findIn(chain, ownerId) ?? findDeep(state.parts, ownerId) : undefined;
      const tee = ownerPart as TeePart | undefined;
      const upstream = chain.length
        ? localShape(chain[chain.length - 1]).dOut
        : tee?.branchDiameter ?? 12;
      const bp = defaultPart(type, upstream, nextId(), nameFor(chain, type));
      const next = [...chain, bp];
      return {
        parts: setChainAt(state.parts, path, () => next),
        selectedId: bp.id,
      };
    });
  },
  removeBranchPart: (path, branchPartId) => {
    set((state) => {
      const chain = chainAt(state.parts, path);
      if (!chain) return {};
      const parts = setChainAt(state.parts, path, (c) => c.filter((b) => b.id !== branchPartId));
      // deleting the junction that owns the current target must clear the target,
      // or every later Add silently no-ops against a chain that no longer exists
      const stillValid = chainAt(parts, state.branchTarget) !== null;
      return {
        parts,
        selectedId: state.selectedId === branchPartId ? null : state.selectedId,
        branchTarget: stillValid ? state.branchTarget : [],
      };
    });
  },
  reorderBranchPart: (path, branchPartId, toIndex) => {
    set((state) => {
      const chain = chainAt(state.parts, path);
      if (!chain) return {};
      const from = chain.findIndex((b) => b.id === branchPartId);
      if (from < 0) return {};
      const next = [...chain];
      const [it] = next.splice(from, 1);
      next.splice(Math.max(0, Math.min(next.length, toIndex)), 0, it);
      return { parts: setChainAt(state.parts, path, () => next) };
    });
  },
  updateBranchPart: (path, branchPartId, patch) => {
    set((state) => {
      const chain = chainAt(state.parts, path);
      if (!chain) return {};
      return {
        parts: setChainAt(state.parts, path, (c) =>
          c.map((b) => (b.id === branchPartId ? ({ ...b, ...patch } as Part) : b))
        ),
      };
    });
  },
  setBranchEnd: (path, end) => {
    set((state) => {
      const ownerId = path[path.length - 1];
      if (!ownerId) return {};
      return {
        parts: mapPartDeep(state.parts, ownerId, (p) =>
          p.type === 'tee' || p.type === 'wye' ? ({ ...p, branchEnd: end } as Part) : p
        ),
      };
    });
  },

  /** Drag a fitting from anywhere onto another chain (a tee row = its branch). */
  moveToBranch: (fromPath, partId, toPath) => {
    set((state) => {
      const dest = chainAt(state.parts, toPath);
      const src = chainAt(state.parts, fromPath);
      if (!dest || !src) return {};
      const item = src.find((p) => p.id === partId);
      if (!item) return {};
      // refuse moving a junction into its own subtree (would make a cycle)
      if (ownsPath(item, toPath)) return {};
      const without = setChainAt(state.parts, fromPath, (c) => c.filter((b) => b.id !== partId));
      // If the destination disappeared with the removal, abort rather than
      // silently lose the fitting. (Defence in depth: ownsPath should prevent it.)
      if (!chainAt(without, toPath)) return {};
      const ownerId = toPath[toPath.length - 1];
      const ownerPart = ownerId ? findDeep(without, ownerId) : undefined;
      const tee = ownerPart as TeePart | undefined;
      const upstream = dest.length ? localShape(dest[dest.length - 1]).dOut : tee?.branchDiameter ?? 12;
      // if the fitting's bore does not match the leg, resize it so the joint closes
      const resized = resizeTo(item, upstream);
      return { parts: setChainAt(without, toPath, (c) => [...c, resized]), selectedId: partId };
    });
  },

  moveToTrunk: (path, partId, afterId) => {
    set((state) => {
      if (path.length === 0) return {};
      const src = chainAt(state.parts, path);
      if (!src) return {};
      const item = src.find((p) => p.id === partId);
      if (!item) return {};
      const without = setChainAt(state.parts, path, (c) => c.filter((b) => b.id !== partId));
      const trunk = [...without];
      const at = afterId ? trunk.findIndex((p) => p.id === afterId) : -1;
      const upstream = at >= 0 ? localShape(trunk[at]).dOut : endDiameter(trunk);
      trunk.splice(at >= 0 ? at + 1 : trunk.length, 0, resizeTo(item, upstream));
      return { parts: trunk, branchTarget: [], selectedId: partId };
    });
  },
}));

/** find a part inside an ordered chain */
function findIn(chain: Part[], id: string): Part | undefined {
  return chain.find((p) => p.id === id);
}

/** find a part anywhere in the tree (trunk, branches at any depth) */
export function findDeep(parts: Part[], id: string): Part | undefined {
  for (const p of parts) {
    if (p.id === id) return p;
    if (p.type === 'tee' || p.type === 'wye') {
      const hit = findDeep(((p as TeePart).branch ?? []) as Part[], id);
      if (hit) return hit;
    }
  }
  return undefined;
}

/**
 * Address a part: which chain holds it and where inside that chain. A trunk part
 * returns `{ path: [], index }`. A branch fitting returns the chain of junction
 * ids plus its index, which is exactly what the branch mutators take.
 */
export function pathToPart(
  parts: Part[],
  id: string
): { path: string[]; index: number; chain: Part[] } | null {
  const walk = (chain: Part[], path: string[]): { path: string[]; index: number; chain: Part[] } | null => {
    for (let i = 0; i < chain.length; i++) {
      const p = chain[i];
      if (p.id === id) return { path, index: i, chain };
      if (p.type === 'tee' || p.type === 'wye') {
        const hit = walk(((p as TeePart).branch ?? []) as Part[], [...path, p.id]);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(parts, []);
}

/** map a part anywhere in the tree */
function mapPartDeep(parts: Part[], id: string, fn: (p: Part) => Part): Part[] {
  return parts.map((p) => {
    if (p.id === id) return fn(p);
    if (p.type === 'tee' || p.type === 'wye') {
      const branch = ((p as TeePart).branch ?? []) as Part[];
      const mapped = mapPartDeep(branch, id, fn);
      return mapped === branch ? p : ({ ...p, branch: mapped } as Part);
    }
    return p;
  });
}

/**
 * true when moving `owner` into `toPath` would make a cycle — i.e. `toPath`
 * addresses `owner` itself or anything inside its subtree.
 *
 * `toPath` is an ABSOLUTE address from the trunk, so build the candidate's
 * descendant addresses the same way. (The earlier version prefixed every
 * descendant with the junction's own id, which never matched an absolute path,
 * so the guard silently allowed dropping a junction into its own branch — the
 * move then removed the junction and could not reinsert it, deleting the subtree.)
 */
function ownsPath(owner: Part, toPath: string[]): boolean {
  if (owner.type !== 'tee' && owner.type !== 'wye') return false;
  const target = toPath.join('/');
  // the destination is the junction itself, or sits inside its own branch tree
  if (toPath[toPath.length - 1] === owner.id) return true;
  const walk = (chain: Part[], pfx: string[]): boolean => {
    for (const p of chain) {
      if (p.type === 'tee' || p.type === 'wye') {
        const here = [...pfx, p.id];
        if (here.join('/') === target) return true;
        if (walk(((p as TeePart).branch ?? []) as Part[], here)) return true;
      }
    }
    return false;
  };
  return walk(((owner as TeePart).branch ?? []) as Part[], [owner.id]);
}

/**
 * Resize a fitting to a new bore so a drag between legs leaves no step change.
 * A cone gets its INLET set to the destination bore (its job is still to
 * transition to its own outlet); the earlier version set the inlet to the cone's
 * old outlet, which left an uncounted step at the upstream joint.
 */
function resizeTo(p: Part, d: number): Part {
  switch (p.type) {
    case 'cone':
      return { ...p, diameterIn: d } as Part;
    case 'tee':
    case 'wye':
      return { ...p, diameter: d } as Part;
    default:
      return { ...p, diameter: d } as Part;
  }
}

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
