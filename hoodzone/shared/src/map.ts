/**
 * Kestrel Isle: HoodZone's original island. Positions are authored for a 1000 m island
 * and scale linearly when the island is configured larger (e.g. 1500 m).
 *
 * World axes: +x is east, +z is south, +y is up. The grid has columns A–H (west→east)
 * and rows 1–8 (north→south).
 */

export type PoiKind = 'urban' | 'military' | 'industrial' | 'coastal' | 'rural';

export interface PoiDef {
  id: string;
  name: string;
  kind: PoiKind;
  /** Centre in metres on a 1000 m island (scaled by size/1000). */
  x: number;
  z: number;
  radius: number;
  /** 0 = sparse loot, 2 = hot drop with the best loot. */
  lootTier: 0 | 1 | 2;
  /** Number of buildings to place. */
  buildings: number;
}

export const POIS: PoiDef[] = [
  { id: 'hollis', name: 'Downtown Hollis', kind: 'urban', x: -187, z: -62, radius: 70, lootTier: 2, buildings: 16 },
  { id: 'neon', name: 'Neon Row', kind: 'urban', x: 210, z: 40, radius: 60, lootTier: 1, buildings: 12 },
  { id: 'redoubt', name: 'Camp Redoubt', kind: 'military', x: -280, z: 170, radius: 60, lootTier: 2, buildings: 9 },
  { id: 'signal', name: 'Signal Ridge', kind: 'military', x: 290, z: -170, radius: 45, lootTier: 2, buildings: 5 },
  { id: 'hawkfield', name: 'Hawkfield Airstrip', kind: 'military', x: 170, z: 300, radius: 70, lootTier: 2, buildings: 7 },
  { id: 'tidewater', name: 'Tidewater Yards', kind: 'industrial', x: 360, z: 40, radius: 45, lootTier: 1, buildings: 8 },
  { id: 'copper', name: 'Copper Locks', kind: 'industrial', x: -95, z: -210, radius: 45, lootTier: 1, buildings: 6 },
  { id: 'smelter', name: 'Smelter Works', kind: 'industrial', x: 150, z: 170, radius: 50, lootTier: 1, buildings: 7 },
  { id: 'granite', name: 'Granite Pit', kind: 'industrial', x: -300, z: -160, radius: 50, lootTier: 0, buildings: 4 },
  { id: 'beacon', name: 'Beacon Rock', kind: 'coastal', x: -120, z: -350, radius: 35, lootTier: 0, buildings: 3 },
  { id: 'orchard', name: 'Orchard Hollow', kind: 'rural', x: -170, z: 150, radius: 45, lootTier: 0, buildings: 5 },
  { id: 'saddleback', name: 'Saddleback Ranch', kind: 'rural', x: -350, z: 20, radius: 40, lootTier: 0, buildings: 4 },
  { id: 'cedar', name: 'Cedar Knoll', kind: 'rural', x: 170, z: -310, radius: 45, lootTier: 1, buildings: 6 },
  { id: 'willow', name: 'Willow Bend', kind: 'rural', x: 70, z: -60, radius: 40, lootTier: 1, buildings: 5 },
  { id: 'gristmill', name: 'Gristmill Creek', kind: 'rural', x: -60, z: 300, radius: 40, lootTier: 0, buildings: 4 },
  { id: 'sunset', name: 'Sunset Cove', kind: 'coastal', x: 270, z: 230, radius: 45, lootTier: 1, buildings: 6 },
];

/** Roads join these POI pairs with straight segments; crossings over the river become bridges. */
export const ROAD_LINKS: [string, string][] = [
  ['hollis', 'willow'], ['willow', 'neon'], ['neon', 'tidewater'], ['neon', 'smelter'],
  ['smelter', 'hawkfield'], ['smelter', 'sunset'], ['hollis', 'copper'], ['copper', 'beacon'],
  ['hollis', 'granite'], ['hollis', 'saddleback'], ['hollis', 'orchard'], ['orchard', 'redoubt'],
  ['orchard', 'gristmill'], ['gristmill', 'hawkfield'], ['willow', 'cedar'], ['cedar', 'signal'],
  ['signal', 'tidewater'], ['copper', 'willow'],
];

/** The river, as points in fractions of the island half-size, from the north coast to the south coast. */
export const RIVER_POINTS: [number, number][] = [
  [0.05, -1.05], [0.0, -0.6], [-0.12, -0.3], [0.02, 0.0], [0.15, 0.25], [0.08, 0.55], [0.2, 1.05],
];

export const GRID_COLUMNS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const;
export const GRID_ROWS = 8;

/**
 * Grid cell label (e.g. "C4") for a world position. Positions off the island clamp to the edge cell;
 * a non-finite coordinate or size returns "—" so the HUD never shows "undefined5".
 */
export function gridLabel(x: number, z: number, size: number): string {
  if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(size) || size <= 0) return '\u2014';
  const half = size / 2, cell = size / GRID_ROWS;
  const c = Math.min(GRID_ROWS - 1, Math.max(0, Math.floor((x + half) / cell)));
  const r = Math.min(GRID_ROWS - 1, Math.max(0, Math.floor((z + half) / cell)));
  return `${GRID_COLUMNS[c]}${r + 1}`;
}
