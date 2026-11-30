import { useState } from 'react';
import type { DesktopPreferences, DesktopSettingsResult, PermissionMode } from '../../../shared/wire';
import { PERMISSION_LABELS, PERMISSION_MODES, PERMISSION_SUMMARIES } from '../../../shared/permissions.mjs';
import { Icon } from './Icons';

export function PermissionsSettings({ preferences, onSaved }: {
  preferences: DesktopPreferences; onSaved: (result: DesktopSettingsResult) => void;
}) {
  const [mode, setMode] = useState<PermissionMode>(preferences.permissionMode || 'auto');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const needsConfirm = mode === 'full' && !confirmed;

  const save = async () => {
    setBusy(true); setError('');
    try {
      onSaved(await window.ankita.invoke<DesktopSettingsResult>('saveDesktopSettings', {
        permissionMode: mode,
        ...(mode === 'full' ? { permissionModeConfirmedAt: Date.now() } : {}),
      }));
      setConfirmed(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save permissions.');
    } finally { setBusy(false); }
  };

  return <div className="settings-content">
    <div className="settings-heading"><span className="settings-heading-icon"><Icon name="lock" size={20} /></span><h1>Permissions</h1><p>Choose how much Ankita can do without asking. A chat can override this from its header.</p></div>
    <section className="settings-panel">
      <div className="permission-options">
        {PERMISSION_MODES.map(value => <button type="button" key={value} className={`permission-option ${mode === value ? 'active' : ''} ${value === 'full' ? 'danger' : ''}`} aria-pressed={mode === value} onClick={() => { setMode(value); setConfirmed(false); }}>
          <strong>{PERMISSION_LABELS[value]}</strong><span>{PERMISSION_SUMMARIES[value]}</span>
        </button>)}
      </div>
      {mode === 'full' && <label className="permission-confirm">
        <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
        I understand full access can read and change files anywhere, run commands, and use connected apps without asking.
      </label>}
      {!!error && <p className="settings-error" role="alert">{error}</p>}
      <div className="settings-savebar"><span>Applies to every chat without its own mode.</span><button type="button" className="settings-primary" onClick={() => void save()} disabled={busy || needsConfirm}>{busy ? 'Saving…' : 'Save permissions'}</button></div>
    </section>
  </div>;
}
