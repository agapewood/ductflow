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
  const add = useStore((s) => s.add);
  const insertAfter = useStore((s) => s.insertAfter);
  const selectedId = useStore((s) => s.selectedId);
  const hasParts = useStore((s) => s.parts.length > 0);
  const branchTargetId = useStore((s) => s.branchTargetId);
  const setBranchTarget = useStore((s) => s.setBranchTarget);
  const parts = useStore((s) => s.parts);
  const [mode, setMode] = useState<'end' | 'after'>('end');

  const branchTee = branchTargetId ? parts.find((p) => p.id === branchTargetId) : undefined;

  const place = (type: PartType) => {
    if (mode === 'after' && selectedId) insertAfter(selectedId, type);
    else add(type);
  };

  const Btn = ({ type, label, sub }: { type: PartType; label: string; sub: string }) => {
    const isSourceType = type === 'axial' || type === 'centrifugal' || type === 'pressure';
    const mainHasSource = parts.some((p) => p.type === 'axial' || p.type === 'centrifugal' || p.type === 'pressure');
    // Block what the solver cannot represent (Grok UI refusals):
    //  - a second source (main run or branch): the solver doesn't solve multi-source
    //  - a nested tee/wye on a branch (recursion not implemented)
    //  - a tee/wye as the very first part (open inlet has no edge into it)
    const blocked =
      (isSourceType && (branchTee ? true : mainHasSource))
      || (branchTee && (type === 'tee' || type === 'wye'))
      || (!branchTee && (type === 'tee' || type === 'wye') && parts.length === 0);
    return (
      <button
        className="part-btn"
        onClick={() => place(type)}
        disabled={!!blocked}
        title={blocked ? 'Not supported on a branch in this version' : `${label} — ${sub}`}
      >
        <span className="part-icon">{ICONS[type]}</span>
        <span className="part-text">
          <strong>{label}</strong>
          <small>{blocked ? 'not on a branch' : sub}</small>
        </span>
        <span className="plus">+</span>
      </button>
    );
  };

  return (
    <div className="panel palette">
      <div className="panel-head">
        <h2>Parts</h2>
        <div className="seg small">
          <button className={mode === 'end' ? 'on' : ''} onClick={() => setMode('end')}>
            End
          </button>
          <button
            className={mode === 'after' ? 'on' : ''}
            onClick={() => setMode('after')}
            disabled={!selectedId}
          >
            After
          </button>
        </div>
      </div>

      {/* Always show WHERE new fittings go, and a one-click way back to the trunk. */}
      <div className={`add-context ${branchTee ? 'on-branch' : ''}`}>
        {branchTee ? (
          <>
            <span>Adding to <strong>{branchTee.name} branch</strong></span>
            <button className="linkish" onClick={() => setBranchTarget(null)}>back to main run</button>
          </>
        ) : (
          <span>Adding to <strong>main run</strong></span>
        )}
      </div>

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

function InletDir() {
  const startDir = useStore((s) => s.startDir);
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
  const branchTargetId = useStore((s) => s.branchTargetId);
  const setBranchTarget = useStore((s) => s.setBranchTarget);
  const setBranchEnd = useStore((s) => s.setBranchEnd);
  const removeBranchPart = useStore((s) => s.removeBranchPart);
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
            const br: any[] = isJunction ? ((p as any).branch ?? []) : [];
            const end = (p as any).branchEnd ?? 'open';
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
                      {branchTargetId === p.id && <span className="pinmark" title="New fittings go to this branch">◎ </span>}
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
                  <div className="branch-block">
                    <div
                      className={`branch-head ${branchTargetId === p.id ? 'target' : ''}`}
                      onClick={() => { setBranchTarget(p.id); select(p.id); }}
                      title="Select to add fittings to this branch"
                    >
                      <span>↳ branch{branchTargetId === p.id ? ' · adding here' : ''}</span>
                      <select
                        value={end}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => setBranchEnd(p.id, e.target.value as 'open' | 'cap')}
                      >
                        <option value="open">open to room</option>
                        <option value="cap">sealed cap</option>
                      </select>
                    </div>
                    {br.length === 0 ? (
                      <div className="branch-empty">stub {Math.round((p as any).branchLength)}″ (add a fitting to build a real branch)</div>
                    ) : (
                      <ol className="branch-list">
                        {br.map((bp, bi) => (
                          <li key={bp.id} className="branch-row" onClick={() => { setBranchTarget(p.id); select(bp.id); }}>
                            <span className="idx">{bi}</span>
                            <span className="cname">
                              <strong>{bp.name}</strong>
                              <small>{partTypeLabel(bp)}</small>
                            </span>
                            <span className="cbtns">
                              <button title="Remove from branch" onClick={(e) => { e.stopPropagation(); removeBranchPart(p.id, bp.id); }}>×</button>
                            </span>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
