/** Inventory: item id -> quantity. Capacity is a number of slots; one slot holds up to `stackMax` of one item. */
import type { ItemDef } from '../../shared/src/life-config.ts';

export type Inventory = Readonly<Record<string, number>>;

export const emptyInventory = (): Inventory => ({});

export const countOf = (inv: Inventory, itemId: string): number => (Object.hasOwn(inv, itemId) ? inv[itemId]! : 0);

export function slotsUsed(inv: Inventory, items: readonly ItemDef[]): number {
  let used = 0;
  for (const item of items) used += Math.ceil(countOf(inv, item.id) / item.stackMax);
  return used;
}

/** New inventory with `qty` added, or null when the item is unknown, qty is not a positive whole number, or there is no room. */
export function addItem(inv: Inventory, items: readonly ItemDef[], slots: number, itemId: string, qty: number): Inventory | null {
  if (!Number.isInteger(qty) || qty < 1 || qty > 99) return null;
  if (!items.some((i) => i.id === itemId)) return null;
  const next = { ...inv, [itemId]: countOf(inv, itemId) + qty };
  return slotsUsed(next, items) <= slots ? next : null;
}

/** New inventory with `qty` removed, or null when there are not enough. Empty stacks disappear. */
export function removeItem(inv: Inventory, itemId: string, qty: number): Inventory | null {
  if (!Number.isInteger(qty) || qty < 1) return null;
  const have = countOf(inv, itemId);
  if (have < qty) return null;
  const next = { ...inv };
  if (have === qty) delete next[itemId];
  else next[itemId] = have - qty;
  return next;
}
