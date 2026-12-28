import { Box3, Vector3 } from 'three';

/**
 * Shared architectural dimensions (in metres) for the explorable pool.
 * Visual meshes, PBF fluid colliders, initial fluid fill, and player
 * ground/collision queries all read from these exact constants.
 */
export const POOL = {
  /** Half-width along X (interior width = 3.6 m). */
  halfX: 1.8,
  /** Half-depth along Z (interior depth = 2.8 m). */
  halfZ: 1.4,
  /** Pool floor elevation. */
  floorY: 0.0,
  /** Initial water surface elevation. */
  waterLevel: 0.72,
  /** Surrounding courtyard deck elevation. */
  deckY: 0.96,
  /** Coping rim height above deck. */
  copingHeight: 0.035,
  /** Courtyard outer walkable half-extents. */
  deckHalfX: 5.0,
  deckHalfZ: 4.3,
} as const;

export interface BoxRegion {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/**
 * Three wide submerged pool steps descending along +X from the -X edge
 * so the player can walk naturally from the deck into shallow and deep water.
 */
export const POOL_STEPS: readonly BoxRegion[] = [
  // Top step: ankle-deep
  { minX: -POOL.halfX, maxX: -1.42, minY: 0.0, maxY: 0.68, minZ: -POOL.halfZ, maxZ: POOL.halfZ },
  // Middle step: knee-deep
  { minX: -1.42, maxX: -1.04, minY: 0.0, maxY: 0.44, minZ: -POOL.halfZ, maxZ: POOL.halfZ },
  // Bottom step: waist-deep
  { minX: -1.04, maxX: -0.68, minY: 0.0, maxY: 0.22, minZ: -POOL.halfZ, maxZ: POOL.halfZ },
];

/**
 * Walkable elevated platforms on the deck (diving platform & approach step)
 * so the player can climb up and cannonball into the deep end.
 */
export const WALKABLE_PLATFORMS: readonly BoxRegion[] = [
  // Approach step onto diving board
  { minX: 2.65, maxX: 3.15, minY: POOL.deckY, maxY: 1.18, minZ: -0.45, maxZ: 0.45 },
  // Diving springboard overhanging the +X deep end
  { minX: 1.32, maxX: 2.75, minY: 1.32, maxY: 1.40, minZ: -0.32, maxZ: 0.32 },
];

/**
 * Solid decorative deck furniture the player smoothly slides around.
 */
export const DECK_OBSTACLES: readonly BoxRegion[] = [
  // Sun lounger 1 (-Z side, left)
  { minX: -1.55, maxX: -0.25, minY: POOL.deckY, maxY: 1.45, minZ: -3.25, maxZ: -2.42 },
  // Sun lounger 2 (-Z side, right)
  { minX: 0.35, maxX: 1.65, minY: POOL.deckY, maxY: 1.45, minZ: -3.25, maxZ: -2.42 },
  // Side table between loungers
  { minX: -0.18, maxX: 0.28, minY: POOL.deckY, maxY: 1.42, minZ: -3.02, maxZ: -2.56 },
  // Corner planters
  { minX: -4.85, maxX: -3.95, minY: POOL.deckY, maxY: 1.6, minZ: -4.15, maxZ: -3.25 },
  { minX: 3.95, maxX: 4.85, minY: POOL.deckY, maxY: 1.6, minZ: -4.15, maxZ: -3.25 },
  { minX: -4.85, maxX: -3.95, minY: POOL.deckY, maxY: 1.6, minZ: 3.25, maxZ: 4.15 },
  { minX: 3.95, maxX: 4.85, minY: POOL.deckY, maxY: 1.6, minZ: 3.25, maxZ: 4.15 },
];

/** Bounds for FluidSurfaceRenderer's 3D voxel field (includes splash headroom). */
export const FLUID_BOUNDS = new Box3(
  new Vector3(-POOL.halfX - 0.05, -0.04, -POOL.halfZ - 0.05),
  new Vector3(POOL.halfX + 0.05, 2.05, POOL.halfZ + 0.05),
);

/** Returns true if (x, z) lies strictly inside the sunken pool opening. */
export function isInsidePoolXZ(x: number, z: number, margin = 0): boolean {
  return Math.abs(x) < POOL.halfX - margin && Math.abs(z) < POOL.halfZ - margin;
}

/**
 * Computes the walkable floor height below a player at (x, z, currentY).
 * Handles deck, pool floor, submerged steps, and elevated diving board
 * without letting feet hang inside vertical walls or step risers.
 */
export function sampleFloorHeight(x: number, z: number, currentY: number, radius: number): number {
  const insideBasin = Math.abs(x) < POOL.halfX && Math.abs(z) < POOL.halfZ;
  let ground: number = insideBasin ? POOL.floorY : POOL.deckY;

  // Inside the sunken basin, check submerged pool steps using exact footprint
  if (insideBasin) {
    for (const step of POOL_STEPS) {
      if (
        x >= step.minX - 0.02 &&
        x <= step.maxX + radius * 0.25 &&
        z >= step.minZ &&
        z <= step.maxZ
      ) {
        if (currentY + 0.30 >= step.maxY) {
          ground = Math.max(ground, step.maxY);
        }
      }
    }
  }

  // Check elevated walkable platforms (diving board & approach step)
  for (const plat of WALKABLE_PLATFORMS) {
    if (
      x + radius * 0.35 >= plat.minX &&
      x - radius * 0.35 <= plat.maxX &&
      z + radius * 0.35 >= plat.minZ &&
      z - radius * 0.35 <= plat.maxZ
    ) {
      if (currentY + 0.28 >= plat.maxY) {
        ground = Math.max(ground, plat.maxY);
      }
    }
  }

  return ground;
}

/** Returns true if point (x, y, z) is inside any static pool step (with margin). */
export function isInsidePoolStep(x: number, y: number, z: number, margin = 0): boolean {
  for (const s of POOL_STEPS) {
    if (
      x >= s.minX - margin &&
      x <= s.maxX + margin &&
      y >= s.minY - margin &&
      y <= s.maxY + margin &&
      z >= s.minZ - margin &&
      z <= s.maxZ + margin
    ) {
      return true;
    }
  }
  return false;
}
