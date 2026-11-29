import type { ComponentRegistry, SystemId, EntityId, ComponentInstance } from './core';

export type SystemQuery<R extends ComponentRegistry> = readonly (keyof R)[];

export type QueryResult<R extends ComponentRegistry, Q extends readonly (keyof R)[]> = {
    readonly entity: EntityId;
    readonly components: {
        readonly [K in Q[number]]: ComponentInstance<R[K]>;
    };
};

export type QueryComponentTuple<
    R extends ComponentRegistry,
    Q extends readonly (keyof R)[],
> = {
    readonly [K in keyof Q]: Q[K] extends keyof R ? ComponentInstance<R[Q[K]]> : never;
};

export type QueryPoolTuple<
    R extends ComponentRegistry,
    Q extends readonly (keyof R)[],
> = {
    readonly [K in keyof Q]: Q[K] extends keyof R ? readonly ComponentInstance<R[Q[K]]>[] : never;
};

export type QueryForEachCallback<
    R extends ComponentRegistry,
    Q extends readonly (keyof R)[],
> = (entity: EntityId, ...components: QueryComponentTuple<R, Q>) => void;

export type QueryChunkCallback<
    R extends ComponentRegistry,
    Q extends readonly (keyof R)[],
> = (entities: readonly EntityId[], count: number, ...pools: QueryPoolTuple<R, Q>) => void;

/**
 * Persistent, zero-allocation query view cached against world structure
 * mutations. Ideal for per-frame system loops.
 */
export interface QueryView<
    R extends ComponentRegistry,
    Q extends readonly (keyof R)[],
> {
    readonly components: Q;
    readonly count: number;
    forEach(callback: QueryForEachCallback<R, Q>): number;
    forEachChunk(callback: QueryChunkCallback<R, Q>): number;
}

export interface System<R extends ComponentRegistry, Q extends SystemQuery<R>> {
    readonly query: Q;
    readonly id: SystemId;
    readonly priority: number;
    readonly enabled: boolean;
    execute(entities: readonly QueryResult<R, Q>[], deltaTime: number): void;
    onEnable?(): void;
    onDisable?(): void;
}
