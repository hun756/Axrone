import {
    FieldBufferPool,
    FieldTileStreamingGovernor,
    buildFieldTileVertices,
    createFieldTileKey,
    getSharedFieldTileIndices,
    type FieldTileCoord,
    type FieldTileLod,
    type FieldTileNeighborLods,
    type FieldTileStreamingOptions,
    type TerrainDescriptor,
    type TerrainHeightmap,
} from '@axrone/terrain';
import type { SceneMeshDefinition } from './types';

/**
 * Host-driven WebGL2 / `scene-runtime` bridge for Axrone `FieldTiles`.
 *
 * Connects the pure `@axrone/terrain` streaming primitives
 * (`FieldTileStreamingGovernor`, `buildFieldTileVertices`,
 * `getSharedFieldTileIndices`, `FieldBufferPool`) directly to scene mesh
 * registration so tiles stream nearest-first under strict per-frame budgets
 * with seam-free normals and shared index buffers.
 */
export interface SceneFieldTileRuntimeHost {
    readonly registerMesh: (definition: SceneMeshDefinition) => void;
    readonly removeMesh?: (meshId: string) => void;
}

export interface SceneFieldTileRuntimeOptions {
    readonly meshPrefix?: string;
    readonly descriptor: TerrainDescriptor;
    readonly heightmap: TerrainHeightmap;
    readonly tileSegments: number;
    readonly streaming: Omit<FieldTileStreamingOptions, 'tileSpan'>;
}

export interface SceneFieldTileSyncStats {
    readonly committed: number;
    readonly rebuilt: number;
    readonly evicted: number;
    readonly activeTiles: number;
    readonly poolHits: number;
}

const VERTEX_STRIDE_FLOATS = 8;
const VERTEX_STRIDE_BYTES = VERTEX_STRIDE_FLOATS * 4;

const createTileMeshId = (prefix: string, coord: FieldTileCoord): string =>
    `${prefix}/${coord.tileX}_${coord.tileZ}`;

export class SceneFieldTileRuntime {
    private readonly _prefix: string;
    private readonly _descriptor: TerrainDescriptor;
    private _heightmap: TerrainHeightmap;
    private readonly _tileSegments: number;
    private readonly _tileSpan: number;
    private readonly _tilesPerSide: number;
    private readonly _governor: FieldTileStreamingGovernor;
    private readonly _pool = new FieldBufferPool({ maxPerBucket: 16 });
    private readonly _activeMeshes = new Map<
        string,
        { meshId: string; coord: FieldTileCoord; lod: FieldTileLod }
    >();

    constructor(
        private readonly _host: SceneFieldTileRuntimeHost,
        options: SceneFieldTileRuntimeOptions
    ) {
        this._prefix = options.meshPrefix ?? 'axrone/worldfield/tile';
        this._descriptor = options.descriptor;
        this._heightmap = options.heightmap;
        this._tileSegments = options.tileSegments;

        const cellsPerSide = Math.max(options.descriptor.resolution - 1, 1);
        this._tilesPerSide = Math.max(1, Math.floor(cellsPerSide / options.tileSegments));
        this._tileSpan = options.descriptor.width / this._tilesPerSide;

        this._governor = new FieldTileStreamingGovernor({
            ...options.streaming,
            tileSpan: this._tileSpan,
        });
    }

    get activeTileCount(): number {
        return this._activeMeshes.size;
    }

    /** Updates the backing heightmap reference (call `invalidateRegion` to rebuild touched tiles). */
    setHeightmap(heightmap: TerrainHeightmap): void {
        this._heightmap = heightmap;
    }

    /**
     * Incrementally rebuilds only resident tiles whose footprint overlaps the
     * terrain-local brush circle `(localX, localZ, radius)` plus a 1-cell normal halo.
     * Returns the number of resident tiles rebuilt.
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

        const tx0 = Math.max(0, Math.min(this._tilesPerSide - 1, Math.floor(uMin * this._tilesPerSide)));
        const tx1 = Math.max(0, Math.min(this._tilesPerSide - 1, Math.floor(uMax * this._tilesPerSide)));
        const tz0 = Math.max(0, Math.min(this._tilesPerSide - 1, Math.floor(vMin * this._tilesPerSide)));
        const tz1 = Math.max(0, Math.min(this._tilesPerSide - 1, Math.floor(vMax * this._tilesPerSide)));

        let rebuilt = 0;
        for (let tz = tz0; tz <= tz1; tz += 1) {
            for (let tx = tx0; tx <= tx1; tx += 1) {
                const entry = this._activeMeshes.get(createFieldTileKey({ tileX: tx, tileZ: tz }));
                if (!entry) continue;
                if (this._registerTileMesh(entry.coord, entry.lod)) {
                    rebuilt += 1;
                }
            }
        }
        return rebuilt;
    }

    /** Advances tile residency around world-space `(focusX, focusZ)`. */
    update(focusX: number, focusZ: number): SceneFieldTileSyncStats {
        const result = this._governor.update(focusX, focusZ);

        for (const op of result.evicted) {
            const key = createFieldTileKey(op.coord);
            const entry = this._activeMeshes.get(key);
            if (entry) {
                this._host.removeMesh?.(entry.meshId);
                this._activeMeshes.delete(key);
            }
        }

        let committed = 0;
        let rebuilt = 0;

        for (const op of result.committed) {
            if (this._registerTileMesh(op.coord, op.lod)) {
                committed += 1;
            }
        }

        for (const op of result.rebuilt) {
            if (this._registerTileMesh(op.coord, op.lod)) {
                rebuilt += 1;
            }
        }

        return Object.freeze({
            committed,
            rebuilt,
            evicted: result.evicted.length,
            activeTiles: this._activeMeshes.size,
            poolHits: this._pool.stats().float32Hits,
        });
    }

    dispose(): void {
        for (const entry of this._activeMeshes.values()) {
            this._host.removeMesh?.(entry.meshId);
        }
        this._activeMeshes.clear();
        this._governor.reset();
        this._pool.clear();
    }

    private _registerTileMesh(coord: FieldTileCoord, lod: FieldTileLod): boolean {
        const originCellX = coord.tileX * this._tileSegments;
        const originCellZ = coord.tileZ * this._tileSegments;
        const lastCell = this._descriptor.resolution - 1;

        if (
            originCellX < 0 ||
            originCellZ < 0 ||
            originCellX >= lastCell ||
            originCellZ >= lastCell
        ) {
            return false;
        }

        const neighborLods: FieldTileNeighborLods = {
            north: this._activeMeshes.get(
                createFieldTileKey({ tileX: coord.tileX, tileZ: coord.tileZ - 1 })
            )?.lod,
            south: this._activeMeshes.get(
                createFieldTileKey({ tileX: coord.tileX, tileZ: coord.tileZ + 1 })
            )?.lod,
            west: this._activeMeshes.get(
                createFieldTileKey({ tileX: coord.tileX - 1, tileZ: coord.tileZ })
            )?.lod,
            east: this._activeMeshes.get(
                createFieldTileKey({ tileX: coord.tileX + 1, tileZ: coord.tileZ })
            )?.lod,
        };

        const tileData = buildFieldTileVertices(this._heightmap, this._descriptor, {
            originCellX,
            originCellZ,
            tileSegments: this._tileSegments,
            lod,
            neighborLods,
        });
        const indices = getSharedFieldTileIndices(this._tileSegments, lod);

        const interleaved = this._pool.acquireFloat32(tileData.vertexCount * VERTEX_STRIDE_FLOATS);
        for (let i = 0; i < tileData.vertexCount; i += 1) {
            const p = i * 3;
            const u = i * 2;
            const out = i * VERTEX_STRIDE_FLOATS;
            interleaved[out] = tileData.positions[p]!;
            interleaved[out + 1] = tileData.positions[p + 1]!;
            interleaved[out + 2] = tileData.positions[p + 2]!;
            interleaved[out + 3] = tileData.normals[p]!;
            interleaved[out + 4] = tileData.normals[p + 1]!;
            interleaved[out + 5] = tileData.normals[p + 2]!;
            interleaved[out + 6] = tileData.uvs[u]!;
            interleaved[out + 7] = tileData.uvs[u + 1]!;
        }

        const meshId = createTileMeshId(this._prefix, coord);
        this._host.registerMesh({
            id: meshId,
            vertices: interleaved as Float32Array<ArrayBuffer>,
            attributes: [
                { semantic: 'position', componentCount: 3, offset: 0, stride: VERTEX_STRIDE_BYTES },
                { semantic: 'normal', componentCount: 3, offset: 12, stride: VERTEX_STRIDE_BYTES },
                { semantic: 'uv0', componentCount: 2, offset: 24, stride: VERTEX_STRIDE_BYTES },
            ],
            indices: indices as Uint16Array<ArrayBuffer> | Uint32Array<ArrayBuffer>,
            vertexCount: tileData.vertexCount,
            topology: 'triangles',
        });
        this._pool.releaseFloat32(interleaved);

        this._activeMeshes.set(createFieldTileKey(coord), { meshId, coord, lod });
        return true;
    }
}
