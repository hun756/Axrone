import { describe, expect, it, vi } from 'vitest';
import { WorldQueryExecutionRuntime } from '../component-system/core/world-query-execution-runtime';
import { Component } from '../component-system/core/component';
import { World } from '../component-system/core/world';

class Position extends Component {
    x = 0;
    y = 0;
}
class Velocity extends Component {
    dx = 0;
    dy = 0;
}

type TestRegistry = {
    Position: typeof Position;
    Velocity: typeof Velocity;
};

function createMockArchetype(
    id: string,
    entityCount: number,
    components: Record<string, any[]>
) {
    const componentMap = new Map<string, any>();
    for (const [name, dense] of Object.entries(components)) {
        componentMap.set(name, { dense });
    }

    return {
        id,
        entityCount,
        entities: Array.from({ length: entityCount }, (_, i) => i + 1),
        components: componentMap,
    };
}

describe('WorldQueryExecutionRuntime', () => {
    // ─── Empty results ──────────────────────────────────────────────

    describe('execute with no matching archetypes', () => {
        it('returns frozen empty array', () => {
            const runtime = new WorldQueryExecutionRuntime<TestRegistry>({
                queryRuntime: {
                    resolveMatchingArchetypes: () => [],
                } as any,
                getArchetype: () => undefined,
            });

            const result = runtime.execute('Position');
            expect(result).toEqual([]);
            expect(Object.isFrozen(result)).toBe(true);
        });
    });

    describe('execute with matching archetypes but all empty', () => {
        it('returns frozen empty array', () => {
            const runtime = new WorldQueryExecutionRuntime<TestRegistry>({
                queryRuntime: {
                    resolveMatchingArchetypes: () => ['Position'],
                } as any,
                getArchetype: () => createMockArchetype('Position', 0, {}) as any,
            });

            const result = runtime.execute('Position');
            expect(result).toEqual([]);
            expect(Object.isFrozen(result)).toBe(true);
        });
    });

    // ─── Archetype filtering ────────────────────────────────────────

    describe('execute with archetype missing some components', () => {
        it('skips archetypes that lack required components', () => {
            const archetypes = new Map<string, any>();
            archetypes.set(
                'Position',
                createMockArchetype('Position', 1, {
                    Position: [{ x: 1, y: 2 }],
                })
            );
            archetypes.set(
                'Velocity',
                createMockArchetype('Velocity', 1, {
                    Velocity: [{ dx: 3, dy: 4 }],
                })
            );

            const runtime = new WorldQueryExecutionRuntime<TestRegistry>({
                queryRuntime: {
                    resolveMatchingArchetypes: () => ['Position', 'Velocity'],
                } as any,
                getArchetype: (id: string) => archetypes.get(id),
            });

            // Query for Position+Velocity, but no archetype has both
            const result = runtime.execute('Position', 'Velocity');
            expect(result).toEqual([]);
        });
    });

    // ─── Happy path ─────────────────────────────────────────────────

    describe('execute happy path', () => {
        it('resolves archetypes and builds correct QueryResult array', () => {
            const posPool = [{ x: 1, y: 2 }, { x: 3, y: 4 }];
            const velPool = [{ dx: 10, dy: 20 }, { dx: 30, dy: 40 }];

            const archetype = createMockArchetype('Position|Velocity', 2, {
                Position: posPool,
                Velocity: velPool,
            });

            const runtime = new WorldQueryExecutionRuntime<TestRegistry>({
                queryRuntime: {
                    resolveMatchingArchetypes: () => ['Position|Velocity'],
                } as any,
                getArchetype: () => archetype as any,
            });

            const result = runtime.execute('Position', 'Velocity');

            expect(result).toHaveLength(2);
            expect(result[0]).toEqual({
                entity: 1,
                components: {
                    Position: { x: 1, y: 2 },
                    Velocity: { dx: 10, dy: 20 },
                },
            });
            expect(result[1]).toEqual({
                entity: 2,
                components: {
                    Position: { x: 3, y: 4 },
                    Velocity: { dx: 30, dy: 40 },
                },
            });
        });

        it('handles multiple matching archetypes', () => {
            const arch1 = createMockArchetype('Position', 1, {
                Position: [{ x: 1, y: 1 }],
            });
            const arch2 = createMockArchetype('Position|Velocity', 1, {
                Position: [{ x: 2, y: 2 }],
                Velocity: [{ dx: 5, dy: 5 }],
            });

            const archetypes = new Map<string, any>([
                ['Position', arch1],
                ['Position|Velocity', arch2],
            ]);

            const runtime = new WorldQueryExecutionRuntime<TestRegistry>({
                queryRuntime: {
                    resolveMatchingArchetypes: () => ['Position', 'Position|Velocity'],
                } as any,
                getArchetype: (id: string) => archetypes.get(id),
            });

            // Query for Position only - both archetypes match
            const result = runtime.execute('Position');

            expect(result).toHaveLength(2);
            expect(result[0]!.entity).toBe(1);
            expect(result[1]!.entity).toBe(1);
        });
    });

    // ─── onQueryResolved callback ───────────────────────────────────

    describe('onQueryResolved callback', () => {
        it('is called on every execute()', () => {
            const onQueryResolved = vi.fn();
            const runtime = new WorldQueryExecutionRuntime<TestRegistry>({
                queryRuntime: {
                    resolveMatchingArchetypes: () => [],
                } as any,
                getArchetype: () => undefined,
                onQueryResolved,
            });

            runtime.execute('Position');
            runtime.execute('Velocity');
            runtime.execute('Position', 'Velocity');

            expect(onQueryResolved).toHaveBeenCalledTimes(3);
        });

        it('is called even when no archetypes match', () => {
            const onQueryResolved = vi.fn();
            const runtime = new WorldQueryExecutionRuntime<TestRegistry>({
                queryRuntime: {
                    resolveMatchingArchetypes: () => [],
                } as any,
                getArchetype: () => undefined,
                onQueryResolved,
            });

            runtime.execute('Position');
            expect(onQueryResolved).toHaveBeenCalledTimes(1);
        });
    });

    // ─── _archetypeHasAllComponents ─────────────────────────────────

    describe('component validation', () => {
        it('skips archetype when getArchetype returns undefined', () => {
            const runtime = new WorldQueryExecutionRuntime<TestRegistry>({
                queryRuntime: {
                    resolveMatchingArchetypes: () => ['GhostArchetype'],
                } as any,
                getArchetype: () => undefined,
            });

            const result = runtime.execute('Position');
            expect(result).toEqual([]);
        });
    });

    // ─── _appendArchetypeResults ────────────────────────────────────

    describe('result building', () => {
        it('handles missing pool gracefully by returning early', () => {
            // Archetype claims to have Position but pool is missing
            const archetype = {
                id: 'Position',
                entityCount: 1,
                entities: [1],
                components: new Map(), // no pools!
            };

            const runtime = new WorldQueryExecutionRuntime<TestRegistry>({
                queryRuntime: {
                    resolveMatchingArchetypes: () => ['Position'],
                } as any,
                getArchetype: () => archetype as any,
            });

            // _archetypeHasAllComponents will return false since components.has('Position') is false
            const result = runtime.execute('Position');
            expect(result).toEqual([]);
        });
    });

    describe('zero-allocation forEach, forEachChunk, and QueryView', () => {
        it('caches archetype bindings in QueryView until structure invalidation', () => {
            const resolveSpy = vi.fn(() => ['Position|Velocity']);
            const posPool = [{ x: 1, y: 2 }, { x: 3, y: 4 }];
            const velPool = [{ dx: 10, dy: 20 }, { dx: 30, dy: 40 }];
            const archetype = createMockArchetype('Position|Velocity', 2, {
                Position: posPool,
                Velocity: velPool,
            });

            const runtime = new WorldQueryExecutionRuntime<TestRegistry>({
                queryRuntime: {
                    resolveMatchingArchetypes: resolveSpy,
                } as any,
                getArchetype: () => archetype as any,
            });

            const view = runtime.createQueryView(['Position', 'Velocity']);
            expect(view.count).toBe(2);
            expect(resolveSpy).toHaveBeenCalledTimes(1);

            let sum = 0;
            const visited = view.forEach((_entity, pos, vel) => {
                sum += pos.x + vel.dx;
            });
            expect(visited).toBe(2);
            expect(sum).toBe(44);
            // Still cached!
            expect(resolveSpy).toHaveBeenCalledTimes(1);

            runtime.invalidateStructure();
            const chunkVisited = view.forEachChunk((_entities, count, positions, velocities) => {
                for (let i = 0; i < count; i++) {
                    positions[i]!.x += velocities[i]!.dx;
                }
            });
            expect(chunkVisited).toBe(2);
            expect(posPool[0]!.x).toBe(11);
            expect(posPool[1]!.x).toBe(33);
            expect(resolveSpy).toHaveBeenCalledTimes(2);
        });

        it('integrates with World.forEach, World.forEachChunk, and World.createQuery across mutations', () => {
            class TagA extends Component {
                a = 1;
            }
            class TagB extends Component {
                b = 2;
            }
            class TagC extends Component {
                c = 3;
            }

            const world = new World({ Position, Velocity, TagA, TagB, TagC });
            const [e1, e2] = world.createEntitiesWithComponentsBulk([
                { Position: { x: 1, y: 0 }, Velocity: { dx: 2, dy: 0 } },
                { Position: { x: 5, y: 0 }, Velocity: { dx: 4, dy: 0 } },
            ]);
            expect(e1).toBeDefined();
            world.addComponent(e2!, 'TagA');

            const view = world.createQuery('Position', 'Velocity');
            expect(view.count).toBe(2);

            const visitedIds: number[] = [];
            const count = world.forEach(['Position', 'Velocity'], (entity, pos, vel) => {
                visitedIds.push(entity);
                pos.x += vel.dx;
            });
            expect(count).toBe(2);
            expect(visitedIds).toHaveLength(2);

            // Structural change invalidates QueryView automatically
            const e3 = world.createEntity();
            world.addComponent(e3, 'Position', { x: 10, y: 0 });
            world.addComponent(e3, 'Velocity', { dx: 5, dy: 0 });
            expect(view.count).toBe(3);

            let totalX = 0;
            view.forEachChunk((_entities, len, positions) => {
                for (let i = 0; i < len; i++) {
                    totalX += positions[i]!.x;
                }
            });
            // (1+2) + (5+4) + 10 = 22
            expect(totalX).toBe(22);

            // 5-component fallback path
            const e5 = world.createEntity();
            world.addComponent(e5, 'Position', { x: 7, y: 0 });
            world.addComponent(e5, 'Velocity', { dx: 1, dy: 0 });
            world.addComponent(e5, 'TagA');
            world.addComponent(e5, 'TagB');
            world.addComponent(e5, 'TagC');

            let fiveSum = 0;
            const fiveCount = world.forEach(
                ['Position', 'Velocity', 'TagA', 'TagB', 'TagC'],
                (_e, p, v, a, b, c) => {
                    fiveSum += p.x + v.dx + a.a + b.b + c.c;
                }
            );
            expect(fiveCount).toBe(1);
            expect(fiveSum).toBe(14);
        });
    });
});
