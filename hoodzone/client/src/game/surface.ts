/** What a foot or a bullet touches: picks footstep sounds, casing clinks and impact effects. */
import type { Island } from '../../../shared/src/island';
import type { PropColliders, PropKind } from '../../../shared/src/colliders';
import { islandSolids, solidTopAt, type SolidMat } from '../../../shared/src/solids';
import { groundWeights } from '../world/terrain';

export type Surface = 'grass' | 'dirt' | 'concrete' | 'wood' | 'metal' | 'water';

const SOLID_SURFACE: Record<SolidMat, Surface> = {
  brick: 'concrete', plaster: 'concrete', concrete: 'concrete', formwork: 'concrete', tile: 'concrete', roof: 'concrete',
  shingle: 'wood', siding: 'wood', log: 'wood', plank: 'wood', trim: 'wood', furniture: 'wood',
  corrugated: 'metal', metal: 'metal', glass: 'concrete', frosted: 'concrete', earth: 'dirt', sandbag: 'dirt',
};
export const solidSurface = (mat: SolidMat): Surface => SOLID_SURFACE[mat];

const PROP_SURFACE: Record<PropKind, Surface> = { tree: 'wood', rock: 'concrete', crate: 'wood', cache: 'metal', box: 'metal' };

/** Bare ground (terrain, roads, bridge decks). Islands without `structures` are concrete arenas. */
export function groundSurface(island: Island, x: number, z: number): Surface {
  if (!island.structures) return 'concrete';
  for (const b of island.bridges) {
    const dx = x - b.x, dz = z - b.z;
    if (Math.abs(dx * b.dirX + dz * b.dirZ) < b.length / 2 && Math.abs(dz * b.dirX - dx * b.dirZ) < b.width / 2) return 'concrete';
  }
  for (const r of island.roads) {
    const ax = r.b.x - r.a.x, az = r.b.z - r.a.z, len2 = ax * ax + az * az || 1;
    const t = Math.min(1, Math.max(0, ((x - r.a.x) * ax + (z - r.a.z) * az) / len2));
    if (Math.hypot(x - r.a.x - ax * t, z - r.a.z - az * t) < r.width / 2) return 'concrete';
  }
  const y = island.heightAt(x, z);
  if (y < -0.05) return 'water';
  const w = groundWeights(island, x, z, y);
  if (w.slab + w.cliff > 0.5) return 'concrete';
  return w.dirt + w.sand > w.grass ? 'dirt' : 'grass';
}

/** Height and material of whatever is underfoot at (x, y, z). */
export function floorAt(island: Island, props: PropColliders | null, x: number, y: number, z: number): { y: number; surface: Surface } {
  const ground = (island.groundAt ?? island.heightAt)(x, z);
  const solid = islandSolids(island).standingOn(x, z, y + 0.4);
  const solidY = solid ? solidTopAt(solid, x, z) : -Infinity;
  const propY = props ? props.topAt(x, z, y + 0.4) : -Infinity;
  if (propY > solidY && propY > ground) return { y: propY, surface: 'metal' };
  if (solid && solidY >= ground - 0.02) return { y: solidY, surface: solidSurface(solid.mat) };
  return { y: ground, surface: groundSurface(island, x, z) };
}

/** Material a shot travelling along `d` hit at `p`. */
export function shotSurface(
  island: Island, props: PropColliders | null, p: { x: number; y: number; z: number }, d: { x: number; y: number; z: number },
): Surface {
  const from = { x: p.x - d.x * 0.3, y: p.y - d.y * 0.3, z: p.z - d.z * 0.3 };
  const solids = islandSolids(island);
  if (solids.raycast(from, d, 0.6) !== null && solids.lastHit) return solidSurface(solids.lastHit.mat);
  if (props && props.raycast(from, d, 0.6) !== null && props.lastHitKind) return PROP_SURFACE[props.lastHitKind];
  if (p.y < 0.1 && island.heightAt(p.x, p.z) < 0) return 'water';
  return groundSurface(island, p.x, p.z);
}
