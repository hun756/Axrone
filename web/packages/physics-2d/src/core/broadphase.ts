import { AABB2D } from '@axrone/geometry';
import type { IVec2Like } from '@axrone/numeric';
import type { ShapeId } from '../types';

interface TreeNode<TUserData = ShapeId> {
    readonly id: number;
    readonly aabb: AABB2D;
    userData: TUserData | null;
    parent: number;
    child1: number;
    child2: number;
    height: number;
}

const NULL_NODE = -1;

/**
 * Rebalance interval constant — tree is rebuilt when cumulative
 * create/destroy operations exceed this threshold.
 * Defined locally (not in PhysicsConstants) to avoid cross-package edits.
 */
const REBALANCE_INTERVAL = 256;

export class DynamicAABBTree2D<TUserData = ShapeId> {
    private _nodes: TreeNode<TUserData>[];
    private _minX: Float64Array;
    private _minY: Float64Array;
    private _maxX: Float64Array;
    private _maxY: Float64Array;
    private _queryStack = new Int32Array(256);
    private _root: number = NULL_NODE;
    private _freeList: number = 0;
    private _nodeCount: number = 0;
    private _nodeCapacity: number;
    private readonly _growthFactor: number = 2.0;

    /** Number of active leaf (proxy) nodes — tracked separately from _nodeCount. */
    private _leafCount: number = 0;

    /** Cumulative mutation counter; triggers rebalance when it exceeds threshold. */
    private _opCount: number = 0;

    constructor(initialCapacity: number = 1024) {
        this._nodeCapacity = initialCapacity;
        this._nodes = new Array<TreeNode<TUserData>>(initialCapacity);
        this._minX = new Float64Array(initialCapacity);
        this._minY = new Float64Array(initialCapacity);
        this._maxX = new Float64Array(initialCapacity);
        this._maxY = new Float64Array(initialCapacity);

        for (let i = 0; i < initialCapacity - 1; ++i) {
            this._nodes[i] = {
                id: i,
                aabb: new AABB2D(),
                userData: null,
                parent: i + 1,
                child1: NULL_NODE,
                child2: NULL_NODE,
                height: -1,
            };
        }
        this._nodes[initialCapacity - 1] = {
            id: initialCapacity - 1,
            aabb: new AABB2D(),
            userData: null,
            parent: NULL_NODE,
            child1: NULL_NODE,
            child2: NULL_NODE,
            height: -1,
        };
    }

    createProxy(aabb: AABB2D, userData: TUserData): number {
        const proxyId = this._allocateNode();

        const minX = aabb.min.x - 0.1;
        const minY = aabb.min.y - 0.1;
        const maxX = aabb.max.x + 0.1;
        const maxY = aabb.max.y + 0.1;
        this._minX[proxyId] = minX;
        this._minY[proxyId] = minY;
        this._maxX[proxyId] = maxX;
        this._maxY[proxyId] = maxY;
        const nodeAabb = this._nodes[proxyId].aabb;
        nodeAabb.min.x = minX;
        nodeAabb.min.y = minY;
        nodeAabb.max.x = maxX;
        nodeAabb.max.y = maxY;
        this._nodes[proxyId].userData = userData;
        this._nodes[proxyId].height = 0;

        this._insertLeaf(proxyId);
        this._leafCount++;
        this._opCount++;
        this._maybeAutoRebalance();

        return proxyId;
    }

    destroyProxy(proxyId: number): void {
        this._removeLeaf(proxyId);
        this._freeNode(proxyId);
        this._leafCount--;
        this._opCount++;
        this._maybeAutoRebalance();
    }

    moveProxy(proxyId: number, aabb: AABB2D, displacement: IVec2Like): boolean {
        const aMinX = aabb.min.x;
        const aMinY = aabb.min.y;
        const aMaxX = aabb.max.x;
        const aMaxY = aabb.max.y;

        if (
            aMinX >= this._minX[proxyId] &&
            aMinY >= this._minY[proxyId] &&
            aMaxX <= this._maxX[proxyId] &&
            aMaxY <= this._maxY[proxyId]
        ) {
            return false;
        }

        this._removeLeaf(proxyId);

        const dx = displacement.x * 2.0;
        const dy = displacement.y * 2.0;

        const minX = aMinX - 0.1 + (dx < 0 ? dx : 0);
        const minY = aMinY - 0.1 + (dy < 0 ? dy : 0);
        const maxX = aMaxX + 0.1 + (dx > 0 ? dx : 0);
        const maxY = aMaxY + 0.1 + (dy > 0 ? dy : 0);

        this._minX[proxyId] = minX;
        this._minY[proxyId] = minY;
        this._maxX[proxyId] = maxX;
        this._maxY[proxyId] = maxY;
        const nodeAabb = this._nodes[proxyId].aabb;
        nodeAabb.min.x = minX;
        nodeAabb.min.y = minY;
        nodeAabb.max.x = maxX;
        nodeAabb.max.y = maxY;

        this._insertLeaf(proxyId);
        return true;
    }

    query(callback: (proxyId: number) => boolean, aabb: AABB2D): void {
        if (this._root === NULL_NODE) return;
        const qMinX = aabb.min.x;
        const qMinY = aabb.min.y;
        const qMaxX = aabb.max.x;
        const qMaxY = aabb.max.y;
        this._queryBounds(callback, qMinX, qMinY, qMaxX, qMaxY);
    }

    queryByProxy(proxyId: number, callback: (otherProxyId: number) => boolean): void {
        if (this._root === NULL_NODE) return;
        this._queryBounds(
            callback,
            this._minX[proxyId],
            this._minY[proxyId],
            this._maxX[proxyId],
            this._maxY[proxyId]
        );
    }

    private _queryBounds(
        callback: (proxyId: number) => boolean,
        qMinX: number,
        qMinY: number,
        qMaxX: number,
        qMaxY: number
    ): void {
        let stack = this._queryStack;
        let sp = 0;
        stack[sp++] = this._root;
        const minX = this._minX;
        const minY = this._minY;
        const maxX = this._maxX;
        const maxY = this._maxY;
        const nodes = this._nodes;

        while (sp > 0) {
            const nodeId = stack[--sp];
            if (nodeId === NULL_NODE) continue;
            if (
                maxX[nodeId] < qMinX ||
                minX[nodeId] > qMaxX ||
                maxY[nodeId] < qMinY ||
                minY[nodeId] > qMaxY
            ) {
                continue;
            }
            const node = nodes[nodeId];
            if (node.child1 === NULL_NODE) {
                if (!callback(nodeId)) return;
            } else {
                if (sp + 2 > stack.length) {
                    const next = new Int32Array(stack.length * 2);
                    next.set(stack);
                    stack = next;
                    this._queryStack = next;
                }
                stack[sp++] = node.child1;
                stack[sp++] = node.child2;
            }
        }
    }

    getUserData(proxyId: number): TUserData | null {
        return this._nodes[proxyId].userData;
    }

    getAABB(proxyId: number): AABB2D {
        return this._nodes[proxyId].aabb;
    }

    getHeight(): number {
        if (this._root === NULL_NODE) return 0;
        return this._nodes[this._root].height;
    }

    /**
     * Balance metric in [0, 1]: averages per-node min/max child-height ratios
     * across all internal nodes. 1.0 = every subtree pair has equal height.
     * Uses iterative post-order traversal (structurally distinct from 3D recursive version).
     */
    getTreeBalance(): number {
        if (this._root === NULL_NODE || this._leafCount <= 1) return 1.0;
        let ratioSum = 0;
        let internalCount = 0;
        const stack: number[] = [this._root];
        while (stack.length > 0) {
            const nid = stack.pop()!;
            const nd = this._nodes[nid];
            if (nd.child1 === NULL_NODE) continue;
            const ha = this._nodes[nd.child1].height;
            const hb = this._nodes[nd.child2].height;
            const hi = Math.max(ha, hb);
            const lo = Math.min(ha, hb);
            ratioSum += hi > 0 ? lo / hi : 1.0;
            internalCount++;
            stack.push(nd.child1, nd.child2);
        }
        return internalCount === 0 ? 1.0 : ratioSum / internalCount;
    }

    /**
     * Returns a quality metric for the tree.
     * Ratio = actualHeight / max(1, ceil(log2(leafCount + 1))).
     * 1.0 = perfectly balanced; higher = more degenerate.
     */
    getTreeQuality(): number {
        if (this._root === NULL_NODE || this._leafCount <= 1) return 1.0;
        const actualHeight = this._nodes[this._root].height;
        const optimalHeight = Math.ceil(Math.log2(this._leafCount + 1));
        return actualHeight / Math.max(1, optimalHeight);
    }

    /**
     * Full tree rebuild using median-split on the longest AABB axis.
     * Produces a perfectly balanced tree (height = ceil(log2(N))).
     * Leaf nodes KEEP their original indices — external proxy IDs remain valid.
     * Only internal (branch) nodes are freed and re-allocated.
     */
    rebalance(): void {
        if (this._root === NULL_NODE || this._leafCount <= 1) {
            this._opCount = 0;
            return;
        }

        // 1. Collect leaf node IDs (these stay in place)
        const leafIds: number[] = [];
        this._collectLeafIds(this._root, leafIds);

        // 2. Build a set for O(1) lookup
        const leafSet = new Set(leafIds);

        // 3. Free only internal (non-leaf) nodes
        for (let i = 0; i < this._nodeCapacity; i++) {
            if (!leafSet.has(i) && this._nodes[i].height !== -1) {
                // Active internal node — release it
                this._nodes[i].child1 = NULL_NODE;
                this._nodes[i].child2 = NULL_NODE;
                this._nodes[i].userData = null;
                this._nodes[i].height = -1;
                this._nodes[i].parent = this._freeList === NULL_NODE ? NULL_NODE : this._freeList;
                // Fix: chain into free list properly
                if (this._freeList !== NULL_NODE) {
                    this._nodes[i].parent = this._freeList;
                } else {
                    this._nodes[i].parent = NULL_NODE;
                }
                this._freeList = i;
                this._nodeCount--;
            }
        }

        // 4. Reset leaf nodes to clean state (keep their index, clear tree links)
        for (const id of leafIds) {
            this._nodes[id].parent = NULL_NODE;
            this._nodes[id].child1 = NULL_NODE;
            this._nodes[id].child2 = NULL_NODE;
            // height, aabb, userData preserved
        }

        // 5. Sort leaves by longest-axis center for spatial coherence
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const id of leafIds) {
            const aabb = this._nodes[id].aabb;
            if (aabb.min.x < minX) minX = aabb.min.x;
            if (aabb.min.y < minY) minY = aabb.min.y;
            if (aabb.max.x > maxX) maxX = aabb.max.x;
            if (aabb.max.y > maxY) maxY = aabb.max.y;
        }
        const useX = (maxX - minX) >= (maxY - minY);
        leafIds.sort((a, b) => {
            const aa = this._nodes[a].aabb;
            const ba = this._nodes[b].aabb;
            const ca = useX ? (aa.min.x + aa.max.x) : (aa.min.y + aa.max.y);
            const cb = useX ? (ba.min.x + ba.max.x) : (ba.min.y + ba.max.y);
            return ca - cb;
        });

        // 6. Rebuild balanced tree, reusing leaf node ids
        this._root = this._buildSubtree(leafIds, 0, leafIds.length, NULL_NODE);
        this._opCount = 0;
    }

    // ─── Private helpers ───────────────────────────────────────────────

    private _collectLeafIds(nodeId: number, out: number[]): void {
        if (nodeId === NULL_NODE) return;
        const node = this._nodes[nodeId];
        if (node.child1 === NULL_NODE) {
            out.push(nodeId);
            return;
        }
        this._collectLeafIds(node.child1, out);
        this._collectLeafIds(node.child2, out);
    }

    /**
     * Recursively builds a balanced subtree from leafIds[start..end).
     * For a single leaf: returns the existing leaf node id (no allocation).
     * For multiple leaves: allocates an internal node, splits at median, recurses.
     */
    private _buildSubtree(
        leafIds: number[],
        start: number,
        end: number,
        parentId: number
    ): number {
        if (start + 1 === end) {
            // Single leaf — reuse its existing node, just set parent
            const leafId = leafIds[start];
            this._nodes[leafId].parent = parentId;
            return leafId;
        }

        // Allocate an internal node from the free list
        const internalId = this._allocateNode();
        this._nodes[internalId].parent = parentId;
        this._nodes[internalId].userData = null;

        const mid = start + Math.floor((end - start) / 2);
        const leftId = this._buildSubtree(leafIds, start, mid, internalId);
        const rightId = this._buildSubtree(leafIds, mid, end, internalId);

        this._nodes[internalId].child1 = leftId;
        this._nodes[internalId].child2 = rightId;
        this._nodes[internalId].height =
            1 + Math.max(this._nodes[leftId].height, this._nodes[rightId].height);
        const uMinX = Math.min(this._minX[leftId], this._minX[rightId]);
        const uMinY = Math.min(this._minY[leftId], this._minY[rightId]);
        const uMaxX = Math.max(this._maxX[leftId], this._maxX[rightId]);
        const uMaxY = Math.max(this._maxY[leftId], this._maxY[rightId]);
        this._minX[internalId] = uMinX;
        this._minY[internalId] = uMinY;
        this._maxX[internalId] = uMaxX;
        this._maxY[internalId] = uMaxY;
        const ia = this._nodes[internalId].aabb;
        ia.min.x = uMinX; ia.min.y = uMinY; ia.max.x = uMaxX; ia.max.y = uMaxY;

        return internalId;
    }

    private _maybeAutoRebalance(): void {
        if (this._leafCount >= 4 && this._opCount >= REBALANCE_INTERVAL) {
            this.rebalance();
        }
    }

    private _allocateNode(): number {
        if (this._freeList === NULL_NODE) {
            const oldCapacity = this._nodeCapacity;
            this._nodeCapacity *= 2;
            const newNodes = new Array(this._nodeCapacity);

            for (let i = 0; i < oldCapacity; i++) {
                newNodes[i] = this._nodes[i];
            }

            for (let i = oldCapacity; i < this._nodeCapacity - 1; i++) {
                newNodes[i] = {
                    id: i,
                    aabb: new AABB2D(),
                    userData: null,
                    parent: i + 1,
                    child1: NULL_NODE,
                    child2: NULL_NODE,
                    height: -1,
                };
            }
            newNodes[this._nodeCapacity - 1] = {
                id: this._nodeCapacity - 1,
                aabb: new AABB2D(),
                userData: null,
                parent: NULL_NODE,
                child1: NULL_NODE,
                child2: NULL_NODE,
                height: -1,
            };

            this._nodes = newNodes;
            const nMinX = new Float64Array(this._nodeCapacity); nMinX.set(this._minX); this._minX = nMinX;
            const nMinY = new Float64Array(this._nodeCapacity); nMinY.set(this._minY); this._minY = nMinY;
            const nMaxX = new Float64Array(this._nodeCapacity); nMaxX.set(this._maxX); this._maxX = nMaxX;
            const nMaxY = new Float64Array(this._nodeCapacity); nMaxY.set(this._maxY); this._maxY = nMaxY;
            this._freeList = oldCapacity;
        }

        const nodeId = this._freeList;
        this._freeList = this._nodes[nodeId].parent;
        this._nodes[nodeId].parent = NULL_NODE;
        this._nodes[nodeId].child1 = NULL_NODE;
        this._nodes[nodeId].child2 = NULL_NODE;
        this._nodes[nodeId].height = 0;
        this._nodes[nodeId].userData = null;
        this._nodeCount++;
        return nodeId;
    }

    private _freeNode(nodeId: number): void {
        this._nodes[nodeId].parent = this._freeList;
        this._nodes[nodeId].height = -1;
        this._freeList = nodeId;
        this._nodeCount--;
    }

    private _insertLeaf(leaf: number): void {
        if (this._root === NULL_NODE) {
            this._root = leaf;
            this._nodes[this._root].parent = NULL_NODE;
            return;
        }

        const minX = this._minX;
        const minY = this._minY;
        const maxX = this._maxX;
        const maxY = this._maxY;
        const nodes = this._nodes;

        const lMinX = minX[leaf];
        const lMinY = minY[leaf];
        const lMaxX = maxX[leaf];
        const lMaxY = maxY[leaf];
        let index = this._root;

        while (nodes[index].child1 !== NULL_NODE) {
            const node = nodes[index];
            const child1 = node.child1;
            const child2 = node.child2;

            const iMinX = minX[index], iMinY = minY[index], iMaxX = maxX[index], iMaxY = maxY[index];
            const area = 2.0 * ((iMaxX - iMinX) + (iMaxY - iMinY));

            const cMinX = iMinX < lMinX ? iMinX : lMinX;
            const cMinY = iMinY < lMinY ? iMinY : lMinY;
            const cMaxX = iMaxX > lMaxX ? iMaxX : lMaxX;
            const cMaxY = iMaxY > lMaxY ? iMaxY : lMaxY;
            const combinedArea = 2.0 * ((cMaxX - cMinX) + (cMaxY - cMinY));

            const cost = 2.0 * combinedArea;
            const inheritanceCost = 2.0 * (combinedArea - area);

            const c1MinX = minX[child1], c1MinY = minY[child1], c1MaxX = maxX[child1], c1MaxY = maxY[child1];
            const u1MinX = c1MinX < lMinX ? c1MinX : lMinX;
            const u1MinY = c1MinY < lMinY ? c1MinY : lMinY;
            const u1MaxX = c1MaxX > lMaxX ? c1MaxX : lMaxX;
            const u1MaxY = c1MaxY > lMaxY ? c1MaxY : lMaxY;
            const u1Area = 2.0 * ((u1MaxX - u1MinX) + (u1MaxY - u1MinY));
            const cost1 = nodes[child1].child1 === NULL_NODE
                ? u1Area + inheritanceCost
                : (u1Area - 2.0 * ((c1MaxX - c1MinX) + (c1MaxY - c1MinY))) + inheritanceCost;

            const c2MinX = minX[child2], c2MinY = minY[child2], c2MaxX = maxX[child2], c2MaxY = maxY[child2];
            const u2MinX = c2MinX < lMinX ? c2MinX : lMinX;
            const u2MinY = c2MinY < lMinY ? c2MinY : lMinY;
            const u2MaxX = c2MaxX > lMaxX ? c2MaxX : lMaxX;
            const u2MaxY = c2MaxY > lMaxY ? c2MaxY : lMaxY;
            const u2Area = 2.0 * ((u2MaxX - u2MinX) + (u2MaxY - u2MinY));
            const cost2 = nodes[child2].child1 === NULL_NODE
                ? u2Area + inheritanceCost
                : (u2Area - 2.0 * ((c2MaxX - c2MinX) + (c2MaxY - c2MinY))) + inheritanceCost;

            if (cost < cost1 && cost < cost2) {
                break;
            }

            index = cost1 < cost2 ? child1 : child2;
        }

        const sibling = index;

        const oldParent = nodes[sibling].parent;
        const newParent = this._allocateNode();
        const curNodes = this._nodes;
        const cMinX = this._minX;
        const cMinY = this._minY;
        const cMaxX = this._maxX;
        const cMaxY = this._maxY;

        curNodes[newParent].parent = oldParent;
        curNodes[newParent].userData = null;
        const npMinX = lMinX < cMinX[sibling] ? lMinX : cMinX[sibling];
        const npMinY = lMinY < cMinY[sibling] ? lMinY : cMinY[sibling];
        const npMaxX = lMaxX > cMaxX[sibling] ? lMaxX : cMaxX[sibling];
        const npMaxY = lMaxY > cMaxY[sibling] ? lMaxY : cMaxY[sibling];
        cMinX[newParent] = npMinX;
        cMinY[newParent] = npMinY;
        cMaxX[newParent] = npMaxX;
        cMaxY[newParent] = npMaxY;
        const npAabb = curNodes[newParent].aabb;
        npAabb.min.x = npMinX; npAabb.min.y = npMinY; npAabb.max.x = npMaxX; npAabb.max.y = npMaxY;
        curNodes[newParent].height = curNodes[sibling].height + 1;

        if (oldParent !== NULL_NODE) {
            if (curNodes[oldParent].child1 === sibling) {
                curNodes[oldParent].child1 = newParent;
            } else {
                curNodes[oldParent].child2 = newParent;
            }

            curNodes[newParent].child1 = sibling;
            curNodes[newParent].child2 = leaf;
            curNodes[sibling].parent = newParent;
            curNodes[leaf].parent = newParent;
        } else {
            curNodes[newParent].child1 = sibling;
            curNodes[newParent].child2 = leaf;
            curNodes[sibling].parent = newParent;
            curNodes[leaf].parent = newParent;
            this._root = newParent;
        }

        let walkIndex = curNodes[leaf].parent;
        while (walkIndex !== NULL_NODE) {
            const walkNode = curNodes[walkIndex];
            const child1 = walkNode.child1;
            const child2 = walkNode.child2;

            walkNode.height = 1 + Math.max(curNodes[child1].height, curNodes[child2].height);
            const wMinX = cMinX[child1] < cMinX[child2] ? cMinX[child1] : cMinX[child2];
            const wMinY = cMinY[child1] < cMinY[child2] ? cMinY[child1] : cMinY[child2];
            const wMaxX = cMaxX[child1] > cMaxX[child2] ? cMaxX[child1] : cMaxX[child2];
            const wMaxY = cMaxY[child1] > cMaxY[child2] ? cMaxY[child1] : cMaxY[child2];
            cMinX[walkIndex] = wMinX;
            cMinY[walkIndex] = wMinY;
            cMaxX[walkIndex] = wMaxX;
            cMaxY[walkIndex] = wMaxY;
            const wa = walkNode.aabb;
            wa.min.x = wMinX; wa.min.y = wMinY; wa.max.x = wMaxX; wa.max.y = wMaxY;

            walkIndex = walkNode.parent;
        }
    }

    private _removeLeaf(leaf: number): void {
        if (leaf === this._root) {
            this._root = NULL_NODE;
            return;
        }

        const nodes = this._nodes;
        const minX = this._minX;
        const minY = this._minY;
        const maxX = this._maxX;
        const maxY = this._maxY;
        const parent = nodes[leaf].parent;
        const grandParent = nodes[parent].parent;
        const sibling =
            nodes[parent].child1 === leaf
                ? nodes[parent].child2
                : nodes[parent].child1;

        if (grandParent !== NULL_NODE) {
            if (nodes[grandParent].child1 === parent) {
                nodes[grandParent].child1 = sibling;
            } else {
                nodes[grandParent].child2 = sibling;
            }
            nodes[sibling].parent = grandParent;
            this._freeNode(parent);

            let index = grandParent;
            while (index !== NULL_NODE) {
                const node = nodes[index];
                const child1 = node.child1;
                const child2 = node.child2;

                const wMinX = minX[child1] < minX[child2] ? minX[child1] : minX[child2];
                const wMinY = minY[child1] < minY[child2] ? minY[child1] : minY[child2];
                const wMaxX = maxX[child1] > maxX[child2] ? maxX[child1] : maxX[child2];
                const wMaxY = maxY[child1] > maxY[child2] ? maxY[child1] : maxY[child2];
                minX[index] = wMinX;
                minY[index] = wMinY;
                maxX[index] = wMaxX;
                maxY[index] = wMaxY;
                const na = node.aabb;
                na.min.x = wMinX; na.min.y = wMinY; na.max.x = wMaxX; na.max.y = wMaxY;
                node.height = 1 + Math.max(nodes[child1].height, nodes[child2].height);

                index = node.parent;
            }
        } else {
            this._root = sibling;
            nodes[sibling].parent = NULL_NODE;
            this._freeNode(parent);
        }
    }
}
