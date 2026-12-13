export const CALL_REASON_EVENT: 'call-reason';
export const CALL_RULE_PROPOSAL_EVENT: 'call-rule-proposal';
export const CALL_REASON_URGENCIES: readonly ['silent', 'normal', 'urgent'];
export const CALL_REASON_SOURCES: readonly ['job', 'task', 'watch', 'schedule', 'approval', 'presence'];
export const CALL_REASON_ACTIONS: Readonly<{
  approve: 'approve'; decline: 'decline'; snooze: 'snooze'; text: 'text'; muteRule: 'mute-rule';
  acceptRule: 'accept-rule'; skipRule: 'skip-rule';
}>;
export const CALL_REASON_IPC: Readonly<{
  reasons: 'callReasonsList'; state: 'callReasonsState'; act: 'callReasonAct';
  rules: 'callRulesList'; proposals: 'callRuleProposals'; saveRule: 'callRuleSave'; removeRule: 'callRuleRemove'; ring: 'callReasonRing';
}>;
export const CALL_REASON_LIMITS: Readonly<{
  REASON_CHARS: 120; DETAIL_CHARS: 240; CHIP_CHARS: 40; CHIPS: 4;
  REASONS_KEEP: 50; RTTL_MS: 86_400_000; RULES_MAX: 40; PROPOSALS_MAX: 10; HELD_MAX: 20;
  SNOOZE_MS: 900_000; CARD_GROUP_MS: 45_000; DEDUPE_MS: 43_200_000; RULE_COOLDOWN_MINUTES: 30;
  RING_TTL_MS: 45_000; RING_TTL_URGENT_MS: 150_000; URGENT_REPEAT_MS: 120_000;
  CAPS: Readonly<{ normal: 3; urgent: 3 }>;
}>;
