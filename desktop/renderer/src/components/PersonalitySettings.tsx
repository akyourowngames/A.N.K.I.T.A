import { Icon } from './Icons';
import { useEffect, useState } from 'react';
import { DEFAULT_PERSONALITY, PERSONALITY_ACTIONS, PERSONALITY_LIMITS, PERSONALITY_OPTIONS, normalizePersonality, type PersonalityProfile, type PersonalityView } from '../../../../src/core/personality.mjs';
import { cleanErrorMessage } from '../../../shared/error-notices.mjs';
import './personality-settings.css';

const OPTION_LABELS: Record<string, string> = {
  gentle: 'Warm and gentle',
  balanced: 'Warm and direct',
  bold: 'Sharp and spirited',
  off: 'Strictly disabled',
  light: 'Mild and occasional',
  playful: 'Witty and banter',
  'match-user': 'Match your language',
  hinglish: 'Natural Hinglish',
  english: 'Natural English',
};

export function PersonalitySettings() {
  const [draft, setDraft] = useState<PersonalityProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    void window.ankita.invoke<PersonalityView>(PERSONALITY_ACTIONS.get).then(view => {
      if (active) {
        setDraft(view.profile);
        if (view.notice) setNotice({ error: true, text: view.notice });
      }
    }).catch(error => {
      if (active) setNotice({ error: true, text: cleanErrorMessage(error) });
    });
    return () => { active = false; };
  }, []);

  const set = <K extends keyof PersonalityProfile>(key: K, value: PersonalityProfile[K]) => {
    setDraft(current => current ? { ...current, [key]: value } : current);
    setNotice(null);
  };

  const save = async () => {
    if (!draft || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const view = await window.ankita.invoke<PersonalityView>(PERSONALITY_ACTIONS.save, normalizePersonality(draft));
      setDraft(view.profile);
      setNotice({ error: false, text: 'Personality saved. New replies will use this style.' });
    } catch (error) {
      setNotice({ error: true, text: cleanErrorMessage(error) });
    } finally {
      setBusy(false);
    }
  };

  const example = (index: number, key: 'user' | 'assistant', value: string) => {
    if (draft) {
      set('examples', draft.examples.map((item, at) => at === index ? { ...item, [key]: value } : item));
    }
  };

  return (
    <div className="settings-content personality-settings">
      <div className="settings-heading">
        <span className="settings-heading-icon"><Icon name="sparkle" size={20} /></span>
        <h1 id="settings-title">Personality</h1>
        <p>Give her a voice that feels familiar.</p>
      </div>

      {notice && (
        <div className={`personality-notice ${notice.error ? 'is-error' : 'is-success'}`}>
          <span className="personality-notice-icon">
            <Icon name={notice.error ? 'alert' : 'check'} size={15} />
          </span>
          <p role={notice.error ? 'alert' : 'status'} className="settings-help">
            {notice.text}
          </p>
        </div>
      )}

      {!draft ? (
        <div className="personality-loading" role="status">
          <Icon name="refresh" size={18} />
          <span>Loading personality...</span>
        </div>
      ) : (
        <div className="personality-layout">
          {/* Master Toggle Card */}
          <section className="personality-card personality-hero-card">
            <label className="personality-enabled">
              <div className="personality-hero-copy">
                <div className="personality-hero-title-row">
                  <span className="personality-hero-icon">
                    <Icon name="sparkle" size={16} />
                  </span>
                  <span className="personality-hero-title">Use this personality</span>
                  <span className={`personality-badge ${draft.enabled ? 'is-active' : 'is-idle'}`}>
                    {draft.enabled ? 'Active voice' : 'Standard voice'}
                  </span>
                </div>
                <small>Turn it off for a plain, task-focused style.</small>
              </div>
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={event => set('enabled', event.target.checked)}
              />
            </label>
          </section>

          {/* Core Character & Demeanor */}
          <section className="personality-card">
            <header className="personality-card-header">
              <div className="personality-card-icon-pill">
                <Icon name="user" size={16} />
              </div>
              <div className="personality-card-title-group">
                <h2>Character & Demeanor</h2>
                <p>Define who she is and how she treats sensitive or critical moments.</p>
              </div>
            </header>

            <div className="personality-text-grid">
              <div className="settings-field personality-field-box">
                <div className="personality-field-header">
                  <label htmlFor="personality-character">Character</label>
                  <span className="personality-counter" aria-hidden="true">
                    {draft.description.length}/{PERSONALITY_LIMITS.description}
                  </span>
                </div>
                <textarea
                  id="personality-character"
                  rows={6}
                  maxLength={PERSONALITY_LIMITS.description}
                  value={draft.description}
                  onChange={event => set('description', event.target.value)}
                  placeholder="Describe her demeanor and conversational perspective..."
                />
                <small>Describe her in your words. This guides fresh replies; it is not a script.</small>
              </div>

              <div className="settings-field personality-field-box">
                <div className="personality-field-header">
                  <label htmlFor="personality-care">Care and respect</label>
                  <span className="personality-counter" aria-hidden="true">
                    {draft.care.length}/{PERSONALITY_LIMITS.care}
                  </span>
                </div>
                <textarea
                  id="personality-care"
                  rows={6}
                  maxLength={PERSONALITY_LIMITS.care}
                  value={draft.care}
                  onChange={event => set('care', event.target.value)}
                  placeholder="Explain when she should step back, listen, or soften tone..."
                />
                <small>When should she soften her tone, listen or keep things serious?</small>
              </div>
            </div>
          </section>

          {/* Voice & Delivery Controls */}
          <section className="personality-card">
            <header className="personality-card-header">
              <div className="personality-card-icon-pill">
                <Icon name="palette" size={16} />
              </div>
              <div className="personality-card-title-group">
                <h2>Tone & Delivery</h2>
                <p>Fine-tune speaking style, banter boundaries, and language habits.</p>
              </div>
            </header>

            <div className="personality-select-grid">
              {(['attitude', 'teasing'] as const).map(key => (
                <div className="settings-field personality-select-box" key={key}>
                  <label htmlFor={`personality-${key}`}>
                    {key === 'attitude' ? 'Attitude' : 'Teasing'}
                  </label>
                  <div className="personality-select-shell">
                    <select
                      className="settings-select"
                      id={`personality-${key}`}
                      value={draft[key]}
                      onChange={event => set(key, event.target.value as PersonalityProfile[typeof key])}
                    >
                      {Object.entries(PERSONALITY_OPTIONS[key]).map(([value, label]) => (
                        <option key={value} value={value}>{label}</option>
                      ))}
                    </select>
                    <Icon name="chevron" size={13} />
                  </div>
                  <span className="personality-select-desc">
                    {OPTION_LABELS[draft[key]] || ''}
                  </span>
                </div>
              ))}

              <div className="settings-field personality-select-box">
                <label htmlFor="personality-language">Speaking language</label>
                <div className="personality-select-shell">
                  <select
                    className="settings-select"
                    id="personality-language"
                    value={draft.language}
                    onChange={event => set('language', event.target.value as PersonalityProfile['language'])}
                  >
                    {Object.entries(PERSONALITY_OPTIONS.language).map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                  <Icon name="chevron" size={13} />
                </div>
                <span className="personality-select-desc">
                  {OPTION_LABELS[draft.language] || ''}
                </span>
              </div>
            </div>
          </section>

          {/* Example Dialogue Exchanges */}
          <details className="personality-examples">
            <summary>
              <div className="personality-summary-left">
                <span className="personality-summary-icon">
                  <Icon name="chat" size={15} />
                </span>
                <span className="personality-summary-title">Example exchanges</span>
                <span className="personality-count-pill">
                  <b>{draft.examples.length}</b> / {PERSONALITY_LIMITS.examples}
                </span>
              </div>
              <span className="personality-summary-toggle">
                <Icon name="chevron" size={14} />
              </span>
            </summary>

            <div className="personality-examples-body">
              <p className="settings-help">
                A few examples teach rhythm and attitude. She writes her own replies each time.
              </p>

              <div className="personality-example-list">
                {draft.examples.map((item, index) => (
                  <article className="personality-example" key={index}>
                    <header className="personality-example-header">
                      <div className="personality-example-tag">
                        <span className="personality-example-dot" />
                        <span>Example {index + 1}</span>
                      </div>
                      <button
                        type="button"
                        className="personality-remove"
                        aria-label={`Remove example ${index + 1}`}
                        onClick={() => set('examples', draft.examples.filter((_, at) => at !== index))}
                      >
                        <Icon name="trash" size={13} />
                        <span>Remove</span>
                      </button>
                    </header>

                    <div className="personality-example-grid">
                      <div className="settings-field personality-dialogue-col">
                        <div className="personality-dialogue-lead">
                          <label htmlFor={`personality-message-${index}`}>
                            Example message {index + 1}
                          </label>
                          <span className="personality-actor-pill is-user">You say</span>
                        </div>
                        <textarea
                          id={`personality-message-${index}`}
                          rows={3}
                          maxLength={PERSONALITY_LIMITS.user}
                          value={item.user}
                          onChange={event => example(index, 'user', event.target.value)}
                          placeholder="What you might say..."
                        />
                      </div>

                      <div className="settings-field personality-dialogue-col">
                        <div className="personality-dialogue-lead">
                          <label htmlFor={`personality-reply-${index}`}>
                            Example reply {index + 1}
                          </label>
                          <span className="personality-actor-pill is-assistant">Ankita replies</span>
                        </div>
                        <textarea
                          id={`personality-reply-${index}`}
                          rows={3}
                          maxLength={PERSONALITY_LIMITS.assistant}
                          value={item.assistant}
                          onChange={event => example(index, 'assistant', event.target.value)}
                          placeholder="How she should reply..."
                        />
                      </div>
                    </div>
                  </article>
                ))}
              </div>

              <div className="personality-add-wrap">
                <button
                  type="button"
                  className="personality-add"
                  disabled={draft.examples.length >= PERSONALITY_LIMITS.examples}
                  onClick={() => set('examples', [...draft.examples, { user: '', assistant: '' }])}
                >
                  <Icon name="plus" size={14} />
                  <span>Add example</span>
                </button>
              </div>
            </div>
          </details>

          {/* Grounding Info Banner */}
          <div className="personality-grounding-note">
            <Icon name="info" size={15} />
            <p className="settings-help">
              Voice and connected model chats use this style. A linked ChatGPT conversation keeps its own instructions. Facts, work results and permissions always come first.
            </p>
          </div>

          {/* Action Bar */}
          <div className="settings-savebar">
            <button
              type="button"
              className="settings-secondary"
              disabled={busy}
              onClick={() => {
                setDraft(normalizePersonality(DEFAULT_PERSONALITY));
                setNotice(null);
              }}
            >
              Restore default
            </button>
            <button
              type="button"
              className="settings-primary"
              disabled={busy}
              onClick={save}
            >
              {busy ? 'Saving...' : 'Save personality'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
