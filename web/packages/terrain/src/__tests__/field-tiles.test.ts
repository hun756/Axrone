import { describe, expect, it } from 'vitest';
import {
    FieldTileStreamingGovernor,
    buildFieldTileVertices,
    generateNoiseHeightmap,
    getSharedFieldTileIndices,
} from '../index';

describe('FieldTiles shared index buffers & seam-free normals', () => {
    it('caches and shares the exact same index buffer per (tileSegments, lod)', () => {
        const a = getSharedFieldTileIndices(16, 0);
        const b = getSharedFieldTileIndices(16, 0);
        const lod1 = getSharedFieldTileIndices(16, 1);
        const lod2 = getSharedFieldTileIndices(16, 2);

        expect(a).toBe(b);
        expect(a.length).toBe(16 * 16 * 6);
        expect(lod1.length).toBe(8 * 8 * 6);
        expect(lod2.length).toBe(4 * 4 * 6);
    });

    it('produces identical normals along the seam between adjacent tiles', () => {
        const descriptor = { width: 100, length: 100, maxHeight: 20, resolution: 33 as const };
        const heightmap = generateNoiseHeightmap(descriptor, { seed: 77, octaves: 3 });

        const leftTile = buildFieldTileVertices(heightmap, descriptor, {
            originCellX: 0,
            originCellZ: 0,
            tileSegments: 16,
            lod: 0,
        });
        const rightTile = buildFieldTileVertices(heightmap, descriptor, {
            originCellX: 16,
            originCellZ: 0,
            tileSegments: 16,
            lod: 0,
        });

        const side = leftTile.tileVerticesPerSide;
        for (let z = 0; z < side; z += 1) {
            const leftIdx = (z * side + (side - 1)) * 3;
            const rightIdx = (z * side + 0) * 3;
            expect(leftTile.normals[leftIdx]).toBeCloseTo(rightTile.normals[rightIdx]!, 6);
            expect(leftTile.normals[leftIdx + 1]).toBeCloseTo(rightTile.normals[rightIdx + 1]!, 6);
            expect(leftTile.normals[leftIdx + 2]).toBeCloseTo(rightTile.normals[rightIdx + 2]!, 6);
        }
    });
});

describe('FieldTileStreamingGovernor', () => {
    it('commits nearest tiles first, enforces budgets, rebuilds LOD, and evicts', () => {
        const governor = new FieldTileStreamingGovernor({
            tileSpan: 32,
            viewRadiusTiles: 2,
            lod0Radius: 0,
            lod1Radius: 1,
            maxCommitsPerUpdate: 3,
            maxRebuildsPerUpdate: 2,
            maxEvictsPerUpdate: 4,
        });

        const first = governor.update(0, 0);
        expect(first.committed).toHaveLength(3);
        expect(first.committed[0]!.coord).toEqual({ tileX: 0, tileZ: 0 });
        expect(first.committed[0]!.lod).toBe(0);
        expect(first.activeCount).toBe(3);

        // Move far away so previously active tiles fall outside view radius and get evicted
        const moved = governor.update(32 * 10, 32 * 10);
        expect(moved.evicted).toHaveLength(3);
        expect(moved.committed).toHaveLength(3);
        expect(moved.committed[0]!.coord).toEqual({ tileX: 10, tileZ: 10 });
    });
});
