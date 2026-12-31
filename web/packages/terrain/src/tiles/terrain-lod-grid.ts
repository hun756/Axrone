import { TerrainError, TerrainErrorCode } from '../errors';
import type { TerrainBiomeCullPlane } from '../foliage/terrain-biome-field';
import type { TerrainHeightmap } from '../heightmap/terrain-heightmap';
import type { TerrainDescriptor } from '../types';
import { validateTerrainDescriptor } from '../types';
import {
    buildFieldTileVertices,
    getFieldTileLodStride,
    getSharedFieldTileIndices,
    type FieldTileCoord,
    type FieldTileLod,
    type FieldTileNeighborLods,
    type FieldTileVertexData,
} from './field-tiles';

/**
 * Adaptive multi-LOD terrain tile grid (`TerrainLodMeshGrid`) with crack-free
 * neighbor edge stitching, hole-aware tile index buffers, 6-plane frustum
 * culling, and `O(touchedTiles)` regional sculpt invalidation.
 *
 * Designed as a pure, zero-DOM engine primitive usable by both `WorldField`
 * authoring viewports and runtime game renderers.
 */
export interface TerrainLodGridOptions {
    readonly descriptor: TerrainDescriptor;
    /** Base cells per tile side (multiple of 4 that divides `resolution - 1`, default: `32`). */
    readonly tileSegments?: number;
    /** Distance from camera to tile center that remains at LOD0 (default: `tileSpan * 2.1`). */
    readonly lod0Distance?: number;
    /** Distance from camera to tile center that remains at LOD1 (default: `tileSpan * 4.2`). */
    readonly lod1Distance?: number;
}

export interface TerrainLodTileBounds {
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

export interface TerrainLodTile {
    readonly key: string;
    readonly coord: FieldTileCoord;
    readonly originCellX: number;
    readonly originCellZ: number;
    readonly lod: FieldTileLod;
    /** Monotonic geometry revision; upload VBO only when this changes. */
    readonly version: number;
    readonly vertices: FieldTileVertexData;
    readonly indices: Uint16Array | Uint32Array;
    readonly indexCount: number;
    /** True when `indices` is the global shared immutable LOD index buffer. */
    readonly sharedIndices: boolean;
    readonly bounds: TerrainLodTileBounds;
    readonly distance: number;
}

export interface TerrainLodCameraQuery {
    readonly cameraX: number;
    readonly cameraY: number;
    readonly cameraZ: number;
    /** Optional 6-plane frustum (`nx*x + ny*y + nz*z + d >= -radius` is visible). */
    readonly frustumPlanes?: readonly TerrainBiomeCullPlane[];
}

export interface TerrainLodGridStats {
    readonly totalTiles: number;
    readonly visibleTiles: number;
    readonly culledTiles: number;
    readonly rebuiltTiles: number;
    readonly lod0Count: number;
    readonly lod1Count: number;
    readonly lod2Count: number;
    readonly drawnTriangles: number;
    readonly fullResolutionTriangles: number;
}

export interface TerrainLodGridFrame {
    readonly visibleTiles: readonly TerrainLodTile[];
    readonly stats: TerrainLodGridStats;
}

interface MutableTileRecord {
    readonly key: string;
    readonly coord: FieldTileCoord;
    readonly originCellX: number;
    readonly originCellZ: number;
    readonly nominalCenterX: number;
    readonly nominalCenterZ: number;
    lod: FieldTileLod;
    neighborSig: number;
    version: number;
    dirty: boolean;
    vertices: FieldTileVertexData | null;
    indices: Uint16Array | Uint32Array | null;
    indexCount: number;
    sharedIndices: boolean;
    bounds: TerrainLodTileBounds | null;
}

const DEFAULT_TILE_SEGMENTS = 32;

const resolveTileSegments = (cellsPerSide: number, requested?: number): number => {
    if (requested !== undefined) {
        if (
            !Number.isInteger(requested) ||
            requested < 4 ||
            requested % 4 !== 0 ||
            cellsPerSide % requested !== 0
        ) {
            throw new TerrainError(
                `Invalid tileSegments ${requested} for grid with ${cellsPerSide} cells per side.`,
                TerrainErrorCode.VALIDATION_FAILED,
                { tileSegments: requested, cellsPerSide }
            );
        }
        return requested;
    }
    if (cellsPerSide >= DEFAULT_TILE_SEGMENTS && cellsPerSide % DEFAULT_TILE_SEGMENTS === 0) {
        return DEFAULT_TILE_SEGMENTS;
    }
    if (cellsPerSide >= 16 && cellsPerSide % 16 === 0) return 16;
    return Math.max(4, cellsPerSide);
};

const encodeNeighborSig = (n: FieldTileNeighborLods): number =>
    ((n.north ?? 3) << 6) | ((n.south ?? 3) << 4) | ((n.west ?? 3) << 2) | (n.east ?? 3);

const buildHoleAwareTileIndices = (
    originCellX: number,
    originCellZ: number,
    tileSegments: number,
    lod: FieldTileLod,
    holeMask: Uint8Array | null | undefined,
    totalCellsPerSide: number
): { indices: Uint16Array | Uint32Array; indexCount: number; shared: boolean } => {
    const shared = getSharedFieldTileIndices(tileSegments, lod);
    if (!holeMask || holeMask.length !== totalCellsPerSide * totalCellsPerSide) {
        return { indices: shared, indexCount: shared.length, shared: true };
    }

    // Fast scan: check whether any cell inside this tile is carved
    let hasHole = false;
    for (let dz = 0; dz < tileSegments && !hasHole; dz += 1) {
        const row = (originCellZ + dz) * totalCellsPerSide + originCellX;
        for (let dx = 0; dx < tileSegments; dx += 1) {
            if (holeMask[row + dx] !== 0) {
                hasHole = true;
                break;
            }
        }
    }
    if (!hasHole) {
        return { indices: shared, indexCount: shared.length, shared: true };
    }

    const stride = getFieldTileLodStride(lod);
    const cells = tileSegments / stride;
    const vertsPerSide = cells + 1;
    const maxVerts = vertsPerSide * vertsPerSide;
    const out: Uint16Array | Uint32Array =
        maxVerts <= 65536
            ? new Uint16Array(cells * cells * 6)
            : new Uint32Array(cells * cells * 6);

    let offset = 0;
    for (let z = 0; z < cells; z += 1) {
        for (let x = 0; x < cells; x += 1) {
            // Skip macro cell if any covered base cell is a hole
            let cellHasHole = false;
            const baseZ = originCellZ + z * stride;
            const baseX = originCellX + x * stride;
            for (let sz = 0; sz < stride && !cellHasHole; sz += 1) {
                const row = (baseZ + sz) * totalCellsPerSide + baseX;
                for (let sx = 0; sx < stride; sx += 1) {
                    if (holeMask[row + sx] !== 0) {
                        cellHasHole = true;
                        break;
                    }
                }
            }
            if (cellHasHole) continue;

            const tl = z * vertsPerSide + x;
            const tr = tl + 1;
            const bl = tl + vertsPerSide;
            const br = bl + 1;
            out[offset] = tl;
            out[offset + 1] = bl;
            out[offset + 2] = tr;
            out[offset + 3] = tr;
            out[offset + 4] = bl;
            out[offset + 5] = br;
            offset += 6;
        }
    }

    return { indices: out, indexCount: offset, shared: false };
};

const computeTileBounds = (positions: Float32Array): TerrainLodTileBounds => {
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;

    for (let i = 0; i < positions.length; i += 3) {
        const x = positions[i]!;
        const y = positions[i + 1]!;
        const z = positions[i + 2]!;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
    }

    const centerX = (minX + maxX) * 0.5;
    const centerY = (minY + maxY) * 0.5;
    const centerZ = (minZ + maxZ) * 0.5;
    const radius = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.5;

    return Object.freeze({
        minX,
        minY,
        minZ,
        maxX,
        maxY,
        maxZ,
        centerX,
        centerY,
        centerZ,
        radius,
    });
};

export class TerrainLodMeshGrid {
    private readonly _descriptor: TerrainDescriptor;
    private readonly _tileSegments: number;
    private readonly _tilesPerSide: number;
    private readonly _tileCount: number;
    private readonly _lod0Distance: number;
    private readonly _lod1Distance: number;
    private readonly _tiles: MutableTileRecord[];
    private readonly _desiredLods: FieldTileLod[];

    constructor(options: TerrainLodGridOptions) {
        validateTerrainDescriptor(options.descriptor);
        this._descriptor = { ...options.descriptor };

        const cellsPerSide = this._descriptor.resolution - 1;
        this._tileSegments = resolveTileSegments(cellsPerSide, options.tileSegments);
        this._tilesPerSide = cellsPerSide / this._tileSegments;
        this._tileCount = this._tilesPerSide * this._tilesPerSide;

        const tileSpan = Math.max(
            this._descriptor.width / this._tilesPerSide,
            this._descriptor.length / this._tilesPerSide
        );
        this._lod0Distance = options.lod0Distance ?? tileSpan * 2.1;
        this._lod1Distance = options.lod1Distance ?? tileSpan * 4.2;

        this._tiles = new Array<MutableTileRecord>(this._tileCount);
        this._desiredLods = new Array<FieldTileLod>(this._tileCount).fill(0);

        const invN = 1 / this._tilesPerSide;
        for (let tz = 0; tz < this._tilesPerSide; tz += 1) {
            for (let tx = 0; tx < this._tilesPerSide; tx += 1) {
                const idx = tz * this._tilesPerSide + tx;
                this._tiles[idx] = {
                    key: `${tx}:${tz}`,
                    coord: Object.freeze({ tileX: tx, tileZ: tz }),
                    originCellX: tx * this._tileSegments,
                    originCellZ: tz * this._tileSegments,
                    nominalCenterX: ((tx + 0.5) * invN - 0.5) * this._descriptor.width,
                    nominalCenterZ: ((tz + 0.5) * invN - 0.5) * this._descriptor.length,
                    lod: 0,
                    neighborSig: -1,
                    version: 0,
                    dirty: true,
                    vertices: null,
                    indices: null,
                    indexCount: 0,
                    sharedIndices: true,
                    bounds: null,
                };
            }
        }
    }

    get descriptor(): TerrainDescriptor {
        return this._descriptor;
    }

    get tileSegments(): number {
        return this._tileSegments;
    }

    get tilesPerSide(): number {
        return this._tilesPerSide;
    }

    get totalTiles(): number {
        return this._tileCount;
    }

    /** Marks every tile dirty (e.g. after undo, erosion, or resolution change). */
    invalidateAll(): void {
        for (let i = 0; i < this._tileCount; i += 1) {
            this._tiles[i]!.dirty = true;
        }
    }

    /**
     * Marks only tiles overlapping a terrain-local brush circle `(localX, localZ, radius)`
     * plus a 1-cell normal halo dirty. Returns the number of marked tiles.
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
                this._tiles[row + tx]!.dirty = true;
                marked += 1;
            }
        }
        return marked;
    }

    /**
     * Evaluates adaptive LOD levels, stitches neighbor borders to eliminate
     * T-junction cracks, rebuilds only dirty/changed tiles, and frustum-culls
     * against the active camera.
     */
    updateForCamera(
        heightmap: TerrainHeightmap,
        holeMask: Uint8Array | null | undefined,
        camera: TerrainLodCameraQuery
    ): TerrainLodGridFrame {
        if (heightmap.resolution !== this._descriptor.resolution) {
            throw new TerrainError(
                `Heightmap resolution ${heightmap.resolution} does not match LOD grid resolution ${this._descriptor.resolution}.`,
                TerrainErrorCode.HEIGHTMAP_SIZE_MISMATCH
            );
        }

        const n = this._tilesPerSide;
        const totalCells = this._descriptor.resolution - 1;

        // 1. Assign desired LOD per tile using stable horizontal XZ distance to nominal tile center
        for (let i = 0; i < this._tileCount; i += 1) {
            const tile = this._tiles[i]!;
            const dist = Math.hypot(
                tile.nominalCenterX - camera.cameraX,
                tile.nominalCenterZ - camera.cameraZ
            );
            this._desiredLods[i] =
                dist <= this._lod0Distance ? 0 : dist <= this._lod1Distance ? 1 : 2;
        }

        // 2. Rebuild only tiles that are dirty, changed LOD, or whose neighbor LOD changed
        let rebuiltTiles = 0;
        let lod0Count = 0;
        let lod1Count = 0;
        let lod2Count = 0;
        let culledTiles = 0;
        let drawnTriangles = 0;
        const visibleTiles: TerrainLodTile[] = [];
        const planes = camera.frustumPlanes;

        for (let tz = 0; tz < n; tz += 1) {
            for (let tx = 0; tx < n; tx += 1) {
                const idx = tz * n + tx;
                const tile = this._tiles[idx]!;
                const lod = this._desiredLods[idx]!;
                const neighbors: FieldTileNeighborLods = {
                    north: tz > 0 ? this._desiredLods[(tz - 1) * n + tx] : undefined,
                    south: tz < n - 1 ? this._desiredLods[(tz + 1) * n + tx] : undefined,
                    west: tx > 0 ? this._desiredLods[tz * n + (tx - 1)] : undefined,
                    east: tx < n - 1 ? this._desiredLods[tz * n + (tx + 1)] : undefined,
                };
                const neighborSig = encodeNeighborSig(neighbors);

                if (
                    tile.dirty ||
                    tile.vertices === null ||
                    tile.lod !== lod ||
                    tile.neighborSig !== neighborSig
                ) {
                    const vertices = buildFieldTileVertices(heightmap, this._descriptor, {
                        originCellX: tile.originCellX,
                        originCellZ: tile.originCellZ,
                        tileSegments: this._tileSegments,
                        lod,
                        neighborLods: neighbors,
                    });
                    const idxRes = buildHoleAwareTileIndices(
                        tile.originCellX,
                        tile.originCellZ,
                        this._tileSegments,
                        lod,
                        holeMask,
                        totalCells
                    );
                    tile.lod = lod;
                    tile.neighborSig = neighborSig;
                    tile.vertices = vertices;
                    tile.indices = idxRes.indices;
                    tile.indexCount = idxRes.indexCount;
                    tile.sharedIndices = idxRes.shared;
                    tile.bounds = computeTileBounds(vertices.positions);
                    tile.version += 1;
                    tile.dirty = false;
                    rebuiltTiles += 1;
                }

                const bounds = tile.bounds!;
                if (planes && planes.length > 0) {
                    let culled = false;
                    for (let p = 0; p < planes.length; p += 1) {
                        const plane = planes[p]!;
                        const signed =
                            plane.nx * bounds.centerX +
                            plane.ny * bounds.centerY +
                            plane.nz * bounds.centerZ +
                            plane.d;
                        if (signed < -bounds.radius) {
                            culled = true;
                            break;
                        }
                    }
                    if (culled) {
                        culledTiles += 1;
                        continue;
                    }
                }

                if (tile.lod === 0) lod0Count += 1;
                else if (tile.lod === 1) lod1Count += 1;
                else lod2Count += 1;

                drawnTriangles += Math.floor(tile.indexCount / 3);
                const distance = Math.hypot(
                    bounds.centerX - camera.cameraX,
                    bounds.centerY - camera.cameraY,
                    bounds.centerZ - camera.cameraZ
                );

                visibleTiles.push({
                    key: tile.key,
                    coord: tile.coord,
                    originCellX: tile.originCellX,
                    originCellZ: tile.originCellZ,
                    lod: tile.lod,
                    version: tile.version,
                    vertices: tile.vertices!,
                    indices: tile.indices!,
                    indexCount: tile.indexCount,
                    sharedIndices: tile.sharedIndices,
                    bounds,
                    distance,
                });
            }
        }

        // Front-to-back sort maximizes GPU early-Z rejection
        visibleTiles.sort((a, b) => a.distance - b.distance);

        const fullResolutionTriangles = totalCells * totalCells * 2;
        return Object.freeze({
            visibleTiles,
            stats: Object.freeze({
                totalTiles: this._tileCount,
                visibleTiles: visibleTiles.length,
                culledTiles,
                rebuiltTiles,
                lod0Count,
                lod1Count,
                lod2Count,
                drawnTriangles,
                fullResolutionTriangles,
            }),
        });
    }
}
