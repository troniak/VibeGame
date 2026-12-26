/**
 * Contracts between HoodZone client modules. Each module is built separately, so keep these stable:
 *   assets/  (AssetManager, procedural models)   world/  (WorldView: renders Kestrel Isle)
 *   game/    (input, player, weapons, loot, targets → GameSession)
 *   ui/      (Hud, MapOverlay, SettingsMenu, StartScreen, styles)
 *   main.ts  wires them together (renderer, loop, pointer lock, Esc/M routing).
 */
import type { Surface } from './game/surface';
import type * as THREE from 'three';
import type { AmmoType, RarityId, WeaponId } from '../../shared/src/weapons';
import type { Island } from '../../shared/src/island';
import type { LootLayout } from '../../shared/src/loot';
import type { AirPhase, GulagSelf, Zone } from '../../shared/src/protocol';

// ---------- Settings (persisted by ui/settings.ts in localStorage 'hoodzone.settings') ----------
export type Quality = 'low' | 'medium' | 'high';
export interface Settings {
  /** Mouse sensitivity multiplier, 0.1–3. */
  sensitivity: number;
  /** Extra multiplier while aiming down sights, 0.2–1.5. */
  adsSensitivity: number;
  /** Hip-fire vertical field of view in degrees, 60–100. */
  fov: number;
  invertY: boolean;
  showFps: boolean;
  /** Master volume 0–1 (client/src/audio). */
  volume: number;
  quality: Quality;
}

// ---------- Assets ----------
export type AssetKey =
  | `weapon:${WeaponId}`
  | `ammo:${AmmoType}`
  | 'crate' | 'crate-open' | 'cache' | 'cache-open' | 'plate' | 'medkit'
  | 'target' | 'tree' | 'rock'
  /** First-person gloved arms: nodes `arm_right` / `arm_left`, each with its hand at the origin. */
  | 'arms'
  /** Rigged, animated operator (Mixamo bone names, clips listed in assets/keys.ts). */
  | 'character:operator'
  | 'plane' | 'parachute';

/**
 * Named attachment points (an Object3D named `socket:<name>` inside a model). Weapons have
 * muzzle, grip (right hand), support (left hand), optic and ads; characters have weapon (on the
 * right hand bone).
 */
export type SocketName = 'muzzle' | 'grip' | 'support' | 'optic' | 'ads' | 'weapon';

export interface AssetManagerApi {
  /** Reads /assets/manifest.json and loads any .glb/.gltf listed; missing or failed entries use procedural fallbacks. */
  load(): Promise<void>;
  /**
   * A fresh instance ready to add to a scene. Always succeeds (falls back to procedural). Skinned
   * models are cloned with their own skeleton; their clips are on `instance.animations`.
   */
  create(key: AssetKey): THREE.Object3D;
  /** True if a manifest model (not the procedural fallback) is used for this key. */
  hasModel(key: AssetKey): boolean;
  /** Find a named socket inside an instance returned by create(). */
  socket(instance: THREE.Object3D, name: SocketName): THREE.Object3D | null;
  /** Colour for a rarity tier, as a THREE-compatible hex number. */
  rarityColor(rarity: RarityId): number;
  /** A texture from the manifest; falls back to a flat-colour texture. Shared: clone before mutating. */
  texture(id: string): THREE.Texture;
  /** True if the manifest texture (not the fallback) loaded for this id. */
  hasTexture(id: string): boolean;
}

// ---------- World rendering ----------
export interface WorldViewApi {
  /** Adds terrain, water, river, roads, bridges, buildings, trees, sky and lights to the scene. */
  readonly root: THREE.Object3D;
  /** Per-frame: animate water, move the shadow camera with the player, etc. */
  update(dt: number, cameraPosition: THREE.Vector3): void;
  /** Meshes bullets can hit for impact effects (terrain hits are found with island.heightAt). */
  readonly solidMeshes: THREE.Object3D[];
  setQuality(q: Quality): void;
}
export type WorldViewFactory = (island: Island, assets: AssetManagerApi, quality: Quality) => WorldViewApi;

// ---------- Input ----------
export interface InputApi {
  /** True while a key (KeyboardEvent.code) or mouse button ('Mouse0','Mouse1','Mouse2') is held. */
  down(code: string): boolean;
  /** True once on the frame the key/button was pressed. Cleared by endFrame(). */
  pressed(code: string): boolean;
  /** Mouse movement since the last endFrame(), in pixels (only while pointer is locked). */
  consumeMouse(): { dx: number; dy: number };
  /** Mouse wheel delta since the last endFrame(). */
  consumeWheel(): number;
  endFrame(): void;
  /** Release every held key (used when a menu opens). */
  clear(): void;
  readonly locked: boolean;
  requestLock(): void;
  exitLock(): void;
}

// ---------- HUD state (produced by GameSession every frame, consumed by ui/Hud) ----------
export interface WeaponSlotView { weapon: WeaponId; rarity: RarityId; name: string; ammoInMag: number; magSize: number }

export interface HudState {
  /** What you are standing on, for footsteps (absent: dirt). */
  surface?: Surface;
  hp: number;            // 0–100
  armor: number;         // 0–150 (3 plates × 50)
  plates: number;        // spare plates carried, 0–8
  medkits: number;       // 0–3
  slots: [WeaponSlotView | null, WeaponSlotView | null];
  activeSlot: 0 | 1;
  /** Reserve ammo for the active weapon's ammo type. */
  reserve: number;
  ammoType: AmmoType | null;
  /** 0–1 while reloading, else null. */
  reloadProgress: number | null;
  /** Plate / medkit channel in progress. */
  channel: { label: string; progress: number } | null;
  kills: number;
  alive: number;
  pingMs: number;
  /** Current cone half-angle in degrees (hip spread + bloom), for the crosshair. */
  spread: number;
  ads: boolean;
  /** Interaction prompt, e.g. "[F] Pick up Tuned Ranger R4". */
  prompt: string | null;
  /** Player position and facing (yaw: radians, 0 = looking north / -z, increasing clockwise toward east). */
  x: number;
  z: number;
  yaw: number;
  /** Map pings placed by the player. */
  pings: { x: number; z: number }[];
  // ---- Phase 2 (online matches only; undefined in practice mode) ----
  /** Current safe zone and where it is heading, in world metres. */
  storm?: { x: number; z: number; radius: number; nextX: number; nextZ: number; nextRadius: number; closing: boolean; phaseRemaining: number; circle: number; inStorm: boolean };
  /** Bleeding out: 0–1 remaining, revive progress 0–1 if a teammate is reviving, and what can still save you. */
  downed?: { bleed: number; revive: number | null; hint: string } | null;
  /** Eliminated: whose view is followed (null: flying the free camera), and whether [R] opens the results. */
  spectating?: {
    target: { name: string; kind: 'teammate' | 'bot' | 'player'; hp: number | null; armor: number | null; downed: boolean } | null;
    results: boolean;
  } | null;
  /** Newest first, at most ~5 lines, e.g. "Hawk ⟶ Moss (Ranger)". */
  killFeed?: string[];
  /** Teammates for the squad panel (Duos). */
  squad?: { name: string; hp: number; armor: number; life: 'alive' | 'downed' | 'dead' }[];
  /** Other players' positions for the map: teammates only. */
  teammates?: { x: number; z: number; name: string }[];
  teamsAlive?: number;
  // ---- Phase 3 (online matches only) ----
  /** Plane / freefall / parachute HUD; null on foot. */
  air?: {
    phase: AirPhase;
    /** Metres above the ground below. */
    altitude: number;
    /** Horizontal and vertical speed, m/s (vertical: + = falling). */
    speed: number;
    fallSpeed: number;
    /** Plane only: seconds until the doors open (0 = open) and until the automatic ejection. */
    doorsIn: number;
    ejectIn: number;
    /** Freefall only: Space opens the parachute now. */
    canDeploy: boolean;
  } | null;
  zone?: Zone;
  gulag?: GulagSelf | null;
  gulagOpen?: boolean;
}

/**
 * Phase 3 sound cues, played by client/src/audio. Sessions emit them through GameEvents.onSound; positions
 * are world metres (omitted = non-positional, e.g. your own gun). Continuous beds (plane engine, wind,
 * parachute flap, storm hum) and footsteps are derived by the audio module from HudState every frame.
 */
export type SoundCue =
  | { kind: 'fire'; weapon: WeaponId; local: boolean; x?: number; y?: number; z?: number }
  | { kind: 'reload'; weapon: WeaponId }
  /** Your shot connected (hitmarker / headshot / armor crack / armor break / kill). */
  | { kind: 'hit'; hit: HitKind }
  /** A spent casing (or shotgun shell) bounced off the floor. */
  | { kind: 'casing'; surface: Surface; shell: boolean; x: number; y: number; z: number }
  /** The sights came up (on) or down. */
  | { kind: 'ads'; on: boolean }
  | { kind: 'hurt' }
  | { kind: 'pickup' }
  | { kind: 'plate' }
  | { kind: 'medkit' }
  | { kind: 'eject' }
  | { kind: 'deploy' }
  | { kind: 'land' }
  | { kind: 'ui'; ui: 'click' | 'countdown' | 'go' | 'victory' | 'defeat' | 'gulag-win' | 'gulag-lose' };

export type HitKind = 'body' | 'head' | 'armor' | 'armor-break' | 'kill';

export interface GameEvents {
  onHit(kind: HitKind): void;
  onToast(text: string): void;
  /** Phase 3: a sound to play (see SoundCue). */
  onSound(cue: SoundCue): void;
}

// ---------- Game session ----------
export interface GameSessionOptions {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  island: Island;
  loot: LootLayout;
  assets: AssetManagerApi;
  input: InputApi;
  settings: Settings;
  events: GameEvents;
  /** Where the player starts (feet position). */
  spawn: { x: number; z: number };
}

export interface GameSessionApi {
  /** Advance one frame. Only called while the game is unpaused and the pointer is locked. */
  update(dt: number): void;
  /** Called every rendered frame (also while paused) to keep viewmodel/camera consistent. */
  render(dt: number): void;
  hudState(): HudState;
  /** Add or remove (toggle near an existing one) a map ping at world x/z. */
  togglePing(x: number, z: number): void;
  applySettings(s: Settings): void;
}

// ---------- UI ----------
export interface HudApi {
  update(state: HudState, dt: number): void;
  hit(kind: HitKind): void;
  toast(text: string): void;
  setFps(fps: number | null): void;
  setVisible(v: boolean): void;
}

export interface MapOverlayApi {
  open(state: HudState): void;
  close(): void;
  readonly isOpen: boolean;
  /** Redraw with the latest state while open. */
  update(state: HudState): void;
  /** Close and remove listeners and DOM. */
  dispose(): void;
}
