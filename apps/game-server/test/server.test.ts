import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { parseWorld } from '../../../packages/shared/src/world.ts';
import {
  PROTOCOL_VERSION, parseServerMessage, type InputCmd, type ServerMessage, type SnapPlayer, type WelcomeMessage,
} from '../../../packages/shared/src/protocol.ts';
import { TUNING } from '../../../packages/game-core/src/movement.ts';
import { MAX_STRIKES, startGameServer, type GameServer, type ServerOptions } from '../src/server.ts';
import { spawnState } from '../src/room.ts';
import fixture from '../../web/content/world.dev.json' with { type: 'json' };

const world = parseWorld(fixture);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dir = await mkdtemp(join(tmpdir(), 'genz-'));
const htmlPath = join(dir, 'index.html');
await writeFile(htmlPath, '<!doctype html><title>test</title>');
after(() => rm(dir, { recursive: true, force: true }));

async function withServer(fn: (s: GameServer) => Promise<void>, over: Partial<ServerOptions> = {}) {
  const server = await startGameServer({
    world, htmlPath, helloTimeoutMs: 400, graceMs: 400, sweepMs: 50, maxPlayersPerRoom: 4, ...over,
  });
  try {
    await fn(server);
  } finally {
    await server.close();
  }
}

class Client {
  msgs: ServerMessage[] = [];
  closeCode: number | null = null;
  invalid: string[] = [];
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => {
      const parsed = parseServerMessage(data.toString('utf8'));
      if (parsed.ok) this.msgs.push(parsed.value);
      else this.invalid.push(parsed.reason); // The server must only send valid messages.
    });
    ws.on('close', (code) => (this.closeCode = code));
  }
  static connect(port: number, origin?: string): Promise<Client> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, origin ? { origin } : undefined);
      const client = new Client(ws);
      ws.on('open', () => resolve(client));
      ws.on('error', reject);
    });
  }
  send(msg: unknown) {
    this.ws.send(JSON.stringify(msg));
  }
  hello(over: Record<string, unknown> = {}) {
    this.send({ t: 'hello', v: PROTOCOL_VERSION, room: 'main', ...over });
  }
  async until<T>(pick: (m: ServerMessage) => T | false | undefined, ms = 3000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      for (const m of this.msgs) {
        const hit = pick(m);
        if (hit) return hit;
      }
      if (Date.now() > end) throw new Error(`timed out; got ${JSON.stringify(this.msgs.slice(-3))}`);
      await sleep(10);
    }
  }
  welcome(): Promise<WelcomeMessage> {
    return this.until((m) => m.t === 'welcome' && m);
  }
  errorCode(code: string) {
    return this.until((m) => m.t === 'error' && m.code === code && m);
  }
  async closed(ms = 3000) {
    const end = Date.now() + ms;
    while (this.closeCode === null) {
      if (Date.now() > end) throw new Error('socket did not close');
      await sleep(10);
    }
    return this.closeCode;
  }
  me(id: number): SnapPlayer | undefined {
    for (let i = this.msgs.length - 1; i >= 0; i--) {
      const m = this.msgs[i]!;
      if (m.t === 'snap') return m.players.find((p) => p.id === id);
    }
    return undefined;
  }
}
const inputs = (from: number, count: number, over: Partial<InputCmd> = {}): InputCmd[] =>
  Array.from({ length: count }, (_, i) => ({ seq: from + i, strafe: 0, forward: 1, run: false, jump: false, yaw: 0, ...over }));

test('two clients join, see each other, and one sees the other move', () =>
  withServer(async (s) => {
    const a = await Client.connect(s.port);
    a.hello({ name: 'Ada' });
    const wa = await a.welcome();
    assert.equal(wa.players.length, 1);
    const b = await Client.connect(s.port);
    b.hello({ name: 'Bayo' });
    const wb = await b.welcome();
    assert.equal(wb.players.length, 2);
    await a.until((m) => m.t === 'snap' && m.players.length === 2);

    const startZ = spawnState(world, 0).z;
    a.send({ t: 'input', inputs: inputs(1, 20) });
    await b.until((m) => m.t === 'snap' && (m.players.find((p) => p.id === wa.id)?.z ?? startZ) < startZ - 1);
    await a.until((m) => m.t === 'snap' && m.ack === 20);
    assert.equal(b.me(wa.id)?.name, 'Ada');
    assert.deepEqual([a.invalid, b.invalid], [[], []]);
  }));

test('malformed and out-of-range input is rejected and does not move the player', () =>
  withServer(async (s) => {
    const c = await Client.connect(s.port);
    c.hello();
    const w = await c.welcome();
    const before = { ...(await c.until((m) => m.t === 'snap' && m.players[0])) };
    c.ws.send('not json');
    await c.errorCode('bad_message');
    c.send({ t: 'input', inputs: inputs(1, 1, { forward: 50 }) });
    c.send({ t: 'input', inputs: inputs(1, 1, { yaw: Number.NaN }) });
    c.send({ t: 'teleport', x: 9999 });
    await sleep(200);
    const now = c.me(w.id)!;
    assert.deepEqual([now.x, now.z], [before.x, before.z]);
    assert.ok(c.msgs.filter((m) => m.t === 'error').length >= 3);
  }));

test('repeated sequence numbers are rejected', () =>
  withServer(async (s) => {
    const c = await Client.connect(s.port);
    c.hello();
    await c.welcome();
    c.send({ t: 'input', inputs: inputs(1, 3) });
    c.send({ t: 'input', inputs: inputs(2, 1) });
    const err = await c.errorCode('bad_message');
    assert.match(err.message, /sequence/);
  }));

test('persistent violations get the connection closed', () =>
  withServer(async (s) => {
    const c = await Client.connect(s.port);
    c.hello();
    await c.welcome();
    for (let i = 0; i < MAX_STRIKES + 2; i++) c.ws.send('garbage');
    assert.equal(await c.closed(), 1008);
    await c.errorCode('kicked');
  }));

test('flooding inputs cannot make a player outrun real time', () =>
  withServer(async (s) => {
    const c = await Client.connect(s.port);
    c.hello();
    const w = await c.welcome();
    const startZ = spawnState(world, 0).z;
    const t0 = Date.now();
    let seq = 1;
    for (let i = 0; i < 50; i++) {
      c.send({ t: 'input', inputs: inputs(seq, 20, { run: true }) });
      seq += 20;
    }
    await sleep(600);
    const elapsed = (Date.now() - t0) / 1000;
    const moved = startZ - c.me(w.id)!.z;
    assert.ok(moved <= TUNING.runSpeed * (elapsed + 0.15), `moved ${moved} in ${elapsed}s`);
    assert.ok(moved > 0);
  }));

test('message flood is rate limited', () =>
  withServer(async (s) => {
    const c = await Client.connect(s.port);
    c.hello();
    await c.welcome();
    for (let i = 0; i < 300; i++) c.send({ t: 'input', inputs: inputs(1000 + i, 1) });
    await c.errorCode('rate_limited');
    assert.equal(await c.closed(), 1008);
  }));

test('oversized messages are refused', () =>
  withServer(async (s) => {
    const c = await Client.connect(s.port);
    c.ws.send('x'.repeat(5000));
    assert.equal(await c.closed(), 1009);
  }));

test('input before hello is refused, and silence is timed out', () =>
  withServer(async (s) => {
    const early = await Client.connect(s.port);
    early.send({ t: 'input', inputs: inputs(1, 1) });
    await early.errorCode('not_joined');
    const silent = await Client.connect(s.port);
    await silent.errorCode('timeout');
    assert.equal(await silent.closed(), 1008);
  }));

test('wrong protocol version is refused', () =>
  withServer(async (s) => {
    const c = await Client.connect(s.port);
    c.hello({ v: PROTOCOL_VERSION + 1 });
    await c.errorCode('bad_version');
  }));

test('reconnecting with the token restores identity and position; others see them vanish and return', () =>
  withServer(async (s) => {
    const a = await Client.connect(s.port);
    a.hello({ name: 'Ada' });
    const wa = await a.welcome();
    const b = await Client.connect(s.port);
    b.hello();
    await b.welcome();
    a.send({ t: 'input', inputs: inputs(1, 15) });
    await a.until((m) => m.t === 'snap' && m.ack === 15);
    const last = a.me(wa.id)!;
    a.ws.terminate();
    await b.until((m) => m.t === 'snap' && m.players.length === 1);

    const again = await Client.connect(s.port);
    again.hello({ token: wa.token });
    const w2 = await again.welcome();
    assert.equal(w2.resumed, true);
    assert.equal(w2.id, wa.id);
    assert.deepEqual([w2.you.x, w2.you.z], [last.x, last.z]);
    await b.until((m) => m.t === 'snap' && m.players.length === 2);
    again.send({ t: 'input', inputs: inputs(1, 1) }); // numbering restarts at 1
    await again.until((m) => m.t === 'snap' && m.ack === 1);
  }));

test('after the grace period the token no longer resumes anything', () =>
  withServer(async (s) => {
    const a = await Client.connect(s.port);
    a.hello();
    const wa = await a.welcome();
    a.ws.terminate();
    await sleep(700);
    const again = await Client.connect(s.port);
    again.hello({ token: wa.token });
    assert.equal((await again.welcome()).resumed, false);
  }));

test('a second connection with the same token replaces the first', () =>
  withServer(async (s) => {
    const first = await Client.connect(s.port);
    first.hello();
    const w = await first.welcome();
    const second = await Client.connect(s.port);
    second.hello({ token: w.token });
    assert.equal((await second.welcome()).resumed, true);
    await first.errorCode('replaced');
    await first.closed();
    await sleep(100);
    assert.equal(s.rooms.get('main')?.snapshotPlayers().length, 1); // still present: not detached by the old socket
  }));

test('rooms are isolated and tokens do not cross rooms', () =>
  withServer(async (s) => {
    const a = await Client.connect(s.port);
    a.hello({ room: 'alpha' });
    const wa = await a.welcome();
    const b = await Client.connect(s.port);
    b.hello({ room: 'beta', token: wa.token });
    const wb = await b.welcome();
    assert.equal(wb.resumed, false);
    a.send({ t: 'input', inputs: inputs(1, 10) });
    await a.until((m) => m.t === 'snap' && m.ack === 10);
    const lastB = [...b.msgs].reverse().find((m) => m.t === 'snap');
    assert.ok(lastB && lastB.t === 'snap');
    assert.deepEqual(lastB.players.map((p) => p.id), [wb.id]);
    assert.equal(lastB.ack, 0);
    // Same id and spawn slot in both rooms: only A's player may have moved.
    assert.ok(a.me(wa.id)!.z < spawnState(world, 0).z - 0.5);
    assert.equal(b.me(wb.id)!.z, spawnState(world, 0).z);
  }));

test('a full room turns players away', () =>
  withServer(async (s) => {
    const a = await Client.connect(s.port);
    a.hello();
    await a.welcome();
    const b = await Client.connect(s.port);
    b.hello();
    await b.welcome();
    const c = await Client.connect(s.port);
    c.hello();
    await c.errorCode('room_full');
    assert.equal(await c.closed(), 1008);
  }, { maxPlayersPerRoom: 2 }));

test('cross-site WebSocket origins are refused; same-site and non-browser clients are allowed', () =>
  withServer(async (s) => {
    await assert.rejects(Client.connect(s.port, 'https://evil.example'));
    const same = await Client.connect(s.port, `http://127.0.0.1:${s.port}`);
    same.hello();
    await same.welcome();
    const bare = await Client.connect(s.port);
    bare.hello();
    await bare.welcome();
    await assert.rejects(new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${s.port}/elsewhere`);
      ws.on('open', () => resolve(undefined));
      ws.on('error', reject);
    }));
  }));

test('an explicitly allowed origin is accepted', () =>
  withServer(async (s) => {
    const c = await Client.connect(s.port, 'https://play.example');
    c.hello();
    await c.welcome();
  }, { allowedOrigins: ['https://play.example'] }));

test('http: serves the client with security headers; other routes and methods are refused', () =>
  withServer(async (s) => {
    const base = `http://127.0.0.1:${s.port}`;
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.match(await page.text(), /<title>test<\/title>/);
    assert.equal((await fetch(`${base}/secret`)).status, 404);
    assert.equal((await fetch(`${base}/`, { method: 'POST' })).status, 405);
    const health = (await (await fetch(`${base}/healthz`)).json()) as { ok: boolean; players: number };
    assert.deepEqual([health.ok, health.players], [true, 0]);
  }));

test('http: missing client build gives a clear 503', () =>
  withServer(async (s) => {
    assert.equal((await fetch(`http://127.0.0.1:${s.port}/`)).status, 503);
  }, { htmlPath: join(dir, 'missing.html') }));

test('dropConnections simulates a network failure and players can resume', () =>
  withServer(async (s) => {
    const a = await Client.connect(s.port);
    a.hello();
    const w = await a.welcome();
    s.dropConnections();
    await a.closed();
    const again = await Client.connect(s.port);
    again.hello({ token: w.token });
    assert.equal((await again.welcome()).id, w.id);
  }));
