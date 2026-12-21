import { IVec2Like } from '@axrone/numeric';
import { IBounds2D, INodeStats, IRaycastHit, ISpatialQueryResult } from './types';
import {
    SpatialBoundsError,
    SpatialConfigError,
    SpatialError,
    SpatialMutationError,
} from './errors';

export interface QuadHandle {
    readonly index: number;
    readonly generation: number;
    readonly epoch: number;
}

export type QuadTreePlacement = 'tight' | 'loose';

export interface QuadTreeConfig {
    readonly maxLeafItems: number;
    readonly maxDepth: number;
    readonly mergeThreshold: number;
    readonly mergeOnRemove: boolean;
    readonly placement: QuadTreePlacement;
    readonly initialNodeCapacity: number;
    readonly initialElementCapacity: number;
}

export const DEFAULT_QUAD_TREE_CONFIG: Readonly<QuadTreeConfig> = Object.freeze({
    maxLeafItems: 8,
    maxDepth: 12,
    mergeThreshold: 4,
    mergeOnRemove: true,
    placement: 'tight' as const,
    initialNodeCapacity: 256,
    initialElementCapacity: 1024,
});

export interface QuadTreeHit<TItem> {
    readonly handle: QuadHandle;
    readonly bounds: IBounds2D;
    readonly item: TItem;
}

export interface QuadNearestHit<TItem> extends QuadTreeHit<TItem> {
    readonly distanceSquared: number;
}

export interface QuadRaycastHit<TItem> extends IRaycastHit<TItem> {
    readonly handle: QuadHandle;
    readonly normal: IVec2Like;
}

export interface QuadVisitor<TItem> {
    visit(
        handle: QuadHandle,
        minX: number,
        minY: number,
        maxX: number,
        maxY: number,
        item: TItem
    ): boolean;
}

export interface QuadRayVisitor<TItem> {
    visit(
        handle: QuadHandle,
        minX: number,
        minY: number,
        maxX: number,
        maxY: number,
        item: TItem,
        distance: number
    ): boolean;
}
