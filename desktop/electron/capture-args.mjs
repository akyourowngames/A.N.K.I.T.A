// ffmpeg arguments for call capture, kept pure so tests can prove the window
// target and the desktop fallback without spawning a process.

export const FRAME_SCALE = 640; // Pixels wide for camera frames: readable on a phone without eating the LAN.
export const SCREEN_SCALE = 1280; // Shared screens stay legible; JPEG at 6 fps keeps the LAN calm.
export const CAMERA_FPS = 12; // Frames per second the phone's live view receives.
export const SCREEN_FPS = 6; // Slower: shared screens are mostly static and JPEG runs larger.
export const TARGET_CHARS = 120; // Longest window title accepted from the reason that names it.

/** One-line window title from an untrusted reason; control glyphs never reach ffmpeg. */
export function safeTarget(value) {
  return String(value ?? '').replace(/\p{Cc}/gu, ' ').trim().slice(0, TARGET_CHARS);
}

export function captureArgs({ source, device, platform = process.platform } = {}) {
  if (platform !== 'win32') throw new Error('Camera calls need Windows DirectShow.');
  if (source === 'screen') {
    const target = safeTarget(device);
    return ['-hide_banner', '-loglevel', 'error', '-f', 'gdigrab', '-framerate', String(SCREEN_FPS),
      '-i', target ? `title=${target}` : 'desktop',
      '-vf', `fps=${SCREEN_FPS},scale=${SCREEN_SCALE}:-2`, '-q:v', '8', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'];
  }
  if (!device) throw new Error('No camera was selected.');
  return ['-hide_banner', '-loglevel', 'error', '-f', 'dshow', '-rtbufsize', '100M', '-i', `video=${device}`,
    '-vf', `fps=${CAMERA_FPS},scale=${FRAME_SCALE}:-2`, '-q:v', '6', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'];
}
