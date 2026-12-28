import { EPSILON } from '@axrone/numeric';
import { TerrainError, TerrainErrorCode } from '../errors';
import type { TerrainHeightmap } from '../heightmap/terrain-heightmap';
import type { TerrainDescriptor } from '../types';
import { validateTerrainDescriptor } from '../types';

/**
 * Axrone `FieldTiles` — chunked LOD geometry and budgeted streaming residency
 * for web terrains.
 *
 * Key optimizations:
 * 1. **Shared Index Buffers:** Every tile at the same `(tileSegments, lodLevel)`
 *    reuses a single immutable index buffer in VRAM.
 * 2. **Seam-Free Normals:** Normals are evaluated from global heightmap
 *    coordinates across tile borders, preventing lighting seams between tiles.
 * 3. **Budgeted Nearest-First Residency:** `FieldTileStreamingGovernor` selects
 *    desired tiles around a focus point, assigns LODs by Chebyshev distance,
 *    and enforces strict per-frame commit/rebuild/evict budgets to eliminate
 *    frame spikes on 60/120 Hz web displays.
 */
export type FieldTileLod = 0 | 1 | 2;

export interface FieldTileCoord {
    readonly tileX: number;
    readonly tileZ: number;
}

export interface FieldTileOperation {
    readonly kind: 'commit' | 'rebuild' | 'evict';
    readonly coord: FieldTileCoord;
    readonly lod: FieldTileLod;
    readonly distanceSq: number;
}

export interface FieldTileStreamingOptions {
    /** World-space width/length of one square tile. */
    readonly tileSpan: number;
    /** Square view radius measured in tiles around the focus point. */
    readonly viewRadiusTiles: number;
    /** Chebyshev distance that remains at LOD0. */
    readonly lod0Radius: number;
    /** Chebyshev distance that remains at LOD1 (beyond becomes LOD2). */
    readonly lod1Radius: number;
    /** Maximum newly committed tiles per update. */
    readonly maxCommitsPerUpdate: number;
    /** Maximum LOD-rebuilt tiles per update. */
    readonly maxRebuildsPerUpdate: number;
    /** Maximum evicted tiles per update. */
    readonly maxEvictsPerUpdate: number;
}

export interface FieldTileStreamingResult {
    readonly committed: readonly FieldTileOperation[];
    readonly rebuilt: readonly FieldTileOperation[];
    readonly evicted: readonly FieldTileOperation[];
    readonly activeCount: number;
}

export interface FieldTileVertexData {
    readonly positions: Float32Array;
    readonly normals: Float32Array;
    readonly uvs: Float32Array;
    readonly vertexCount: number;
    readonly lod: FieldTileLod;
    readonly tileVerticesPerSide: number;
}

const SHARED_INDEX_CACHE = new Map<string, Uint16Array | Uint32Array>();

/** Canonical string key for a tile coordinate. */
export const createFieldTileKey = (coord: FieldTileCoord): string =>
    `${coord.tileX}:${coord.tileZ}`;

/** Returns the grid stride for a given LOD level (`0→1`, `1→2`, `2→4`). */
export const getFieldTileLodStride = (lod: FieldTileLod): number => 1 << lod;

/** Validates a LOD level. */
export const isFieldTileLod = (value: number): value is FieldTileLod =>
    value === 0 || value === 1 || value === 2;

/**
 * Returns a cached, immutable shared index buffer for any tile with the given
 * base segment count (power of two, e.g. `16`, `32`, `64`) and LOD level.
 */
export const getSharedFieldTileIndices = (
    tileSegments: number,
    lod: FieldTileLod
): Uint16Array | Uint32Array => {
    if (!Number.isInteger(tileSegments) || tileSegments < 4 || tileSegments % 4 !== 0) {
        throw new TerrainError(
            `Invalid tileSegments: ${tileSegments}. Expected a positive multiple of 4.`,
            TerrainErrorCode.VALIDATION_FAILED,
            { tileSegments }
        );
    }

    if (!isFieldTileLod(lod)) {
        throw new TerrainError(
            `Invalid field tile LOD: ${lod}. Expected 0, 1, or 2.`,
            TerrainErrorCode.VALIDATION_FAILED,
            { lod }
        );
    }

    const cacheKey = `${tileSegments}:${lod}`;
    const cached = SHARED_INDEX_CACHE.get(cacheKey);
    if (cached) {
        return cached;
    }

    const stride = getFieldTileLodStride(lod);
    const cellsPerSide = tileSegments / stride;
    const vertsPerSide = cellsPerSide + 1;
    const vertexCount = vertsPerSide * vertsPerSide;
    const triangleCount = cellsPerSide * cellsPerSide * 2;
    const indices: Uint16Array | Uint32Array =
        vertexCount <= 65536
            ? new Uint16Array(triangleCount * 3)
            : new Uint32Array(triangleCount * 3);

    let offset = 0;
    for (let z = 0; z < cellsPerSide; z += 1) {
        for (let x = 0; x < cellsPerSide; x += 1) {
            const topLeft = z * vertsPerSide + x;
            const topRight = topLeft + 1;
            const bottomLeft = topLeft + vertsPerSide;
            const bottomRight = bottomLeft + 1;

            indices[offset] = topLeft;
            indices[offset + 1] = bottomLeft;
            indices[offset + 2] = topRight;
            indices[offset + 3] = topRight;
            indices[offset + 4] = bottomLeft;
            indices[offset + 5] = bottomRight;
            offset += 6;
        }
    }

    SHARED_INDEX_CACHE.set(cacheKey, indices);
    return indices;
};

/**
 * Builds vertex attributes for one tile inside a global heightmap using
 * global-coordinate central differences so neighboring tiles share identical
 * boundary normals.
 */
export const buildFieldTileVertices = (
    heightmap: TerrainHeightmap,
    descriptor: TerrainDescriptor,
    options: {
        readonly originCellX: number;
        readonly originCellZ: number;
        readonly tileSegments: number;
        readonly lod: FieldTileLod;
    }
): FieldTileVertexData => {
    validateTerrainDescriptor(descriptor);
    const { originCellX, originCellZ, tileSegments, lod } = options;
    const stride = getFieldTileLodStride(lod);
    const cellsPerSide = tileSegments / stride;
    const vertsPerSide = cellsPerSide + 1;
    const vertexCount = vertsPerSide * vertsPerSide;

    const resolution = descriptor.resolution;
    const lastIndex = resolution - 1;
    const heights = heightmap.heights;
    const stepX = descriptor.width / lastIndex;
    const stepZ = descriptor.length / lastIndex;

    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);

    const clampIndex = (idx: number): number =>
        idx < 0 ? 0 : idx > lastIndex ? lastIndex : idx;

    let outIndex = 0;
    for (let localZ = 0; localZ <= cellsPerSide; localZ += 1) {
        const gridZ = clampIndex(originCellZ + localZ * stride);
        const v = gridZ / lastIndex;
        const worldZ = (v - 0.5) * descriptor.length;

        for (let localX = 0; localX <= cellsPerSide; localX += 1) {
            const gridX = clampIndex(originCellX + localX * stride);
            const u = gridX / lastIndex;
            const worldX = (u - 0.5) * descriptor.width;
            const height = heights[gridZ * resolution + gridX]!;

            const posOffset = outIndex * 3;
            positions[posOffset] = worldX;
            positions[posOffset + 1] = height * descriptor.maxHeight;
            positions[posOffset + 2] = worldZ;

            uvs[outIndex * 2] = u;
            uvs[outIndex * 2 + 1] = v;

            // Global central differences guarantee matching seam normals across tiles.
            const leftX = clampIndex(gridX - 1);
            const rightX = clampIndex(gridX + 1);
            const nearZ = clampIndex(gridZ - 1);
            const farZ = clampIndex(gridZ + 1);

            const slopeX =
                ((heights[gridZ * resolution + rightX]! - heights[gridZ * resolution + leftX]!) *
                    descriptor.maxHeight) /
                (Math.max(rightX - leftX, 1) * stepX);
            const slopeZ =
                ((heights[farZ * resolution + gridX]! - heights[nearZ * resolution + gridX]!) *
                    descriptor.maxHeight) /
                (Math.max(farZ - nearZ, 1) * stepZ);

            const invLen =
                1 / Math.max(Math.sqrt(slopeX * slopeX + 1 + slopeZ * slopeZ), EPSILON);
            normals[posOffset] = -slopeX * invLen;
            normals[posOffset + 1] = invLen;
            normals[posOffset + 2] = -slopeZ * invLen;

            outIndex += 1;
        }
    }

    return Object.freeze({
        positions,
        normals,
        uvs,
        vertexCount,
        lod,
        tileVerticesPerSide: vertsPerSide,
    });
};

/** Validates streaming residency options. */
export const validateFieldTileStreamingOptions = (options: FieldTileStreamingOptions): void => {
    if (!Number.isFinite(options.tileSpan) || options.tileSpan <= 0) {
        throw new TerrainError(
            `Invalid tileSpan: ${options.tileSpan}.`,
            TerrainErrorCode.INVALID_DIMENSIONS
        );
    }

    if (
        options.viewRadiusTiles < 0 ||
        options.lod0Radius < 0 ||
        options.lod1Radius < 0
    ) {
        throw new TerrainError(
            'Field tile streaming radii must not be negative.',
            TerrainErrorCode.VALIDATION_FAILED
        );
    }

    if (
        options.lod0Radius > options.lod1Radius ||
        options.lod1Radius > options.viewRadiusTiles
    ) {
        throw new TerrainError(
            'Field tile streaming radii must satisfy lod0 <= lod1 <= view.',
            TerrainErrorCode.VALIDATION_FAILED
        );
    }

    if (
        options.maxCommitsPerUpdate <= 0 ||
        options.maxRebuildsPerUpdate <= 0 ||
        options.maxEvictsPerUpdate <= 0
    ) {
        throw new TerrainError(
            'Field tile streaming budgets must be positive.',
            TerrainErrorCode.VALIDATION_FAILED
        );
    }
};

/**
 * Deterministic, frame-budgeted residency loop for `FieldTiles`.
 * Matches the semantics of native `SceneTerrainStreamingRuntime` while sorting
 * commits and rebuilds nearest-first so tiles closest to the camera load first.
 */
export class FieldTileStreamingGovernor {
    private readonly _options: FieldTileStreamingOptions;
    private readonly _active = new Map<string, { coord: FieldTileCoord; lod: FieldTileLod }>();

    constructor(options: FieldTileStreamingOptions) {
        validateFieldTileStreamingOptions(options);
        this._options = Object.freeze({ ...options });
    }

    get activeCount(): number {
        return this._active.size;
    }

    /** Advances residency around a world-space camera/player focus `(x, z)`. */
    update(focusX: number, focusZ: number): FieldTileStreamingResult {
        const span = this._options.tileSpan;
        const centerX = Math.floor(focusX / span);
        const centerZ = Math.floor(focusZ / span);
        const radius = this._options.viewRadiusTiles;

        const desired = new Map<string, { coord: FieldTileCoord; lod: FieldTileLod; distSq: number }>();
        for (let dz = -radius; dz <= radius; dz += 1) {
            for (let dx = -radius; dx <= radius; dx += 1) {
                const distance = Math.max(Math.abs(dx), Math.abs(dz));
                const lod: FieldTileLod =
                    distance <= this._options.lod0Radius
                        ? 0
                        : distance <= this._options.lod1Radius
                            ? 1
                            : 2;
                const coord: FieldTileCoord = { tileX: centerX + dx, tileZ: centerZ + dz };
                desired.set(createFieldTileKey(coord), {
                    coord,
                    lod,
                    distSq: dx * dx + dz * dz,
                });
            }
        }

        const evicted: FieldTileOperation[] = [];
        for (const [key, entry] of [...this._active]) {
            if (evicted.length >= this._options.maxEvictsPerUpdate) break;
            if (!desired.has(key)) {
                this._active.delete(key);
                evicted.push({
                    kind: 'evict',
                    coord: entry.coord,
                    lod: entry.lod,
                    distanceSq: Infinity,
                });
            }
        }

        const pendingCommits: FieldTileOperation[] = [];
        const pendingRebuilds: FieldTileOperation[] = [];
        for (const [key, target] of desired) {
            const existing = this._active.get(key);
            if (!existing) {
                pendingCommits.push({
                    kind: 'commit',
                    coord: target.coord,
                    lod: target.lod,
                    distanceSq: target.distSq,
                });
            } else if (existing.lod !== target.lod) {
                pendingRebuilds.push({
                    kind: 'rebuild',
                    coord: target.coord,
                    lod: target.lod,
                    distanceSq: target.distSq,
                });
            }
        }

        // Nearest-first priority eliminates distant tiles blocking close detail.
        pendingCommits.sort((a, b) => a.distanceSq - b.distanceSq);
        pendingRebuilds.sort((a, b) => a.distanceSq - b.distanceSq);

        const committed = pendingCommits.slice(0, this._options.maxCommitsPerUpdate);
        for (const op of committed) {
            this._active.set(createFieldTileKey(op.coord), { coord: op.coord, lod: op.lod });
        }

        const rebuilt = pendingRebuilds.slice(0, this._options.maxRebuildsPerUpdate);
        for (const op of rebuilt) {
            this._active.set(createFieldTileKey(op.coord), { coord: op.coord, lod: op.lod });
        }

        return Object.freeze({
            committed: Object.freeze(committed),
            rebuilt: Object.freeze(rebuilt),
            evicted: Object.freeze(evicted),
            activeCount: this._active.size,
        });
    }

    /** Clears all tracked tile state. */
    reset(): void {
        this._active.clear();
    }
}
