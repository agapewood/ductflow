import { useMemo, useRef, useState } from 'react';
import Viewport from './viewer/Viewport';
import Palette from './ui/Palette';
import Inspector from './ui/Inspector';
import Results from './ui/Results';
import { DONATE_URL, Splash, shouldShowSplash } from './ui/Splash';
import { useStore } from './core/store';
import type { PressureUnit } from './core/store';
import { chainLength, placeParts } from './core/network';
import { solveNetwork, solveNetworkFull } from './core/solver';
import { cssRamp } from './viewer/sweep';
import { fmt, pressureUnitLabel, toDisplayPressure } from './core/units';



export default function App() {
  const parts = useStore((s) => s.parts);
  const air = useStore((s) => s.air);
  const selectedId = useStore((s) => s.selectedId);
  const select = useStore((s) => s.select);
  const reset = useStore((s) => s.reset);
  const unit = useStore((s) => s.pressureUnit);
  const setUnit = useStore((s) => s.setPressureUnit);
  const startDir = useStore((s) => s.startDir);
  const anchorId = useStore((s) => s.anchorId);
  const loadRun = useStore((s) => s.loadRun);
  const fileRef = useRef<HTMLInputElement>(null);

  const [fitSignal, setFitSignal] = useState(0);
  // first-open splash (once per browser unless reopened from the header)
  const [showSplash, setShowSplash] = useState(() => shouldShowSplash());

  const anchorIndex = useMemo(() => {
    if (!anchorId) return 0;
    const i = parts.findIndex((p) => p.id === anchorId);
    return i < 0 ? 0 : i;
  }, [anchorId, parts]);

  const placed = useMemo(
    () => placeParts(parts, startDir, anchorIndex),
    [parts, startDir, anchorIndex]
  );
  const result = useMemo(() => solveNetworkFull(parts, air), [parts, air]);
  const runLength = useMemo(() => chainLength(placed), [placed]);
  const pu = pressureUnitLabel(unit);

  const saveRun = () => {
    const data = JSON.stringify({ version: 2, startDir, anchorId, parts, air }, null, 2);
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ductflow-run.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const openRun = async (file: File) => {
    try {
      const d = JSON.parse(await file.text());
      if (Array.isArray(d.parts) && d.parts.length > 0) {
        loadRun(d.parts, d.air, d.startDir, d.anchorId ?? null);
        setFitSignal((n) => n + 1);
      }
    } catch {
      /* not a run file — ignore */
    }
  };

  const legendTicks = [result.spMax, (result.spMax + result.spMin) / 2, result.spMin];

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <span className="logo">▤</span>
          <div>
            <h1>DuctFlow</h1>
            <small>airflow &amp; pressure · 1D network solver</small>
          </div>
        </div>

        <div className="runmeta">
          <span><b>{parts.length}</b> fittings</span>
          <span><b>{runLength.toFixed(0)}</b> in centerline</span>
          <span><b>{fmt(result.q, 0)}</b> CFM</span>
          <span><b>{fmt(result.maxVelocityFpm, 0)}</b> fpm peak</span>
        </div>

        <div className="spacer" />

        <div className="seg tiny">
          {(['inwg', 'pa', 'psi'] as PressureUnit[]).map((u) => (
            <button key={u} className={unit === u ? 'on' : ''} onClick={() => setUnit(u)}>
              {pressureUnitLabel(u)}
            </button>
          ))}
        </div>

        <button className="ghost" onClick={() => setShowSplash(true)} title="About this program">
          About
        </button>
        <a
          className="ghost donate-link"
          href={DONATE_URL}
          target="_blank"
          rel="noopener noreferrer"
          title="Support development — buymeacoffee.com/agapewood"
        >
          ☕
        </a>
        <button className="ghost" onClick={saveRun} title="Download this run as JSON">
          Save
        </button>
        <button className="ghost" onClick={() => fileRef.current?.click()} title="Open a saved run">
          Open
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) openRun(f);
            e.target.value = '';
          }}
        />
        <button className="ghost" onClick={() => setFitSignal((n) => n + 1)}>Fit</button>
        <button
          className="ghost"
          onClick={() => {
            reset();
            setFitSignal((n) => n + 1);
          }}
        >
          Reset
        </button>
      </header>

      {showSplash && <Splash onClose={() => setShowSplash(false)} />}

      <main>
        <aside className="left">
          <Palette />
        </aside>

        <section className="viewport-wrap">
          <Viewport
            placed={placed}
            result={result}
            selectedId={selectedId}
            onSelect={select}
            fitSignal={fitSignal}
          />
          <div className="legend">
            <div className="legend-title">Static pressure</div>
            <div className="legend-body">
              <div
                className="legend-bar"
                style={{
                  background: `linear-gradient(to top, ${[0, 0.25, 0.5, 0.75, 1]
                    .map((t) => cssRamp(t))
                    .join(',')})`,
                }}
              />
              <div className="legend-ticks">
                {legendTicks.map((v, i) => (
                  <span key={i}>
                    {fmt(toDisplayPressure(v, unit), unit === 'pa' ? 0 : 2)}
                  </span>
                ))}
              </div>
            </div>
            <div className="legend-unit">{pu}</div>
          </div>
          <div className="viewport-hint">drag to orbit · scroll to zoom · click a fitting to edit</div>
        </section>

        <aside className="right">
          <Inspector result={result} placed={placed} />
          <Results result={result} />
        </aside>
      </main>
    </div>
  );
}
