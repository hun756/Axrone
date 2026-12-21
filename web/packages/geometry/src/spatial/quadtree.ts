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

interface PlacementPolicy {
    readonly loose: boolean;
    canRootChildrenOverlap(
        worldMinX: number,
        worldMinY: number,
        worldMaxX: number,
        worldMaxY: number,
        qMinX: number,
        qMinY: number,
        qMaxX: number,
        qMaxY: number
    ): boolean;
    selectChild(
        cx: number,
        cy: number,
        hx: number,
        hy: number,
        minX: number,
        minY: number,
        maxX: number,
        maxY: number
    ): number;
    fitsInNode(
        cx: number,
        cy: number,
        hx: number,
        hy: number,
        minX: number,
        minY: number,
        maxX: number,
        maxY: number
    ): boolean;
    computeChildMask(
        cx: number,
        cy: number,
        hx: number,
        hy: number,
        qMinX: number,
        qMinY: number,
        qMaxX: number,
        qMaxY: number
    ): number;
    getChildBounds(
        out: Float64Array,
        cx: number,
        cy: number,
        hx: number,
        hy: number,
        offset: number
    ): void;
}

const tightPlacement: PlacementPolicy = {
    loose: false,
    canRootChildrenOverlap(worldMinX, worldMinY, worldMaxX, worldMaxY, qMinX, qMinY, qMaxX, qMaxY) {
        return qMinX <= worldMaxX && qMaxX >= worldMinX && qMinY <= worldMaxY && qMaxY >= worldMinY;
    },
    computeChildMask(cx, cy, _hx, _hy, qMinX, qMinY, qMaxX, qMaxY) {
        const xMask = (qMinX < cx ? 0b0101 : 0) | (qMaxX >= cx ? 0b1010 : 0);
        const yMask = (qMinY < cy ? 0b0011 : 0) | (qMaxY >= cy ? 0b1100 : 0);
        return xMask & yMask;
    },
    getChildBounds(out, cx, cy, hx, hy, offset) {
        const east = (offset & 1) !== 0;
        const north = (offset & 2) !== 0;
        out[0] = east ? cx : cx - hx;
        out[1] = north ? cy : cy - hy;
        out[2] = east ? cx + hx : cx;
        out[3] = north ? cy + hy : cy;
    },
    selectChild(cx, cy, _hx, _hy, minX, minY, maxX, maxY) {
        const west = maxX < cx;
        const east = minX >= cx;
        const south = maxY < cy;
        const north = minY >= cy;
        if ((west || east) && (south || north)) {
            return (east ? 1 : 0) | (north ? 2 : 0);
        }
        return -1;
    },
    fitsInNode(cx, cy, hx, hy, minX, minY, maxX, maxY) {
        return (
            minX >= cx - hx &&
            maxX <= cx + hx &&
            minY >= cy - hy &&
            maxY <= cy + hy
        );
    },
};
