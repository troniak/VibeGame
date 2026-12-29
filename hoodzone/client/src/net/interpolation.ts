/**
 * Snapshot interpolation for remote entities. THREE-free.
 * Render at renderTimeMs = serverNow() - INTERP_DELAY_MS (supplied by the caller).
 */
import type { EntitySnap, Snapshot } from '../../../shared/src/protocol';

export const BUFFER_MS = 1000;
export const MAX_EXTRAPOLATE_MS = 100;
/** Moves larger than this between two snapshots are treated as teleports (no lerp). */
export const TELEPORT_DISTANCE = 25;

interface Frame { tick: number; time: number; entities: Map<string, EntitySnap> }

export function lerpAngle(a: number, b: number, t: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  else if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

function blend(a: EntitySnap, b: EntitySnap, t: number): EntitySnap {
  if (Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) > TELEPORT_DISTANCE) return { ...b };
  const lean = a.leanX || a.leanZ || b.leanX || b.leanZ;
  return {
    ...b,
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
    yaw: lerpAngle(a.yaw, b.yaw, t),
    pitch: a.pitch + (b.pitch - a.pitch) * t,
    ...(lean ? {
      leanX: (a.leanX ?? 0) + ((b.leanX ?? 0) - (a.leanX ?? 0)) * t,
      leanZ: (a.leanZ ?? 0) + ((b.leanZ ?? 0) - (a.leanZ ?? 0)) * t,
    } : null),
  };
}

export class SnapshotBuffer {
  private frames: Frame[] = [];

  get size(): number {
    return this.frames.length;
  }

  get newestTick(): number {
    return this.frames.length ? this.frames[this.frames.length - 1].tick : -1;
  }

  clear(): void {
    this.frames = [];
  }

  push(snap: Snapshot): void {
    const frame: Frame = { tick: snap.tick, time: snap.time, entities: new Map(snap.entities.map((e) => [e.id, e])) };
    const n = this.frames.length;
    if (n && snap.tick <= this.frames[n - 1].tick) {
      // Out of order: insert if it's new, ignore duplicates.
      if (this.frames.some((f) => f.tick === snap.tick)) return;
      const i = this.frames.findIndex((f) => f.tick > snap.tick);
      this.frames.splice(i, 0, frame);
    } else {
      this.frames.push(frame);
    }
    const newest = this.frames[this.frames.length - 1].time;
    while (this.frames.length > 2 && this.frames[0].time < newest - BUFFER_MS) this.frames.shift();
  }

  sample(renderTimeMs: number): { entities: EntitySnap[]; viewTick: number } {
    const f = this.frames;
    if (!f.length) return { entities: [], viewTick: 0 };
    const last = f[f.length - 1];
    if (renderTimeMs <= f[0].time) return { entities: [...f[0].entities.values()].map((e) => ({ ...e })), viewTick: f[0].tick };

    if (renderTimeMs >= last.time) {
      const prev = f.length > 1 ? f[f.length - 2] : null;
      const ahead = Math.min(renderTimeMs - last.time, MAX_EXTRAPOLATE_MS);
      const span = prev ? last.time - prev.time : 0;
      const entities: EntitySnap[] = [];
      for (const e of last.entities.values()) {
        const p = prev?.entities.get(e.id);
        if (!p || span <= 0 || ahead <= 0 || e.life === 'dead') { entities.push({ ...e }); continue; }
        entities.push(blend(p, e, 1 + ahead / span));
      }
      return { entities, viewTick: last.tick };
    }

    let i = 0;
    while (i < f.length - 2 && f[i + 1].time <= renderTimeMs) i++;
    const a = f[i], b = f[i + 1];
    const t = b.time > a.time ? (renderTimeMs - a.time) / (b.time - a.time) : 1;
    const entities: EntitySnap[] = [];
    for (const e of b.entities.values()) {
      const p = a.entities.get(e.id);
      entities.push(p ? blend(p, e, t) : { ...e });
    }
    return { entities, viewTick: Math.floor(a.tick + (b.tick - a.tick) * t) };
  }
}
