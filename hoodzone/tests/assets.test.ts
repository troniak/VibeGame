import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { checkManifest, readGlb } from '../tools/assets/checkManifest';
import { ASSET_KEYS } from '../client/src/assets/keys';
import { buildProcedural } from '../client/src/assets/procedural';

const ASSETS = path.resolve(__dirname, '../client/public/assets');
const manifest = JSON.parse(readFileSync(path.join(ASSETS, 'manifest.json'), 'utf8'));

async function loadGlb(url: string): Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }> {
  const buf = readFileSync(path.join(ASSETS, url));
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Promise((resolve, reject) => new GLTFLoader().parse(ab, '', g => resolve(g), reject));
}

describe('asset manifest', () => {
  it('passes the integrity check', () => {
    const { errors, warnings } = checkManifest(ASSETS);
    if (warnings.length) console.warn(warnings.join('\n'));
    expect(errors).toEqual([]);
  });

  it('flags unknown keys, missing files and broken glbs', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hz-assets-'));
    mkdirSync(path.join(dir, 'models'));
    writeFileSync(path.join(dir, 'models', 'broken.glb'), 'not a glb');
    copyFileSync(path.join(ASSETS, manifest.models['weapon:ranger'].url), path.join(dir, 'models', 'rock.glb'));
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      version: 1,
      models: {
        'weapon:laser': { url: 'models/x.glb' },
        crate: { url: 'models/missing.glb' },
        tree: { url: 'models/broken.glb' },
        'weapon:pocket': { url: 'models/rock.glb', sockets: {} },
        arms: { url: 'models/rock.glb' },
      },
    }));
    const { errors } = checkManifest(dir);
    expect(errors.some(e => e.includes('weapon:laser') && e.includes('unknown'))).toBe(true);
    expect(errors.some(e => e.includes('missing.glb does not exist'))).toBe(true);
    expect(errors.some(e => e.includes('broken.glb') && e.includes('magic'))).toBe(true);
    expect(errors.some(e => e.startsWith('arms: missing node arm_right'))).toBe(true);
  });

  it('every asset key has a working procedural fallback', () => {
    for (const key of ASSET_KEYS) {
      const obj = buildProcedural(key);
      let meshes = 0;
      obj.traverse(o => { if ((o as THREE.Mesh).isMesh) meshes++; });
      expect(meshes, key).toBeGreaterThan(0);
    }
    const arms = buildProcedural('arms');
    expect(arms.getObjectByName('arm_right')).toBeTruthy();
    expect(arms.getObjectByName('arm_left')).toBeTruthy();
  });
});

describe('generated models', () => {
  const weapons = Object.entries(manifest.models as Record<string, { url: string }>).filter(([k]) => k.startsWith('weapon:'));

  it.each(weapons)('%s sockets sit where the procedural model has them', async (key, def) => {
    const { scene } = await loadGlb(def.url);
    const proc = buildProcedural(key as never);
    for (const s of ['muzzle', 'grip', 'support', 'optic', 'ads']) {
      const a = scene.getObjectByName(`socket_${s}`);
      const b = proc.getObjectByName(`socket:${s}`);
      expect(a, `${key} socket_${s}`).toBeTruthy();
      expect(a!.position.distanceTo(b!.position), `${key} ${s}`).toBeLessThan(0.005);
    }
  });

  it('operator is skinned, has every clip and holds the weapon facing forward', async () => {
    const def = manifest.models['character:operator'];
    expect(def).toBeTruthy();
    const json = readGlb(path.join(ASSETS, def.url));
    expect(json.skins?.length).toBe(1);
    const { scene, animations } = await loadGlb(def.url);
    expect(animations.map(a => a.name).sort()).toEqual(['crouch', 'death', 'downed', 'fall', 'idle', 'jump', 'parachute', 'run', 'sprint']);
    let skinned = 0;
    scene.traverse(o => { if ((o as THREE.SkinnedMesh).isSkinnedMesh) skinned++; });
    expect(skinned).toBeGreaterThanOrEqual(2);
    expect(scene.getObjectByName('part_head')).toBeTruthy();

    const mixer = new THREE.AnimationMixer(scene);
    mixer.clipAction(animations.find(a => a.name === 'idle')!).play();
    mixer.update(0);
    scene.updateMatrixWorld(true);
    const socket = scene.getObjectByName('socket_weapon')!;
    expect(socket).toBeTruthy();
    // A weapon's barrel is its local -Z; held in idle it should point along the character's +Z.
    const barrel = new THREE.Vector3(0, 0, -1).transformDirection(socket.matrixWorld);
    expect(barrel.z).toBeGreaterThan(0.95);
    const up = new THREE.Vector3(0, 1, 0).transformDirection(socket.matrixWorld);
    expect(up.y).toBeGreaterThan(0.95);
    const p = socket.getWorldPosition(new THREE.Vector3());
    expect(p.y).toBeGreaterThan(0.9);   // held at chest height, in front of the body
    expect(p.y).toBeLessThan(1.6);
    expect(p.z).toBeGreaterThan(0.1);
  });
});
