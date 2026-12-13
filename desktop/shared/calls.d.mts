export const CALL_EVENT: 'call-state';
export const CALL_SOURCES: readonly ['camera', 'screen'];
export const CALL_ACTIONS: Readonly<{ start: 'callStart'; answer: 'callAnswer'; decline: 'callDecline'; end: 'callEnd'; source: 'callSource'; device: 'callDevice'; cameras: 'callCameras'; state: 'callState'; preview: 'callPreview' }>;
export const CALL_PHASE_LABELS: Readonly<Record<'idle' | 'ringing' | 'active', string>>;
