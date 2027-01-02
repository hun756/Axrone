import { createRandom } from '@axrone/random';
import type {
    TerrainBrushOptions,
    TerrainDescriptor,
    TerrainFoliageInstance,
    TerrainFoliageLayer,
    TerrainRaycastHit,
} from '../types';
import {
    TERRAIN_BRUSH_HEIGHT_STAMP_SCALE,
    TERRAIN_FOLIAGE_CANDIDATES_PER_TEXEL,
    TERRAIN_RAYCAST_DEFAULT_MAX_DISTANCE,
    TERRAIN_RAYCAST_REFINE_STEPS,
    resolveTerrainBrushOptions,
    validateTerrainDescriptor,
    validateTerrainFoliageLayers,
} from '../types';
import { TERRAIN_MAX_FOLIAGE_INSTANCES } from '../foliage/terrain-foliage-scatter';
import { evaluateTerrainBrushShapeWeight } from '../sculpt/terrain-brush';
import type { TerrainRay } from '../sculpt/terrain-raycast';

/** Continuous world-space height sampler used to populate chunk grids. */
export interface TerrainSurfaceSampler {
    /** Samples normalized height in `[0, 1]` at origin-centered world XZ coordinates. */
    sampleHeight(worldX: number, worldZ: number): number;
}

/** Address of one finite terrain chunk. */
export interface TerrainChunkCoord {
    readonly chunkX: number;
    readonly chunkZ: number;
}

/** Construction options for a pooled finite terrain chunk grid. */
export interface TerrainChunkGridOptions {
    readonly descriptor: TerrainDescriptor;
    /** Cells per chunk side; must divide `resolution - 1` and be at least 2. */
    readonly chunkCells: number;
    readonly surface: TerrainSurfaceSampler;
    /** Maximum simultaneously resident chunks (default: 64). */
    readonly maxResidentChunks?: number;
}

export interface TerrainChunkGridStats {
    readonly residentChunks: number;
    readonly maxResidentChunks: number;
    readonly chunksPerSide: number;
    readonly totalChunks: number;
}

interface ResidentChunk {
    readonly chunkX: number;
    readonly chunkZ: number;
    readonly originCellX: number;
    readonly originCellZ: number;
    readonly heights: Float32Array;
}

const chunkKey = (chunkX: number, chunkZ: number): string => `${chunkX}:${chunkZ}`;

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

const normalizeRay = (
    direction: { readonly x: number; readonly y: number; readonly z: number }
): { x: number; y: number; z: number } | null => {
    const magnitude = Math.sqrt(
        direction.x * direction.x + direction.y * direction.y + direction.z * direction.z
    );
    if (!Number.isFinite(magnitude) || magnitude <= 0) {
        return null;
    }
    return { x: direction.x / magnitude, y: direction.y / magnitude, z: direction.z / magnitude };
};

/**
 * Finite chunked terrain grid with budgeted residency, seamless cross-chunk sampling,
 * chunk-aware brush editing and raycasting. World coordinates are origin-centered,
 * matching `buildTerrainMesh`, `raycastTerrainHeightmap` and foliage scatter.
 */
export class TerrainChunkGrid {
    private readonly _descriptor: TerrainDescriptor;
    private readonly _chunkCells: number;
    private readonly _chunksPerSide: number;
    private readonly _maxResidentChunks: number;
    private readonly _surface: TerrainSurfaceSampler;
    private readonly _cellX: number;
    private readonly _cellZ: number;
    private readonly _halfWidth: number;
    private readonly _halfLength: number;
    private readonly _chunkSpanX: number;
    private readonly _chunkSpanZ: number;
    private readonly _chunks = new Map<string, ResidentChunk>();

    constructor(options: TerrainChunkGridOptions) {
        validateTerrainDescriptor(options.descriptor);
        const cells = options.descriptor.resolution - 1;
        if (!Number.isInteger(options.chunkCells) || options.chunkCells < 2 || cells % options.chunkCells !== 0) {
            throw new RangeError(
                `chunkCells must be an integer >= 2 that divides ${cells}, received ${options.chunkCells}.`
            );
        }
        const capacity = options.maxResidentChunks ?? 64;
        if (!Number.isInteger(capacity) || capacity < 1) {
            throw new RangeError(`maxResidentChunks must be a positive integer, received ${capacity}.`);
        }

        this._descriptor = options.descriptor;
        this._chunkCells = options.chunkCells;
        this._chunksPerSide = cells / options.chunkCells;
        this._maxResidentChunks = capacity;
        this._surface = options.surface;
        this._cellX = options.descriptor.width / cells;
        this._cellZ = options.descriptor.length / cells;
        this._halfWidth = options.descriptor.width * 0.5;
        this._halfLength = options.descriptor.length * 0.5;
        this._chunkSpanX = this._chunkCells * this._cellX;
        this._chunkSpanZ = this._chunkCells * this._cellZ;
    }

    get descriptor(): TerrainDescriptor {
        return this._descriptor;
    }

    get chunkCells(): number {
        return this._chunkCells;
    }

    get chunksPerSide(): number {
        return this._chunksPerSide;
    }

    get totalChunks(): number {
        return this._chunksPerSide * this._chunksPerSide;
    }

    get stats(): TerrainChunkGridStats {
        return Object.freeze({
            residentChunks: this._chunks.size,
            maxResidentChunks: this._maxResidentChunks,
            chunksPerSide: this._chunksPerSide,
            totalChunks: this.totalChunks,
        });
    }

    get residentChunks(): readonly TerrainChunkCoord[] {
        return [...this._chunks.values()].map((chunk) =>
            Object.freeze({ chunkX: chunk.chunkX, chunkZ: chunk.chunkZ })
        );
    }

    isChunkInBounds(chunkX: number, chunkZ: number): boolean {
        return (
            Number.isInteger(chunkX) &&
            Number.isInteger(chunkZ) &&
            chunkX >= 0 &&
            chunkZ >= 0 &&
            chunkX < this._chunksPerSide &&
            chunkZ < this._chunksPerSide
        );
    }

    hasChunk(chunkX: number, chunkZ: number): boolean {
        return this._chunks.has(chunkKey(chunkX, chunkZ));
    }

    /** Samples the surface into a chunk slot if capacity allows. */
    commitChunk(chunkX: number, chunkZ: number): boolean {
        if (!this.isChunkInBounds(chunkX, chunkZ)) {
            return false;
        }
        const key = chunkKey(chunkX, chunkZ);
        if (this._chunks.has(key) || this._chunks.size >= this._maxResidentChunks) {
            return false;
        }

        const originCellX = chunkX * this._chunkCells;
        const originCellZ = chunkZ * this._chunkCells;
        const side = this._chunkCells + 1;
        const heights = new Float32Array(side * side);
        for (let localZ = 0; localZ <= this._chunkCells; localZ += 1) {
            const worldZ = -this._halfLength + (originCellZ + localZ) * this._cellZ;
            for (let localX = 0; localX <= this._chunkCells; localX += 1) {
                const worldX = -this._halfWidth + (originCellX + localX) * this._cellX;
                heights[localZ * side + localX] = clamp01(this._surface.sampleHeight(worldX, worldZ));
            }
        }

        this._chunks.set(key, {
            chunkX,
            chunkZ,
            originCellX,
            originCellZ,
            heights,
        });
        return true;
    }

    decommitChunk(chunkX: number, chunkZ: number): boolean {
        return this._chunks.delete(chunkKey(chunkX, chunkZ));
    }

    /** Commits chunks overlapping an origin-centered world-space circle, nearest first. */
    commitAround(worldX: number, worldZ: number, radius: number): number {
        const minChunkX = Math.max(
            0,
            Math.floor((worldX - radius + this._halfWidth) / this._chunkSpanX)
        );
        const maxChunkX = Math.min(
            this._chunksPerSide - 1,
            Math.floor((worldX + radius + this._halfWidth) / this._chunkSpanX)
        );
        const minChunkZ = Math.max(
            0,
            Math.floor((worldZ - radius + this._halfLength) / this._chunkSpanZ)
        );
        const maxChunkZ = Math.min(
            this._chunksPerSide - 1,
            Math.floor((worldZ + radius + this._halfLength) / this._chunkSpanZ)
        );

        const candidates: { chunkX: number; chunkZ: number; distanceSq: number }[] = [];
        for (let chunkZ = minChunkZ; chunkZ <= maxChunkZ; chunkZ += 1) {
            for (let chunkX = minChunkX; chunkX <= maxChunkX; chunkX += 1) {
                if (this.hasChunk(chunkX, chunkZ)) {
                    continue;
                }
                const centerX =
                    -this._halfWidth + (chunkX * this._chunkCells * this._cellX) + this._chunkSpanX * 0.5;
                const centerZ =
                    -this._halfLength + (chunkZ * this._chunkCells * this._cellZ) + this._chunkSpanZ * 0.5;
                const dx = centerX - worldX;
                const dz = centerZ - worldZ;
                candidates.push({ chunkX, chunkZ, distanceSq: dx * dx + dz * dz });
            }
        }
        candidates.sort((a, b) => a.distanceSq - b.distanceSq || a.chunkX - b.chunkX || a.chunkZ - b.chunkZ);

        let committed = 0;
        for (const candidate of candidates) {
            if (this.commitChunk(candidate.chunkX, candidate.chunkZ)) {
                committed += 1;
            }
        }
        return committed;
    }

    /** Clears every resident chunk. */
    clear(): void {
        this._chunks.clear();
    }

    /** Samples bilinear normalized height from resident chunks, or `null` when not resident. */
    sampleHeight(worldX: number, worldZ: number): number | null {
        const gridX = (worldX + this._halfWidth) / this._cellX;
        const gridZ = (worldZ + this._halfLength) / this._cellZ;
        const last = this._descriptor.resolution - 1;
        if (gridX < 0 || gridZ < 0 || gridX > last || gridZ > last) {
            return null;
        }

        const cellX = Math.min(last - 1, Math.floor(gridX));
        const cellZ = Math.min(last - 1, Math.floor(gridZ));
        const localX = gridX - cellX;
        const localZ = gridZ - cellZ;
        const chunkX = Math.floor(cellX / this._chunkCells);
        const chunkZ = Math.floor(cellZ / this._chunkCells);
        const chunk = this._chunks.get(chunkKey(chunkX, chunkZ));
        if (!chunk) {
            return null;
        }

        const side = this._chunkCells + 1;
        const baseX = cellX - chunk.originCellX;
        const baseZ = cellZ - chunk.originCellZ;
        const h00 = chunk.heights[baseZ * side + baseX]!;
        const h10 = chunk.heights[baseZ * side + baseX + 1]!;
        const h01 = chunk.heights[(baseZ + 1) * side + baseX]!;
        const h11 = chunk.heights[(baseZ + 1) * side + baseX + 1]!;
        const top = h00 + (h10 - h00) * localX;
        const bottom = h01 + (h11 - h01) * localX;
        return top + (bottom - top) * localZ;
    }

    /** Samples a unit surface normal from resident chunks, or `null` when any neighbour is missing. */
    sampleNormal(worldX: number, worldZ: number): { readonly x: number; readonly y: number; readonly z: number } | null {
        const center = this.sampleHeight(worldX, worldZ);
        if (center === null) {
            return null;
        }
        const left = this.sampleHeight(worldX - this._cellX, worldZ);
        const right = this.sampleHeight(worldX + this._cellX, worldZ);
        const back = this.sampleHeight(worldX, worldZ - this._cellZ);
        const front = this.sampleHeight(worldX, worldZ + this._cellZ);
        const maxHeight = this._descriptor.maxHeight;
        const dhdx = ((right ?? center) - (left ?? center)) * maxHeight / (2 * this._cellX);
        const dhdz = ((front ?? center) - (back ?? center)) * maxHeight / (2 * this._cellZ);
        const invLength = 1 / Math.sqrt(dhdx * dhdx + 1 + dhdz * dhdz);
        return Object.freeze({
            x: -dhdx * invLength,
            y: invLength,
            z: -dhdz * invLength,
        });
    }

    /** Applies one terrain brush stamp across all intersecting resident chunks. */
    applyHeightBrush(worldX: number, worldZ: number, brushOptions: TerrainBrushOptions): boolean {
        const brush = resolveTerrainBrushOptions(brushOptions);
        const chunks = this._collectBrushChunks(worldX, worldZ, brush.radius);
        if (chunks.length === 0) {
            return false;
        }

        const snapshots = new Map<string, Float32Array>();
        if (brush.kind === 'smooth') {
            for (const chunk of chunks) {
                snapshots.set(chunkKey(chunk.chunkX, chunk.chunkZ), chunk.heights.slice());
            }
        }

        let flattenTarget = brush.flattenTarget;
        if (brush.kind === 'flatten' && brush.explicitFlattenTarget === false) {
            const sampled = this.sampleHeight(worldX, worldZ);
            flattenTarget = sampled ?? clamp01(this._surface.sampleHeight(worldX, worldZ));
        }

        const side = this._chunkCells + 1;
        const delta = brush.strength * TERRAIN_BRUSH_HEIGHT_STAMP_SCALE;
        let changed = false;

        for (const chunk of chunks) {
            for (let localZ = 0; localZ <= this._chunkCells; localZ += 1) {
                const worldZVertex = -this._halfLength + (chunk.originCellZ + localZ) * this._cellZ;
                for (let localX = 0; localX <= this._chunkCells; localX += 1) {
                    const worldXVertex = -this._halfWidth + (chunk.originCellX + localX) * this._cellX;
                    const dx = worldXVertex - worldX;
                    const dz = worldZVertex - worldZ;
                    const weight = evaluateTerrainBrushShapeWeight(
                        dx / brush.radius,
                        dz / brush.radius,
                        brush.falloff,
                        brush.shape
                    );
                    if (weight <= 0) {
                        continue;
                    }

                    const index = localZ * side + localX;
                    const current = chunk.heights[index]!;
                    let next = current;
                    switch (brush.kind) {
                        case 'raise':
                            next = current + delta * weight;
                            break;
                        case 'lower':
                            next = current - delta * weight;
                            break;
                        case 'flatten':
                            next = current + (flattenTarget - current) * brush.strength * weight;
                            break;
                        case 'smooth': {
                            const average = this._averageNeighborhood(
                                snapshots,
                                chunk.originCellX + localX,
                                chunk.originCellZ + localZ,
                                current
                            );
                            next = current + (average - current) * brush.strength * weight;
                            break;
                        }
                    }

                    next = clamp01(next);
                    if (next !== current) {
                        chunk.heights[index] = next;
                        changed = true;
                    }
                }
            }
        }

        return changed;
    }

    /**
     * Deterministically scatters foliage for one resident chunk using its live heights,
     * slopes and a normalized chunk-local density sampler.
     */
    scatterChunkFoliage(
        chunkX: number,
        chunkZ: number,
        layer: TerrainFoliageLayer,
        seed: number,
        densityAt: (u: number, v: number) => number,
        maxInstances: number = TERRAIN_MAX_FOLIAGE_INSTANCES
    ): readonly TerrainFoliageInstance[] {
        validateTerrainFoliageLayers([layer]);
        const chunk = this._chunks.get(chunkKey(chunkX, chunkZ));
        if (!chunk || layer.density <= 0 || maxInstances <= 0) {
            return Object.freeze([]);
        }

        const side = this._chunkCells + 1;
        const candidateCount = Math.max(
            1,
            Math.ceil(side * side * TERRAIN_FOLIAGE_CANDIDATES_PER_TEXEL)
        );
        const derivedSeed =
            ((seed >>> 0) ^
                Math.imul(chunkX + 1, 73856093) ^
                Math.imul(chunkZ + 1, 19349663)) >>>
            0;
        const random = createRandom(derivedSeed);
        const originX = -this._halfWidth + chunk.originCellX * this._cellX;
        const originZ = -this._halfLength + chunk.originCellZ * this._cellZ;
        const result: TerrainFoliageInstance[] = [];
        const maxScaleRange = layer.maxScale - layer.minScale;

        for (let candidate = 0; candidate < candidateCount && result.length < maxInstances; candidate += 1) {
            const u = random.float();
            const v = random.float();
            const acceptance = random.float();
            const rotationY = random.float() * Math.PI * 2;
            const scaleT = random.float();

            const density = densityAt(u, v) * layer.density;
            if (density <= 0 || acceptance > density) {
                continue;
            }

            const worldX = originX + u * this._chunkSpanX;
            const worldZ = originZ + v * this._chunkSpanZ;
            const height = this.sampleHeight(worldX, worldZ);
            const normal = this.sampleNormal(worldX, worldZ);
            if (height === null || normal === null) {
                continue;
            }

            const slopeDeg = (Math.acos(Math.min(1, Math.max(-1, normal.y))) * 180) / Math.PI;
            if (layer.maxSlopeDeg < 90 && slopeDeg > layer.maxSlopeDeg) {
                continue;
            }

            result.push(
                Object.freeze({
                    x: worldX,
                    y: height * this._descriptor.maxHeight,
                    z: worldZ,
                    normalX: layer.alignToNormal ? normal.x : 0,
                    normalY: layer.alignToNormal ? normal.y : 1,
                    normalZ: layer.alignToNormal ? normal.z : 0,
                    rotationY,
                    scale: layer.minScale + maxScaleRange * scaleT,
                })
            );
        }

        return Object.freeze(result);
    }

    /** Raycasts resident chunks using grid-step marching plus bisection refinement. */
    raycast(
        ray: TerrainRay,
        maxDistance: number = TERRAIN_RAYCAST_DEFAULT_MAX_DISTANCE
    ): TerrainRaycastHit | null {
        const direction = normalizeRay(ray.direction);
        if (!direction) {
            return null;
        }
        const slab = this._rayFootprintSlab(ray.origin, direction, maxDistance);
        if (!slab) {
            return null;
        }

        const cellSize = Math.min(this._cellX, this._cellZ);
        const step = Math.max(cellSize * 0.5, (slab.tMax - slab.tMin) / 4096);
        let previousT = slab.tMin;
        let previousAbove = this._isRayAboveTerrain(ray.origin, direction, slab.tMin);

        for (let t = slab.tMin + step; t <= slab.tMax; t += step) {
            const above = this._isRayAboveTerrain(ray.origin, direction, t);
            if (previousAbove === true && above === false) {
                let low = previousT;
                let high = t;
                for (let refine = 0; refine < TERRAIN_RAYCAST_REFINE_STEPS; refine += 1) {
                    const middle = (low + high) * 0.5;
                    const middleAbove = this._isRayAboveTerrain(ray.origin, direction, middle);
                    if (middleAbove !== false) {
                        low = middle;
                    } else {
                        high = middle;
                    }
                }

                const hitT = (low + high) * 0.5;
                const hitX = ray.origin.x + direction.x * hitT;
                const hitZ = ray.origin.z + direction.z * hitT;
                const height = this.sampleHeight(hitX, hitZ);
                if (height !== null) {
                    return {
                        point: {
                            x: hitX,
                            y: height * this._descriptor.maxHeight,
                            z: hitZ,
                        },
                        u: (hitX + this._halfWidth) / this._descriptor.width,
                        v: (hitZ + this._halfLength) / this._descriptor.length,
                        distance: hitT,
                    };
                }
            }

            previousAbove = above;
            previousT = t;
        }

        return null;
    }

    private _collectBrushChunks(worldX: number, worldZ: number, radius: number): ResidentChunk[] {
        const result: ResidentChunk[] = [];
        for (const chunk of this._chunks.values()) {
            const minX = -this._halfWidth + chunk.originCellX * this._cellX;
            const maxX = minX + this._chunkSpanX;
            const minZ = -this._halfLength + chunk.originCellZ * this._cellZ;
            const maxZ = minZ + this._chunkSpanZ;
            if (worldX + radius < minX || worldX - radius > maxX || worldZ + radius < minZ || worldZ - radius > maxZ) {
                continue;
            }
            result.push(chunk);
        }
        return result;
    }

    private _averageNeighborhood(
        snapshots: Map<string, Float32Array>,
        globalX: number,
        globalZ: number,
        fallback: number
    ): number {
        const last = this._descriptor.resolution - 1;
        const side = this._chunkCells + 1;
        let total = 0;
        let count = 0;
        for (let offsetZ = -1; offsetZ <= 1; offsetZ += 1) {
            const gridZ = globalZ + offsetZ;
            if (gridZ < 0 || gridZ > last) {
                continue;
            }
            for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
                const gridX = globalX + offsetX;
                if (gridX < 0 || gridX > last) {
                    continue;
                }
                const chunkX = Math.floor(gridX / this._chunkCells);
                const chunkZ = Math.floor(gridZ / this._chunkCells);
                const key = chunkKey(chunkX, chunkZ);
                const chunk = this._chunks.get(key);
                if (!chunk) {
                    continue;
                }
                const localX = gridX - chunkX * this._chunkCells;
                const localZ = gridZ - chunkZ * this._chunkCells;
                const snapshot = snapshots.get(key);
                const value = snapshot
                    ? snapshot[localZ * side + localX]!
                    : chunk.heights[localZ * side + localX]!;
                total += value;
                count += 1;
            }
        }
        return count > 0 ? total / count : fallback;
    }

    private _rayFootprintSlab(
        origin: { readonly x: number; readonly y: number; readonly z: number },
        direction: { readonly x: number; readonly y: number; readonly z: number },
        maxDistance: number
    ): { tMin: number; tMax: number } | null {
        let tMin = 0;
        let tMax = maxDistance;

        if (Math.abs(direction.x) < 1e-8) {
            if (origin.x < -this._halfWidth || origin.x > this._halfWidth) {
                return null;
            }
        } else {
            const t1 = (-this._halfWidth - origin.x) / direction.x;
            const t2 = (this._halfWidth - origin.x) / direction.x;
            tMin = Math.max(tMin, Math.min(t1, t2));
            tMax = Math.min(tMax, Math.max(t1, t2));
            if (tMin > tMax) {
                return null;
            }
        }

        if (Math.abs(direction.z) < 1e-8) {
            if (origin.z < -this._halfLength || origin.z > this._halfLength) {
                return null;
            }
        } else {
            const t1 = (-this._halfLength - origin.z) / direction.z;
            const t2 = (this._halfLength - origin.z) / direction.z;
            tMin = Math.max(tMin, Math.min(t1, t2));
            tMax = Math.min(tMax, Math.max(t1, t2));
            if (tMin > tMax) {
                return null;
            }
        }

        return { tMin: Math.max(0, tMin), tMax };
    }

    private _isRayAboveTerrain(
        origin: { readonly x: number; readonly y: number; readonly z: number },
        direction: { readonly x: number; readonly y: number; readonly z: number },
        t: number
    ): boolean | null {
        const x = origin.x + direction.x * t;
        const z = origin.z + direction.z * t;
        const height = this.sampleHeight(x, z);
        if (height === null) {
            return null;
        }
        return origin.y + direction.y * t > height * this._descriptor.maxHeight;
    }
}
