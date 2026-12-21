import { afterEach, expect, it } from 'vitest';
import http from 'node:http';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { staticGame, verifyGameBuild } from '../server/src/web';
import { GameServer } from '../server/src/net/GameServer';
import { DEFAULT_LOBBY_CONFIG, PROTOCOL_VERSION, type ServerMessage } from '../shared/src/protocol';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

it('accepts complete builds and rejects missing, empty or external game entry assets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hoodzone-build-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const dist = join(root, 'dist');
  await mkdir(join(dist, 'assets'), { recursive: true });
  await expect(verifyGameBuild(dist)).rejects.toThrow();
  await writeFile(join(dist, 'index.html'), '<script type="module" src="./assets/game.js"></script><link rel="stylesheet" href="./assets/game.css">');
  await expect(verifyGameBuild(dist)).rejects.toThrow();
  await writeFile(join(dist, 'assets/game.js'), 'export const ready = true;');
  await expect(verifyGameBuild(dist)).rejects.toThrow();
  await writeFile(join(dist, 'assets/game.css'), 'body { margin: 0 }');
  await expect(verifyGameBuild(dist)).resolves.toBeUndefined();
  await writeFile(join(dist, 'assets/game.js'), '');
  await expect(verifyGameBuild(dist)).rejects.toThrow('empty');
  await writeFile(join(root, 'outside.js'), 'export const ready = true;');
  await symlink(join(root, 'outside.js'), join(dist, 'escape.js'));
  await writeFile(join(dist, 'index.html'), '<script src="./escape.js"></script>');
  await expect(verifyGameBuild(dist)).rejects.toThrow('outside');
  await writeFile(join(dist, 'index.html'), '<title>No entry script</title>');
  await expect(verifyGameBuild(dist)).rejects.toThrow('no local entry');
});

class Player {
  ws: WebSocket;
  messages: ServerMessage[] = [];
  constructor(port: number) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    this.ws.on('message', raw => this.messages.push(JSON.parse(String(raw)) as ServerMessage));
    cleanups.push(async () => this.ws.terminate());
  }
  async hello(id: string, name: string) {
    await new Promise<void>((resolve, reject) => { this.ws.once('open', resolve); this.ws.once('error', reject); });
    this.send({ t: 'hello', id, name, v: PROTOCOL_VERSION });
    await this.next('welcome');
  }
  send(message: unknown) { this.ws.send(JSON.stringify(message)); }
  async next<T extends ServerMessage['t']>(type: T): Promise<Extract<ServerMessage, { t: T }>> {
    const until = Date.now() + 6000;
    while (Date.now() < until) {
      const i = this.messages.findIndex(m => m.t === type);
      if (i >= 0) return this.messages.splice(i, 1)[0] as Extract<ServerMessage, { t: T }>;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw Error(`No ${type}: ${JSON.stringify(this.messages)}`);
  }
}

it('serves the game, health and a real two-player match from the same public port', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hoodzone-host-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const dist = join(root, 'dist');
  await mkdir(join(dist, 'assets'), { recursive: true });
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>HoodZone</title>');
  await writeFile(join(dist, 'assets/game-12345678.js'), 'export const ready = true;');
  await writeFile(join(root, 'private.txt'), 'not public');
  await symlink(join(root, 'private.txt'), join(dist, 'escape.txt'));
  const web = http.createServer(staticGame(dist));
  const revision = 'a'.repeat(40);
  const game = new GameServer({ server: web, port: 0, revision });
  cleanups.push(async () => { await game.stop(); web.closeAllConnections(); await new Promise<void>(resolve => web.close(() => resolve())); });
  const port = await game.start();
  const url = `http://127.0.0.1:${port}`;
  const page = await fetch(url + '/?return=https%3A%2F%2Fhall.test');
  expect(await page.text()).toContain('<title>HoodZone</title>');
  expect(page.headers.get('cache-control')).toBe('no-cache');
  const script = await fetch(url + '/assets/game-12345678.js');
  expect(script.headers.get('content-type')).toContain('javascript');
  expect(script.headers.get('cache-control')).toContain('immutable');
  expect((await fetch(url, { method: 'HEAD' })).headers.get('content-length')).toBe(page.headers.get('content-length'));
  expect((await fetch(url, { method: 'POST' })).status).toBe(405);
  for (const path of ['/missing.js', '/%2eenv', '/escape.txt', '/%2e%2e%2fprivate.txt', '/%zz']) {
    expect((await fetch(url + path)).status).toBeGreaterThanOrEqual(400);
  }
  expect((await fetch(url + '/ws')).status).toBe(426);
  const a = new Player(port), b = new Player(port);
  await Promise.all([a.hello('guest_hosting_aaaaaaaa', 'Maggie'), b.hello('guest_hosting_bbbbbbbb', 'Friend')]);
  a.send({ t: 'createLobby', config: { ...DEFAULT_LOBBY_CONFIG, maxPlayers: 10, bots: false, visibility: 'private' } });
  const { lobby } = await a.next('lobby');
  b.send({ t: 'joinLobby', code: lobby.code });
  expect((await b.next('lobby')).lobby.members).toHaveLength(2);
  a.send({ t: 'startLobby' });
  const [as, bs] = await Promise.all([a.next('matchStart'), b.next('matchStart')]);
  expect(as.start.matchId).toBe(bs.start.matchId);
  expect(as.start.selfId).not.toBe(bs.start.selfId);
  expect(as.start.players.filter(p => !p.bot)).toHaveLength(2);
  const [sa, sb] = await Promise.all([a.next('snapshot'), b.next('snapshot')]);
  expect(sa.snap.tick).toBeGreaterThan(0);
  expect(sb.snap.tick).toBeGreaterThan(0);
  expect(await (await fetch(url + '/health')).json()).toMatchObject({ ok: true, players: 2, matches: 1, revision });
}, 20000);
