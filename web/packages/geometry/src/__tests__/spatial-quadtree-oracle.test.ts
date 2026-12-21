import { describe, expect, it } from 'vitest';
import { QuadTree, SpatialBoundsError, SpatialMutationError } from '@axrone/geometry';
import type { QuadHandle, QuadTreeConfig } from '@axrone/geometry';

type Bounds2D = readonly [{ x: number; y: number }, { x: number; y: number }];

interface Item {
    id: number;
    box: Bounds2D;
}

const WORLD: Bounds2D = [
    { x: 0, y: 0 },
    { x: 1000, y: 1000 },
];

function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function boxOf(x1: number, y1: number, x2: number, y2: number): Bounds2D {
    return [
        { x: x1, y: y1 },
        { x: x2, y: y2 },
    ];
}

function randomBox(rnd: () => number, maxSize: number): Bounds2D {
    const sizeX = rnd() < 0.05 ? 0 : rnd() * maxSize;
    const sizeY = rnd() < 0.05 ? 0 : rnd() * maxSize;
    const x = rnd() * (1000 - sizeX);
    const y = rnd() * (1000 - sizeY);
    return boxOf(x, y, x + sizeX, y + sizeY);
}

function makeItems(count: number, seed: number, maxSize: number, bigEvery = 0): Item[] {
    const rnd = mulberry32(seed);
    const items: Item[] = [];
    for (let i = 0; i < count; i++) {
        const size = bigEvery > 0 && i % bigEvery === 0 ? 800 : maxSize;
        items.push({ id: i, box: randomBox(rnd, size) });
    }
    return items;
}

function randomRegion(rnd: () => number, maxHalf: number): Bounds2D {
    const cx = rnd() * 1000;
    const cy = rnd() * 1000;
    const hx = 5 + rnd() * maxHalf;
    const hy = 5 + rnd() * maxHalf;
    return boxOf(cx - hx, cy - hy, cx + hx, cy + hy);
}

function bruteOverlap(items: readonly Item[], region: Bounds2D): number[] {
    const [min, max] = region;
    return items
        .filter((it) => {
            const [imin, imax] = it.box;
            return imin.x <= max.x && imax.x >= min.x && imin.y <= max.y && imax.y >= min.y;
        })
        .map((it) => it.id)
        .sort((a, b) => a - b);
}

function bruteContains(items: readonly Item[], region: Bounds2D): number[] {
    const [min, max] = region;
    return items
        .filter((it) => {
            const [imin, imax] = it.box;
            return min.x <= imin.x && imax.x <= max.x && min.y <= imin.y && imax.y <= max.y;
        })
        .map((it) => it.id)
        .sort((a, b) => a - b);
}

function brutePoint(items: readonly Item[], x: number, y: number): number[] {
    return items
        .filter((it) => {
            const [imin, imax] = it.box;
            return x >= imin.x && x <= imax.x && y >= imin.y && y <= imax.y;
        })
        .map((it) => it.id)
        .sort((a, b) => a - b);
}

function pointToBoxDistanceSq(px: number, py: number, box: Bounds2D): number {
    const [min, max] = box;
    const dx = px < min.x ? min.x - px : px > max.x ? px - max.x : 0;
    const dy = py < min.y ? min.y - py : py > max.y ? py - max.y : 0;
    return dx * dx + dy * dy;
}

function bruteCircle(items: readonly Item[], cx: number, cy: number, radius: number): number[] {
    const rSq = radius * radius;
    return items
        .filter((it) => pointToBoxDistanceSq(cx, cy, it.box) <= rSq)
        .map((it) => it.id)
        .sort((a, b) => a - b);
}

function bruteNearestDistanceSq(items: readonly Item[], x: number, y: number): number {
    let best = Number.POSITIVE_INFINITY;
    for (const it of items) {
        const d = pointToBoxDistanceSq(x, y, it.box);
        if (d < best) best = d;
    }
    return best;
}

function bruteRayBox(
    ox: number,
    oy: number,
    dx: number,
    dy: number,
    maxDistance: number,
    box: Bounds2D
): number {
    const [min, max] = box;
    let tMin = 0;
    let tMax = maxDistance;

    if (dx === 0) {
        if (ox < min.x || ox > max.x) return -1;
    } else {
        let t1 = (min.x - ox) / dx;
        let t2 = (max.x - ox) / dx;
        if (t1 > t2) {
            const tmp = t1;
            t1 = t2;
            t2 = tmp;
        }
        if (t1 > tMin) tMin = t1;
        if (t2 < tMax) tMax = t2;
        if (tMin > tMax) return -1;
    }

    if (dy === 0) {
        if (oy < min.y || oy > max.y) return -1;
    } else {
        let t1 = (min.y - oy) / dy;
        let t2 = (max.y - oy) / dy;
        if (t1 > t2) {
            const tmp = t1;
            t1 = t2;
            t2 = tmp;
        }
        if (t1 > tMin) tMin = t1;
        if (t2 < tMax) tMax = t2;
        if (tMin > tMax) return -1;
    }

    return tMin;
}

function normalizeDirection(dx: number, dy: number): { x: number; y: number } {
    const len = Math.hypot(dx, dy);
    return { x: dx / len, y: dy / len };
}

function bruteRaycast(
    items: readonly Item[],
    ox: number,
    oy: number,
    dirX: number,
    dirY: number,
    maxDistance: number
): { id: number; t: number }[] {
    const d = normalizeDirection(dirX, dirY);
    const hits: { id: number; t: number }[] = [];
    for (const it of items) {
        const t = bruteRayBox(ox, oy, d.x, d.y, maxDistance, it.box);
        if (t >= 0) hits.push({ id: it.id, t });
    }
    return hits;
}

function collectIds(
    tree: QuadTree<number>,
    query: Bounds2D
): { ids: number[]; count: number } {
    const ids: number[] = [];
    const count = tree.queryOverlaps(query, {
        visit(_handle, _minX, _minY, _maxX, _maxY, item) {
            ids.push(item);
            return true;
        },
    });
    return { ids: ids.sort((a, b) => a - b), count };
}

function collectIdsFor<T>(
    tree: QuadTree<number>,
    invoke: (visitor: {
        visit(
            handle: QuadHandle,
            minX: number,
            minY: number,
            maxX: number,
            maxY: number,
            item: number
        ): boolean;
    }) => number
): number[] {
    const ids: number[] = [];
    invoke({
        visit(_handle, _minX, _minY, _maxX, _maxY, item) {
            ids.push(item);
            return true;
        },
    });
    return ids.sort((a, b) => a - b);
}

const TIGHT_FINE: Partial<QuadTreeConfig> = {
    maxLeafItems: 4,
    maxDepth: 12,
    mergeThreshold: 2,
    placement: 'tight',
    initialNodeCapacity: 4,
    initialElementCapacity: 8,
};

const LOOSE_BALANCED: Partial<QuadTreeConfig> = {
    maxLeafItems: 8,
    maxDepth: 10,
    mergeThreshold: 4,
    placement: 'loose',
};

function buildTree(items: readonly Item[], config: Partial<QuadTreeConfig>): QuadTree<number> {
    const tree = new QuadTree<number>(WORLD, config);
    for (const it of items) {
        tree.insert(it.box, it.id);
    }
    return tree;
}

function verifyQueries(
    tree: QuadTree<number>,
    items: readonly Item[],
    rnd: () => number,
    rounds: number,
    includeRaycast: boolean
): void {
    for (let q = 0; q < rounds; q++) {
        const region = randomRegion(rnd, 120);
        const expectedOverlap = bruteOverlap(items, region);
        const { ids: gotOverlap, count } = collectIds(tree, region);
        expect(gotOverlap).toEqual(expectedOverlap);
        expect(count).toBe(expectedOverlap.length);
        expect(tree.countOverlaps(region)).toBe(expectedOverlap.length);
        expect(tree.anyOverlap(region)).toBe(expectedOverlap.length > 0);

        const handles: QuadHandle[] = [];
        expect(tree.collectOverlaps(region, handles)).toBe(expectedOverlap.length);
        expect(handles.length).toBe(expectedOverlap.length);

        const enumIds: number[] = [];
        for (const hit of tree.enumerateOverlaps(region)) {
            enumIds.push(hit.item);
        }
        expect(enumIds.sort((a, b) => a - b)).toEqual(expectedOverlap);

        expect(collectIdsFor(tree, (v) => tree.queryContains(region, v))).toEqual(
            bruteContains(items, region)
        );

        const px = rnd() * 1000;
        const py = rnd() * 1000;
        expect(collectIdsFor(tree, (v) => tree.queryPoint(px, py, v))).toEqual(
            brutePoint(items, px, py)
        );

        const cx = rnd() * 1000;
        const cy = rnd() * 1000;
        const radius = 10 + rnd() * 110;
        expect(collectIdsFor(tree, (v) => tree.queryCircle(cx, cy, radius, v))).toEqual(
            bruteCircle(items, cx, cy, radius)
        );

        const nx = rnd() * 1000;
        const ny = rnd() * 1000;
        const nearest = tree.findNearest({ x: nx, y: ny });
        if (items.length === 0) {
            expect(nearest).toBeNull();
        } else {
            const best = bruteNearestDistanceSq(items, nx, ny);
            expect(nearest).not.toBeNull();
            expect(nearest!.distanceSquared).toBeCloseTo(best, 3);
            expect(tree.isAlive(nearest!.handle)).toBe(true);
            expect(nearest!.item).toBeGreaterThanOrEqual(0);
        }

        if (includeRaycast) {
            const ox = rnd() * 1000;
            const oy = rnd() * 1000;
            const angle = rnd() * Math.PI * 2;
            const scale = rnd() < 0.5 ? 1 : 3.5;
            const dirX = Math.cos(angle) * scale;
            const dirY = Math.sin(angle) * scale;
            const maxDistance = 50 + rnd() * 450;
            const expectedHits = bruteRaycast(items, ox, oy, dirX, dirY, maxDistance).sort(
                (a, b) => a.t - b.t
            );

            const hits = tree.raycast({ x: ox, y: oy }, { x: dirX, y: dirY }, maxDistance);
            expect(hits.length).toBe(expectedHits.length);
            const expectedById = new Map(expectedHits.map((hit) => [hit.id, hit.t] as const));
            const seen = new Set<number>();
            for (let i = 0; i < hits.length; i++) {
                const hit = hits[i]!;
                expect(expectedById.has(hit.item)).toBe(true);
                expect(seen.has(hit.item)).toBe(false);
                seen.add(hit.item);
                expect(hit.distance).toBeCloseTo(expectedById.get(hit.item)!, 4);
                if (i > 0) {
                    expect(hit.distance).toBeGreaterThanOrEqual(hits[i - 1]!.distance);
                }
            }

            const first = tree.raycastFirst({ x: ox, y: oy }, { x: dirX, y: dirY }, maxDistance);
            if (expectedHits.length === 0) {
                expect(first).toBeNull();
            } else {
                expect(first).not.toBeNull();
                expect(first!.distance).toBeCloseTo(expectedHits[0]!.t, 4);
                expect(expectedById.has(first!.item)).toBe(true);
                expect(first!.distance).toBeCloseTo(expectedById.get(first!.item)!, 4);
            }
        }
    }
}

describe('QuadTree oracle', () => {
    it.each([256, 1024])('tight placement matches brute force (%i items)', (count) => {
        const items = makeItems(count, 0x9e3779b9 ^ count, 10, 17);
        const tree = buildTree(items, TIGHT_FINE);
        expect(tree.size).toBe(count);

        const rnd = mulberry32(0x1234 ^ count);
        verifyQueries(tree, items, rnd, 14, true);

        for (const it of items.slice(0, 8)) {
            const handle = tree.enumerateOverlaps(it.box).next().value;
            expect(handle).toBeDefined();
        }
    });

    it('loose placement matches brute force', () => {
        const items = makeItems(512, 0x5a5a5a5a, 12, 11);
        const tree = buildTree(items, LOOSE_BALANCED);
        expect(tree.size).toBe(512);

        const rnd = mulberry32(0x2222);
        verifyQueries(tree, items, rnd, 10, true);
    });

    it('straddling-heavy scene matches brute force', () => {
        const items = makeItems(128, 0xdeadbeef, 12, 2);
        const tree = buildTree(items, TIGHT_FINE);
        const rnd = mulberry32(0x3333);
        verifyQueries(tree, items, rnd, 14, true);
    });

    it('mixed mutations match brute force', () => {
        const rnd = mulberry32(0xc0ffee);
        const tree = new QuadTree<number>(WORLD, {
            ...TIGHT_FINE,
            initialNodeCapacity: 8,
            initialElementCapacity: 16,
        });

        const live = new Map<number, { box: Bounds2D; handle: QuadHandle }>();
        const dead: QuadHandle[] = [];
        let nextId = 0;

        const itemsList = () => {
            const out: Item[] = [];
            for (const [id, entry] of live) out.push({ id, box: entry.box });
            return out;
        };

        for (let i = 0; i < 64; i++) {
            const id = nextId++;
            const box = randomBox(rnd, 40);
            live.set(id, { box, handle: tree.insert(box, id) });
        }

        for (let op = 0; op < 180; op++) {
            const kind = Math.floor(rnd() * 6);
            if (kind === 0 || kind === 1) {
                const id = nextId++;
                const box = randomBox(rnd, rnd() < 0.2 ? 500 : 20);
                const handle = tree.insert(box, id);
                live.set(id, { box, handle });
            } else if (kind === 2 && live.size > 0) {
                const ids = [...live.keys()];
                const id = ids[Math.floor(rnd() * ids.length)]!;
                const entry = live.get(id)!;
                const outside = rnd() < 0.1;
                const moved = outside ? boxOf(-10, -10, 5, 5) : randomBox(rnd, 40);
                const replaced = rnd() < 0.5;
                const ok = replaced
                    ? tree.update(entry.handle, moved, id)
                    : tree.update(entry.handle, moved);
                expect(ok).toBe(!outside);
                if (!outside) {
                    live.set(id, { box: moved, handle: entry.handle });
                    expect(tree.tryGetBounds(entry.handle)).toEqual({
                        min: { x: moved[0].x, y: moved[0].y },
                        max: { x: moved[1].x, y: moved[1].y },
                    });
                }
            } else if (kind === 3 && live.size > 0) {
                const ids = [...live.keys()];
                const id = ids[Math.floor(rnd() * ids.length)]!;
                const entry = live.get(id)!;
                expect(tree.remove(entry.handle)).toBe(true);
                expect(tree.remove(entry.handle)).toBe(false);
                expect(tree.isAlive(entry.handle)).toBe(false);
                live.delete(id);
                dead.push(entry.handle);
            } else {
                const region = randomRegion(rnd, 120);
                const { ids } = collectIds(tree, region);
                expect(ids).toEqual(bruteOverlap(itemsList(), region));
                const nx = rnd() * 1000;
                const ny = rnd() * 1000;
                const nearest = tree.findNearest({ x: nx, y: ny });
                if (live.size === 0) {
                    expect(nearest).toBeNull();
                } else {
                    expect(nearest!.distanceSquared).toBeCloseTo(
                        bruteNearestDistanceSq(itemsList(), nx, ny),
                        3
                    );
                }
            }

            expect(tree.size).toBe(live.size);
        }

        for (const entry of live.values()) {
            expect(tree.isAlive(entry.handle)).toBe(true);
        }
        for (const handle of dead) {
            expect(tree.isAlive(handle)).toBe(false);
            expect(tree.tryGetBounds(handle)).toBeNull();
            expect(tree.tryGetItem(handle)).toBeUndefined();
        }
    });

    it('handle generations and clear epochs invalidate stale handles', () => {
        const rnd = mulberry32(0x777);
        const tree = new QuadTree<number>(WORLD, TIGHT_FINE);
        const retired: QuadHandle[] = [];
        let previous = null as QuadHandle | null;

        for (let i = 0; i < 64; i++) {
            const handle = tree.insert(randomBox(rnd, 5), i);
            expect(tree.remove(handle)).toBe(true);
            retired.push(handle);
            if (previous) {
                expect(handle.index).toBe(previous.index);
                expect(handle.generation).not.toBe(previous.generation);
            }
            previous = handle;
        }

        for (const handle of retired) {
            expect(tree.isAlive(handle)).toBe(false);
            expect(tree.remove(handle)).toBe(false);
            expect(tree.tryUpdateValue(handle, 1)).toBe(false);
        }

        const live = tree.insert(boxOf(1, 1, 2, 2), 999);
        expect(tree.isAlive(live)).toBe(true);
        tree.clear();
        expect(tree.isAlive(live)).toBe(false);
        expect(tree.size).toBe(0);

        const afterClear = tree.insert(boxOf(3, 3, 4, 4), 1);
        expect(afterClear.epoch).toBeGreaterThan(live.epoch);
        expect(tree.isAlive(afterClear)).toBe(true);
        expect(tree.isAlive(live)).toBe(false);
    });

    it('raycast handles axis-aligned grazing and interior origins', () => {
        const tree = new QuadTree<number>(WORLD);
        const boxes = [
            boxOf(10, 0, 20, 5),
            boxOf(10, 10, 20, 15),
            boxOf(30, 0, 40, 5),
        ];
        boxes.forEach((b, i) => tree.insert(b, i));

        const grazing = tree.raycast({ x: 0, y: 0 }, { x: 1, y: 0 });
        expect(grazing.map((h) => h.item)).toEqual([0, 2]);
        expect(grazing[0]!.distance).toBeCloseTo(10, 6);
        expect(grazing[1]!.distance).toBeCloseTo(30, 6);

        const upward = tree.raycast({ x: 0, y: 0 }, { x: 0, y: 1 });
        expect(upward).toEqual([]);

        const justOutside = tree.raycast({ x: 0, y: -0.001 }, { x: 1, y: 0 });
        expect(justOutside.length).toBe(0);

        const inside = new QuadTree<number>(WORLD);
        inside.insert(boxOf(40, 40, 60, 60), 7);
        const fromInside = inside.raycastFirst({ x: 50, y: 50 }, { x: 1, y: 0 }, 10);
        expect(fromInside?.item).toBe(7);
        expect(fromInside?.distance).toBe(0);
        expect(fromInside?.point).toEqual({ x: 50, y: 50 });

        const negative = tree.raycast({ x: 50, y: 2 }, { x: -1, y: 0 });
        expect(negative.map((h) => h.item)).toEqual([2, 0]);
        expect(negative[0]!.distance).toBeCloseTo(10, 6);
        expect(negative[0]!.normal).toEqual({ x: 1, y: 0 });

        const exact = tree.raycast({ x: 0, y: 2 }, { x: 1, y: 0 }, 10);
        expect(exact.length).toBe(1);
        const below = tree.raycast({ x: 0, y: 2 }, { x: 1, y: 0 }, 9.999);
        expect(below.length).toBe(0);
    });

    it('rejects invalid query inputs without mutating the tree', () => {
        const tree = buildTree(makeItems(16, 42, 8), TIGHT_FINE);
        const before = tree.size;
        expect(() => tree.query(boxOf(Number.NaN, 0, 1, 1))).toThrow(SpatialBoundsError);
        expect(() => tree.queryCircle(0, 0, -1, { visit: () => true })).toThrow(
            SpatialBoundsError
        );
        expect(() => tree.raycast({ x: 0, y: 0 }, { x: 0, y: 0 })).toThrow();
        expect(() => tree.findNearest({ x: Number.POSITIVE_INFINITY, y: 0 })).toThrow();
        expect(tree.size).toBe(before);

        const iter = tree.enumerateOverlaps(WORLD);
        expect(iter.next().done).toBe(false);
        tree.tryUpdateValue(tree.enumerateOverlaps(WORLD).next().value!.handle, 999);
        expect(() => iter.next()).toThrow(SpatialMutationError);
    });
});
