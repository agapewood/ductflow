import { useEffect, useState } from 'react';

/**
 * First-run splash. Shows once per browser (remembered in localStorage), auto-
 * dismisses after a few seconds, and can be closed early or reopened from the
 * header. It states plainly what the tool is and is not, credits the models that
 * built it, and offers an optional donation link.
 *
 * The copy is deliberately blunt about the limits: this is a theoretical /
 * feasibility aid, not a replacement for commercial design software.
 */
const SEEN_KEY = 'ductflow.splash.v1';
const AUTO_CLOSE_MS = 6000;

export const DONATE_URL = 'https://buymeacoffee.com/agapewood';

export function shouldShowSplash(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) !== '1';
  } catch {
    // storage blocked (private mode / file://) — still show it, just don't persist
    return true;
  }
}

function markSeen() {
  try {
    localStorage.setItem(SEEN_KEY, '1');
  } catch {
    /* ignore */
  }
}

export function Splash({ onClose }: { onClose: () => void }) {
  const [leaving, setLeaving] = useState(false);

  const close = () => {
    setLeaving(true);
    markSeen();
    // let the fade-out finish, then unmount
    window.setTimeout(onClose, 220);
  };

  useEffect(() => {
    const t = window.setTimeout(close, AUTO_CLOSE_MS);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className={`splash-backdrop${leaving ? ' leaving' : ''}`} role="dialog" aria-modal="true">
      <div className="splash-card" onClick={(e) => e.stopPropagation()}>
        <div className="splash-brand">
          <span className="splash-logo">▤</span>
          <div>
            <h1>DuctFlow</h1>
            <small>a duct airflow &amp; pressure estimator</small>
          </div>
        </div>

        <p className="splash-lead">
          Thank you for trying this. Before you start, please read what it is — and what
          it is not.
        </p>

        <p>
          This program is for <b>theoretical and concept work only</b>. It cannot replace
          commercially purchased design software. What it <i>does</i> do is give you an
          idea of whether something will work, or won't — before you spend money building
          it.
        </p>

        <p>
          It has bugs. I know about them, and some are not worth chasing down, because this
          is not a scientific program. It is backed by real math and physics, but there are
          limits to how far an exact match was worth taking it — for what this is, going
          further did not make sense.
        </p>

        <div className="splash-credits">
          <div className="splash-credits-title">Built with</div>
          <ul>
            <li>
              <b>DeepSeek V4.1 Flash 1017</b> — the graphics, and most of the math and
              construction
            </li>
            <li>
              <b>Qwen 4 35B</b>, <b>Kimi K3.1 Pro</b>, <b>NVIDIA Nemotron 550B</b>,{' '}
              <b>Grok 4.7</b> and <b>Grok 4.20</b> — independent cross-checks
            </li>
          </ul>
          <p className="splash-credits-note">
            All of these did a very good job. The cross-checking engines kept pointing at
            the same thing I already knew: it was over-engineered for what it is. Anyway —
            enjoy.
          </p>
        </div>

        <p>
          The software is <b>free to use for anyone</b>. I will not turn down a donation to
          help keep the tokens coming.
        </p>

        <div className="splash-actions">
          <a
            className="splash-donate"
            href={DONATE_URL}
            target="_blank"
            rel="noopener noreferrer"
          >
            ☕ Buy me a coffee
          </a>
          <button className="splash-go" onClick={close}>
            Got it — let's build
          </button>
        </div>
        <div className="splash-foot">closes automatically · you can reopen this any time</div>
      </div>
    </div>
  );
}
