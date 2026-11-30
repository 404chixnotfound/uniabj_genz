/** Converts world data and player state into renderer boxes. */
import type { Vec3, World } from '../../../packages/shared/src/world.ts';
import type { PlayerState } from '../../../packages/game-core/src/movement.ts';
import type { DrawBox } from './renderer.ts';

export function worldBoxes(world: World): DrawBox[] {
  const size = world.halfSize * 2;
  const ground: DrawBox = { position: [0, -0.5, 0], size: [size, 0.5, size], color: [0.42, 0.55, 0.3] };
  const markers: DrawBox[] = world.interactables.map((i) => ({
    position: [i.x, 2.4, i.z], size: [0.25, 0.25, 0.25], color: [1, 0.82, 0.1], yaw: Math.PI / 4,
  }));
  return [
    ground,
    ...world.blocks.map((b): DrawBox => ({
      position: [b.x, b.base, b.z], size: [b.width, b.height, b.depth], color: b.color,
    })),
    ...markers,
  ];
}

/** Placeholder avatar made of boxes. Its front is -Z. */
const REMOTE_SHIRTS: Vec3[] = [
  [0.15, 0.45, 0.85], [0.2, 0.65, 0.35], [0.7, 0.2, 0.6], [0.85, 0.75, 0.15], [0.35, 0.8, 0.85], [0.6, 0.6, 0.65],
];
export const remoteShirt = (id: number): Vec3 => REMOTE_SHIRTS[id % REMOTE_SHIRTS.length]!;

export function avatarBoxes(p: PlayerState, stride: number, shirt: Vec3 = [0.9, 0.35, 0.12]): DrawBox[] {
  const sin = Math.sin(p.facing);
  const cos = Math.cos(p.facing);
  const part = (x: number, y: number, z: number, size: Vec3, color: Vec3): DrawBox => ({
    position: [p.x + x * cos + z * sin, p.y + y, p.z - x * sin + z * cos], size, color, yaw: p.facing,
  });
  const swing = Math.sin(stride) * 0.18;
  const skin: Vec3 = [0.42, 0.27, 0.18];
  const trousers: Vec3 = [0.12, 0.16, 0.3];
  return [
    part(-0.16, 0, swing, [0.24, 0.8, 0.26], trousers),
    part(0.16, 0, -swing, [0.24, 0.8, 0.26], trousers),
    part(0, 0.8, 0, [0.62, 0.65, 0.34], shirt),
    part(-0.41, 0.8, -swing * 0.7, [0.18, 0.62, 0.2], skin),
    part(0.41, 0.8, swing * 0.7, [0.18, 0.62, 0.2], skin),
    part(0, 1.47, 0, [0.38, 0.38, 0.38], skin),
    part(0, 1.76, 0.03, [0.42, 0.12, 0.42], [0.05, 0.04, 0.04]),
  ];
}
