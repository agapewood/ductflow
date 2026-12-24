import { useState } from 'react';
import { useStore, findDeep, pathToPart } from '../core/store';
import type { CapPart, ConePart, DamperPart, ElbowPart, FanPart, Part, PressureSourcePart, StraightPart, TeePart, WyePart } from '../core/types';
import { coneK, elbowK, teeK, wyeK, damperK, capOrificeK, MATERIALS } from '../core/fittings';
import { AXIS_DIRS, normalizeBend, partTypeLabel } from '../core/types';
import type { SolveResult } from '../core/solver';
import type { PlacedPart } from '../core/network';
import { fmt, pressureUnitLabel, toDisplayPressure } from '../core/units';
import { Num } from './controls';

export default function Inspector({ result, placed }: { result: SolveResult; placed: PlacedPart[] }) {
  const parts = useStore((s) => s.parts);
  const id = useStore((s) => s.selectedId);
  const update = useStore((s) => s.update);
  const updateBranchPart = useStore((s) => s.updateBranchPart);
  const remove = useStore((s) => s.remove);
  const unit = useStore((s) => s.pressureUnit);
  // a branch fitting is not in `parts`, so look it up anywhere in the tree
  const part = findDeep(parts, id ?? '') ?? null;
  const onTrunk = parts.some((x) => x.id === part?.id);
  const pr = part ? result.parts.find((r) => r.id === part.id) : undefined;
  // branch fittings are solved by the nodal solver: their numbers arrive via
  // result.branchEdges instead of result.parts. A nested junction has no single
  // edge, only its two legs, so gather those for the tee itself.
  const ownEdge = part ? result.branchEdges?.find((b) => b.partId === part.id) : undefined;
  const legThrough = part ? result.branchEdges?.find((b) => b.ownerId === part.id && b.leg === 'through') : undefined;
  const legBranch = part ? result.branchEdges?.find((b) => b.ownerId === part.id && b.leg === 'branch') : undefined;
  const brEdge = ownEdge ?? legThrough ?? legBranch;
  // `update` only reaches the trunk. A fitting that lives inside a branch has to
  // be patched through its owning chain, or the inspector's fields render but
  // every edit is silently discarded.
  const addr = part && !onTrunk ? pathToPart(parts, part.id) : null;
  const patch =
    part && addr
      ? (p: Partial<Part>) => updateBranchPart(addr.path, part.id, p)
      : update;
  const pu = pressureUnitLabel(unit);
  const p = (v: number) => fmt(toDisplayPressure(v, unit), unit === 'pa' ? 1 : 3);

  return (
    <div className="panel inspector">
      {part ? (
        <>
          <div className="panel-head">
            <h2>{part.name}</h2>
            <span className="tag">{partTypeLabel(part)}</span>
          </div>

          {pr && (
            <div className="flowstrip">
              <div>
                <span>Velocity</span>
                <strong>{fmt(pr.velocityFpm, 0)}</strong>
                <em>fpm · {fmt(pr.velocityFpm / 60, 1)} ft/s</em>
              </div>
              <div>
                <span>Velocity pressure</span>
                <strong>{p(pr.vpOut)}</strong>
                <em>{pu}</em>
              </div>
              <div>
                <span>Static in → out</span>
                <strong>
                  {p(pr.spIn)} → {p(pr.spOut)}
                </strong>
                <em>{pu}</em>
              </div>
              <div>
                <span>{pr.rise > 0.0005 ? 'Pressure rise' : 'Loss'}</span>
                <strong className={pr.rise > 0.0005 ? 'gain' : ''}>
                  {pr.rise > 0.0005 ? '+' : ''}
                  {p(pr.rise > 0.0005 ? pr.rise : pr.loss)}
                </strong>
                <em>{pu}</em>
              </div>
            </div>
          )}

          {/* A fitting inside a branch has no trunk PartResult; show what the
              nodal solve actually gave it, so a branch is never a black box. */}
          {!pr && brEdge && part && (
            <div className="flowstrip">
              <div>
                <span>{legThrough || legBranch ? 'Flow in' : 'Flow on this branch'}</span>
                <strong>
                  {fmt(
                    legThrough || legBranch
                      ? Math.abs(legThrough?.q ?? 0) + Math.abs(legBranch?.q ?? 0)
                      : Math.abs(brEdge.q),
                    0
                  )}
                </strong>
                <em>CFM</em>
              </div>
              {legThrough && legBranch ? (
                <>
                  <div>
                    <span>Through leg</span>
                    <strong>{fmt(Math.abs(legThrough.q), 0)}</strong>
                    <em>CFM</em>
                  </div>
                  <div>
                    <span>Branch leg</span>
                    <strong>{fmt(Math.abs(legBranch.q), 0)}</strong>
                    <em>CFM</em>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <span>Static in → out</span>
                    <strong>
                      {p(brEdge.spIn)} → {p(brEdge.spOut)}
                    </strong>
                    <em>{pu}</em>
                  </div>
                  <div>
                    <span>Loss</span>
                    <strong>{p(brEdge.loss)}</strong>
                    <em>{pu}</em>
                  </div>
                </>
              )}
            </div>
          )}
          {!pr && !brEdge && part && !onTrunk && (
            <p className="muted small-pad">
              No solved result for this branch fitting yet — it may be inside a sealed leg.
            </p>
          )}

          <div className="fields">
            <PartFields part={part} update={patch} result={result} placed={placed} />
          </div>
          <RotationFields part={part} update={patch} />
          {onTrunk ? (
            <button className="danger wide" onClick={() => remove(part.id)}>
              Delete fitting
            </button>
          ) : (
            <button
              className="danger wide"
              onClick={() => {
                // a branch fitting is removed through its owning chain
                const path = pathToPart(parts, part.id);
                if (path) useStore.getState().removeBranchPart(path.path, part.id);
              }}
            >
              Remove from branch
            </button>
          )}
        </>
      ) : (
        <p className="muted small-pad">Select a fitting in the 3D view or the run list.</p>
      )}
      <AirPanel />
    </div>
  );
}

function PartFields({
  part,
  update,
  result,
  placed,
}: {
  part: Part;
  update: (id: string, patch: Partial<Part>) => void;
  result: SolveResult;
  placed: PlacedPart[];
}) {
  const set = (patch: Partial<Part>) => update(part.id, patch);

  switch (part.type) {
    case 'straight': {
      const p = part as StraightPart;
      return (
        <>
          <Num label="Length (centerline)" value={p.length} unit="in" step={1} min={1} onChange={(v) => set({ length: v })} />
          <Num label="Internal diameter" value={p.diameter} unit="in" step={0.5} min={1} onChange={(v) => set({ diameter: v })} />
          <p className="hint">Friction length = {p.length.toFixed(1)} in · L/D = {(p.length / p.diameter).toFixed(1)}</p>
        </>
      );
    }
    case 'elbow':
      return <ElbowFields part={part as ElbowPart} update={update} placed={placed} />;
    case 'cone': {
      const p = part as ConePart;
      const info = coneK(p.diameterIn, p.diameterOut, p.length);
      return (
        <>
          <Num label="Inlet diameter" value={p.diameterIn} unit="in" step={0.5} min={1} onChange={(v) => set({ diameterIn: v })} />
          <Num label="Outlet diameter" value={p.diameterOut} unit="in" step={0.5} min={1} onChange={(v) => set({ diameterOut: v })} />
          <Num label="Length (centerline)" value={p.length} unit="in" step={1} min={0.5} onChange={(v) => set({ length: v })} />
          <div className="derived">
            <div><span>Included angle</span><strong>{info.angleDeg.toFixed(1)}°</strong></div>
            <div><span>Area ratio</span><strong>{info.areaRatio.toFixed(3)}</strong></div>
            <div><span>K ({info.direction})</span><strong>{info.k.toFixed(3)}</strong></div>
          </div>
          {info.notes.map((n, i) => (
            <p className="warn-inline" key={i}>{n}</p>
          ))}
        </>
      );
    }
    case 'tee':
    case 'wye':
      return <TeeFields part={part as TeePart} update={update} result={result} />;
    case 'damper':
      return <DamperFields part={part as DamperPart} update={update} result={result} />;
    case 'cap':
      return <CapFields part={part as CapPart} update={update} result={result} />;
    case 'axial':
    case 'centrifugal':
      return <FanFields part={part as FanPart} update={update} result={result} />;
    case 'pressure': {
      const p = part as PressureSourcePart;
      return (
        <>
          <Num label="Duct diameter" value={p.diameter} unit="in" step={0.5} min={1} onChange={(v) => set({ diameter: v })} />
          <Num label="Supply static pressure" value={p.pressure} unit="in. w.g." step={0.05} min={0} onChange={(v) => set({ pressure: v })} />
          <p className="hint">Flow is solved from the pressure and the run's resistance.</p>
        </>
      );
    }
  }
}

function ElbowFields({
  part,
  update,
  placed,
}: {
  part: ElbowPart;
  update: (id: string, patch: Partial<Part>) => void;
  placed: PlacedPart[];
}) {
  const [basis, setBasis] = useState<'radius' | 'height'>('radius');
  const set = (patch: Partial<Part>) => update(part.id, patch);
  const d = part.diameter;
  const r = Math.max(0, part.insideRadius);
  const R = part.kind === 'sweep' ? r + d / 2 : d / 2;
  const H = part.kind === 'sweep' ? r + d : d / 2;
  const info = elbowK(d, part.angle, part.kind, r);
  const placedPart = placed.find((p) => p.part.id === part.id);
  const effectiveRoll = placedPart?.rollDeg ?? part.roll ?? 0;
  const bend = normalizeBend(part.bend);
  const shownRoll = bend !== 'free' ? effectiveRoll : part.roll ?? 0;
  const anchorId = useStore((s) => s.anchorId);
  const anchorIdx = placed.findIndex((p) => p.part.id === anchorId);
  const upstream = anchorIdx >= 0 && !!placedPart && placedPart.index < anchorIdx;
  const parallel = placedPart?.parallelAxes ?? [];
  const blocked = bend !== 'free' && parallel.includes(bend);

  return (
    <>
      <Num label="Internal diameter" value={d} unit="in" step={0.5} min={1} onChange={(v) => set({ diameter: v })} />
      <div className="field">
        <span className="field-label">Bend type</span>
        <div className="seg">
          <button className={part.kind === 'sharp' ? 'on' : ''} onClick={() => set({ kind: 'sharp' })}>
            Sharp (miter)
          </button>
          <button className={part.kind === 'sweep' ? 'on' : ''} onClick={() => set({ kind: 'sweep' })}>
            Sweep
          </button>
        </div>
      </div>

      <Num label="Bend angle" value={part.angle} unit="deg" step={5} min={1} max={180} onChange={(v) => set({ angle: v })} />
      <div className="chips">
        {[30, 45, 60, 90].map((a) => (
          <button key={a} className={part.angle === a ? 'on' : ''} onClick={() => set({ angle: a })}>
            {a}°
          </button>
        ))}
      </div>

      {part.kind === 'sweep' && (
        <>
          <div className="field">
            <span className="field-label">Define bend by</span>
            <div className="seg small">
              <button className={basis === 'radius' ? 'on' : ''} onClick={() => setBasis('radius')}>Inside radius</button>
              <button className={basis === 'height' ? 'on' : ''} onClick={() => setBasis('height')}>Overall height</button>
            </div>
          </div>
          {basis === 'radius' ? (
            <Num
              label="Inside radius"
              value={r}
              unit="in"
              step={0.5}
              min={0}
              onChange={(v) => set({ insideRadius: v })}
              hint={`Centerline radius R = ${R.toFixed(2)} in`}
            />
          ) : (
            <Num
              label="Overall height (face → centerline)"
              value={H}
              unit="in"
              step={0.5}
              min={d / 2}
              onChange={(v) => set({ insideRadius: Math.max(0, v - d) })}
              hint={`Inside radius = ${Math.max(0, H - d).toFixed(2)} in`}
            />
          )}
          <div className="chips">
            <button onClick={() => set({ insideRadius: Math.max(0, 0.5 * d) })}>short R/D 1.0</button>
            <button onClick={() => set({ insideRadius: d })}>long R/D 1.5</button>
            <button onClick={() => set({ insideRadius: 2 * d })}>R/D 2.5</button>
          </div>
        </>
      )}

      <div className="derived">
        <div><span>Centerline radius</span><strong>{R.toFixed(2)} in</strong></div>
        <div><span>Overall height</span><strong>{H.toFixed(2)} in</strong></div>
        <div><span>R / D</span><strong>{info.rOverD.toFixed(2)}</strong></div>
        <div><span>Loss coefficient K</span><strong>{info.k.toFixed(3)}</strong></div>
      </div>

      <div className="field">
        <span className="field-label">Bend toward (world axis)</span>
        <div className="seg small bendseg">
          {AXIS_DIRS.map((dir) => {
            const blockedDir = upstream || parallel.includes(dir);
            return (
              <button
                key={dir}
                className={bend === dir ? 'on' : ''}
                disabled={blockedDir}
                onClick={() => set({ bend: dir })}
                title={
                  upstream
                    ? 'Upstream of the pinned device — use the free rotation'
                    : parallel.includes(dir)
                    ? `Cannot bend toward ${dir.toUpperCase()}: the flow is already parallel to it`
                    : `Turn toward world ${dir.toUpperCase()}`
                }
              >
                {dir.toUpperCase()}
              </button>
            );
          })}
          <button
            className={bend === 'free' ? 'on' : ''}
            onClick={() => set({ bend: 'free', roll: Math.round(effectiveRoll) })}
          >
            Free
          </button>
        </div>
      </div>

      <div className="field">
        <span className="field-label">
          {upstream ? 'Rotation about outlet axis' : 'Rotation about flow axis'} —{' '}
          {Math.round(((shownRoll % 360) + 360) % 360)}°
        </span>
        <input
          type="range"
          min={0}
          max={355}
          step={5}
          value={((shownRoll % 360) + 360) % 360}
          onChange={(e) => set({ bend: 'free', roll: e.target.valueAsNumber })}
        />
      </div>
      <p className={`hint ${blocked ? 'warn-inline' : ''}`}>
        {upstream
          ? 'Upstream of the pinned device: this side is placed backwards from the device. Use the free rotation to swing the intake around the device axis.'
          : blocked
          ? `World ${bend.toUpperCase()} is parallel to the incoming flow — an elbow cannot bend into its own axis. Pick a perpendicular axis, or change the inlet direction.`
          : bend !== 'free'
          ? `Holds world ${bend.toUpperCase()} even when the upstream run changes. Y is up; use Free for any angle.`
          : 'Free: measured about the incoming centerline. The axis buttons lock to world X/Y/Z.'}
      </p>
      {info.notes.map((n, i) => (
        <p className="warn-inline" key={i}>{n}</p>
      ))}
    </>
  );
}

function TeeFields({
  part,
  update,
  result,
}: {
  part: TeePart | WyePart;
  update: (id: string, patch: Partial<Part>) => void;
  result: SolveResult;
}) {
  const set = (patch: Partial<Part>) => update(part.id, patch);
  const info = part.type === 'wye'
    ? wyeK(part.diameter, part.branchDiameter, part.split, part.branchAngle)
    : teeK(part.diameter, part.branchDiameter, part.split, part.branchAngle);
  const isWye = part.type === 'wye';

  return (
    <>
      <Num label="Main-line diameter" value={part.diameter} unit="in" step={0.5} min={1} onChange={(v) => set({ diameter: v })} />
      <Num label="Branch diameter" value={part.branchDiameter} unit="in" step={0.5} min={1} onChange={(v) => set({ branchDiameter: v })} />
      <small className="hint">
        The branch takes the share its resistance earns (natural split). To push more flow one way, add a Damper on that leg.
      </small>
      <Num label="Branch length" value={part.branchLength} unit="in" step={3} min={1} onChange={(v) => set({ branchLength: v })} />
      <Num label="Branch angle" value={part.branchAngle} unit="deg" step={5} min={5} max={90} onChange={(v) => set({ branchAngle: v })} />
      <label className="flip-toggle">
        <input
          type="checkbox"
          checked={!!part.branchFlip}
          onChange={(e) => set({ branchFlip: e.target.checked } as any)}
        />
        <span>Flip branch to the other side</span>
      </label>
      <p className="hint">
        Flip mirrors the leg across the main line to match how it is installed. It does not change the
        branch angle or the loss, so the solved numbers stay the same.
      </p>
      <div className="derived">
        <div><span>Area ratio (branch/main)</span><strong>{info.areaRatio.toFixed(3)}</strong></div>
        <div><span>K through</span><strong>{info.kThrough.toFixed(3)}</strong></div>
        <div><span>K branch</span><strong>{info.kBranch.toFixed(3)}</strong></div>
      </div>
      {info.notes.map((n, i) => (
        <p className="warn-inline" key={i}>{n}</p>
      ))}
      {/* live through/branch flow from the solver (tee PartResult carries it in notes) */}
      {(() => {
        const rec = result.parts.find((r) => r.id === part.id);
        const flowNote = rec?.notes?.find((n) => /^incoming /i.test(n));
        return flowNote ? <p className="flow-inline">{flowNote}</p> : null;
      })()}
      <p className="hint">
        A {isWye ? 'wye' : 'tee'} branches the run: the main line continues, the branch is an optional chain to its own
        ending (open to room or a sealed cap). Flow splits by the natural resistances; add a Damper on a leg to shift it.
      </p>
    </>
  );
}

function DamperFields({
  part,
  update,
  result,
}: {
  part: DamperPart;
  update: (id: string, patch: Partial<Part>) => void;
  result: SolveResult;
}) {
  const set = (patch: Partial<Part>) => update(part.id, patch);
  const pct = Math.round(part.closed * 100);
  const info = damperK(part.diameter, part.closed);
  const pr = result.parts.find((r) => r.id === part.id);
  const trappedVol = Math.PI * (part.diameter / 2) ** 2 * Math.max(0, part.deadSpace); // in^3
  return (
    <>
      <Num label="Duct diameter" value={part.diameter} unit="in" step={0.5} min={1} onChange={(v) => set({ diameter: v })} />
      <div className="field">
        <span className="field-label">Closed — {pct}%</span>
        <input type="range" min={0} max={98} step={1} value={pct} onChange={(e) => set({ closed: e.target.valueAsNumber / 100 })} />
        <small className="hint">Open area {Math.round(info.areaRatio * 100)}% · loss rises steeply as it shuts.</small>
      </div>
      <Num label="Dead space behind blade" value={part.deadSpace} unit="in" step={1} min={0} onChange={(v) => set({ deadSpace: v })} />
      <div className="derived">
        <div><span>Loss coefficient K</span><strong>{info.k < 1000 ? info.k.toFixed(2) : info.k.toExponential(1)}</strong></div>
        <div><span>Open area</span><strong>{info.openAreaIn2.toFixed(1)} in²</strong></div>
        <div><span>Trapped volume</span><strong>{trappedVol.toFixed(0)} in³</strong></div>
        {pr && <div><span>Loss at current flow</span><strong>{fmt(pr.loss, 3)} in. w.g.</strong></div>}
      </div>
      {info.notes.map((n, i) => <p className="warn-inline" key={i}>{n}</p>)}
      <p className="hint">The dead space behind the blade is a trapped buffer volume — the surge model uses it.</p>
    </>
  );
}

function CapFields({
  part,
  update,
  result,
}: {
  part: CapPart;
  update: (id: string, patch: Partial<Part>) => void;
  result: SolveResult;
}) {
  const set = (patch: Partial<Part>) => update(part.id, patch);
  const sealed = part.holeDiameter <= 0;
  const info = sealed ? null : capOrificeK(part.diameter, part.holeDiameter);
  const pr = result.parts.find((r) => r.id === part.id);
  const vol = Math.PI * (part.diameter / 2) ** 2 * part.diameter * 0.25;
  return (
    <>
      <Num label="Duct diameter" value={part.diameter} unit="in" step={0.5} min={1} onChange={(v) => set({ diameter: v })} />
      <Num
        label="Hole in cap (0 = sealed)"
        value={part.holeDiameter}
        unit="in"
        step={0.25}
        min={0}
        onChange={(v) => set({ holeDiameter: Math.max(0, Math.min(part.diameter, v)) })}
        hint={sealed ? 'Sealed dead end — no through-flow; it traps a buffer volume.' : 'A metered bleed through the cap to the next section.'}
      />
      <div className="derived">
        <div><span>Cap state</span><strong>{sealed ? 'Sealed' : `${part.holeDiameter}" hole`}</strong></div>
        {info && <div><span>Orifice K (main bore)</span><strong>{info.k.toFixed(2)}</strong></div>}
        {info && <div><span>β = hole / duct</span><strong>{info.beta.toFixed(3)}</strong></div>}
        <div><span>Trapped buffer ~</span><strong>{vol.toFixed(0)} in³</strong></div>
        {pr && <div><span>Bleed flow</span><strong>{fmt(Math.abs(pr.velocityFpm) * Math.PI * (part.diameter / 2) ** 2 / 144, 1)} CFM</strong></div>}
      </div>
      {info?.notes.map((n, i) => <p className="warn-inline" key={i}>{n}</p>)}
      <p className="hint">A capped dead leg holds static pressure and buffers the system; the length behind the cap is what the surge model checks against blade-pass frequency.</p>
    </>
  );
}

function FanFields({
  part,
  update,
  result,
}: {
  part: FanPart;
  update: (id: string, patch: Partial<Part>) => void;
  result: SolveResult;
}) {
  const set = (patch: Partial<Part>) => update(part.id, patch);
  const res = result.parts.find((r) => r.id === part.id);
  const idx = result.parts.findIndex((r) => r.id === part.id);
  const anchorId = useStore((s) => s.anchorId);
  const setAnchor = useStore((s) => s.setAnchor);
  const pinned = anchorId === part.id;
  const position = idx < 0 ? '—' : idx === 0 ? 'At inlet' : idx === result.parts.length - 1 ? 'At discharge' : `Mid-run (#${idx})`;
  return (
    <>
      <Num label="Duct diameter" value={part.diameter} unit="in" step={0.5} min={1} onChange={(v) => set({ diameter: v })} />
      <div className="field">
        <span className="field-label">Control mode</span>
        <div className="seg small">
          <button className={part.mode === 'cfm' ? 'on' : ''} onClick={() => set({ mode: 'cfm' })}>
            Hold CFM
          </button>
          <button className={part.mode === 'curve' ? 'on' : ''} onClick={() => set({ mode: 'curve' })}>
            Fan curve
          </button>
        </div>
      </div>
      {part.mode === 'cfm' ? (
        <Num label="Airflow setpoint" value={part.cfm} unit="CFM" step={25} min={0} max={part.maxCfm} onChange={(v) => set({ cfm: v })} hint="Pressure is whatever this flow requires." />
      ) : (
        <>
          <Num label="Free-delivery flow" value={part.maxCfm} unit="CFM" step={50} min={10} onChange={(v) => set({ maxCfm: v })} />
          <Num label="Shutoff static pressure" value={part.maxSp} unit="in. w.g." step={0.1} min={0.05} onChange={(v) => set({ maxSp: v })} hint="Operating point is the intersection with the system curve." />
        </>
      )}
      <p className="hint">Curve: {part.type === 'axial' ? 'axial droop' : 'centrifugal'} · {part.maxCfm} CFM @ 0 in. w.g.</p>
      <Num
        label="Peak-pressure flow (optional)"
        value={part.peakCfm ?? 0}
        unit="CFM"
        step={50}
        min={0}
        onChange={(v) => set({ peakCfm: v > 0 ? v : undefined })}
        hint="From the published curve: the flow at which static pressure is highest. Needed for the stall-margin check; 0 = unknown."
      />
      {res && (
        <div className="derived">
          <div><span>Position</span><strong>{position}</strong></div>
          <div><span>Pressure rise</span><strong>+{fmt(res.rise, 3)}</strong></div>
          <div><span>Inlet static</span><strong>{fmt(res.spIn, 3)}</strong></div>
          <div><span>Outlet static</span><strong>{fmt(res.spOut, 3)}</strong></div>
        </div>
      )}
      {res && idx > 0 && (
        <p className="hint">
          Suction side: {fmt(res.spIn, 3)} in. w.g. on the upstream run · discharge: {fmt(res.spOut, 3)} in. w.g. downstream.
        </p>
      )}
      <button
        className={`pinbtn ${pinned ? 'on' : ''}`}
        onClick={() => setAnchor(pinned ? null : part.id)}
      >
        <span className="pinicon">📌</span>
        {pinned ? 'Pinned in space — click to release' : 'Pin this device in space'}
      </button>
      <p className="hint">
        {pinned
          ? 'Its axis is locked and the ducting is placed on both sides of it. Rotate an upstream elbow with the Free slider to swing the intake around this axis.'
          : 'Pinning holds this device at the origin, so the ducting rotates around it instead of around the open inlet.'}
      </p>
    </>
  );
}

function RotationFields({
  part,
  update,
}: {
  part: Part;
  update: (id: string, patch: Partial<Part>) => void;
}) {
  const r = part.rotation ?? { x: 0, y: 0, z: 0 };
  const setAxis = (axis: 'x' | 'y' | 'z', v: number) => {
    update(part.id, { rotation: { ...r, [axis]: Math.round(v) } });
  };
  const reset = () => update(part.id, { rotation: { x: 0, y: 0, z: 0 } });
  const neutral = r.x === 0 && r.y === 0 && r.z === 0;
  return (
    <div className="section">
      <div className="section-toggle static">
        <span>Rotate (about the inlet joint)</span>
        {!neutral && (
          <button className="linkish" onClick={reset}>
            reset
          </button>
        )}
      </div>
      <div className="fields">
        {(['x', 'y', 'z'] as const).map((axis) => (
          <div className="field" key={axis}>
            <span className="field-label">
              Rotate {axis.toUpperCase()} — {r[axis]}°
            </span>
            <input
              type="range"
              min={-180}
              max={180}
              step={5}
              value={r[axis]}
              onChange={(e) => setAxis(axis, e.target.valueAsNumber)}
            />
          </div>
        ))}
        <p className="hint">
          The fitting turns about its joint and everything downstream follows, so it can never detach. X is the flow
          axis (spin); Y and Z tilt the outgoing direction.
        </p>
      </div>
    </div>
  );
}

function AirPanel() {
  const air = useStore((s) => s.air);
  const setAir = useStore((s) => s.setAir);
  const [open, setOpen] = useState(false);
  return (
    <div className="section">
      <button className="section-toggle" onClick={() => setOpen((o) => !o)}>
        <span>{open ? '▾' : '▸'} Air &amp; duct</span>
        <small>
          {MATERIALS[air.material].label} · {air.tempF}°F
        </small>
      </button>
      {open && (
        <div className="fields">
          <Num label="Air temperature" value={air.tempF} unit="°F" step={5} onChange={(v) => setAir({ tempF: v })} />
          <Num label="Altitude" value={air.altitudeFt} unit="ft" step={500} min={0} onChange={(v) => setAir({ altitudeFt: v })} />
          <label className="field">
            <span className="field-label">Duct material (roughness)</span>
            <select value={air.material} onChange={(e) => setAir({ material: e.target.value as any })}>
              {Object.entries(MATERIALS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label} — ε {v.roughnessFt.toFixed(5)} ft
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Flow direction</span>
            <select value={air.flowMode ?? 'supply'} onChange={(e) => setAir({ flowMode: e.target.value as 'supply' | 'exhaust' })}>
              <option value="supply">Supply — fan pushes, ends discharge</option>
              <option value="exhaust">Exhaust — fan pulls, drops are pickups</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">{(air.flowMode ?? 'supply') === 'exhaust' ? 'Pickup / hood entry' : 'Source intake'}</span>
            <select value={air.entranceK} onChange={(e) => setAir({ entranceK: Number(e.target.value) })}>
              <option value={0.5}>Sharp-edged opening (K 0.5)</option>
              <option value={0.2}>Rounded (K 0.2)</option>
              <option value={0.05}>Bellmouth (K 0.05)</option>
            </select>
            {(air.flowMode ?? 'supply') === 'exhaust' && (
              <small className="muted">A pickup bellmouth is K ≈ 0.05; a bare pipe end is K ≈ 0.9.</small>
            )}
          </label>
        </div>
      )}
    </div>
  );
}
