/**
 * Phase 2 ground spawns (the plane drop is Phase 3): each team at a distinct, spread-out POI, on land and
 * outside buildings (like pickSpawn in client/src/main.ts), with teammates about 3 m apart.
 */
import type { Island, Poi } from '../../../shared/src/island';

export interface SpawnPoint { x: number; z: number; yaw: number }

const insideBuilding = (island: Island, x: number, z: number) =>
  island.buildings.some(b => Math.abs(x - b.x) < b.w / 2 + 1.5 && Math.abs(z - b.z) < b.d / 2 + 1.5);

const okSpot = (island: Island, x: number, z: number) =>
  Math.abs(x) < island.half - 2 && Math.abs(z) < island.half - 2 && island.isLand(x, z) && !insideBuilding(island, x, z);

/** POIs ordered by farthest-point sampling from a random first pick, so the first N are well spread. */
export function spreadPois(island: Island, rng: () => number): Poi[] {
  const left = island.pois.slice();
  if (left.length === 0) return [];
  const order = [left.splice(Math.floor(rng() * left.length), 1)[0]];
  while (left.length) {
    let best = 0, bestD = -1;
    for (let i = 0; i < left.length; i++) {
      let d = Infinity;
      for (const p of order) d = Math.min(d, Math.hypot(p.x - left[i].x, p.z - left[i].z));
      if (d > bestD) { bestD = d; best = i; }
    }
    order.push(left.splice(best, 1)[0]);
  }
  return order;
}

function spotAt(island: Island, poi: Poi, angle: number, rng: () => number): { x: number; z: number } {
  for (let i = 0; i < 12; i++) {
    const r = poi.radius * (0.5 + rng() * 0.4);
    const x = poi.x + Math.cos(angle + i * 0.5) * r, z = poi.z + Math.sin(angle + i * 0.5) * r;
    if (okSpot(island, x, z)) return { x, z };
  }
  return { x: poi.x, z: poi.z };
}

/**
 * One spawn per member for each team. teamSizes[i] = members in team i (in the caller's order).
 * Teams beyond the POI count share POIs at different angles around them.
 */
export function pickTeamSpawns(island: Island, teamSizes: number[], rng: () => number): SpawnPoint[][] {
  const pois = spreadPois(island, rng);
  const n = Math.max(1, pois.length);
  const rounds = Math.ceil(teamSizes.length / n);
  const baseAngle = pois.map(() => rng() * Math.PI * 2);
  return teamSizes.map((size, t) => {
    const poiIndex = t % n, round = Math.floor(t / n);
    const poi = pois[poiIndex];
    const angle = (baseAngle[poiIndex] ?? 0) + (round * Math.PI * 2) / Math.max(1, rounds);
    const lead = poi ? spotAt(island, poi, angle, rng) : { x: 0, z: 0 };
    // Face the POI centre.
    const yaw = poi ? Math.atan2(poi.x - lead.x, -(poi.z - lead.z)) : 0;
    const out: SpawnPoint[] = [{ ...lead, yaw }];
    for (let m = 1; m < size; m++) {
      let placed: { x: number; z: number } | null = null;
      for (let k = 0; k < 8 && !placed; k++) {
        const a = angle + Math.PI / 2 + (k * Math.PI) / 4;
        const d = 3 * m;
        const x = lead.x + Math.cos(a) * d, z = lead.z + Math.sin(a) * d;
        if (okSpot(island, x, z)) placed = { x, z };
      }
      out.push({ ...(placed ?? { x: lead.x + 0.5 * m, z: lead.z }), yaw });
    }
    return out;
  });
}
