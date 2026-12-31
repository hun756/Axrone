import type { TerrainDescriptor, TerrainHeightfieldSource } from '../types';
import { validateTerrainDescriptor } from '../types';
import { TerrainError, TerrainErrorCode } from '../errors';
import type { TerrainHeightmap } from '../heightmap/terrain-heightmap';
import type { TerrainMeshRegionPatch } from '../mesh/terrain-mesh-builder';

export interface TerrainHeightfieldRegionUpdate {
    readonly minX: number;
    readonly maxX: number;
    readonly minZ: number;
    readonly maxZ: number;
    readonly updatedSamples: number;
}

/**
 * Produces a heightfield collider source matching the terrain mesh layout:
 * heights stay normalized while `scaleY` carries the world height, and
 * `scaleX`/`scaleZ` describe the world-space cell size, mirroring the
 * physics-3d heightfield local-vertex convention (origin-centered grid).
 *
 * When `holeMask` is provided, carved cells are copied onto `source.holes`
 * so collision queries (`sampleTerrainCollisionHeight`, `isTerrainHeightfieldCellSolid`)
 * allow characters and bodies to pass cleanly through caves and tunnels.
 */
export const createTerrainHeightfieldSource = (
    heightmap: TerrainHeightmap,
    descriptor: TerrainDescriptor,
    holeMask?: Uint8Array | null
): TerrainHeightfieldSource => {
    validateTerrainDescriptor(descriptor);

    const resolution = descriptor.resolution;
    if (heightmap.resolution !== resolution) {
        throw new TerrainError(
            `Heightmap resolution ${heightmap.resolution} does not match descriptor resolution ${resolution}.`,
            TerrainErrorCode.HEIGHTMAP_SIZE_MISMATCH,
            { heightmapResolution: heightmap.resolution, descriptorResolution: resolution }
        );
    }

    const expectedCells = (resolution - 1) * (resolution - 1);
    let holesCopy: Uint8Array | null = null;
    if (holeMask) {
        if (holeMask.length !== expectedCells) {
            throw new TerrainError(
                `Hole mask length ${holeMask.length} does not match resolution ${resolution} (expected ${expectedCells}).`,
                TerrainErrorCode.VALIDATION_FAILED,
                { expectedCells, actualCells: holeMask.length }
            );
        }
        holesCopy = new Uint8Array(holeMask);
    }

    return Object.freeze({
        heights: new Float32Array(heightmap.heights),
        width: resolution,
        depth: resolution,
        scaleX: descriptor.width / (resolution - 1),
        scaleY: descriptor.maxHeight,
        scaleZ: descriptor.length / (resolution - 1),
        holes: holesCopy,
    });
};

/** Returns `false` if `(cellX, cellZ)` is carved as a terrain hole. */
export const isTerrainHeightfieldCellSolid = (
    source: TerrainHeightfieldSource,
    cellX: number,
    cellZ: number
): boolean => {
    const cellsX = source.width - 1;
    const cellsZ = source.depth - 1;
    if (cellX < 0 || cellZ < 0 || cellX >= cellsX || cellZ >= cellsZ) {
        return false;
    }
    if (!source.holes) {
        return true;
    }
    return source.holes[cellZ * cellsX + cellX] === 0;
};

/**
 * Samples the world-space collision Y height at terrain-local `(localX, localZ)`.
 * Returns `null` when outside the footprint OR when the containing cell is a carved hole.
 */
export const sampleTerrainCollisionHeight = (
    source: TerrainHeightfieldSource,
    localX: number,
    localZ: number
): number | null => {
    const cellsX = source.width - 1;
    const cellsZ = source.depth - 1;
    const worldWidth = cellsX * source.scaleX;
    const worldLength = cellsZ * source.scaleZ;

    const fx = (localX + worldWidth * 0.5) / source.scaleX;
    const fz = (localZ + worldLength * 0.5) / source.scaleZ;
    if (fx < 0 || fz < 0 || fx > cellsX || fz > cellsZ) {
        return null;
    }

    const cellX = Math.min(cellsX - 1, Math.floor(fx));
    const cellZ = Math.min(cellsZ - 1, Math.floor(fz));
    if (source.holes && source.holes[cellZ * cellsX + cellX] !== 0) {
        return null;
    }

    const x0 = cellX;
    const z0 = cellZ;
    const x1 = Math.min(cellsX, x0 + 1);
    const z1 = Math.min(cellsZ, z0 + 1);
    const tx = fx - x0;
    const tz = fz - z0;

    const w = source.width;
    const h00 = source.heights[z0 * w + x0]!;
    const h10 = source.heights[z0 * w + x1]!;
    const h01 = source.heights[z1 * w + x0]!;
    const h11 = source.heights[z1 * w + x1]!;

    // Exact triangle-diagonal barycentric height matching CCW terrain mesh triangulation
    let h: number;
    if (tx + tz <= 1) {
        h = h00 + (h10 - h00) * tx + (h01 - h00) * tz;
    } else {
        h = h11 + (h01 - h11) * (1 - tx) + (h10 - h11) * (1 - tz);
    }
    return h * source.scaleY;
};

/**
 * Incrementally synchronizes only the modified height & hole samples into an
 * existing `TerrainHeightfieldSource` in place (zero heap allocation).
 */
export const updateTerrainHeightfieldRegion = (
    source: TerrainHeightfieldSource,
    heights: ArrayLike<number>,
    descriptor: TerrainDescriptor,
    patch: TerrainMeshRegionPatch,
    holeMask?: Uint8Array | null
): TerrainHeightfieldRegionUpdate => {
    validateTerrainDescriptor(descriptor);
    const n = descriptor.resolution;
    if (source.width !== n || source.depth !== n || heights.length !== n * n) {
        throw new TerrainError(
            `Heightfield region update mismatch for resolution ${n}.`,
            TerrainErrorCode.HEIGHTMAP_SIZE_MISMATCH
        );
    }

    const last = n - 1;
    let x0: number;
    let x1: number;
    let z0: number;
    let z1: number;
    if ('radius' in patch) {
        const cx = (patch.localX + descriptor.width * 0.5) / source.scaleX;
        const cz = (patch.localZ + descriptor.length * 0.5) / source.scaleZ;
        x0 = Math.max(0, Math.floor(cx - patch.radius / source.scaleX));
        x1 = Math.min(last, Math.ceil(cx + patch.radius / source.scaleX));
        z0 = Math.max(0, Math.floor(cz - patch.radius / source.scaleZ));
        z1 = Math.min(last, Math.ceil(cz + patch.radius / source.scaleZ));
    } else {
        x0 = Math.max(0, Math.floor(patch.minX));
        x1 = Math.min(last, Math.ceil(patch.maxX));
        z0 = Math.max(0, Math.floor(patch.minZ));
        z1 = Math.min(last, Math.ceil(patch.maxZ));
    }

    let updated = 0;
    for (let z = z0; z <= z1; z += 1) {
        const row = z * n;
        for (let x = x0; x <= x1; x += 1) {
            source.heights[row + x] = heights[row + x]!;
            updated += 1;
        }
    }

    if (holeMask && source.holes && holeMask.length === source.holes.length) {
        const cx1 = Math.min(last - 1, x1);
        const cz1 = Math.min(last - 1, z1);
        for (let z = z0; z <= cz1; z += 1) {
            const row = z * last;
            for (let x = x0; x <= cx1; x += 1) {
                source.holes[row + x] = holeMask[row + x]!;
            }
        }
    }

    return Object.freeze({ minX: x0, maxX: x1, minZ: z0, maxZ: z1, updatedSamples: updated });
};
