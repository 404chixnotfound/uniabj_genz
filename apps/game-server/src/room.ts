/** Authoritative room logic. No sockets or timers in here: time is passed in, so it is fully testable. */
import { randomBytes } from 'node:crypto';
import type { World } from '../../../packages/shared/src/world.ts';
import { LIMITS, type InputCmd, type SnapPlayer } from '../../../packages/shared/src/protocol.ts';
import { FIXED_DT, spawnPlayer, stepPlayer, type PlayerState } from '../../../packages/game-core/src/movement.ts';

/** Inputs waiting to be simulated per player. Extra inputs are dropped. */
export const MAX_QUEUE = 30;
/**
 * Simulation time a player may bank. Players are simulated at real time: a client that sends inputs
 * faster than 60 per second cannot move faster, and cannot save up more than this to burst later.
 */
export const BUDGET_CAP = 0.1;
const MAX_ADVANCE = 0.1;
export const SPAWN_SPACING = 1.2;

export function sanitizeName(raw: string | null): string | null {
  if (raw === null) return null;
  const cleaned = raw
    .replace(/[^A-Za-z0-9 _-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, LIMITS.maxNameLength)
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

export function spawnState(world: World, slot: number): PlayerState {
  const base = spawnPlayer(world);
  return {
    ...base,
    x: base.x + ((slot % 5) - 2) * SPAWN_SPACING,
    z: base.z + Math.floor(slot / 5) * SPAWN_SPACING,
  };
}

const round = (v: number) => Math.round(v * 1000) / 1000;

interface PlayerRecord {
  id: number;
  token: string;
  name: string;
  slot: number;
  state: PlayerState;
  queue: InputCmd[];
  budget: number;
  lastSeq: number;
  ackSeq: number;
  connected: boolean;
  detachedAt: number | null;
}

export type JoinOutcome =
  | { ok: true; id: number; token: string; resumed: boolean }
  | { ok: false; code: 'room_full' };

export type InputOutcome = { ok: true; dropped: number } | { ok: false; reason: string };

export class Room {
  tick = 0;
  private nextId = 1;
  private readonly players = new Map<number, PlayerRecord>();
  private readonly byToken = new Map<string, PlayerRecord>();

  constructor(
    readonly id: string,
    private readonly world: World,
    private readonly maxPlayers: number,
    private readonly graceMs: number,
  ) {}

  get size(): number {
    return this.players.size;
  }

  join(rawName: string | null, token: string | null): JoinOutcome {
    const existing = token === null ? undefined : this.byToken.get(token);
    if (existing) {
      // Resume: keep position and identity, restart input numbering.
      existing.connected = true;
      existing.detachedAt = null;
      existing.queue = [];
      existing.budget = 0;
      existing.lastSeq = 0;
      existing.ackSeq = 0;
      const name = sanitizeName(rawName);
      if (name) existing.name = name;
      return { ok: true, id: existing.id, token: existing.token, resumed: true };
    }
    if (this.players.size >= this.maxPlayers) return { ok: false, code: 'room_full' };
    const used = new Set([...this.players.values()].map((p) => p.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    const id = this.nextId++;
    const record: PlayerRecord = {
      id,
      token: randomBytes(16).toString('hex'),
      name: sanitizeName(rawName) ?? `Guest-${id}`,
      slot,
      state: spawnState(this.world, slot),
      queue: [],
      budget: 0,
      lastSeq: 0,
      ackSeq: 0,
      connected: true,
      detachedAt: null,
    };
    this.players.set(id, record);
    this.byToken.set(record.token, record);
    return { ok: true, id, token: record.token, resumed: false };
  }

  /** The connection dropped. The player stays in place, invisible and idle, until the grace period ends. */
  detach(id: number, nowMs: number): void {
    const p = this.players.get(id);
    if (!p) return;
    p.connected = false;
    p.detachedAt = nowMs;
    p.queue = [];
  }

  /** Remove players whose grace period has ended. */
  sweep(nowMs: number): number[] {
    const removed: number[] = [];
    for (const p of this.players.values()) {
      if (!p.connected && p.detachedAt !== null && nowMs - p.detachedAt >= this.graceMs) {
        this.players.delete(p.id);
        this.byToken.delete(p.token);
        removed.push(p.id);
      }
    }
    return removed;
  }

  /** Validates a whole batch before queueing any of it. */
  handleInputs(id: number, inputs: readonly InputCmd[]): InputOutcome {
    const p = this.players.get(id);
    if (!p || !p.connected) return { ok: false, reason: 'not connected' };
    let previous = p.lastSeq;
    for (const cmd of inputs) {
      if (cmd.seq <= previous) return { ok: false, reason: 'input sequence must increase' };
      previous = cmd.seq;
    }
    let dropped = 0;
    for (const cmd of inputs) {
      if (p.queue.length < MAX_QUEUE) p.queue.push(cmd);
      else dropped++;
    }
    p.lastSeq = previous;
    return { ok: true, dropped };
  }

  /** Advance by real elapsed seconds. */
  advance(dt: number): void {
    const step = Math.min(Math.max(dt, 0), MAX_ADVANCE);
    for (const p of this.players.values()) {
      if (!p.connected) continue;
      p.budget = Math.min(p.budget + step, BUDGET_CAP);
      while (p.budget + 1e-9 >= FIXED_DT && p.queue.length > 0) {
        const cmd = p.queue.shift()!;
        p.state = stepPlayer(
          p.state,
          { strafe: cmd.strafe, forward: cmd.forward, run: cmd.run, jump: cmd.jump, cameraYaw: cmd.yaw },
          this.world,
        );
        p.ackSeq = cmd.seq;
        p.budget -= FIXED_DT;
      }
    }
    this.tick++;
  }

  ack(id: number): number {
    return this.players.get(id)?.ackSeq ?? 0;
  }

  snapshotPlayer(id: number): SnapPlayer | null {
    const p = this.players.get(id);
    if (!p) return null;
    const s = p.state;
    return { id: p.id, name: p.name, x: round(s.x), y: round(s.y), z: round(s.z), vy: round(s.vy), facing: round(s.facing), grounded: s.grounded };
  }

  /** Everyone currently connected. Interest management (nearby only) comes later. */
  snapshotPlayers(): SnapPlayer[] {
    const out: SnapPlayer[] = [];
    for (const p of this.players.values()) {
      if (!p.connected) continue;
      const snap = this.snapshotPlayer(p.id);
      if (snap) out.push(snap);
    }
    return out;
  }
}

export interface ManagerOptions {
  maxRooms: number;
  maxPlayersPerRoom: number;
  graceMs: number;
}

export type ManagerJoin =
  | { ok: true; room: Room; id: number; token: string; resumed: boolean }
  | { ok: false; code: 'room_full' | 'too_many_rooms' };

export class RoomManager {
  private readonly rooms = new Map<string, Room>();

  constructor(
    private readonly world: World,
    private readonly options: ManagerOptions,
  ) {}

  get roomCount(): number {
    return this.rooms.size;
  }

  get playerCount(): number {
    let n = 0;
    for (const room of this.rooms.values()) n += room.size;
    return n;
  }

  get(roomId: string): Room | undefined {
    return this.rooms.get(roomId);
  }

  join(roomId: string, name: string | null, token: string | null): ManagerJoin {
    let room = this.rooms.get(roomId);
    if (!room) {
      if (this.rooms.size >= this.options.maxRooms) return { ok: false, code: 'too_many_rooms' };
      room = new Room(roomId, this.world, this.options.maxPlayersPerRoom, this.options.graceMs);
      this.rooms.set(roomId, room);
    }
    const result = room.join(name, token);
    if (!result.ok) {
      if (room.size === 0) this.rooms.delete(roomId);
      return result;
    }
    return { ...result, room };
  }

  advance(dt: number): void {
    for (const room of this.rooms.values()) room.advance(dt);
  }

  sweep(nowMs: number): void {
    for (const [id, room] of this.rooms) {
      room.sweep(nowMs);
      if (room.size === 0) this.rooms.delete(id);
    }
  }
}
