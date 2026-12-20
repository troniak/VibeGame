/**
 * The storm wall: a tall translucent purple cylinder around the safe zone, with scrolling noise bands,
 * plus a faint purple screen tint while the camera is outside the safe zone.
 * Call update() every frame with the latest StormView; add `root` to the scene once.
 */
import * as THREE from 'three';
import type { StormView } from '../../../shared/src/protocol';

const WALL_HEIGHT = 300;
/** The wall starts below sea level so it meets the ground everywhere. */
const WALL_BASE_Y = -30;
const SEGMENTS = 160;
const STORM_COLOR = new THREE.Color(0x8a3cff);
const TINT_OPACITY = 0.16;

const vertexShader = /* glsl */ `
  uniform float uRadius;
  varying vec2 vUv;
  varying float vArc;
  varying float vHeight;
  void main() {
    vUv = uv;
    vArc = uv.x * 6.2831853 * uRadius;          // metres around the wall, so bands don't stretch with radius
    vHeight = uv.y * ${WALL_HEIGHT.toFixed(1)};  // metres above the wall base
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform float uTime;
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec2 vUv;
  varying float vArc;
  varying float vHeight;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash(i), b = hash(i + vec2(1.0, 0.0)), c = hash(i + vec2(0.0, 1.0)), d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  void main() {
    vec2 p = vec2(vArc * 0.035, vHeight * 0.03);
    float n = noise(p + vec2(uTime * 0.15, -uTime * 0.6)) * 0.6
            + noise(p * 2.3 + vec2(-uTime * 0.25, -uTime * 1.1)) * 0.4;
    float bands = 0.5 + 0.5 * sin(vHeight * 0.12 - uTime * 2.0 + n * 4.0);
    // Brighter and denser near the ground, fading out towards the top.
    float ground = 1.0 - smoothstep(0.0, 90.0, vHeight);
    float top = 1.0 - smoothstep(${(WALL_HEIGHT * 0.6).toFixed(1)}, ${WALL_HEIGHT.toFixed(1)}, vHeight);
    float alpha = uOpacity * top * (0.35 + 0.35 * n + 0.2 * bands + 0.45 * ground);
    vec3 col = uColor * (0.8 + 0.5 * bands * n + 0.9 * ground);
    gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.95));
  }
`;

export class StormWall {
  readonly root: THREE.Object3D;
  /** True when the camera is outside the safe zone (in the storm). */
  get cameraOutside(): boolean { return this._cameraOutside; }

  private _cameraOutside = false;
  private time = 0;
  private wall: THREE.Mesh;
  private wallMat: THREE.ShaderMaterial;
  private tint: THREE.Mesh;
  private tintMat: THREE.MeshBasicMaterial;
  private tintLevel = 0;

  constructor() {
    this.root = new THREE.Group();
    this.root.name = 'StormWall';

    const geo = new THREE.CylinderGeometry(1, 1, WALL_HEIGHT, SEGMENTS, 1, true);
    geo.translate(0, WALL_HEIGHT / 2, 0);
    this.wallMat = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uTime: { value: 0 },
        uRadius: { value: 1 },
        uColor: { value: STORM_COLOR.clone() },
        uOpacity: { value: 0.55 },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.wall = new THREE.Mesh(geo, this.wallMat);
    this.wall.position.y = WALL_BASE_Y;
    this.wall.frustumCulled = false;
    this.wall.renderOrder = 10;
    this.wall.visible = false;
    this.root.add(this.wall);

    // Screen tint: a small sphere around the camera, seen from inside, drawn on top of everything.
    this.tintMat = new THREE.MeshBasicMaterial({
      color: STORM_COLOR, transparent: true, opacity: 0, side: THREE.BackSide,
      depthWrite: false, depthTest: false, fog: false,
    });
    this.tint = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), this.tintMat);
    this.tint.frustumCulled = false;
    this.tint.renderOrder = 1000;
    this.tint.visible = false;
    this.root.add(this.tint);
  }

  update(view: StormView, dt: number, cameraPosition: THREE.Vector3): void {
    this.time += dt;
    this.wallMat.uniforms.uTime.value = this.time;

    const r = Math.max(0, view.radius);
    this.wall.visible = r > 0.05;
    if (this.wall.visible) {
      this.wall.position.x = view.x;
      this.wall.position.z = view.z;
      this.wall.scale.set(r, 1, r);
      this.wallMat.uniforms.uRadius.value = r;
    }

    this._cameraOutside = Math.hypot(cameraPosition.x - view.x, cameraPosition.z - view.z) > r;
    // Ease the tint in and out so crossing the wall isn't a hard cut.
    const target = this._cameraOutside ? TINT_OPACITY : 0;
    const k = 1 - Math.exp(-dt * 4);
    this.tintLevel += (target - this.tintLevel) * k;
    if (Math.abs(this.tintLevel - target) < 1e-3) this.tintLevel = target;
    this.tintMat.opacity = this.tintLevel;
    this.tint.visible = this.tintLevel > 0;
    this.tint.position.copy(cameraPosition);
  }

  dispose(): void {
    this.root.removeFromParent();
    this.wall.geometry.dispose();
    this.wallMat.dispose();
    this.tint.geometry.dispose();
    this.tintMat.dispose();
  }
}
