import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WebSocket } from 'ws';
import { parseWorld } from '../../../packages/shared/src/world.ts';
import {
  PROTOCOL_VERSION, parseServerMessage, type InputCmd, type ServerMessage, type SnapPlayer, type WelcomeMessage,
} from '../../../packages/shared/src/protocol.ts';
import { TUNING } from '../../../packages/game-core/src/movement.ts';
import { MAX_STRIKES, startGameServer, type GameServer, type ServerOptions } from '../src/server.ts';
import { spawnState } from '../src/room.ts';
import { SESSION_TTL_MS, createSessionCodec, resolveSecret, type SessionCodec } from '../src/session.ts';
import { openSqliteStore } from '../src/sqlite-store.ts';
import type { Store } from '../src/store.ts';
import fixture from '../../web/content/world.dev.json' with { type: 'json' };

const world = parseWorld(fixture);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SECRET = 's'.repeat(40);
const dir = await mkdtemp(join(tmpdir(), 'genz-'));
const htmlPath = join(dir, 'index.html');
await writeFile(htmlPath, '<!doctype html><title>test</title>');
after(() => rm(dir, { recursive: true, force: true }));

interface Ctx {
  server: GameServer;
  store: Store;
  sessions: SessionCodec;
  /** Makes an account directly, bypassing the HTTP endpoint and its rate limit. */
  account(): { id: string; session: string };
}
async function withServer(fn: (c: Ctx) => Promise<void>, over: Partial<ServerOptions> = {}) {
  const store = openSqliteStore(':memory:');
  const sessions = createSessionCodec(SECRET);
  const server = await startGameServer({
    world, worldId: 'test', store, sessions, htmlPath, helloTimeoutMs: 400, graceMs: 400, sweepMs: 50,
    maxPlayersPerRoom: 4, ...over,
  });
  try {
    await fn({
      server, store, sessions,
      account() {
        const { account } = store.createGuest(Date.now());
        return { id: account.id, session: sessions.issue(account.id, Date.now()).token };
      },
    });
  } finally {
    await server.close();
    store.close();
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
  /** Connect and say hello in one go. */
  static async join(port: number, session: string, over: Record<string, unknown> = {}): Promise<{ c: Client; w: WelcomeMessage }> {
    const c = await Client.connect(port);
    c.hello(session, over);
    return { c, w: await c.welcome() };
  }
  send(msg: unknown) {
    this.ws.send(JSON.stringify(msg));
  }
  hello(session: string, over: Record<string, unknown> = {}) {
    this.send({ t: 'hello', v: PROTOCOL_VERSION, room: 'main', session, ...over });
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

function http(port: number, method: string, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let body = '';
      res.on('data', (d: Buffer) => (body += d.toString('utf8')));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('two authenticated clients join, see each other, and one sees the other move', () =>
  withServer(async ({ server, account }) => {
    const { c: a, w: wa } = await Client.join(server.port, account().session, { name: 'Ada' });
    assert.equal(wa.players.length, 1);
    const { c: b, w: wb } = await Client.join(server.port, account().session, { name: 'Bayo' });
    assert.equal(wb.players.length, 2);
    await a.until((m) => m.t === 'snap' && m.players.length === 2);
    const startZ = spawnState(world, 0).z;
    a.send({ t: 'input', inputs: inputs(1, 20) });
    await b.until((m) => m.t === 'snap' && (m.players.find((p) => p.id === wa.id)?.z ?? startZ) < startZ - 1);
    await a.until((m) => m.t === 'snap' && m.ack === 20);
    assert.equal(b.me(wa.id)?.name, 'Ada');
    assert.deepEqual([a.invalid, b.invalid], [[], []]);
  }));

test('joining requires a valid session: forged, expired, unknown, malformed and missing are all refused', () =>
  withServer(async ({ server, store, sessions, account }) => {
    const good = account();
    const stranger = createSessionCodec('x'.repeat(40)).issue(good.id, Date.now()).token; // Signed with another secret.
    const expired = sessions.issue(good.id, Date.now() - SESSION_TTL_MS - 60_000).token;
    const unknown = sessions.issue('123e4567-e89b-42d3-a456-426614174000', Date.now()).token; // No such account.
    const tampered = good.session.replace(good.id, '223e4567-e89b-42d3-a456-426614174000');
    for (const [label, session] of [['forged', stranger], ['expired', expired], ['unknown', unknown], ['tampered', tampered], ['junk', 'v1.junk.1.x']] as const) {
      const c = await Client.connect(server.port);
      c.hello(session);
      await c.errorCode('unauthorized');
      assert.equal(await c.closed(), 1008, label);
      assert.equal(c.msgs.some((m) => m.t === 'welcome'), false, label);
    }
    const none = await Client.connect(server.port);
    none.send({ t: 'hello', v: PROTOCOL_VERSION, room: 'main' }); // No session field at all.
    await none.errorCode('bad_message');
    assert.equal(server.rooms.playerCount, 0);
    assert.equal(store.countAccounts(), 1);
  }));

test('a suspended account cannot join', async () => {
  const path = join(dir, 'suspend.sqlite');
  const store = openSqliteStore(path);
  const sessions = createSessionCodec(SECRET);
  const server = await startGameServer({ world, worldId: 'test', store, sessions, htmlPath, helloTimeoutMs: 400 });
  try {
    const { account } = store.createGuest(Date.now());
    const session = sessions.issue(account.id, Date.now()).token;
    const raw = new DatabaseSync(path); // Stand-in for future moderation tooling.
    raw.prepare("UPDATE accounts SET status = 'suspended' WHERE id = ?").run(account.id);
    raw.close();
    const c = await Client.connect(server.port);
    c.hello(session);
    await c.errorCode('unauthorized');
    assert.equal(server.rooms.playerCount, 0);
  } finally {
    await server.close();
    store.close();
  }
});

test('malformed and out-of-range input is rejected and does not move the player', () =>
  withServer(async ({ server, account }) => {
    const { c, w } = await Client.join(server.port, account().session);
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
  withServer(async ({ server, account }) => {
    const { c } = await Client.join(server.port, account().session);
    c.send({ t: 'input', inputs: inputs(1, 3) });
    c.send({ t: 'input', inputs: inputs(2, 1) });
    assert.match((await c.errorCode('bad_message')).message, /sequence/);
  }));

test('persistent violations get the connection closed', () =>
  withServer(async ({ server, account }) => {
    const { c } = await Client.join(server.port, account().session);
    for (let i = 0; i < MAX_STRIKES + 2; i++) c.ws.send('garbage');
    assert.equal(await c.closed(), 1008);
    await c.errorCode('kicked');
  }));

test('flooding inputs cannot make a player outrun real time', () =>
  withServer(async ({ server, account }) => {
    const { c, w } = await Client.join(server.port, account().session);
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
  withServer(async ({ server, account }) => {
    const { c } = await Client.join(server.port, account().session);
    for (let i = 0; i < 300; i++) c.send({ t: 'input', inputs: inputs(1000 + i, 1) });
    await c.errorCode('rate_limited');
    assert.equal(await c.closed(), 1008);
  }));

test('oversized messages are refused', () =>
  withServer(async ({ server }) => {
    const c = await Client.connect(server.port);
    c.ws.send('x'.repeat(5000));
    assert.equal(await c.closed(), 1009);
  }));

test('input before hello is refused, and silence is timed out', () =>
  withServer(async ({ server }) => {
    const early = await Client.connect(server.port);
    early.send({ t: 'input', inputs: inputs(1, 1) });
    await early.errorCode('not_joined');
    const silent = await Client.connect(server.port);
    await silent.errorCode('timeout');
    assert.equal(await silent.closed(), 1008);
  }));

test('wrong protocol version is refused', () =>
  withServer(async ({ server, account }) => {
    const c = await Client.connect(server.port);
    c.hello(account().session, { v: PROTOCOL_VERSION - 1 });
    await c.errorCode('bad_version');
  }));

test('reconnecting within the grace period resumes the same player; others see them vanish and return', () =>
  withServer(async ({ server, account }) => {
    const acc = account();
    const { c: a, w: wa } = await Client.join(server.port, acc.session, { name: 'Ada' });
    const { c: b } = await Client.join(server.port, account().session);
    a.send({ t: 'input', inputs: inputs(1, 15) });
    await a.until((m) => m.t === 'snap' && m.ack === 15);
    const last = a.me(wa.id)!;
    a.ws.terminate();
    await b.until((m) => m.t === 'snap' && m.players.length === 1);
    const { c: again, w: w2 } = await Client.join(server.port, acc.session);
    assert.deepEqual([w2.resumed, w2.restored, w2.id], [true, false, wa.id]);
    assert.deepEqual([w2.you.x, w2.you.z], [last.x, last.z]);
    await b.until((m) => m.t === 'snap' && m.players.length === 2);
    again.send({ t: 'input', inputs: inputs(1, 1) }); // Numbering restarts at 1.
    await again.until((m) => m.t === 'snap' && m.ack === 1);
  }));

test('after the grace period the position is restored from the saved profile', () =>
  withServer(async ({ server, store, account }) => {
    const acc = account();
    const { c: a, w: wa } = await Client.join(server.port, acc.session);
    a.send({ t: 'input', inputs: inputs(1, 20) });
    await a.until((m) => m.t === 'snap' && m.ack === 20);
    const last = a.me(wa.id)!;
    a.ws.terminate();
    await sleep(700); // Grace is 400 ms and sweeping runs every 50 ms.
    assert.equal(server.rooms.playerCount, 0);
    assert.ok(Math.abs(store.loadState(acc.id, 'test')!.z - last.z) < 0.001);
    const { w } = await Client.join(server.port, acc.session);
    assert.deepEqual([w.resumed, w.restored], [false, true]);
    assert.ok(Math.abs(w.you.z - last.z) < 0.001 && Math.abs(w.you.x - last.x) < 0.001);
  }));

test('a second connection for the same account replaces the first and keeps the player', () =>
  withServer(async ({ server, account }) => {
    const acc = account();
    const { c: first, w } = await Client.join(server.port, acc.session);
    const { w: w2 } = await Client.join(server.port, acc.session);
    assert.deepEqual([w2.resumed, w2.id], [true, w.id]);
    await first.errorCode('replaced');
    await first.closed();
    await sleep(100);
    assert.equal(server.rooms.get('main')?.snapshotPlayers().length, 1);
  }));

test('joining another room with the same account moves the player there, at their saved position', () =>
  withServer(async ({ server, account }) => {
    const acc = account();
    const { c: a, w: wa } = await Client.join(server.port, acc.session, { room: 'alpha' });
    a.send({ t: 'input', inputs: inputs(1, 20) });
    await a.until((m) => m.t === 'snap' && m.ack === 20);
    const last = a.me(wa.id)!;
    const { w: wb } = await Client.join(server.port, acc.session, { room: 'beta' });
    await a.errorCode('replaced');
    assert.equal(server.rooms.get('alpha')?.snapshotPlayers().length ?? 0, 0);
    assert.equal(wb.restored, true);
    assert.ok(Math.abs(wb.you.z - last.z) < 0.001);
    assert.equal(server.rooms.playerCount, 1);
  }));

test('rooms are isolated', () =>
  withServer(async ({ server, account }) => {
    const { c: a, w: wa } = await Client.join(server.port, account().session, { room: 'alpha' });
    const { c: b, w: wb } = await Client.join(server.port, account().session, { room: 'beta' });
    a.send({ t: 'input', inputs: inputs(1, 10) });
    await a.until((m) => m.t === 'snap' && m.ack === 10);
    const lastB = [...b.msgs].reverse().find((m) => m.t === 'snap');
    assert.ok(lastB && lastB.t === 'snap');
    assert.deepEqual(lastB.players.map((p) => p.id), [wb.id]);
    assert.equal(lastB.ack, 0);
    assert.ok(a.me(wa.id)!.z < spawnState(world, 0).z - 0.5);
    assert.equal(b.me(wb.id)!.z, spawnState(world, 0).z);
  }));

test('a full room turns players away', () =>
  withServer(async ({ server, account }) => {
    await Client.join(server.port, account().session);
    await Client.join(server.port, account().session);
    const c = await Client.connect(server.port);
    c.hello(account().session);
    await c.errorCode('room_full');
    assert.equal(await c.closed(), 1008);
  }, { maxPlayersPerRoom: 2 }));

test('display names: a requested name is sanitised and saved; hostile input is neutralised', () =>
  withServer(async ({ server, store, account }) => {
    const acc = account();
    const { w } = await Client.join(server.port, acc.session, { name: '<script>alert(1)</script>Ada' });
    assert.match(w.you.name, /^[A-Za-z0-9 _-]{1,16}$/);
    assert.equal(store.getDisplayName(acc.id), w.you.name);
    const quiet = await Client.join(server.port, acc.session); // No name sent: the saved one stays.
    assert.equal(quiet.w.you.name, w.you.name);
  }));

test('cross-site WebSocket origins are refused; same-site and non-browser clients are allowed', () =>
  withServer(async ({ server, account }) => {
    await assert.rejects(Client.connect(server.port, 'https://evil.example'));
    const same = await Client.connect(server.port, `http://127.0.0.1:${server.port}`);
    same.hello(account().session);
    await same.welcome();
    await assert.rejects(new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/elsewhere`);
      ws.on('open', () => resolve(undefined));
      ws.on('error', reject);
    }));
  }));

test('an explicitly allowed origin is accepted', () =>
  withServer(async ({ server, account }) => {
    const c = await Client.connect(server.port, 'https://play.example');
    c.hello(account().session);
    await c.welcome();
  }, { allowedOrigins: ['https://play.example'] }));

test('http: client page, security headers, health, and refused routes and methods', () =>
  withServer(async ({ server }) => {
    const page = await fetch(`http://127.0.0.1:${server.port}/`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.match(await page.text(), /<title>test<\/title>/);
    assert.equal((await http(server.port, 'GET', '/secret')).status, 404);
    assert.equal((await http(server.port, 'POST', '/')).status, 405);
    assert.deepEqual(JSON.parse((await http(server.port, 'GET', '/healthz')).body), { ok: true, rooms: 0, players: 0 });
  }));

test('http: missing client build gives a clear 503', () =>
  withServer(async ({ server }) => {
    assert.equal((await http(server.port, 'GET', '/')).status, 503);
  }, { htmlPath: join(dir, 'missing.html') }));

test('guest endpoint: issues a working session, refuses wrong methods and foreign origins', () =>
  withServer(async ({ server, store, sessions }) => {
    const res = await http(server.port, 'POST', '/api/guest');
    assert.equal(res.status, 201);
    const body = JSON.parse(res.body) as { session: string; expiresAt: number };
    const id = sessions.verify(body.session, Date.now());
    assert.ok(id && store.getAccount(id));
    assert.ok(body.expiresAt > Date.now());
    const { c, w } = await Client.join(server.port, body.session);
    assert.ok(w.id > 0);
    c.ws.close();
    assert.equal((await http(server.port, 'GET', '/api/guest')).status, 405);
    assert.equal((await http(server.port, 'POST', '/api/guest', { origin: 'https://evil.example' })).status, 403);
    assert.equal(store.countAccounts(), 1);
  }));

test('guest endpoint: per-address rate limit and a hard account cap', async () => {
  await withServer(async ({ server, store }) => {
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await http(server.port, 'POST', '/api/guest')).status);
    assert.deepEqual(statuses, [201, 201, 201, 429, 429]);
    assert.equal(store.countAccounts(), 3);
  }, { guestBurst: 3, guestPerMinute: 1 });
  await withServer(async ({ server }) => {
    assert.equal((await http(server.port, 'POST', '/api/guest')).status, 201);
    assert.equal((await http(server.port, 'POST', '/api/guest')).status, 503);
  }, { maxAccounts: 1 });
});

test('dropConnections simulates a network failure and players can resume', () =>
  withServer(async ({ server, account }) => {
    const acc = account();
    const { c, w } = await Client.join(server.port, acc.session);
    server.dropConnections();
    await c.closed();
    const again = await Client.join(server.port, acc.session);
    assert.equal(again.w.id, w.id);
  }));

test('autosave writes positions to the database while players are still connected', () =>
  withServer(async ({ server, store, account }) => {
    const acc = account();
    const { c, w } = await Client.join(server.port, acc.session);
    c.send({ t: 'input', inputs: inputs(1, 20) });
    await c.until((m) => m.t === 'snap' && m.ack === 20);
    await sleep(300);
    const saved = store.loadState(acc.id, 'test');
    assert.ok(saved && Math.abs(saved.z - c.me(w.id)!.z) < 0.01, JSON.stringify(saved));
  }, { autosaveMs: 100 }));

test('session tokens never appear in logs', () => {
  const lines: string[] = [];
  return withServer(async ({ server, account }) => {
    const acc = account();
    await Client.join(server.port, acc.session, { name: 'Ada' });
    const bad = await Client.connect(server.port);
    bad.hello(`${acc.session}x`);
    await bad.errorCode('unauthorized');
    await http(server.port, 'POST', '/api/guest');
    assert.ok(lines.length > 0);
    assert.equal(lines.join('\n').includes(acc.session.split('.')[3]!), false);
    assert.equal(lines.join('\n').includes(acc.id), false);
  }, { log: (event, data) => lines.push(JSON.stringify({ event, ...data })) });
});

test('restart: profile name, position and session all survive; a different secret invalidates sessions', async () => {
  const path = join(dir, 'restart.sqlite');
  const boot = async () => {
    const store = openSqliteStore(path);
    const { secret } = resolveSecret(undefined, store, false);
    const sessions = createSessionCodec(secret);
    const server = await startGameServer({ world, worldId: 'test', store, sessions, htmlPath, helloTimeoutMs: 400, autosaveMs: 60_000 });
    return { store, sessions, server, secret };
  };

  const first = await boot();
  const guest = JSON.parse((await http(first.server.port, 'POST', '/api/guest')).body) as { session: string };
  const { c, w } = await Client.join(first.server.port, guest.session, { name: 'Ada' });
  c.send({ t: 'input', inputs: inputs(1, 20, { strafe: 1 }) });
  await c.until((m) => m.t === 'snap' && m.ack === 20);
  const last = c.me(w.id)!;
  await first.server.close(); // Flushes every connected player to the database.
  first.store.close();

  const second = await boot();
  assert.equal(second.secret, first.secret, 'development secret is persisted');
  const back = await Client.join(second.server.port, guest.session);
  assert.equal(back.w.you.name, 'Ada');
  assert.equal(back.w.restored, true);
  assert.ok(Math.abs(back.w.you.x - last.x) < 0.001 && Math.abs(back.w.you.z - last.z) < 0.001, `${last.x},${last.z} vs ${back.w.you.x},${back.w.you.z}`);
  assert.notEqual(back.w.you.x, spawnState(world, 0).x);
  await second.server.close();
  second.store.close();

  const third = await boot();
  third.store.setMeta('dev_session_secret', 'y'.repeat(64)); // Simulate losing the secret.
  const sessions = createSessionCodec('y'.repeat(64));
  assert.equal(sessions.verify(guest.session, Date.now()), null);
  await third.server.close();
  third.store.close();
});
