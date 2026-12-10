/** Deterministic, renderer-free character simulation. Intended for reuse by the game server. */
import type { Block, World } from '../../shared/src/world.ts';

export const TUNING = {
  radius: 0.4,
  height: 1.8,
  walkSpeed: 4,
  runSpeed: 8,
  jumpSpeed: 6,
  gravity: 18,
  stepHeight: 0.3,
} as const;

export const FIXED_DT = 1 / 60;

export interface PlayerState {
  x: number;
  y: number;
  z: number;
  vy: number;
  facing: number;
  grounded: boolean;
}

export interface MoveInput {
  /** -1 left .. 1 right */
  strafe: number;
  /** -1 back .. 1 forward */
  forward: number;
  run: boolean;
  jump: boolean;
  cameraYaw: number;
}

export function spawnPlayer(world: World): PlayerState {
  const { x, z, yaw } = world.spawn;
  return { x, y: 0, z, vy: 0, facing: yaw, grounded: true };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const finite = (v: number) => (Number.isFinite(v) ? v : 0);

function overlaps(x: number, z: number, b: Block): boolean {
  const dx = x - clamp(x, b.x - b.width / 2, b.x + b.width / 2);
  const dz = z - clamp(z, b.z - b.depth / 2, b.z + b.depth / 2);
  return dx * dx + dz * dz < TUNING.radius * TUNING.radius;
}

function pushOut(x: number, z: number, b: Block): [number, number] {
  const minX = b.x - b.width / 2;
  const maxX = b.x + b.width / 2;
  const minZ = b.z - b.depth / 2;
  const maxZ = b.z + b.depth / 2;
  const nx = clamp(x, minX, maxX);
  const nz = clamp(z, minZ, maxZ);
  const dx = x - nx;
  const dz = z - nz;
  const dist = Math.hypot(dx, dz);
  if (dist > 1e-9) {
    const k = TUNING.radius / dist;
    return [nx + dx * k, nz + dz * k];
  }
  // Centre is inside the footprint: leave through the nearest face.
  const exits: [number, number, number][] = [
    [x - minX, minX - TUNING.radius, z],
    [maxX - x, maxX + TUNING.radius, z],
    [z - minZ, x, minZ - TUNING.radius],
    [maxZ - z, x, maxZ + TUNING.radius],
  ];
  exits.sort((a, c) => a[0] - c[0]);
  return [exits[0]![1], exits[0]![2]];
}

/** True when a body standing at this spot would not be inside the boundary or a solid block. */
export function isPositionFree(world: World, x: number, y: number, z: number): boolean {
  if (![x, y, z].every(Number.isFinite)) return false;
  const limit = world.halfSize - TUNING.radius;
  if (Math.abs(x) > limit || Math.abs(z) > limit || y < 0 || y > 200) return false;
  for (const b of world.blocks) {
    if (!b.solid) continue;
    const blocksBody = y + TUNING.stepHeight < b.base + b.height && y + TUNING.height > b.base;
    if (blocksBody && overlaps(x, z, b)) return false;
  }
  return true;
}

export function stepPlayer(s: PlayerState, input: MoveInput, world: World, dt = FIXED_DT): PlayerState {
  // Input is treated as untrusted: clamp and normalise so no input can exceed run speed.
  let strafe = clamp(finite(input.strafe), -1, 1);
  let forward = clamp(finite(input.forward), -1, 1);
  const length = Math.hypot(strafe, forward);
  if (length > 1) {
    strafe /= length;
    forward /= length;
  }
  const yaw = finite(input.cameraYaw);
  const speed = input.run ? TUNING.runSpeed : TUNING.walkSpeed;
  const vx = (-Math.sin(yaw) * forward + Math.cos(yaw) * strafe) * speed;
  const vz = (-Math.cos(yaw) * forward - Math.sin(yaw) * strafe) * speed;

  const limit = world.halfSize - TUNING.radius;
  let x = clamp(s.x + vx * dt, -limit, limit);
  let z = clamp(s.z + vz * dt, -limit, limit);

  for (const b of world.blocks) {
    if (!b.solid) continue;
    const top = b.base + b.height;
    const blocksBody = s.y + TUNING.stepHeight < top && s.y + TUNING.height > b.base;
    if (blocksBody && overlaps(x, z, b)) [x, z] = pushOut(x, z, b);
  }

  let vy = input.jump && s.grounded ? TUNING.jumpSpeed : s.vy;
  vy -= TUNING.gravity * dt;
  let y = s.y + vy * dt;

  let floor = 0;
  for (const b of world.blocks) {
    if (!b.solid || !overlaps(x, z, b)) continue;
    const top = b.base + b.height;
    if (top <= s.y + TUNING.stepHeight) floor = Math.max(floor, top);
    // Head hits the underside of an overhead block.
    else if (vy > 0 && b.base >= s.y + TUNING.height && y + TUNING.height > b.base) {
      y = b.base - TUNING.height;
      vy = 0;
    }
  }

  const grounded = y <= floor && vy <= 0;
  if (grounded) {
    y = floor;
    vy = 0;
  }
  const facing = length > 0.05 ? Math.atan2(-vx, -vz) : s.facing;
  return { x, y, z, vy, facing, grounded };
}
