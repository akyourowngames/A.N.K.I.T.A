// Shared call event and IPC names. Kept apart from the phone wire constants so
// the renderer never imports server-only code.
export const CALL_EVENT = 'call-state';
export const CALL_SOURCES = Object.freeze(['camera', 'screen']);
export const CALL_ACTIONS = Object.freeze({
  start: 'callStart', answer: 'callAnswer', decline: 'callDecline', end: 'callEnd', source: 'callSource', device: 'callDevice', cameras: 'callCameras', state: 'callState',
  preview: 'callPreview',
});
export const CALL_PHASE_LABELS = Object.freeze({ idle: 'No call', ringing: 'Calling your phone', active: 'On a call' });
