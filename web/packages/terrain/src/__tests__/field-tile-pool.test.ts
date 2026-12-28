import { describe, expect, it } from 'vitest';
import {
    FieldBufferPool,
    MemoryFieldTileCache,
    collectTransferableBuffers,
} from '../index';

describe('FieldBufferPool', () => {
    it('reuses released buffers of matching length and enforces maxPerBucket', () => {
        const pool = new FieldBufferPool({ maxPerBucket: 1 });

        const a = pool.acquireFloat32(64);
        const b = pool.acquireFloat32(64);
        expect(a).not.toBe(b);

        pool.releaseFloat32(a);
        pool.releaseFloat32(b); // dropped due to maxPerBucket=1

        const reused = pool.acquireFloat32(64);
        expect(reused).toBe(a);

        const u8 = pool.acquireUint8(128);
        pool.releaseUint8(u8);
        expect(pool.acquireUint8(128)).toBe(u8);

        const stats = pool.stats();
        expect(stats.float32Hits).toBe(1);
        expect(stats.float32Misses).toBe(2);
        expect(stats.uint8Hits).toBe(1);
        expect(stats.pooledBytes).toBe(0);
    });
});

describe('MemoryFieldTileCache (LRU)', () => {
    it('evicts least-recently-used entries when exceeding byte budget', async () => {
        const cache = new MemoryFieldTileCache(10);

        await cache.set('a', new Uint8Array(4));
        await cache.set('b', new Uint8Array(4));
        expect(await cache.get('a')).not.toBeNull(); // promote 'a'

        await cache.set('c', new Uint8Array(4)); // must evict 'b', not 'a'
        expect(await cache.get('b')).toBeNull();
        expect(await cache.get('a')).not.toBeNull();
        expect(await cache.get('c')).not.toBeNull();
        expect(cache.currentBytes).toBe(8);

        await cache.clear();
        expect(cache.size).toBe(0);
        expect(cache.currentBytes).toBe(0);
    });
});

describe('collectTransferableBuffers', () => {
    it('deduplicates shared backing ArrayBuffers for zero-copy transfer', () => {
        const shared = new ArrayBuffer(32);
        const viewA = new Float32Array(shared, 0, 4);
        const viewB = new Float32Array(shared, 16, 4);
        const separate = new Uint8Array(8);

        const transferables = collectTransferableBuffers([viewA, viewB, separate]);
        expect(transferables).toHaveLength(2);
        expect(transferables).toContain(shared);
        expect(transferables).toContain(separate.buffer);
    });
});
