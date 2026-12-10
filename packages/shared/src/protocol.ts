/** Wire protocol between browser and game server. Every received message is untrusted and validated. */
export const PROTOCOL_VERSION = 2;
export const DEFAULT_ROOM = 'main';
export const LIMITS = {
  maxMessageBytes: 4096,
  maxInputsPerMessage: 20,
  maxNameLength: 16,
  maxPlayersInSnapshot: 256,
} as const;
export const ROOM_ID_PATTERN = /^[a-z0-9-]{1,24}$/;
/** Opaque to the client: issued by the server, only checked for shape here. */
export const SESSION_PATTERN = /^[A-Za-z0-9._-]{1,200}$/;

export interface InputCmd {
  /** Starts at 1 for every connection and must strictly increase. */
  seq: number;
  strafe: number;
  forward: number;
  run: boolean;
  jump: boolean;
  yaw: number;
}

export interface SnapPlayer {
  id: number;
  name: string;
  x: number;
  y: number;
  z: number;
  vy: number;
  facing: number;
  grounded: boolean;
}

export type ClientMessage =
  | { t: 'hello'; v: number; room: string; name: string | null; session: string }
  | { t: 'input'; inputs: InputCmd[] };

export const ERROR_CODES = [
  'bad_message', 'bad_version', 'rate_limited', 'room_full', 'too_many_rooms',
  'not_joined', 'kicked', 'replaced', 'timeout', 'unauthorized',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface WelcomeMessage {
  t: 'welcome';
  v: number;
  id: number;
  room: string;
  /** Rejoined a player who was still in the room after a dropped connection. */
  resumed: boolean;
  /** Position was loaded from the saved profile. */
  restored: boolean;
  tickHz: number;
  snapshotHz: number;
  you: SnapPlayer;
  players: SnapPlayer[];
}
export interface SnapMessage {
  t: 'snap';
  tick: number;
  /** Highest input seq the server has applied for the receiving player. */
  ack: number;
  players: SnapPlayer[];
}
export interface ErrorMessage {
  t: 'error';
  code: ErrorCode;
  message: string;
}
export type ServerMessage = WelcomeMessage | SnapMessage | ErrorMessage;

export type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string };

type Obj = Record<string, unknown>;
class Bad extends Error {}
const bad = (reason: string): never => {
  throw new Bad(reason);
};
const obj = (v: unknown, path: string): Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : bad(`${path} must be an object`);
const num = (v: unknown, path: string): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : bad(`${path} must be a finite number`);
const ranged = (v: unknown, path: string, lo: number, hi: number): number => {
  const n = num(v, path);
  return n >= lo && n <= hi ? n : bad(`${path} must be between ${lo} and ${hi}`);
};
const int = (v: unknown, path: string, lo: number, hi: number): number => {
  const n = ranged(v, path, lo, hi);
  return Number.isInteger(n) ? n : bad(`${path} must be an integer`);
};
const bool = (v: unknown, path: string): boolean => (typeof v === 'boolean' ? v : bad(`${path} must be a boolean`));
const text = (v: unknown, path: string, max: number): string =>
  typeof v === 'string' && v.length <= max ? v : bad(`${path} must be text of at most ${max} characters`);
const matching = (v: unknown, path: string, pattern: RegExp): string =>
  typeof v === 'string' && pattern.test(v) ? v : bad(`${path} has an invalid format`);
const array = (v: unknown, path: string, max: number): unknown[] =>
  Array.isArray(v) && v.length <= max ? v : bad(`${path} must be an array of at most ${max} items`);

function run<T>(fn: () => T): Parsed<T> {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    if (error instanceof Bad) return { ok: false, reason: error.message };
    throw error;
  }
}

function json(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return bad('message is not valid JSON');
  }
}

function inputCmd(raw: unknown, path: string): InputCmd {
  const i = obj(raw, path);
  return {
    seq: int(i.seq, `${path}.seq`, 1, 2_147_483_647),
    strafe: ranged(i.strafe, `${path}.strafe`, -1, 1),
    forward: ranged(i.forward, `${path}.forward`, -1, 1),
    run: bool(i.run, `${path}.run`),
    jump: bool(i.jump, `${path}.jump`),
    yaw: ranged(i.yaw, `${path}.yaw`, -1000, 1000),
  };
}

export function parseClientMessage(raw: string): Parsed<ClientMessage> {
  return run((): ClientMessage => {
    const m = obj(json(raw), 'message');
    if (m.t === 'hello') {
      return {
        t: 'hello',
        v: int(m.v, 'v', 0, 1_000_000),
        room: m.room === undefined || m.room === null ? DEFAULT_ROOM : matching(m.room, 'room', ROOM_ID_PATTERN),
        name: m.name === undefined || m.name === null ? null : text(m.name, 'name', 64),
        session: matching(m.session, 'session', SESSION_PATTERN),
      };
    }
    if (m.t === 'input') {
      const inputs = array(m.inputs, 'inputs', LIMITS.maxInputsPerMessage).map((x, i) => inputCmd(x, `inputs[${i}]`));
      return inputs.length > 0 ? { t: 'input', inputs } : bad('inputs must not be empty');
    }
    return bad('unknown message type');
  });
}

function snapPlayer(raw: unknown, path: string): SnapPlayer {
  const p = obj(raw, path);
  return {
    id: int(p.id, `${path}.id`, 1, 2_147_483_647),
    name: text(p.name, `${path}.name`, 32),
    x: num(p.x, `${path}.x`),
    y: num(p.y, `${path}.y`),
    z: num(p.z, `${path}.z`),
    vy: num(p.vy, `${path}.vy`),
    facing: num(p.facing, `${path}.facing`),
    grounded: bool(p.grounded, `${path}.grounded`),
  };
}

const snapPlayers = (raw: unknown, path: string) =>
  array(raw, path, LIMITS.maxPlayersInSnapshot).map((p, i) => snapPlayer(p, `${path}[${i}]`));

/** The client validates the server too, so a broken or hostile server cannot feed it garbage. */
export function parseServerMessage(raw: string): Parsed<ServerMessage> {
  return run((): ServerMessage => {
    const m = obj(json(raw), 'message');
    if (m.t === 'welcome') {
      return {
        t: 'welcome',
        v: int(m.v, 'v', 0, 1_000_000),
        id: int(m.id, 'id', 1, 2_147_483_647),
        room: matching(m.room, 'room', ROOM_ID_PATTERN),
        resumed: bool(m.resumed, 'resumed'),
        restored: bool(m.restored, 'restored'),
        tickHz: ranged(m.tickHz, 'tickHz', 1, 240),
        snapshotHz: ranged(m.snapshotHz, 'snapshotHz', 1, 240),
        you: snapPlayer(m.you, 'you'),
        players: snapPlayers(m.players, 'players'),
      };
    }
    if (m.t === 'snap') {
      return {
        t: 'snap',
        tick: int(m.tick, 'tick', 0, Number.MAX_SAFE_INTEGER),
        ack: int(m.ack, 'ack', 0, 2_147_483_647),
        players: snapPlayers(m.players, 'players'),
      };
    }
    if (m.t === 'error') {
      const code = text(m.code, 'code', 32);
      if (!(ERROR_CODES as readonly string[]).includes(code)) bad('unknown error code');
      return { t: 'error', code: code as ErrorCode, message: text(m.message, 'message', 200) };
    }
    return bad('unknown message type');
  });
}
