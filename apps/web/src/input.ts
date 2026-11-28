/** Keyboard, mouse-drag and touch input merged into one per-frame snapshot. */
import type { Action, Settings } from './settings.ts';

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function createInput(canvas: HTMLElement, settings: Settings, isPaused: () => boolean) {
  const held = new Set<string>();
  const stick = { x: 0, y: 0 };
  let touchRun = false;
  let jumpQueued = false;
  let interactQueued = false;
  let lookX = 0;
  let lookY = 0;

  const reset = () => {
    held.clear();
    stick.x = stick.y = 0;
    jumpQueued = interactQueued = false;
  };

  window.addEventListener('keydown', (e) => {
    if (isPaused()) return;
    if (Object.values(settings.bindings).includes(e.code)) e.preventDefault();
    held.add(e.code);
    if (!e.repeat && e.code === settings.bindings.jump) jumpQueued = true;
    if (!e.repeat && e.code === settings.bindings.interact) interactQueued = true;
  });
  window.addEventListener('keyup', (e) => held.delete(e.code));
  window.addEventListener('blur', reset);

  // Drag on the world to look around (mouse and touch).
  let lookPointer: number | null = null;
  let last = { x: 0, y: 0 };
  canvas.addEventListener('pointerdown', (e) => {
    if (lookPointer !== null) return;
    lookPointer = e.pointerId;
    last = { x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId !== lookPointer) return;
    lookX += e.clientX - last.x;
    lookY += e.clientY - last.y;
    last = { x: e.clientX, y: e.clientY };
  });
  const endLook = (e: PointerEvent) => {
    if (e.pointerId === lookPointer) lookPointer = null;
  };
  canvas.addEventListener('pointerup', endLook);
  canvas.addEventListener('pointercancel', endLook);

  const pad = el('stick');
  const knob = el('knob');
  let stickPointer: number | null = null;
  const moveStick = (e: PointerEvent) => {
    const r = pad.getBoundingClientRect();
    const reach = r.width / 2;
    let x = (e.clientX - r.left - reach) / reach;
    let y = (e.clientY - r.top - reach) / reach;
    const length = Math.hypot(x, y);
    if (length > 1) {
      x /= length;
      y /= length;
    }
    stick.x = x;
    stick.y = y;
    knob.style.transform = `translate(${x * reach * 0.6}px, ${y * reach * 0.6}px)`;
  };
  pad.addEventListener('pointerdown', (e) => {
    stickPointer = e.pointerId;
    pad.setPointerCapture(e.pointerId);
    moveStick(e);
  });
  pad.addEventListener('pointermove', (e) => {
    if (e.pointerId === stickPointer) moveStick(e);
  });
  const endStick = (e: PointerEvent) => {
    if (e.pointerId !== stickPointer) return;
    stickPointer = null;
    stick.x = stick.y = 0;
    knob.style.transform = '';
  };
  pad.addEventListener('pointerup', endStick);
  pad.addEventListener('pointercancel', endStick);

  el('touch-jump').addEventListener('pointerdown', () => (jumpQueued = true));
  el('touch-use').addEventListener('pointerdown', () => (interactQueued = true));
  el('touch-run').addEventListener('pointerdown', (e) => {
    touchRun = !touchRun;
    (e.currentTarget as HTMLElement).setAttribute('aria-pressed', String(touchRun));
  });

  const down = (action: Action) => (held.has(settings.bindings[action]) ? 1 : 0);

  return {
    reset,
    move: () => ({
      forward: down('forward') - down('back') - stick.y,
      strafe: down('right') - down('left') + stick.x,
      run: down('run') === 1 || touchRun,
    }),
    takeLook() {
      const delta = { x: lookX, y: lookY };
      lookX = lookY = 0;
      return delta;
    },
    takeJump() {
      const queued = jumpQueued;
      jumpQueued = false;
      return queued;
    },
    takeInteract() {
      const queued = interactQueued;
      interactQueued = false;
      return queued;
    },
  };
}
