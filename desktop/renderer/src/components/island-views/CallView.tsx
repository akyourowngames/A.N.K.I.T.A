// The island's live call card: what the phone sees, the phone's own camera when
// it shares, call audio state, and the two actions a call needs.
import { useEffect, useState } from 'react';
import type { CallStateView } from '../../../../shared/wire';
import { CALL_ACTIONS } from '../../../../shared/calls.mjs';
import { Card } from './Card';

const TICK_MS = 1000; // Milliseconds; the elapsed label only changes once a second.

function elapsed(since: number, now: number) {
  const total = Math.max(0, Math.round((now - since) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function audioLabel(audio: string) {
  if (audio === 'live') return { text: 'Live audio · speak normally', tone: 'ok' };
  if (audio === 'connecting') return { text: 'Connecting audio…', tone: '' };
  if (audio === 'waiting') return { text: 'Waiting for the phone audio…', tone: '' };
  if (audio.startsWith('error')) return { text: `Audio: ${audio.replace(/^error:\s*/, '').slice(0, 90)}`, tone: 'bad' };
  return { text: 'Audio is off', tone: '' };
}

export function CallView({ call, preview, phoneFrame }: { call: CallStateView; preview: string | null; phoneFrame: string | null }) {
  const [now, setNow] = useState(Date.now());
  const active = call.phase === 'active';
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, [active]);
  const invoke = (action: string, payload?: unknown) => { void window.ankita.invoke(action, payload).catch(() => {}); };
  const audio = audioLabel(call.audio || 'off');
  const sourceLabel = call.source === 'screen' ? 'Screen' : 'Camera';
  return <div className="island-view island-call">
    <Card wash={active ? 'green' : 'amber'} className="island-call-card">
      <div className="island-call-head">
        <div className="island-who island-call-who">
          <span className={'island-call-dot' + (active ? ' live' : '')} aria-hidden="true" />
          <span className="n">{call.threadName || 'Ankita'}</span>
          <span className="t">{active ? elapsed(call.startedAt, now) : 'Ringing…'}</span>
        </div>
        <span className="island-call-mode">{active ? sourceLabel : 'Your phone'}</span>
      </div>
      <div className="island-call-previews">
        <figure className="island-call-shot">
          {preview
            ? <img src={preview} alt={call.source === 'screen' ? 'This computer screen' : "This computer's camera"} />
            : <div className="island-call-shot-empty">
              <span>{active
                ? (call.videoReady ? 'Waiting for a frame…' : `Starting the ${call.source === 'screen' ? 'screen capture' : 'camera'}…`)
                : 'Live video starts when your phone answers.'}</span>
            </div>}
          <figcaption>{active ? `${sourceLabel.toLowerCase()} · what the phone sees` : 'Calling your phone'}</figcaption>
        </figure>
        {phoneFrame && <figure className="island-call-shot phone">
          <img src={phoneFrame} alt="Phone camera" />
          <figcaption>Phone</figcaption>
        </figure>}
      </div>
      <div className="island-call-foot">
        <span className={'island-call-audio' + (audio.tone ? ` ${audio.tone}` : '')} title={audio.text}>{audio.text}</span>
        <div className="island-call-buttons">
          {active && <button className="island-btn island-deny" onClick={() => invoke(CALL_ACTIONS.source, { source: call.source === 'screen' ? 'camera' : 'screen' })}>
            {call.source === 'screen' ? 'Use camera' : 'Share screen'}
          </button>}
          <button className="island-btn island-call-end" onClick={() => invoke(CALL_ACTIONS.end)}>
            {active ? 'End call' : 'Cancel call'}
          </button>
        </div>
      </div>
    </Card>
  </div>;
}
