import React, { useState } from 'react';
import type { CallReasonView, CallRuleView } from '../../../../shared/wire';
import { CALL_REASON_IPC } from '../../../../shared/call-reason.mjs';
import { Card, PillBtn } from './Card';

const URGENCY = {
  silent: { wash: 'soft', label: 'When you can' },
  normal: { wash: 'amber', label: 'Normal' },
  urgent: { wash: 'red', label: 'Urgent' },
} as const;

function act(action: string, reasonId: string) {
  return window.ankita.invoke(CALL_REASON_IPC.act, { reasonId, action });
}

/** One reason card: why Ankita is reaching out and what can be done now. */
export function CallReasonCard({ reason, onDone }: { reason: CallReasonView; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const tone = URGENCY[reason.urgency] || URGENCY.silent;
  const run = (action: string) => {
    if (busy) return;
    setBusy(true);
    void act(action, reason.id).catch(() => {}).finally(() => { setBusy(false); onDone(); });
  };
  const ring = () => {
    if (busy) return;
    setBusy(true);
    void window.ankita.invoke(CALL_REASON_IPC.ring, { reasonId: reason.id }).catch(() => {}).finally(() => { setBusy(false); onDone(); });
  };
  return <div className="island-view island-call-reason">
    <Card wash={tone.wash} className="island-reason-card">
      <div className="island-reason-head">
        <span className="island-reason-dot" data-urgency={reason.urgency} aria-hidden="true" />
        <span className="island-reason-who">Ankita · needs you</span>
        <span className="island-reason-pill" data-urgency={reason.urgency}>{tone.label}</span>
      </div>
      <div className="island-reason-line">{reason.reason}</div>
      {!!reason.detail && <div className="island-reason-detail">{reason.detail}</div>}
      {!!reason.chips.length && <div className="island-reason-chips">
        {reason.chips.map((chip, index) => <span key={`${chip.kind}-${index}`} className="island-reason-chip" data-kind={chip.kind}>{chip.text}</span>)}
      </div>}
      <div className="island-reason-actions">
        {reason.actions.includes('approve') && <PillBtn kind="primary" onClick={() => run('approve')} disabled={busy}>Approve</PillBtn>}
        {reason.actions.includes('snooze') && <PillBtn kind="secondary" onClick={() => run('snooze')} disabled={busy}>Snooze 15m</PillBtn>}
        {reason.delivery !== 'ring' && <PillBtn kind="secondary" onClick={ring} disabled={busy}>Ring my phone</PillBtn>}
        {(reason.actions.includes('decline') || reason.actions.includes('text')) && <PillBtn kind="secondary" onClick={() => run('decline')} disabled={busy}>Dismiss</PillBtn>}
        <button type="button" className="island-text-button" disabled={busy} onClick={() => run('mute-rule')}>Never call for this</button>
      </div>
    </Card>
  </div>;
}

/** A rule Ankita proposed; it cannot ring until the user accepts it. */
export function CallRuleProposalCard({ rule, onDone }: { rule: CallRuleView; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const run = (action: string) => {
    if (busy) return;
    setBusy(true);
    void act(action, rule.id).catch(() => {}).finally(() => { setBusy(false); onDone(); });
  };
  return <div className="island-view island-call-reason">
    <Card wash="indigo" className="island-reason-card">
      <div className="island-reason-head">
        <span className="island-reason-dot" data-urgency="normal" aria-hidden="true" />
        <span className="island-reason-who">Ankita · new calling rule</span>
        <span className="island-reason-pill">{rule.urgency}</span>
      </div>
      <div className="island-reason-line">{rule.name}</div>
      <div className="island-reason-detail">{rule.reasonTemplate || `Calls you when: ${String(rule.trigger.kind || '').replace(/-/g, ' ')}`}</div>
      <div className="island-reason-actions">
        <PillBtn kind="primary" onClick={() => run('accept-rule')} disabled={busy}>Allow this call</PillBtn>
        <PillBtn kind="secondary" onClick={() => run('skip-rule')} disabled={busy}>Not now</PillBtn>
      </div>
    </Card>
  </div>;
}
