/**
 * Phase 3: the drop transport. One plane per match, flying the MatchStart.plane route; everyone sees it
 * while Snapshot.planeT is not null. The model ('plane' asset, nose toward -Z) gets four spinning
 * propeller discs added in front of its engines, plus wing-tip nav lights.
 */
import * as THREE from 'three';
import type { AssetManagerApi } from '../types';
import { bayEye, CargoBay } from './cargoBay';

/** Engine centres (model space), matching tools/assets/hz/props.py plane() and procedural buildPlane(). */
export const PLANE_ENGINES: readonly [number, number, number][] = [
  [-9, 0.7, -5.25], [-4.5, 0.7, -5.25], [4.5, 0.7, -5.25], [9, 0.7, -5.25],
];
const PROP_RPS = 18;

/** Plane yaw (0 = flying north / -z, clockwise) → rotation.y for a model whose nose points at -Z. */
export function planeModelYaw(yaw: number): number {
  return -yaw;
}

export class PlaneView {
  readonly root = new THREE.Group();
  private readonly props: THREE.Object3D[] = [];
  private readonly disposables: { dispose(): void }[] = [];
  private spin = 0;
  /** Everything seen from outside; hidden while you ride in the bay. */
  private readonly exterior = new THREE.Group();
  private bay: CargoBay | null = null;

  constructor(scene: THREE.Scene, private readonly assets: AssetManagerApi) {
    this.root.name = 'drop-plane';
    this.root.rotation.order = 'YXZ';
    const model = assets.create('plane');
    model.traverse(o => { o.castShadow = true; });
    this.root.add(this.exterior);
    this.exterior.add(model);

    // Spinning propellers: three dark blades plus a faint motion-blur disc.
    const bladeGeo = new THREE.BoxGeometry(0.22, 3.4, 0.06);
    const bladeMat = new THREE.MeshStandardMaterial({ color: 0x1d2024, roughness: 0.6, metalness: 0.3 });
    const discGeo = new THREE.CircleGeometry(1.75, 24);
    const discMat = new THREE.MeshBasicMaterial({ color: 0x2a2e33, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide });
    const hubGeo = new THREE.ConeGeometry(0.28, 0.6, 10).rotateX(-Math.PI / 2);
    this.disposables.push(bladeGeo, bladeMat, discGeo, discMat, hubGeo);
    for (const [x, y, z] of PLANE_ENGINES) {
      const prop = new THREE.Group();
      prop.name = 'prop';
      prop.position.set(x, y, z);
      for (let i = 0; i < 3; i++) {
        const blade = new THREE.Mesh(bladeGeo, bladeMat);
        blade.position.y = 0;
        blade.rotation.z = (i * Math.PI * 2) / 3;
        prop.add(blade);
      }
      const hub = new THREE.Mesh(hubGeo, bladeMat);
      hub.position.z = -0.25;
      const disc = new THREE.Mesh(discGeo, discMat);
      disc.position.z = -0.05;
      prop.add(hub, disc);
      this.exterior.add(prop);
      this.props.push(prop);
    }

    // Nav lights (red left, green right, white tail) so the plane reads at distance.
    const light = (color: number, x: number, y: number, z: number) => {
      const mat = new THREE.MeshBasicMaterial({ color });
      const geo = new THREE.SphereGeometry(0.22, 8, 6);
      this.disposables.push(mat, geo);
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      this.exterior.add(m);
    };
    light(0xff3030, -14, 1.2, -1.5);
    light(0x30ff60, 14, 1.2, -1.5);
    light(0xffffff, 0, 4.6, 13.6);

    this.root.visible = false;
    scene.add(this.root);
  }

  /** Ride inside: swap the exterior for the cargo bay (built on first use) with this many other jumpers. */
  board(passengers: number): void {
    if (!this.bay) { this.bay = new CargoBay(this.assets, passengers); this.root.add(this.bay.root); }
    this.bay.root.visible = true;
    this.exterior.visible = false;
  }

  /** Out of the plane: free the bay and show the exterior again. */
  leave(): void {
    this.bay?.dispose();
    this.bay = null;
    this.exterior.visible = true;
  }

  /** Someone else jumped. */
  jumpOne(): void { this.bay?.jumpOne(); }
  updateBay(dt: number, canJump: boolean): void { this.bay?.update(dt, canJump); }

  /** Eye position inside the bay, in world space. `k`: 0 = mid-cabin, 1 = at the ramp. */
  bayEye(k: number, out: THREE.Vector3): THREE.Vector3 {
    this.root.updateWorldMatrix(true, false);
    return this.root.localToWorld(bayEye(k, out));
  }

  /** Place the plane (body centre at y) or hide it (pos = null). */
  update(pos: { x: number; y: number; z: number; yaw: number } | null, dt: number): void {
    this.root.visible = pos !== null;
    if (!pos) return;
    this.root.position.set(pos.x, pos.y, pos.z);
    this.spin += dt * PROP_RPS * Math.PI * 2;
    // Gentle wobble so it doesn't look painted on the sky.
    const t = performance.now() / 1000;
    this.root.rotation.set(Math.sin(t * 0.7) * 0.012, planeModelYaw(pos.yaw), Math.sin(t * 0.5) * 0.02);
    this.props.forEach((p, i) => { p.rotation.z = this.spin * (i % 2 ? 1 : -1); });
  }

  dispose(): void {
    this.leave();
    this.root.removeFromParent();
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
  }
}
