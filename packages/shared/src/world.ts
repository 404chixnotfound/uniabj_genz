/** World content schema. Content lives in data files and is validated at load. */
export type Vec3 = [number, number, number];
export type Provenance = 'fictional' | 'provisional' | 'verified';

/** Axis-aligned block resting on `base` (metres). */
export interface Block {
  id: string;
  x: number;
  z: number;
  width: number;
  depth: number;
  height: number;
  base: number;
  color: Vec3;
  solid: boolean;
}

/** What using an interactable does. Without one it just shows `message`. Ids refer to life config (life-config.ts). */
export interface InteractAction {
  type: 'activity' | 'shop';
  id: string;
}

export interface Interactable {
  id: string;
  x: number;
  z: number;
  radius: number;
  prompt: string;
  message: string;
  action?: InteractAction;
}

export interface World {
  version: 1;
  name: string;
  provenance: Provenance;
  /** Playable area is [-halfSize, halfSize] on X and Z. */
  halfSize: number;
  spawn: { x: number; z: number; yaw: number };
  blocks: Block[];
  interactables: Interactable[];
}

type Obj = Record<string, unknown>;

function fail(path: string, expected: string): never {
  throw new Error(`Invalid world: ${path} must be ${expected}`);
}
function obj(v: unknown, path: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) fail(path, 'an object');
  return v as Obj;
}
function num(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(path, 'a finite number');
  return v;
}
function positive(v: unknown, path: string): number {
  const n = num(v, path);
  if (n <= 0) fail(path, 'greater than 0');
  return n;
}
function str(v: unknown, path: string): string {
  if (typeof v !== 'string' || v.length === 0) fail(path, 'a non-empty string');
  return v;
}
function list(v: unknown, path: string): unknown[] {
  if (!Array.isArray(v)) fail(path, 'an array');
  return v;
}
function color(v: unknown, path: string): Vec3 {
  const a = list(v, path);
  if (a.length !== 3) fail(path, 'three numbers');
  const [r, g, b] = a.map((c, i) => num(c, `${path}[${i}]`));
  return [r!, g!, b!];
}
function uniqueIds(items: { id: string }[], path: string): void {
  if (new Set(items.map((i) => i.id)).size !== items.length) fail(path, 'free of duplicate ids');
}

export function parseWorld(input: unknown): World {
  const w = obj(input, 'root');
  if (w.version !== 1) fail('version', '1');
  const provenance = w.provenance;
  if (provenance !== 'fictional' && provenance !== 'provisional' && provenance !== 'verified') {
    fail('provenance', 'fictional, provisional or verified');
  }
  const spawn = obj(w.spawn, 'spawn');
  const blocks = list(w.blocks, 'blocks').map((raw, i): Block => {
    const p = `blocks[${i}]`;
    const b = obj(raw, p);
    if (typeof b.solid !== 'boolean') fail(`${p}.solid`, 'a boolean');
    return {
      id: str(b.id, `${p}.id`),
      x: num(b.x, `${p}.x`),
      z: num(b.z, `${p}.z`),
      width: positive(b.width, `${p}.width`),
      depth: positive(b.depth, `${p}.depth`),
      height: positive(b.height, `${p}.height`),
      base: b.base === undefined ? 0 : num(b.base, `${p}.base`),
      color: color(b.color, `${p}.color`),
      solid: b.solid,
    };
  });
  const interactables = list(w.interactables, 'interactables').map((raw, i): Interactable => {
    const p = `interactables[${i}]`;
    const t = obj(raw, p);
    const item: Interactable = {
      id: str(t.id, `${p}.id`),
      x: num(t.x, `${p}.x`),
      z: num(t.z, `${p}.z`),
      radius: positive(t.radius, `${p}.radius`),
      prompt: str(t.prompt, `${p}.prompt`),
      message: str(t.message, `${p}.message`),
    };
    if (t.action !== undefined) {
      const a = obj(t.action, `${p}.action`);
      if (a.type !== 'activity' && a.type !== 'shop') fail(`${p}.action.type`, 'activity or shop');
      item.action = { type: a.type, id: str(a.id, `${p}.action.id`) };
    }
    return item;
  });
  uniqueIds(blocks, 'blocks');
  uniqueIds(interactables, 'interactables');
  return {
    version: 1,
    name: str(w.name, 'name'),
    provenance,
    halfSize: positive(w.halfSize, 'halfSize'),
    spawn: { x: num(spawn.x, 'spawn.x'), z: num(spawn.z, 'spawn.z'), yaw: num(spawn.yaw, 'spawn.yaw') },
    blocks,
    interactables,
  };
}
