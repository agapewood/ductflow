export type PartType =
  | 'axial'
  | 'centrifugal'
  | 'pressure'
  | 'straight'
  | 'elbow'
  | 'cone'
  | 'tee'
  | 'wye'
  | 'damper'
  | 'cap';

export type MaterialKey =
  | 'galvanized'
  | 'aluminum'
  | 'stainless'
  | 'flex'
  | 'pvc'
  | 'concrete';

export interface AirSettings {
  tempF: number;
  altitudeFt: number;
  material: MaterialKey;
  /** inlet loss coefficient at the source intake: 0.05 bellmouth, 0.5 sharp */
  entranceK: number;
  /**
   * Which way the system moves air.
   *
   * 'supply' (default): the fan pushes. The trunk's start is the open inlet, and
   *   every branch/trunk discharge vents to the room.
   * 'exhaust': the fan pulls. The open ends (drops, hoods, grilles) are INLETS
   *   bringing room air in, and the trunk's far end is the exhaust outlet. Each
   *   open mouth then carries its own entrance loss instead of one entrance at
   *   the trunk start, and the exhaust outlet loses its exit velocity pressure.
   *
   * Without this the solver silently treats a shop extractor as a blower: the
   * drops read a few percent of the flow instead of carrying balanced inlet air.
   */
  flowMode?: 'supply' | 'exhaust';
  /** optional uniform override of the pressure color scale (in. w.g.) */
  scaleMode: 'auto' | 'manual';
  scaleMin: number;
  scaleMax: number;
}

export interface Rotation3 {
  /** rotation about the fitting's local X (the flow axis), degrees */
  x: number;
  /** rotation about the fitting's local Y, degrees */
  y: number;
  /** rotation about the fitting's local Z, degrees */
  z: number;
}

interface PartBase {
  id: string;
  name: string;
  /** legacy rotation about the incoming centerline, degrees (kept for old runs) */
  roll: number;
  /**
   * Per-fitting local rotation at its inlet joint, degrees about the local
   * X (flow), Y and Z axes. The fitting's geometry is generated from its inlet
   * frame plus this rotation, so joints always stay connected. Applied after the
   * fitting's own intrinsic bend (elbow angle / wye). Omitted = no rotation.
   */
  rotation?: Rotation3;
}

export interface StraightPart extends PartBase {
  type: 'straight';
  diameter: number;
  length: number;
}

export type AxisDir = '+x' | '-x' | '+y' | '-y' | '+z' | '-z';
export type BendDir = AxisDir | 'free';

export const AXIS_DIRS: AxisDir[] = ['+x', '-x', '+y', '-y', '+z', '-z'];

/** older saved runs used up/down/left/right; map them onto world axes */
const LEGACY_BEND: Record<string, AxisDir> = {
  up: '+y',
  down: '-y',
  left: '-z',
  right: '+z',
};

export function normalizeBend(b: string | undefined | null): BendDir {
  if (!b) return 'free';
  if (b in LEGACY_BEND) return LEGACY_BEND[b];
  if ((AXIS_DIRS as string[]).includes(b)) return b as AxisDir;
  return 'free';
}

export interface ElbowPart extends PartBase {
  type: 'elbow';
  diameter: number;
  /** bend angle in degrees, 5..90 typical, up to 180 */
  angle: number;
  /** sharp = mitered corner, sweep = smooth constant-radius bend */
  kind: 'sharp' | 'sweep';
  /** inside radius of the bend, inches (sweep only) */
  insideRadius: number;
  /**
   * World-referenced bend direction, e.g. '+x' means the elbow turns toward
   * world +X no matter how the upstream run is oriented. 'free' uses `roll`,
   * measured about the incoming centerline. Omitted = 'free' (older runs keep
   * their exact geometry).
   */
  bend?: BendDir;
}

export interface ConePart extends PartBase {
  type: 'cone';
  diameterIn: number;
  diameterOut: number;
  length: number;
}

/**
 * A tee / branch fitting. This is the only part that turns a series run into a
 * graph: it has three ports — through-in, through-out and branch — so flow can
 * split (or merge). The through run behaves like short straight duct; the branch
 * takes a portion of the flow as a duct tee. Solved by the nodal solver.
 *
 *   through-in ──► through-out      (main line, keeps going)
 *          │
 *          ▼ branch
 */
/** How a branch run terminates. 'open' = free discharge to room; 'cap' = sealed. */
export type BranchEnd = 'open' | 'cap';

export interface TeePart extends PartBase {
  type: 'tee';
  /** main-line (through) bore */
  diameter: number;
  /** branch bore */
  branchDiameter: number;
  /**
   * NOMINAL branch flow fraction, 0..1. Only an initial guess for the tee K; the
   * solver reports the NATURAL split. Does NOT force the split.
   */
  split: number;
  /** fallback branch length (inches) when `branch` is not supplied */
  branchLength: number;
  /** angle between the branch and the through line, degrees */
  branchAngle: number;
  /**
   * Mirror the branch to the other side of the trunk (local -Y instead of +Y).
   * A pure orientation change: the branch angle magnitude and therefore the loss
   * coefficient are unchanged, so a flip never moves the numbers — it only puts
   * the leg where the real installation needs it.
   */
  branchFlip?: boolean;
  /**
   * Optional REAL branch run: an ordered list of fittings off the tee's branch
   * port, ending at `branchEnd`. When present this REPLACES the default stub, so
   * the branch can be a real duct (straights, elbows, cones, dampers) to a known
   * termination. Its first fitting's inlet diameter should be `branchDiameter`.
   */
  branch?: Part[];
  /** how the branch run terminates (default 'open' if branch present) */
  branchEnd?: BranchEnd;
}

/**
 * A wye (Y) fitting: like a tee, but the branch leaves at an acute angle (typ.
 * 20–60°) instead of 90°, so it has a lower branch loss. Same three ports and
 * the same split semantics as a tee; solved nodally. The wye's `branchAngle`
 * drives the loss; a wye is just a tee whose branch angle is acute.
 */
export interface WyePart extends PartBase {
  type: 'wye';
  diameter: number;
  branchDiameter: number;
  /** volumetric share leaving through the branch, 0..1 (nominal target) */
  split: number;
  /** fallback branch length when `branch` is not supplied */
  branchLength: number;
  /** angle between the branch and the main line, degrees (e.g. 30, 45) */
  branchAngle: number;
  /** mirror the branch to the other side of the main line (see TeePart) */
  branchFlip?: boolean;
  /** optional REAL branch run (see TeePart.branch) */
  branch?: Part[];
  /** how the branch run terminates (default 'open' if branch present) */
  branchEnd?: BranchEnd;
}

export interface FanPart extends PartBase {
  type: 'axial' | 'centrifugal';
  diameter: number;
  mode: 'cfm' | 'curve';
  /** setpoint when mode = cfm */
  cfm: number;
  /** fan curve: free-delivery flow and shutoff static pressure */
  maxCfm: number;
  maxSp: number;
  /**
   * Optional: the flow (CFM) at which this fan's curve reaches its PEAK pressure,
   * read from the manufacturer's published curve. Used only for the stall-margin
   * check — without it the tool reports stall margin as "unknown" (a two-parameter
   * cartoon curve has no reliable peak).
   */
  peakCfm?: number;
  /** optional blade-pass frequency inputs (for surge/BPF checks) */
  rpm?: number;
  blades?: number;
}

export interface PressureSourcePart extends PartBase {
  type: 'pressure';
  diameter: number;
  /** static pressure delivered at the source outlet, in. w.g. */
  pressure: number;
}

/**
 * An inline damper / adjustable obstruction. Closing it raises its loss sharply
 * and leaves a trapped dead volume behind the blade, which buffers pressure (and
 * is what the surge model charges against blade-pass frequency). Flow area scales
 * with (1 - closed); K blows up as it shuts.
 */
export interface DamperPart extends PartBase {
  type: 'damper';
  diameter: number;
  /** fraction closed, 0 = wide open, 1 = fully shut (0.95 max used internally) */
  closed: number;
  /** apparent dead-space depth behind the blade (inches), for trapped volume */
  deadSpace: number;
}

/**
 * An end cap on a dead leg. A plain cap closes the branch (no through-flow). If
 * a hole is set, the cap becomes an orifice: a small metered flow bleeds through
 * to the next section. The capped length acts as a trapped buffer volume.
 */
export interface CapPart extends PartBase {
  type: 'cap';
  diameter: number;
  /** hole diameter in the cap, inches; 0 = fully sealed */
  holeDiameter: number;
}

export type SourcePart = FanPart | PressureSourcePart;
export type Part = StraightPart | ElbowPart | ConePart | TeePart | WyePart | DamperPart | CapPart | SourcePart;

export const isSource = (p: Part): p is SourcePart =>
  p.type === 'axial' || p.type === 'centrifugal' || p.type === 'pressure';

export const isFan = (p: Part): p is FanPart =>
  p.type === 'axial' || p.type === 'centrifugal';

export function outletDiameter(p: Part): number {
  switch (p.type) {
    case 'cone':
      return p.diameterOut;
    case 'elbow':
      return p.diameter;
    case 'straight':
      return p.diameter;
    case 'tee':
    case 'wye':
      return p.diameter;
    case 'damper':
      return p.diameter;
    case 'cap':
      return p.diameter;
    default:
      return p.diameter;
  }
}

export function inletDiameter(p: Part): number {
  switch (p.type) {
    case 'cone':
      return p.diameterIn;
    case 'tee':
    case 'wye':
      return p.diameter;
    case 'damper':
      return p.diameter;
    case 'cap':
      return p.diameter;
    default:
      return p.diameter;
  }
}

export function partTypeLabel(p: Part): string {
  switch (p.type) {
    case 'axial':
      return 'Ducted axial fan';
    case 'centrifugal':
      return 'Centrifugal blower';
    case 'pressure':
      return 'Air source';
    case 'straight':
      return 'Straight';
    case 'elbow':
      return p.kind === 'sharp' ? `Sharp ${p.angle}° elbow` : `Sweep ${p.angle}° elbow`;
    case 'cone':
      return 'Cone / transition';
    case 'tee':
      return `Tee — ${p.branchDiameter}" branch`;
    case 'wye':
      return `Wye ${p.branchAngle}° — ${p.branchDiameter}" branch`;
    case 'damper':
      return `Damper — ${Math.round(p.closed * 100)}% closed`;
    case 'cap':
      return p.holeDiameter > 0 ? `End cap — ${p.holeDiameter}" hole` : 'End cap — sealed';
  }
}
