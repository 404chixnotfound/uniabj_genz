import type { Interactable } from '../../shared/src/world.ts';

/** Nearest interactable whose radius contains the point, or null. */
export function findInteractable(x: number, z: number, items: readonly Interactable[]): Interactable | null {
  let best: Interactable | null = null;
  let bestDistance = Infinity;
  for (const item of items) {
    const d = Math.hypot(item.x - x, item.z - z);
    if (d <= item.radius && d < bestDistance) {
      best = item;
      bestDistance = d;
    }
  }
  return best;
}
