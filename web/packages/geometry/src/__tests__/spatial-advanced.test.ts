import { describe, expect, it } from 'vitest';
import {
    QuadTree,
    Octree,
    SpatialError,
    SpatialBoundsError,
    SpatialItemError,
    SpatialConfigError,
    SpatialMutationError,
} from '@axrone/geometry';

// ─── QuadTree ───────────────────────────────────────────────────────────────

type QuadBounds2D = readonly [{ x: number; y: number }, { x: number; y: number }];

const qtBounds: QuadBounds2D = [
    { x: -50, y: -50 },
    { x: 50, y: 50 },
];

const box = (x1: number, y1: number, x2: number, y2: number): QuadBounds2D => [
    { x: x1, y: y1 },
    { x: x2, y: y2 },
];

describe('QuadTree – advanced', () => {
    describe('raycast', () => {
        it('returns hits sorted by distance with entry point and normal', () => {
            const qt = new QuadTree<string>(qtBounds);
            qt.insert(box(5, -1, 6, 1), 'near');
            qt.insert(box(20, -1, 21, 1), 'far');

            const hits = qt.raycast({ x: 0, y: 0 }, { x: 1, y: 0 });

            expect(hits.length).toBe(2);
            expect(hits[0]!.item).toBe('near');
            expect(hits[0]!.distance).toBeCloseTo(5, 5);
            expect(hits[0]!.point).toEqual({ x: 5, y: 0 });
            expect(hits[0]!.normal).toEqual({ x: -1, y: 0 });
            expect(hits[1]!.item).toBe('far');
            expect(hits[1]!.distance).toBeCloseTo(20, 5);
        });

        it('ignores items that are only within radius of the ray', () => {
            const qt = new QuadTree<string>(qtBounds);
            qt.insert(box(10, -1, 11, 1), 'off-ray');

            expect(qt.raycast({ x: 0, y: 0 }, { x: 0, y: 1 }, 20)).toEqual([]);
        });

        it('normalizes direction and respects maxDistance in world units', () => {
            const qt = new QuadTree<string>(qtBounds);
            qt.insert(box(5, -1, 6, 1), 'near');
            qt.insert(box(9, -1, 11, 1), 'ahead');

            const scaled = qt.raycast({ x: 0, y: 0 }, { x: 2, y: 0 });
            expect(scaled.length).toBe(2);
            expect(scaled[0]!.distance).toBeCloseTo(5, 5);

            const limited = qt.raycast({ x: 0, y: 0 }, { x: 1, y: 0 }, 9.5);
            expect(limited.map((h) => h.item)).toEqual(['near', 'ahead']);
            expect(qt.raycast({ x: 0, y: 0 }, { x: 1, y: 0 }, 8.9).length).toBe(1);
        });

        it('returns empty array when ray misses all items', () => {
            const qt = new QuadTree<string>(qtBounds);
            qt.insert(box(10, 10, 20, 20), 'item');

            expect(qt.raycast({ x: -60, y: 0 }, { x: -1, y: 0 }).length).toBe(0);
        });

        it('raycastFirst returns the closest hit or null', () => {
            const qt = new QuadTree<string>(qtBounds);
            qt.insert(box(20, -1, 21, 1), 'far');
            qt.insert(box(5, -1, 6, 1), 'near');

            const hit = qt.raycastFirst({ x: 0, y: 0 }, { x: 1, y: 0 });
            expect(hit?.item).toBe('near');
            expect(hit?.handle).toBeDefined();
            expect(qt.raycastFirst({ x: 0, y: 0 }, { x: -1, y: 0 })).toBeNull();
        });

        it('rejects degenerate rays', () => {
            const qt = new QuadTree<string>(qtBounds);
            expect(() => qt.raycast({ x: 0, y: 0 }, { x: 0, y: 0 })).toThrow(SpatialError);
            expect(() => qt.raycast({ x: 0, y: 0 }, { x: 1, y: 0 }, -1)).toThrow(SpatialError);
        });
    });

    describe('clear', () => {
        it('resets size and invalidates handles through the epoch', () => {
            const qt = new QuadTree<string>(qtBounds);
            const handle = qt.insert(box(0, 0, 1, 1), 'a');
            qt.clear();
            expect(qt.size).toBe(0);
            expect(qt.isAlive(handle)).toBe(false);
            expect(qt.stats.nodeCount).toBe(1);
            expect(qt.stats.depth).toBe(0);

            const next = qt.insert(box(2, 2, 3, 3), 'b');
            expect(next.epoch).toBeGreaterThan(handle.epoch);
            expect(qt.isAlive(next)).toBe(true);
        });
    });

    describe('subdivision and merge', () => {
        it('keeps straddling entries after subdivision', () => {
            const qt = new QuadTree<number>(box(0, 0, 1, 1), {
                maxLeafItems: 2,
                maxDepth: 4,
                mergeThreshold: 1,
            });
            qt.insert(box(0.4, 0.4, 0.6, 0.6), 0);
            for (let i = 0; i < 10; i++) {
                const p = 0.02 + i * 0.002;
                qt.insert(box(p, p, p + 0.001, p + 0.001), 1 + i);
            }

            expect(qt.stats.nodeCount).toBeGreaterThan(1);
            expect(qt.query(box(0.55, 0.55, 0.7, 0.7)).map((h) => h.item)).toEqual([0]);
        });

        it('collapses branches on remove when merge is enabled', () => {
            const qt = new QuadTree<string>(qtBounds, {
                maxLeafItems: 4,
                maxDepth: 8,
                mergeThreshold: 2,
            });
            const handles = [
                qt.insert(box(-30, -30, -25, -25), 'sw1'),
                qt.insert(box(25, -30, 30, -25), 'se'),
                qt.insert(box(-30, 25, -25, 30), 'nw'),
                qt.insert(box(25, 25, 30, 30), 'ne'),
                qt.insert(box(-40, -40, -35, -35), 'sw2'),
            ];

            expect(qt.stats.nodeCount).toBe(5);
            for (const h of handles) {
                expect(qt.remove(h)).toBe(true);
            }

            expect(qt.stats.nodeCount).toBe(1);
            expect(qt.stats.depth).toBe(0);
        });

        it('keeps nodes when merge is disabled', () => {
            const qt = new QuadTree<string>(qtBounds, {
                maxLeafItems: 4,
                maxDepth: 8,
                mergeThreshold: 0,
                mergeOnRemove: false,
            });
            const handles = [
                qt.insert(box(-30, -30, -25, -25), 'sw1'),
                qt.insert(box(25, -30, 30, -25), 'se'),
                qt.insert(box(-30, 25, -25, 30), 'nw'),
                qt.insert(box(25, 25, 30, 30), 'ne'),
                qt.insert(box(-40, -40, -35, -35), 'sw2'),
            ];

            expect(qt.stats.nodeCount).toBeGreaterThan(1);
            for (const h of handles) {
                expect(qt.remove(h)).toBe(true);
            }

            expect(qt.stats.nodeCount).toBeGreaterThan(1);
            expect(qt.stats.itemCount).toBe(0);
            expect(qt.insert(box(0, 0, 1, 1), 'again').epoch).toBeGreaterThan(0);
        });
    });

    describe('update', () => {
        it('moves an item between regions', () => {
            const qt = new QuadTree<string>(qtBounds, {
                maxLeafItems: 2,
                maxDepth: 6,
                mergeThreshold: 1,
            });
            const handle = qt.insert(box(-40, -40, -35, -35), 'mover');
            qt.insert(box(-30, -30, -25, -25), 'f1');
            qt.insert(box(-20, -20, -15, -15), 'f2');

            expect(qt.update(handle, box(20, 20, 25, 25))).toBe(true);
            const oldIds: string[] = [];
            qt.queryOverlaps(box(-45, -45, -10, -10), {
                visit(_handle, _minX, _minY, _maxX, _maxY, item) {
                    oldIds.push(item);
                    return true;
                },
            });
            expect(oldIds.sort()).toEqual(['f1', 'f2']);
            expect(qt.query(box(15, 15, 30, 30)).map((h) => h.item)).toEqual(['mover']);
            expect(qt.tryGetBounds(handle)).toEqual({
                min: { x: 20, y: 20 },
                max: { x: 25, y: 25 },
            });
            expect(qt.isAlive(handle)).toBe(true);
        });

        it('replaces the payload with update and tryUpdateValue', () => {
            const qt = new QuadTree<string>(qtBounds);
            const handle = qt.insert(box(0, 0, 1, 1), 'a');

            expect(qt.update(handle, box(5, 5, 6, 6), 'b')).toBe(true);
            expect(qt.tryGetItem(handle)).toBe('b');
            expect(qt.tryUpdateValue(handle, 'c')).toBe(true);
            expect(qt.tryGetItem(handle)).toBe('c');
            expect(qt.tryGetBounds(handle)).toEqual({
                min: { x: 5, y: 5 },
                max: { x: 6, y: 6 },
            });
        });

        it('rejects out-of-root moves and stale handles', () => {
            const qt = new QuadTree<string>(qtBounds);
            const handle = qt.insert(box(0, 0, 1, 1), 'a');

            expect(qt.update(handle, box(40, 40, 60, 60))).toBe(false);
            expect(qt.tryGetBounds(handle)).toEqual({
                min: { x: 0, y: 0 },
                max: { x: 1, y: 1 },
            });
            expect(() => qt.update(handle, box(5, 5, 1, 1))).toThrow(SpatialBoundsError);

            qt.remove(handle);
            expect(qt.update(handle, box(2, 2, 3, 3))).toBe(false);
            expect(qt.tryUpdateValue(handle, 'z')).toBe(false);
        });
    });

    describe('reserve and trimExcess', () => {
        it('reserves capacity and trims reclaimed storage', () => {
            const qt = new QuadTree<string>(qtBounds, {
                initialNodeCapacity: 4,
                initialElementCapacity: 4,
            });
            const initial = qt.stats.memoryUsage;
            qt.reserve(512);
            expect(qt.stats.memoryUsage).toBeGreaterThan(initial);
            expect(qt.insert(box(1, 1, 2, 2), 'a').epoch).toBeGreaterThan(0);
            qt.clear();
            const filled = qt.stats.memoryUsage;
            qt.trimExcess();
            expect(qt.stats.memoryUsage).toBeLessThan(filled);
            expect(qt.insert(box(3, 3, 4, 4), 'b').epoch).toBeGreaterThan(0);
            expect(() => qt.reserve(-1)).toThrow(SpatialConfigError);
        });
    });

    describe('enumeration and validation', () => {
        it('enumerates overlaps and fails fast on mutation', () => {
            const qt = new QuadTree<string>(qtBounds);
            qt.insert(box(1, 1, 2, 2), 'a');

            const iter = qt.enumerateOverlaps(qtBounds);
            const first = iter.next();
            expect(first.done).toBe(false);
            expect(first.value?.item).toBe('a');
            expect(first.value?.handle).toBeDefined();
            expect(first.value?.bounds).toEqual({
                min: { x: 1, y: 1 },
                max: { x: 2, y: 2 },
            });
            expect(iter.next().done).toBe(true);

            const fresh = qt.enumerateOverlaps(qtBounds);
            expect(fresh.next().done).toBe(false);
            qt.insert(box(5, 5, 6, 6), 'c');
            expect(() => fresh.next()).toThrow(SpatialMutationError);
        });

        it('validates bounds, rays and configuration', () => {
            const qt = new QuadTree<string>(qtBounds);
            expect(() => qt.insert(box(40, 40, 60, 60), 'oob')).toThrow(SpatialBoundsError);
            expect(qt.tryInsert(box(40, 40, 60, 60), 'oob')).toBeNull();
            expect(() => qt.insert(box(10, 10, 5, 5), 'inverted')).toThrow(SpatialBoundsError);
            expect(() =>
                qt.insert(
                    [
                        { x: Number.NaN, y: 0 },
                        { x: 1, y: 1 },
                    ],
                    'nan'
                )
            ).toThrow(SpatialBoundsError);
            expect(() => new QuadTree<string>(box(Number.NaN, 0, 10, 10))).toThrow(
                SpatialBoundsError
            );
            expect(() => new QuadTree<string>(box(5, 5, 5, 5))).toThrow(SpatialBoundsError);

            expect(() => new QuadTree<string>(qtBounds, { maxDepth: 0 })).toThrow(
                SpatialConfigError
            );
            expect(() => new QuadTree<string>(qtBounds, { maxLeafItems: 0 })).toThrow(
                SpatialConfigError
            );
            expect(
                () => new QuadTree<string>(qtBounds, { maxLeafItems: 4, mergeThreshold: 4 })
            ).toThrow(SpatialConfigError);
            expect(
                () => new QuadTree<string>(qtBounds, { initialElementCapacity: 3 })
            ).toThrow(SpatialConfigError);
        });
    });
});

// ─── Octree ─────────────────────────────────────────────────────────────────

type Bounds3D = readonly [
    { x: number; y: number; z: number },
    { x: number; y: number; z: number },
];

const otBounds: Bounds3D = [
    { x: -50, y: -50, z: -50 },
    { x: 50, y: 50, z: 50 },
];

describe('Octree – advanced', () => {
    describe('raycast', () => {
        it('returns hits sorted by distance', () => {
            const ot = new Octree<string>(otBounds);
            ot.insert(
                [
                    { x: 5, y: -1, z: -1 },
                    { x: 6, y: 1, z: 1 },
                ],
                'near'
            );
            ot.insert(
                [
                    { x: 30, y: -1, z: -1 },
                    { x: 31, y: 1, z: 1 },
                ],
                'far'
            );

            const hits = ot.raycast({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
            expect(hits.length).toBe(2);
            expect(hits[0]!.item).toBe('near');
            expect(hits[1]!.item).toBe('far');
        });

        it('returns empty when ray misses', () => {
            const ot = new Octree<string>(otBounds);
            ot.insert(
                [
                    { x: 10, y: 10, z: 10 },
                    { x: 20, y: 20, z: 20 },
                ],
                'item'
            );

            // Ray pointing away from the tree entirely
            const hits = ot.raycast({ x: -60, y: 0, z: 0 }, { x: -1, y: 0, z: 0 });
            expect(hits.length).toBe(0);
        });

        it('respects maxDistance', () => {
            const ot = new Octree<string>(otBounds);
            ot.insert(
                [
                    { x: 5, y: -1, z: -1 },
                    { x: 6, y: 1, z: 1 },
                ],
                'near'
            );
            ot.insert(
                [
                    { x: 40, y: -1, z: -1 },
                    { x: 41, y: 1, z: 1 },
                ],
                'far'
            );

            const hits = ot.raycast({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 10);
            expect(hits.length).toBe(1);
            expect(hits[0]!.item).toBe('near');
        });
    });

    describe('clear', () => {
        it('resets size to 0', () => {
            const ot = new Octree<string>(otBounds);
            ot.insert(
                [
                    { x: 0, y: 0, z: 0 },
                    { x: 1, y: 1, z: 1 },
                ],
                'a'
            );
            ot.clear();
            expect(ot.size).toBe(0);
        });
    });

    describe('rebuild', () => {
        it('preserves items after rebuild', () => {
            const ot = new Octree<string>(otBounds);
            ot.insert(
                [
                    { x: 0, y: 0, z: 0 },
                    { x: 1, y: 1, z: 1 },
                ],
                'a'
            );
            ot.insert(
                [
                    { x: 10, y: 10, z: 10 },
                    { x: 11, y: 11, z: 11 },
                ],
                'b'
            );

            ot.rebuild();
            expect(ot.size).toBe(2);

            const results = ot.query([
                { x: -1, y: -1, z: -1 },
                { x: 2, y: 2, z: 2 },
            ]);
            expect(results.map((r) => r.item)).toContain('a');
        });
    });

    describe('subdivision', () => {
        it('creates child nodes when exceeding maxItemsPerNode', () => {
            const ot = new Octree<string>(otBounds, {
                maxItemsPerNode: 2,
                maxDepth: 4,
                minNodeSize: 0.1,
            });

            for (let i = 0; i < 5; i++) {
                const offset = i * 8;
                ot.insert(
                    [
                        { x: offset, y: offset, z: offset },
                        { x: offset + 5, y: offset + 5, z: offset + 5 },
                    ],
                    `item-${i}`
                );
            }

            expect(ot.stats.nodeCount).toBeGreaterThan(1);
            expect(ot.stats.depth).toBeGreaterThan(0);
        });
    });

    describe('errors', () => {
        it('duplicate item throws SpatialItemError', () => {
            const ot = new Octree<string>(otBounds);
            const b: Bounds3D = [
                { x: 0, y: 0, z: 0 },
                { x: 1, y: 1, z: 1 },
            ];
            ot.insert(b, 'dup');
            expect(() => ot.insert(b, 'dup')).toThrow(SpatialItemError);
        });

        it('out-of-bounds item throws SpatialBoundsError', () => {
            const ot = new Octree<string>(otBounds);
            expect(() =>
                ot.insert(
                    [
                        { x: 200, y: 200, z: 200 },
                        { x: 300, y: 300, z: 300 },
                    ],
                    'oob'
                )
            ).toThrow(SpatialBoundsError);
        });

        it('inverted bounds throw SpatialBoundsError', () => {
            const ot = new Octree<string>(otBounds);
            expect(() =>
                ot.insert(
                    [
                        { x: 10, y: 10, z: 10 },
                        { x: 5, y: 5, z: 5 },
                    ],
                    'inverted'
                )
            ).toThrow(SpatialBoundsError);
        });

        it('invalid config throws SpatialConfigError', () => {
            expect(
                () => new Octree<string>(otBounds, { maxDepth: 0 })
            ).toThrow(SpatialConfigError);
            expect(
                () => new Octree<string>(otBounds, { minNodeSize: -5 })
            ).toThrow(SpatialConfigError);
        });
    });
});

// ─── Spatial error hierarchy ────────────────────────────────────────────────

describe('Spatial error hierarchy', () => {
    it('SpatialError is instanceof Error', () => {
        const err = new SpatialError('test');
        expect(err).toBeInstanceOf(Error);
        expect(err).toBeInstanceOf(SpatialError);
        expect(err.name).toBe('SpatialError');
    });

    it('SpatialBoundsError is instanceof SpatialError', () => {
        const err = new SpatialBoundsError('bounds', { foo: 1 });
        expect(err).toBeInstanceOf(Error);
        expect(err).toBeInstanceOf(SpatialError);
        expect(err).toBeInstanceOf(SpatialBoundsError);
        expect(err.name).toBe('SpatialBoundsError');
        expect(err.context).toEqual({ foo: 1 });
    });

    it('SpatialItemError is instanceof SpatialError', () => {
        const err = new SpatialItemError('item', { bar: 2 });
        expect(err).toBeInstanceOf(SpatialError);
        expect(err).toBeInstanceOf(SpatialItemError);
        expect(err.name).toBe('SpatialItemError');
        expect(err.context).toEqual({ bar: 2 });
    });

    it('SpatialConfigError is instanceof SpatialError', () => {
        const err = new SpatialConfigError('config');
        expect(err).toBeInstanceOf(SpatialError);
        expect(err).toBeInstanceOf(SpatialConfigError);
        expect(err.name).toBe('SpatialConfigError');
    });

    it('SpatialBoundsError is NOT instanceof SpatialItemError', () => {
        const err = new SpatialBoundsError('bounds');
        expect(err).not.toBeInstanceOf(SpatialItemError);
    });
});
