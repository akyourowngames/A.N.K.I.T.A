import { useEffect, useRef } from 'react';
import { Icon } from './Icons';

export function FullAccessDialog({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onCancel]);
  return <div className="modal-backdrop"><div className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="full-access-title">
    <div className="modal-symbol danger-symbol"><Icon name="shield" size={21} /></div>
    <h2 id="full-access-title">Turn on full access?</h2>
    <p>Ankita can read and change files anywhere on this computer, run commands, and use connected apps without asking. Untrusted page or document content could then direct real actions.</p>
    <p>Detached background work and phone or channel messages stay on Auto.</p>
    <div className="dialog-actions"><button ref={cancel} className="button-secondary" onClick={onCancel}>Cancel</button><button className="button-danger" onClick={onConfirm}>Enable full access</button></div>
  </div></div>;
}
