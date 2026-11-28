import { parseWorld, type Vec3 } from '../../../packages/shared/src/world.ts';
import { cameraPosition } from '../../../packages/game-core/src/camera.ts';
import { findInteractable } from '../../../packages/game-core/src/interaction.ts';
import { FIXED_DT, spawnPlayer, stepPlayer } from '../../../packages/game-core/src/movement.ts';
import content from '../content/world.dev.json';
import { createInput } from './input.ts';
import { createMenu } from './menu.ts';
import { createRenderer, type DrawBox } from './renderer.ts';
import { loadSettings } from './settings.ts';
import { createTelemetry } from './telemetry.ts';
import { avatarBoxes, worldBoxes } from './scene.ts';

const el = (id: string) => document.getElementById(id)!;

function start() {
  const world = parseWorld(content);
  const canvas = el('view') as HTMLCanvasElement;
  const renderer = createRenderer(canvas);
  const settings = loadSettings();
  let isMenuOpen = () => false;
  const input = createInput(canvas, settings, () => isMenuOpen());
  isMenuOpen = createMenu(settings, () => input.reset()).isOpen;
  const telemetry = createTelemetry((text) => (el('perf').textContent = text));
  const staticBoxes: DrawBox[] = worldBoxes(world);

  el('world-name').textContent = world.name;
  let player = spawnPlayer(world);
  let yaw = world.spawn.yaw;
  let pitch = 0.35;
  let accumulator = 0;
  let previous = performance.now();
  let messageTimer = 0;
  let stride = 0;

  const frame = (now: number) => {
    const ms = Math.max(0, now - previous);
    previous = now;
    telemetry.frame(ms);

    const look = input.takeLook();
    yaw -= look.x * 0.005 * settings.sensitivity;
    pitch = Math.min(1.25, Math.max(0.02, pitch + look.y * 0.004 * settings.sensitivity));

    if (!isMenuOpen()) {
      // Cap catch-up so a background tab does not simulate a huge jump.
      accumulator += Math.min(ms / 1000, 0.25);
      while (accumulator >= FIXED_DT) {
        const move = input.move();
        const before = player;
        player = stepPlayer(player, { ...move, jump: input.takeJump(), cameraYaw: yaw }, world);
        stride += Math.hypot(player.x - before.x, player.z - before.z) * 2.6;
        accumulator -= FIXED_DT;
      }
    }

    const nearby = findInteractable(player.x, player.z, world.interactables);
    const prompt = el('prompt');
    prompt.hidden = !nearby;
    if (nearby) prompt.textContent = nearby.prompt;
    if (input.takeInteract() && nearby) {
      el('message').textContent = nearby.message;
      messageTimer = 4000;
    }
    messageTimer -= ms;
    el('message').hidden = messageTimer <= 0;

    const target: Vec3 = [player.x, player.y + 1.6, player.z];
    const eye = cameraPosition(target, yaw, pitch, 6, world.blocks);
    // Hide the avatar when the camera is pulled in so close that it would fill the view.
    const close = Math.hypot(eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]) < 1.6;
    renderer.render(
      eye, target, close ? staticBoxes : staticBoxes.concat(avatarBoxes(player, stride)),
      settings.renderScale, !settings.reducedEffects,
    );
    // Read-only snapshot for automated browser checks.
    canvas.dataset.player = [player.x, player.y, player.z].map((v) => v.toFixed(2)).join(',');
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

try {
  start();
} catch (error) {
  const box = el('error');
  box.hidden = false;
  box.textContent = error instanceof Error ? error.message : 'The game could not start.';
}
