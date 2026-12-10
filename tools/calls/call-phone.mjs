export const name = 'call_phone';
export const description = 'Ring the paired phone and start a live camera call with this conversation. Use only when the user asks to be called or to watch/hear this computer; the call shows the laptop camera (or screen) on the phone.';
export const parameters = { type: 'object', properties: {
  message: { type: 'string', description: 'One short line shown on the ringing phone, for example the reason for the call.' },
}, additionalProperties: false };

async function run(args = {}, ctx = {}) {
  if (!ctx.phoneCalls) return 'Error: phone calls are not available in this session.';
  try {
    const threadId = ctx.assistantOwnerId || ctx.scheduleThreadId || '';
    const state = await ctx.phoneCalls.start({ threadId, message: typeof args.message === 'string' ? args.message : '', source: 'camera' });
    return JSON.stringify({ status: state.phase, callId: state.id, conversation: state.threadName,
      note: 'The paired phone is ringing. Once answered, this computer\'s camera is visible on the phone; frames stay on the local network.' });
  } catch (error) { return `Error: ${error.message}`; }
}

/** Every call asks once: it shares this computer's camera on the local network. */
export function needsApproval() { return true; }

export function approval(args = {}) {
  return `Call the paired phone${args?.message ? `: ${String(args.message).slice(0, 80)}` : ''} and share this computer's camera on the local network.`;
}

export { run };
