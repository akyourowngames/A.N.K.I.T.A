import type { EngineEvent } from '../../../shared/wire';
import { isSoundEnabled, playSound, type SoundCue } from '../island/sound.ts';

// "Sound of work": quiet cues that let you hear what the agent is doing while
// it runs in the background. Reading turns a page, writing saves a file,
// other tools tick softly, and streaming text types.
const READ_TOOLS = new Set([
  'read_file', 'list_dir', 'glob', 'search_files',
  'web_search', 'web_fetch', 'scrape_low', 'scrape_mid', 'scrape_high',
  'github_notifications',
]);
const WRITE_TOOLS = new Set([
  'write_file', 'edit_file', 'edit_lines', 'apply_patch', 'create_dir', 'move_file', 'delete_file',
]);
const TOOL_CUE_GAP_MS = 100; // ms — at most one tool cue per burst; batches must not machine-gun.
const TYPE_CUE_GAP_MS = 80; // ms — about twelve soft key clicks a second while text streams.

export function cueForTool(name: string): SoundCue {
  if (WRITE_TOOLS.has(name)) return 'save';
  if (READ_TOOLS.has(name)) return 'page';
  return 'work';
}

let lastToolAt = 0;
let lastTypeAt = 0;

/** Maps one engine event to at most one quiet cue. Never throws. */
export function handleEngineSound(event: EngineEvent, now = performance.now()): void {
  if (!isSoundEnabled()) return;
  try {
    if (event.type === 'tool-call') {
      if (now - lastToolAt < TOOL_CUE_GAP_MS) return;
      lastToolAt = now;
      playSound(cueForTool(event.name));
    } else if (event.type === 'tool-result') {
      if (event.isError) playSound('error');
    } else if (event.type === 'assistant-delta' && event.text) {
      if (now - lastTypeAt < TYPE_CUE_GAP_MS) return;
      lastTypeAt = now;
      playSound('type');
    }
  } catch {
    // Sound is optional; it must never affect the chat.
  }
}
