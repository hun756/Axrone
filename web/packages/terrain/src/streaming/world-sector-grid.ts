import { TerrainError, TerrainErrorCode } from '../errors';
import { TerrainHeightmap } from '../heightmap/terrain-heightmap';
import type { TerrainResolution } from '../types';
import { isTerrainResolution } from '../types';

/**
 * Multi-Sector Open-World Terrain Partition (`WorldSectorGrid`).
 *
 * Manages an unbounded or bounded 2D grid of adjacent terrain sectors
 * `(sectorX, sectorZ)`, each backed by its own `TerrainHeightmap` (e.g. `513×513`
 * per sector → `4×4` sectors = `2048×2048` / `4 km × 4 km` seamless world).
 *
 * Key guarantees:
 * 1. **Crack-Free Cross-Sector Border Stitching (`stitchSectorBorders`):**
 *    Shared North/South/East/West boundary rows and columns are averaged or
 *    snapped cleanly between loaded neighbors so adjacent sectors have zero seams.
 * 2. **Global World-Space Queries (`sampleWorldHeight`):**
 *    Transparently maps arbitrary `(worldX, worldZ)` coordinates to the owning
 *    sector and local `(u, v)`.
 * 3. **Budgeted Streaming Focus (`updateFocus`):**
 *    Computes desired sectors around `(worldX, worldZ)` and returns bounded
 *    nearest-first load & evict lists per frame.
 */
export interface WorldSectorCoord {
    readonly sectorX: number;
    readonly sectorZ: number;
}

export interface WorldSectorGridOptions {
    /** World-space width & length of one square sector in meters. */
    readonly sectorSize: number;
    /** World-space max height shared by all sectors. */
    readonly maxHeight: number;
    /** Heightmap vertex resolution per sector side (`33..513`). */
    readonly sectorResolution: TerrainResolution;
    /** Square streaming radius around focus sector (e.g. `1` → `3×3`, `2` → `5×5`). */
    readonly viewRadiusSectors?: number;
    /** Max sectors scheduled to load per focus update. */
    readonly maxLoadsPerUpdate?: number;
    /** Max sectors evicted per focus update. */
    readonly maxEvictsPerUpdate?: number;
}

export interface WorldSectorStreamingPlan {
    readonly toLoad: readonly WorldSectorCoord[];
    readonly toEvict: readonly WorldSectorCoord[];
    readonly loadedCount: number;
}

export const createWorldSectorKey = (coord: WorldSectorCoord): string =>
    `${coord.sectorX}:${coord.sectorZ}`;

export class WorldSectorGrid {
    private readonly _sectorSize: number;
    private readonly _maxHeight: number;
    private readonly _resolution: TerrainResolution;
    private readonly _viewRadius: number;
    private readonly _maxLoads: number;
    private readonly _maxEvicts: number;
    private readonly _sectors = new Map<string, { coord: WorldSectorCoord; heights: Float32Array }>();

    constructor(options: WorldSectorGridOptions) {
        if (!Number.isFinite(options.sectorSize) || options.sectorSize <= 0) {
            throw new TerrainError(
                `Invalid sectorSize: ${options.sectorSize}.`,
                TerrainErrorCode.INVALID_DIMENSIONS
            );
        }
        if (!Number.isFinite(options.maxHeight) || options.maxHeight <= 0) {
            throw new TerrainError(
                `Invalid maxHeight: ${options.maxHeight}.`,
                TerrainErrorCode.INVALID_DIMENSIONS
            );
        }
        if (!isTerrainResolution(options.sectorResolution)) {
            throw new TerrainError(
                `Invalid sectorResolution: ${options.sectorResolution}.`,
                TerrainErrorCode.INVALID_RESOLUTION
            );
        }

        this._sectorSize = options.sectorSize;
        this._maxHeight = options.maxHeight;
        this._resolution = options.sectorResolution;
        this._viewRadius = Math.max(0, options.viewRadiusSectors ?? 1);
        this._maxLoads = Math.max(1, options.maxLoadsPerUpdate ?? 2);
        this._maxEvicts = Math.max(1, options.maxEvictsPerUpdate ?? 4);
    }

    get sectorSize(): number {
        return this._sectorSize;
    }

    get maxHeight(): number {
        return this._maxHeight;
    }

    get sectorResolution(): TerrainResolution {
        return this._resolution;
    }

    get loadedCount(): number {
        return this._sectors.size;
    }

    /** Converts global `(worldX, worldZ)` into the owning sector coordinate. */
    worldToSector(worldX: number, worldZ: number): WorldSectorCoord {
        return Object.freeze({
            sectorX: Math.floor(worldX / this._sectorSize),
            sectorZ: Math.floor(worldZ / this._sectorSize),
        });
    }

    /** Registers or replaces a sector heightmap and stitches borders against loaded neighbors. */
    setSector(coord: WorldSectorCoord, heightmap: TerrainHeightmap, stitchNeighbors = true): void {
        if (heightmap.resolution !== this._resolution) {
            throw new TerrainError(
                `Sector heightmap resolution ${heightmap.resolution} does not match grid resolution ${this._resolution}.`,
                TerrainErrorCode.HEIGHTMAP_SIZE_MISMATCH
            );
        }
        const key = createWorldSectorKey(coord);
        const copy = new Float32Array(heightmap.heights);
        this._sectors.set(key, { coord: Object.freeze({ ...coord }), heights: copy });
        if (stitchNeighbors) {
            this.stitchSectorBorders(coord);
        }
    }

    /** Returns a frozen `TerrainHeightmap` snapshot for a loaded sector, or `null`. */
    getSector(coord: WorldSectorCoord): TerrainHeightmap | null {
        const entry = this._sectors.get(createWorldSectorKey(coord));
        return entry ? TerrainHeightmap.fromRawHeights(this._resolution, entry.heights) : null;
    }

    /** Removes a sector from residency. */
    removeSector(coord: WorldSectorCoord): boolean {
        return this._sectors.delete(createWorldSectorKey(coord));
    }

    /**
     * Averages shared boundary vertices between `coord` and all currently loaded
     * cardinal neighbors (`N/S/E/W`), eliminating cross-sector height cracks.
     */
    stitchSectorBorders(coord: WorldSectorCoord): number {
        const center = this._sectors.get(createWorldSectorKey(coord));
        if (!center) return 0;

        const res = this._resolution;
        const last = res - 1;
        const c = center.heights;
        let stitchedEdges = 0;

        // East neighbor (+X): center's col `last` <-> east's col `0`
        const east = this._sectors.get(
            createWorldSectorKey({ sectorX: coord.sectorX + 1, sectorZ: coord.sectorZ })
        );
        if (east) {
            const e = east.heights;
            for (let z = 0; z < res; z += 1) {
                const avg = (c[z * res + last]! + e[z * res]!) * 0.5;
                c[z * res + last] = avg;
                e[z * res] = avg;
            }
            stitchedEdges += 1;
        }

        // West neighbor (-X): center's col `0` <-> west's col `last`
        const west = this._sectors.get(
            createWorldSectorKey({ sectorX: coord.sectorX - 1, sectorZ: coord.sectorZ })
        );
        if (west) {
            const w = west.heights;
            for (let z = 0; z < res; z += 1) {
                const avg = (c[z * res]! + w[z * res + last]!) * 0.5;
                c[z * res] = avg;
                w[z * res + last] = avg;
            }
            stitchedEdges += 1;
        }

        // South neighbor (+Z): center's row `last` <-> south's row `0`
        const south = this._sectors.get(
            createWorldSectorKey({ sectorX: coord.sectorX, sectorZ: coord.sectorZ + 1 })
        );
        if (south) {
            const s = south.heights;
            const lastRow = last * res;
            for (let x = 0; x < res; x += 1) {
                const avg = (c[lastRow + x]! + s[x]!) * 0.5;
                c[lastRow + x] = avg;
                s[x] = avg;
            }
            stitchedEdges += 1;
        }

        // North neighbor (-Z): center's row `0` <-> north's row `last`
        const north = this._sectors.get(
            createWorldSectorKey({ sectorX: coord.sectorX, sectorZ: coord.sectorZ - 1 })
        );
        if (north) {
            const n = north.heights;
            const lastRow = last * res;
            for (let x = 0; x < res; x += 1) {
                const avg = (c[x]! + n[lastRow + x]!) * 0.5;
                c[x] = avg;
                n[lastRow + x] = avg;
            }
            stitchedEdges += 1;
        }

        return stitchedEdges;
    }

    /**
     * Continuously samples world-space Y height across any loaded sector at `(worldX, worldZ)`.
     * Returns `null` if the owning sector is not currently resident.
     */
    sampleWorldHeight(worldX: number, worldZ: number): number | null {
        const coord = this.worldToSector(worldX, worldZ);
        const entry = this._sectors.get(createWorldSectorKey(coord));
        if (!entry) return null;

        const u = (worldX - coord.sectorX * this._sectorSize) / this._sectorSize;
        const v = (worldZ - coord.sectorZ * this._sectorSize) / this._sectorSize;
        const res = this._resolution;
        const last = res - 1;
        const gx = Math.max(0, Math.min(1, u)) * last;
        const gz = Math.max(0, Math.min(1, v)) * last;
        const x0 = Math.floor(gx);
        const z0 = Math.floor(gz);
        const x1 = Math.min(last, x0 + 1);
        const z1 = Math.min(last, z0 + 1);
        const tx = gx - x0;
        const tz = gz - z0;
        const h = entry.heights;
        const top = h[z0 * res + x0]! * (1 - tx) + h[z0 * res + x1]! * tx;
        const bot = h[z1 * res + x0]! * (1 - tx) + h[z1 * res + x1]! * tx;
        return (top * (1 - tz) + bot * tz) * this._maxHeight;
    }

    /**
     * Plans nearest-first sector loads and farthest-first evictions around `(worldX, worldZ)`
     * under strict per-update budgets.
     */
    planStreaming(worldX: number, worldZ: number): WorldSectorStreamingPlan {
        const center = this.worldToSector(worldX, worldZ);
        const desiredKeys = new Set<string>();
        const missing: { coord: WorldSectorCoord; distSq: number }[] = [];

        for (let dz = -this._viewRadius; dz <= this._viewRadius; dz += 1) {
            for (let dx = -this._viewRadius; dx <= this._viewRadius; dx += 1) {
                const coord: WorldSectorCoord = Object.freeze({
                    sectorX: center.sectorX + dx,
                    sectorZ: center.sectorZ + dz,
                });
                const key = createWorldSectorKey(coord);
                desiredKeys.add(key);
                if (!this._sectors.has(key)) {
                    missing.push({ coord, distSq: dx * dx + dz * dz });
                }
            }
        }

        missing.sort((a, b) => a.distSq - b.distSq);
        const toLoad = missing.slice(0, this._maxLoads).map((m) => m.coord);

        const evictCandidates: { coord: WorldSectorCoord; distSq: number }[] = [];
        for (const [key, entry] of this._sectors) {
            if (!desiredKeys.has(key)) {
                const dx = entry.coord.sectorX - center.sectorX;
                const dz = entry.coord.sectorZ - center.sectorZ;
                evictCandidates.push({ coord: entry.coord, distSq: dx * dx + dz * dz });
            }
        }

        evictCandidates.sort((a, b) => b.distSq - a.distSq);
        const toEvict = evictCandidates.slice(0, this._maxEvicts).map((e) => e.coord);

        return Object.freeze({
            toLoad,
            toEvict,
            loadedCount: this._sectors.size,
        });
    }
}
