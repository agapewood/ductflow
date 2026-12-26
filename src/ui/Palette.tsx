import { useState } from 'react';
import type { ReactNode } from 'react';
import { useRef } from 'react';
import { useStore } from '../core/store';
import type { AxisDir, PartType } from '../core/types';
import { AXIS_DIRS, partTypeLabel } from '../core/types';

const ICONS: Record<string, ReactNode> = {
  axial: (
    <svg viewBox="0 0 40 40">
      <circle cx="20" cy="20" r="13" />
      <circle cx="20" cy="20" r="3.4" />
      <path d="M20 7v5M20 28v5M7 20h5M28 20h5M11 11l3.5 3.5M25.5 25.5L29 29M29 11l-3.5 3.5M14.5 25.5L11 29" />
    </svg>
  ),
  centrifugal: (
    <svg viewBox="0 0 40 40">
      <path d="M20 7a13 13 0 1 0 11 6.5" />
      <circle cx="20" cy="20" r="4" />
      <path d="M31 13.5h6v7" />
    </svg>
  ),
  pressure: (
    <svg viewBox="0 0 40 40">
      <circle cx="20" cy="20" r="13" />
      <path d="M8 15h24M8 25h24M20 7v26" />
    </svg>
  ),
  straight: (
    <svg viewBox="0 0 40 40">
      <rect x="4" y="14" width="32" height="12" rx="1" />
      <path d="M4 14v12M36 14v12" />
    </svg>
  ),
  elbow: (
    <svg viewBox="0 0 40 40">
      <path d="M9 32V19a10 10 0 0 1 10-10h12" />
      <path d="M9 32h10M31 9v10" />
    </svg>
  ),
  cone: (
    <svg viewBox="0 0 40 40">
      <path d="M6 12h8l12 6 8 2v-6" />
      <path d="M6 28h8l12-6 8-2" />
      <path d="M6 12v16M34 20v8" />
    </svg>
  ),
  tee: (
    <svg viewBox="0 0 40 40">
      <path d="M4 14h32v8H4z" />
      <path d="M17 22h6v12h-6z" />
      <path d="M4 14v8M36 14v8M17 34h6" />
    </svg>
  ),
  wye: (
    <svg viewBox="0 0 40 40">
      <path d="M4 16h32v8H4z" />
      <path d="M18 24l10 12h-6L14 24z" />
      <path d="M4 16v8M36 16v8" />
    </svg>
  ),
  damper: (
    <svg viewBox="0 0 40 40">
      <rect x="4" y="13" width="32" height="14" rx="1" />
      <path d="M14 13l6 14M26 13l-6 14" />
    </svg>
  ),
  cap: (
    <svg viewBox="0 0 40 40">
      <path d="M4 14h24v12H4z" />
      <path d="M28 12v16" />
      <circle cx="18" cy="20" r="2.2" />
    </svg>
  ),
};

const SOURCES: { type: PartType; label: string; sub: string }[] = [
  { type: 'axial', label: 'Axial fan', sub: 'duct-mounted, inline' },
  { type: 'centrifugal', label: 'Blower', sub: 'centrifugal, high static' },
  { type: 'pressure', label: 'Air source', sub: 'fixed pressure' },
];

const FITTINGS: { type: PartType; label: string; sub: string }[] = [
  { type: 'straight', label: 'Straight', sub: 'any length' },
  { type: 'elbow', label: 'Elbow', sub: 'sharp or sweep' },
  { type: 'cone', label: 'Cone', sub: 'reducer / expander' },
  { type: 'tee', label: 'Tee', sub: 'square branch / split' },
  { type: 'wye', label: 'Wye (Y)', sub: 'angled branch' },
  { type: 'damper', label: 'Damper', sub: 'throttle / balance' },
  { type: 'cap', label: 'End cap', sub: 'dead leg / orifice' },
];

export default function Palette() {
  const addToSide = useStore((s) => s.addToSide);
  const insertAfter = useStore((s) => s.insertAfter);
  const selectedId = useStore((s) => s.selectedId);
  const hasParts = useStore((s) => s.parts.length > 0);
  const branchTarget = useStore((s) => s.branchTarget);
  const parts = useStore((s) => s.parts);
  // The SIDE decides where a new fitting joins the run — the defining placement
  // choice, the same for every fitting. 'intake' = suction side (before the fan),
  // 'discharge' = output side (after the fan). A mid-run "insert after selected"
  // stays available as an explicit secondary action.
  const [side, setSide] = useState<'intake' | 'discharge'>('discharge');
  const [afterMode, setAfterMode] = useState(false);

  const place = (type: PartType) => {
    if (afterMode && selectedId) insertAfter(selectedId, type);
    else addToSide(side, type);
  };

  const Btn = ({ type, label, sub }: { type: PartType; label: string; sub: string }) => {
    const isSourceType = type === 'axial' || type === 'centrifugal' || type === 'pressure';
    const mainHasSource = parts.some((p) => p.type === 'axial' || p.type === 'centrifugal' || p.type === 'pressure');
    // Block ONLY what the solver cannot represent:
    //  - a second source (the model is single-source)
    //  - a tee/wye as the very first part (open inlet has no edge into it)
    // A tee/wye INSIDE a branch is allowed — that is a nested branch, and the
    // solver now builds it recursively (test_nested.ts).
    const onBranch = branchTarget.length > 0;
    const blocked =
      (isSourceType && (onBranch || mainHasSource))
      || (type === 'tee' || type === 'wye') && !onBranch && parts.length === 0;
    return (
      <button
        className="part-btn"
        onClick={() => place(type)}
        disabled={!!blocked}
        draggable={!blocked}
        onDragStart={(e) => {
          // dragging a palette item onto a branch block adds it THERE
          e.dataTransfer.setData(
            'application/x-ductflow-new',
            JSON.stringify({ type, fromPath: [] })
          );
          e.dataTransfer.effectAllowed = 'copy';
        }}
        title={blocked ? 'Not supported here — one source, and no junction as the first part' : `${label} — ${sub}`}
      >
        <span className="part-icon">{ICONS[type]}</span>
        <span className="part-text">
          <strong>{label}</strong>
          <small>{blocked ? (isSourceType ? 'one source only' : 'needs duct upstream') : sub}</small>
        </span>
        <span className="plus">+</span>
      </button>
    );
  };

  return (
    <div className="panel palette">
      <div className="panel-head">
        <h2>Parts</h2>
      </div>

      {/* WHICH SIDE of the system new fittings join. Intake = suction side (before
          the fan); Discharge = output side (after the fan). This is the primary
          placement choice and applies to every fitting, so a tee/wye lands on the
          side you named instead of having to be dragged up the tree. */}
      <div className="side-picker">
        <div className="seg">
          <button
            className={!afterMode && side === 'intake' ? 'on' : ''}
            onClick={() => { setAfterMode(false); setSide('intake'); }}
            title="Add to the suction side — upstream of the blower"
          >
            Add to intake
          </button>
          <button
            className={!afterMode && side === 'discharge' ? 'on' : ''}
            onClick={() => { setAfterMode(false); setSide('discharge'); }}
            title="Add to the output side — downstream of the blower"
          >
            Add to output
          </button>
        </div>
        <button
          className={`after-toggle ${afterMode ? 'on' : ''}`}
          onClick={() => setAfterMode((v) => !v)}
          disabled={!selectedId}
          title={selectedId ? 'Insert directly after the selected fitting instead' : 'Select a fitting first'}
        >
          insert after selected
        </button>
      </div>

      {/* STATUS — the majority of the flow logic is now correct and tested; the one
          remaining known bug is the 3-D flow particles. Say so plainly. */}
      <div className="known-issue" role="note">
        <strong>Status:</strong> pressures and flows are solved correctly (negative on
        the intake side, positive on the discharge side). <b>Known bug:</b> the 3-D
        flow <b>particles</b> are still unreliable — dots can be missing on a branch or
        stop at a junction. Trust the numbers, not the dots.
      </div>

      {/* WHERE new fittings go. A dropdown listing every run and branch, so the
          target is always visible and always reachable — the old one-line tray
          was easy to miss and made "add to a branch" feel broken. */}
      <AddTargetSelect />

      <h4 className="group-title">Source</h4>
      <div className="part-list">
        {SOURCES.map((s) => (
          <Btn key={s.type} {...s} />
        ))}
      </div>

      <h4 className="group-title">Fittings</h4>
      <div className="part-list">
        {FITTINGS.map((s) => (
          <Btn key={s.type} {...s} />
        ))}
      </div>
      {!hasParts && <p className="muted small-pad">Start with a fan or air source.</p>}

      <InletDir />

      <ChainList />
    </div>
  );
}

/**
 * Enumerate every place a fitting can be added: the main run plus each branch
 * chain, at any nesting depth. Addresses are the junction-id paths the store uses.
 */
function addTargets(parts: any[]): { path: string[]; label: string }[] {
  const out: { path: string[]; label: string }[] = [{ path: [], label: 'Main run' }];
  const walk = (chain: any[], prefix: string[], names: string[]) => {
    for (const p of chain) {
      if (p.type !== 'tee' && p.type !== 'wye') continue;
      const here = [...prefix, p.id];
      const label = `${[...names, p.name].join(' › ')} branch`;
      out.push({ path: here, label });
      walk(p.branch ?? [], here, [...names, p.name]);
    }
  };
  walk(parts, [], []);
  return out;
}

function AddTargetSelect() {
  const parts = useStore((s) => s.parts);
  const branchTarget = useStore((s) => s.branchTarget);
  const setBranchTargetByPath = useStore((s) => s.setBranchTargetByPath);
  const targets = addTargets(parts as any[]);
  const key = branchTarget.join('/');
  const known = targets.some((t) => t.path.join('/') === key);

  return (
    <div className={`add-context ${branchTarget.length ? 'on-branch' : ''}`}>
      <label className="add-target">
        <span>Add fittings to</span>
        <select
          value={known ? key : ''}
          onChange={(e) => {
            const hit = targets.find((t) => t.path.join('/') === e.target.value);
            setBranchTargetByPath(hit ? hit.path : []);
          }}
        >
          {targets.map((t) => (
            <option key={t.path.join('/') || 'trunk'} value={t.path.join('/')}>
              {t.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function InletDir() {  const startDir = useStore((s) => s.startDir);
  const setStartDir = useStore((s) => s.setStartDir);
  const anchorId = useStore((s) => s.anchorId);
  return (
    <div className="inlet-dir">
      <span className="field-label">
        {anchorId ? 'Pinned device axis' : 'Inlet faces (rotates whole run)'}
      </span>
      <div className="seg small axisseg">
        {AXIS_DIRS.map((d) => (
          <button key={d} className={startDir === d ? 'on' : ''} onClick={() => setStartDir(d as AxisDir)}>
            {d.toUpperCase()}
          </button>
        ))}
      </div>
      {anchorId && <small className="hint">Device is pinned at the origin; the ducting rotates around it.</small>}
      <small className="axis-legend">X = horizontal · Y = vertical · Z = depth</small>
    </div>
  );
}

function ChainList() {
  const parts = useStore((s) => s.parts);
  const selectedId = useStore((s) => s.selectedId);
  const select = useStore((s) => s.select);
  const remove = useStore((s) => s.remove);
  const move = useStore((s) => s.move);
  const reorder = useStore((s) => s.reorder);
  const anchorId = useStore((s) => s.anchorId);
  const branchTarget = useStore((s) => s.branchTarget);
  const [open, setOpen] = useState(true);
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ index: number; before: boolean } | null>(null);
  const listRef = useRef<HTMLOListElement>(null);

  /** pointer-based reordering: works with mouse, pen and touch */
  const beginDrag = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    const startY = e.clientY;
    let active = false;

    const targetAt = (y: number) => {
      const rows = Array.from(listRef.current?.querySelectorAll('li.chain-group > .chain-row') ?? []);
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i].getBoundingClientRect();
        if (y >= r.top && y <= r.bottom) {
          return { index: i, before: y < r.top + r.height / 2 };
        }
      }
      if (!rows.length) return null;
      const first = rows[0].getBoundingClientRect();
      if (y < first.top) return { index: 0, before: true };
      return { index: rows.length - 1, before: false };
    };

    const onMove = (ev: PointerEvent) => {
      if (!active && Math.abs(ev.clientY - startY) < 5) return;
      active = true;
      setDragId(id);
      const t = targetAt(ev.clientY);
      if (t) setDrop(t);
    };

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (active) {
        const t = targetAt(ev.clientY);
        if (t) {
          let to = t.before ? t.index : t.index + 1;
          const from = parts.findIndex((p) => p.id === id);
          if (from >= 0 && from < to) to -= 1;
          reorder(id, to);
        }
      }
      setDragId(null);
      setDrop(null);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const samePath = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

  return (
    <div className="chain">
      <button className="chain-head" onClick={() => setOpen((o) => !o)}>
        <span>{open ? '▾' : '▸'} Run ({parts.length})</span>
        <small>inlet → outlet · drag to reorder</small>
      </button>
      {open && (
        <ol className="chain-list" ref={listRef}>
          {parts.map((p, i) => {
            const isJunction = p.type === 'tee' || p.type === 'wye';
            return (
              <li key={p.id} className="chain-group">
                <div
                  onPointerDown={(e) => beginDrag(e, p.id)}
                  className={[
                    'chain-row',
                    p.id === selectedId ? 'sel' : '',
                    dragId === p.id ? 'dragging' : '',
                    drop?.index === i ? (drop.before ? 'drop-before' : 'drop-after') : '',
                  ].filter(Boolean).join(' ')}
                  onClick={() => select(p.id)}
                >
                  <span className="grip" title="Drag to reorder">⠿</span>
                  <span className="idx">{i}</span>
                  <span className="cname">
                    <strong>
                      {anchorId === p.id && <span className="pinmark" title="Pinned in space">📌 </span>}
                      {branchTarget[branchTarget.length - 1] === p.id && (
                        <span className="pinmark" title="New fittings go to this branch">◎ </span>
                      )}
                      {p.name}
                    </strong>
                    <small>{partTypeLabel(p)}</small>
                  </span>
                  <span className="cbtns">
                    <button title="Move earlier" onClick={(e) => { e.stopPropagation(); move(p.id, -1); }}>↑</button>
                    <button title="Move later" onClick={(e) => { e.stopPropagation(); move(p.id, 1); }}>↓</button>
                    <button title="Delete" onClick={(e) => { e.stopPropagation(); remove(p.id); }}>×</button>
                  </span>
                </div>

                {isJunction && (
                  <BranchBlock
                    owner={p}
                    path={[p.id]}
                    depth={0}
                    branchTarget={branchTarget}
                    selectedId={selectedId}
                    select={select}
                  />
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/**
 * One branch chain, rendered recursively so a tee inside a branch shows its own
 * sub-branch (nested branches). Each block is also a DROP TARGET: dragging a
 * fitting from the palette or another row onto it moves it into that branch.
 */
function BranchBlock({
  owner,
  path,
  depth,
  branchTarget,
  selectedId,
  select,
}: {
  owner: any;
  path: string[];
  depth: number;
  branchTarget: string[];
  selectedId: string | null;
  select: (id: string | null) => void;
}) {
  const setBranchTargetByPath = useStore((s) => s.setBranchTargetByPath);
  const removeBranchPart = useStore((s) => s.removeBranchPart);
  const addBranchPart = useStore((s) => s.addBranchPart);
  const updateBranchPart = useStore((s) => s.updateBranchPart);
  const setBranchEndByPath = useStore((s) => s.setBranchEnd);
  const moveToBranch = useStore((s) => s.moveToBranch);
  const [hover, setHover] = useState(false);
  const br: any[] = owner.branch ?? [];
  const end = owner.branchEnd ?? 'open';
  const isTarget =
    branchTarget.length === path.length && branchTarget.every((x, i) => x === path[i]);

  return (
    <div
      className={`branch-block ${hover ? 'drop-target' : ''}`}
      style={{ marginLeft: depth * 12 }}
      onDragOver={(e) => {
        // accept both an existing fitting (move) and a palette item (add here)
        if (
          !e.dataTransfer.types.includes('application/x-ductflow-part') &&
          !e.dataTransfer.types.includes('application/x-ductflow-new')
        ) return;
        e.preventDefault();
        setHover(true);
      }}
      onDragLeave={() => setHover(false)}
      onDrop={(e) => {
        setHover(false);
        const moving = e.dataTransfer.getData('application/x-ductflow-part');
        const fresh = e.dataTransfer.getData('application/x-ductflow-new');
        if (!moving && !fresh) return;
        e.preventDefault();
        // MUST stop here: branch blocks are nested in the DOM, so without this the
        // drop also fires on every ancestor block and adds a copy at each level.
        e.stopPropagation();
        try {
          if (moving) {
            const { partId, fromPath } = JSON.parse(moving) as { partId: string; fromPath: string[] };
            moveToBranch(fromPath, partId, path);
          } else {
            const { type } = JSON.parse(fresh) as { type: PartType };
            addBranchPart(path, type);
          }
          // full address, not just the last id — a nested target needs the whole path
          setBranchTargetByPath(path);
        } catch {
          /* ignore malformed payloads */
        }
      }}
    >
      <div
        className={`branch-head ${isTarget ? 'target' : ''}`}
        onClick={() => { setBranchTargetByPath(path); select(owner.id); }}
        title="Select to add fittings to this branch"
      >
        <span>↳ branch{isTarget ? ' · adding here' : ''}</span>
        <select
          value={end}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => setBranchEndByPath(path, e.target.value as 'open' | 'cap')}
        >
          <option value="open">open to room</option>
          <option value="cap">sealed cap</option>
        </select>
      </div>
      {br.length === 0 ? (
        <div className="branch-empty">
          stub {Math.round(owner.branchLength ?? 0)}″ — add a fitting, or drag one here
        </div>
      ) : (
        <ol className="branch-list">
          {br.map((bp, bi) => (
            <li key={bp.id}>
              <div
                className={`branch-row ${bp.id === selectedId ? 'sel' : ''}`}
                onClick={() => { setBranchTargetByPath(path); select(bp.id); }}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(
                    'application/x-ductflow-part',
                    JSON.stringify({ partId: bp.id, fromPath: path })
                  );
                  e.dataTransfer.effectAllowed = 'move';
                }}
              >
                <span className="idx">{bi}</span>
                <span className="cname">
                  <strong>{bp.name}</strong>
                  <small>{partTypeLabel(bp)}</small>
                </span>
                <span className="cbtns">
                  <button
                    title="Edit branch diameter"
                    onClick={(e) => {
                      e.stopPropagation();
                      const d = Math.round(((bp.diameter ?? 6) + 1) * 2) / 2;
                      updateBranchPart(path, bp.id, { diameter: d } as any);
                    }}
                  >
                    ⌀
                  </button>
                  <button title="Remove from branch" onClick={(e) => { e.stopPropagation(); removeBranchPart(path, bp.id); }}>×</button>
                </span>
              </div>
              {(bp.type === 'tee' || bp.type === 'wye') && (
                <BranchBlock
                  owner={bp}
                  path={[...path, bp.id]}
                  depth={depth + 1}
                  branchTarget={branchTarget}
                  selectedId={selectedId}
                  select={select}
                />
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
