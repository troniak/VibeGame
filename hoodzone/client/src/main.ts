/**
 * HoodZone entry point: builds Kestrel Isle, wires the world view, game session and UI,
 * and routes pointer lock, the Esc menu and the M map between them.
 */
import './ui/styles.css';
import * as THREE from 'three';
import { createIsland, DEFAULT_ISLAND } from '../../shared/src/island';
import { generateLoot } from '../../shared/src/loot';
import { AssetManager } from './assets/AssetManager';
import { createWorldView } from './world/WorldView';
import { Input } from './game/input';
import { GameSession } from './game/GameSession';
import { Hud } from './ui/Hud';
import { MapOverlay } from './ui/MapOverlay';
import { SettingsMenu, loadSettings } from './ui/settings';
import { StartScreen } from './ui/StartScreen';
import { LobbyScreen } from './ui/LobbyScreen';
import { ResultsScreen } from './ui/ResultsScreen';
import { NetGameSession } from './game/NetGameSession';
import { NetClient } from './net/NetClient';
import { loadIdentity, saveCallsign } from './net/identity';
import { resolveServerUrl } from './net/serverUrl';
import { GameAudio } from './audio/GameAudio';
import type { MatchResult, MatchStart } from '../../shared/src/protocol';
import type { GameEvents, GameSessionApi, HitKind, Quality, Settings, SoundCue } from './types';

type State = 'start' | 'playing' | 'paused' | 'map';

const params = new URLSearchParams(location.search);

/** The game hall passes ?return=<url>; only accept https (or localhost while developing). */
function readReturnUrl(): string | null {
  const raw = params.get('return');
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) return url.href;
  } catch { /* ignore malformed return links */ }
  return null;
}

const returnUrl = readReturnUrl();
const islandSize = params.get('size') === '1500' ? 1500 : DEFAULT_ISLAND.size;
const seed = Number.parseInt(params.get('seed') ?? '', 10);
const island = createIsland({ seed: Number.isFinite(seed) ? seed : DEFAULT_ISLAND.seed, size: islandSize });
const loot = generateLoot(island);

const gameRoot = document.getElementById('game')!;
const uiRoot = document.getElementById('ui')!;
let settings: Settings = loadSettings();

const pixelRatioFor = (q: Quality) => Math.min(window.devicePixelRatio, q === 'high' ? 2 : q === 'medium' ? 1.5 : 1);

const renderer = new THREE.WebGLRenderer({ antialias: settings.quality !== 'low', powerPreference: 'high-performance' });
renderer.setPixelRatio(pixelRatioFor(settings.quality));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = settings.quality !== 'low';
renderer.shadowMap.type = THREE.PCFShadowMap;
gameRoot.append(renderer.domElement);

const scene = new THREE.Scene();
const skyColor = 0xbcd6e8;
scene.background = new THREE.Color(skyColor);
scene.fog = new THREE.Fog(skyColor, 180, 950);

const camera = new THREE.PerspectiveCamera(settings.fov, window.innerWidth / window.innerHeight, 0.05, 1800);
scene.add(camera);

function pickSpawn(): { x: number; z: number } {
  const poi = island.pois[Math.floor(Math.random() * island.pois.length)];
  const angle = Math.random() * Math.PI * 2;
  for (let i = 0; i < 12; i++) {
    const r = poi.radius * (0.5 + Math.random() * 0.4);
    const x = poi.x + Math.cos(angle + i) * r, z = poi.z + Math.sin(angle + i) * r;
    const inside = island.buildings.some(b => Math.abs(x - b.x) < b.w / 2 + 1.5 && Math.abs(z - b.z) < b.d / 2 + 1.5);
    if (!inside && island.isLand(x, z)) return { x, z };
  }
  return { x: poi.x, z: poi.z };
}

/** March a ray from the camera to the terrain, for middle-click pings. */
function terrainHitFromCamera(maxRange = 900): { x: number; z: number } | null {
  const dir = new THREE.Vector3();
  camera.getWorldDirection(dir);
  const p = camera.getWorldPosition(new THREE.Vector3());
  for (let d = 1; d < maxRange; d += 1.5) {
    const x = p.x + dir.x * d, y = p.y + dir.y * d, z = p.z + dir.z * d;
    if (Math.abs(x) > island.half || Math.abs(z) > island.half) return null;
    if (y <= island.surfaceAt(x, z, y)) return { x, z };
  }
  return null;
}

async function boot() {
  const loading = document.createElement('div');
  loading.className = 'boot-loading';
  loading.textContent = 'Loading Kestrel Isle…';
  uiRoot.append(loading);

  const assets = new AssetManager();
  await assets.load();
  const world = createWorldView(island, assets, settings.quality);
  scene.add(world.root);

  const input = new Input(renderer.domElement);
  const hud = new Hud(uiRoot, island);
  const audio = new GameAudio();
  audio.setVolume(settings.volume);
  const events: GameEvents = {
    onHit: (kind: HitKind) => { hud.hit(kind); audio.hit(kind); },
    onToast: (text: string) => hud.toast(text),
    onSound: (cue: SoundCue) => audio.play(cue),
  };
  // Browsers start audio suspended until a user gesture.
  for (const ev of ['pointerdown', 'keydown'] as const) window.addEventListener(ev, () => audio.unlock(), { capture: true });

  // Practice (Phase 1, offline) is created on demand; online matches use NetGameSession.
  // Neither cleans its loot out of the scene, so after a match "back to lobby" reloads the page.
  let session: GameSessionApi | null = null;
  let netSession: NetGameSession | null = null;
  let currentStart: MatchStart | null = null;

  let state: State = 'start';
  const map = new MapOverlay(uiRoot, island, (x, z) => session?.togglePing(x, z));
  const menu = new SettingsMenu(uiRoot, settings, {
    onChange(s) {
      const qualityChanged = s.quality !== settings.quality;
      settings = s;
      session?.applySettings(s);
      audio.setVolume(s.volume);
      if (qualityChanged) {
        world.setQuality(s.quality);
        renderer.setPixelRatio(pixelRatioFor(s.quality));
        renderer.shadowMap.enabled = s.quality !== 'low';
      }
      if (!s.showFps) hud.setFps(null);
    },
    onResume: () => resume(),
    onRestart: () => location.reload(),
    returnUrl,
  });
  const start = new StartScreen(uiRoot, { onPlay: () => resume(), returnUrl });
  const results = new ResultsScreen(uiRoot);

  // ---------- Online: guest identity, server connection, lobbies ----------
  let identity = loadIdentity();
  const serverUrl = resolveServerUrl(location);
  let net: NetClient | null = null;

  const lobby = new LobbyScreen(uiRoot, {
    practice: startPractice,
    quickPlay: mode => net?.send({ t: 'quickPlay', mode }),
    createLobby: config => net?.send({ t: 'createLobby', config }),
    joinLobby: code => net?.send({ t: 'joinLobby', code }),
    listLobbies: () => net?.send({ t: 'listLobbies' }),
    updateLobby: config => net?.send({ t: 'updateLobby', config }),
    startLobby: () => net?.send({ t: 'startLobby' }),
    leaveLobby: () => net?.send({ t: 'leaveLobby' }),
    setCallsign(name) {
      const err = saveCallsign(name);
      if (err) return err;
      const changed = name.trim() !== identity.callsign;
      identity = loadIdentity();
      // The server learns the callsign in hello, so reconnect (outside a lobby) to use the new one.
      if (changed && !inLobby) connectNet();
      return null;
    },
  }, { returnUrl });
  lobby.setIdentity(identity.callsign);
  let inLobby = false;

  function connectNet(): void {
    net?.close();
    if (typeof WebSocket === 'undefined') { lobby.setStatus('offline', 'This browser has no WebSocket support'); return; }
    const n = new NetClient(serverUrl, identity);
    net = n;
    n.onStatus(st => lobby.setStatus(st, st === 'offline' ? 'Game server unreachable. Practice still works.' : undefined));
    n.on('welcome', m => lobby.setIdentity(m.name));
    n.on('lobby', m => { inLobby = true; lobby.setLobby(m.lobby, identity.id); });
    n.on('lobbyLeft', () => { inLobby = false; lobby.setLobby(null, identity.id); });
    n.on('lobbyList', m => lobby.setLobbyList(m.lobbies));
    n.on('error', m => (netSession ? hud.toast(m.message) : lobby.showError(m.message)));
    n.on('matchStart', m => startOnline(m.start));
    n.on('matchEnd', m => endOnline(m.result));
    lobby.setStatus('connecting');
    n.connect().catch(err => lobby.setStatus('offline', err instanceof Error ? err.message : 'Could not connect'));
  }

  function startPractice(): void {
    if (netSession) return;
    if (!session) {
      session = new GameSession({ scene, camera, island, loot, assets, input, settings, events, spawn: pickSpawn() });
    }
    net?.close();
    net = null;
    lobby.hide();
    resume();
  }

  function startOnline(m: MatchStart): void {
    if (!net || session) return;
    const sameIsland = m.island.seed === island.config.seed && m.island.size === island.config.size;
    if (!sameIsland) console.warn('Server island differs from the local one', m.island, island.config);
    currentStart = m;
    inLobby = false;
    netSession = new NetGameSession({ scene, camera, island, loot, assets, input, settings, events, net, start: m });
    session = netSession;
    lobby.hide();
    results.hide();
    hud.setVisible(true);
    // Pointer lock needs a click, so ask for one.
    start.show();
  }

  function endOnline(result: MatchResult): void {
    const m = currentStart;
    state = 'start';
    input.clear();
    input.exitLock();
    menu.close();
    map.close();
    const teams = m ? new Set(m.players.map(p => p.team)).size : undefined;
    const selfName = m?.players.find(p => p.id === m.selfId)?.name;
    results.show(result, { onLobby: () => location.reload(), onPractice: () => location.reload(), teams, mode: m?.config.mode, selfName });
  }

  function resume() {
    start.hide();
    menu.close();
    map.close();
    input.clear();
    input.requestLock();
    // The state flips to 'playing' when the pointer actually locks.
  }

  function pause() {
    if (state === 'start' || !session) return;
    state = 'paused';
    input.clear();
    map.close();
    menu.open();
  }

  function openMap() {
    state = 'map';
    input.clear();
    if (!session) return;
    map.open(session.hudState());
    input.exitLock();
  }

  document.addEventListener('pointerlockchange', () => {
    if (document.pointerLockElement === renderer.domElement) {
      state = 'playing';
      hud.setVisible(true);
      menu.close();
      map.close();
    } else if (state === 'playing') {
      // The browser released the pointer (usually Esc): show the pause menu.
      pause();
    }
  });
  document.addEventListener('pointerlockerror', () => {
    if (state === 'playing') pause();
  });

  window.addEventListener('keydown', e => {
    if (e.code === 'KeyM' && !e.repeat) {
      if (state === 'playing') { e.preventDefault(); openMap(); }
      else if (state === 'map') { e.preventDefault(); resume(); }
    } else if (e.code === 'Escape' && state === 'playing') {
      // Browsers normally release pointer lock on Esc themselves; this covers ones that don't.
      input.exitLock();
    } else if (e.code === 'Escape' && state === 'map') {
      e.preventDefault();
      pause();
    }
  });

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  loading.remove();
  hud.setVisible(false);
  lobby.show();
  connectNet();

  const timer = new THREE.Timer();
  timer.connect(document);
  let fpsTime = 0, fpsFrames = 0;
  renderer.setAnimationLoop(time => {
    timer.update(time);
    const dt = Math.min(timer.getDelta(), 0.05);
    if (state === 'playing' && session) {
      session.update(dt);
      if (input.pressed('Mouse1')) {
        const hit = terrainHitFromCamera();
        if (hit) session.togglePing(hit.x, hit.z);
      }
    }
    input.endFrame();
    session?.render(dt);
    world.update(dt, camera.position);
    if (session) {
      const hudState = session.hudState();
      hud.setFov(camera.fov);
      hud.update(hudState, dt);
      if (state === 'map') map.update(hudState);
      audio.update(hudState, dt, { x: camera.position.x, y: camera.position.y, z: camera.position.z, yaw: -camera.rotation.y });
    }
    renderer.render(scene, camera);

    fpsTime += dt; fpsFrames++;
    if (fpsTime >= 0.5) {
      if (settings.showFps) hud.setFps(Math.round(fpsFrames / fpsTime));
      fpsTime = 0; fpsFrames = 0;
    }
  });
}

boot().catch(err => {
  console.error(err);
  uiRoot.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'boot-error';
  box.textContent = `HoodZone could not start: ${err instanceof Error ? err.message : String(err)}. WebGL 2 is required.`;
  uiRoot.append(box);
});
