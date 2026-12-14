// Ask-about-a-window picker. Runs in its own transparent, sandboxed window:
// the mascot dot follows the pointer, and one click hands the global point to
// the main process, which captures the window under it.
export {};

type OverlayBridge = {
  pick: (point: { x: number; y: number }) => Promise<unknown>;
  cancel: () => Promise<unknown>;
};

declare global {
  interface Window { overlay: OverlayBridge }
}

const dot = document.getElementById('dot');
let picked = false;

window.addEventListener('pointermove', event => {
  if (!dot) return;
  dot.style.transform = `translate(${event.clientX}px, ${event.clientY}px)`;
  dot.style.opacity = '1';
});

window.addEventListener('pointerdown', event => {
  if (picked) return;
  picked = true;
  document.body.classList.add('picked');
  // screenX/screenY plus the point inside this window give a global DIP point.
  void window.overlay.pick({ x: Math.round(window.screenX + event.clientX), y: Math.round(window.screenY + event.clientY) });
});

window.addEventListener('keydown', event => {
  if (event.key === 'Escape') void window.overlay.cancel();
});
