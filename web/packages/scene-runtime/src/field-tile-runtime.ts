import {
    FieldBufferPool,
    FieldTileStreamingGovernor,
    buildFieldTileVertices,
    createFieldTileKey,
    getSharedFieldTileIndices,
    type FieldTileCoord,
    type FieldTileLod,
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
    private readonly _heightmap: TerrainHeightmap;
    private readonly _tileSegments: number;
    private readonly _tileSpan: number;
    private readonly _tilesPerSide: number;
    private readonly _governor: FieldTileStreamingGovernor;
    private readonly _pool = new FieldBufferPool({ maxPerBucket: 16 });
    private readonly _activeMeshes = new Map<string, { meshId: string; lod: FieldTileLod }>();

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

        const tileData = buildFieldTileVertices(this._heightmap, this._descriptor, {
            originCellX,
            originCellZ,
            tileSegments: this._tileSegments,
            lod,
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

        this._activeMeshes.set(createFieldTileKey(coord), { meshId, lod });
        return true;
    }
}
