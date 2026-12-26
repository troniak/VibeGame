/**
 * HoodZone entry point: builds Kestrel Isle, wires the world view, game session and UI,
 * and routes pointer lock, the Esc menu and the M map between them.
 */
import './ui/styles.css';
import * as THREE from 'three';
import { createIsland, DEFAULT_ISLAND } from '../../shared/src/island';
import { generateLoot } from '../../shared/src/loot';
import { AssetManager } from './assets/AssetManager';
import { createWorldView, installEnvironment } from './world/WorldView';
import { Input } from './game/input';
import { LockFlow, type LockAction, type Screen } from './game/lockflow';
import { canExitToHall, hallExitReason } from './game/hallExit';
import { GameSession } from './game/GameSession';
import { Hud } from './ui/Hud';
import { MapOverlay } from './ui/MapOverlay';
import { SettingsMenu, loadSettings } from './ui/settings';
import { StartScreen } from './ui/StartScreen';
import { LobbyScreen } from './ui/LobbyScreen';
import { playAgainMessage, quickPlayFallback, ResultsScreen, type LastLobby } from './ui/ResultsScreen';
import { NetGameSession } from './game/NetGameSession';
import { NetClient } from './net/NetClient';
import { loadIdentity, saveCallsign } from './net/identity';
import { resolveServerUrl } from './net/serverUrl';
import { hallRoomFromReturn, quickPlayForHall } from './net/hallQueue';
import { GameAudio } from './audio/GameAudio';
import { DEFAULT_LOBBY_CONFIG, type MatchResult, type MatchStart, type Mode } from '../../shared/src/protocol';
import type { GameEvents, GameSessionApi, HitKind, Quality, Settings, SoundCue } from './types';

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
const hallRoom = hallRoomFromReturn(returnUrl);
const islandSize = params.get('size') === '1500' ? 1500 : DEFAULT_ISLAND.size;
const seed = Number.parseInt(params.get('seed') ?? '', 10);
const island = createIsland({ seed: Number.isFinite(seed) ? seed : DEFAULT_ISLAND.seed, size: islandSize });
const loot = generateLoot(island);

const gameRoot = document.getElementById('game')!;
const uiRoot = document.getElementById('ui')!;
let settings: Settings = loadSettings();

const pixelRatioFor = (q: Quality) => Math.min(window.devicePixelRatio, q === 'high' ? 2 : q === 'medium' ? 1.5 : 1);

// MSAA is fixed when the WebGL context is created, so a Quality change only toggles it on the next load
// (the settings menu says so). Pixel ratio and shadows change live.
const bootAntialias = settings.quality !== 'low';
const renderer = new THREE.WebGLRenderer({ antialias: bootAntialias, stencil: true, powerPreference: 'high-performance' });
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

/** How long to wait for pointer lock before giving up and showing the previous screen again. */
const LOCK_TIMEOUT_MS = 1500;

/** Recompile every material, e.g. after renderer.shadowMap.enabled changed (shader defines differ). */
function invalidateMaterials(root: THREE.Object3D): void {
  root.traverse(obj => {
    const mat = (obj as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    if (!mat) return;
    for (const m of Array.isArray(mat) ? mat : [mat]) m.needsUpdate = true;
  });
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
  installEnvironment(renderer, scene);

  const input = new Input(renderer.domElement);
  const hud = new Hud(uiRoot, island);
  const audio = new GameAudio();
  audio.setVolume(settings.volume);
  const events: GameEvents = {
    onHit: (kind: HitKind) => { hud.hit(kind); audio.hit(kind); },
    onToast: (text: string) => hud.toast(text),
    onSound: (cue: SoundCue) => audio.play(cue),
  };

  // Practice (Phase 1, offline) is created on demand; online matches use NetGameSession.
  // An online session is disposed (scene objects, GPU resources, net listeners) as soon as the match
  // ends or is left, so the next match starts clean without a page reload. Practice is not disposable,
  // so leaving practice still reloads the page (pause menu → Restart).
  let session: GameSessionApi | null = null;
  let netSession: NetGameSession | null = null;
  let currentStart: MatchStart | null = null;
  /** True while the provisional "eliminated" results are up (opened with R while spectating). */
  let eliminatedShown = false;
  /** The whole squad is out and the player has been told. */
  let outAnnounced = false;
  /** The lobby we were in when the last match launched (Play Again re-queues the same way). */
  let lastLobby: LastLobby | null = null;
  /** Play Again tried to rejoin a custom lobby: if that fails, fall back to Quick Play. */
  let pendingRejoin = false;

  const flow = new LockFlow();
  const teardown: (() => void)[] = [];
  const listen = <T extends Event>(target: EventTarget, type: string, fn: (e: T) => void) => {
    target.addEventListener(type, fn as EventListener);
    teardown.push(() => target.removeEventListener(type, fn as EventListener));
  };
  // Browsers start audio suspended until a user gesture.
  for (const ev of ['pointerdown', 'keydown']) listen(window, ev, () => audio.unlock());

  const map = new MapOverlay(uiRoot, island, (x, z) => session?.togglePing(x, z));
  const menu = new SettingsMenu(uiRoot, settings, {
    onChange(s) {
      const qualityChanged = s.quality !== settings.quality;
      settings = s;
      session?.applySettings(s);
      camera.fov = s.fov;
      camera.updateProjectionMatrix();
      audio.setVolume(s.volume);
      if (qualityChanged) {
        world.setQuality(s.quality);
        renderer.setPixelRatio(pixelRatioFor(s.quality));
        const shadows = s.quality !== 'low';
        if (renderer.shadowMap.enabled !== shadows) {
          renderer.shadowMap.enabled = shadows;
          invalidateMaterials(scene);
        }
      }
      if (!s.showFps) hud.setFps(null);
    },
    onResume: () => resume(),
    onRestart: () => location.reload(),
    returnUrl,
    onReturn: returnToGameHall,
    canReturn: () => canExitToHall(exitState()),
    returnBlockedReason: () => hallExitReason(exitState()),
    antialiasAtBoot: bootAntialias,
  });
  const start = new StartScreen(uiRoot, { onPlay: () => resume(), returnUrl, onReturn: returnToGameHall, canReturn: () => canExitToHall(exitState()) });
  start.hide();
  const results = new ResultsScreen(uiRoot);

  // ---------- Online: guest identity, server connection, lobbies ----------
  let identity = loadIdentity();
  const serverUrl = resolveServerUrl(location);
  let net: NetClient | null = null;
  let pendingHallJoin = hallRoom !== null;

  function queueQuickPlay(mode: Mode, connection = net): void {
    connection?.send(quickPlayForHall(mode, hallRoom));
  }

  const lobby = new LobbyScreen(uiRoot, {
    practice: startPractice,
    settings: () => { start.hide(); lobby.hide(); menu.open(false); },
    quickPlay: mode => queueQuickPlay(mode),
    createLobby: config => net?.send({ t: 'createLobby', config }),
    joinLobby: code => net?.send({ t: 'joinLobby', code }),
    listLobbies: () => net?.send({ t: 'listLobbies' }),
    updateLobby: config => net?.send({ t: 'updateLobby', config }),
    startLobby: () => net?.send({ t: 'startLobby' }),
    leaveLobby: () => net?.send({ t: 'leaveLobby' }),
    setCallsign(name) {
      if(window.VibeProfile?.token){void window.VibeProfile.rename(name).catch(error=>lobby.showError(String(error.message)));return null;}
      const err = saveCallsign(name);
      if (err) return err;
      const changed = name.trim() !== identity.callsign;
      identity = loadIdentity();
      if (changed && net) {
        net.identity.callsign = identity.callsign;
        // Renaming an online guest keeps their socket, queue seat and countdown.
        if (net.status === 'online') net.send({ t: 'setCallsign', name: identity.callsign });
        else if (!session) connectNet();
      }
      return null;
    },
  }, { returnUrl });
  lobby.setIdentity(identity.callsign);
  let inLobby = false;
  /** The final-kill replay and victory dance, while they play. */
  let ceremony: { skip(): void; finish(): void } | null = null;
  let eliminatedAt = 0;

  function connectNet(): void {
    net?.close();
    if (typeof WebSocket === 'undefined') { lobby.setStatus('offline', 'This browser has no WebSocket support'); return; }
    const n = new NetClient(serverUrl, identity);
    net = n;
    n.onStatus(st => {
      lobby.setStatus(st, st === 'offline' ? 'Game server unreachable. Practice still works.' : undefined);
      // The server drops a player from the match when the socket closes, so a reconnect can't resume it.
      if (st !== 'online' && netSession) abortOnline('Lost connection to the game server.');
      else if (st !== 'online' && inLobby && lastLobby?.kind === 'quickplay' && hallRoom !== null) pendingHallJoin = true;
    });
    n.on('welcome', m => {
      void window.VibeProfile?.ready.then(()=>{if(window.VibeProfile?.token)n.send({t:'setProfile',token:window.VibeProfile.token});});
      lobby.setIdentity(identity.callsign);
      if (pendingHallJoin) {
        pendingHallJoin = false;
        queueQuickPlay(lastLobby?.mode ?? DEFAULT_LOBBY_CONFIG.mode, n);
      }
    });
    n.on('callsign', m => {
      saveCallsign(m.name);identity=loadIdentity();n.identity.callsign=identity.callsign;
      if (n.welcome) n.welcome.name = m.name;
      lobby.setIdentity(identity.callsign);
    });
    n.on('lobby', m => {
      inLobby = true;
      pendingRejoin = false;
      lastLobby = { kind: m.lobby.kind, code: m.lobby.code, mode: m.lobby.config.mode };
      lobby.setLobby(m.lobby, n.welcome?.id ?? identity.id);
    });
    n.on('lobbyLeft', () => { inLobby = false; lobby.setLobby(null, n.welcome?.id ?? identity.id); });
    n.on('lobbyList', m => lobby.setLobbyList(m.lobbies));
    n.on('error', m => {
      if (pendingRejoin && (m.code === 'not-found' || m.code === 'full')) {
        // The custom lobby is gone (or full): queue Quick Play in the same mode instead.
        pendingRejoin = false;
        queueQuickPlay(quickPlayFallback(lastLobby).mode, n);
        return;
      }
      pendingRejoin = false;
      if (netSession) hud.toast(m.message);
      else lobby.showError(m.message);
    });
    n.on('matchStart', m => startOnline(m.start));
    n.on('matchEnd', m => endOnline(m.result));
    n.on('profileReceipts',m=>{for(const r of m.receipts)window.VibeProfile?.claim(r);});
    n.on('profileStatus',m=>{if(!m.linked)lobby.showError('Your profile could not link. Open Profile to try again.');});
    lobby.setStatus('connecting');
    n.connect().catch(err => lobby.setStatus('offline', err instanceof Error ? err.message : 'Could not connect'));
  }

  function exitState() {
    const hudState = session?.hudState();
    return { online: netSession !== null, mode: currentStart?.config.mode ?? null, eliminated: eliminatedShown || !!netSession?.eliminatedResult(), inGulag: !!hudState?.gulag || hudState?.zone === 'gulag' };
  }

  /** Notify the authoritative server before disposing and navigating away. */
  function returnToGameHall(): void {
    if (!returnUrl) return;
    const state = exitState();
    if (!canExitToHall(state)) { hud.toast(hallExitReason(state)); return; }
    if (netSession) { net?.send({ t: 'leaveMatch' }); teardownOnline(); }
    else { releaseToMenus(); input.clear(); input.exitLock(); audio.silence(); }
    net?.close();
    location.assign(returnUrl);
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
    menu.close();
    map.close();
    currentStart = m;
    inLobby = false;
    pendingRejoin = false;
    netSession = new NetGameSession({ scene, camera, island, loot, assets, input, settings, events, net, start: m, world });
    session = netSession;
    // Build the plane, operator and effect shaders while the Play prompt is up, not on the first frame of play.
    renderer.compileAsync(scene, camera).catch(() => { /* they compile on first use instead */ });
    lobby.hide();
    results.hide();
    hud.setVisible(true);
    // Pointer lock needs a click, so ask for one.
    start.show();
  }

  /** Dispose the online session (Three.js objects, snapshot listener) and release the pointer. */
  function teardownOnline(): void {
    releaseToMenus();
    input.clear();
    input.exitLock();
    menu.close();
    map.close();
    start.hide();
    netSession?.dispose();
    if (session === netSession) session = null;
    netSession = null;
    eliminatedShown = false;
    outAnnounced = false;
    audio.silence();
  }

  function showLobby(): void {
    results.hide();
    hud.setVisible(false);
    inLobby = false;
    lobby.setLobby(null, net?.welcome?.id ?? identity.id);
    lobby.show();
    if (!net) connectNet();
  }

  function showResults(result: MatchResult, provisional: boolean): void {
    const m = currentStart;
    const teams = m ? new Set(m.players.map(p => p.team)).size : undefined;
    const selfName = m?.players.find(p => p.id === m.selfId)?.name;
    // Provisional (eliminated, match still running): either button leaves the match first.
    const leave = () => { if (provisional && netSession) { net?.send({ t: 'leaveMatch' }); teardownOnline(); } };
    results.show(result, {
      onPlayAgain: () => { leave(); playAgain(m?.config.mode ?? 'solo'); },
      onSpectate: provisional ? () => { eliminatedShown = false; hud.setVisible(true); resume(); } : undefined,
      onLobby: () => { leave(); if (returnUrl) returnToGameHall(); else showLobby(); },
      lobbyLabel: returnUrl ? 'Return to game hall' : undefined,
      teams, mode: m?.config.mode, selfName, selfId: m?.selfId, provisional,
    });
  }

  /** Queue again the way the last match was joined: same Quick Play mode, or rejoin the custom lobby. */
  function playAgain(mode: Mode): void {
    showLobby();
    if (!net) return; // showLobby reconnected; the player picks again once online
    const msg = playAgainMessage(lastLobby, mode);
    pendingRejoin = msg.t === 'joinLobby';
    if (msg.t === 'quickPlay') queueQuickPlay(msg.mode);
    else net.send(msg);
  }

  function endOnline(result: MatchResult): void {
    if (!netSession || ceremony) return;
    const won = !result.aborted && result.placement <= 1;
    const finish = (sound: boolean) => {
      ceremony = null;
      caption.hidden = true;
      teardownOnline();
      if (sound) audio.play({ kind: 'ui', ui: won ? 'victory' : 'defeat' });
      showResults(result, false);
    };
    // Eliminated a while ago and reading the results: just update them. Otherwise play the ending first.
    if (eliminatedShown && performance.now() - eliminatedAt > 1500) { finish(true); return; }
    const mine = !!currentStart && result.winners.includes(currentStart.selfId);
    const shown = netSession.beginVictory(result, phase => {
      caption.classList.toggle('is-dance', phase === 'dance');
      captionTitle.textContent = phase === 'replay' ? 'Final kill' : mine ? 'Victory' : 'Winner';
      captionName.textContent = phase === 'replay' ? '' : result.winnerNames.join(' & ');
      if (phase === 'dance') audio.play({ kind: 'ui', ui: won ? 'victory' : 'defeat' });
    });
    if (!shown) { finish(true); return; }
    const skipAfter = performance.now() + 700;
    ceremony = { skip: () => { if (performance.now() > skipAfter) finish(false); }, finish: () => finish(false) };
    results.hide();
    releaseToMenus();
    input.clear();
    input.exitLock();
    hideScreens();
    audio.silence();
    hud.setVisible(false);
    caption.hidden = false;
  }

  /** The squad is out: the match goes on in spectator view, with the results a key away. */
  function announceOut(result: MatchResult): void {
    outAnnounced = true;
    audio.play({ kind: 'ui', ui: 'defeat' });
    hud.toast(`You placed #${result.placement}. Now spectating`);
  }

  /** Results so far, opened by a spectator: play again, leave, or keep watching. */
  function showEliminated(result: MatchResult): void {
    eliminatedShown = true;
    eliminatedAt = performance.now();
    audio.silence();
    releaseToMenus();
    input.clear();
    input.exitLock();
    menu.close();
    map.close();
    showResults(result, true);
  }

  function abortOnline(message: string): void {
    if (ceremony) return; // the match is already decided: the results follow the ending
    teardownOnline();
    showLobby();
    lobby.showError(message);
  }

  // Lower-third over the final-kill replay and the victory dance.
  const caption = document.createElement('div');
  caption.className = 'hz-ceremony';
  caption.hidden = true;
  const captionTitle = document.createElement('b'), captionName = document.createElement('span'), captionSkip = document.createElement('small');
  captionSkip.textContent = 'Click or press Space to skip';
  caption.append(captionTitle, captionName, captionSkip);
  uiRoot.append(caption);
  listen(window, 'pointerdown', () => ceremony?.skip());
  listen<KeyboardEvent>(window, 'keydown', e => { if (ceremony && (e.code === 'Space' || e.code === 'Enter' || e.code === 'Escape')) { e.preventDefault(); ceremony.skip(); } });

  // Shown over the restored screen when the browser refused pointer lock.
  const lockHint = document.createElement('div');
  lockHint.className = 'hz-lock-hint';
  lockHint.hidden = true;
  uiRoot.append(lockHint);
  const LOCK_HINTS: Record<Screen, string> = {
    start: 'The browser blocked mouse capture. Click Play again.',
    paused: 'The browser blocked mouse capture. Click Resume again.',
    map: 'The browser blocked mouse capture. Press M again to close the map.',
  };

  let lockTimer: ReturnType<typeof setTimeout> | undefined;
  const clearLockTimer = () => { if (lockTimer !== undefined) { clearTimeout(lockTimer); lockTimer = undefined; } };
  teardown.push(clearLockTimer);

  /** Leave play for the lobby/results screens: back to 'start', dropping any pending lock request. */
  function releaseToMenus(): void {
    flow.reset();
    clearLockTimer();
    lockHint.hidden = true;
  }

  function hideScreens() {
    start.hide();
    menu.close();
    map.close();
  }

  function apply(action: LockAction) {
    switch (action.kind) {
      case 'none':
        return;
      case 'request': {
        hideScreens();
        lockHint.hidden = true;
        input.clear();
        const id = flow.currentRequest;
        clearLockTimer();
        lockTimer = setTimeout(() => apply(flow.lockFailed(id)), LOCK_TIMEOUT_MS);
        input.requestLock(() => apply(flow.lockFailed(id)));
        return;
      }
      case 'play':
        clearLockTimer();
        lockHint.hidden = true;
        if (!session) {
          // A lock that arrives after the match ended (results or lobby showing): give it back.
          releaseToMenus();
          input.exitLock();
          return;
        }
        hideScreens();
        hud.setVisible(true);
        return;
      case 'pause':
        clearLockTimer();
        lockHint.hidden = true;
        input.clear();
        map.close();
        menu.open();
        return;
      case 'restore':
        clearLockTimer();
        input.clear();
        if (action.screen === 'start') start.show();
        else if (action.screen === 'paused') menu.open();
        else if (session) map.open(session.hudState());
        lockHint.textContent = LOCK_HINTS[action.screen];
        lockHint.hidden = false;
        return;
    }
  }

  // The state flips to 'playing' only when the pointer actually locks.
  const resume = () => {
    if (!session) { menu.close(); lobby.show(); return; }
    apply(flow.resume());
  };

  listen(document, 'pointerlockchange', () => {
    if (document.pointerLockElement === renderer.domElement) apply(flow.locked());
    // The browser released the pointer while playing (usually Esc): show the pause menu.
    else apply(flow.unlocked());
  });
  listen(document, 'pointerlockerror', () => apply(flow.lockFailed()));
  // Fallback: a click on the bare canvas while a lock request is pending is a fresh user gesture.
  listen(renderer.domElement, 'click', () => apply(flow.canvasClick()));

  listen<KeyboardEvent>(window, 'keydown', e => {
    if (flow.pending !== null) {
      if (e.code === 'Escape') { e.preventDefault(); apply(flow.cancelPending()); }
      else if (e.code === 'KeyM' && !e.repeat && flow.pending === 'map') { e.preventDefault(); resume(); }
      return;
    }
    const state = flow.state;
    if (e.code === 'KeyM' && !e.repeat) {
      // The island map means nothing inside the Gulag arena.
      if (state === 'playing' && session && session.hudState().zone !== 'gulag') {
        e.preventDefault();
        flow.openMap();
        lockHint.hidden = true;
        input.clear();
        map.open(session.hudState());
        input.exitLock();
      } else if (state === 'map') { e.preventDefault(); resume(); }
    } else if (e.code === 'Escape' && state === 'playing') {
      // Browsers normally release pointer lock on Esc themselves; this covers ones that don't.
      input.exitLock();
    } else if (e.code === 'Escape' && state === 'map') {
      e.preventDefault();
      lockHint.hidden = true;
      apply(flow.pause());
    }
  });

  listen(window, 'resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  loading.remove();
  hud.setVisible(false);
  lobby.show();
  connectNet();
  window.addEventListener('vibegame-profile',()=>{if(net?.status==='online'&&window.VibeProfile?.token)net.send({t:'setProfile',token:window.VibeProfile.token});});

  const timer = new THREE.Timer();
  timer.connect(document);
  let fpsTime = 0, fpsFrames = 0;
  renderer.setAnimationLoop(time => {
    timer.update(time);
    // GameSession sub-steps large frames itself (NetGameSession clamps its own step); this only
    // guards against tab-switch spikes.
    const dt = Math.min(timer.getDelta(), 0.25);
    if (flow.state === 'playing' && session) {
      session.update(dt);
      if (input.pressed('Mouse1')) {
        const hit = terrainHitFromCamera();
        if (hit) session.togglePing(hit.x, hit.z);
      }
    }
    const wantsResults = flow.state === 'playing' && input.pressed('KeyR');
    input.endFrame();
    if (netSession && !eliminatedShown && !ceremony && (wantsResults || !outAnnounced)) {
      const out = netSession.eliminatedResult();
      if (out && !outAnnounced) announceOut(out);
      else if (out && wantsResults) showEliminated(out);
    }
    if (menu.isOpen) menu.refreshReturnAvailability();
    start.refreshReturnAvailability();
    session?.render(dt);
    if (ceremony && netSession?.victoryDone) ceremony.finish();
    world.update(dt, camera.position);
    if (session && !ceremony) {
      const hudState = session.hudState();
      hud.setFov(camera.fov);
      hud.update(hudState, dt);
      if (flow.state === 'map' && flow.pending === null) map.update(hudState);
      audio.update(hudState, dt, { x: camera.position.x, y: camera.position.y, z: camera.position.z, yaw: -camera.rotation.y });
    } else {
      audio.update(null, dt, { x: camera.position.x, y: camera.position.y, z: camera.position.z, yaw: -camera.rotation.y });
    }
    renderer.render(scene, camera);

    fpsTime += dt; fpsFrames++;
    if (fpsTime >= 0.5) {
      if (settings.showFps) hud.setFps(Math.round(fpsFrames / fpsTime));
      fpsTime = 0; fpsFrames = 0;
    }
  });

  // Dev only: if Vite ever disposes this module instead of reloading the page, release
  // listeners, the render loop and the GL context. (Without an accept() handler Vite does a
  // full reload, which frees all of this anyway.)
  import.meta.hot?.dispose(() => {
    for (const t of teardown) t();
    input.exitLock();
    input.dispose();
    map.dispose();
    timer.disconnect();
    renderer.setAnimationLoop(null);
    renderer.dispose();
    renderer.domElement.remove();
    uiRoot.innerHTML = '';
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
