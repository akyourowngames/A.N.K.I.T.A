import type { CallStateView } from '../../../shared/wire';
import { CALL_ACTIONS } from '../../../shared/calls.mjs';

/** A calm, always-visible strip for the one live phone call. */
export function CallBanner({ call, phoneFrame }: { call: CallStateView | null; phoneFrame: string | null }) {
  if (!call || call.phase === 'idle') return null;
  const invoke = (action: string, payload?: unknown) => { void window.ankita.invoke(action, payload).catch(() => {}); };
  return <div className={`call-banner call-${call.phase}`} role="status" aria-live="polite">
    <span className="call-banner-dot" aria-hidden="true" />
    <div className="call-banner-copy">
      <strong>{call.phase === 'ringing' ? `Calling ${call.threadName || 'your phone'}` : 'On a call'}</strong>
      <small>{call.phase === 'ringing' ? 'Your phone is ringing.'
        : `${call.threadName} · ${call.source === 'screen' ? 'sharing the screen' : 'camera on'}${call.videoReady ? '' : ' · waiting for the camera'}`}</small>
    </div>
    {phoneFrame && <img className="call-banner-frame" src={phoneFrame} alt="Phone camera" />}
    {call.phase === 'active' && <button type="button" className="call-banner-action"
      onClick={() => invoke(CALL_ACTIONS.source, { source: call.source === 'screen' ? 'camera' : 'screen' })}>
      {call.source === 'screen' ? 'Use camera' : 'Share screen'}
    </button>}
    <button type="button" className="call-banner-action call-banner-end" onClick={() => invoke(CALL_ACTIONS.end)}>
      {call.phase === 'ringing' ? 'Cancel call' : 'End call'}
    </button>
  </div>;
}
