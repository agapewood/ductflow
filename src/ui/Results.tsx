import { useStore } from '../core/store';
import type { SolveResult } from '../core/solver';
import { isFan, isSource } from '../core/types';
import { fmt, pressureUnitLabel, toDisplayPressure } from '../core/units';
import { Slider } from './controls';

export default function Results({ result }: { result: SolveResult }) {
  const parts = useStore((s) => s.parts);
  const unit = useStore((s) => s.pressureUnit);
  const selectedId = useStore((s) => s.selectedId);
  const select = useStore((s) => s.select);
  const device = parts.find(isSource);
  const pu = pressureUnitLabel(unit);
  const p = (v: number) => `${fmt(toDisplayPressure(v, unit), unit === 'pa' ? 1 : 3)}`;
  const fanRes = result.parts.find((r) => r.type === 'axial' || r.type === 'centrifugal');

  return (
    <div className="panel results">
      <FlowControl />

      <div className="stats">
        <div className="stat">
          <span>Airflow</span>
          <strong>{fmt(result.q, 0)}</strong>
          <em>CFM</em>
        </div>
        <div className={`stat accent ${result.requiredSp > result.availableSp + 1e-4 ? 'bad' : ''}`}>
          <span>Required static</span>
          <strong>{p(result.requiredSp)}</strong>
          <em>{pu}</em>
        </div>
        <div className="stat">
          <span>Fan delivers</span>
          <strong>{p(result.availableSp)}</strong>
          <em>{pu}</em>
        </div>
        <div className="stat">
          <span>Peak velocity</span>
          <strong>{fmt(result.maxVelocityFpm, 0)}</strong>
          <em>fpm</em>
        </div>
        {fanRes && (
          <>
            <div className="stat">
              <span>Fan suction</span>
              <strong className={fanRes.spIn < -0.001 ? 'neg' : ''}>{p(fanRes.spIn)}</strong>
              <em>{pu}</em>
            </div>
            <div className="stat">
              <span>Fan discharge</span>
              <strong className={fanRes.spOut > 0.001 ? 'pos' : ''}>{p(fanRes.spOut)}</strong>
              <em>{pu}</em>
            </div>
          </>
        )}
      </div>

      <CurveChart result={result} />

      {result.surge && <SurgePanel surge={result.surge} />}

      <div className="tablewrap">
        <table className="ptable">
          <thead>
            <tr>
              <th>Fitting</th>
              <th>Ø</th>
              <th>v</th>
              <th>Δp</th>
              <th>K</th>
            </tr>
          </thead>
          <tbody>
            {result.parts.map((r) => (
              <tr
                key={r.id}
                className={r.id === selectedId ? 'sel' : ''}
                onClick={() => select(r.id)}
              >
                <td className="name">{r.name}</td>
                <td>{r.dIn.toFixed(1)}</td>
                <td>{fmt(r.velocityFpm, 0)}</td>
                {r.rise > 0.0005 ? (
                  <td className="gain">+{p(r.rise)}</td>
                ) : (
                  <td className="num">{p(r.loss)}</td>
                )}
                <td>{r.k < 0.0005 ? '—' : r.k.toFixed(2)}</td>
              </tr>
            ))}
            {result.parts.length === 0 && (
              <tr>
                <td colSpan={5} className="muted">
                  No parts yet.
                </td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={3}>Total loss + exit</td>
              <td className="num">{p(result.requiredSp)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>

      {result.warnings.length > 0 && (
        <ul className="warnings">
          {result.warnings.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      )}

      {device && isFan(device) && device.mode === 'curve' && result.operatingPoint && (
        <p className="hint small-pad">
          Operating point solved from the fan curve: {fmt(result.operatingPoint.q, 0)} CFM at{' '}
          {p(result.operatingPoint.sp)} {pu}
        </p>
      )}
    </div>
  );
}

function SurgePanel({ surge }: { surge: import('../core/surge').SurgeResult }) {
  const cls =
    surge.classification === 'stable'
      ? 'ok'
      : surge.classification === 'mild oscillation'
      ? 'warn'
      : 'bad';
  const W = 320;
  const H = 70;
  const tr = surge.trace;
  let path = '';
  if (tr.length > 1) {
    const qs = tr.map((x) => x.q);
    const qMin = Math.min(...qs);
    const qMax = Math.max(...qs);
    const span = Math.max(1, qMax - qMin);
    const t0 = tr[0].t;
    const t1 = tr[tr.length - 1].t;
    path = tr
      .map((pt, i) => {
        const x = ((pt.t - t0) / Math.max(1e-6, t1 - t0)) * W;
        const y = H - 6 - ((pt.q - qMin) / span) * (H - 12);
        return `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }
  return (
    <div className="surge">
      <div className="surge-head">
        <span>Surge / stall</span>
        <span className={`surge-badge ${cls}`}>{surge.classification}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="surge-trace" role="img" aria-label="flow over time">
        <path d={path} />
      </svg>
      <div className="surge-stats">
        <div><span>Flow swing</span><strong>{fmt(surge.flowSwing, 0)} CFM</strong></div>
        <div><span>Freq</span><strong>{surge.freqHz.toFixed(1)} Hz</strong></div>
        <div><span>Blade pass</span><strong>{surge.bpfHz ? `${surge.bpfHz.toFixed(0)} Hz` : '—'}</strong></div>
        <div><span>Reverse</span><strong>{(surge.reverseFraction * 100).toFixed(0)}%</strong></div>
      </div>
      {surge.warnings.length > 0 && (
        <ul className="warnings">
          {surge.warnings.map((w, i) => <li key={i}>{w}</li>)}
        </ul>
      )}
    </div>
  );
}

function FlowControl() {
  const parts = useStore((s) => s.parts);
  const update = useStore((s) => s.update);
  const source = parts.find(isSource);
  if (!source) return null;

  if (source.type === 'pressure') {
    return (
      <Slider
        label="Supply pressure"
        value={source.pressure}
        min={0}
        max={5}
        step={0.05}
        unit="in. w.g."
        readout={source.pressure.toFixed(2)}
        onChange={(v) => update(source.id, { pressure: v })}
      />
    );
  }
  if (source.type === 'axial' || source.type === 'centrifugal') {
    if (source.mode === 'curve') {
      return (
        <Slider
          label="Fan shutoff pressure"
          value={source.maxSp}
          min={0.2}
          max={10}
          step={0.1}
          unit="in. w.g."
          readout={source.maxSp.toFixed(1)}
          onChange={(v) => update(source.id, { maxSp: v })}
        />
      );
    }
    return (
      <Slider
        label="Airflow"
        value={source.cfm}
        min={0}
        max={Math.max(2000, Math.round(source.maxCfm * 1.1))}
        step={10}
        unit="CFM"
        readout={source.cfm.toFixed(0)}
        onChange={(v) => update(source.id, { cfm: v })}
      />
    );
  }
  return null;
}

function CurveChart({ result }: { result: SolveResult }) {
  const unit = useStore((s) => s.pressureUnit);
  const pu = pressureUnitLabel(unit);
  const sys = result.systemCurve;
  const fan = result.fanCurve;
  if (sys.length < 2) return null;

  const W = 320;
  const H = 150;
  const PL = 40;
  const PB = 24;
  const PT = 10;
  const PR = 10;

  const all = fan ? [...sys, ...fan] : sys;
  const maxQ = Math.max(1, ...all.map((q) => q.q));
  const maxSp = Math.max(0.05, ...all.map((q) => q.sp)) * 1.1;

  const X = (q: number) => PL + (q / maxQ) * (W - PL - PR);
  const Y = (sp: number) => H - PB - (sp / maxSp) * (H - PB - PT);
  const line = (arr: { q: number; sp: number }[]) =>
    arr.map((pt, i) => `${i ? 'L' : 'M'}${X(pt.q).toFixed(1)},${Y(pt.sp).toFixed(1)}`).join(' ');

  const op = result.operatingPoint;

  return (
    <div className="chart">
      <div className="chart-legend">
        <span className="k-system">System</span>
        {fan ? <span className="k-fan">Fan</span> : <span className="k-fan">Supply</span>}
        <span className="k-op">Operating point</span>
        <span className="chart-unit">{pu}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Fan and system curves">
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <line key={f} x1={PL} x2={W - PR} y1={Y(maxSp * f)} y2={Y(maxSp * f)} className="gridline" />
        ))}
        <line x1={PL} y1={PT} x2={PL} y2={H - PB} className="axis" />
        <line x1={PL} y1={H - PB} x2={W - PR} y2={H - PB} className="axis" />
        <text x={PL - 4} y={PT + 8} className="tick" textAnchor="end">
          {toDisplayPressure(maxSp, unit).toFixed(unit === 'pa' ? 0 : 2)}
        </text>
        <text x={PL - 4} y={H - PB} className="tick" textAnchor="end">
          0
        </text>
        <text x={W - PR} y={H - 8} className="tick" textAnchor="end">
          {maxQ.toFixed(0)} CFM
        </text>
        <path d={line(sys)} className="curve sys" />
        {fan && <path d={line(fan)} className="curve fan" />}
        {!fan && (
          <line
            x1={PL}
            x2={W - PR}
            y1={Y(result.availableSp)}
            y2={Y(result.availableSp)}
            className="curve fan"
            strokeDasharray="4 3"
          />
        )}
        {op && (
          <g>
            <circle cx={X(op.q)} cy={Y(op.sp)} r={4.5} className="op" />
            <line x1={X(op.q)} y1={Y(op.sp)} x2={X(op.q)} y2={H - PB} className="dropline" />
          </g>
        )}
      </svg>
    </div>
  );
}
