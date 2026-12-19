import { parseWorld, type Vec3 } from '../../../packages/shared/src/world.ts';
import { parseLifeConfig } from '../../../packages/shared/src/life-config.ts';
import { DEFAULT_ROOM, type InputCmd, type SnapPlayer } from '../../../packages/shared/src/protocol.ts';
import { cameraPosition } from '../../../packages/game-core/src/camera.ts';
import { sampleTrack, type TrackSample } from '../../../packages/game-core/src/interpolation.ts';
import { findInteractable } from '../../../packages/game-core/src/interaction.ts';
import { FIXED_DT, spawnPlayer, stepPlayer, type PlayerState } from '../../../packages/game-core/src/movement.ts';
import { Predictor } from '../../../packages/game-core/src/prediction.ts';
import content from '../content/world.dev.json';
import lifeContent from '../content/life.dev.json';
import { createAccount } from './account.ts';
import { createInput } from './input.ts';
import { createLifeSession } from './life-session.ts';
import { createMenu } from './menu.ts';
import { createNet, type Net, type NetStatus } from './net.ts';
import { createRenderer, type DrawBox } from './renderer.ts';
import { loadSettings } from './settings.ts';
import { createTelemetry } from './telemetry.ts';
import { avatarBoxes, remoteShirt, worldBoxes } from './scene.ts';

const el = (id: string) => document.getElementById(id)!;
/** Other players are drawn this far in the past so there are two snapshots to blend between. */
const INTERPOLATION_MS = 100;
const SEND_INTERVAL_MS = 50;
const MAX_INPUTS_PER_MESSAGE = 20;

interface Remote {
  name: string;
  samples: TrackSample[];
  stride: number;
  lastX: number;
  lastZ: number;
}

const wrapYaw = (yaw: number) => {
  const turn = 2 * Math.PI;
  return ((((yaw + Math.PI) % turn) + turn) % turn) - Math.PI;
};
const toState = (p: SnapPlayer): PlayerState => ({ x: p.x, y: p.y, z: p.z, vy: p.vy, facing: p.facing, grounded: p.grounded });

function start() {
  const world = parseWorld(content);
  const canvas = el('view') as HTMLCanvasElement;
  const renderer = createRenderer(canvas);
  const settings = loadSettings();
  let isPaused = () => false;
  const input = createInput(canvas, settings, () => isPaused());
  const menu = createMenu(settings, () => input.reset());
  const life = createLifeSession(parseLifeConfig(lifeContent, world), () => input.reset());
  isPaused = () => menu.isOpen() || life.isPaused();
  const telemetry = createTelemetry((text) => (el('perf').textContent = text));
  const staticBoxes: DrawBox[] = worldBoxes(world);

  el('world-name').textContent = world.name;
  let player = spawnPlayer(world);
  const predictor = new Predictor(world, player);
  const remotes = new Map<number, Remote>();
  const unsent: InputCmd[] = [];
  let myId = -1;
  let myName = '';
  let rosterKey = '';
  let lastSend = 0;

  // Multiplayer needs the page to be served by the game server. A local file just plays alone.
  const served = location.protocol === 'http:' || location.protocol === 'https:';
  let mode: NetStatus = served ? 'connecting' : 'solo';
  let net: Net | null = null;

  const renderRoster = () => {
    const entries = [...remotes].sort((a, b) => a[0] - b[0]);
    const key = [myName, ...entries.map(([id, r]) => `${id}:${r.name}`)].join('|');
    if (key === rosterKey) return;
    rosterKey = key;
    const items = [`${myName} (you)`, ...entries.map(([, r]) => r.name)].map((text) => {
      const li = document.createElement('li');
      li.textContent = text; // Names are user-controlled: never use innerHTML.
      return li;
    });
    el('players').replaceChildren(...(mode === 'online' ? items : []));
    if (mode === 'online') el('net').textContent = `Online · ${items.length} ${items.length === 1 ? 'player' : 'players'}`;
  };

  if (served) {
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    net = createNet(`${scheme}://${location.host}/ws`, DEFAULT_ROOM, settings.name.trim() || null, createAccount(), {
      onWelcome(msg) {
        myId = msg.id;
        myName = msg.you.name;
        if (msg.restored) el('message').textContent = 'Welcome back. Your last position was restored.';
        if (msg.restored) messageTimer = 4000;
        predictor.reset(toState(msg.you));
        player = predictor.state;
        unsent.length = 0;
        remotes.clear();
        rosterKey = '';
      },
      onSnapshot(msg) {
        const received = performance.now();
        const seen = new Set<number>();
        for (const p of msg.players) {
          if (p.id === myId) {
            if (predictor.reconcile(toState(p), msg.ack)) player = predictor.state;
            continue;
          }
          seen.add(p.id);
          let remote = remotes.get(p.id);
          if (!remote) {
            remote = { name: p.name, samples: [], stride: 0, lastX: p.x, lastZ: p.z };
            remotes.set(p.id, remote);
          }
          remote.name = p.name;
          remote.samples.push({ t: received, x: p.x, y: p.y, z: p.z, facing: p.facing });
          while (remote.samples.length > 2 && remote.samples[0]!.t < received - 1000) remote.samples.shift();
        }
        for (const id of [...remotes.keys()]) if (!seen.has(id)) remotes.delete(id);
        renderRoster();
      },
      onStatus(status, detail) {
        mode = status;
        if (status !== 'online') el('net').textContent = detail;
        if (status !== 'online') el('players').replaceChildren();
        rosterKey = '';
      },
    });
  }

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

    // While connecting, reconnecting or closed the player stands still rather than drifting from the server.
    const paused = isPaused();
    const simulate = !paused && (mode === 'solo' || mode === 'online');
    if (simulate) {
      // Cap catch-up so a background tab does not simulate a huge jump.
      accumulator += Math.min(ms / 1000, 0.25);
      while (accumulator >= FIXED_DT) {
        const move = input.move();
        const jump = input.takeJump();
        const before = player;
        if (mode === 'online') {
          const cameraYaw = wrapYaw(yaw);
          const cmd = predictor.apply({ ...move, jump, cameraYaw });
          unsent.push({ seq: cmd.seq, strafe: cmd.strafe, forward: cmd.forward, run: cmd.run, jump: cmd.jump, yaw: cameraYaw });
          player = predictor.state;
        } else {
          player = stepPlayer(player, { ...move, jump, cameraYaw: yaw }, world);
        }
        stride += Math.hypot(player.x - before.x, player.z - before.z) * 2.6;
        accumulator -= FIXED_DT;
      }
    } else {
      accumulator = 0;
    }

    if (net && mode === 'online' && now - lastSend >= SEND_INTERVAL_MS) {
      lastSend = now;
      while (unsent.length > 0) net.send(unsent.splice(0, MAX_INPUTS_PER_MESSAGE));
    }

    const nearby = findInteractable(player.x, player.z, world.interactables);
    const held = input.move();
    const out = life.frame({
      ms,
      running: simulate,
      moving: Math.hypot(held.forward, held.strafe) > 0.1,
      nearby,
      interact: input.takeInteract(),
    });
    const prompt = el('prompt');
    prompt.hidden = out.prompt === null;
    if (out.prompt !== null) prompt.textContent = out.prompt;
    if (out.message !== null) {
      el('message').textContent = out.message;
      messageTimer = 4000;
    }
    messageTimer -= ms;
    el('message').hidden = messageTimer <= 0;

    const target: Vec3 = [player.x, player.y + 1.6, player.z];
    const eye = cameraPosition(target, yaw, pitch, 6, world.blocks);
    // Hide the avatar when the camera is pulled in so close that it would fill the view.
    const close = Math.hypot(eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]) < 1.6;
    const boxes = close ? staticBoxes.slice() : staticBoxes.concat(avatarBoxes(player, stride));
    const shown: string[] = [];
    for (const [id, remote] of remotes) {
      const sample = sampleTrack(remote.samples, performance.now() - INTERPOLATION_MS);
      if (!sample) continue;
      remote.stride += Math.hypot(sample.x - remote.lastX, sample.z - remote.lastZ) * 2.6;
      remote.lastX = sample.x;
      remote.lastZ = sample.z;
      const state: PlayerState = { x: sample.x, y: sample.y, z: sample.z, vy: 0, facing: sample.facing, grounded: true };
      boxes.push(...avatarBoxes(state, remote.stride, remoteShirt(id)));
      const latest = remote.samples[remote.samples.length - 1]!;
      shown.push(`${id}:${latest.x.toFixed(2)},${latest.z.toFixed(2)}`);
    }
    renderer.render(eye, target, boxes, settings.renderScale, !settings.reducedEffects);
    // Read-only snapshots for automated browser checks.
    canvas.dataset.player = [player.x, player.y, player.z].map((v) => v.toFixed(2)).join(',');
    canvas.dataset.net = mode;
    canvas.dataset.remotes = shown.join(';');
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
