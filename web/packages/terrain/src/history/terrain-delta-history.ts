import { TerrainError, TerrainErrorCode } from '../errors';
import type { TerrainDescriptor } from '../types';

/**
 * Tile-based delta history for terrain brush strokes (`sculpt`, `paint`,
 * `hole`, `foliage`).
 *
 * Instead of cloning full `Float32Array` / `Uint8Array` buffers on every
 * stroke, `TerrainDeltaStroke` captures only the `tileSize × tileSize` tiles
 * touched by the brush (each tile once per stroke). Calling `swap(buffer)`
 * exchanges stored tiles with the live buffer in place, turning an undo entry
 * directly into its own redo entry with zero heap allocation.
 */
export type TerrainDeltaChannel = 'sculpt' | 'paint' | 'hole' | 'foliage';
export type TerrainDeltaBuffer = Float32Array | Uint8Array;

export interface TerrainDeltaHistoryOptions {
    /** Maximum number of stroke entries retained in the undo stack (default: `32`). */
    readonly maxEntries?: number;
    /** Soft RAM budget in bytes across undo + redo stacks (default: `16 MiB`). */
    readonly maxMemoryBytes?: number;
}

const DEFAULT_TILE_SIZE = 16;
const DEFAULT_MAX_ENTRIES = 32;
const DEFAULT_MAX_MEMORY_BYTES = 16 * 1024 * 1024;

export class TerrainDeltaStroke {
    private readonly _tiles = new Map<number, TerrainDeltaBuffer>();
    private readonly _stride: number;
    private readonly _tileSize: number;
    private _byteLength = 0;

    constructor(
        readonly channel: TerrainDeltaChannel,
        readonly side: number,
        readonly layer = 0,
        tileSize = DEFAULT_TILE_SIZE
    ) {
        if (!Number.isInteger(side) || side <= 0) {
            throw new TerrainError(
                `Invalid delta stroke side: ${side}. Expected a positive integer.`,
                TerrainErrorCode.VALIDATION_FAILED,
                { side }
            );
        }
        if (!Number.isInteger(tileSize) || tileSize <= 0) {
            throw new TerrainError(
                `Invalid delta tileSize: ${tileSize}. Expected a positive integer.`,
                TerrainErrorCode.VALIDATION_FAILED,
                { tileSize }
            );
        }
        this._stride = channel === 'paint' ? 4 : 1;
        this._tileSize = tileSize;
    }

    get tileCount(): number {
        return this._tiles.size;
    }

    get byteLength(): number {
        return this._byteLength;
    }

    /** Captures any untouched tiles overlapping normalized `(u, v)` + world `radius`. */
    capture(
        data: TerrainDeltaBuffer,
        descriptor: TerrainDescriptor,
        u: number,
        v: number,
        radius: number
    ): void {
        this._validate(data);
        const side = this.side;
        const stride = this._stride;
        const tile = this._tileSize;

        // +2 cell halo covers both vertex and cell grids across tile seams.
        const xRadius = (radius * side) / descriptor.width + 2;
        const zRadius = (radius * side) / descriptor.length + 2;
        const x0 = Math.max(0, Math.floor((u * side - xRadius) / tile) * tile);
        const z0 = Math.max(0, Math.floor((v * side - zRadius) / tile) * tile);
        const x1 = Math.min(side - 1, u * side + xRadius);
        const z1 = Math.min(side - 1, v * side + zRadius);

        for (let z = z0; z <= z1; z += tile) {
            const tileHeight = Math.min(tile, side - z);
            for (let x = x0; x <= x1; x += tile) {
                const key = z * side + x;
                if (this._tiles.has(key)) continue;

                const rowStride = Math.min(tile, side - x) * stride;
                const length = rowStride * tileHeight;
                const snapshot: TerrainDeltaBuffer =
                    data instanceof Float32Array
                        ? new Float32Array(length)
                        : new Uint8Array(length);

                for (let row = 0; row < tileHeight; row += 1) {
                    const srcStart = (key + row * side) * stride;
                    snapshot.set(data.subarray(srcStart, srcStart + rowStride), row * rowStride);
                }

                this._tiles.set(key, snapshot);
                this._byteLength += snapshot.byteLength;
            }
        }
    }

    /** Swaps captured tiles with `data` in place, inverting undo ↔ redo with zero allocations. */
    swap(data: TerrainDeltaBuffer): void {
        this._validate(data);
        const side = this.side;
        const stride = this._stride;
        const tileSize = this._tileSize;

        for (const [key, tile] of this._tiles) {
            const tileX = key % side;
            const rowStride = Math.min(tileSize, side - tileX) * stride;
            let dstStart = key * stride;
            for (let i = 0; i < tile.length; i += rowStride, dstStart += side * stride) {
                for (let j = 0; j < rowStride; j += 1) {
                    const live = data[dstStart + j]!;
                    data[dstStart + j] = tile[i + j]!;
                    tile[i + j] = live;
                }
            }
        }
    }

    private _validate(data: TerrainDeltaBuffer): void {
        const expected = this.side * this.side * this._stride;
        const isFloat = data instanceof Float32Array;
        if (data.length !== expected || isFloat !== (this.channel === 'sculpt')) {
            throw new TerrainError(
                `Terrain delta buffer mismatch (expected ${expected} ${this.channel === 'sculpt' ? 'Float32' : 'Uint8'} elements).`,
                TerrainErrorCode.VALIDATION_FAILED,
                { channel: this.channel, expected, actual: data.length }
            );
        }
    }
}

export class TerrainDeltaHistory {
    private readonly _maxEntries: number;
    private readonly _maxMemoryBytes: number;
    private readonly _undo: TerrainDeltaStroke[] = [];
    private readonly _redo: TerrainDeltaStroke[] = [];

    constructor(options: TerrainDeltaHistoryOptions = {}) {
        this._maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
        this._maxMemoryBytes = Math.max(4096, options.maxMemoryBytes ?? DEFAULT_MAX_MEMORY_BYTES);
    }

    get canUndo(): boolean {
        return this._undo.length > 0;
    }

    get canRedo(): boolean {
        return this._redo.length > 0;
    }

    get undoCount(): number {
        return this._undo.length;
    }

    get redoCount(): number {
        return this._redo.length;
    }

    get totalBytes(): number {
        let sum = 0;
        for (let i = 0; i < this._undo.length; i += 1) sum += this._undo[i]!.byteLength;
        for (let i = 0; i < this._redo.length; i += 1) sum += this._redo[i]!.byteLength;
        return sum;
    }

    push(stroke: TerrainDeltaStroke): void {
        if (stroke.tileCount === 0) return;
        this._undo.push(stroke);
        this._redo.length = 0;
        this._enforceBudgets();
    }

    popUndo(): TerrainDeltaStroke | null {
        const stroke = this._undo.pop() ?? null;
        if (stroke) {
            this._redo.push(stroke);
        }
        return stroke;
    }

    popRedo(): TerrainDeltaStroke | null {
        const stroke = this._redo.pop() ?? null;
        if (stroke) {
            this._undo.push(stroke);
        }
        return stroke;
    }

    clear(): void {
        this._undo.length = 0;
        this._redo.length = 0;
    }

    private _enforceBudgets(): void {
        while (this._undo.length > this._maxEntries) {
            this._undo.shift();
        }
        while (this._undo.length > 1 && this.totalBytes > this._maxMemoryBytes) {
            this._undo.shift();
        }
    }
}
