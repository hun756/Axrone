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

interface RayData {
    readonly ox: number;
    readonly oy: number;
    readonly dx: number;
    readonly dy: number;
    readonly invDx: number;
    readonly invDy: number;
    readonly maxDistance: number;
}

const LANES_PER_CHUNK = 8;
const LANES_SHIFT = 3;
const NODE_STACK_CAPACITY = 128;
const MAX_DEPTH_LIMIT = 40;
const MAX_CHUNK_CAPACITY = Math.floor(0x7fffffff / LANES_PER_CHUNK);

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

const loosePlacement: PlacementPolicy = {
    loose: true,
    canRootChildrenOverlap() {
        return true;
    },
    computeChildMask(cx, cy, hx, hy, qMinX, qMinY, qMaxX, qMaxY) {
        const chx = hx * 0.5;
        const chy = hy * 0.5;
        const lhx = chx * 2;
        const lhy = chy * 2;
        const wCx = cx - chx;
        const eCx = cx + chx;
        const sCy = cy - chy;
        const nCy = cy + chy;
        const wHit = qMinX <= wCx + lhx && qMaxX >= wCx - lhx;
        const eHit = qMinX <= eCx + lhx && qMaxX >= eCx - lhx;
        const sHit = qMinY <= sCy + lhy && qMaxY >= sCy - lhy;
        const nHit = qMinY <= nCy + lhy && qMaxY >= nCy - lhy;
        const xMask = (wHit ? 0b0101 : 0) | (eHit ? 0b1010 : 0);
        const yMask = (sHit ? 0b0011 : 0) | (nHit ? 0b1100 : 0);
        return xMask & yMask;
    },
    getChildBounds(out, cx, cy, hx, hy, offset) {
        const chx = hx * 0.5;
        const chy = hy * 0.5;
        const lhx = chx * 2;
        const lhy = chy * 2;
        const ccx = (offset & 1) !== 0 ? cx + chx : cx - chx;
        const ccy = (offset & 2) !== 0 ? cy + chy : cy - chy;
        out[0] = ccx - lhx;
        out[1] = ccy - lhy;
        out[2] = ccx + lhx;
        out[3] = ccy + lhy;
    },
    selectChild(cx, cy, hx, hy, minX, minY, maxX, maxY) {
        const chx = hx * 0.5;
        const chy = hy * 0.5;
        const midX = (minX + maxX) * 0.5;
        const midY = (minY + maxY) * 0.5;
        const east = midX >= cx ? 1 : 0;
        const north = midY >= cy ? 2 : 0;
        const ccx = east !== 0 ? cx + chx : cx - chx;
        const ccy = north !== 0 ? cy + chy : cy - chy;
        const lhx = chx * 2;
        const lhy = chy * 2;
        if (minX >= ccx - lhx && maxX <= ccx + lhx && minY >= ccy - lhy && maxY <= ccy + lhy) {
            return east | north;
        }
        return -1;
    },
    fitsInNode(cx, cy, hx, hy, minX, minY, maxX, maxY) {
        const lhx = hx * 2;
        const lhy = hy * 2;
        return (
            minX >= cx - lhx &&
            maxX <= cx + lhx &&
            minY >= cy - lhy &&
            maxY <= cy + lhy
        );
    },
};

function firstChildOffset(mask: number): number {
    if ((mask & 1) !== 0) {
        return 0;
    }
    if ((mask & 2) !== 0) {
        return 1;
    }
    if ((mask & 4) !== 0) {
        return 2;
    }
    return 3;
}

function pointToAabbDistanceSq(
    px: number,
    py: number,
    minX: number,
    minY: number,
    maxX: number,
    maxY: number
): number {
    const dx = px < minX ? minX - px : px > maxX ? px - maxX : 0;
    const dy = py < minY ? minY - py : py > maxY ? py - maxY : 0;
    return dx * dx + dy * dy;
}

function pushSortedDescending(
    stackIndex: Int32Array,
    stackMetric: Float64Array,
    sp: number,
    candidateIndex: Int32Array,
    candidateMetric: Float64Array,
    count: number
): number {
    for (let i = 1; i < count; i++) {
        const metric = candidateMetric[i];
        const index = candidateIndex[i];
        let j = i - 1;
        while (j >= 0 && candidateMetric[j] < metric) {
            candidateMetric[j + 1] = candidateMetric[j];
            candidateIndex[j + 1] = candidateIndex[j];
            j--;
        }
        candidateMetric[j + 1] = metric;
        candidateIndex[j + 1] = index;
    }

    for (let i = 0; i < count; i++) {
        if (sp >= NODE_STACK_CAPACITY) {
            throw new SpatialError('QuadTree search stack overflowed');
        }
        stackIndex[sp] = candidateIndex[i];
        stackMetric[sp] = candidateMetric[i];
        sp++;
    }

    return sp;
}

export class QuadTree<TItem> {
    private readonly _config: Readonly<QuadTreeConfig>;
    private readonly _placement: PlacementPolicy;
    private readonly _rootMinX: number;
    private readonly _rootMinY: number;
    private readonly _rootMaxX: number;
    private readonly _rootMaxY: number;
    private readonly _rootCx: number;
    private readonly _rootCy: number;
    private readonly _rootHx: number;
    private readonly _rootHy: number;

    private _nodeCx: Float64Array;
    private _nodeCy: Float64Array;
    private _nodeHx: Float64Array;
    private _nodeHy: Float64Array;
    private _nodeFirstChild: Int32Array;
    private _nodeHeadChunk: Int32Array;
    private _nodeItemCount: Int32Array;
    private _nodeSubtreeCount: Int32Array;
    private _nodeParent: Int32Array;

    private _chunkMinX: Float64Array;
    private _chunkMinY: Float64Array;
    private _chunkMaxX: Float64Array;
    private _chunkMaxY: Float64Array;
    private _chunkEntryIndex: Int32Array;
    private _chunkGeneration: Uint32Array;
    private _chunkNext: Int32Array;
    private _chunkCount: Int32Array;

    private _entryGeneration: Uint32Array;
    private _entryNode: Int32Array;
    private _entryChunk: Int32Array;
    private _entryLane: Int32Array;
    private _entryItems: TItem[];

    private _epoch = 1;
    private _version = 0;
    private _count = 0;
    private _nodeHighWater = 1;
    private _activeNodeCount = 1;
    private _freeNodeBlockHead = -1;
    private _chunkHighWater = 0;
    private _activeChunkCount = 0;
    private _freeChunkHead = -1;
    private _entryHighWater = 0;
    private _freeEntryHead = -1;

    private _inMinX = 0;
    private _inMinY = 0;
    private _inMaxX = 0;
    private _inMaxY = 0;

    private readonly _childBounds = new Float64Array(4);
    private readonly _splitMinX = new Float64Array(LANES_PER_CHUNK);
    private readonly _splitMinY = new Float64Array(LANES_PER_CHUNK);
    private readonly _splitMaxX = new Float64Array(LANES_PER_CHUNK);
    private readonly _splitMaxY = new Float64Array(LANES_PER_CHUNK);
    private readonly _splitEntry = new Int32Array(LANES_PER_CHUNK);
    private readonly _splitGeneration = new Uint32Array(LANES_PER_CHUNK);
    private readonly _searchStackIndex = new Int32Array(NODE_STACK_CAPACITY);
    private readonly _searchStackMetric = new Float64Array(NODE_STACK_CAPACITY);
    private readonly _candidateIndex = new Int32Array(4);
    private readonly _candidateMetric = new Float64Array(4);

    constructor(
        bounds: readonly [IVec2Like, IVec2Like],
        config?: Partial<QuadTreeConfig>
    ) {
        this._config = Object.freeze({ ...DEFAULT_QUAD_TREE_CONFIG, ...config });
        this._validateConfig();

        if (!this._tryDecodeBounds(bounds)) {
            throw new SpatialBoundsError(
                'Quad-tree root bounds must be finite and ordered pairs of points',
                { bounds }
            );
        }
        const rootMinX = this._inMinX;
        const rootMinY = this._inMinY;
        const rootMaxX = this._inMaxX;
        const rootMaxY = this._inMaxY;
        const rootHx = (rootMaxX - rootMinX) * 0.5;
        const rootHy = (rootMaxY - rootMinY) * 0.5;
        if (!(rootHx > 0 && rootHy > 0)) {
            throw new SpatialBoundsError(
                'Quad-tree root bounds must have positive extents',
                { bounds }
            );
        }

        this._rootMinX = rootMinX;
        this._rootMinY = rootMinY;
        this._rootMaxX = rootMaxX;
        this._rootMaxY = rootMaxY;
        this._rootCx = (rootMinX + rootMaxX) * 0.5;
        this._rootCy = (rootMinY + rootMaxY) * 0.5;
        this._rootHx = rootHx;
        this._rootHy = rootHy;
        this._placement = this._config.placement === 'loose' ? loosePlacement : tightPlacement;

        const nodeCapacity = Math.max(this._config.initialNodeCapacity, 4);
        const entryCapacity = Math.max(this._config.initialElementCapacity, 4);
        this._nodeCx = new Float64Array(nodeCapacity);
        this._nodeCy = new Float64Array(nodeCapacity);
        this._nodeHx = new Float64Array(nodeCapacity);
        this._nodeHy = new Float64Array(nodeCapacity);
        this._nodeFirstChild = new Int32Array(nodeCapacity);
        this._nodeHeadChunk = new Int32Array(nodeCapacity);
        this._nodeItemCount = new Int32Array(nodeCapacity);
        this._nodeSubtreeCount = new Int32Array(nodeCapacity);
        this._nodeParent = new Int32Array(nodeCapacity);

        this._chunkMinX = new Float64Array(0);
        this._chunkMinY = new Float64Array(0);
        this._chunkMaxX = new Float64Array(0);
        this._chunkMaxY = new Float64Array(0);
        this._chunkEntryIndex = new Int32Array(0);
        this._chunkGeneration = new Uint32Array(0);
        this._chunkNext = new Int32Array(0);
        this._chunkCount = new Int32Array(0);

        this._entryGeneration = new Uint32Array(entryCapacity);
        this._entryNode = new Int32Array(entryCapacity);
        this._entryChunk = new Int32Array(entryCapacity);
        this._entryLane = new Int32Array(entryCapacity);
        this._entryItems = new Array<TItem>(entryCapacity);

        this._initRootNode();
    }

    public get size(): number {
        return this._count;
    }

    public get config(): Readonly<QuadTreeConfig> {
        return this._config;
    }

    public get bounds(): IBounds2D {
        return {
            min: { x: this._rootMinX, y: this._rootMinY },
            max: { x: this._rootMaxX, y: this._rootMaxY },
        };
    }

    public get stats(): INodeStats {
        return {
            nodeCount: this._activeNodeCount,
            itemCount: this._count,
            depth: this._computeActiveDepth(),
            memoryUsage: this._memoryUsage(),
        };
    }

    public insert(bounds: readonly [IVec2Like, IVec2Like], item: TItem): QuadHandle {
        this._decodeBounds(bounds);
        const minX = this._inMinX;
        const minY = this._inMinY;
        const maxX = this._inMaxX;
        const maxY = this._inMaxY;
        if (!this._containsRoot(minX, minY, maxX, maxY)) {
            throw new SpatialBoundsError('Item bounds exceed tree bounds', {
                itemBounds: bounds,
                treeBounds: [this.bounds.min, this.bounds.max],
            });
        }
        return this._insertContained(minX, minY, maxX, maxY, item);
    }

    public tryInsert(
        bounds: readonly [IVec2Like, IVec2Like],
        item: TItem
    ): QuadHandle | null {
        if (!this._tryDecodeBounds(bounds)) {
            return null;
        }
        const minX = this._inMinX;
        const minY = this._inMinY;
        const maxX = this._inMaxX;
        const maxY = this._inMaxY;
        if (!this._containsRoot(minX, minY, maxX, maxY)) {
            return null;
        }
        return this._insertContained(minX, minY, maxX, maxY, item);
    }

    public remove(handle: QuadHandle): boolean {
        const entryIdx = this._resolveLiveEntry(handle);
        if (entryIdx < 0) {
            return false;
        }
        const detachedFrom = this._detachEntryFromNode(entryIdx);
        this._entryGeneration[entryIdx] = (this._entryGeneration[entryIdx] + 1) >>> 0;
        this._entryNode[entryIdx] = this._freeEntryHead;
        this._freeEntryHead = entryIdx;
        this._count--;
        if (this._config.mergeOnRemove) {
            this._tryCollapseAncestors(detachedFrom);
        }
        this._version++;
        return true;
    }

    public update(handle: QuadHandle, newBounds: readonly [IVec2Like, IVec2Like]): boolean;
    public update(
        handle: QuadHandle,
        newBounds: readonly [IVec2Like, IVec2Like],
        item: TItem
    ): boolean;
    public update(
        handle: QuadHandle,
        newBounds: readonly [IVec2Like, IVec2Like],
        ...rest: [item: TItem] | []
    ): boolean {
        this._decodeBounds(newBounds);
        const minX = this._inMinX;
        const minY = this._inMinY;
        const maxX = this._inMaxX;
        const maxY = this._inMaxY;
        if (!this._containsRoot(minX, minY, maxX, maxY)) {
            return false;
        }
        const entryIdx = this._resolveLiveEntry(handle);
        if (entryIdx < 0) {
            return false;
        }

        const oldNodeIdx = this._entryNode[entryIdx];
        const firstChild = this._nodeFirstChild[oldNodeIdx];
        const cx = this._nodeCx[oldNodeIdx];
        const cy = this._nodeCy[oldNodeIdx];
        const hx = this._nodeHx[oldNodeIdx];
        const hy = this._nodeHy[oldNodeIdx];
        let stayInNode: boolean;
        if (oldNodeIdx === 0) {
            stayInNode =
                firstChild < 0 ||
                this._placement.selectChild(cx, cy, hx, hy, minX, minY, maxX, maxY) < 0;
        } else {
            stayInNode =
                this._placement.fitsInNode(cx, cy, hx, hy, minX, minY, maxX, maxY) &&
                (firstChild < 0 ||
                    this._placement.selectChild(cx, cy, hx, hy, minX, minY, maxX, maxY) < 0);
        }

        if (rest.length > 0) {
            this._entryItems[entryIdx] = rest[0] as TItem;
        }

        if (stayInNode) {
            const chunkIdx = this._entryChunk[entryIdx];
            const lane = this._entryLane[entryIdx];
            const base = (chunkIdx << LANES_SHIFT) + lane;
            this._chunkMinX[base] = minX;
            this._chunkMinY[base] = minY;
            this._chunkMaxX[base] = maxX;
            this._chunkMaxY[base] = maxY;
            this._version++;
            return true;
        }

        const generation = this._entryGeneration[entryIdx];
        const detachedFrom = this._detachEntryFromNode(entryIdx);
        const newNodeIdx = this._insertEntryIntoTree(
            entryIdx,
            generation,
            minX,
            minY,
            maxX,
            maxY
        );
        if (this._config.mergeOnRemove && newNodeIdx !== detachedFrom) {
            this._tryCollapseAncestors(detachedFrom);
        }
        this._version++;
        return true;
    }

    public tryUpdateValue(handle: QuadHandle, item: TItem): boolean {
        const entryIdx = this._resolveLiveEntry(handle);
        if (entryIdx < 0) {
            return false;
        }
        this._entryItems[entryIdx] = item;
        this._version++;
        return true;
    }

    public isAlive(handle: QuadHandle): boolean {
        return this._resolveLiveEntry(handle) >= 0;
    }

    public tryGetBounds(handle: QuadHandle): IBounds2D | null {
        const entryIdx = this._resolveLiveEntry(handle);
        if (entryIdx < 0) {
            return null;
        }
        const base = (this._entryChunk[entryIdx] << LANES_SHIFT) + this._entryLane[entryIdx];
        return {
            min: { x: this._chunkMinX[base], y: this._chunkMinY[base] },
            max: { x: this._chunkMaxX[base], y: this._chunkMaxY[base] },
        };
    }

    public tryGetItem(handle: QuadHandle): TItem | undefined {
        const entryIdx = this._resolveLiveEntry(handle);
        if (entryIdx < 0) {
            return undefined;
        }
        return this._entryItems[entryIdx];
    }

    public clear(): void {
        this._epoch++;
        this._version++;
        this._count = 0;
        this._entryHighWater = 0;
        this._freeEntryHead = -1;
        this._chunkHighWater = 0;
        this._activeChunkCount = 0;
        this._freeChunkHead = -1;
        this._freeNodeBlockHead = -1;
        this._initRootNode();
    }

    public reserve(elementCapacity: number): void {
        if (!Number.isInteger(elementCapacity) || elementCapacity < 0) {
            throw new SpatialConfigError(
                'elementCapacity must be a non-negative integer',
                { elementCapacity }
            );
        }
        const chunkTarget = Math.ceil(elementCapacity / LANES_PER_CHUNK);
        if (chunkTarget > MAX_CHUNK_CAPACITY) {
            throw new SpatialError('QuadTree chunk capacity overflowed');
        }
        if (
            elementCapacity <= this._entryGeneration.length &&
            chunkTarget <= this._chunkCount.length
        ) {
            return;
        }
        this._ensureEntryCapacity(elementCapacity);
        this._ensureChunkCapacity(chunkTarget);
        this._version++;
    }

    public trimExcess(): void {
        this._version++;
        if (this._count === 0) {
            this._resetEmptyStorage();
            return;
        }
        this._compactChunks();
        this._trimNodeStorage();
        this._trimEntryStorage();
    }

    public queryOverlaps<TVisitor extends QuadVisitor<TItem>>(
        bounds: readonly [IVec2Like, IVec2Like],
        visitor: TVisitor
    ): number {
        this._decodeBounds(bounds);
        return this._executeRegion(
            false,
            this._inMinX,
            this._inMinY,
            this._inMaxX,
            this._inMaxY,
            visitor
        );
    }

    public queryContains(
        bounds: readonly [IVec2Like, IVec2Like],
        visitor: QuadVisitor<TItem>
    ): number {
        this._decodeBounds(bounds);
        return this._executeRegion(
            true,
            this._inMinX,
            this._inMinY,
            this._inMaxX,
            this._inMaxY,
            visitor
        );
    }

    public queryPoint(
        x: number,
        y: number,
        visitor: QuadVisitor<TItem>
    ): number {
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
            throw new SpatialBoundsError('Point query requires finite coordinates', { x, y });
        }
        return this._executeRegion(false, x, y, x, y, visitor);
    }

    public queryCircle(
        centerX: number,
        centerY: number,
        radius: number,
        visitor: QuadVisitor<TItem>
    ): number {
        if (
            !Number.isFinite(centerX) ||
            !Number.isFinite(centerY) ||
            !Number.isFinite(radius) ||
            radius < 0
        ) {
            throw new SpatialBoundsError(
                'Circle query requires a finite center and a non-negative radius',
                { centerX, centerY, radius }
            );
        }
        const radiusSq = radius * radius;
        const qMinX = centerX - radius;
        const qMinY = centerY - radius;
        const qMaxX = centerX + radius;
        const qMaxY = centerY + radius;
        const version = this._version;
        const placement = this._placement;
        const stack = new Int32Array(NODE_STACK_CAPACITY);
        let sp = 0;
        stack[sp++] = 0;
        let matched = 0;

        while (sp > 0) {
            const nodeIdx = stack[--sp];
            const nodeCx = this._nodeCx[nodeIdx];
            const nodeCy = this._nodeCy[nodeIdx];
            const nodeHx = this._nodeHx[nodeIdx];
            const nodeHy = this._nodeHy[nodeIdx];

            let chunkIdx = this._nodeHeadChunk[nodeIdx];
            while (chunkIdx >= 0) {
                const count = this._chunkCount[chunkIdx];
                const base = chunkIdx << LANES_SHIFT;
                for (let lane = 0; lane < count; lane++) {
                    const i = base + lane;
                    const minX = this._chunkMinX[i];
                    const minY = this._chunkMinY[i];
                    const maxX = this._chunkMaxX[i];
                    const maxY = this._chunkMaxY[i];
                    if (
                        pointToAabbDistanceSq(centerX, centerY, minX, minY, maxX, maxY) >
                        radiusSq
                    ) {
                        continue;
                    }
                    const entryIdx = this._chunkEntryIndex[i];
                    const handle: QuadHandle = {
                        index: entryIdx,
                        generation: this._chunkGeneration[i],
                        epoch: this._epoch,
                    };
                    matched++;
                    if (
                        !visitor.visit(
                            handle,
                            minX,
                            minY,
                            maxX,
                            maxY,
                            this._entryItems[entryIdx]
                        )
                    ) {
                        return matched;
                    }
                    if (this._version !== version) {
                        throw new SpatialMutationError('QuadTree was modified during query');
                    }
                }
                chunkIdx = this._chunkNext[chunkIdx];
            }

            const firstChild = this._nodeFirstChild[nodeIdx];
            if (firstChild < 0) {
                continue;
            }
            if (
                nodeIdx === 0 &&
                !placement.canRootChildrenOverlap(
                    this._rootMinX,
                    this._rootMinY,
                    this._rootMaxX,
                    this._rootMaxY,
                    qMinX,
                    qMinY,
                    qMaxX,
                    qMaxY
                )
            ) {
                continue;
            }

            let childMask = placement.computeChildMask(
                nodeCx,
                nodeCy,
                nodeHx,
                nodeHy,
                qMinX,
                qMinY,
                qMaxX,
                qMaxY
            );
            while (childMask !== 0) {
                const offset = firstChildOffset(childMask);
                childMask &= childMask - 1;
                const childIdx = firstChild + offset;
                if (this._nodeSubtreeCount[childIdx] <= 0) {
                    continue;
                }
                placement.getChildBounds(
                    this._childBounds,
                    nodeCx,
                    nodeCy,
                    nodeHx,
                    nodeHy,
                    offset
                );
                if (
                    pointToAabbDistanceSq(
                        centerX,
                        centerY,
                        this._childBounds[0],
                        this._childBounds[1],
                        this._childBounds[2],
                        this._childBounds[3]
                    ) <= radiusSq
                ) {
                    if (sp >= NODE_STACK_CAPACITY) {
                        throw new SpatialError('QuadTree traversal stack overflowed');
                    }
                    stack[sp++] = childIdx;
                }
            }
        }

        return matched;
    }

    public queryRaycast(
        origin: IVec2Like,
        direction: IVec2Like,
        maxDistance: number,
        visitor: QuadRayVisitor<TItem>
    ): number {
        const ray = this._prepareRay(origin, direction, maxDistance);
        return this._visitRay(ray, visitor);
    }

    public raycast(
        origin: IVec2Like,
        direction: IVec2Like,
        maxDistance: number = Number.POSITIVE_INFINITY
    ): QuadRaycastHit<TItem>[] {
        const ray = this._prepareRay(origin, direction, maxDistance);
        const hits: QuadRaycastHit<TItem>[] = [];
        this._visitRay(ray, {
            visit: (handle, minX, minY, maxX, maxY, item, distance) => {
                hits.push(
                    this._makeRaycastHit(handle, item, ray, distance, minX, minY, maxX, maxY)
                );
                return true;
            },
        });
        hits.sort((a, b) => a.distance - b.distance);
        return hits;
    }

    public raycastFirst(
        origin: IVec2Like,
        direction: IVec2Like,
        maxDistance: number = Number.POSITIVE_INFINITY
    ): QuadRaycastHit<TItem> | null {
        const ray = this._prepareRay(origin, direction, maxDistance);

        const stackIndex = this._searchStackIndex;
        const stackMetric = this._searchStackMetric;
        const candidateIndex = this._candidateIndex;
        const candidateMetric = this._candidateMetric;
        let sp = 0;
        stackIndex[sp] = 0;
        stackMetric[sp] = 0;
        sp++;

        let bestT = ray.maxDistance;
        let found = false;
        let bestHandle: QuadHandle | null = null;
        let bestItem: TItem | undefined;
        let bestMinX = 0;
        let bestMinY = 0;
        let bestMaxX = 0;
        let bestMaxY = 0;

        while (sp > 0) {
            sp--;
            const metric = stackMetric[sp];
            if (found ? metric >= bestT : metric > bestT) {
                continue;
            }
            const nodeIdx = stackIndex[sp];
            let chunkIdx = this._nodeHeadChunk[nodeIdx];
            while (chunkIdx >= 0) {
                const count = this._chunkCount[chunkIdx];
                const base = chunkIdx << LANES_SHIFT;
                for (let lane = 0; lane < count; lane++) {
                    const i = base + lane;
                    const minX = this._chunkMinX[i];
                    const minY = this._chunkMinY[i];
                    const maxX = this._chunkMaxX[i];
                    const maxY = this._chunkMaxY[i];
                    const t = this._rayAabb(ray, bestT, minX, minY, maxX, maxY);
                    if (t >= 0 && (!found || t < bestT)) {
                        const entryIdx = this._chunkEntryIndex[i];
                        found = true;
                        bestT = t;
                        bestHandle = {
                            index: entryIdx,
                            generation: this._chunkGeneration[i],
                            epoch: this._epoch,
                        };
                        bestItem = this._entryItems[entryIdx];
                        bestMinX = minX;
                        bestMinY = minY;
                        bestMaxX = maxX;
                        bestMaxY = maxY;
                        if (t === 0) {
                            return this._makeRaycastHit(
                                bestHandle,
                                bestItem as TItem,
                                ray,
                                0,
                                minX,
                                minY,
                                maxX,
                                maxY
                            );
                        }
                    }
                }
                chunkIdx = this._chunkNext[chunkIdx];
            }

            const firstChild = this._nodeFirstChild[nodeIdx];
            if (firstChild < 0) {
                continue;
            }
            const nodeCx = this._nodeCx[nodeIdx];
            const nodeCy = this._nodeCy[nodeIdx];
            const nodeHx = this._nodeHx[nodeIdx];
            const nodeHy = this._nodeHy[nodeIdx];
            let candidateCount = 0;
            for (let offset = 0; offset < 4; offset++) {
                const childIdx = firstChild + offset;
                if (this._nodeSubtreeCount[childIdx] <= 0) {
                    continue;
                }
                this._placement.getChildBounds(
                    this._childBounds,
                    nodeCx,
                    nodeCy,
                    nodeHx,
                    nodeHy,
                    offset
                );
                const t = this._rayAabb(
                    ray,
                    bestT,
                    this._childBounds[0],
                    this._childBounds[1],
                    this._childBounds[2],
                    this._childBounds[3]
                );
                if (t >= 0 && (found ? t < bestT : t <= bestT)) {
                    candidateIndex[candidateCount] = childIdx;
                    candidateMetric[candidateCount] = t;
                    candidateCount++;
                }
            }
            if (candidateCount > 0) {
                sp = pushSortedDescending(
                    stackIndex,
                    stackMetric,
                    sp,
                    candidateIndex,
                    candidateMetric,
                    candidateCount
                );
            }
        }

        if (!found || bestHandle === null) {
            return null;
        }
        return this._makeRaycastHit(
            bestHandle,
            bestItem as TItem,
            ray,
            bestT,
            bestMinX,
            bestMinY,
            bestMaxX,
            bestMaxY
        );
    }

    public findNearest(target: IVec2Like): QuadNearestHit<TItem> | null {
        if (
            target === null ||
            target === undefined ||
            !Number.isFinite(target.x) ||
            !Number.isFinite(target.y)
        ) {
            throw new SpatialBoundsError('Nearest query requires a finite target', { target });
        }
        if (this._count === 0) {
            return null;
        }

        const px = target.x;
        const py = target.y;
        const stackIndex = this._searchStackIndex;
        const stackMetric = this._searchStackMetric;
        const candidateIndex = this._candidateIndex;
        const candidateMetric = this._candidateMetric;
        let sp = 0;
        stackIndex[sp] = 0;
        stackMetric[sp] = 0;
        sp++;

        let bestDistSq = Number.POSITIVE_INFINITY;
        let found = false;
        let bestHandle: QuadHandle | null = null;
        let bestItem: TItem | undefined;
        let bestMinX = 0;
        let bestMinY = 0;
        let bestMaxX = 0;
        let bestMaxY = 0;

        while (sp > 0) {
            sp--;
            const metric = stackMetric[sp];
            if (found ? metric >= bestDistSq : metric > bestDistSq) {
                continue;
            }
            const nodeIdx = stackIndex[sp];
            let chunkIdx = this._nodeHeadChunk[nodeIdx];
            while (chunkIdx >= 0) {
                const count = this._chunkCount[chunkIdx];
                const base = chunkIdx << LANES_SHIFT;
                for (let lane = 0; lane < count; lane++) {
                    const i = base + lane;
                    const minX = this._chunkMinX[i];
                    const minY = this._chunkMinY[i];
                    const maxX = this._chunkMaxX[i];
                    const maxY = this._chunkMaxY[i];
                    const d = pointToAabbDistanceSq(px, py, minX, minY, maxX, maxY);
                    if (!found || d < bestDistSq) {
                        const entryIdx = this._chunkEntryIndex[i];
                        found = true;
                        bestDistSq = d;
                        bestHandle = {
                            index: entryIdx,
                            generation: this._chunkGeneration[i],
                            epoch: this._epoch,
                        };
                        bestItem = this._entryItems[entryIdx];
                        bestMinX = minX;
                        bestMinY = minY;
                        bestMaxX = maxX;
                        bestMaxY = maxY;
                        if (d === 0) {
                            return {
                                handle: bestHandle,
                                bounds: {
                                    min: { x: minX, y: minY },
                                    max: { x: maxX, y: maxY },
                                },
                                item: bestItem as TItem,
                                distanceSquared: 0,
                            };
                        }
                    }
                }
                chunkIdx = this._chunkNext[chunkIdx];
            }

            const firstChild = this._nodeFirstChild[nodeIdx];
            if (firstChild < 0) {
                continue;
            }
            const nodeCx = this._nodeCx[nodeIdx];
            const nodeCy = this._nodeCy[nodeIdx];
            const nodeHx = this._nodeHx[nodeIdx];
            const nodeHy = this._nodeHy[nodeIdx];
            let candidateCount = 0;
            for (let offset = 0; offset < 4; offset++) {
                const childIdx = firstChild + offset;
                if (this._nodeSubtreeCount[childIdx] <= 0) {
                    continue;
                }
                this._placement.getChildBounds(
                    this._childBounds,
                    nodeCx,
                    nodeCy,
                    nodeHx,
                    nodeHy,
                    offset
                );
                const d = pointToAabbDistanceSq(
                    px,
                    py,
                    this._childBounds[0],
                    this._childBounds[1],
                    this._childBounds[2],
                    this._childBounds[3]
                );
                if (found ? d < bestDistSq : d <= bestDistSq) {
                    candidateIndex[candidateCount] = childIdx;
                    candidateMetric[candidateCount] = d;
                    candidateCount++;
                }
            }
            if (candidateCount > 0) {
                sp = pushSortedDescending(
                    stackIndex,
                    stackMetric,
                    sp,
                    candidateIndex,
                    candidateMetric,
                    candidateCount
                );
            }
        }

        if (!found || bestHandle === null) {
            return null;
        }
        return {
            handle: bestHandle,
            bounds: {
                min: { x: bestMinX, y: bestMinY },
                max: { x: bestMaxX, y: bestMaxY },
            },
            item: bestItem as TItem,
            distanceSquared: bestDistSq,
        };
    }

    public enumerateOverlaps(
        bounds: readonly [IVec2Like, IVec2Like]
    ): Generator<QuadTreeHit<TItem>> {
        this._decodeBounds(bounds);
        return this._iterateRegion(
            this._version,
            this._epoch,
            this._inMinX,
            this._inMinY,
            this._inMaxX,
            this._inMaxY
        );
    }

    public countOverlaps(bounds: readonly [IVec2Like, IVec2Like]): number {
        this._decodeBounds(bounds);
        let matched = 0;
        this._executeRegion(false, this._inMinX, this._inMinY, this._inMaxX, this._inMaxY, {
            visit() {
                matched++;
                return true;
            },
        });
        return matched;
    }

    public anyOverlap(bounds: readonly [IVec2Like, IVec2Like]): boolean {
        this._decodeBounds(bounds);
        let any = false;
        this._executeRegion(false, this._inMinX, this._inMinY, this._inMaxX, this._inMaxY, {
            visit() {
                any = true;
                return false;
            },
        });
        return any;
    }

    public collectOverlaps(
        bounds: readonly [IVec2Like, IVec2Like],
        out: QuadHandle[]
    ): number {
        this._decodeBounds(bounds);
        return this._executeRegion(false, this._inMinX, this._inMinY, this._inMaxX, this._inMaxY, {
            visit(handle) {
                out.push(handle);
                return true;
            },
        });
    }

    public query(bounds: readonly [IVec2Like, IVec2Like]): ISpatialQueryResult<TItem>[] {
        const results: ISpatialQueryResult<TItem>[] = [];
        this.queryOverlaps(bounds, {
            visit(_handle, minX, minY, maxX, maxY, item) {
                results.push({
                    item,
                    bounds: {
                        min: { x: minX, y: minY },
                        max: { x: maxX, y: maxY },
                    },
                });
                return true;
            },
        });
        return results;
    }

    private *_iterateRegion(
        version: number,
        epoch: number,
        qMinX: number,
        qMinY: number,
        qMaxX: number,
        qMaxY: number
    ): Generator<QuadTreeHit<TItem>> {
        const placement = this._placement;
        const stack = new Int32Array(NODE_STACK_CAPACITY);
        let sp = 0;
        stack[sp++] = 0;

        while (sp > 0) {
            const nodeIdx = stack[--sp];
            let chunkIdx = this._nodeHeadChunk[nodeIdx];
            while (chunkIdx >= 0) {
                const count = this._chunkCount[chunkIdx];
                const base = chunkIdx << LANES_SHIFT;
                for (let lane = 0; lane < count; lane++) {
                    const i = base + lane;
                    const minX = this._chunkMinX[i];
                    const minY = this._chunkMinY[i];
                    const maxX = this._chunkMaxX[i];
                    const maxY = this._chunkMaxY[i];
                    if (!(minX <= qMaxX && maxX >= qMinX && minY <= qMaxY && maxY >= qMinY)) {
                        continue;
                    }
                    if (this._version !== version) {
                        throw new SpatialMutationError(
                            'QuadTree was modified during enumeration'
                        );
                    }
                    const entryIdx = this._chunkEntryIndex[i];
                    yield {
                        handle: {
                            index: entryIdx,
                            generation: this._chunkGeneration[i],
                            epoch,
                        },
                        bounds: {
                            min: { x: minX, y: minY },
                            max: { x: maxX, y: maxY },
                        },
                        item: this._entryItems[entryIdx],
                    };
                    if (this._version !== version) {
                        throw new SpatialMutationError(
                            'QuadTree was modified during enumeration'
                        );
                    }
                }
                chunkIdx = this._chunkNext[chunkIdx];
            }

            const firstChild = this._nodeFirstChild[nodeIdx];
            if (firstChild < 0) {
                continue;
            }
            if (
                nodeIdx === 0 &&
                !placement.canRootChildrenOverlap(
                    this._rootMinX,
                    this._rootMinY,
                    this._rootMaxX,
                    this._rootMaxY,
                    qMinX,
                    qMinY,
                    qMaxX,
                    qMaxY
                )
            ) {
                continue;
            }
            let childMask = placement.computeChildMask(
                this._nodeCx[nodeIdx],
                this._nodeCy[nodeIdx],
                this._nodeHx[nodeIdx],
                this._nodeHy[nodeIdx],
                qMinX,
                qMinY,
                qMaxX,
                qMaxY
            );
            while (childMask !== 0) {
                const offset = firstChildOffset(childMask);
                childMask &= childMask - 1;
                const childIdx = firstChild + offset;
                if (this._nodeSubtreeCount[childIdx] > 0) {
                    if (sp >= NODE_STACK_CAPACITY) {
                        throw new SpatialError('QuadTree traversal stack overflowed');
                    }
                    stack[sp++] = childIdx;
                }
            }
        }
    }

    private _executeRegion(
        contains: boolean,
        qMinX: number,
        qMinY: number,
        qMaxX: number,
        qMaxY: number,
        visitor: QuadVisitor<TItem>
    ): number {
        const version = this._version;
        const placement = this._placement;
        const stack = new Int32Array(NODE_STACK_CAPACITY);
        let sp = 0;
        stack[sp++] = 0;
        let matched = 0;

        while (sp > 0) {
            const nodeIdx = stack[--sp];
            let chunkIdx = this._nodeHeadChunk[nodeIdx];
            while (chunkIdx >= 0) {
                const count = this._chunkCount[chunkIdx];
                const base = chunkIdx << LANES_SHIFT;
                for (let lane = 0; lane < count; lane++) {
                    const i = base + lane;
                    const minX = this._chunkMinX[i];
                    const minY = this._chunkMinY[i];
                    const maxX = this._chunkMaxX[i];
                    const maxY = this._chunkMaxY[i];
                    const accept = contains
                        ? qMinX <= minX && maxX <= qMaxX && qMinY <= minY && maxY <= qMaxY
                        : minX <= qMaxX && maxX >= qMinX && minY <= qMaxY && maxY >= qMinY;
                    if (!accept) {
                        continue;
                    }
                    const entryIdx = this._chunkEntryIndex[i];
                    const handle: QuadHandle = {
                        index: entryIdx,
                        generation: this._chunkGeneration[i],
                        epoch: this._epoch,
                    };
                    matched++;
                    if (
                        !visitor.visit(
                            handle,
                            minX,
                            minY,
                            maxX,
                            maxY,
                            this._entryItems[entryIdx]
                        )
                    ) {
                        return matched;
                    }
                    if (this._version !== version) {
                        throw new SpatialMutationError('QuadTree was modified during query');
                    }
                }
                chunkIdx = this._chunkNext[chunkIdx];
            }

            const firstChild = this._nodeFirstChild[nodeIdx];
            if (firstChild < 0) {
                continue;
            }
            if (
                nodeIdx === 0 &&
                !placement.canRootChildrenOverlap(
                    this._rootMinX,
                    this._rootMinY,
                    this._rootMaxX,
                    this._rootMaxY,
                    qMinX,
                    qMinY,
                    qMaxX,
                    qMaxY
                )
            ) {
                continue;
            }
            let childMask = placement.computeChildMask(
                this._nodeCx[nodeIdx],
                this._nodeCy[nodeIdx],
                this._nodeHx[nodeIdx],
                this._nodeHy[nodeIdx],
                qMinX,
                qMinY,
                qMaxX,
                qMaxY
            );
            while (childMask !== 0) {
                const offset = firstChildOffset(childMask);
                childMask &= childMask - 1;
                const childIdx = firstChild + offset;
                if (this._nodeSubtreeCount[childIdx] > 0) {
                    if (sp >= NODE_STACK_CAPACITY) {
                        throw new SpatialError('QuadTree traversal stack overflowed');
                    }
                    stack[sp++] = childIdx;
                }
            }
        }

        return matched;
    }

    private _visitRay(ray: RayData, visitor: QuadRayVisitor<TItem>): number {
        if (
            this._rayAabb(
                ray,
                ray.maxDistance,
                this._rootMinX,
                this._rootMinY,
                this._rootMaxX,
                this._rootMaxY
            ) < 0
        ) {
            return 0;
        }

        const version = this._version;
        const placement = this._placement;
        const stack = new Int32Array(NODE_STACK_CAPACITY);
        let sp = 0;
        stack[sp++] = 0;
        let matched = 0;

        while (sp > 0) {
            const nodeIdx = stack[--sp];
            let chunkIdx = this._nodeHeadChunk[nodeIdx];
            while (chunkIdx >= 0) {
                const count = this._chunkCount[chunkIdx];
                const base = chunkIdx << LANES_SHIFT;
                for (let lane = 0; lane < count; lane++) {
                    const i = base + lane;
                    const minX = this._chunkMinX[i];
                    const minY = this._chunkMinY[i];
                    const maxX = this._chunkMaxX[i];
                    const maxY = this._chunkMaxY[i];
                    const t = this._rayAabb(ray, ray.maxDistance, minX, minY, maxX, maxY);
                    if (t < 0) {
                        continue;
                    }
                    const entryIdx = this._chunkEntryIndex[i];
                    const handle: QuadHandle = {
                        index: entryIdx,
                        generation: this._chunkGeneration[i],
                        epoch: this._epoch,
                    };
                    matched++;
                    if (
                        !visitor.visit(
                            handle,
                            minX,
                            minY,
                            maxX,
                            maxY,
                            this._entryItems[entryIdx],
                            t
                        )
                    ) {
                        return matched;
                    }
                    if (this._version !== version) {
                        throw new SpatialMutationError('QuadTree was modified during query');
                    }
                }
                chunkIdx = this._chunkNext[chunkIdx];
            }

            const firstChild = this._nodeFirstChild[nodeIdx];
            if (firstChild < 0) {
                continue;
            }
            const nodeCx = this._nodeCx[nodeIdx];
            const nodeCy = this._nodeCy[nodeIdx];
            const nodeHx = this._nodeHx[nodeIdx];
            const nodeHy = this._nodeHy[nodeIdx];
            for (let offset = 0; offset < 4; offset++) {
                const childIdx = firstChild + offset;
                if (this._nodeSubtreeCount[childIdx] <= 0) {
                    continue;
                }
                placement.getChildBounds(
                    this._childBounds,
                    nodeCx,
                    nodeCy,
                    nodeHx,
                    nodeHy,
                    offset
                );
                if (
                    this._rayAabb(
                        ray,
                        ray.maxDistance,
                        this._childBounds[0],
                        this._childBounds[1],
                        this._childBounds[2],
                        this._childBounds[3]
                    ) >= 0
                ) {
                    if (sp >= NODE_STACK_CAPACITY) {
                        throw new SpatialError('QuadTree traversal stack overflowed');
                    }
                    stack[sp++] = childIdx;
                }
            }
        }

        return matched;
    }

    private _prepareRay(
        origin: IVec2Like,
        direction: IVec2Like,
        maxDistance: number
    ): RayData {
        if (!origin || !direction) {
            throw new SpatialError('Ray origin and direction are required');
        }
        const ox = origin.x;
        const oy = origin.y;
        const rawDx = direction.x;
        const rawDy = direction.y;
        if (
            !Number.isFinite(ox) ||
            !Number.isFinite(oy) ||
            !Number.isFinite(rawDx) ||
            !Number.isFinite(rawDy)
        ) {
            throw new SpatialError('Ray origin and direction must be finite', {
                origin,
                direction,
            });
        }
        const lengthSq = rawDx * rawDx + rawDy * rawDy;
        if (!(lengthSq > 0)) {
            throw new SpatialError('Ray direction must be non-zero', { direction });
        }
        if (typeof maxDistance !== 'number' || Number.isNaN(maxDistance) || maxDistance < 0) {
            throw new SpatialError('Ray maxDistance must be a non-negative number', {
                maxDistance,
            });
        }
        const length = Math.sqrt(lengthSq);
        const dx = rawDx / length;
        const dy = rawDy / length;
        return {
            ox,
            oy,
            dx,
            dy,
            invDx: dx === 0 ? 0 : 1 / dx,
            invDy: dy === 0 ? 0 : 1 / dy,
            maxDistance,
        };
    }

    private _rayAabb(
        ray: RayData,
        maxDistance: number,
        minX: number,
        minY: number,
        maxX: number,
        maxY: number
    ): number {
        let tMin = 0;
        let tMax = maxDistance;
        if (ray.dx === 0) {
            if (ray.ox < minX || ray.ox > maxX) {
                return -1;
            }
        } else {
            let t1 = (minX - ray.ox) * ray.invDx;
            let t2 = (maxX - ray.ox) * ray.invDx;
            if (t1 > t2) {
                const tmp = t1;
                t1 = t2;
                t2 = tmp;
            }
            if (t1 > tMin) {
                tMin = t1;
            }
            if (t2 < tMax) {
                tMax = t2;
            }
            if (tMin > tMax) {
                return -1;
            }
        }
        if (ray.dy === 0) {
            if (ray.oy < minY || ray.oy > maxY) {
                return -1;
            }
        } else {
            let t1 = (minY - ray.oy) * ray.invDy;
            let t2 = (maxY - ray.oy) * ray.invDy;
            if (t1 > t2) {
                const tmp = t1;
                t1 = t2;
                t2 = tmp;
            }
            if (t1 > tMin) {
                tMin = t1;
            }
            if (t2 < tMax) {
                tMax = t2;
            }
            if (tMin > tMax) {
                return -1;
            }
        }
        return tMin;
    }

    private _makeRaycastHit(
        handle: QuadHandle,
        item: TItem,
        ray: RayData,
        distance: number,
        minX: number,
        minY: number,
        maxX: number,
        maxY: number
    ): QuadRaycastHit<TItem> {
        let nx = 0;
        let ny = 0;
        const px = ray.ox + ray.dx * distance;
        const py = ray.oy + ray.dy * distance;
        if (distance > 0) {
            const distMinX = Math.abs(px - minX);
            const distMaxX = Math.abs(px - maxX);
            const distMinY = Math.abs(py - minY);
            const distMaxY = Math.abs(py - maxY);
            const onX = Math.min(distMinX, distMaxX) <= Math.min(distMinY, distMaxY);
            if (onX) {
                nx = distMinX <= distMaxX ? -1 : 1;
            } else {
                ny = distMinY <= distMaxY ? -1 : 1;
            }
        }
        return {
            handle,
            item,
            distance,
            point: { x: px, y: py },
            normal: { x: nx, y: ny },
        };
    }

    private _insertContained(
        minX: number,
        minY: number,
        maxX: number,
        maxY: number,
        item: TItem
    ): QuadHandle {
        let entryIdx = this._freeEntryHead;
        let generation: number;
        if (entryIdx >= 0) {
            this._freeEntryHead = this._entryNode[entryIdx];
            generation = (this._entryGeneration[entryIdx] + 1) >>> 0;
            this._entryGeneration[entryIdx] = generation;
        } else {
            entryIdx = this._entryHighWater;
            this._ensureEntryCapacity(entryIdx + 1);
            this._entryHighWater = entryIdx + 1;
            generation = 1;
            this._entryGeneration[entryIdx] = generation;
        }

        try {
            this._insertEntryIntoTree(entryIdx, generation, minX, minY, maxX, maxY);
        } catch (error) {
            this._entryGeneration[entryIdx] = (this._entryGeneration[entryIdx] + 1) >>> 0;
            this._entryNode[entryIdx] = this._freeEntryHead;
            this._freeEntryHead = entryIdx;
            throw error;
        }

        this._entryItems[entryIdx] = item;
        this._count++;
        this._version++;
        return { index: entryIdx, generation, epoch: this._epoch };
    }

    private _insertEntryIntoTree(
        entryIdx: number,
        generation: number,
        minX: number,
        minY: number,
        maxX: number,
        maxY: number
    ): number {
        let nodeIdx = 0;
        let depth = 0;
        while (true) {
            const firstChild = this._nodeFirstChild[nodeIdx];
            if (firstChild < 0) {
                if (
                    this._nodeItemCount[nodeIdx] >= this._config.maxLeafItems &&
                    depth < this._config.maxDepth &&
                    this._nodeHx[nodeIdx] * 0.5 > 0 &&
                    this._nodeHy[nodeIdx] * 0.5 > 0
                ) {
                    this._splitNode(nodeIdx);
                } else {
                    break;
                }
            }
            const childOffset = this._placement.selectChild(
                this._nodeCx[nodeIdx],
                this._nodeCy[nodeIdx],
                this._nodeHx[nodeIdx],
                this._nodeHy[nodeIdx],
                minX,
                minY,
                maxX,
                maxY
            );
            if (childOffset < 0) {
                break;
            }
            nodeIdx = this._nodeFirstChild[nodeIdx] + childOffset;
            depth++;
        }

        this._insertIntoNodeChunk(nodeIdx, entryIdx, generation, minX, minY, maxX, maxY);
        this._nodeItemCount[nodeIdx]++;
        for (let cur = nodeIdx; cur >= 0; cur = this._nodeParent[cur]) {
            this._nodeSubtreeCount[cur]++;
        }
        return nodeIdx;
    }

    private _splitNode(nodeIdx: number): void {
        this._ensureNodeCapacity(this._nodeHighWater + 4);
        const firstChild = this._allocateNodeBlock();
        const cx = this._nodeCx[nodeIdx];
        const cy = this._nodeCy[nodeIdx];
        const hx = this._nodeHx[nodeIdx];
        const hy = this._nodeHy[nodeIdx];
        const chx = hx * 0.5;
        const chy = hy * 0.5;
        const oldHeadChunk = this._nodeHeadChunk[nodeIdx];

        for (let offset = 0; offset < 4; offset++) {
            const childIdx = firstChild + offset;
            this._nodeFirstChild[childIdx] = -1;
            this._nodeHeadChunk[childIdx] = -1;
            this._nodeCx[childIdx] = (offset & 1) !== 0 ? cx + chx : cx - chx;
            this._nodeCy[childIdx] = (offset & 2) !== 0 ? cy + chy : cy - chy;
            this._nodeHx[childIdx] = chx;
            this._nodeHy[childIdx] = chy;
            this._nodeItemCount[childIdx] = 0;
            this._nodeSubtreeCount[childIdx] = 0;
            this._nodeParent[childIdx] = nodeIdx;
        }

        this._nodeHeadChunk[nodeIdx] = -1;
        this._nodeItemCount[nodeIdx] = 0;
        this._nodeFirstChild[nodeIdx] = firstChild;

        const scratchMinX = this._splitMinX;
        const scratchMinY = this._splitMinY;
        const scratchMaxX = this._splitMaxX;
        const scratchMaxY = this._splitMaxY;
        const scratchEntry = this._splitEntry;
        const scratchGeneration = this._splitGeneration;

        let chunkIdx = oldHeadChunk;
        while (chunkIdx >= 0) {
            const count = this._chunkCount[chunkIdx];
            const base = chunkIdx << LANES_SHIFT;
            for (let lane = 0; lane < count; lane++) {
                scratchMinX[lane] = this._chunkMinX[base + lane];
                scratchMinY[lane] = this._chunkMinY[base + lane];
                scratchMaxX[lane] = this._chunkMaxX[base + lane];
                scratchMaxY[lane] = this._chunkMaxY[base + lane];
                scratchEntry[lane] = this._chunkEntryIndex[base + lane];
                scratchGeneration[lane] = this._chunkGeneration[base + lane];
            }
            const nextChunk = this._chunkNext[chunkIdx];
            this._releaseChunk(chunkIdx);

            for (let lane = 0; lane < count; lane++) {
                const minX = scratchMinX[lane];
                const minY = scratchMinY[lane];
                const maxX = scratchMaxX[lane];
                const maxY = scratchMaxY[lane];
                const childOffset = this._placement.selectChild(
                    cx,
                    cy,
                    hx,
                    hy,
                    minX,
                    minY,
                    maxX,
                    maxY
                );
                const targetIdx = childOffset >= 0 ? firstChild + childOffset : nodeIdx;
                this._insertIntoNodeChunk(
                    targetIdx,
                    scratchEntry[lane],
                    scratchGeneration[lane],
                    minX,
                    minY,
                    maxX,
                    maxY
                );
                this._nodeItemCount[targetIdx]++;
                if (targetIdx !== nodeIdx) {
                    this._nodeSubtreeCount[targetIdx]++;
                }
            }
            chunkIdx = nextChunk;
        }
    }

    private _allocateNodeBlock(): number {
        const freeHead = this._freeNodeBlockHead;
        if (freeHead >= 0) {
            this._freeNodeBlockHead = this._nodeFirstChild[freeHead];
            this._activeNodeCount += 4;
            return freeHead;
        }
        const block = this._nodeHighWater;
        this._nodeHighWater = block + 4;
        this._activeNodeCount += 4;
        return block;
    }

    private _insertIntoNodeChunk(
        nodeIdx: number,
        entryIdx: number,
        generation: number,
        minX: number,
        minY: number,
        maxX: number,
        maxY: number
    ): void {
        const head = this._nodeHeadChunk[nodeIdx];
        let chunkIdx: number;
        let lane: number;
        if (head < 0 || this._chunkCount[head] === LANES_PER_CHUNK) {
            this._ensureChunkCapacity(this._chunkHighWater + 1);
            const freeChunk = this._freeChunkHead;
            if (freeChunk >= 0) {
                this._freeChunkHead = this._chunkNext[freeChunk];
                chunkIdx = freeChunk;
            } else {
                chunkIdx = this._chunkHighWater;
                this._chunkHighWater = chunkIdx + 1;
            }
            this._activeChunkCount++;
            lane = 0;
            const base = chunkIdx << LANES_SHIFT;
            this._chunkMinX[base] = minX;
            this._chunkMinY[base] = minY;
            this._chunkMaxX[base] = maxX;
            this._chunkMaxY[base] = maxY;
            this._chunkEntryIndex[base] = entryIdx;
            this._chunkGeneration[base] = generation;
            this._entryNode[entryIdx] = nodeIdx;
            this._entryChunk[entryIdx] = chunkIdx;
            this._entryLane[entryIdx] = lane;
            this._chunkNext[chunkIdx] = this._nodeHeadChunk[nodeIdx];
            this._chunkCount[chunkIdx] = 1;
            this._nodeHeadChunk[nodeIdx] = chunkIdx;
            return;
        }

        chunkIdx = head;
        lane = this._chunkCount[head];
        const base = (chunkIdx << LANES_SHIFT) + lane;
        this._chunkMinX[base] = minX;
        this._chunkMinY[base] = minY;
        this._chunkMaxX[base] = maxX;
        this._chunkMaxY[base] = maxY;
        this._chunkEntryIndex[base] = entryIdx;
        this._chunkGeneration[base] = generation;
        this._entryNode[entryIdx] = nodeIdx;
        this._entryChunk[entryIdx] = chunkIdx;
        this._entryLane[entryIdx] = lane;
        this._chunkCount[head] = lane + 1;
    }

    private _releaseChunk(chunkIdx: number): void {
        this._chunkCount[chunkIdx] = 0;
        this._chunkNext[chunkIdx] = this._freeChunkHead;
        this._freeChunkHead = chunkIdx;
        this._activeChunkCount--;
    }

    private _detachEntryFromNode(entryIdx: number): number {
        const nodeIdx = this._entryNode[entryIdx];
        const chunkIdx = this._entryChunk[entryIdx];
        const lane = this._entryLane[entryIdx];
        const headChunk = this._nodeHeadChunk[nodeIdx];
        const lastLane = this._chunkCount[headChunk] - 1;
        if (chunkIdx !== headChunk || lane !== lastLane) {
            const src = (headChunk << LANES_SHIFT) + lastLane;
            const dst = (chunkIdx << LANES_SHIFT) + lane;
            this._chunkMinX[dst] = this._chunkMinX[src];
            this._chunkMinY[dst] = this._chunkMinY[src];
            this._chunkMaxX[dst] = this._chunkMaxX[src];
            this._chunkMaxY[dst] = this._chunkMaxY[src];
            this._chunkEntryIndex[dst] = this._chunkEntryIndex[src];
            this._chunkGeneration[dst] = this._chunkGeneration[src];
            const movedEntryIdx = this._chunkEntryIndex[src];
            this._entryChunk[movedEntryIdx] = chunkIdx;
            this._entryLane[movedEntryIdx] = lane;
        }
        this._chunkCount[headChunk] = lastLane;
        if (lastLane === 0) {
            this._nodeHeadChunk[nodeIdx] = this._chunkNext[headChunk];
            this._releaseChunk(headChunk);
        }
        this._nodeItemCount[nodeIdx]--;
        for (let cur = nodeIdx; cur >= 0; cur = this._nodeParent[cur]) {
            this._nodeSubtreeCount[cur]--;
        }
        return nodeIdx;
    }

    private _tryCollapseAncestors(startNodeIdx: number): void {
        let parentIdx = this._nodeParent[startNodeIdx];
        const scratchMinX = this._splitMinX;
        const scratchMinY = this._splitMinY;
        const scratchMaxX = this._splitMaxX;
        const scratchMaxY = this._splitMaxY;
        const scratchEntry = this._splitEntry;
        const scratchGeneration = this._splitGeneration;

        while (parentIdx >= 0) {
            if (this._nodeSubtreeCount[parentIdx] > this._config.mergeThreshold) {
                return;
            }
            const firstChild = this._nodeFirstChild[parentIdx];
            if (firstChild < 0) {
                return;
            }
            if (
                this._nodeFirstChild[firstChild] >= 0 ||
                this._nodeFirstChild[firstChild + 1] >= 0 ||
                this._nodeFirstChild[firstChild + 2] >= 0 ||
                this._nodeFirstChild[firstChild + 3] >= 0
            ) {
                return;
            }

            for (let offset = 0; offset < 4; offset++) {
                const childIdx = firstChild + offset;
                let chunkIdx = this._nodeHeadChunk[childIdx];
                this._nodeHeadChunk[childIdx] = -1;
                this._nodeItemCount[childIdx] = 0;
                this._nodeSubtreeCount[childIdx] = 0;
                while (chunkIdx >= 0) {
                    const count = this._chunkCount[chunkIdx];
                    const base = chunkIdx << LANES_SHIFT;
                    for (let lane = 0; lane < count; lane++) {
                        scratchMinX[lane] = this._chunkMinX[base + lane];
                        scratchMinY[lane] = this._chunkMinY[base + lane];
                        scratchMaxX[lane] = this._chunkMaxX[base + lane];
                        scratchMaxY[lane] = this._chunkMaxY[base + lane];
                        scratchEntry[lane] = this._chunkEntryIndex[base + lane];
                        scratchGeneration[lane] = this._chunkGeneration[base + lane];
                    }
                    const nextChunk = this._chunkNext[chunkIdx];
                    this._releaseChunk(chunkIdx);
                    for (let lane = 0; lane < count; lane++) {
                        this._insertIntoNodeChunk(
                            parentIdx,
                            scratchEntry[lane],
                            scratchGeneration[lane],
                            scratchMinX[lane],
                            scratchMinY[lane],
                            scratchMaxX[lane],
                            scratchMaxY[lane]
                        );
                        this._nodeItemCount[parentIdx]++;
                    }
                    chunkIdx = nextChunk;
                }
            }

            this._nodeFirstChild[parentIdx] = -1;
            this._nodeFirstChild[firstChild] = this._freeNodeBlockHead;
            this._freeNodeBlockHead = firstChild;
            this._activeNodeCount -= 4;
            parentIdx = this._nodeParent[parentIdx];
        }
    }

    private _resolveLiveEntry(handle: QuadHandle | null | undefined): number {
        if (!handle) {
            return -1;
        }
        if (handle.epoch !== this._epoch) {
            return -1;
        }
        const idx = handle.index;
        if (!Number.isInteger(idx) || idx < 0 || idx >= this._entryHighWater) {
            return -1;
        }
        const generation = this._entryGeneration[idx];
        if ((generation & 1) === 0 || generation !== handle.generation) {
            return -1;
        }
        return idx;
    }

    private _containsRoot(minX: number, minY: number, maxX: number, maxY: number): boolean {
        return (
            minX >= this._rootMinX &&
            maxX <= this._rootMaxX &&
            minY >= this._rootMinY &&
            maxY <= this._rootMaxY
        );
    }

    private _tryDecodeBounds(bounds: readonly [IVec2Like, IVec2Like]): boolean {
        if (!Array.isArray(bounds) || bounds.length !== 2) {
            return false;
        }
        const min = bounds[0];
        const max = bounds[1];
        if (!min || !max) {
            return false;
        }
        const minX = min.x;
        const minY = min.y;
        const maxX = max.x;
        const maxY = max.y;
        if (
            !Number.isFinite(minX) ||
            !Number.isFinite(minY) ||
            !Number.isFinite(maxX) ||
            !Number.isFinite(maxY) ||
            minX > maxX ||
            minY > maxY
        ) {
            return false;
        }
        this._inMinX = minX;
        this._inMinY = minY;
        this._inMaxX = maxX;
        this._inMaxY = maxY;
        return true;
    }

    private _decodeBounds(bounds: readonly [IVec2Like, IVec2Like]): void {
        if (!this._tryDecodeBounds(bounds)) {
            throw new SpatialBoundsError('Invalid bounds: finite and min must be <= max', {
                bounds,
            });
        }
    }

    private _validateConfig(): void {
        const config = this._config;
        if (!Number.isInteger(config.maxLeafItems) || config.maxLeafItems < 1) {
            throw new SpatialConfigError('maxLeafItems must be a positive integer', {
                maxLeafItems: config.maxLeafItems,
            });
        }
        if (
            !Number.isInteger(config.maxDepth) ||
            config.maxDepth < 1 ||
            config.maxDepth > MAX_DEPTH_LIMIT
        ) {
            throw new SpatialConfigError(
                `maxDepth must be an integer between 1 and ${MAX_DEPTH_LIMIT}`,
                { maxDepth: config.maxDepth }
            );
        }
        if (config.mergeOnRemove) {
            if (
                !Number.isInteger(config.mergeThreshold) ||
                config.mergeThreshold < 0 ||
                config.mergeThreshold >= config.maxLeafItems
            ) {
                throw new SpatialConfigError(
                    'mergeThreshold must be an integer below maxLeafItems',
                    {
                        mergeThreshold: config.mergeThreshold,
                        maxLeafItems: config.maxLeafItems,
                    }
                );
            }
        }
        if (
            !Number.isInteger(config.initialNodeCapacity) ||
            config.initialNodeCapacity < 4
        ) {
            throw new SpatialConfigError('initialNodeCapacity must be an integer of at least 4', {
                initialNodeCapacity: config.initialNodeCapacity,
            });
        }
        if (
            !Number.isInteger(config.initialElementCapacity) ||
            config.initialElementCapacity < 4
        ) {
            throw new SpatialConfigError(
                'initialElementCapacity must be an integer of at least 4',
                { initialElementCapacity: config.initialElementCapacity }
            );
        }
        if (config.placement !== 'tight' && config.placement !== 'loose') {
            throw new SpatialConfigError('placement must be "tight" or "loose"', {
                placement: config.placement,
            });
        }
    }

    private _initRootNode(): void {
        this._nodeCx[0] = this._rootCx;
        this._nodeCy[0] = this._rootCy;
        this._nodeHx[0] = this._rootHx;
        this._nodeHy[0] = this._rootHy;
        this._nodeFirstChild[0] = -1;
        this._nodeHeadChunk[0] = -1;
        this._nodeItemCount[0] = 0;
        this._nodeSubtreeCount[0] = 0;
        this._nodeParent[0] = -1;
        this._nodeHighWater = 1;
        this._activeNodeCount = 1;
    }

    private _ensureEntryCapacity(required: number): void {
        if (required <= this._entryGeneration.length) {
            return;
        }
        let newCapacity =
            this._entryGeneration.length === 0 ? 16 : this._entryGeneration.length * 2;
        if (newCapacity < required) {
            newCapacity = required;
        }
        const generation = new Uint32Array(newCapacity);
        generation.set(this._entryGeneration);
        const node = new Int32Array(newCapacity);
        node.set(this._entryNode);
        const chunk = new Int32Array(newCapacity);
        chunk.set(this._entryChunk);
        const lane = new Int32Array(newCapacity);
        lane.set(this._entryLane);
        const items = this._entryItems.slice();
        items.length = newCapacity;
        this._entryGeneration = generation;
        this._entryNode = node;
        this._entryChunk = chunk;
        this._entryLane = lane;
        this._entryItems = items;
    }

    private _ensureNodeCapacity(required: number): void {
        if (required <= this._nodeCx.length) {
            return;
        }
        let newCapacity = this._nodeCx.length === 0 ? 16 : this._nodeCx.length * 2;
        if (newCapacity < required) {
            newCapacity = required;
        }
        const nodeCx = new Float64Array(newCapacity);
        nodeCx.set(this._nodeCx);
        const nodeCy = new Float64Array(newCapacity);
        nodeCy.set(this._nodeCy);
        const nodeHx = new Float64Array(newCapacity);
        nodeHx.set(this._nodeHx);
        const nodeHy = new Float64Array(newCapacity);
        nodeHy.set(this._nodeHy);
        const firstChild = new Int32Array(newCapacity);
        firstChild.set(this._nodeFirstChild);
        const headChunk = new Int32Array(newCapacity);
        headChunk.set(this._nodeHeadChunk);
        const itemCount = new Int32Array(newCapacity);
        itemCount.set(this._nodeItemCount);
        const subtreeCount = new Int32Array(newCapacity);
        subtreeCount.set(this._nodeSubtreeCount);
        const parent = new Int32Array(newCapacity);
        parent.set(this._nodeParent);
        this._nodeCx = nodeCx;
        this._nodeCy = nodeCy;
        this._nodeHx = nodeHx;
        this._nodeHy = nodeHy;
        this._nodeFirstChild = firstChild;
        this._nodeHeadChunk = headChunk;
        this._nodeItemCount = itemCount;
        this._nodeSubtreeCount = subtreeCount;
        this._nodeParent = parent;
    }

    private _ensureChunkCapacity(required: number): void {
        if (required <= this._chunkCount.length) {
            return;
        }
        let newCapacity = this._chunkCount.length === 0 ? 16 : this._chunkCount.length * 2;
        if (newCapacity < required) {
            newCapacity = required;
        }
        if (newCapacity > MAX_CHUNK_CAPACITY) {
            throw new SpatialError('QuadTree chunk capacity overflowed');
        }
        const lanes = newCapacity * LANES_PER_CHUNK;
        const minX = new Float64Array(lanes);
        minX.set(this._chunkMinX);
        const minY = new Float64Array(lanes);
        minY.set(this._chunkMinY);
        const maxX = new Float64Array(lanes);
        maxX.set(this._chunkMaxX);
        const maxY = new Float64Array(lanes);
        maxY.set(this._chunkMaxY);
        const entryIndex = new Int32Array(lanes);
        entryIndex.set(this._chunkEntryIndex);
        const generation = new Uint32Array(lanes);
        generation.set(this._chunkGeneration);
        const next = new Int32Array(newCapacity);
        next.set(this._chunkNext);
        const count = new Int32Array(newCapacity);
        count.set(this._chunkCount);
        this._chunkMinX = minX;
        this._chunkMinY = minY;
        this._chunkMaxX = maxX;
        this._chunkMaxY = maxY;
        this._chunkEntryIndex = entryIndex;
        this._chunkGeneration = generation;
        this._chunkNext = next;
        this._chunkCount = count;
    }

    private _resetEmptyStorage(): void {
        this._entryHighWater = 0;
        this._freeEntryHead = -1;
        this._chunkHighWater = 0;
        this._activeChunkCount = 0;
        this._freeChunkHead = -1;
        this._freeNodeBlockHead = -1;

        this._nodeCx = new Float64Array(4);
        this._nodeCy = new Float64Array(4);
        this._nodeHx = new Float64Array(4);
        this._nodeHy = new Float64Array(4);
        this._nodeFirstChild = new Int32Array(4);
        this._nodeHeadChunk = new Int32Array(4);
        this._nodeItemCount = new Int32Array(4);
        this._nodeSubtreeCount = new Int32Array(4);
        this._nodeParent = new Int32Array(4);

        this._chunkMinX = new Float64Array(0);
        this._chunkMinY = new Float64Array(0);
        this._chunkMaxX = new Float64Array(0);
        this._chunkMaxY = new Float64Array(0);
        this._chunkEntryIndex = new Int32Array(0);
        this._chunkGeneration = new Uint32Array(0);
        this._chunkNext = new Int32Array(0);
        this._chunkCount = new Int32Array(0);

        this._entryGeneration = new Uint32Array(0);
        this._entryNode = new Int32Array(0);
        this._entryChunk = new Int32Array(0);
        this._entryLane = new Int32Array(0);
        this._entryItems = [];

        this._initRootNode();
    }

    private _compactChunks(): void {
        const active = this._activeChunkCount;
        if (
            active === 0 ||
            (this._freeChunkHead < 0 &&
                this._chunkHighWater === active &&
                this._chunkCount.length === active)
        ) {
            return;
        }
        const lanes = active * LANES_PER_CHUNK;
        const minX = new Float64Array(lanes);
        const minY = new Float64Array(lanes);
        const maxX = new Float64Array(lanes);
        const maxY = new Float64Array(lanes);
        const entryIndex = new Int32Array(lanes);
        const generation = new Uint32Array(lanes);
        const next = new Int32Array(active);
        const count = new Int32Array(active);
        let writeCursor = 0;

        for (let nodeIdx = 0; nodeIdx < this._nodeHighWater; nodeIdx++) {
            let oldChunk = this._nodeHeadChunk[nodeIdx];
            if (oldChunk < 0) {
                continue;
            }
            let newHead = -1;
            let prevNew = -1;
            while (oldChunk >= 0) {
                const chunkCount = this._chunkCount[oldChunk];
                const nextOld = this._chunkNext[oldChunk];
                const newIdx = writeCursor++;
                const src = oldChunk << LANES_SHIFT;
                const dst = newIdx << LANES_SHIFT;
                for (let lane = 0; lane < chunkCount; lane++) {
                    minX[dst + lane] = this._chunkMinX[src + lane];
                    minY[dst + lane] = this._chunkMinY[src + lane];
                    maxX[dst + lane] = this._chunkMaxX[src + lane];
                    maxY[dst + lane] = this._chunkMaxY[src + lane];
                    const entry = this._chunkEntryIndex[src + lane];
                    entryIndex[dst + lane] = entry;
                    generation[dst + lane] = this._chunkGeneration[src + lane];
                    this._entryChunk[entry] = newIdx;
                }
                count[newIdx] = chunkCount;
                next[newIdx] = -1;
                if (prevNew < 0) {
                    newHead = newIdx;
                } else {
                    next[prevNew] = newIdx;
                }
                prevNew = newIdx;
                oldChunk = nextOld;
            }
            this._nodeHeadChunk[nodeIdx] = newHead;
        }

        this._chunkMinX = minX;
        this._chunkMinY = minY;
        this._chunkMaxX = maxX;
        this._chunkMaxY = maxY;
        this._chunkEntryIndex = entryIndex;
        this._chunkGeneration = generation;
        this._chunkNext = next;
        this._chunkCount = count;
        this._chunkHighWater = writeCursor;
        this._freeChunkHead = -1;
    }

    private _trimNodeStorage(): void {
        const used = this._nodeHighWater;
        if (used >= this._nodeCx.length) {
            return;
        }
        const nodeCx = this._nodeCx.slice(0, used);
        const nodeCy = this._nodeCy.slice(0, used);
        const nodeHx = this._nodeHx.slice(0, used);
        const nodeHy = this._nodeHy.slice(0, used);
        const firstChild = this._nodeFirstChild.slice(0, used);
        const headChunk = this._nodeHeadChunk.slice(0, used);
        const itemCount = this._nodeItemCount.slice(0, used);
        const subtreeCount = this._nodeSubtreeCount.slice(0, used);
        const parent = this._nodeParent.slice(0, used);
        this._nodeCx = nodeCx;
        this._nodeCy = nodeCy;
        this._nodeHx = nodeHx;
        this._nodeHy = nodeHy;
        this._nodeFirstChild = firstChild;
        this._nodeHeadChunk = headChunk;
        this._nodeItemCount = itemCount;
        this._nodeSubtreeCount = subtreeCount;
        this._nodeParent = parent;
    }

    private _trimEntryStorage(): void {
        const used = this._entryHighWater;
        if (used >= this._entryGeneration.length) {
            return;
        }
        const generation = this._entryGeneration.slice(0, used);
        const node = this._entryNode.slice(0, used);
        const chunk = this._entryChunk.slice(0, used);
        const lane = this._entryLane.slice(0, used);
        this._entryGeneration = generation;
        this._entryNode = node;
        this._entryChunk = chunk;
        this._entryLane = lane;
        this._entryItems = this._entryItems.slice(0, used);
    }

    private _computeActiveDepth(): number {
        return this._nodeDepth(0);
    }

    private _nodeDepth(nodeIdx: number): number {
        const firstChild = this._nodeFirstChild[nodeIdx];
        if (firstChild < 0) {
            return 0;
        }
        let best = 0;
        for (let offset = 0; offset < 4; offset++) {
            const depth = 1 + this._nodeDepth(firstChild + offset);
            if (depth > best) {
                best = depth;
            }
        }
        return best;
    }

    private _memoryUsage(): number {
        return (
            this._nodeCx.byteLength +
            this._nodeCy.byteLength +
            this._nodeHx.byteLength +
            this._nodeHy.byteLength +
            this._nodeFirstChild.byteLength +
            this._nodeHeadChunk.byteLength +
            this._nodeItemCount.byteLength +
            this._nodeSubtreeCount.byteLength +
            this._nodeParent.byteLength +
            this._chunkMinX.byteLength +
            this._chunkMinY.byteLength +
            this._chunkMaxX.byteLength +
            this._chunkMaxY.byteLength +
            this._chunkEntryIndex.byteLength +
            this._chunkGeneration.byteLength +
            this._chunkNext.byteLength +
            this._chunkCount.byteLength +
            this._entryGeneration.byteLength +
            this._entryNode.byteLength +
            this._entryChunk.byteLength +
            this._entryLane.byteLength
        );
    }
}
