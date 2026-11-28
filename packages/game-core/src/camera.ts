import type { Block, Vec3 } from '../../shared/src/world.ts';

const PADDING = 0.25;
// Must stay <= player radius minus PADDING, or the clamp can push the camera through a wall.
const MIN_DISTANCE = 0.15;

/** Distance along a unit ray to a padded block (slab test), or null if missed. */
function rayHit(origin: Vec3, dir: Vec3, b: Block): number | null {
  const min = [b.x - b.width / 2, b.base, b.z - b.depth / 2];
  const max = [b.x + b.width / 2, b.base + b.height, b.z + b.depth / 2];
  let near = 0;
  let far = Infinity;
  for (let i = 0; i < 3; i++) {
    const lo = min[i]! - PADDING;
    const hi = max[i]! + PADDING;
    const o = origin[i]!;
    const d = dir[i]!;
    if (Math.abs(d) < 1e-9) {
      if (o < lo || o > hi) return null;
      continue;
    }
    const a = (lo - o) / d;
    const c = (hi - o) / d;
    near = Math.max(near, Math.min(a, c));
    far = Math.min(far, Math.max(a, c));
    if (near > far) return null;
  }
  return near;
}

/** Orbit camera. Positive pitch looks down. Pulls in when a solid block is in the way. */
export function cameraPosition(
  target: Vec3,
  yaw: number,
  pitch: number,
  distance: number,
  blocks: readonly Block[],
): Vec3 {
  const back: Vec3 = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
  let d = distance;
  for (const b of blocks) {
    if (!b.solid) continue;
    const hit = rayHit(target, back, b);
    if (hit !== null && hit < d) d = hit;
  }
  d = Math.max(MIN_DISTANCE, d);
  return [target[0] + back[0] * d, target[1] + back[1] * d, target[2] + back[2] * d];
}
