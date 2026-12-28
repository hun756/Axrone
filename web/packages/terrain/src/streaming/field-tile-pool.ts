/**
 * Axrone `WorldField` zero-GC streaming primitives:
 * 1. `FieldBufferPool`: exact-size typed-array bucket pool that eliminates GC
 *    pauses during continuous camera flight/tile streaming.
 * 2. `FieldTileCacheStore` + `MemoryFieldTileCache`: strict byte-budgeted LRU
 *    binary tile cache for `.wfz` packets.
 * 3. `OpfsFieldTileCache`: optional Origin Private File System adapter for
 *    persistent zero-egress disk caching in modern browsers.
 * 4. `collectTransferableBuffers`: extracts unique `ArrayBuffer` references
 *    for zero-copy WebWorker `postMessage` transfers.
 */

export interface FieldBufferPoolStats {
    readonly float32Hits: number;
    readonly float32Misses: number;
    readonly uint8Hits: number;
    readonly uint8Misses: number;
    readonly pooledFloat32Arrays: number;
    readonly pooledUint8Arrays: number;
    readonly pooledBytes: number;
}

export interface FieldBufferPoolOptions {
    /** Maximum cached arrays kept per length bucket. Defaults to `16`. */
    readonly maxPerBucket?: number;
}

/** Exact-size typed-array pool avoiding repeated heap allocations per tile. */
export class FieldBufferPool {
    private readonly _maxPerBucket: number;
    private readonly _float32Buckets = new Map<number, Float32Array[]>();
    private readonly _uint8Buckets = new Map<number, Uint8Array[]>();
    private _float32Hits = 0;
    private _float32Misses = 0;
    private _uint8Hits = 0;
    private _uint8Misses = 0;

    constructor(options: FieldBufferPoolOptions = {}) {
        this._maxPerBucket = Math.max(1, Math.trunc(options.maxPerBucket ?? 16));
    }

    acquireFloat32(length: number): Float32Array {
        const bucket = this._float32Buckets.get(length);
        if (bucket && bucket.length > 0) {
            this._float32Hits += 1;
            return bucket.pop()!;
        }
        this._float32Misses += 1;
        return new Float32Array(length);
    }

    releaseFloat32(buffer: Float32Array): void {
        if (buffer.byteLength === 0) return;
        let bucket = this._float32Buckets.get(buffer.length);
        if (!bucket) {
            bucket = [];
            this._float32Buckets.set(buffer.length, bucket);
        }
        if (bucket.length < this._maxPerBucket) {
            bucket.push(buffer);
        }
    }

    acquireUint8(length: number): Uint8Array {
        const bucket = this._uint8Buckets.get(length);
        if (bucket && bucket.length > 0) {
            this._uint8Hits += 1;
            return bucket.pop()!;
        }
        this._uint8Misses += 1;
        return new Uint8Array(length);
    }

    releaseUint8(buffer: Uint8Array): void {
        if (buffer.byteLength === 0) return;
        let bucket = this._uint8Buckets.get(buffer.length);
        if (!bucket) {
            bucket = [];
            this._uint8Buckets.set(buffer.length, bucket);
        }
        if (bucket.length < this._maxPerBucket) {
            bucket.push(buffer);
        }
    }

    clear(): void {
        this._float32Buckets.clear();
        this._uint8Buckets.clear();
    }

    stats(): FieldBufferPoolStats {
        let pooledFloat32Arrays = 0;
        let pooledUint8Arrays = 0;
        let pooledBytes = 0;

        for (const [len, bucket] of this._float32Buckets) {
            pooledFloat32Arrays += bucket.length;
            pooledBytes += bucket.length * len * 4;
        }
        for (const [len, bucket] of this._uint8Buckets) {
            pooledUint8Arrays += bucket.length;
            pooledBytes += bucket.length * len;
        }

        return Object.freeze({
            float32Hits: this._float32Hits,
            float32Misses: this._float32Misses,
            uint8Hits: this._uint8Hits,
            uint8Misses: this._uint8Misses,
            pooledFloat32Arrays,
            pooledUint8Arrays,
            pooledBytes,
        });
    }
}

/** Async binary cache contract for `.wfz` tiles (Memory / OPFS / IndexedDB). */
export interface FieldTileCacheStore {
    get(key: string): Promise<Uint8Array | null>;
    set(key: string, bytes: Uint8Array): Promise<void>;
    delete(key: string): Promise<void>;
    clear(): Promise<void>;
}

/** Byte-budgeted in-memory LRU cache for `.wfz` binary tiles. */
export class MemoryFieldTileCache implements FieldTileCacheStore {
    private readonly _maxBytes: number;
    private readonly _entries = new Map<string, Uint8Array>();
    private _currentBytes = 0;

    constructor(maxBytes = 16 * 1024 * 1024) {
        this._maxBytes = Math.max(1, Math.trunc(maxBytes));
    }

    get currentBytes(): number {
        return this._currentBytes;
    }

    get size(): number {
        return this._entries.size;
    }

    async get(key: string): Promise<Uint8Array | null> {
        const existing = this._entries.get(key);
        if (!existing) {
            return null;
        }
        // Promote to most-recently-used position.
        this._entries.delete(key);
        this._entries.set(key, existing);
        return existing;
    }

    async set(key: string, bytes: Uint8Array): Promise<void> {
        if (bytes.byteLength > this._maxBytes) {
            return;
        }

        const existing = this._entries.get(key);
        if (existing) {
            this._currentBytes -= existing.byteLength;
            this._entries.delete(key);
        }

        while (this._currentBytes + bytes.byteLength > this._maxBytes && this._entries.size > 0) {
            const oldestKey = this._entries.keys().next().value;
            if (oldestKey === undefined) break;
            const oldest = this._entries.get(oldestKey)!;
            this._currentBytes -= oldest.byteLength;
            this._entries.delete(oldestKey);
        }

        this._entries.set(key, bytes);
        this._currentBytes += bytes.byteLength;
    }

    async delete(key: string): Promise<void> {
        const existing = this._entries.get(key);
        if (!existing) return;
        this._currentBytes -= existing.byteLength;
        this._entries.delete(key);
    }

    async clear(): Promise<void> {
        this._entries.clear();
        this._currentBytes = 0;
    }
}

const sanitizeOpfsFileName = (key: string): string =>
    key.replace(/[^a-zA-Z0-9._-]+/g, '_') + '.wfz';

/**
 * Browser Origin Private File System (OPFS) cache adapter for persistent
 * `.wfz` tile storage across reloads. Gracefully degrades to `null` / no-op
 * when OPFS is unavailable (e.g. non-secure contexts or SSR/Node).
 */
export class OpfsFieldTileCache implements FieldTileCacheStore {
    private readonly _directoryName: string;
    private _dirPromise: Promise<FileSystemDirectoryHandle | null> | null = null;

    constructor(directoryName = 'axrone-worldfield-cache') {
        this._directoryName = directoryName;
    }

    private _getDirectory(): Promise<FileSystemDirectoryHandle | null> {
        if (this._dirPromise) {
            return this._dirPromise;
        }

        this._dirPromise = (async () => {
            try {
                const storage = globalThis.navigator?.storage;
                if (!storage || typeof storage.getDirectory !== 'function') {
                    return null;
                }
                const root = await storage.getDirectory();
                return await root.getDirectoryHandle(this._directoryName, { create: true });
            } catch {
                return null;
            }
        })();

        return this._dirPromise;
    }

    async get(key: string): Promise<Uint8Array | null> {
        const dir = await this._getDirectory();
        if (!dir) return null;
        try {
            const handle = await dir.getFileHandle(sanitizeOpfsFileName(key), { create: false });
            const file = await handle.getFile();
            return new Uint8Array(await file.arrayBuffer());
        } catch {
            return null;
        }
    }

    async set(key: string, bytes: Uint8Array): Promise<void> {
        const dir = await this._getDirectory();
        if (!dir) return;
        try {
            const handle = await dir.getFileHandle(sanitizeOpfsFileName(key), { create: true });
            const writable = await handle.createWritable();
            const copy = new Uint8Array(bytes.byteLength);
            copy.set(bytes);
            await writable.write(copy);
            await writable.close();
        } catch {
            // Quota exhaustion or transient storage failure must not break rendering.
        }
    }

    async delete(key: string): Promise<void> {
        const dir = await this._getDirectory();
        if (!dir) return;
        try {
            await dir.removeEntry(sanitizeOpfsFileName(key));
        } catch {
            // Missing entry is a no-op.
        }
    }

    async clear(): Promise<void> {
        const dir = await this._getDirectory();
        if (!dir) return;
        try {
            const storage = globalThis.navigator?.storage;
            if (!storage || typeof storage.getDirectory !== 'function') return;
            const root = await storage.getDirectory();
            await root.removeEntry(this._directoryName, { recursive: true });
            this._dirPromise = null;
        } catch {
            // Ignore cleanup errors.
        }
    }
}

/**
 * Extracts unique backing `ArrayBuffer` instances from typed arrays so
 * WebWorker messages can move decoded tile buffers with zero copying.
 */
export const collectTransferableBuffers = (
    views: readonly ArrayBufferView[]
): ArrayBuffer[] => {
    const seen = new Set<ArrayBuffer>();
    for (const view of views) {
        if (view.buffer instanceof ArrayBuffer) {
            seen.add(view.buffer);
        }
    }
    return [...seen];
};
