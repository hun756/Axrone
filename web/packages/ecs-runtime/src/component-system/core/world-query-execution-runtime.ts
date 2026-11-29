import type { Archetype } from '../../storage/archetype';
import type { StorageComponentPool } from '../../storage/types';
import type { WorldQueryRuntime } from '../../query/world-query-runtime';
import type { ArchetypeId, ComponentInstance, ComponentRegistry, EntityId } from '../types/core';
import type {
    QueryChunkCallback,
    QueryForEachCallback,
    QueryResult,
    QueryView,
} from '../types/system';

const EMPTY_QUERY_RESULTS = Object.freeze([]) as readonly never[];

interface ResolvedArchetypeBinding<
    R extends ComponentRegistry,
    TArchetypeId extends string = ArchetypeId,
> {
    readonly archetype: Archetype<R, EntityId, TArchetypeId>;
    readonly pools: readonly StorageComponentPool<any, EntityId>[];
}

export interface WorldQueryExecutionRuntimeOptions<
    R extends ComponentRegistry,
    TArchetypeId extends string = ArchetypeId,
> {
    readonly queryRuntime: WorldQueryRuntime<TArchetypeId>;
    readonly getArchetype: (id: TArchetypeId) => Archetype<R, EntityId, TArchetypeId> | undefined;
    readonly onQueryResolved?: () => void;
}

export class WorldQueryExecutionRuntime<
    R extends ComponentRegistry,
    TArchetypeId extends string = ArchetypeId,
> {
    private _structureVersion = 0;

    constructor(private readonly _options: WorldQueryExecutionRuntimeOptions<R, TArchetypeId>) {}

    get structureVersion(): number {
        return this._structureVersion;
    }

    invalidateStructure(): void {
        this._structureVersion += 1;
    }

    execute<Q extends readonly (keyof R)[]>(...components: Q): readonly QueryResult<R, Q>[] {
        this._options.onQueryResolved?.();

        const matchingArchetypes = this._options.queryRuntime.resolveMatchingArchetypes(
            components as readonly string[]
        );

        if (matchingArchetypes.length === 0) {
            return EMPTY_QUERY_RESULTS as readonly QueryResult<R, Q>[];
        }

        const resolvedArchetypes = new Array<Archetype<R, EntityId, TArchetypeId>>(
            matchingArchetypes.length
        );
        let resolvedArchetypeCount = 0;
        let totalEntityCount = 0;

        for (let i = 0; i < matchingArchetypes.length; i++) {
            const archetype = this._options.getArchetype(matchingArchetypes[i]!);
            if (
                !archetype ||
                archetype.entityCount === 0 ||
                !this._archetypeHasAllComponents(archetype, components)
            ) {
                continue;
            }

            resolvedArchetypes[resolvedArchetypeCount++] = archetype;
            totalEntityCount += archetype.entityCount;
        }

        if (totalEntityCount === 0) {
            return EMPTY_QUERY_RESULTS as readonly QueryResult<R, Q>[];
        }

        const results = new Array<QueryResult<R, Q>>(totalEntityCount);
        let resultIndex = 0;

        for (let i = 0; i < resolvedArchetypeCount; i++) {
            resultIndex = this._appendArchetypeResults(
                results,
                resultIndex,
                resolvedArchetypes[i]!,
                components
            );
        }

        return results;
    }

    forEach<Q extends readonly (keyof R)[]>(
        components: Q,
        callback: QueryForEachCallback<R, Q>
    ): number {
        this._options.onQueryResolved?.();
        const bindings = this._resolveBindings(components);
        return this._iterateBindings(bindings, components.length, callback);
    }

    forEachChunk<Q extends readonly (keyof R)[]>(
        components: Q,
        callback: QueryChunkCallback<R, Q>
    ): number {
        this._options.onQueryResolved?.();
        const bindings = this._resolveBindings(components);
        return this._iterateBindingChunks(bindings, components.length, callback);
    }

    createQueryView<Q extends readonly (keyof R)[]>(components: Q): QueryView<R, Q> {
        const frozenComponents = Object.freeze([...components]) as unknown as Q;
        let cachedVersion = -1;
        let cachedBindings: readonly ResolvedArchetypeBinding<R, TArchetypeId>[] =
            EMPTY_QUERY_RESULTS;

        const ensureBindings = (): readonly ResolvedArchetypeBinding<R, TArchetypeId>[] => {
            if (cachedVersion !== this._structureVersion) {
                cachedBindings = this._resolveBindings(frozenComponents);
                cachedVersion = this._structureVersion;
            }
            return cachedBindings;
        };

        const componentCount = frozenComponents.length;

        return {
            components: frozenComponents,
            get count(): number {
                const bindings = ensureBindings();
                let total = 0;
                for (let index = 0; index < bindings.length; index++) {
                    total += bindings[index]!.archetype.entityCount;
                }
                return total;
            },
            forEach: (callback: QueryForEachCallback<R, Q>): number => {
                this._options.onQueryResolved?.();
                return this._iterateBindings(ensureBindings(), componentCount, callback);
            },
            forEachChunk: (callback: QueryChunkCallback<R, Q>): number => {
                this._options.onQueryResolved?.();
                return this._iterateBindingChunks(ensureBindings(), componentCount, callback);
            },
        };
    }

    private _resolveBindings<Q extends readonly (keyof R)[]>(
        components: Q
    ): readonly ResolvedArchetypeBinding<R, TArchetypeId>[] {
        const matchingArchetypes = this._options.queryRuntime.resolveMatchingArchetypes(
            components as readonly string[]
        );

        if (matchingArchetypes.length === 0) {
            return EMPTY_QUERY_RESULTS;
        }

        const bindings: ResolvedArchetypeBinding<R, TArchetypeId>[] = [];
        for (let i = 0; i < matchingArchetypes.length; i++) {
            const archetype = this._options.getArchetype(matchingArchetypes[i]!);
            if (!archetype || archetype.entityCount === 0) {
                continue;
            }

            const pools = new Array<StorageComponentPool<any, EntityId>>(components.length);
            let complete = true;
            for (let c = 0; c < components.length; c++) {
                const pool = archetype.components.get(components[c] as string);
                if (!pool) {
                    complete = false;
                    break;
                }
                pools[c] = pool;
            }

            if (complete) {
                bindings.push({ archetype, pools });
            }
        }

        return bindings;
    }

    private _iterateBindings<Q extends readonly (keyof R)[]>(
        bindings: readonly ResolvedArchetypeBinding<R, TArchetypeId>[],
        componentCount: number,
        callback: QueryForEachCallback<R, Q>
    ): number {
        let processed = 0;
        const fn = callback as (...args: any[]) => void;

        for (let b = 0; b < bindings.length; b++) {
            const { archetype, pools } = bindings[b]!;
            const entities = archetype.entities;
            const len = archetype.entityCount;
            if (len === 0) {
                continue;
            }

            if (componentCount === 1) {
                const d0 = pools[0]!.dense;
                for (let i = 0; i < len; i++) {
                    fn(entities[i]!, d0[i]!);
                }
            } else if (componentCount === 2) {
                const d0 = pools[0]!.dense;
                const d1 = pools[1]!.dense;
                for (let i = 0; i < len; i++) {
                    fn(entities[i]!, d0[i]!, d1[i]!);
                }
            } else if (componentCount === 3) {
                const d0 = pools[0]!.dense;
                const d1 = pools[1]!.dense;
                const d2 = pools[2]!.dense;
                for (let i = 0; i < len; i++) {
                    fn(entities[i]!, d0[i]!, d1[i]!, d2[i]!);
                }
            } else if (componentCount === 4) {
                const d0 = pools[0]!.dense;
                const d1 = pools[1]!.dense;
                const d2 = pools[2]!.dense;
                const d3 = pools[3]!.dense;
                for (let i = 0; i < len; i++) {
                    fn(entities[i]!, d0[i]!, d1[i]!, d2[i]!, d3[i]!);
                }
            } else {
                const args = new Array<any>(componentCount + 1);
                for (let i = 0; i < len; i++) {
                    args[0] = entities[i]!;
                    for (let c = 0; c < componentCount; c++) {
                        args[c + 1] = pools[c]!.dense[i]!;
                    }
                    fn(...args);
                }
            }

            processed += len;
        }

        return processed;
    }

    private _iterateBindingChunks<Q extends readonly (keyof R)[]>(
        bindings: readonly ResolvedArchetypeBinding<R, TArchetypeId>[],
        componentCount: number,
        callback: QueryChunkCallback<R, Q>
    ): number {
        let processed = 0;
        const fn = callback as (...args: any[]) => void;

        for (let b = 0; b < bindings.length; b++) {
            const { archetype, pools } = bindings[b]!;
            const entities = archetype.entities;
            const len = archetype.entityCount;
            if (len === 0) {
                continue;
            }

            if (componentCount === 1) {
                fn(entities, len, pools[0]!.dense);
            } else if (componentCount === 2) {
                fn(entities, len, pools[0]!.dense, pools[1]!.dense);
            } else if (componentCount === 3) {
                fn(entities, len, pools[0]!.dense, pools[1]!.dense, pools[2]!.dense);
            } else if (componentCount === 4) {
                fn(entities, len, pools[0]!.dense, pools[1]!.dense, pools[2]!.dense, pools[3]!.dense);
            } else {
                const densePools = new Array<any>(componentCount);
                for (let c = 0; c < componentCount; c++) {
                    densePools[c] = pools[c]!.dense;
                }
                fn(entities, len, ...densePools);
            }

            processed += len;
        }

        return processed;
    }

    private _archetypeHasAllComponents<Q extends readonly (keyof R)[]>(
        archetype: Archetype<R, EntityId, TArchetypeId>,
        components: Q
    ): boolean {
        for (let componentIndex = 0; componentIndex < components.length; componentIndex++) {
            if (!archetype.components.has(components[componentIndex] as string)) {
                return false;
            }
        }

        return true;
    }

    private _appendArchetypeResults<Q extends readonly (keyof R)[]>(
        results: Array<QueryResult<R, Q>>,
        resultIndex: number,
        archetype: Archetype<R, EntityId, TArchetypeId>,
        components: Q
    ): number {
        const componentPools = new Array<StorageComponentPool<any, EntityId>>(components.length);

        for (let componentIndex = 0; componentIndex < components.length; componentIndex++) {
            const componentName = components[componentIndex] as string;
            const componentPool = archetype.components.get(componentName);
            if (!componentPool) {
                return resultIndex;
            }

            componentPools[componentIndex] = componentPool;
        }

        for (let entityIndex = 0; entityIndex < archetype.entityCount; entityIndex++) {
            const entity = archetype.entities[entityIndex]!;
            const componentData = {} as { [K in Q[number]]: ComponentInstance<R[K]> };

            for (let componentIndex = 0; componentIndex < components.length; componentIndex++) {
                const componentName = components[componentIndex]!;
                componentData[componentName] = componentPools[componentIndex]!.dense[
                    entityIndex
                ] as ComponentInstance<R[typeof componentName]>;
            }

            results[resultIndex++] = {
                entity,
                components: componentData,
            };
        }

        return resultIndex;
    }
}
