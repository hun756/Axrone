import { TerrainError, TerrainErrorCode } from '../errors';
import type { TerrainHeightmap } from '../heightmap/terrain-heightmap';
import type {
    TerrainDescriptor,
    TerrainFoliageInstance,
    TerrainFoliageLayer,
    TerrainSplatResolution,
} from '../types';
import {
    TERRAIN_FOLIAGE_CANDIDATES_PER_TEXEL,
    validateTerrainDescriptor,
    validateTerrainFoliageLayers,
} from '../types';
import { sampleTerrainFoliageDensity } from './terrain-foliage-density';
import { buildTerrainFoliageInstanceMatrices } from './terrain-foliage-mesh';
import { TERRAIN_MAX_FOLIAGE_INSTANCES } from './terrain-foliage-scatter';

/**
 * Tile-hashed spatial biome & foliage field for real-time authoring and
 * distance/frustum-culled rendering.
 *
 * Unlike linear full-terrain scattering (which couples every candidate to a
 * single global PRNG stream), `TerrainBiomeField` partitions the terrain into
 * `tilesPerSide × tilesPerSide` independent spatial tiles. Each tile derives
 * its own deterministic 32-bit hash stream from `(seed, tileX, tileZ)`:
 *
 * - Editing heightmap or foliage density invalidates **only overlapping tiles**
 *   (`O(touchedTiles)` instead of `O(totalCandidates)`).
 * - Untouched tiles keep their frozen instance arrays and GPU matrix buffers
 *   with zero reallocation.
 * - Each tile carries a tight world-space AABB and bounding sphere for fast
 *   camera distance culling, 6-plane frustum culling, and continuous LOD
 *   instance-count thinning.
 */
export type TerrainBiomeTileGrid = 4 | 8 | 16;

export interface TerrainBiomeTileBounds {
    readonly minX: number;
    readonly minY: number;
    readonly minZ: number;
    readonly maxX: number;
    readonly maxY: number;
    readonly maxZ: number;
    readonly centerX: number;
    readonly centerY: number;
    readonly centerZ: number;
    readonly radius: number;
}

export interface TerrainBiomeTile {
    readonly tileX: number;
    readonly tileZ: number;
    readonly bounds: TerrainBiomeTileBounds;
    readonly instances: readonly TerrainFoliageInstance[];
    readonly matrices: Float32Array;
}

export interface TerrainBiomeFieldOptions {
    readonly descriptor: TerrainDescriptor;
    readonly layer: TerrainFoliageLayer;
    readonly seed: number;
    /** Number of spatial tiles along each axis (default: `8` → 64 tiles). */
    readonly tilesPerSide?: TerrainBiomeTileGrid;
    /** Matrix memory layout for GPU upload (default: `false` = column-major WebGL). */
    readonly rowMajorMatrices?: boolean;
    /** Optional hard instance cap across all tiles (default: `TERRAIN_MAX_FOLIAGE_INSTANCES`). */
    readonly maxInstances?: number;
}

export interface TerrainBiomeCullPlane {
    readonly nx: number;
    readonly ny: number;
    readonly nz: number;
    readonly d: number;
}

export interface TerrainBiomeQueryOptions {
    readonly cameraX: number;
    readonly cameraY: number;
    readonly cameraZ: number;
    /** Tiles whose bounding sphere is farther than this distance are culled. */
    readonly maxDrawDistance: number;
    /** Distance at which LOD thinning begins (default: `maxDrawDistance * 0.5`). */
    readonly lodFalloffStart?: number;
    /** Minimum retained instance ratio at `maxDrawDistance` in `[0, 1]` (default: `0.15`). */
    readonly minLodRatio?: number;
    /** Optional 6-plane view frustum (`nx*x + ny*y + nz*z + d >= -radius` is visible). */
    readonly frustumPlanes?: readonly TerrainBiomeCullPlane[];
}

export interface TerrainBiomeVisibleBatch {
    readonly tileX: number;
    readonly tileZ: number;
    readonly matrices: Float32Array;
    /** Number of leading instances to draw (may be thinned by distance LOD). */
    readonly drawInstanceCount: number;
    readonly totalInstanceCount: number;
    readonly distance: number;
}

export interface TerrainBiomeSyncStats {
    readonly rebuiltTiles: number;
    readonly totalTiles: number;
    readonly totalInstances: number;
}

const DEFAULT_TILES_PER_SIDE: TerrainBiomeTileGrid = 8;

const isTileGrid = (value: number): value is TerrainBiomeTileGrid =>
    value === 4 || value === 8 || value === 16;

/** Fast, deterministic SplitMix32 hash mixing `(seed, tileX, tileZ)`. */
const hashTileSeed = (seed: number, tileX: number, tileZ: number): number => {
    let h = (seed | 0) ^ Math.imul(tileX + 0x9e3779b9, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= Math.imul(tileZ + 0x7f4a7c15, 0x27d4eb2d);
    h = Math.imul(h ^ (h >>> 15), 0x1b873593);
    return (h ^ (h >>> 16)) >>> 0;
};

/** Inline Mulberry32 PRNG step (zero heap allocation per tile). */
const nextFloat01 = (state: { s: number }): number => {
    state.s = (state.s + 0x6d2b79f5) | 0;
    let t = Math.imul(state.s ^ (state.s >>> 15), 1 | state.s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

interface SurfaceNormalSample {
    readonly normalX: number;
    readonly normalY: number;
    readonly normalZ: number;
    readonly slopeDeg: number;
}

const sampleSurfaceNormal = (
    heightmap: TerrainHeightmap,
    descriptor: TerrainDescriptor,
    u: number,
    v: number
): SurfaceNormalSample => {
    const step = 1 / (heightmap.resolution - 1);
    const left = heightmap.sampleHeight(u - step, v);
    const right = heightmap.sampleHeight(u + step, v);
    const near = heightmap.sampleHeight(u, v - step);
    const far = heightmap.sampleHeight(u, v + step);

    const worldStepX = 2 * step * descriptor.width;
    const worldStepZ = 2 * step * descriptor.length;
    const slopeX = ((right - left) * descriptor.maxHeight) / worldStepX;
    const slopeZ = ((far - near) * descriptor.maxHeight) / worldStepZ;
    const gradientSq = slopeX * slopeX + slopeZ * slopeZ;
    const invLen = 1 / Math.sqrt(gradientSq + 1);
    return {
        normalX: -slopeX * invLen,
        normalY: invLen,
        normalZ: -slopeZ * invLen,
        slopeDeg: (Math.atan(Math.sqrt(gradientSq)) * 180) / Math.PI,
    };
};

export class TerrainBiomeField {
    private readonly _descriptor: TerrainDescriptor;
    private readonly _tilesPerSide: TerrainBiomeTileGrid;
    private readonly _rowMajorMatrices: boolean;
    private readonly _maxInstances: number;
    private readonly _tileCount: number;
    private readonly _tiles: (TerrainBiomeTile | null)[];
    private readonly _dirty: Uint8Array;
    private _layer: TerrainFoliageLayer;
    private _seed: number;
    private _totalInstances = 0;

    constructor(options: TerrainBiomeFieldOptions) {
        validateTerrainDescriptor(options.descriptor);
        validateTerrainFoliageLayers([options.layer]);

        const tilesPerSide = options.tilesPerSide ?? DEFAULT_TILES_PER_SIDE;
        if (!isTileGrid(tilesPerSide)) {
            throw new TerrainError(
                `Invalid tilesPerSide: ${tilesPerSide}. Expected 4, 8, or 16.`,
                TerrainErrorCode.VALIDATION_FAILED,
                { tilesPerSide }
            );
        }

        const maxInstances = options.maxInstances ?? TERRAIN_MAX_FOLIAGE_INSTANCES;
        if (!Number.isInteger(maxInstances) || maxInstances <= 0) {
            throw new TerrainError(
                `Invalid maxInstances: ${maxInstances}. Expected a positive integer.`,
                TerrainErrorCode.VALIDATION_FAILED,
                { maxInstances }
            );
        }

        this._descriptor = { ...options.descriptor };
        this._layer = { ...options.layer };
        this._seed = options.seed | 0;
        this._tilesPerSide = tilesPerSide;
        this._rowMajorMatrices = options.rowMajorMatrices ?? false;
        this._maxInstances = maxInstances;
        this._tileCount = tilesPerSide * tilesPerSide;
        this._tiles = new Array<TerrainBiomeTile | null>(this._tileCount).fill(null);
        this._dirty = new Uint8Array(this._tileCount);
        this._dirty.fill(1);
    }

    get tilesPerSide(): TerrainBiomeTileGrid {
        return this._tilesPerSide;
    }

    get totalInstances(): number {
        return this._totalInstances;
    }

    /** Updates layer parameters or seed, invalidating all tiles if anything changed. */
    configure(layer: TerrainFoliageLayer, seed: number): void {
        validateTerrainFoliageLayers([layer]);
        const nextSeed = seed | 0;
        const prev = this._layer;
        const unchanged =
            nextSeed === this._seed &&
            prev.density === layer.density &&
            prev.minScale === layer.minScale &&
            prev.maxScale === layer.maxScale &&
            prev.alignToNormal === layer.alignToNormal &&
            prev.maxSlopeDeg === layer.maxSlopeDeg;
        if (unchanged) {
            return;
        }
        this._layer = { ...layer };
        this._seed = nextSeed;
        this.invalidateAll();
    }

    /** Marks every tile dirty (e.g. after resolution change or full erosion). */
    invalidateAll(): void {
        this._dirty.fill(1);
    }

    /**
     * Marks only the tiles overlapping a world-space brush circle `(localX, localZ, radius)`
     * plus a 1-cell normal halo dirty.
     */
    invalidateRegion(localX: number, localZ: number, radius: number): number {
        const { width, length, resolution } = this._descriptor;
        const haloX = (2 * width) / Math.max(resolution - 1, 1);
        const haloZ = (2 * length) / Math.max(resolution - 1, 1);
        const rx = Math.max(0, radius) + haloX;
        const rz = Math.max(0, radius) + haloZ;

        const uMin = Math.max(0, (localX - rx) / width + 0.5);
        const uMax = Math.min(1, (localX + rx) / width + 0.5);
        const vMin = Math.max(0, (localZ - rz) / length + 0.5);
        const vMax = Math.min(1, (localZ + rz) / length + 0.5);

        const n = this._tilesPerSide;
        const tx0 = Math.max(0, Math.min(n - 1, Math.floor(uMin * n)));
        const tx1 = Math.max(0, Math.min(n - 1, Math.floor(uMax * n)));
        const tz0 = Math.max(0, Math.min(n - 1, Math.floor(vMin * n)));
        const tz1 = Math.max(0, Math.min(n - 1, Math.floor(vMax * n)));

        let marked = 0;
        for (let tz = tz0; tz <= tz1; tz += 1) {
            const row = tz * n;
            for (let tx = tx0; tx <= tx1; tx += 1) {
                if (this._dirty[row + tx] === 0) {
                    this._dirty[row + tx] = 1;
                }
                marked += 1;
            }
        }
        return marked;
    }

    /** Rebuilds only dirty tiles against the current heightmap and density buffer. */
    sync(
        heightmap: TerrainHeightmap,
        density: Uint8Array,
        densityResolution: TerrainSplatResolution
    ): TerrainBiomeSyncStats {
        if (heightmap.resolution !== this._descriptor.resolution) {
            throw new TerrainError(
                `Heightmap resolution ${heightmap.resolution} does not match biome field descriptor resolution ${this._descriptor.resolution}.`,
                TerrainErrorCode.HEIGHTMAP_SIZE_MISMATCH
            );
        }

        const expectedDensityLen = densityResolution * densityResolution;
        if (density.length !== expectedDensityLen) {
            throw new TerrainError(
                `Density buffer length ${density.length} does not match resolution ${densityResolution}.`,
                TerrainErrorCode.SPLAT_SIZE_MISMATCH
            );
        }

        const n = this._tilesPerSide;
        const perTileBudget = Math.max(1, Math.floor(this._maxInstances / this._tileCount));
        const totalCandidates = Math.min(
            Math.ceil(expectedDensityLen * TERRAIN_FOLIAGE_CANDIDATES_PER_TEXEL),
            this._maxInstances * 4
        );
        const candidatesPerTile = Math.max(1, Math.ceil(totalCandidates / this._tileCount));

        let rebuiltTiles = 0;
        let totalInstances = 0;

        for (let tz = 0; tz < n; tz += 1) {
            for (let tx = 0; tx < n; tx += 1) {
                const index = tz * n + tx;
                if (this._dirty[index] === 1) {
                    this._tiles[index] = this._rebuildTile(
                        tx,
                        tz,
                        heightmap,
                        density,
                        densityResolution,
                        candidatesPerTile,
                        perTileBudget
                    );
                    this._dirty[index] = 0;
                    rebuiltTiles += 1;
                }
                const tile = this._tiles[index];
                if (tile) {
                    totalInstances += tile.instances.length;
                }
            }
        }

        this._totalInstances = totalInstances;
        return Object.freeze({
            rebuiltTiles,
            totalTiles: this._tileCount,
            totalInstances,
        });
    }

    /** Returns all non-empty tiles (useful for full-scene upload or inspection). */
    getTiles(): readonly TerrainBiomeTile[] {
        const result: TerrainBiomeTile[] = [];
        for (let i = 0; i < this._tileCount; i += 1) {
            const tile = this._tiles[i];
            if (tile && tile.instances.length > 0) {
                result.push(tile);
            }
        }
        return result;
    }

    /**
     * Collects a single concatenated matrix buffer across all tiles (for
     * single-draw-call instanced renderers such as WorldField viewport).
     */
    buildCombinedMatrices(): { readonly matrices: Float32Array; readonly instanceCount: number } {
        const count = this._totalInstances;
        const combined = new Float32Array(count * 16);
        let offset = 0;
        for (let i = 0; i < this._tileCount; i += 1) {
            const tile = this._tiles[i];
            if (!tile || tile.instances.length === 0) continue;
            combined.set(tile.matrices, offset);
            offset += tile.matrices.length;
        }
        return { matrices: combined, instanceCount: count };
    }

    /**
     * Performs distance culling, optional 6-plane frustum culling, and smooth
     * distance-based LOD instance thinning in `O(tileCount)` time.
     */
    queryVisibleBatches(options: TerrainBiomeQueryOptions): readonly TerrainBiomeVisibleBatch[] {
        const maxDist = Math.max(0, options.maxDrawDistance);
        const lodStart = Math.max(0, Math.min(maxDist, options.lodFalloffStart ?? maxDist * 0.5));
        const minRatio = Math.max(0, Math.min(1, options.minLodRatio ?? 0.15));
        const planes = options.frustumPlanes;
        const batches: TerrainBiomeVisibleBatch[] = [];

        for (let i = 0; i < this._tileCount; i += 1) {
            const tile = this._tiles[i];
            if (!tile || tile.instances.length === 0) continue;

            const b = tile.bounds;
            const dx = b.centerX - options.cameraX;
            const dy = b.centerY - options.cameraY;
            const dz = b.centerZ - options.cameraZ;
            const centerDist = Math.sqrt(dx * dx + dy * dy + dz * dz);
            const surfaceDist = Math.max(0, centerDist - b.radius);

            if (surfaceDist > maxDist) {
                continue;
            }

            if (planes && planes.length > 0) {
                let culled = false;
                for (let p = 0; p < planes.length; p += 1) {
                    const plane = planes[p]!;
                    const signed =
                        plane.nx * b.centerX + plane.ny * b.centerY + plane.nz * b.centerZ + plane.d;
                    if (signed < -b.radius) {
                        culled = true;
                        break;
                    }
                }
                if (culled) continue;
            }

            let ratio = 1;
            if (surfaceDist > lodStart && maxDist > lodStart) {
                const t = (surfaceDist - lodStart) / (maxDist - lodStart);
                ratio = 1 - t * (1 - minRatio);
            }

            const total = tile.instances.length;
            const drawCount = Math.max(1, Math.min(total, Math.round(total * ratio)));

            batches.push({
                tileX: tile.tileX,
                tileZ: tile.tileZ,
                matrices: tile.matrices,
                drawInstanceCount: drawCount,
                totalInstanceCount: total,
                distance: surfaceDist,
            });
        }

        batches.sort((a, b) => a.distance - b.distance);
        return batches;
    }

    private _rebuildTile(
        tileX: number,
        tileZ: number,
        heightmap: TerrainHeightmap,
        density: Uint8Array,
        densityResolution: TerrainSplatResolution,
        candidatesPerTile: number,
        perTileBudget: number
    ): TerrainBiomeTile {
        const layer = this._layer;
        const desc = this._descriptor;
        const invN = 1 / this._tilesPerSide;
        const u0 = tileX * invN;
        const v0 = tileZ * invN;

        const instances: TerrainFoliageInstance[] = [];
        let minX = Number.POSITIVE_INFINITY;
        let minY = Number.POSITIVE_INFINITY;
        let minZ = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        let maxY = Number.NEGATIVE_INFINITY;
        let maxZ = Number.NEGATIVE_INFINITY;

        if (layer.density > 0) {
            const rng = { s: hashTileSeed(this._seed, tileX, tileZ) };
            const needsSurface = layer.maxSlopeDeg < 90 || layer.alignToNormal;

            for (let c = 0; c < candidatesPerTile; c += 1) {
                const u = u0 + nextFloat01(rng) * invN;
                const v = v0 + nextFloat01(rng) * invN;
                const acceptance = nextFloat01(rng);
                const rotationY = nextFloat01(rng) * Math.PI * 2;
                const scaleT = nextFloat01(rng);

                const localDensity =
                    sampleTerrainFoliageDensity(density, densityResolution, u, v) * layer.density;
                if (localDensity <= 0 || acceptance > localDensity) {
                    continue;
                }

                const surface = needsSurface ? sampleSurfaceNormal(heightmap, desc, u, v) : null;
                if (surface && layer.maxSlopeDeg < 90 && surface.slopeDeg > layer.maxSlopeDeg) {
                    continue;
                }

                const x = (u - 0.5) * desc.width;
                const y = heightmap.sampleHeight(u, v) * desc.maxHeight;
                const z = (v - 0.5) * desc.length;
                const scale = layer.minScale + (layer.maxScale - layer.minScale) * scaleT;

                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y + scale > maxY) maxY = y + scale;
                if (z < minZ) minZ = z;
                if (z > maxZ) maxZ = z;

                instances.push(
                    Object.freeze({
                        x,
                        y,
                        z,
                        normalX: surface ? surface.normalX : 0,
                        normalY: surface ? surface.normalY : 1,
                        normalZ: surface ? surface.normalZ : 0,
                        rotationY,
                        scale,
                    })
                );

                if (instances.length >= perTileBudget) {
                    break;
                }
            }
        }

        const matrices =
            instances.length > 0
                ? buildTerrainFoliageInstanceMatrices(instances, {
                      alignToNormal: layer.alignToNormal,
                      rowMajor: this._rowMajorMatrices,
                  })
                : new Float32Array(0);

        const bounds: TerrainBiomeTileBounds =
            instances.length > 0
                ? Object.freeze({
                      minX,
                      minY,
                      minZ,
                      maxX,
                      maxY,
                      maxZ,
                      centerX: (minX + maxX) * 0.5,
                      centerY: (minY + maxY) * 0.5,
                      centerZ: (minZ + maxZ) * 0.5,
                      radius:
                          Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.5,
                  })
                : Object.freeze({
                      minX: (u0 - 0.5) * desc.width,
                      minY: 0,
                      minZ: (v0 - 0.5) * desc.length,
                      maxX: (u0 + invN - 0.5) * desc.width,
                      maxY: 0,
                      maxZ: (v0 + invN - 0.5) * desc.length,
                      centerX: (u0 + invN * 0.5 - 0.5) * desc.width,
                      centerY: 0,
                      centerZ: (v0 + invN * 0.5 - 0.5) * desc.length,
                      radius: 0,
                  });

        return Object.freeze({
            tileX,
            tileZ,
            bounds,
            instances: Object.freeze(instances),
            matrices,
        });
    }
}
