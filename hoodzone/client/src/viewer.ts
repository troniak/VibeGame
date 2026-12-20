/**
 * Dev-only asset viewer (http://localhost:5180/viewer.html, not part of the build).
 *   ?view=lineup                     every AssetKey side by side (manifest model or procedural)
 *   ?view=fps&weapon=ranger&ads=0    the first-person viewmodel with arms; ads=1 aims
 *   ?view=characters                 one operator per clip, holding weapons
 *   &procedural=1                    ignore the manifest (shows the fallbacks)
 * Sets `window.viewerReady = true` once the first frame with assets has rendered.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { AssetManager } from './assets/AssetManager';
import { ASSET_KEYS, CHARACTER_CLIPS } from './assets/keys';
import { CharacterRig } from './game/character';
import { ViewModel } from './game/viewmodel';
import { WEAPON_IDS, type WeaponId } from '../../shared/src/weapons';

const params = new URLSearchParams(location.search);
const view = params.get('view') ?? 'lineup';
const weapon = (WEAPON_IDS as string[]).includes(params.get('weapon') ?? '') ? params.get('weapon') as WeaponId : 'ranger';

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
document.body.append(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xbcd6e8);
scene.add(new THREE.HemisphereLight(0xdfefff, 0x4a4030, 1.4));
const sun = new THREE.DirectionalLight(0xfff2dd, 2.2);
sun.position.set(6, 12, 8);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -20, right: 20, top: 20, bottom: -20 });
scene.add(sun);
const ground = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), new THREE.MeshStandardMaterial({ color: 0x6b7f4a, roughness: 1 }));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.05, 500);
scene.add(camera);
const controls = new OrbitControls(camera, renderer.domElement);

const bar = document.getElementById('bar')!;
const links: [string, string][] = [['lineup', '?view=lineup'], ['characters', '?view=characters'],
  ...WEAPON_IDS.map(w => [`fps ${w}`, `?view=fps&weapon=${w}`] as [string, string]), ['aim', `?view=fps&weapon=${weapon}&ads=1`]];
for (const [label, href] of links) {
  const a = document.createElement('a');
  a.textContent = label;
  a.href = href + (params.get('procedural') ? '&procedural=1' : '');
  if (location.search.startsWith(href) || (label === 'lineup' && !location.search)) a.className = 'on';
  bar.append(a);
}

const assets = new AssetManager();
const tick: ((dt: number) => void)[] = [];

async function main() {
  if (!params.get('procedural')) await assets.load();
  const info = document.getElementById('info')!;
  const fromManifest = ASSET_KEYS.filter(k => assets.hasModel(k));
  info.textContent = `${fromManifest.length}/${ASSET_KEYS.length} keys from the manifest; the rest are procedural.`;

  if (view === 'fps') {
    ground.visible = false;
    controls.enabled = false;
    camera.position.set(0, 1.6, 0);
    camera.fov = 70;
    camera.updateProjectionMatrix();
    const vm = new ViewModel(camera, assets);
    vm.setWeapon(weapon);
    const ads = params.get('ads') === '1' ? 1 : 0;
    // Run past the raise animation so the screenshot shows the resting pose.
    tick.push(dt => vm.update(dt, { adsT: ads, reload: null, cycle: null, speed: 0, grounded: true, sprinting: false, crouching: false, lookDx: 0, lookDy: 0 }));
    for (let i = 0; i < 30; i++) vm.update(1 / 30, { adsT: ads, reload: null, cycle: null, speed: 0, grounded: true, sprinting: false, crouching: false, lookDx: 0, lookDy: 0 });
  } else if (view === 'characters') {
    CHARACTER_CLIPS.forEach((clip, i) => {
      const rig = new CharacterRig(assets);
      rig.hold(assets.create(`weapon:${WEAPON_IDS[i % WEAPON_IDS.length]}`));
      rig.root.position.set((i - (CHARACTER_CLIPS.length - 1) / 2) * 1.6, 0, 0);
      rig.play(clip, 0);
      rig.root.traverse(o => { o.castShadow = true; });
      scene.add(rig.root);
      tick.push(dt => {
        rig.update(dt);
        // Replay one-shot clips so they stay visible.
        if ((clip === 'death' || clip === 'jump') && Math.random() < dt / 3) rig.play(clip, 0);
      });
    });
    camera.position.set(2, 2.2, 9.5);
    controls.target.set(0, 0.9, 0);
  } else {
    const cols = 7, gap = 2.4;
    ASSET_KEYS.forEach((key, i) => {
      const obj = assets.create(key);
      const box = new THREE.Box3().setFromObject(obj);
      const size = box.getSize(new THREE.Vector3());
      // Normalise big things (plane, parachute) to fit a cell.
      const s = Math.min(1, 2 / Math.max(size.x, size.y, size.z));
      obj.scale.multiplyScalar(key.startsWith('weapon:') ? 2.2 : s);
      obj.position.set((i % cols - (cols - 1) / 2) * gap, key.startsWith('weapon:') ? 0.6 : 0, -Math.floor(i / cols) * gap);
      if (key.startsWith('weapon:')) obj.rotation.y = Math.PI / 2;
      obj.traverse(o => { o.castShadow = true; });
      scene.add(obj);
      if (obj.animations.length) {
        const mixer = new THREE.AnimationMixer(obj);
        mixer.clipAction(obj.animations.find(a => a.name === 'idle') ?? obj.animations[0]).play();
        tick.push(dt => mixer.update(dt));
      }
    });
    camera.position.set(0, 8, 9);
    controls.target.set(0, 0, -3.5);
  }
  controls.update();

  const timer = new THREE.Timer();
  let frames = 0;
  renderer.setAnimationLoop(t => {
    timer.update(t);
    const dt = Math.min(timer.getDelta(), 0.05);
    for (const f of tick) f(dt);
    renderer.render(scene, camera);
    if (++frames === 10) (window as unknown as { viewerReady: boolean }).viewerReady = true;
  });
}

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

main().catch(err => {
  console.error(err);
  document.getElementById('info')!.textContent = String(err);
});
