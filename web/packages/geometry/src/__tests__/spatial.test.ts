import { describe, it, expect } from 'vitest';
import { QuadTree, Octree, DEFAULT_QUAD_TREE_CONFIG } from '@axrone/geometry';

describe('Spatial Data Structures', () => {
    describe('QuadTree', () => {
        const bounds: readonly [{ x: number; y: number }, { x: number; y: number }] = [
            { x: 0, y: 0 },
            { x: 100, y: 100 },
        ];

        it('should insert items and return valid handles', () => {
            const quadTree = new QuadTree<string>(bounds);
            expect(quadTree.size).toBe(0);

            const handle = quadTree.insert(
                [
                    { x: 10, y: 10 },
                    { x: 20, y: 20 },
                ],
                'test-item'
            );

            expect(quadTree.size).toBe(1);
            expect(handle.epoch).toBeGreaterThan(0);
            expect(quadTree.isAlive(handle)).toBe(true);
            expect(quadTree.tryGetItem(handle)).toBe('test-item');
        });

        it('should query items and return copied bounds', () => {
            const quadTree = new QuadTree<string>(bounds);

            quadTree.insert(
                [
                    { x: 10, y: 10 },
                    { x: 20, y: 20 },
                ],
                'item1'
            );
            quadTree.insert(
                [
                    { x: 30, y: 30 },
                    { x: 40, y: 40 },
                ],
                'item2'
            );
            quadTree.insert(
                [
                    { x: 80, y: 80 },
                    { x: 90, y: 90 },
                ],
                'item3'
            );

            const results = quadTree.query([
                { x: 15, y: 15 },
                { x: 35, y: 35 },
            ]);

            expect(results.length).toBe(2);
            expect(results.map((r) => r.item)).toContain('item1');
            expect(results.map((r) => r.item)).toContain('item2');

            const hit = results.find((r) => r.item === 'item1')!;
            (hit.bounds.min as { x: number }).x = 1000;
            expect(quadTree.query([{ x: 15, y: 15 }, { x: 16, y: 16 }]).length).toBe(1);
        });

        it('should remove items by handle and reject stale handles', () => {
            const quadTree = new QuadTree<string>(bounds);

            const handle = quadTree.insert(
                [
                    { x: 10, y: 10 },
                    { x: 20, y: 20 },
                ],
                'test-item'
            );
            expect(quadTree.size).toBe(1);

            expect(quadTree.remove(handle)).toBe(true);
            expect(quadTree.size).toBe(0);
            expect(quadTree.isAlive(handle)).toBe(false);
            expect(quadTree.tryGetItem(handle)).toBeUndefined();
            expect(quadTree.tryGetBounds(handle)).toBeNull();
            expect(quadTree.remove(handle)).toBe(false);
        });

        it('should provide real statistics', () => {
            const quadTree = new QuadTree<string>(bounds);

            expect(quadTree.stats.nodeCount).toBe(1);
            expect(quadTree.stats.itemCount).toBe(0);
            expect(quadTree.stats.depth).toBe(0);
            expect(quadTree.stats.memoryUsage).toBeGreaterThan(0);

            const before = quadTree.stats.memoryUsage;
            quadTree.insert(
                [
                    { x: 1, y: 1 },
                    { x: 2, y: 2 },
                ],
                'a'
            );
            expect(quadTree.stats.itemCount).toBe(1);
            expect(quadTree.stats.memoryUsage).toBeGreaterThanOrEqual(before);
            expect(quadTree.size).toBe(1);
        });

        it('should expose default configuration explicitly', () => {
            const quadTree = new QuadTree<string>(bounds);
            expect(quadTree.config).toEqual(DEFAULT_QUAD_TREE_CONFIG);
            expect(quadTree.bounds).toEqual({ min: { x: 0, y: 0 }, max: { x: 100, y: 100 } });
        });
    });

    describe('Octree', () => {
        it('should create and insert items', () => {
            const bounds: readonly [
                { x: number; y: number; z: number },
                { x: number; y: number; z: number },
            ] = [
                { x: 0, y: 0, z: 0 },
                { x: 100, y: 100, z: 100 },
            ];

            const octree = new Octree<string>(bounds);

            expect(octree.size).toBe(0);

            const itemBounds: readonly [
                { x: number; y: number; z: number },
                { x: number; y: number; z: number },
            ] = [
                { x: 10, y: 10, z: 10 },
                { x: 20, y: 20, z: 20 },
            ];

            octree.insert(itemBounds, 'test-item');

            expect(octree.size).toBe(1);
        });

        it('should query items correctly', () => {
            const bounds: readonly [
                { x: number; y: number; z: number },
                { x: number; y: number; z: number },
            ] = [
                { x: 0, y: 0, z: 0 },
                { x: 100, y: 100, z: 100 },
            ];

            const octree = new Octree<string>(bounds);

            octree.insert(
                [
                    { x: 10, y: 10, z: 10 },
                    { x: 20, y: 20, z: 20 },
                ],
                'item1'
            );
            octree.insert(
                [
                    { x: 30, y: 30, z: 30 },
                    { x: 40, y: 40, z: 40 },
                ],
                'item2'
            );
            octree.insert(
                [
                    { x: 80, y: 80, z: 80 },
                    { x: 90, y: 90, z: 90 },
                ],
                'item3'
            );

            const queryBounds: readonly [
                { x: number; y: number; z: number },
                { x: number; y: number; z: number },
            ] = [
                { x: 15, y: 15, z: 15 },
                { x: 35, y: 35, z: 35 },
            ];

            const results = octree.query(queryBounds);

            expect(results.length).toBe(2);
            expect(results.map((r) => r.item)).toContain('item1');
            expect(results.map((r) => r.item)).toContain('item2');
        });

        it('should provide correct statistics', () => {
            const bounds: readonly [
                { x: number; y: number; z: number },
                { x: number; y: number; z: number },
            ] = [
                { x: 0, y: 0, z: 0 },
                { x: 100, y: 100, z: 100 },
            ];

            const octree = new Octree<string>(bounds);

            expect(octree.stats.nodeCount).toBe(1);
            expect(octree.stats.itemCount).toBe(0);
            expect(octree.stats.depth).toBe(0);
        });
    });

    describe('Factory Functions', () => {
        it('should create Octree with factory functions', () => {
            const bounds: readonly [
                { x: number; y: number; z: number },
                { x: number; y: number; z: number },
            ] = [
                { x: 0, y: 0, z: 0 },
                { x: 100, y: 100, z: 100 },
            ];

            const defaultOctree = Octree.create<string>(bounds);
            const smallObjectsOctree = Octree.createForSmallObjects<string>(bounds);
            const largeObjectsOctree = Octree.createForLargeObjects<string>(bounds);

            expect(defaultOctree.config.maxDepth).toBe(10);
            expect(smallObjectsOctree.config.maxDepth).toBe(8);
            expect(largeObjectsOctree.config.maxDepth).toBe(6);
        });
    });
});
