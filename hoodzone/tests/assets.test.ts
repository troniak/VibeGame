import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CRAWL_SPEED } from '../client/src/game/character';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { checkManifest, readGlb } from '../tools/assets/checkManifest';
import { ASSET_KEYS } from '../client/src/assets/keys';
import { buildProcedural } from '../client/src/assets/procedural';
import { AssetManager, parseManifest } from '../client/src/assets/AssetManager';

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
    expect(animations.map(a => a.name).sort()).toEqual(['crawl', 'crouch', 'death', 'downed', 'fall', 'idle', 'jump', 'parachute', 'run', 'sprint']);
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

describe('crawl clip', () => {
  it('is prone, stays above the ground and its planted hands move back at the crawl speed', async () => {
    const { scene, animations } = await loadGlb(manifest.models['character:operator'].url);
    const clip = animations.find(a => a.name === 'crawl')!;
    expect(clip.duration).toBeCloseTo(1.2, 2);
    const mixer = new THREE.AnimationMixer(scene);
    mixer.clipAction(clip).play();
    const bones = new Map<string, THREE.Object3D>();
    scene.traverse(o => { if ((o as THREE.Bone).isBone) bones.set(o.name.replace(/^mixamorig:?/, ''), o); });
    const at = (name: string, t: number) => {
      mixer.setTime(t);
      scene.updateMatrixWorld(true);
      return bones.get(name)!.getWorldPosition(new THREE.Vector3());
    };
    for (let t = 0; t < 1.2; t += 0.1) {
      expect(at('Head', t).y).toBeLessThan(0.6);
      for (const name of bones.keys()) expect(at(name, t).y, `${name} at ${t}`).toBeGreaterThan(-0.02);
    }
    // Left hand planted during the first half of the cycle, right hand during the second.
    for (const [hand, t0] of [['LeftHand', 0.1], ['RightHand', 0.7]] as const) {
      const a = at(hand, t0), b = at(hand, t0 + 0.4);
      expect((a.z - b.z) / 0.4).toBeCloseTo(CRAWL_SPEED, 1);
      expect(Math.abs(a.y - b.y)).toBeLessThan(0.02);
    }
  });
});

describe('AssetManager loading', () => {
  const okJson = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
  const never = () => new Promise<never>(() => {});

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function quiet() {
    return vi.spyOn(console, 'warn').mockImplementation(() => {});
  }

  it('parses the manifest, dropping malformed and unknown entries', () => {
    const m = parseManifest({
      version: 1,
      models: { crate: { url: 'a.glb' }, 'weapon:laser': { url: 'b.glb' }, rock: { scale: 2 }, tree: null },
      textures: { 'ground:grass': { url: 'g.png', repeat: [4, 4], wrap: 'mirror', colorSpace: 'linear' }, bad: { url: 3 } },
    });
    expect(Object.keys(m.models!)).toEqual(['crate']);
    expect(Object.keys(m.textures!)).toEqual(['ground:grass']);
    expect(parseManifest(null)).toEqual({ version: 1, models: {}, textures: {} });
    expect(parseManifest({ version: 1, models: [] }).models).toEqual({});
    // The shipped manifest parses and has a textures section.
    const shipped = parseManifest(manifest);
    expect(Object.keys(shipped.models!).length).toBe(Object.keys(manifest.models).length);
    expect(manifest.textures).toEqual({});
  });

  it('falls back to procedural when the manifest 404s', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
    const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync');
    const am = new AssetManager('/assets/');
    await am.load();
    expect(load).not.toHaveBeenCalled();
    expect(am.hasModel('crate')).toBe(false);
    expect(am.create('crate').children.length).toBeGreaterThan(0);
    expect(am.texture('ground:grass').userData.procedural).toBe(true);
  });

  it('falls back per model when a .glb 404s', async () => {
    const warn = quiet();
    vi.stubGlobal('fetch', vi.fn(async () => okJson({ version: 1, models: { crate: { url: 'models/missing.glb' } } })));
    vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockRejectedValue(new Error('404 Not Found'));
    const am = new AssetManager('/assets/');
    await am.load();
    expect(am.hasModel('crate')).toBe(false);
    expect(am.create('crate')).toBeInstanceOf(THREE.Object3D);
    expect(warn).toHaveBeenCalled();
  });

  it('times out a stalled manifest fetch and aborts it', async () => {
    const warn = quiet();
    let signal: AbortSignal | undefined;
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => { signal = init?.signal ?? undefined; return never(); }));
    const am = new AssetManager('/assets/', { timeoutMs: 20 });
    await am.load();
    expect(signal?.aborted).toBe(true);
    expect(am.hasModel('crate')).toBe(false);
    expect(warn.mock.calls.some(c => String(c[1]).includes('timed out'))).toBe(true);
  });

  it('times out stalled model and texture loads and uses fallbacks', async () => {
    const warn = quiet();
    vi.stubGlobal('fetch', vi.fn(async () => okJson({
      version: 1,
      models: { crate: { url: 'models/crate.glb' } },
      textures: { 'ground:grass': { url: 'textures/grass.png', fallback: '#ff0000', repeat: 8 } },
    })));
    vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(never);
    vi.spyOn(THREE.TextureLoader.prototype, 'loadAsync').mockImplementation(never);
    const am = new AssetManager('/assets/', { timeoutMs: 20 });
    const t0 = Date.now();
    await am.load();
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(am.hasModel('crate')).toBe(false);
    expect(am.hasTexture('ground:grass')).toBe(false);
    const tex = am.texture('ground:grass') as THREE.DataTexture;
    expect(tex.userData.procedural).toBe(true);
    expect(Array.from(tex.image.data as Uint8Array)).toEqual([255, 0, 0, 255]);
    expect(tex.repeat.x).toBe(8);
    expect(tex.wrapS).toBe(THREE.RepeatWrapping);
    expect(warn.mock.calls.filter(c => String(c[1]).includes('timed out')).length).toBe(2);
  });

  it('loads manifest textures with their settings and caches fallbacks', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => okJson({
      version: 1,
      textures: { 'ground:rock': { url: 'textures/rock.png', colorSpace: 'linear', repeat: [2, 3], wrap: 'clamp' } },
    })));
    const loaded = new THREE.Texture<HTMLImageElement>();
    const load = vi.spyOn(THREE.TextureLoader.prototype, 'loadAsync').mockResolvedValue(loaded);
    const am = new AssetManager('/assets/');
    await am.load();
    expect(load).toHaveBeenCalledWith('/assets/textures/rock.png');
    expect(am.hasTexture('ground:rock')).toBe(true);
    const t = am.texture('ground:rock');
    expect(t).toBe(loaded);
    expect(t.colorSpace).toBe(THREE.LinearSRGBColorSpace);
    expect([t.repeat.x, t.repeat.y]).toEqual([2, 3]);
    expect(t.wrapT).toBe(THREE.ClampToEdgeWrapping);
    const unknown = am.texture('nope');
    expect(unknown.userData.procedural).toBe(true);
    expect(unknown.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(am.texture('nope')).toBe(unknown);
  });

  it('gives every skinned instance its own skeleton', async () => {
    const gltf = await loadGlb(manifest.models['character:operator'].url);
    vi.stubGlobal('fetch', vi.fn(async () => okJson({ version: 1, models: { 'character:operator': manifest.models['character:operator'] } })));
    vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue(gltf as never);
    const am = new AssetManager('/assets/');
    await am.load();
    expect(am.hasModel('character:operator')).toBe(true);
    const a = am.create('character:operator');
    const b = am.create('character:operator');
    expect(a.animations.length).toBeGreaterThan(0);
    const skinned = (o: THREE.Object3D) => {
      const out: THREE.SkinnedMesh[] = [];
      o.traverse(n => { if ((n as THREE.SkinnedMesh).isSkinnedMesh) out.push(n as THREE.SkinnedMesh); });
      return out;
    };
    const [sa, sb] = [skinned(a), skinned(b)];
    expect(sa.length).toBeGreaterThan(0);
    for (const m of sa) {
      expect(m.skeleton.bones.every(bone => { let p: THREE.Object3D | null = bone; while (p && p !== a) p = p.parent; return p === a; })).toBe(true);
    }
    expect(sa[0].skeleton).not.toBe(sb[0].skeleton);
    expect(sa[0].skeleton.bones[0]).not.toBe(sb[0].skeleton.bones[0]);
  });
});
