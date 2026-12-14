/**
 * Pure crop math for a window screenshot. The thumbnail returned by
 * desktopCapturer may not match the requested size exactly, so the physical
 * window rectangle is scaled into thumbnail pixels and clamped to the frame.
 */
export function fitCaptureRect({ windowRect, display, thumbnail }) {
  const scaleX = thumbnail.width / Math.max(1, display.width);
  const scaleY = thumbnail.height / Math.max(1, display.height);
  const rawWidth = Math.round(windowRect.width * scaleX), rawHeight = Math.round(windowRect.height * scaleY);
  if (!(rawWidth >= 1) || !(rawHeight >= 1)) return { x: 0, y: 0, width: thumbnail.width, height: thumbnail.height };
  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
  const x = clamp(Math.round(windowRect.x * scaleX), 0, Math.max(0, thumbnail.width - 1));
  const y = clamp(Math.round(windowRect.y * scaleY), 0, Math.max(0, thumbnail.height - 1));
  const width = clamp(rawWidth, 1, thumbnail.width - x);
  const height = clamp(rawHeight, 1, thumbnail.height - y);
  return { x, y, width, height };
}
