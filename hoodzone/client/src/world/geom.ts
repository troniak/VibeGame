/** Geometry builders shared by the world renderer: textured box soup in metres, merged per material. */
import * as THREE from 'three';

type V = [number, number, number];

/** Collects quads with positions, normals, UVs in metres and vertex colours; one draw call per soup. */
export class Soup {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly uv: number[] = [];
  readonly col: number[] = [];
  readonly idx: number[] = [];
  private readonly c = new THREE.Color();

  get empty(): boolean { return this.idx.length === 0; }

  color(c: number | THREE.Color): this { if (typeof c === 'number') this.c.setHex(c); else this.c.copy(c); return this; }

  /** Quad a-b-c-d, counter-clockwise from outside. UVs run along a→b (u) and a→d (v) from (u0, v0). */
  quad(a: V, b: V, c: V, d: V, uv: [number, number][] | null = null): void {
    const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    // Diagonals, so a triangle (d === a) still gets a proper normal.
    const f1 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], f2 = [d[0] - b[0], d[1] - b[1], d[2] - b[2]];
    let nx = f1[1] * f2[2] - f1[2] * f2[1], ny = f1[2] * f2[0] - f1[0] * f2[2], nz = f1[0] * f2[1] - f1[1] * f2[0];
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    const i = this.pos.length / 3;
    const W = Math.hypot(e1[0], e1[1], e1[2]), H = Math.hypot(e2[0], e2[1], e2[2]);
    const t = uv ?? [[0, 0], [W, 0], [W, H], [0, H]];
    [a, b, c, d].forEach((p, k) => {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(nx, ny, nz);
      this.uv.push(t[k][0], t[k][1]);
      this.col.push(this.c.r, this.c.g, this.c.b);
    });
    this.idx.push(i, i + 1, i + 2);
    if (d[0] !== a[0] || d[1] !== a[1] || d[2] !== a[2]) this.idx.push(i, i + 2, i + 3);
  }

  /**
   * Axis-aligned box with the four top corner heights given separately (sloped tops) and optional sloped
   * underside. UVs come from world position, so neighbouring pieces of a wall line up.
   */
  prism(x0: number, x1: number, z0: number, z1: number, top: [number, number, number, number], bottom: [number, number, number, number]): void {
    // Corner order: (x0,z0), (x1,z0), (x1,z1), (x0,z1).
    const T: V[] = [[x0, top[0], z0], [x1, top[1], z0], [x1, top[2], z1], [x0, top[3], z1]];
    const B: V[] = [[x0, bottom[0], z0], [x1, bottom[1], z0], [x1, bottom[2], z1], [x0, bottom[3], z1]];
    const flat = (p: V): [number, number] => [p[0], p[2]], sx = (p: V): [number, number] => [p[0], p[1]], sz = (p: V): [number, number] => [p[2], p[1]];
    const put = (q: V[], f: (p: V) => [number, number]) => this.quad(q[0], q[1], q[2], q[3], q.map(f));
    put([T[3], T[2], T[1], T[0]], flat);
    put([B[0], B[1], B[2], B[3]], flat);
    put([B[1], B[0], T[0], T[1]], sx);
    put([B[3], B[2], T[2], T[3]], sx);
    put([B[2], B[1], T[1], T[2]], sz);
    put([B[0], B[3], T[3], T[0]], sz);
  }

  box(cx: number, cy: number, cz: number, w: number, h: number, d: number): void {
    const y1 = cy + h / 2, y0 = cy - h / 2;
    this.prism(cx - w / 2, cx + w / 2, cz - d / 2, cz + d / 2, [y1, y1, y1, y1], [y0, y0, y0, y0]);
  }

  /** Vertical tapered cylinder. */
  cylinder(cx: number, y0: number, y1: number, cz: number, r0: number, r1: number, n = 14, cap = true, phase = 0): void {
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + phase, b = ((i + 1) / n) * Math.PI * 2 + phase;
      const p = (t: number, r: number, y: number): V => [cx + Math.cos(t) * r, y, cz + Math.sin(t) * r];
      const u0 = (i / n) * Math.PI * 2 * r0, u1 = ((i + 1) / n) * Math.PI * 2 * r0;
      this.quad(p(b, r0, y0), p(a, r0, y0), p(a, r1, y1), p(b, r1, y1), [[u1, y0], [u0, y0], [u0, y1], [u1, y1]]);
      if (cap && r0 > 0.01) this.quad([cx, y0, cz], p(a, r0, y0), p(b, r0, y0), [cx, y0, cz]);
      if (cap && r1 > 0.01) this.quad([cx, y1, cz], p(b, r1, y1), p(a, r1, y1), [cx, y1, cz]);
    }
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}
