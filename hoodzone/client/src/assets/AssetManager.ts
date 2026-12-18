/**
 * Loads optional .glb/.gltf models listed in `assets/manifest.json` and falls back to procedural
 * low-poly placeholders (./procedural.ts) for anything missing or failing to load.
 *
 * Manifest format (client/public/assets/manifest.json):
 * {
 *   "version": 1,
 *   "models": {
 *     "weapon:ranger": {
 *       "url": "models/ranger.glb",          // relative to the assets/ folder
 *       "scale": 1,                           // number or [x,y,z]
 *       "rotation": [0, 180, 0],              // degrees, XYZ Euler, applied to the loaded scene
 *       "position": [0, 0, 0],                // offset applied after rotation/scale
 *       "sockets": { "muzzle": [0, 0.08, -0.7], "grip": [0,0,0], "optic": [0,0.14,-0.04], "ads": [0,0.14,0.16] }
 *     }
 *   }
 * }
 * Socket positions are in the model's final (post scale/rotation/position) space. Sockets can also
 * be authored in the .glb as empties named `socket_muzzle` / `socket:muzzle` / `socketmuzzle`;
 * target hit parts as `part_head` / `part_body`. They are renamed to `socket:<name>` / `part:<name>`.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { AssetKey, AssetManagerApi, SocketName } from '../types';
import { AMMO_NAMES, RARITIES, WEAPON_IDS, type AmmoType, type RarityId } from '../../../shared/src/weapons';
import { buildProcedural } from './procedural';

type V3 = [number, number, number];

export interface ManifestModel {
  url: string;
  scale?: number | V3;
  rotation?: V3;
  position?: V3;
  sockets?: Partial<Record<SocketName, V3>>;
}

export interface Manifest {
  version: number;
  models?: Record<string, ManifestModel>;
}

const SOCKETS: SocketName[] = ['muzzle', 'grip', 'optic', 'ads'];

const ASSET_KEYS: Set<string> = new Set<string>([
  ...WEAPON_IDS.map(id => `weapon:${id}`),
  ...(Object.keys(AMMO_NAMES) as AmmoType[]).map(a => `ammo:${a}`),
  'crate', 'crate-open', 'cache', 'cache-open', 'plate', 'medkit', 'target', 'tree', 'rock',
]);

export function isAssetKey(k: string): k is AssetKey {
  return ASSET_KEYS.has(k);
}

export class AssetManager implements AssetManagerApi {
  private readonly models = new Map<AssetKey, THREE.Object3D>();
  private readonly procedural = new Map<AssetKey, THREE.Object3D>();
  private readonly rarityHex = new Map<RarityId, number>();

  constructor(private readonly baseUrl: string = import.meta.env.BASE_URL + 'assets/') {
    if (!this.baseUrl.endsWith('/')) this.baseUrl += '/';
    for (const r of Object.values(RARITIES)) this.rarityHex.set(r.id, parseInt(r.color.slice(1), 16));
  }

  async load(): Promise<void> {
    let manifest: Manifest | null = null;
    try {
      const res = await fetch(`${this.baseUrl}manifest.json`, { cache: 'no-cache' });
      if (res.ok) manifest = (await res.json()) as Manifest;
    } catch {
      manifest = null;
    }
    const entries = Object.entries(manifest?.models ?? {}).filter(([k, v]) => isAssetKey(k) && v && typeof v.url === 'string');
    if (!entries.length) return;
    const loader = new GLTFLoader();
    await Promise.all(entries.map(async ([key, def]) => {
      try {
        const gltf = await loader.loadAsync(this.baseUrl + def.url);
        this.models.set(key as AssetKey, this.prepare(key as AssetKey, gltf.scene, def));
      } catch (err) {
        console.warn(`[assets] ${key}: could not load ${def.url}, using procedural fallback`, err);
      }
    }));
  }

  /** True if a manifest model (not the procedural fallback) is used for this key. */
  hasModel(key: AssetKey): boolean {
    return this.models.has(key);
  }

  create(key: AssetKey): THREE.Object3D {
    return this.template(key).clone(true);
  }

  socket(instance: THREE.Object3D, name: SocketName): THREE.Object3D | null {
    return instance.getObjectByName(`socket:${name}`) ?? null;
  }

  rarityColor(rarity: RarityId): number {
    return this.rarityHex.get(rarity) ?? 0xffffff;
  }

  private template(key: AssetKey): THREE.Object3D {
    const m = this.models.get(key);
    if (m) return m;
    let p = this.procedural.get(key);
    if (!p) {
      p = buildProcedural(key);
      this.procedural.set(key, p);
    }
    return p;
  }

  private prepare(key: AssetKey, scene: THREE.Object3D, def: ManifestModel): THREE.Object3D {
    const root = new THREE.Group();
    root.name = key;
    const s = def.scale ?? 1;
    if (typeof s === 'number') scene.scale.setScalar(s);
    else scene.scale.set(...s);
    if (def.rotation) scene.rotation.set(...(def.rotation.map(THREE.MathUtils.degToRad) as V3));
    if (def.position) scene.position.set(...def.position);
    root.add(scene);

    // Normalise names exported by DCC tools (GLTFLoader strips ':' from node names).
    scene.traverse(o => {
      const sm = /^socket[_:\-.]?(muzzle|grip|optic|ads)$/i.exec(o.name);
      if (sm) o.name = `socket:${sm[1].toLowerCase()}`;
      const pm = /^part[_:\-.]?(head|body|base)$/i.exec(o.name);
      if (pm) o.name = `part:${pm[1].toLowerCase()}`;
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
      }
    });

    for (const [name, pos] of Object.entries(def.sockets ?? {}) as [SocketName, V3][]) {
      root.getObjectByName(`socket:${name}`)?.removeFromParent();
      const o = new THREE.Object3D();
      o.name = `socket:${name}`;
      o.position.set(...pos);
      root.add(o);
    }

    if (key.startsWith('weapon:')) this.fillWeaponSockets(root);
    root.updateMatrixWorld(true);
    return root;
  }

  /** Guess any weapon socket the model and manifest did not provide, from the bounding box. */
  private fillWeaponSockets(root: THREE.Object3D): void {
    const missing = SOCKETS.filter(n => !root.getObjectByName(`socket:${n}`));
    if (!missing.length) return;
    root.updateMatrixWorld(true);
    const bb = new THREE.Box3().setFromObject(root);
    const cx = (bb.min.x + bb.max.x) / 2;
    const midY = bb.min.y + (bb.max.y - bb.min.y) * 0.65;
    const guess: Record<SocketName, V3> = {
      muzzle: [cx, midY, bb.min.z],
      grip: [0, 0, 0],
      optic: [cx, bb.max.y, (bb.min.z + bb.max.z) / 2],
      ads: [cx, bb.max.y, (bb.min.z + bb.max.z) / 2 + 0.2],
    };
    for (const n of missing) {
      const o = new THREE.Object3D();
      o.name = `socket:${n}`;
      o.position.set(...guess[n]);
      root.add(o);
    }
  }
}
