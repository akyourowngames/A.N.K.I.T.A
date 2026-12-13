import React, { useCallback, useEffect, useState } from 'react';
import type { CallReasonView, CallRuleView } from '../../../shared/wire';
import { CALL_REASON_IPC } from '../../../shared/call-reason.mjs';

type CallState = { presence: 'present' | 'away'; quietHours: string; day: string; spent: { normal: number; urgent: number }; caps: { normal: number; urgent: number }; held: number; rulesEnabled: number; mode: string };

const KINDS = [
  { id: 'job-failed', label: 'A scheduled job fails' },
  { id: 'job-end', label: 'A scheduled job finishes' },
  { id: 'job-approval', label: 'A scheduled job needs approval' },
  { id: 'task-end', label: 'A background task finishes' },
  { id: 'task-error', label: 'A background task fails' },
  { id: 'approval', label: 'An action needs approval' },
  { id: 'schedule', label: 'A time I choose (accountability call)' },
  { id: 'watch-change', label: 'A watched page changes' },
];
const URGENCIES = [{ id: 'silent', label: 'Silent — card only' }, { id: 'normal', label: 'Normal — one ring' }, { id: 'urgent', label: 'Urgent — rings through' }];

type Draft = { name: string; kind: string; target: string; urgency: string; template: string; cron: string; url: string; regex: string; everyMinutes: string; allowedAtNight: boolean; cooldownMinutes: string };
const EMPTY: Draft = { name: '', kind: 'job-failed', target: '', urgency: 'normal', template: '', cron: '', url: '', regex: '', everyMinutes: '15', allowedAtNight: false, cooldownMinutes: '30' };

/** "When Ankita may call me": rules, daily budget and presence in one place. */
export function CallsSettings() {
  const [rules, setRules] = useState<CallRuleView[]>([]);
  const [proposals, setProposals] = useState<CallRuleView[]>([]);
  const [summary, setSummary] = useState<CallState | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  const load = useCallback(() => {
    void window.ankita.invoke<CallRuleView[]>(CALL_REASON_IPC.rules).then(list => setRules(Array.isArray(list) ? list : [])).catch(() => {});
    void window.ankita.invoke<CallRuleView[]>(CALL_REASON_IPC.proposals).then(list => setProposals(Array.isArray(list) ? list : [])).catch(() => {});
    void window.ankita.invoke<CallState | null>(CALL_REASON_IPC.state).then(next => setSummary(next || null)).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  const save = (rule: Record<string, unknown>) => {
    setBusy(true); setNotice('');
    void window.ankita.invoke(CALL_REASON_IPC.saveRule, { rule }).then(() => load())
      .catch(error => setNotice(error instanceof Error ? error.message : 'Could not save that rule.'))
      .finally(() => setBusy(false));
  };
  const act = (reasonId: string, action: string) => {
    void window.ankita.invoke(CALL_REASON_IPC.act, { reasonId, action }).then(() => load()).catch(() => {});
  };
  const add = () => {
    if (!draft.name.trim()) { setNotice('Give the rule a short name.'); return; }
    const trigger: Record<string, unknown> = { kind: draft.kind };
    if (draft.kind.startsWith('job-') && draft.target.trim()) trigger.routineId = draft.target.trim();
    if ((draft.kind === 'task-end' || draft.kind === 'task-error') && draft.target.trim()) trigger.threadId = draft.target.trim();
    if (draft.kind === 'schedule') {
      const cron = draft.cron.trim();
      if (!cron) { setNotice('Write a schedule like 0 19 * * * for 7 pm daily.'); return; }
      trigger.cron = cron;
    }
    if (draft.kind === 'watch-change') {
      const url = draft.url.trim();
      if (!/^https:\/\//i.test(url)) { setNotice('Watches need an https page address.'); return; }
      trigger.url = url;
      trigger.regex = draft.regex.trim();
      trigger.everyMinutes = Number(draft.everyMinutes) || 15;
    }
    save({
      name: draft.name.trim(), trigger, urgency: draft.urgency,
      reasonTemplate: draft.template.trim(), allowedAtNight: draft.allowedAtNight,
      cooldownMinutes: Number(draft.cooldownMinutes) || undefined,
      ...(draft.urgency === 'urgent' ? { userConfirmedUrgent: true } : {}),
    });
    setDraft(EMPTY);
  };

  return <div className="settings-content">
    <div className="settings-heading"><span className="settings-heading-icon"><span aria-hidden="true">☎</span></span><h1 id="settings-title">When Ankita may call me</h1>
      <p>Every call earns its ring: a reason, a budget and quiet hours. Approvals still work from the card without answering.</p></div>

    {summary && <section className="settings-panel">
      <div className="settings-job-overview" aria-label="Call budget today">
        <div><strong>{summary.spent.normal}/{summary.caps.normal}</strong><span>Normal today</span></div>
        <div><strong>{summary.spent.urgent}/{summary.caps.urgent}</strong><span>Urgent today</span></div>
        <div><strong>{summary.rulesEnabled}</strong><span>Rules on</span></div>
        <div><strong>{summary.held}</strong><span>Held quietly</span></div>
      </div>
      <p className="settings-help">You are {summary.presence === 'away' ? 'away' : 'at the laptop'}. Quiet hours: {summary.quietHours || 'not set'}. Mode: {summary.mode}. Silent cards never ring; held reasons wait for morning.</p>
    </section>}

    {proposals.length > 0 && <section className="settings-panel">
      <div className="settings-section-lead"><span className="settings-section-symbol" aria-hidden="true">?</span><div><h2>Waiting for you</h2><p>Ankita proposed these calls. Nothing rings until you allow one.</p></div></div>
      {proposals.map(rule => <div key={rule.id} className="settings-switch-row">
        <span><strong>{rule.name}</strong><small>{String(rule.trigger.kind).replace(/-/g, ' ')} · {rule.urgency}</small></span>
        <span><button type="button" className="settings-primary" onClick={() => act(rule.id, 'accept-rule')}>Allow</button>
          <button type="button" className="settings-navigation-link" onClick={() => act(rule.id, 'skip-rule')}>Not now</button></span>
      </div>)}
    </section>}

    <section className="settings-panel">
      <div className="settings-section-lead"><span className="settings-section-symbol" aria-hidden="true">☎</span><div><h2>Rules</h2><p>Each rule says what happened, how urgent it is and what a normal day allows.</p></div></div>
      {rules.length === 0 && <p className="settings-help">No rules yet. Add one below; without a rule Ankita only calls when you ask her to.</p>}
      {rules.map(rule => <div key={rule.id} className="settings-switch-row">
        <span><strong>{rule.name}</strong><small>{String(rule.trigger.kind).replace(/-/g, ' ')}{rule.trigger.routineId ? ` · ${String(rule.trigger.routineId)}` : ''} · {rule.urgency} · {rule.history.rings} rings</small></span>
        <span>
          <button type="button" className="settings-navigation-link" onClick={() => save({ ...rule, enabled: !rule.enabled })}>{rule.enabled ? 'Pause' : 'Turn on'}</button>
          <button type="button" className="settings-navigation-link" onClick={() => { void window.ankita.invoke(CALL_REASON_IPC.removeRule, { ruleId: rule.id }).then(() => load()).catch(() => {}); }}>Delete</button>
        </span>
      </div>)}
    </section>

    <section className="settings-panel">
      <div className="settings-section-lead"><span className="settings-section-symbol" aria-hidden="true">+</span><div><h2>New rule</h2><p>A template can use {'{name}'} and {'{status}'}.</p></div></div>
      <div className="settings-field"><label htmlFor="call-rule-name">Name</label><input id="call-rule-name" value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} placeholder="Nightly build" /></div>
      <div className="settings-field"><label htmlFor="call-rule-kind">When</label><select id="call-rule-kind" value={draft.kind} onChange={event => setDraft({ ...draft, kind: event.target.value })}>{KINDS.map(kind => <option key={kind.id} value={kind.id}>{kind.label}</option>)}</select></div>
      {(draft.kind.startsWith('job-') || draft.kind === 'task-end' || draft.kind === 'task-error') && <div className="settings-field"><label htmlFor="call-rule-target">Only this job or conversation (blank means any)</label><input id="call-rule-target" value={draft.target} onChange={event => setDraft({ ...draft, target: event.target.value })} /></div>}
      {draft.kind === 'schedule' && <div className="settings-field"><label htmlFor="call-rule-cron">Schedule</label><input id="call-rule-cron" value={draft.cron} onChange={event => setDraft({ ...draft, cron: event.target.value })} placeholder="0 19 * * *" /><small>Five fields: minute hour day month weekday. Times use your timezone.</small></div>}
      {draft.kind === 'watch-change' && <>
        <div className="settings-field"><label htmlFor="call-rule-url">Page address</label><input id="call-rule-url" value={draft.url} onChange={event => setDraft({ ...draft, url: event.target.value })} placeholder="https://ci.example.com/status" /></div>
        <div className="settings-field"><label htmlFor="call-rule-regex">Pattern to watch (optional)</label><input id="call-rule-regex" value={draft.regex} onChange={event => setDraft({ ...draft, regex: event.target.value })} placeholder="status: (\w+)" /><small>Only this captured text is compared between checks.</small></div>
        <div className="settings-field"><label htmlFor="call-rule-every">Check every minutes</label><input id="call-rule-every" type="number" min={5} value={draft.everyMinutes} onChange={event => setDraft({ ...draft, everyMinutes: event.target.value })} /></div>
      </>}
      <div className="settings-field"><label htmlFor="call-rule-urgency">How loud</label><select id="call-rule-urgency" value={draft.urgency} onChange={event => setDraft({ ...draft, urgency: event.target.value })}>{URGENCIES.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></div>
      <div className="settings-field"><label htmlFor="call-rule-template">Reason line</label><input id="call-rule-template" value={draft.template} onChange={event => setDraft({ ...draft, template: event.target.value })} placeholder="The {name} run failed" /></div>
      <div className="settings-field"><label htmlFor="call-rule-cooldown">Minimum minutes between calls</label><input id="call-rule-cooldown" type="number" min={0} value={draft.cooldownMinutes} onChange={event => setDraft({ ...draft, cooldownMinutes: event.target.value })} /></div>
      <label className="settings-switch-row"><span><strong>Allow at night</strong><small>Off: Urgent becomes a silent card during quiet hours instead of a held reason.</small></span><input type="checkbox" role="switch" checked={draft.allowedAtNight} onChange={event => setDraft({ ...draft, allowedAtNight: event.target.checked })} /></label>
      {!!notice && <p className="settings-help" role="status">{notice}</p>}
      <div className="settings-savebar"><span>Saved on this device</span><button type="button" className="settings-primary" disabled={busy} onClick={add}>{busy ? 'Saving…' : 'Add rule'}</button></div>
    </section>
  </div>;
}
